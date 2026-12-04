use crate::config::AppConfig;
use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::ApiResponse;
use crate::repo::audit_repo;
use crate::service::{
    auth_service, authz_service, backup_service,
    online_update_service::{
        self as update, version_tuple, Identity, Job, Package, Phase, Request, SourcePolicy,
        WorkerStatus, CURRENT,
    },
};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

type UpdateState = (DbPool, Arc<AppConfig>);
static INSTALL_REQUEST: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Availability {
    Unsupported,
    Disabled,
    InvalidSource,
    WorkerUnavailable,
    RestorePending,
    Ready,
}

#[derive(Serialize)]
struct Status {
    current_version: &'static str,
    availability: Availability,
    source: Option<SourcePolicy>,
    job: Option<Job>,
}

#[derive(Serialize)]
struct Candidate {
    package: Package,
    local_verified: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Install {
    version: String,
    sha256: String,
    password: String,
}

pub fn router(pool: DbPool, config: Arc<AppConfig>) -> Router {
    Router::new()
        .route("/api/online-update/status", get(status))
        .route("/api/online-update/check", post(check))
        .route("/api/online-update/install", post(install))
        .layer(DefaultBodyLimit::max(2048))
        .with_state((pool, config))
}

fn admin(pool: &DbPool, headers: &HeaderMap) -> Result<authz_service::AuthContext> {
    let ctx = authz_service::authenticate(pool, headers)?;
    if !ctx.is_system_admin() || ctx.is_rd_public_account() || ctx.is_analysis_public_account() {
        return Err(AppError::Forbidden("仅个人系统管理员可管理在线更新".into()));
    }
    Ok(ctx)
}

fn same_path(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left
            .to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy()),
        _ => false,
    }
}

fn read_status(config: &AppConfig) -> Status {
    let mut status = Status {
        current_version: CURRENT,
        availability: Availability::Unsupported,
        source: update::source_policy(config).ok(),
        job: None,
    };
    if !cfg!(windows) {
        return status;
    }
    let Some(root) = config.online_update_root.as_deref() else {
        status.availability = Availability::Disabled;
        return status;
    };
    status.availability = if status.source.is_some() {
        Availability::WorkerUnavailable
    } else {
        Availability::InvalidSource
    };
    let status_path = update::status_path(root);
    let request_path = update::request_path(root);
    for path in [&status_path, &request_path] {
        if path
            .parent()
            .is_none_or(|parent| update::local_directory(parent).is_err())
        {
            return status;
        }
    }
    let Ok(Some(worker)) = update::read_json::<WorkerStatus>(&status_path) else {
        return status;
    };
    if !std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf))
        .is_some_and(|directory| same_path(&directory, &worker.install_dir))
        || !same_path(&AppConfig::config_path(), &worker.config_path)
        || config.server_port != worker.server_port
    {
        return status;
    }
    status.job = worker.job;
    let request = match update::read_json::<Request>(&request_path) {
        Ok(request) => request,
        Err(_) => return status,
    };
    if let Some(request) = request {
        let already_running = status.job.as_ref().is_some_and(|job| {
            job.id == request.id && job.phase != Phase::Queued && job.phase.blocks_install()
        });
        let already_installed = version_tuple(&request.version)
            .zip(version_tuple(CURRENT))
            .is_some_and(|(target, current)| target <= current);
        if already_installed && !already_running {
            status.job = Some(Job {
                id: request.id,
                version: request.version,
                phase: Phase::Succeeded,
                updated_at: chrono::Utc::now().timestamp(),
                reason: Some("already_installed".into()),
            });
            let _ = fs::remove_file(&request_path);
        } else if status
            .job
            .as_ref()
            .is_none_or(|job| job.id != request.id && !job.phase.blocks_install())
        {
            status.job = Some(request.into());
        }
    }
    if status.source.is_none() {
        return status;
    }
    match backup_service::has_pending_restore(config) {
        Ok(true) => status.availability = Availability::RestorePending,
        Ok(false)
            if worker.ready
                && (0..=180).contains(
                    &(chrono::Utc::now()
                        .timestamp()
                        .saturating_sub(worker.heartbeat_at)),
                ) =>
        {
            status.availability = Availability::Ready;
        }
        _ => {}
    }
    status
}

fn require_root(config: &AppConfig) -> Result<&Path> {
    if !cfg!(windows) {
        return Err(AppError::Validation(
            "在线更新仅支持 Windows 完整服务器安装".into(),
        ));
    }
    config
        .online_update_root
        .as_deref()
        .ok_or_else(|| AppError::Validation("尚未配置在线更新目录".into()))
}

fn require_install_ready(config: &AppConfig) -> Result<()> {
    let status = read_status(config);
    if status.job.is_some_and(|job| job.phase.blocks_install()) {
        return Err(AppError::Conflict(
            "已有更新请求，或上次更新需要人工核对；未重复提交".into(),
        ));
    }
    match status.availability {
        Availability::Ready => Ok(()),
        Availability::RestorePending => Err(AppError::Conflict(
            "存在待恢复备份，请先处理恢复任务".into(),
        )),
        _ => Err(AppError::Conflict(
            "Windows 更新任务未就绪，请联系部署管理员核对".into(),
        )),
    }
}

async fn blocking<T: Serialize + Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<Json<ApiResponse<T>>> {
    let data = tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| AppError::Internal(format!("在线更新任务异常: {error}")))??;
    Ok(Json(ApiResponse::ok(data)))
}

async fn status(
    State((pool, config)): State<UpdateState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Status>>> {
    blocking(move || {
        admin(&pool, &headers)?;
        Ok(read_status(&config))
    })
    .await
}

async fn check(
    State((pool, config)): State<UpdateState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Option<Candidate>>>> {
    blocking(move || {
        admin(&pool, &headers)?;
        let root = require_root(&config)?;
        let source = update::source_policy(&config)?;
        Ok(update::latest()?.map(|package| Candidate {
            local_verified: source != SourcePolicy::GithubOnly
                && update::has_verified_package(root, &package),
            package,
        }))
    })
    .await
}

fn require_local_credentials(pool: &DbPool, user_id: i64) -> Result<()> {
    let bound: bool = pool.get()?.query_row(
        "SELECT EXISTS (SELECT 1 FROM labflow_oidc_bindings WHERE user_id=?1)",
        [user_id],
        |row| row.get(0),
    )?;
    if bound {
        return Err(AppError::Forbidden(
            "统一登录账号不使用旧本地密码提权；请由未绑定的本地系统管理员安装".into(),
        ));
    }
    Ok(())
}

async fn install(
    State((pool, config)): State<UpdateState>,
    headers: HeaderMap,
    Json(body): Json<Install>,
) -> Result<Json<ApiResponse<Job>>> {
    blocking(move || {
        let ctx = admin(&pool, &headers)?;
        let root = require_root(&config)?;
        let source = update::source_policy(&config)?;
        let _guard = INSTALL_REQUEST
            .try_lock()
            .map_err(|_| AppError::Conflict("已有更新请求正在校验".into()))?;
        require_install_ready(&config)?;
        require_local_credentials(&pool, ctx.user.id)?;
        auth_service::confirm_current_password(&ctx.user, &body.password)?;
        let identity = Identity {
            version: body.version,
            sha256: body.sha256,
        };
        update::confirmed_package(&identity)?;
        require_install_ready(&config)?;
        let current = admin(&pool, &headers)?;
        if current.user.id != ctx.user.id || current.user.password != ctx.user.password {
            return Err(AppError::Forbidden("账号凭据已变更，请重新确认".into()));
        }
        require_local_credentials(&pool, current.user.id)?;
        let request = Request {
            id: uuid::Uuid::new_v4().simple().to_string(),
            version: identity.version,
            sha256: identity.sha256,
            requested_at: chrono::Utc::now().timestamp(),
            user_id: ctx.user.id,
            source: Some(source),
        };
        audit_repo::log_actor(
            &pool,
            "update_request",
            "online_updates",
            None,
            ctx.user.id,
            &ctx.user.username,
            &format!(
                "请求安装正式版本 v{}；任务 {}；SHA-256 {}",
                request.version, request.id, request.sha256
            ),
            "shared",
        )?;
        update::publish_request(root, &request).map_err(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                AppError::Conflict("已有待处理更新；未覆盖任务".into())
            } else {
                AppError::Internal(format!("无法提交在线更新请求: {error}"))
            }
        })?;
        Ok(request.into())
    })
    .await
}
