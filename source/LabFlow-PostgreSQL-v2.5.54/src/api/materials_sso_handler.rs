use crate::config::AppConfig;
use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::ApiResponse;
use crate::repo::{audit_repo, settings_repo, user_repo};
use crate::service::{auth_service, authz_service};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::sync::Arc;
use uuid::Uuid;

type HmacSha256 = Hmac<Sha256>;

const TICKET_TTL_SECONDS: i64 = 30;
const MIN_SECRET_LEN: usize = 16;
pub const SETTING_KEY: &str = "materials_sso_config";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredMaterialsSsoConfig {
    enabled: bool,
    portal_url: String,
    sso_secret: String,
}

#[derive(Debug, Serialize)]
struct MaterialsSsoConfigView {
    enabled: bool,
    portal_url: String,
    has_secret: bool,
    secret_source: &'static str,
    effective_ready: bool,
}

#[derive(Debug, Deserialize)]
struct MaterialsSsoConfigUpdate {
    enabled: bool,
    portal_url: String,
    #[serde(default)]
    sso_secret: Option<String>,
}

struct EffectiveMaterialsConfig {
    enabled: bool,
    portal_url: String,
    secret: Option<String>,
    secret_source: &'static str,
}

fn load_stored_config(pool: &DbPool) -> Result<Option<StoredMaterialsSsoConfig>> {
    let Some(setting) = settings_repo::get(pool, SETTING_KEY)? else {
        return Ok(None);
    };
    let parsed = serde_json::from_str::<StoredMaterialsSsoConfig>(&setting.value)
        .map_err(|error| AppError::Internal(format!("解析物资管理接入配置失败: {error}")))?;
    Ok(Some(parsed))
}

fn resolve_effective_config(pool: &DbPool, config: &AppConfig) -> Result<EffectiveMaterialsConfig> {
    let stored = load_stored_config(pool)?;
    let enabled = stored.as_ref().map(|item| item.enabled).unwrap_or(true);
    let portal_url = stored
        .as_ref()
        .map(|item| item.portal_url.trim())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            config
                .materials_portal_url
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or("/wz")
        .to_string();
    let db_secret = stored
        .as_ref()
        .map(|item| item.sso_secret.trim().to_string())
        .filter(|value| value.len() >= MIN_SECRET_LEN);
    let cfg_secret = config
        .materials_sso_secret
        .as_deref()
        .map(str::trim)
        .filter(|value| value.len() >= MIN_SECRET_LEN)
        .map(ToString::to_string);
    let (secret, secret_source) = match (db_secret, cfg_secret) {
        (Some(value), _) => (Some(value), "database"),
        (None, Some(value)) => (Some(value), "config"),
        (None, None) => (None, "none"),
    };
    Ok(EffectiveMaterialsConfig {
        enabled,
        portal_url,
        secret,
        secret_source,
    })
}

fn to_config_view(effective: &EffectiveMaterialsConfig) -> MaterialsSsoConfigView {
    MaterialsSsoConfigView {
        enabled: effective.enabled,
        portal_url: effective.portal_url.clone(),
        has_secret: effective.secret.is_some(),
        secret_source: effective.secret_source,
        effective_ready: effective.enabled && effective.secret.is_some(),
    }
}

fn require_sso_secret(effective: &EffectiveMaterialsConfig) -> Result<&str> {
    effective.secret.as_deref().ok_or_else(|| {
        AppError::Validation(
            "尚未配置物资管理 SSO 共享密钥，请系统管理员前往「管理 → 物资管理接入」完成配置".into(),
        )
    })
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct MaterialsSsoClaims {
    pub iss: String,
    pub aud: String,
    pub uid: i64,
    pub username: String,
    pub employee_no: Option<String>,
    pub exp: i64,
    pub jti: String,
}

#[derive(Debug, Serialize)]
struct MaterialsTicketResponse {
    ticket: String,
    redirect_url: String,
    expires_in: i64,
}

#[derive(Debug, Deserialize)]
struct InternalVerifyRequest {
    username: String,
    password: String,
}

#[derive(Debug, Serialize)]
struct InternalVerifyUser {
    uid: i64,
    username: String,
    employee_no: Option<String>,
    is_admin: bool,
}

fn sign_ticket(claims: &MaterialsSsoClaims, secret: &str) -> Result<String> {
    let payload_json = serde_json::to_vec(claims)
        .map_err(|error| AppError::Internal(format!("序列化单点票据失败: {error}")))?;
    let payload_b64 = URL_SAFE_NO_PAD.encode(payload_json);
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())
        .map_err(|error| AppError::Internal(format!("初始化单点签名失败: {error}")))?;
    mac.update(payload_b64.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    Ok(format!("{payload_b64}.{sig_b64}"))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&lhs, &rhs) in a.iter().zip(b.iter()) {
        diff |= lhs ^ rhs;
    }
    diff == 0
}

fn can_enter_materials(user: &crate::models::user::User) -> bool {
    if user.is_rd_public_account || user.is_analysis_public_account || user.is_public_account {
        return false;
    }
    user.is_system_admin()
        || user.is_admin
        || user
            .permissions
            .iter()
            .any(|perm| perm == "*" || perm == "portal:materials")
}

async fn get_materials_config(
    State((pool, config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<MaterialsSsoConfigView>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    if !ctx.is_system_admin() {
        return Err(AppError::Forbidden(
            "仅系统管理员可查看物资管理接入配置".into(),
        ));
    }
    let effective = resolve_effective_config(&pool, &config)?;
    Ok(Json(ApiResponse::ok(to_config_view(&effective))))
}

async fn update_materials_config(
    State((pool, config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
    Json(body): Json<MaterialsSsoConfigUpdate>,
) -> Result<Json<ApiResponse<MaterialsSsoConfigView>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    if !ctx.is_system_admin() {
        return Err(AppError::Forbidden(
            "仅系统管理员可修改物资管理接入配置".into(),
        ));
    }
    let portal_url = body.portal_url.trim().to_string();
    if portal_url.is_empty()
        || (!portal_url.starts_with('/')
            && !portal_url.starts_with("http://")
            && !portal_url.starts_with("https://"))
    {
        return Err(AppError::Validation(
            "物资系统地址需以 /、http:// 或 https:// 开头".into(),
        ));
    }
    let existing = load_stored_config(&pool)?;
    let next_secret = match body.sso_secret.as_deref().map(str::trim) {
        Some(value) if !value.is_empty() => {
            if value.len() < MIN_SECRET_LEN {
                return Err(AppError::Validation(
                    "SSO 共享密钥至少需要 16 个字符".into(),
                ));
            }
            value.to_string()
        }
        _ => existing
            .as_ref()
            .map(|item| item.sso_secret.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_default(),
    };
    let has_effective_secret = next_secret.len() >= MIN_SECRET_LEN
        || config
            .materials_sso_secret
            .as_deref()
            .map(str::trim)
            .is_some_and(|value| value.len() >= MIN_SECRET_LEN);
    if body.enabled && !has_effective_secret {
        return Err(AppError::Validation(
            "启用物资管理接入时，请配置至少 16 个字符的 SSO 共享密钥".into(),
        ));
    }
    let stored = StoredMaterialsSsoConfig {
        enabled: body.enabled,
        portal_url: portal_url.clone(),
        sso_secret: next_secret,
    };
    let value_str = serde_json::to_string(&stored)
        .map_err(|error| AppError::Internal(format!("序列化物资管理接入配置失败: {error}")))?;
    settings_repo::upsert(&pool, SETTING_KEY, &value_str)?;
    let _ = audit_repo::log_actor(
        &pool,
        "update",
        "materials_sso_config",
        Some(0),
        ctx.user.id,
        &ctx.user.username,
        &format!(
            "更新物资管理接入配置（enabled={}, portal_url={}）",
            stored.enabled, stored.portal_url
        ),
        "management",
    );
    let effective = resolve_effective_config(&pool, &config)?;
    Ok(Json(ApiResponse::ok(to_config_view(&effective))))
}

async fn issue_materials_ticket(
    State((pool, config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<MaterialsTicketResponse>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    if ctx.is_rd_public_account() || ctx.is_analysis_public_account() || ctx.is_public_account() {
        return Err(AppError::Forbidden("公共账号不能进入物资管理系统".into()));
    }
    if !ctx.is_system_admin() && !ctx.has_permission("portal:materials") {
        return Err(AppError::Forbidden("缺少物资管理查看权限".into()));
    }
    let effective = resolve_effective_config(&pool, &config)?;
    if !effective.enabled {
        return Err(AppError::Forbidden("物资管理入口已停用".into()));
    }
    let secret = require_sso_secret(&effective)?;
    let claims = MaterialsSsoClaims {
        iss: "labflow".into(),
        aud: "labos-wz".into(),
        uid: ctx.user.id,
        username: ctx.user.username.clone(),
        employee_no: ctx.user.employee_no.clone(),
        exp: Utc::now().timestamp() + TICKET_TTL_SECONDS,
        jti: Uuid::new_v4().to_string(),
    };
    let ticket = sign_ticket(&claims, secret)?;
    let redirect_url = format!(
        "{}/sso?ticket={ticket}",
        effective.portal_url.trim_end_matches('/')
    );
    let _ = audit_repo::log_actor(
        &pool,
        "sso_launch",
        "materials_portal",
        Some(ctx.user.id),
        ctx.user.id,
        &ctx.user.username,
        "签发物资管理单点跳转票据",
        "shared",
    );
    Ok(Json(ApiResponse::ok(MaterialsTicketResponse {
        ticket,
        redirect_url,
        expires_in: TICKET_TTL_SECONDS,
    })))
}

async fn internal_verify_credentials(
    State((pool, config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
    Json(body): Json<InternalVerifyRequest>,
) -> impl IntoResponse {
    let Ok(effective) = resolve_effective_config(&pool, &config) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"code": 500, "message": "读取物资管理接入配置失败"})),
        );
    };
    if !effective.enabled {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"code": 1003, "message": "物资管理入口已停用"})),
        );
    }
    let Ok(secret) = require_sso_secret(&effective) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({"code": 503, "message": "未配置物资管理单点密钥"})),
        );
    };
    let provided = headers
        .get("x-labflow-internal-auth")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .unwrap_or("");
    if !constant_time_eq(provided.as_bytes(), secret.as_bytes()) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"code": 1003, "message": "内部认证密钥无效"})),
        );
    }
    let username = body.username.trim();
    if username.is_empty() || body.password.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"code": 1001, "message": "用户名和密码不能为空"})),
        );
    }
    let user = match user_repo::find_by_username(&pool, username) {
        Ok(Some(user)) if user.is_active => user,
        Ok(_) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({"code": 1001, "message": "用户名或密码错误"})),
            );
        }
        Err(error) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"code": 500, "message": error.to_string()})),
            );
        }
    };
    if !auth_service::verify_password(&body.password, &user.password) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"code": 1001, "message": "用户名或密码错误"})),
        );
    }
    if !can_enter_materials(&user) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"code": 1003, "message": "当前账号无物资管理查看权限"})),
        );
    }
    let is_admin = user.is_system_admin() || user.is_admin;
    let verified = InternalVerifyUser {
        uid: user.id,
        username: user.username,
        employee_no: user.employee_no,
        is_admin,
    };
    (
        StatusCode::OK,
        Json(serde_json::json!({"code": 0, "message": "ok", "data": verified})),
    )
}

pub fn router(pool: DbPool, config: Arc<AppConfig>) -> Router {
    Router::new()
        .route(
            "/api/sso/materials-config",
            get(get_materials_config).put(update_materials_config),
        )
        .route("/api/sso/materials-ticket", post(issue_materials_ticket))
        .route(
            "/api/internal/auth/verify",
            post(internal_verify_credentials),
        )
        .with_state((pool, config))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::user::UserCreate;

    fn test_config() -> Arc<AppConfig> {
        let mut cfg = AppConfig::load();
        cfg.materials_sso_secret = Some("test-materials-sso-secret-key-0123".into());
        cfg.materials_portal_url = Some("/wz".into());
        Arc::new(cfg)
    }

    fn verify_ticket(ticket: &str, secret: &str) -> MaterialsSsoClaims {
        let (payload_b64, sig_b64) = ticket.split_once('.').expect("dot separated ticket");
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(payload_b64.as_bytes());
        let expected = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        assert_eq!(sig_b64, expected);
        let bytes = URL_SAFE_NO_PAD.decode(payload_b64).unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn materials_sso_ticket_and_internal_verify_enforce_permissions_and_sign_claims() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        let role_id: i64 = conn
            .query_row(
                "INSERT INTO roles(name,is_system) VALUES('wz-viewer',0) RETURNING id",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let no_perm_role: i64 = conn
            .query_row(
                "INSERT INTO roles(name,is_system) VALUES('wz-denied',0) RETURNING id",
                [],
                |r| r.get(0),
            )
            .unwrap();
        conn.execute(
            "INSERT INTO role_permissions(role_id,permission_key) VALUES(?1,'portal:materials')",
            [role_id],
        )
        .unwrap();
        drop(conn);

        let password_hash = auth_service::hash_password("pass1234").unwrap();
        let allowed_user = user_repo::create(
            &pool,
            &UserCreate {
                username: "wz_user_ok".into(),
                password: "pass1234".into(),
                employee_no: Some("E1008".into()),
                division_id: None,
                group_id: None,
                role_id: Some(role_id),
                role_ids: vec![role_id],
                division_ids: vec![],
                business_division_ids: vec![],
                primary_division_id: None,
                group_ids: vec![],
                require_actual_submitter: false,
            },
            &password_hash,
            None,
        )
        .unwrap();
        let denied_user = user_repo::create(
            &pool,
            &UserCreate {
                username: "wz_user_denied".into(),
                password: "pass1234".into(),
                employee_no: None,
                division_id: None,
                group_id: None,
                role_id: Some(no_perm_role),
                role_ids: vec![no_perm_role],
                division_ids: vec![],
                business_division_ids: vec![],
                primary_division_id: None,
                group_ids: vec![],
                require_actual_submitter: false,
            },
            &password_hash,
            None,
        )
        .unwrap();

        let login_ok = auth_service::create_login_response(
            &pool,
            allowed_user.clone(),
            false,
            Some("test-dev"),
            Some("test"),
        )
        .unwrap();
        let mut headers_ok = HeaderMap::new();
        headers_ok.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {}", login_ok.token).parse().unwrap(),
        );
        let cfg = test_config();
        let ticket_res =
            issue_materials_ticket(State((pool.clone(), cfg.clone())), headers_ok.clone())
                .await
                .unwrap()
                .0;
        let data = ticket_res.data.unwrap();
        assert!(data.redirect_url.starts_with("/wz/sso?ticket="));
        let claims = verify_ticket(&data.ticket, cfg.materials_sso_secret.as_deref().unwrap());
        assert_eq!(claims.uid, allowed_user.id);
        assert_eq!(claims.username, "wz_user_ok");
        assert_eq!(claims.employee_no.as_deref(), Some("E1008"));
        assert_eq!(claims.iss, "labflow");
        assert_eq!(claims.aud, "labos-wz");

        let login_denied = auth_service::create_login_response(
            &pool,
            denied_user,
            false,
            Some("test-dev-2"),
            Some("test"),
        )
        .unwrap();
        let mut headers_denied = HeaderMap::new();
        headers_denied.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {}", login_denied.token).parse().unwrap(),
        );
        assert!(matches!(
            issue_materials_ticket(State((pool.clone(), cfg.clone())), headers_denied).await,
            Err(AppError::Forbidden(_))
        ));

        let mut internal_headers = HeaderMap::new();
        internal_headers.insert(
            "x-labflow-internal-auth",
            cfg.materials_sso_secret
                .as_deref()
                .unwrap()
                .parse()
                .unwrap(),
        );
        let verify_ok = internal_verify_credentials(
            State((pool.clone(), cfg.clone())),
            internal_headers.clone(),
            Json(InternalVerifyRequest {
                username: "wz_user_ok".into(),
                password: "pass1234".into(),
            }),
        )
        .await
        .into_response();
        assert_eq!(verify_ok.status(), StatusCode::OK);

        let verify_wrong_pw = internal_verify_credentials(
            State((pool.clone(), cfg.clone())),
            internal_headers.clone(),
            Json(InternalVerifyRequest {
                username: "wz_user_ok".into(),
                password: "wrong".into(),
            }),
        )
        .await
        .into_response();
        assert_eq!(verify_wrong_pw.status(), StatusCode::UNAUTHORIZED);

        let verify_no_perm = internal_verify_credentials(
            State((pool.clone(), cfg)),
            internal_headers,
            Json(InternalVerifyRequest {
                username: "wz_user_denied".into(),
                password: "pass1234".into(),
            }),
        )
        .await
        .into_response();
        assert_eq!(verify_no_perm.status(), StatusCode::FORBIDDEN);

        // 验证无环境变量配置时，可通过管理接口将配置保存至数据库并立即生效
        let empty_cfg = Arc::new(AppConfig::load());
        let admin_user = user_repo::find_by_username(&pool, "admin")
            .unwrap()
            .unwrap();
        let admin_login = auth_service::create_login_response(
            &pool,
            admin_user,
            false,
            Some("test-dev"),
            Some("test"),
        )
        .unwrap();
        let mut admin_headers = HeaderMap::new();
        admin_headers.insert(
            "authorization",
            format!("Bearer {}", admin_login.token).parse().unwrap(),
        );

        let before_get = get_materials_config(
            State((pool.clone(), empty_cfg.clone())),
            admin_headers.clone(),
        )
        .await
        .unwrap();
        assert!(!before_get.0.data.as_ref().unwrap().has_secret);

        let non_admin_put = update_materials_config(
            State((pool.clone(), empty_cfg.clone())),
            headers_ok.clone(),
            Json(MaterialsSsoConfigUpdate {
                enabled: true,
                portal_url: "http://10.144.144.1:8088/wz".into(),
                sso_secret: Some("db-saved-materials-sso-secret-9999".into()),
            }),
        )
        .await;
        assert!(non_admin_put.is_err());

        let saved = update_materials_config(
            State((pool.clone(), empty_cfg.clone())),
            admin_headers.clone(),
            Json(MaterialsSsoConfigUpdate {
                enabled: true,
                portal_url: "http://10.144.144.1:8088/wz".into(),
                sso_secret: Some("db-saved-materials-sso-secret-9999".into()),
            }),
        )
        .await
        .unwrap();
        let view = saved.0.data.unwrap();
        assert!(view.has_secret);
        assert_eq!(view.secret_source, "database");
        assert!(view.effective_ready);

        let ticket_from_db =
            issue_materials_ticket(State((pool.clone(), empty_cfg.clone())), headers_ok.clone())
                .await
                .unwrap();
        let db_data = ticket_from_db.0.data.unwrap();
        assert!(db_data
            .redirect_url
            .starts_with("http://10.144.144.1:8088/wz/sso?ticket="));
        let db_claims = verify_ticket(&db_data.ticket, "db-saved-materials-sso-secret-9999");
        assert_eq!(db_claims.username, "wz_user_ok");

        // 停用后应拒绝签发票据
        let _ = update_materials_config(
            State((pool.clone(), empty_cfg.clone())),
            admin_headers,
            Json(MaterialsSsoConfigUpdate {
                enabled: false,
                portal_url: "http://10.144.144.1:8088/wz".into(),
                sso_secret: None,
            }),
        )
        .await
        .unwrap();
        let disabled_err = issue_materials_ticket(State((pool, empty_cfg)), headers_ok).await;
        assert!(disabled_err.is_err());
    }
}
