use crate::config::AppConfig;
use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::user::{LoginRequest, LoginResponse, User, UserProfile};
use crate::repo::{audit_repo, oidc_repo, user_repo};
use chrono::{DateTime, Duration, Local, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use postgres_compat::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use uuid::Uuid;

const NORMAL_IDLE_MINUTES: i64 = 60;
const PUBLIC_ACCOUNT_IDLE_MINUTES: i64 = 1000;
const KEEP_SIGNED_IN_IDLE_MINUTES: i64 = 30 * 24 * 60;

/// JWT 签名密钥。优先使用 `JWT_SECRET` 环境变量；未配置时使用数据目录下自动生成并持久化的密钥文件。
/// v2.3.19：移除随安装包分发的固定默认密钥。旧密钥写在二进制里，任何人都能用它离线签发
/// 管理员 Token，属于无法通过改密撤销的后门。
fn jwt_secret() -> Result<String> {
    static CACHE: OnceLock<String> = OnceLock::new();
    if let Some(value) = CACHE.get() {
        return Ok(value.clone());
    }
    let secret = match std::env::var("JWT_SECRET") {
        Ok(value) if value.trim().len() >= 16 => value,
        _ => load_or_create_jwt_secret()?,
    };
    let _ = CACHE.set(secret.clone());
    Ok(secret)
}

/// 每套部署生成一次随机密钥并落盘，重启和升级后复用，避免已登录会话被动全部失效。
fn load_or_create_jwt_secret() -> Result<String> {
    let path = AppConfig::load().data_dir().join("jwt_secret");
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let value = existing.trim().to_string();
        if value.len() >= 32 {
            return Ok(value);
        }
    }
    let secret = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| AppError::Internal(format!("创建数据目录失败: {error}")))?;
    }
    std::fs::write(&path, &secret)
        .map_err(|error| AppError::Internal(format!("写入 JWT 密钥文件失败: {error}")))?;
    Ok(secret)
}

/// 启动阶段预生成密钥；数据目录不可写时立即失败，而不是等到第一次登录才发现。
pub fn init_jwt_secret() -> Result<()> {
    jwt_secret().map(|_| ())
}

/// JWT Claims
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Claims {
    pub sub: i64, // user id
    pub username: String,
    #[serde(default)]
    pub jti: String, // unique login session id
    pub is_admin: bool,
    #[serde(default)]
    pub role_id: Option<i64>,
    #[serde(default)]
    pub permissions: Vec<String>,
    pub exp: usize, // expiry
    pub iat: usize, // issued at
}

/// 生成 JWT token（同时加载用户所属角色的权限点写入 claims）
fn generate_token(user: &User, now: DateTime<Utc>, expires_at: DateTime<Utc>) -> Result<String> {
    // 管理员视为拥有全部权限（通配 `*`），绕过所有门控
    let permissions: Vec<String> = if user.is_admin {
        vec!["*".to_string()]
    } else {
        user.permissions.clone()
    };
    let claims = Claims {
        sub: user.id,
        username: user.username.clone(),
        jti: Uuid::new_v4().to_string(),
        is_admin: user.is_admin,
        role_id: user.role_id,
        permissions,
        exp: expires_at.timestamp() as usize,
        iat: now.timestamp() as usize,
    };
    let secret = jwt_secret()?;
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|e| AppError::Internal(format!("Token 生成失败: {}", e)))
}

/// 验证 JWT token 并返回 Claims
pub fn verify_token(token: &str) -> Result<Claims> {
    let secret = jwt_secret()?;
    decode::<Claims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &Validation::default(),
    )
    .map(|data| data.claims)
    .map_err(|e| match e.kind() {
        jsonwebtoken::errors::ErrorKind::ExpiredSignature => {
            AppError::Validation("登录已过期，请重新登录".into())
        }
        _ => AppError::Validation("无效的登录凭证".into()),
    })
}

/// 验证密码
/// Verify both the JWT signature and the server-side login session.
/// Removing a row from user_sessions immediately revokes the corresponding token.
pub fn verify_active_token(pool: &DbPool, token: &str) -> Result<Claims> {
    let conn = pool.get()?;
    verify_active_token_on_conn(&conn, token)
}

pub fn verify_active_token_on_conn(
    conn: &postgres_compat::Connection,
    token: &str,
) -> Result<Claims> {
    let claims = verify_token(token)?;
    let issuer = configured_oidc_issuer();
    // Read-only validity check first so concurrent page requests do not serialize
    // on the user_sessions row lock. Only renew when last_seen_at lags >= 2s or
    // non-OIDC expires_at lags the target sliding window by >= 3s.
    let session: Option<(Option<String>, String, Option<i64>, bool, bool)> = conn
        .query_row(
            "SELECT s.last_seen_at,
                    s.expires_at,
                    s.oidc_deadline,
                    COALESCE(s.keep_signed_in,0)<>0,
                    EXISTS(
                        SELECT 1 FROM labflow_effective_user_roles ur JOIN roles r ON r.id=ur.role_id
                        WHERE ur.user_id=s.user_id
                          AND labflow_role_purpose(r.role_purpose,r.system_key,r.is_system)<>'personal'
                    )
               FROM user_sessions s
              WHERE s.user_id=?1 AND s.token=?2 AND datetime(s.expires_at)>datetime('now')
                AND ((s.oidc_deadline IS NULL AND NOT EXISTS (
                     SELECT 1 FROM labflow_oidc_bindings b WHERE b.user_id=s.user_id
                )) OR (s.oidc_deadline>EXTRACT(EPOCH FROM clock_timestamp()) AND EXISTS (
                     SELECT 1 FROM labflow_oidc_bindings b JOIN labflow_oidc_eligible_users u ON u.id=b.user_id
                     WHERE b.user_id=s.user_id AND b.issuer=?3 AND b.confirmed
                )))",
            postgres_compat::params![claims.sub, token, issuer.as_deref()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .optional()?;
    let Some((current_last_seen, current_expires, oidc_deadline, keep_signed_in, is_public)) =
        session
    else {
        return Err(AppError::Forbidden(
            "该登录已在其他设备退出或已过期，请重新登录".into(),
        ));
    };

    let now = Local::now();
    let now_naive = now.naive_local();
    let target_minutes = if oidc_deadline.is_some() {
        None
    } else if keep_signed_in {
        Some(KEEP_SIGNED_IN_IDLE_MINUTES)
    } else if is_public {
        Some(PUBLIC_ACCOUNT_IDLE_MINUTES)
    } else {
        Some(NORMAL_IDLE_MINUTES)
    };
    let needs_last_seen_update = current_last_seen
        .as_deref()
        .and_then(|value| chrono::NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S").ok())
        .is_none_or(|parsed| {
            let delta = (now_naive - parsed).num_seconds();
            !(0..2).contains(&delta)
        });
    let needs_expiry_update = target_minutes.is_some_and(|minutes| {
        let target = now_naive + Duration::minutes(minutes);
        chrono::NaiveDateTime::parse_from_str(&current_expires, "%Y-%m-%d %H:%M:%S")
            .ok()
            .is_none_or(|parsed| {
                let delta = (target - parsed).num_seconds();
                !(0..3).contains(&delta)
            })
    });
    if !needs_last_seen_update && !needs_expiry_update {
        return Ok(claims);
    }

    // Validate and renew atomically: a revoked or expired session is never recreated.
    // Keep the legacy local-clock timestamps and all three idle timeout policies.
    let last_seen_at = now.format("%Y-%m-%d %H:%M:%S").to_string();
    let expiry = |minutes| {
        (now + Duration::minutes(minutes))
            .format("%Y-%m-%d %H:%M:%S")
            .to_string()
    };
    let active_user: Option<i64> = conn
        .query_row(
            "UPDATE user_sessions SET last_seen_at=?1,expires_at=CASE
            WHEN oidc_deadline IS NOT NULL THEN expires_at
            WHEN COALESCE(keep_signed_in,0)<>0 THEN ?2
            WHEN EXISTS(
                SELECT 1 FROM labflow_effective_user_roles ur JOIN roles r ON r.id=ur.role_id
                WHERE ur.user_id=user_sessions.user_id
                  AND labflow_role_purpose(r.role_purpose,r.system_key,r.is_system)<>'personal'
            ) THEN ?3 ELSE ?4 END
         WHERE user_id=?5 AND token=?6 AND datetime(expires_at)>datetime('now')
           AND ((oidc_deadline IS NULL AND NOT EXISTS (
                SELECT 1 FROM labflow_oidc_bindings b WHERE b.user_id=user_sessions.user_id
           )) OR (oidc_deadline>EXTRACT(EPOCH FROM clock_timestamp()) AND EXISTS (
                SELECT 1 FROM labflow_oidc_bindings b JOIN labflow_oidc_eligible_users u ON u.id=b.user_id
                WHERE b.user_id=user_sessions.user_id AND b.issuer=?7 AND b.confirmed
           )))
         RETURNING user_id",
            postgres_compat::params![
                last_seen_at,
                expiry(KEEP_SIGNED_IN_IDLE_MINUTES),
                expiry(PUBLIC_ACCOUNT_IDLE_MINUTES),
                expiry(NORMAL_IDLE_MINUTES),
                claims.sub,
                token,
                issuer
            ],
            |row| row.get(0),
        )
        .optional()?;
    if active_user.is_none() {
        return Err(AppError::Forbidden(
            "该登录已在其他设备退出或已过期，请重新登录".into(),
        ));
    }
    Ok(claims)
}

pub(crate) fn oidc_enabled() -> bool {
    std::env::var("LABFLOW_OIDC_ENABLED").as_deref() == Ok("1")
}

pub(crate) fn configured_oidc_issuer() -> Option<String> {
    oidc_enabled()
        .then(|| std::env::var("LABFLOW_OIDC_ISSUER").ok())
        .flatten()
}

pub fn revoke_oidc_sessions_at_startup(pool: &DbPool) -> Result<()> {
    pool.get()?.execute(
        "DELETE FROM user_sessions WHERE oidc_deadline IS NOT NULL",
        [],
    )?;
    Ok(())
}

fn session_idle_minutes(
    conn: &postgres_compat::Connection,
    user_id: i64,
    keep_signed_in: bool,
) -> Result<i64> {
    if keep_signed_in {
        return Ok(KEEP_SIGNED_IN_IDLE_MINUTES);
    }
    let is_public: bool = conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM labflow_effective_user_roles ur JOIN roles r ON r.id=ur.role_id
            WHERE ur.user_id=?1
              AND labflow_role_purpose(r.role_purpose,r.system_key,r.is_system)<>'personal'
        )",
        [user_id],
        |row| row.get(0),
    )?;
    Ok(if is_public {
        PUBLIC_ACCOUNT_IDLE_MINUTES
    } else {
        NORMAL_IDLE_MINUTES
    })
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    bcrypt::verify(password, hash).unwrap_or(false)
}

/// 哈希密码
pub fn hash_password(password: &str) -> Result<String> {
    bcrypt::hash(password, bcrypt::DEFAULT_COST)
        .map_err(|e| AppError::Internal(format!("密码哈希失败: {}", e)))
}

/// v2.3.19 登录失败限流：同一账号连续失败 5 次后锁定 15 分钟。
/// ponytail: 进程内计数，重启即清空；当前为单实例部署，多实例需改为共享存储。
const LOGIN_MAX_FAILURES: u32 = 5;
const LOGIN_LOCK_MINUTES: i64 = 15;

type LoginFailures =
    std::sync::Mutex<std::collections::HashMap<String, (u32, chrono::DateTime<Utc>)>>;

fn login_failures() -> &'static LoginFailures {
    static FAILURES: OnceLock<LoginFailures> = OnceLock::new();
    FAILURES.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn login_lock_remaining(username: &str) -> Option<i64> {
    let mut guard = login_failures().lock().ok()?;
    let (count, last) = *guard.get(username)?;
    if count < LOGIN_MAX_FAILURES {
        return None;
    }
    let until = last + Duration::minutes(LOGIN_LOCK_MINUTES);
    let now = Utc::now();
    if now >= until {
        guard.remove(username);
        return None;
    }
    Some((until - now).num_minutes() + 1)
}

fn record_login_failure(username: &str) {
    if let Ok(mut guard) = login_failures().lock() {
        let entry = guard.entry(username.to_string()).or_insert((0, Utc::now()));
        entry.0 += 1;
        entry.1 = Utc::now();
    }
}

fn clear_login_failures(username: &str) {
    if let Ok(mut guard) = login_failures().lock() {
        guard.remove(username);
    }
}

pub(crate) fn confirm_current_password(user: &User, password: &str) -> Result<()> {
    if let Some(minutes) = login_lock_remaining(&user.username) {
        return Err(AppError::Validation(format!(
            "密码验证失败次数过多，请在 {minutes} 分钟后重试"
        )));
    }
    if password.is_empty() || !verify_password(password, &user.password) {
        record_login_failure(&user.username);
        return Err(AppError::Forbidden("当前管理员密码不正确".into()));
    }
    clear_login_failures(&user.username);
    Ok(())
}

/// 登录：验证用户名密码，返回 token + user 信息
pub fn login(pool: &DbPool, req: &LoginRequest) -> Result<LoginResponse> {
    if let Some(minutes) = login_lock_remaining(&req.username) {
        return Err(AppError::Validation(format!(
            "登录失败次数过多，请在 {minutes} 分钟后重试"
        )));
    }
    let user = match user_repo::find_by_username(pool, &req.username)? {
        Some(user) => user,
        None => {
            record_login_failure(&req.username);
            return Err(AppError::Validation("用户名或密码错误".into()));
        }
    };

    if !user.is_active {
        return Err(AppError::Validation("该账号已被停用".into()));
    }

    if !verify_password(&req.password, &user.password) {
        record_login_failure(&req.username);
        return Err(AppError::Validation("用户名或密码错误".into()));
    }
    clear_login_failures(&req.username);

    create_login_response(
        pool,
        user,
        req.keep_signed_in,
        req.device_id.as_deref(),
        req.device_name.as_deref(),
    )
}

/// Start a login session for an already authenticated user.
/// A user may retain at most two active sessions; the oldest is revoked first.
pub fn create_login_response<'a>(
    pool: &DbPool,
    user: User,
    source: impl Into<LoginSource<'a>>,
    device_id: Option<&str>,
    device_name: Option<&str>,
) -> Result<LoginResponse> {
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    oidc_repo::lock_user(&tx, user.id)?;
    let authenticated = user_repo::find_by_id_on_conn(&tx, user.id)?
        .filter(|current| current.is_active)
        .ok_or_else(|| AppError::Forbidden("该账号已停用".into()))?;
    let now = Utc::now();
    let (keep_signed_in, oidc_deadline) = match source.into() {
        LoginSource::Password(keep_signed_in) => {
            if tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM labflow_oidc_bindings WHERE user_id=?1)",
                [user.id],
                |row| row.get::<_, bool>(0),
            )? {
                return Err(AppError::Forbidden(
                    "该试点账号请使用统一登录，不能使用本地密码".into(),
                ));
            }
            if authenticated.password != user.password || authenticated.username != user.username {
                return Err(AppError::Forbidden("登录凭据已变更，请重新登录".into()));
            }
            (keep_signed_in, None)
        }
        LoginSource::Oidc {
            issuer,
            subject,
            deadline,
        } => {
            if deadline <= now.timestamp()
                || configured_oidc_issuer().as_deref() != Some(issuer)
                || oidc_repo::find_user(&tx, issuer, subject)? != Some(user.id)
            {
                return Err(AppError::Forbidden(
                    "中心身份未绑定、账号不可用或统一登录已过期".into(),
                ));
            }
            (false, Some(deadline))
        }
    };
    let user = authenticated;
    let absolute_expiry = match oidc_deadline {
        Some(deadline) => DateTime::from_timestamp(deadline, 0)
            .ok_or_else(|| AppError::Internal("统一登录截止时间无效".into()))?,
        None if keep_signed_in => now + Duration::days(30),
        None => now + Duration::hours(24),
    };
    let token = generate_token(&user, now, absolute_expiry)?;
    let device_id = device_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("legacy-{}", Uuid::new_v4()));
    let device_name = device_name
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("未知设备");
    // Session timestamps are stored as timezone-free text because the legacy
    // schema is shared with SQLite-compatible queries. Keep them in the same
    // local clock as PostgreSQL's datetime('now') compatibility expression.
    let now = now.with_timezone(&Local);
    let expires_at = if oidc_deadline.is_some() {
        absolute_expiry.with_timezone(&Local)
    } else {
        now + Duration::minutes(session_idle_minutes(&tx, user.id, keep_signed_in)?)
    };
    let expires_at = expires_at.format("%Y-%m-%d %H:%M:%S").to_string();
    let last_seen_at = now.format("%Y-%m-%d %H:%M:%S").to_string();

    tx.execute(
        "DELETE FROM user_sessions
         WHERE user_id = ?1 AND datetime(expires_at) <= datetime('now')",
        [user.id],
    )?;
    // Re-login on the same browser/device replaces that device's token and
    // does not consume another concurrent-device slot.
    tx.execute(
        "DELETE FROM user_sessions WHERE user_id=?1 AND device_id=?2",
        postgres_compat::params![user.id, device_id],
    )?;
    tx.execute(
        "INSERT INTO user_sessions (user_id, token, expires_at, keep_signed_in, last_seen_at, device_id, device_name, oidc_deadline)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        postgres_compat::params![
            user.id,
            token,
            expires_at,
            if keep_signed_in { 1 } else { 0 },
            last_seen_at,
            device_id,
            device_name,
            oidc_deadline
        ],
    )?;
    tx.execute(
        "DELETE FROM user_sessions
         WHERE user_id = ?1
           AND id NOT IN (
               SELECT id FROM user_sessions
               WHERE user_id = ?1
               ORDER BY datetime(created_at) DESC, id DESC
               LIMIT 2
           )",
        [user.id],
    )?;
    if oidc_deadline.is_some() {
        audit_repo::log_actor_on_conn(
            &tx,
            "oidc_login",
            "labflow_oidc_bindings",
            Some(user.id),
            user.id,
            &user.username,
            "中心认证及准入校验成功",
            "shared",
        )?;
    }
    tx.commit()?;

    Ok(LoginResponse {
        token,
        user: UserProfile::new(user, true),
    })
}

pub enum LoginSource<'a> {
    Password(bool),
    Oidc {
        issuer: &'a str,
        subject: &'a str,
        deadline: i64,
    },
}

impl From<bool> for LoginSource<'_> {
    fn from(keep_signed_in: bool) -> Self {
        Self::Password(keep_signed_in)
    }
}

/// 登出：删除会话
pub fn logout(pool: &DbPool, token: &str) -> Result<()> {
    let conn = pool.get()?;
    conn.execute("DELETE FROM user_sessions WHERE token = ?1", [token])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_renewal_preserves_timeouts_expiry_and_revocation() {
        let pool = crate::db::init_pool("postgres-test");
        crate::db::test_migrations::run(&pool.get().unwrap()).unwrap();
        for (index, keep_signed_in, role_key, idle_minutes) in [
            (0, false, None, NORMAL_IDLE_MINUTES),
            (1, true, None, KEEP_SIGNED_IN_IDLE_MINUTES),
            (
                2,
                false,
                Some("rd_public_account"),
                PUBLIC_ACCOUNT_IDLE_MINUTES,
            ),
            (
                3,
                false,
                Some("analysis_public_account"),
                PUBLIC_ACCOUNT_IDLE_MINUTES,
            ),
        ] {
            let user_id = {
                let conn = pool.get().unwrap();
                conn.execute("INSERT INTO users(username,password,is_admin,is_active) VALUES(?1,'unused',0,1)", [format!("renewal-user-{index}")]).unwrap();
                let id = conn.last_insert_rowid();
                if let Some(key) = role_key {
                    assert!(conn.execute("INSERT INTO user_roles(user_id,role_id) SELECT ?1,id FROM roles WHERE system_key=?2", postgres_compat::params![id,key]).unwrap()>0);
                }
                id
            };
            let user = user_repo::find_by_id(&pool, user_id).unwrap().unwrap();
            let response = create_login_response(
                &pool,
                user,
                keep_signed_in,
                Some("renewal-device"),
                Some("test"),
            )
            .unwrap();
            assert!(verify_active_token(&pool, &response.token).is_ok());
            let expiry: String = pool
                .get()
                .unwrap()
                .query_row(
                    "SELECT expires_at FROM user_sessions WHERE token=?1",
                    [&response.token],
                    |row| row.get(0),
                )
                .unwrap();
            let remaining = (chrono::NaiveDateTime::parse_from_str(&expiry, "%Y-%m-%d %H:%M:%S")
                .unwrap()
                - Local::now().naive_local())
            .num_seconds();
            assert!(
                (idle_minutes * 60 - 5..=idle_minutes * 60).contains(&remaining),
                "wrong timeout for {role_key:?}: {remaining}"
            );
            pool.get()
                .unwrap()
                .execute(
                    "UPDATE user_sessions SET expires_at='2000-01-01 00:00:00' WHERE token=?1",
                    [&response.token],
                )
                .unwrap();
            assert!(verify_active_token(&pool, &response.token).is_err());
            let persisted: String = pool
                .get()
                .unwrap()
                .query_row(
                    "SELECT expires_at FROM user_sessions WHERE token=?1",
                    [&response.token],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(persisted, "2000-01-01 00:00:00");
            logout(&pool, &response.token).unwrap();
            assert!(verify_active_token(&pool, &response.token).is_err());
        }
    }

    #[test]
    fn live_authentication_observes_permission_revocation_and_account_disable() {
        let pool = crate::db::init_pool("postgres-test");
        crate::db::test_migrations::run(&pool.get().unwrap()).unwrap();
        let (user_id, role_id) = {
            let conn = pool.get().unwrap();
            conn.execute(
                "INSERT INTO roles(name,is_system) VALUES('live-permission-role',0)",
                [],
            )
            .unwrap();
            let role_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO role_permissions(role_id,permission_key) VALUES(?1,'entry:workload')",
                [role_id],
            )
            .unwrap();
            conn.execute("INSERT INTO users(username,password,is_admin,is_active,role_id) VALUES('live-permission-user','unused',0,1,?1)", [role_id]).unwrap();
            let user_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO user_roles(user_id,role_id) VALUES(?1,?2)",
                [user_id, role_id],
            )
            .unwrap();
            (user_id, role_id)
        };
        let user = user_repo::find_by_id(&pool, user_id).unwrap().unwrap();
        let response = create_login_response(
            &pool,
            user,
            false,
            Some("live-permission-device"),
            Some("test"),
        )
        .unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {}", response.token).parse().unwrap(),
        );
        assert!(crate::service::authz_service::authenticate(&pool, &headers)
            .unwrap()
            .has_permission("entry:workload"));
        pool.get()
            .unwrap()
            .execute("DELETE FROM role_permissions WHERE role_id=?1", [role_id])
            .unwrap();
        assert!(
            !crate::service::authz_service::authenticate(&pool, &headers)
                .unwrap()
                .has_permission("entry:workload")
        );
        pool.get()
            .unwrap()
            .execute("UPDATE users SET is_active=0 WHERE id=?1", [user_id])
            .unwrap();
        assert!(matches!(
            crate::service::authz_service::authenticate(&pool, &headers),
            Err(AppError::Forbidden(_))
        ));
    }

    #[test]
    fn third_login_revokes_the_oldest_session() {
        let pool = crate::db::init_pool("postgres-test");
        crate::db::test_migrations::run(&pool.get().unwrap()).unwrap();
        let request = LoginRequest {
            username: "admin".into(),
            password: "admin123".into(),
            keep_signed_in: false,
            device_id: Some("device-1".into()),
            device_name: Some("test-1".into()),
        };

        let first = login(&pool, &request).unwrap();
        let second = login(
            &pool,
            &LoginRequest {
                device_id: Some("device-2".into()),
                device_name: Some("test-2".into()),
                ..request
            },
        )
        .unwrap();
        let third = login(
            &pool,
            &LoginRequest {
                username: "admin".into(),
                password: "admin123".into(),
                keep_signed_in: false,
                device_id: Some("device-3".into()),
                device_name: Some("test-3".into()),
            },
        )
        .unwrap();

        assert_ne!(first.token, second.token);
        assert_ne!(second.token, third.token);
        assert!(verify_active_token(&pool, &first.token).is_err());
        assert!(verify_active_token(&pool, &second.token).is_ok());
        assert!(verify_active_token(&pool, &third.token).is_ok());

        let count: i64 = pool
            .get()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM user_sessions WHERE user_id = ?1",
                [third.user.user.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
    }

    #[test]
    fn repeated_login_on_same_device_replaces_only_that_session() {
        let pool = crate::db::init_pool("postgres-test");
        crate::db::test_migrations::run(&pool.get().unwrap()).unwrap();
        let request = LoginRequest {
            username: "admin".into(),
            password: "admin123".into(),
            keep_signed_in: false,
            device_id: Some("browser-a".into()),
            device_name: Some("Browser A".into()),
        };
        let first = login(&pool, &request).unwrap();
        let second = login(&pool, &request).unwrap();
        assert!(verify_active_token(&pool, &first.token).is_err());
        assert!(verify_active_token(&pool, &second.token).is_ok());
        let count: i64 = pool
            .get()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM user_sessions WHERE user_id=?1",
                [second.user.user.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn keep_signed_in_creates_a_persistent_session_and_long_token() {
        let pool = crate::db::init_pool("postgres-test");
        crate::db::test_migrations::run(&pool.get().unwrap()).unwrap();
        let response = login(
            &pool,
            &LoginRequest {
                username: "admin".into(),
                password: "admin123".into(),
                keep_signed_in: true,
                device_id: Some("remembered-device".into()),
                device_name: Some("Remembered Device".into()),
            },
        )
        .unwrap();

        let conn = pool.get().unwrap();
        let persisted: i64 = conn
            .query_row(
                "SELECT keep_signed_in FROM user_sessions WHERE token=?1",
                [&response.token],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(persisted, 1);

        let claims = verify_token(&response.token).unwrap();
        assert!(claims.exp as i64 >= (Utc::now() + Duration::days(29)).timestamp());
    }
}
