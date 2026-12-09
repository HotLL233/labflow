use crate::config::AppConfig;
use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::ApiResponse;
use crate::repo::{audit_repo, user_repo};
use crate::service::{auth_service, authz_service};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::post,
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

fn require_sso_secret(config: &AppConfig) -> Result<&str> {
    let secret = config
        .materials_sso_secret
        .as_deref()
        .map(str::trim)
        .filter(|value| value.len() >= MIN_SECRET_LEN)
        .ok_or_else(|| {
            AppError::Internal(
                "未配置有效的物资管理单点密钥 LABFLOW_MATERIALS_SSO_SECRET（至少 16 个字符）"
                    .into(),
            )
        })?;
    Ok(secret)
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
    let secret = require_sso_secret(&config)?;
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
    let portal_base = config
        .materials_portal_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("/wz");
    let redirect_url = format!("{}/sso?ticket={ticket}", portal_base.trim_end_matches('/'));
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
    let Ok(secret) = require_sso_secret(&config) else {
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
        let ticket_res = issue_materials_ticket(State((pool.clone(), cfg.clone())), headers_ok)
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
            State((pool, cfg)),
            internal_headers,
            Json(InternalVerifyRequest {
                username: "wz_user_denied".into(),
                password: "pass1234".into(),
            }),
        )
        .await
        .into_response();
        assert_eq!(verify_no_perm.status(), StatusCode::FORBIDDEN);
    }
}
