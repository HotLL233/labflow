use crate::config::AppConfig;
use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::trash::DeleteReasonRequest;
use crate::models::user::{LoginRequest, User, UserCreate, UserProfile, UserUpdate};
use crate::models::ApiResponse;
use crate::repo::{role_repo, user_repo};
use crate::service::auth_service;
use crate::service::authz_service::{
    self, AuthContext, ROLE_ANALYSIS_LEADER, ROLE_KEY_ANALYSIS_PUBLIC_ACCOUNT,
    ROLE_KEY_LEGACY_PUBLIC_ACCOUNT, ROLE_KEY_RD_PUBLIC_ACCOUNT, ROLE_RD_LEADER, ROLE_RD_SENDER,
    ROLE_SYSTEM_ADMIN,
};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::{header, HeaderMap, Response, StatusCode},
    Json, Router,
};
use calamine::{open_workbook_from_rs, DataType, Reader};
use postgres_compat::OptionalExtension;
use rust_xlsxwriter::{
    Color, DataValidation, Format, FormatAlign, FormatBorder, Workbook, XlsxError,
};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    io::Cursor,
    sync::Arc,
};

pub fn router(pool: DbPool, config: Arc<AppConfig>) -> Router {
    Router::new()
        .route("/api/users/login", axum::routing::post(login))
        .route("/api/users/me", axum::routing::get(me))
        .route(
            "/api/users/me/employee-no-request",
            axum::routing::put(request_employee_no),
        )
        .route(
            "/api/users/:id/employee-no-review",
            axum::routing::post(review_employee_no),
        )
        .route("/api/users/logout", axum::routing::post(logout))
        .route(
            "/api/users/change-password",
            axum::routing::put(change_password),
        )
        .route(
            "/api/users",
            axum::routing::get(list_users).post(create_user),
        )
        .route("/api/users/export", axum::routing::get(export_users))
        .route(
            "/api/users/role-options",
            axum::routing::get(user_role_options),
        )
        .route("/api/users/rd-senders", axum::routing::get(list_rd_senders))
        .route(
            "/api/users/work-detectors",
            axum::routing::get(list_work_detectors),
        )
        .route(
            "/api/users/analysis-public-scope",
            axum::routing::get(analysis_public_scope),
        )
        .route(
            "/api/users/:id",
            axum::routing::put(update_user).delete(delete_user),
        )
        .route(
            "/api/users/import/template",
            axum::routing::get(download_user_import_template),
        )
        .route(
            "/api/users/import",
            axum::routing::post(import_users).layer(DefaultBodyLimit::max(50 * 1024 * 1024)),
        )
        .with_state((pool, config))
}

async fn user_role_options(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<crate::models::role::RoleOption>>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    require_user_manager(&ctx)?;
    let roles = role_repo::list_options(&pool)?
        .into_iter()
        .filter(|r| {
            ctx.is_system_admin()
                || (r.role_purpose == "personal"
                    && matches!(
                        r.identity_key.as_str(),
                        "analyst" | "rd_sender" | "rd_leader"
                    ))
        })
        .collect();
    Ok(Json(ApiResponse::ok(roles)))
}

#[derive(Deserialize)]
struct RdSenderQuery {
    group_id: i64,
}

#[derive(Deserialize)]
struct WorkDetectorQuery {
    group_id: i64,
}

/// Candidate list for the controlled "actual sender" selector in RD entry.
/// This endpoint deliberately avoids exposing the administrator user directory.
async fn list_rd_senders(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
    Query(query): Query<RdSenderQuery>,
) -> Result<Json<ApiResponse<Vec<User>>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    if !ctx.has_permission("entry:sample") {
        return Err(AppError::Forbidden("无研发送样权限".into()));
    }
    if !authz_service::rd_group_allowed(&pool, &ctx, query.group_id)? {
        return Err(AppError::Forbidden("无权查看该实验室送样人员".into()));
    }
    Ok(Json(ApiResponse::ok(user_repo::list_rd_senders_by_group(
        &pool,
        query.group_id,
    )?)))
}

/// Candidate list for the controlled "actual detector" selector in analysis entry.
async fn list_work_detectors(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
    Query(query): Query<WorkDetectorQuery>,
) -> Result<Json<ApiResponse<Vec<User>>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    authz_service::require_permission(&ctx, "entry:workload")?;
    if !ctx.can_view_workload_scope() {
        authz_service::require_permission(&ctx, "records:work:select-detector")?;
    }
    if !authz_service::work_group_allowed(&pool, &ctx, query.group_id)? {
        return Err(AppError::Forbidden("无权在该实验室选择检测人员".into()));
    }
    let allowed_division_ids = authz_service::work_allowed_division_ids(&pool, &ctx)?;
    let mut users = user_repo::list_work_detectors(&pool)?;
    if let Some(allowed) = allowed_division_ids {
        users.retain(|u| {
            u.division_id.is_some_and(|d| allowed.contains(&d))
                || u.division_ids.iter().any(|d| allowed.contains(d))
                || u.business_division_ids.iter().any(|d| allowed.contains(d))
        });
    }
    Ok(Json(ApiResponse::ok(users)))
}

/// Account-card data for the analysis public-account portal.
async fn analysis_public_scope(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<crate::models::user::AnalysisPublicAccountScope>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    authz_service::require_permission(&ctx, "entry:workload")?;
    authz_service::require_permission(&ctx, "records:work:portal-scoped")?;
    if !ctx.is_analysis_public_account() {
        return Err(AppError::Forbidden(
            "仅分析检测公共账号可查看账号范围".into(),
        ));
    }
    Ok(Json(ApiResponse::ok(
        user_repo::analysis_public_account_scope(&pool, ctx.user.id)?,
    )))
}

/// 从 HeaderMap 中提取 JWT claims
fn extract_claims_from_headers(pool: &DbPool, headers: &HeaderMap) -> Result<auth_service::Claims> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or_else(|| AppError::Validation("未提供登录凭证".into()))?;
    auth_service::verify_active_token(pool, token)
}

/// POST /api/users/login — 登录
async fn login(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    Json(body): Json<LoginRequest>,
) -> Result<Json<ApiResponse<crate::models::user::LoginResponse>>> {
    let resp = auth_service::login(&pool, &body)?;
    Ok(Json(ApiResponse::ok(resp)))
}

/// GET /api/users/me — 获取当前用户信息
async fn me(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<UserProfile>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(UserProfile::new(ctx.user, true))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmployeeNoRequest {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    employee_no: Option<String>,
}

async fn request_employee_no(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
    Json(body): Json<EmployeeNoRequest>,
) -> Result<Json<ApiResponse<UserProfile>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    let user = user_repo::request_employee_no(&pool, ctx.user.id, body.employee_no.as_deref())?;
    Ok(Json(ApiResponse::ok(UserProfile::new(user, true))))
}

#[derive(Deserialize)]
struct EmployeeNoReview {
    pending_employee_no: String,
    approve: bool,
}

async fn review_employee_no(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(body): Json<EmployeeNoReview>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    if !ctx.is_system_admin() {
        return Err(AppError::Forbidden("仅系统管理员可审核工号".into()));
    }
    user_repo::review_employee_no(
        &pool,
        id,
        &body.pending_employee_no,
        body.approve,
        ctx.user.id,
    )?;
    Ok(Json(ApiResponse::ok(())))
}

/// GET /api/users — 用户列表（管理员）
async fn list_users(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<UserProfile>>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    require_user_manager(&ctx)?;
    let users = user_repo::list_all(&pool)?
        .into_iter()
        .map(|user| UserProfile::new(user, ctx.is_system_admin()))
        .collect();
    Ok(Json(ApiResponse::ok(users)))
}

/// GET /api/users/export - export current users using the active role model.
async fn export_users(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Response<Body>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    require_user_manager(&ctx)?;
    let users = user_repo::list_non_deleted(&pool)?;
    let role_map = role_repo::list_all(&pool)?
        .into_iter()
        .map(|role| (role.name.clone(), role))
        .collect::<HashMap<_, _>>();
    let conn = pool.get()?;
    let role_modules = role_import_modules_on_conn(&conn)?;
    let rows = users
        .iter()
        .map(|user| {
            let module = export_user_module_cached(&role_modules, &role_map, user);
            let expected_role_module = match module {
                UserExportModule::Rd => UserImportModule::Rd,
                UserExportModule::Work => UserImportModule::Work,
            };
            let mut divisions_ordered = Vec::new();
            if let Some(primary) = user
                .primary_division_name
                .as_ref()
                .filter(|v| !v.is_empty())
            {
                divisions_ordered.push(primary.clone());
            }
            for name in &user.division_names {
                if !name.is_empty() && !divisions_ordered.contains(name) {
                    divisions_ordered.push(name.clone());
                }
            }
            if divisions_ordered.is_empty() {
                if let Some(div) = user.division_name.as_ref().filter(|v| !v.is_empty()) {
                    divisions_ordered.push(div.clone());
                }
            }
            let group = if matches!(module, UserExportModule::Rd) {
                if !user.group_names.is_empty() {
                    user.group_names.join("、")
                } else {
                    user.group_name.clone().unwrap_or_default()
                }
            } else {
                String::new()
            };
            let mut roles = Vec::new();
            for role_name in &user.role_names {
                let role_module = role_map
                    .get(role_name)
                    .and_then(|role| role_modules.get(&role.id).copied().flatten());
                if role_module.is_none() || role_module == Some(expected_role_module) {
                    roles.push(role_name.clone());
                }
            }
            Ok(UserExportRow {
                module,
                username: user.username.clone(),
                employee_no: user.employee_no.clone().unwrap_or_default(),
                division: divisions_ordered.join("、"),
                group,
                roles,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let bytes = build_user_export_workbook(&rows).map_err(|e| AppError::Internal(e.to_string()))?;
    let filename = format!("用户列表_v{}.xlsx", env!("CARGO_PKG_VERSION"));
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        .header(
            header::CONTENT_DISPOSITION,
            format!(
                "attachment; filename*=UTF-8''{}",
                url_escape::encode_component(&filename)
            ),
        )
        .body(Body::from(bytes))
        .map_err(|e| AppError::Internal(e.to_string()))?)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UserExportModule {
    Rd,
    Work,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UserExportRow {
    module: UserExportModule,
    username: String,
    employee_no: String,
    division: String,
    group: String,
    roles: Vec<String>,
}

fn export_user_module_cached(
    role_modules: &HashMap<i64, Option<UserImportModule>>,
    role_map: &HashMap<String, crate::models::role::Role>,
    user: &User,
) -> UserExportModule {
    let mut has_rd_role = false;
    let mut has_work_role = false;
    for role_name in &user.role_names {
        if let Some(role) = role_map.get(role_name) {
            match role_modules.get(&role.id).copied().flatten() {
                Some(UserImportModule::Rd) => has_rd_role = true,
                Some(UserImportModule::Work) => has_work_role = true,
                None => {}
            }
        }
    }
    if has_rd_role
        || (!has_work_role && (!user.group_names.is_empty() || user.group_name.is_some()))
    {
        UserExportModule::Rd
    } else {
        UserExportModule::Work
    }
}

fn role_import_modules_on_conn(
    conn: &postgres_compat::Connection,
) -> Result<HashMap<i64, Option<UserImportModule>>> {
    let mut stmt = conn.prepare(
        "SELECT r.id,
                labflow_role_purpose(r.role_purpose,r.system_key,r.is_system),
                labflow_role_identity(r.system_key,r.is_system,t.identity_key,r.name)
           FROM roles r
           LEFT JOIN role_templates t ON t.id=r.template_id
          WHERE r.deleted_at IS NULL",
    )?;
    let mut map = HashMap::new();
    for row in stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })? {
        let (id, purpose, identity) = row?;
        let module = if purpose == "public_analysis"
            || matches!(identity.as_str(), "analyst" | "analysis_leader")
        {
            Some(UserImportModule::Work)
        } else if purpose == "public_rd" || matches!(identity.as_str(), "rd_sender" | "rd_leader") {
            Some(UserImportModule::Rd)
        } else {
            None
        };
        map.insert(id, module);
    }
    Ok(map)
}

fn build_user_export_workbook(rows: &[UserExportRow]) -> std::result::Result<Vec<u8>, XlsxError> {
    let role_count = rows
        .iter()
        .map(|row| row.roles.len())
        .max()
        .unwrap_or(0)
        .max(5);
    let mut workbook = Workbook::new();
    let header_format = Format::new()
        .set_bold()
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x1976D2))
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Center)
        .set_text_wrap();
    let rd_rows = rows
        .iter()
        .filter(|row| row.module == UserExportModule::Rd)
        .collect::<Vec<_>>();
    let work_rows = rows
        .iter()
        .filter(|row| row.module == UserExportModule::Work)
        .collect::<Vec<_>>();
    write_user_export_sheet(
        &mut workbook,
        "研发送样用户导入",
        &rd_rows,
        true,
        role_count,
        &header_format,
    )?;
    write_user_export_sheet(
        &mut workbook,
        "分析检测用户导入",
        &work_rows,
        false,
        role_count,
        &header_format,
    )?;
    workbook.save_to_buffer()
}

fn write_user_export_sheet(
    workbook: &mut Workbook,
    name: &str,
    rows: &[&UserExportRow],
    is_rd: bool,
    role_count: usize,
    header_format: &Format,
) -> std::result::Result<(), XlsxError> {
    let sheet = workbook.add_worksheet();
    sheet.set_name(name)?;
    let fixed_headers = if is_rd {
        vec!["工号", "用户名*", "初始密码", "归属部门*", "所属实验室"]
    } else {
        vec!["工号", "用户名*", "初始密码", "主归属部门"]
    };
    let role_headers = (1..=role_count)
        .map(|index| format!("角色{index}"))
        .collect::<Vec<_>>();
    for (column, value) in fixed_headers.iter().enumerate() {
        sheet.write_with_format(0, column as u16, *value, header_format)?;
    }
    for (column, value) in role_headers.iter().enumerate() {
        sheet.write_with_format(
            0,
            (fixed_headers.len() + column) as u16,
            value,
            header_format,
        )?;
    }
    sheet.set_freeze_panes(1, 0)?;
    sheet.autofilter(0, 0, 1000, (fixed_headers.len() + role_count - 1) as u16)?;
    sheet.set_column_format(0, &Format::new().set_num_format("@"))?;
    for (row_index, row) in rows.iter().enumerate() {
        let row_index = (row_index + 1) as u32;
        sheet.write_string(row_index, 0, &row.employee_no)?;
        sheet.write_string(row_index, 1, &row.username)?;
        sheet.write_string(row_index, 2, "")?;
        sheet.write_string(row_index, 3, &row.division)?;
        let role_start = if is_rd {
            sheet.write_string(row_index, 4, &row.group)?;
            5
        } else {
            4
        };
        for (role_index, role) in row.roles.iter().enumerate() {
            sheet.write_string(row_index, (role_start + role_index) as u16, role)?;
        }
    }
    for (column, width) in (0..fixed_headers.len() + role_count).map(|column| {
        let width = if column == 0 {
            16.0
        } else if column == 1 {
            24.0
        } else if column == 2 {
            18.0
        } else {
            22.0
        };
        (column, width)
    }) {
        sheet.set_column_width(column as u16, width)?;
    }
    Ok(())
}

/// PUT /api/users/:id — 更新用户
/// POST /api/users - admin-only user creation with role_ids support.
async fn create_user(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
    Json(body): Json<UserCreate>,
) -> Result<Json<ApiResponse<User>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    require_user_manager(&ctx)?;
    if !ctx.is_system_admin()
        && user_repo::normalize_employee_no(body.employee_no.as_deref())?.is_some()
    {
        return Err(AppError::Forbidden("仅系统管理员可维护工号".into()));
    }
    if body.require_actual_submitter && !ctx.is_system_admin() {
        return Err(AppError::Forbidden(
            "仅系统管理员可配置实际送样人手填要求".into(),
        ));
    }

    if body.username.trim().is_empty() || body.password.is_empty() {
        return Err(AppError::Validation("用户名和密码不能为空".into()));
    }

    let mut body = body;
    let mut assigned = body.role_ids.clone();
    if let Some(role_id) = body.role_id {
        assigned.push(role_id);
    }
    assigned.sort_unstable();
    assigned.dedup();
    let role_keys = role_system_keys(&pool, &assigned)?;
    validate_leader_roles(&pool, &ctx, &assigned)?;
    let is_analysis_public_account = role_keys
        .iter()
        .any(|key| key == ROLE_KEY_ANALYSIS_PUBLIC_ACCOUNT);
    let is_other_public_account =
        has_public_account_role(&role_keys) && !is_analysis_public_account;
    let has_rd_role = role_is_rd(&pool, &assigned)?;
    let mut business_division_ids = if !body.business_division_ids.is_empty() {
        body.business_division_ids.clone()
    } else {
        body.division_ids.clone()
    };
    if is_analysis_public_account {
        if business_division_ids.is_empty()
            && body.primary_division_id.or(body.division_id).is_none()
        {
            return Err(AppError::Validation(
                "分析检测公共账号必须绑定至少一个所属部门".into(),
            ));
        }
    } else if !is_other_public_account
        && has_rd_role
        && body.group_ids.is_empty()
        && body.group_id.is_none()
    {
        return Err(AppError::Validation(
            "包含研发送样角色时必须设置所属实验室".into(),
        ));
    }
    if business_division_ids.is_empty() {
        if let Some(division_id) = body.division_id {
            business_division_ids.push(division_id);
        }
    }
    if body.group_ids.is_empty() {
        if let Some(group_id) = body.group_id {
            body.group_ids.push(group_id);
        }
    }
    business_division_ids = normalize_ids(&business_division_ids);
    let primary_division_id = body
        .primary_division_id
        .or(body.division_id)
        .or_else(|| business_division_ids.first().copied());
    if let Some(primary) = primary_division_id {
        if !business_division_ids.contains(&primary) {
            return Err(AppError::Validation(
                "主归属部门必须包含在可承担业务部门中".into(),
            ));
        }
    }
    body.business_division_ids = business_division_ids.clone();
    body.division_ids = business_division_ids;
    body.primary_division_id = primary_division_id;
    body.group_ids = normalize_ids(&body.group_ids);
    validate_user_affiliations(&pool, &body.division_ids, &body.group_ids)?;
    body.division_id = body.primary_division_id;
    body.group_id = body.group_ids.first().copied();
    body.role_id = assigned.first().copied();
    body.role_ids = assigned;
    let password_hash = auth_service::hash_password(&body.password)?;
    let user = user_repo::create(
        &pool,
        &body,
        &password_hash,
        Some((ctx.user.id, &ctx.user.username)),
    )?;
    Ok(Json(ApiResponse::ok(user)))
}

fn has_public_account_role(role_keys: &[String]) -> bool {
    role_keys.iter().any(|key| {
        matches!(
            key.as_str(),
            ROLE_KEY_LEGACY_PUBLIC_ACCOUNT
                | ROLE_KEY_RD_PUBLIC_ACCOUNT
                | ROLE_KEY_ANALYSIS_PUBLIC_ACCOUNT
        )
    })
}

fn role_names(pool: &DbPool, role_ids: &[i64]) -> Result<Vec<String>> {
    let conn = pool.get()?;
    let mut names = Vec::with_capacity(role_ids.len());
    for role_id in role_ids {
        let name = conn
            .query_row("SELECT name FROM roles WHERE id=?1", [role_id], |row| {
                row.get(0)
            })
            .map_err(|_| AppError::Validation("请选择有效角色".into()))?;
        names.push(name);
    }
    Ok(names)
}

fn role_system_keys(pool: &DbPool, role_ids: &[i64]) -> Result<Vec<String>> {
    let conn = pool.get()?;
    let mut keys = Vec::with_capacity(role_ids.len());
    for role_id in role_ids {
        let key: String = conn
            .query_row(
                "SELECT CASE labflow_role_purpose(role_purpose,system_key,is_system) WHEN 'public_rd' THEN 'rd_public_account' WHEN 'public_analysis' THEN 'analysis_public_account' ELSE CASE WHEN system_key IN ('public_account','rd_public_account','analysis_public_account') THEN '' ELSE COALESCE(system_key,'') END END FROM roles WHERE id=?1 AND deleted_at IS NULL",
                [role_id],
                |row| row.get(0),
            )
            .map_err(|_| AppError::Validation("请选择有效角色".into()))?;
        keys.push(key);
    }
    Ok(keys)
}

fn role_matches_identity(
    pool: &DbPool,
    role_ids: &[i64],
    _role_names: &[&str],
    template_names: &[&str],
) -> Result<bool> {
    if role_ids.is_empty() {
        return Ok(false);
    }
    let ids = role_ids
        .iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let templates = template_names
        .iter()
        .map(|name| match *name {
            "分析检测员模板" => "'analyst'",
            "分析检测组长模板" => "'analysis_leader'",
            "研发送样员模板" => "'rd_sender'",
            "研发送样组长模板" => "'rd_leader'",
            _ => "'ordinary'",
        })
        .collect::<Vec<_>>()
        .join(",");
    let conn = pool.get()?;
    conn.query_row(
        &format!(
            "SELECT EXISTS(
                SELECT 1
                  FROM roles r
                  LEFT JOIN role_templates rt ON rt.id=r.template_id
                 WHERE r.id IN ({ids})
                   AND labflow_role_identity(r.system_key,r.is_system,rt.identity_key,r.name) IN ({templates})
            )"
        ),
        [],
        |row| row.get(0),
    )
    .map_err(Into::into)
}

fn role_is_rd(pool: &DbPool, role_ids: &[i64]) -> Result<bool> {
    role_matches_identity(
        pool,
        role_ids,
        &[ROLE_RD_SENDER, ROLE_RD_LEADER],
        &["研发送样员模板", "研发送样组长模板"],
    )
}

fn role_is_analysis_leader(pool: &DbPool, role_ids: &[i64]) -> Result<bool> {
    role_matches_identity(
        pool,
        role_ids,
        &[ROLE_ANALYSIS_LEADER],
        &["分析检测组长模板"],
    )
}

fn leader_assignable_roles(pool: &DbPool, role_ids: &[i64]) -> Result<bool> {
    if role_ids.is_empty() {
        return Ok(false);
    }
    let ids = role_ids
        .iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let conn = pool.get()?;
    conn.query_row(
        &format!(
            "SELECT NOT EXISTS(
                SELECT 1
                  FROM roles r
                  LEFT JOIN role_templates rt ON rt.id=r.template_id
                 WHERE r.id IN ({ids})
                   AND (labflow_role_purpose(r.role_purpose,r.system_key,r.is_system)<>'personal' OR NOT (
                     labflow_role_identity(r.system_key,r.is_system,rt.identity_key,r.name) IN ('analyst','rd_sender','rd_leader')
                   ))
            )"
        ),
        [],
        |row| row.get(0),
    )
    .map_err(Into::into)
}

// Name-only helper retained for the import-template path. The final user
// creation/update validation still checks the role template provenance in
// `leader_assignable_roles` before persisting assignments.
fn leader_assignable_role(name: &str) -> bool {
    matches!(name, "分析检测员" | "研发送样员" | "研发送样组长")
}

fn leader_assignable_role_on_conn(
    conn: &postgres_compat::Connection,
    role: &crate::models::role::Role,
) -> Result<bool> {
    conn.query_row(
        "SELECT labflow_role_purpose(r.role_purpose,r.system_key,r.is_system)='personal' AND labflow_role_identity(r.system_key,r.is_system,t.identity_key,r.name) IN ('analyst','rd_sender','rd_leader') FROM roles r LEFT JOIN role_templates t ON t.id=r.template_id WHERE r.id=?1 AND r.deleted_at IS NULL",
        [role.id], |row| row.get(0),
    ).map_err(Into::into)
}

fn normalize_ids(values: &[i64]) -> Vec<i64> {
    let mut ids = values.to_vec();
    ids.sort_unstable();
    ids.dedup();
    ids
}

fn validate_user_affiliations(
    pool: &DbPool,
    division_ids: &[i64],
    group_ids: &[i64],
) -> Result<()> {
    let conn = pool.get()?;
    for division_id in division_ids {
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM divisions WHERE id=?1 AND is_active=1",
            [division_id],
            |row| row.get(0),
        )?;
        if exists == 0 {
            return Err(AppError::Validation(format!(
                "部门不存在或已停用: {}",
                division_id
            )));
        }
    }
    for group_id in group_ids {
        let division_id: Option<i64> = conn
            .query_row(
                "SELECT division_id FROM project_groups WHERE id=?1",
                [group_id],
                |row| row.get(0),
            )
            .map_err(|_| AppError::Validation(format!("实验室不存在: {}", group_id)))?;
        if let Some(division_id) = division_id {
            if !division_ids.contains(&division_id) {
                return Err(AppError::Validation(
                    "所选实验室必须属于已选择的部门".into(),
                ));
            }
        }
    }
    Ok(())
}

fn require_user_manager(ctx: &AuthContext) -> Result<()> {
    if ctx.is_system_admin() || ctx.has_permission("manage:users") {
        Ok(())
    } else {
        Err(AppError::Forbidden("无用户管理权限".into()))
    }
}

fn validate_leader_roles(pool: &DbPool, ctx: &AuthContext, role_ids: &[i64]) -> Result<()> {
    if ctx.is_system_admin() {
        return Ok(());
    }
    if !leader_assignable_roles(pool, role_ids)? {
        return Err(AppError::Forbidden(
            "分析检测组长只能分配分析检测员、研发送样员和研发送样组长角色".into(),
        ));
    }
    Ok(())
}

fn target_is_protected(pool: &DbPool, target: &User) -> Result<bool> {
    let analysis_leader = role_is_analysis_leader(pool, &target.role_ids)?;
    Ok(target.is_admin
        || target
            .role_names
            .iter()
            .any(|name| name == ROLE_SYSTEM_ADMIN)
        || analysis_leader
        || target.is_public_account
        || target.is_rd_public_account
        || target.is_analysis_public_account
        || target
            .role_names
            .iter()
            .any(|name| !leader_assignable_role(name)))
}

fn normalize_update_roles(body: &mut UserUpdate) -> Result<()> {
    if let Some(legacy) = body.role_id {
        if let Some(roles) = &body.role_ids {
            if legacy != roles.first().copied() {
                return Err(AppError::Validation("role_id 与 role_ids 不一致".into()));
            }
        } else {
            body.role_ids = Some(legacy.into_iter().collect());
        }
    }
    Ok(())
}

async fn update_user(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(mut body): Json<UserUpdate>,
) -> Result<Json<ApiResponse<User>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    require_user_manager(&ctx)?;
    if body.employee_no.is_some() && !ctx.is_system_admin() {
        return Err(AppError::Forbidden("仅系统管理员可维护工号".into()));
    }
    if body.require_actual_submitter.is_some() && !ctx.is_system_admin() {
        return Err(AppError::Forbidden(
            "仅系统管理员可配置实际送样人手填要求".into(),
        ));
    }
    normalize_update_roles(&mut body)?;
    let target =
        user_repo::find_by_id(&pool, id)?.ok_or_else(|| AppError::NotFound("用户不存在".into()))?;
    if body.is_admin.is_some() {
        return Err(AppError::Validation(
            "管理员权限请通过“系统管理员”角色配置".into(),
        ));
    }
    if id == ctx.user.id && !ctx.is_system_admin() {
        if body.role_id.is_some()
            || body.role_ids.is_some()
            || body.is_admin.is_some()
            || body.is_active.is_some()
            || body.division_id.is_some()
            || body.primary_division_id.is_some()
            || body.group_id.is_some()
            || body.division_ids.is_some()
            || body.business_division_ids.is_some()
            || body.group_ids.is_some()
            || body.require_actual_submitter.is_some()
        {
            return Err(AppError::Forbidden("只能修改自己的用户名和密码".into()));
        }
    } else if !ctx.is_system_admin() {
        if target_is_protected(&pool, &target)? {
            return Err(AppError::Forbidden(
                "不能编辑系统管理员或其他分析检测组长".into(),
            ));
        }
        if body.is_admin == Some(true) {
            return Err(AppError::Forbidden("不能授予系统管理员权限".into()));
        }
    }
    if let Some(ref mut assigned) = body.role_ids {
        assigned.sort_unstable();
        assigned.dedup();
        validate_leader_roles(&pool, &ctx, assigned)?;
        body.role_id = Some(assigned.first().copied());
    }
    let affiliations_updated = body.business_division_ids.is_some()
        || body.primary_division_id.is_some()
        || body.division_ids.is_some()
        || body.group_ids.is_some()
        || body.division_id.is_some()
        || body.group_id.is_some();
    if affiliations_updated {
        let division_ids = body
            .business_division_ids
            .clone()
            .or_else(|| body.division_ids.clone())
            .or_else(|| {
                body.primary_division_id
                    .or(body.division_id)
                    .map(|value| value.into_iter().collect())
            })
            .unwrap_or_else(|| target.business_division_ids.clone());
        let division_ids = normalize_ids(&division_ids);
        let explicit_primary = body.primary_division_id.or(body.division_id);
        let primary_division_id = match explicit_primary {
            Some(value) => value,
            None => target
                .primary_division_id
                .filter(|id| division_ids.contains(id))
                .or_else(|| division_ids.first().copied()),
        };
        if let Some(primary) = primary_division_id {
            if !division_ids.contains(&primary) {
                return Err(AppError::Validation(
                    "主归属部门必须包含在可承担业务部门中".into(),
                ));
            }
        }
        let group_ids = body
            .group_ids
            .clone()
            .or_else(|| body.group_id.map(|value| value.into_iter().collect()))
            .unwrap_or_else(|| target.group_ids.clone());
        let group_ids = normalize_ids(&group_ids);
        validate_user_affiliations(&pool, &division_ids, &group_ids)?;
        body.division_ids = Some(division_ids.clone());
        body.business_division_ids = Some(division_ids.clone());
        body.group_ids = Some(group_ids.clone());
        body.primary_division_id = Some(primary_division_id);
        body.division_id = Some(primary_division_id);
        body.group_id = Some(group_ids.first().copied());
    }
    if body.role_ids.is_some() || affiliations_updated {
        let effective_role_ids: Vec<i64> = if let Some(ref assigned) = body.role_ids {
            assigned.clone()
        } else if !target.role_ids.is_empty() {
            target.role_ids.clone()
        } else {
            target.role_id.into_iter().collect()
        };
        if !effective_role_ids.is_empty() {
            let names = role_names(&pool, &effective_role_ids)?;
            let role_keys = role_system_keys(&pool, &effective_role_ids)?;
            let has_system_admin_role = names.iter().any(|name| name == ROLE_SYSTEM_ADMIN);
            let is_analysis_public_account = role_keys
                .iter()
                .any(|key| key == ROLE_KEY_ANALYSIS_PUBLIC_ACCOUNT);
            let is_other_public_account =
                has_public_account_role(&role_keys) && !is_analysis_public_account;
            let has_rd_role = role_is_rd(&pool, &effective_role_ids)?;
            let has_division = body
                .business_division_ids
                .as_ref()
                .or(body.division_ids.as_ref())
                .map(|ids| !ids.is_empty())
                .unwrap_or(!target.division_ids.is_empty() || target.division_id.is_some());
            let has_group = body
                .group_ids
                .as_ref()
                .map(|ids| !ids.is_empty())
                .unwrap_or(!target.group_ids.is_empty() || target.group_id.is_some());
            if is_analysis_public_account {
                if !has_division {
                    return Err(AppError::Validation(
                        "分析检测公共账号必须绑定至少一个所属部门".into(),
                    ));
                }
            } else if !is_other_public_account
                && has_rd_role
                && !has_system_admin_role
                && !has_group
            {
                return Err(AppError::Validation(
                    "包含研发送样角色时必须设置所属实验室".into(),
                ));
            }
        }
    }
    let user = user_repo::update(&pool, id, &body, ctx.user.id, &ctx.user.username, None)?;
    Ok(Json(ApiResponse::ok(user)))
}

/// DELETE /api/users/:id — 删除用户（软删除）
async fn delete_user(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    axum::extract::Query(body): axum::extract::Query<DeleteReasonRequest>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    require_user_manager(&ctx)?;
    if id == ctx.user.id {
        return Err(AppError::Forbidden("不能停用当前登录账号".into()));
    }
    let target =
        user_repo::find_by_id(&pool, id)?.ok_or_else(|| AppError::NotFound("用户不存在".into()))?;
    if !ctx.is_system_admin() && target_is_protected(&pool, &target)? {
        return Err(AppError::Forbidden(
            "不能停用系统管理员或分析检测组长".into(),
        ));
    }
    let reason = body
        .reason
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("用户删除");
    user_repo::soft_delete(&pool, id, &ctx.user.username, reason)?;
    Ok(Json(ApiResponse::ok_msg("删除成功")))
}

/// POST /api/users/logout — 登出
async fn logout(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<()>>> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");

    if !token.is_empty() {
        auth_service::logout(&pool, token)?;
    }
    Ok(Json(ApiResponse::ok_msg("已登出")))
}

/// PUT /api/users/change-password — 修改密码
#[derive(Deserialize)]
struct ChangePasswordRequest {
    old_password: String,
    new_password: String,
}

async fn change_password(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
    Json(body): Json<ChangePasswordRequest>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;

    if body.old_password.is_empty() || body.new_password.is_empty() {
        return Err(AppError::Validation("密码不能为空".into()));
    }
    if body.new_password.len() < 4 {
        return Err(AppError::Validation("新密码至少4位".into()));
    }

    let user = user_repo::find_by_id(&pool, ctx.user.id)?
        .ok_or_else(|| AppError::NotFound("用户不存在".into()))?;

    // 验证旧密码
    if !auth_service::verify_password(&body.old_password, &user.password) {
        return Err(AppError::Validation("旧密码错误".into()));
    }

    // 哈希新密码
    let new_hash = auth_service::hash_password(&body.new_password)?;

    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE users SET password = ?1, updated_at = to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?2",
        postgres_compat::params![new_hash, ctx.user.id],
    )?;
    tx.execute("DELETE FROM user_sessions WHERE user_id=?1", [ctx.user.id])?;
    tx.commit()?;

    Ok(Json(ApiResponse::ok_msg("密码修改成功")))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum UserImportModule {
    Rd,
    Work,
}

impl UserImportModule {
    fn sheet_name(&self) -> &'static str {
        match self {
            Self::Rd => "研发送样用户导入",
            Self::Work => "分析检测用户导入",
        }
    }

    fn label(&self) -> &'static str {
        match self {
            Self::Rd => "研发送样",
            Self::Work => "分析检测",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UserImportRow {
    module: UserImportModule,
    sheet: &'static str,
    row: usize,
    employee_no: Option<String>,
    username: String,
    password: String,
    divisions: Vec<String>,
    groups: Vec<String>,
    division: String,
    group: String,
    roles: Vec<String>,
}

fn role_import_module_on_conn(
    conn: &postgres_compat::Connection,
    role: &crate::models::role::Role,
) -> Result<Option<UserImportModule>> {
    let (purpose,identity):(String,String)=conn.query_row(
        "SELECT labflow_role_purpose(r.role_purpose,r.system_key,r.is_system),labflow_role_identity(r.system_key,r.is_system,t.identity_key,r.name) FROM roles r LEFT JOIN role_templates t ON t.id=r.template_id WHERE r.id=?1",
        [role.id],|r|Ok((r.get(0)?,r.get(1)?)),
    )?;
    if purpose == "public_analysis" || matches!(identity.as_str(), "analyst" | "analysis_leader") {
        return Ok(Some(UserImportModule::Work));
    }
    if purpose == "public_rd" || matches!(identity.as_str(), "rd_sender" | "rd_leader") {
        return Ok(Some(UserImportModule::Rd));
    }
    Ok(None)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum IgnoredRoleReason {
    Missing,
    Forbidden,
}

fn resolve_import_roles(
    requested: &[String],
    role_map: &HashMap<String, crate::models::role::Role>,
    can_assign_all: bool,
    assignable_role_ids: &HashSet<i64>,
) -> (Vec<i64>, Vec<(String, IgnoredRoleReason)>) {
    let mut role_ids = Vec::new();
    let mut ignored = Vec::new();
    for role_name in requested {
        match role_map.get(role_name) {
            Some(role) if can_assign_all || assignable_role_ids.contains(&role.id) => {
                role_ids.push(role.id);
            }
            Some(_) => ignored.push((role_name.clone(), IgnoredRoleReason::Forbidden)),
            None => ignored.push((role_name.clone(), IgnoredRoleReason::Missing)),
        }
    }
    role_ids.sort_unstable();
    role_ids.dedup();
    (role_ids, ignored)
}

async fn download_user_import_template(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
) -> Result<Response<Body>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    require_user_manager(&ctx)?;

    let roles = role_repo::list_all(&pool)?;
    let conn = pool.get()?;
    let role_modules = role_import_modules_on_conn(&conn)?;
    let mut rd_roles = Vec::new();
    let mut work_roles = Vec::new();
    for role in roles {
        if ctx.is_system_admin() || leader_assignable_role_on_conn(&conn, &role)? {
            match role_modules.get(&role.id).copied().flatten() {
                Some(UserImportModule::Rd) => rd_roles.push(role),
                Some(UserImportModule::Work) => work_roles.push(role),
                None => {}
            }
        }
    }
    let divisions = query_active_names(
        &conn,
        "SELECT name FROM divisions WHERE is_active=1 ORDER BY sort_order, id",
    )?;
    let groups = query_active_names(
        &conn,
        "SELECT name FROM project_groups WHERE show_in_work=1 OR show_in_rd=1 ORDER BY sort_order, id",
    )?;
    let bytes = build_user_import_template(&rd_roles, &work_roles, &divisions, &groups)?;
    let detail = format!(
        "下载用户导入模板: 研发送样角色 {} 个, 分析检测角色 {} 个, {} 个部门, {} 个实验室",
        rd_roles.len(),
        work_roles.len(),
        divisions.len(),
        groups.len()
    );
    crate::repo::audit_repo::log_actor(
        &pool,
        "template",
        "users",
        None,
        ctx.user.id,
        &ctx.user.username,
        &detail,
        "shared",
    )?;

    let version = env!("CARGO_PKG_VERSION");
    let filename = format!("用户导入模板_v{version}.xlsx");
    let ascii_filename = format!("user_import_v{version}.xlsx");
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        .header(
            header::CONTENT_DISPOSITION,
            format!(
                "attachment; filename={ascii_filename}; filename*=UTF-8''{}",
                url_escape::encode_component(&filename)
            ),
        )
        .body(Body::from(bytes))
        .map_err(|error| AppError::Internal(format!("构建模板响应失败: {error}")))?)
}

fn query_active_names(conn: &postgres_compat::Connection, sql: &str) -> Result<Vec<String>> {
    let mut statement = conn.prepare(sql)?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

fn build_user_import_template(
    rd_roles: &[crate::models::role::Role],
    work_roles: &[crate::models::role::Role],
    divisions: &[String],
    groups: &[String],
) -> std::result::Result<Vec<u8>, XlsxError> {
    let mut workbook = Workbook::new();
    let header_format = Format::new()
        .set_bold()
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x1976D2))
        .set_border(FormatBorder::Thin)
        .set_align(FormatAlign::Center)
        .set_text_wrap();
    let note_format = Format::new()
        .set_background_color(Color::RGB(0xE3F2FD))
        .set_text_wrap();
    let example_format = Format::new()
        .set_font_color(Color::RGB(0x607D8B))
        .set_background_color(Color::RGB(0xF5F5F5));

    let rd_role = rd_roles
        .first()
        .map(|role| role.name.as_str())
        .unwrap_or("");
    let work_role = work_roles
        .first()
        .map(|role| role.name.as_str())
        .unwrap_or("");
    let division = divisions.first().map(String::as_str).unwrap_or("");
    let group = groups.first().map(String::as_str).unwrap_or("");

    {
        let sheet = workbook.add_worksheet();
        sheet.set_name("研发送样用户导入")?;
        let headers = [
            "工号",
            "用户名*",
            "初始密码",
            "归属部门*",
            "所属实验室",
            "角色1",
            "角色2",
            "角色3",
            "角色4",
            "角色5",
        ];
        for (column, value) in headers.iter().enumerate() {
            sheet.write_with_format(0, column as u16, *value, &header_format)?;
        }
        for (column, width) in [16.0, 24.0, 18.0, 22.0, 24.0, 22.0, 22.0, 22.0, 22.0, 22.0]
            .iter()
            .enumerate()
        {
            sheet.set_column_width(column as u16, *width)?;
        }
        sheet.set_freeze_panes(1, 0)?;
        sheet.autofilter(0, 0, 1000, 9)?;
        let values = [
            "",
            "示例-不导入-送样001",
            "123456",
            division,
            group,
            rd_role,
            "",
            "",
            "",
            "",
        ];
        for (column, value) in values.iter().enumerate() {
            sheet.write_with_format(1, column as u16, *value, &example_format)?;
        }
    }

    {
        let sheet = workbook.add_worksheet();
        sheet.set_name("分析检测用户导入")?;
        let headers = [
            "工号",
            "用户名*",
            "初始密码",
            "主归属部门",
            "角色1",
            "角色2",
            "角色3",
            "角色4",
            "角色5",
        ];
        for (column, value) in headers.iter().enumerate() {
            sheet.write_with_format(0, column as u16, *value, &header_format)?;
        }
        for (column, width) in [16.0, 24.0, 18.0, 22.0, 22.0, 22.0, 22.0, 22.0, 22.0]
            .iter()
            .enumerate()
        {
            sheet.set_column_width(column as u16, *width)?;
        }
        sheet.set_freeze_panes(1, 0)?;
        sheet.autofilter(0, 0, 1000, 8)?;
        let values = [
            "",
            "示例-不导入-分析001",
            "123456",
            division,
            work_role,
            "",
            "",
            "",
            "",
        ];
        for (column, value) in values.iter().enumerate() {
            sheet.write_with_format(1, column as u16, *value, &example_format)?;
        }
    }

    {
        let sheet = workbook.add_worksheet();
        sheet.set_name("研发送样角色候选")?;
        for (column, value) in ["角色名称", "角色说明"].iter().enumerate() {
            sheet.write_with_format(0, column as u16, *value, &header_format)?;
        }
        for (row, role) in rd_roles.iter().enumerate() {
            sheet.write_string((row + 1) as u32, 0, &role.name)?;
            sheet.write_string((row + 1) as u32, 1, &role.description)?;
        }
        sheet.set_column_width(0, 24.0)?;
        sheet.set_column_width(1, 52.0)?;
        sheet.set_freeze_panes(1, 0)?;
        sheet.set_hidden(true);
    }

    {
        let sheet = workbook.add_worksheet();
        sheet.set_name("分析检测角色候选")?;
        for (column, value) in ["角色名称", "角色说明"].iter().enumerate() {
            sheet.write_with_format(0, column as u16, *value, &header_format)?;
        }
        for (row, role) in work_roles.iter().enumerate() {
            sheet.write_string((row + 1) as u32, 0, &role.name)?;
            sheet.write_string((row + 1) as u32, 1, &role.description)?;
        }
        sheet.set_column_width(0, 24.0)?;
        sheet.set_column_width(1, 52.0)?;
        sheet.set_freeze_panes(1, 0)?;
        sheet.set_hidden(true);
    }

    write_name_candidate_sheet(&mut workbook, "部门候选", divisions, &header_format)?;
    write_name_candidate_sheet(&mut workbook, "实验室候选", groups, &header_format)?;

    {
        let sheet = workbook.add_worksheet();
        sheet.set_name("填写说明")?;
        sheet.set_column_width(0, 24.0)?;
        sheet.set_column_width(1, 88.0)?;
        sheet.write_with_format(0, 0, "项目", &header_format)?;
        sheet.write_with_format(0, 1, "填写规则", &header_format)?;
        let notes = [
            (
                "工号",
                "按文本填写以保留前导零，不区分大小写判重。旧表或空列不清除已有工号；更正工号请使用用户编辑。",
            ),
            (
                "用户名*",
                "必填，实际登录仍使用用户名；默认跳过同名用户，选择更新模式后仅更新其归属和角色。",
            ),
            (
                "初始密码",
                "可留空，留空时使用默认密码 123456；密码至少 6 位。",
            ),
            (
                "研发送样用户导入",
                "每个用户只能填写一个归属部门；所属实验室按现有研发送样规则填写。只能选择研发送样角色。",
            ),
            (
                "分析检测用户导入",
                "主归属部门仅表示人员组织归属，不控制分析检测数据范围。分析检测数据范围完全由所选角色的数据来源部门决定；不填写实验室。",
            ),
            (
                "角色1-角色5",
                "支持多角色。研发送样表只能选择研发送样角色，分析检测表只能选择分析检测角色。角色名称会重新映射为内部角色 ID。",
            ),
            (
                "数据范围",
                "分析检测普通用户的可见、录入、统计和导出范围按角色中的分析检测数据来源部门执行；没有显式范围时默认无权查看业务数据。",
            ),
            (
                "角色未匹配",
                "角色不存在、已删除、跨业务模块或当前账号无权分配时，该行导入失败并显示具体原因，不再静默混入另一业务。",
            ),
            (
                "示例行",
                "用户名以“示例-”开头的行仅用于演示，导入时不会写入数据库。",
            ),
            (
                "结果报告",
                "导入完成后分别显示研发送样和分析检测的成功、更新、跳过和错误数量。",
            ),
        ];
        for (row, (item, rule)) in notes.iter().enumerate() {
            sheet.write_with_format((row + 1) as u32, 0, *item, &note_format)?;
            sheet.write_with_format((row + 1) as u32, 1, *rule, &note_format)?;
        }
        sheet.set_hidden(true);
    }

    workbook.define_name(
        "RdRoleOptions",
        "=OFFSET('研发送样角色候选'!$A$2,0,0,MAX(1,COUNTA('研发送样角色候选'!$A:$A)-1),1)",
    )?;
    workbook.define_name(
        "WorkRoleOptions",
        "=OFFSET('分析检测角色候选'!$A$2,0,0,MAX(1,COUNTA('分析检测角色候选'!$A:$A)-1),1)",
    )?;
    workbook.define_name(
        "DivisionOptions",
        "=OFFSET('部门候选'!$A$2,0,0,MAX(1,COUNTA('部门候选'!$A:$A)-1),1)",
    )?;
    workbook.define_name(
        "GroupOptions",
        "=OFFSET('实验室候选'!$A$2,0,0,MAX(1,COUNTA('实验室候选'!$A:$A)-1),1)",
    )?;
    let rd_role_validation = DataValidation::new().allow_list_formula("=RdRoleOptions".into());
    let work_role_validation = DataValidation::new().allow_list_formula("=WorkRoleOptions".into());
    let division_validation = DataValidation::new().allow_list_formula("=DivisionOptions".into());
    let group_validation = DataValidation::new().allow_list_formula("=GroupOptions".into());
    let rd_sheet = workbook.worksheet_from_name("研发送样用户导入")?;
    let employee_text = Format::new().set_num_format("@");
    rd_sheet.set_column_format(0, &employee_text)?;
    for column in 5..=9 {
        rd_sheet.add_data_validation(1, column, 1000, column, &rd_role_validation)?;
    }
    rd_sheet.add_data_validation(1, 3, 1000, 3, &division_validation)?;
    rd_sheet.add_data_validation(1, 4, 1000, 4, &group_validation)?;
    let work_sheet = workbook.worksheet_from_name("分析检测用户导入")?;
    work_sheet.set_column_format(0, &employee_text)?;
    for column in 4..=8 {
        work_sheet.add_data_validation(1, column, 1000, column, &work_role_validation)?;
    }
    work_sheet.add_data_validation(1, 3, 1000, 3, &division_validation)?;

    workbook.save_to_buffer()
}

fn write_name_candidate_sheet(
    workbook: &mut Workbook,
    name: &str,
    values: &[String],
    header_format: &Format,
) -> std::result::Result<(), XlsxError> {
    let sheet = workbook.add_worksheet();
    sheet.set_name(name)?;
    sheet.write_with_format(0, 0, "名称", header_format)?;
    for (row, value) in values.iter().enumerate() {
        sheet.write_string((row + 1) as u32, 0, value)?;
    }
    sheet.set_column_width(0, 32.0)?;
    sheet.set_freeze_panes(1, 0)?;
    sheet.set_hidden(true);
    Ok(())
}

fn cell_string(cell: Option<&DataType>) -> String {
    cell.map(ToString::to_string)
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn import_employee_no(
    cell: Option<&DataType>,
    sheet: &str,
    row: usize,
    username: &str,
) -> Result<Option<String>> {
    match cell {
        None | Some(DataType::Empty) => Ok(None),
        Some(DataType::String(value)) => {
            Ok(Some(value.trim().to_owned()).filter(|value| !value.is_empty()))
        }
        Some(value) => Err(AppError::Validation(format!(
            "工作表“{sheet}”第{row}行，用户名「{username}」、工号「{value}」：请用文本格式重新填写工号，以保留前导零"
        ))),
    }
}

fn normalize_import_header(value: &str) -> String {
    value.trim().trim_end_matches('*').trim().to_string()
}

fn split_affiliation_values(value: &str) -> Vec<String> {
    value
        .split(['、', ',', '，', ';', '；', '|'])
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn parse_user_import_sheet(
    range: &calamine::Range<DataType>,
    module: UserImportModule,
) -> Result<Vec<UserImportRow>> {
    let sheet_name = module.sheet_name();
    let mut rows = range.rows();
    let header_row = rows
        .next()
        .ok_or_else(|| AppError::Validation(format!("工作表“{sheet_name}”缺少表头")))?;
    let headers = header_row
        .iter()
        .map(|cell| normalize_import_header(&cell.to_string()))
        .collect::<Vec<_>>();
    let find_column = |names: &[&str]| {
        headers
            .iter()
            .position(|header| names.iter().any(|name| header == name))
    };
    let username_column = find_column(&["用户名", "登录用户名", "账号"])
        .ok_or_else(|| AppError::Validation(format!("工作表“{sheet_name}”缺少“用户名*”列")))?;
    let employee_no_column = find_column(&["工号", "员工工号", "人员工号"]);
    let password_column = find_column(&["初始密码", "密码"]);
    let division_column = match module {
        UserImportModule::Rd => find_column(&["归属部门", "主归属部门", "所属部门", "部门"]),
        UserImportModule::Work => find_column(&["主归属部门", "归属部门", "所属部门", "部门"]),
    };
    if matches!(module, UserImportModule::Rd) && division_column.is_none() {
        return Err(AppError::Validation(format!(
            "工作表“{sheet_name}”缺少“归属部门*”列"
        )));
    }
    let group_column = find_column(&["所属实验室", "实验室"]);
    let role_columns = headers
        .iter()
        .enumerate()
        .filter_map(|(index, header)| {
            (header == "角色" || header.starts_with("角色")).then_some(index)
        })
        .collect::<Vec<_>>();
    if role_columns.is_empty() {
        return Err(AppError::Validation(format!(
            "工作表“{sheet_name}”至少需要一列角色，例如“角色1”"
        )));
    }

    let mut result = Vec::new();
    for (index, row) in rows.enumerate() {
        let row_number = index + 2;
        let username = cell_string(row.get(username_column));
        if username.is_empty() || username.starts_with("示例-") {
            continue;
        }
        let mut roles = role_columns
            .iter()
            .map(|column| cell_string(row.get(*column)))
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        roles.sort();
        roles.dedup();

        let division = division_column
            .map(|column| cell_string(row.get(column)))
            .unwrap_or_default();
        let divisions = split_affiliation_values(&division);
        if matches!(module, UserImportModule::Rd) && divisions.len() > 1 {
            return Err(AppError::Validation(format!(
                "工作表“{sheet_name}”第{row_number}行只能填写一个归属部门"
            )));
        }
        let mut groups = group_column
            .map(|column| split_affiliation_values(&cell_string(row.get(column))))
            .unwrap_or_default();
        groups.sort();
        groups.dedup();
        if matches!(module, UserImportModule::Work) && !groups.is_empty() {
            return Err(AppError::Validation(format!(
                "工作表“{sheet_name}”第{row_number}行不允许填写实验室"
            )));
        }
        result.push(UserImportRow {
            module,
            sheet: sheet_name,
            row: row_number,
            employee_no: import_employee_no(
                employee_no_column.and_then(|column| row.get(column)),
                sheet_name,
                row_number,
                &username,
            )?,
            username,
            password: password_column
                .map(|column| cell_string(row.get(column)))
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "123456".into()),
            division: divisions.first().cloned().unwrap_or_default(),
            divisions,
            group: groups.first().cloned().unwrap_or_default(),
            groups,
            roles,
        });
    }
    Ok(result)
}

fn parse_user_import_workbook(bytes: &[u8]) -> Result<Vec<UserImportRow>> {
    let mut workbook: calamine::Xlsx<_> = open_workbook_from_rs(Cursor::new(bytes))
        .map_err(|error| AppError::Validation(format!("无法打开 Excel 文件: {error}")))?;
    let mut result = Vec::new();
    let mut found_new_sheet = false;
    for module in [UserImportModule::Rd, UserImportModule::Work] {
        if let Ok(range) = workbook.worksheet_range(module.sheet_name()) {
            found_new_sheet = true;
            result.extend(parse_user_import_sheet(&range, module)?);
        }
    }
    if !found_new_sheet {
        if let Ok(range) = workbook.worksheet_range("用户导入") {
            result.extend(parse_legacy_user_import_workbook_range(&range)?);
        } else {
            return Err(AppError::Validation(
                "Excel 中缺少“研发送样用户导入”或“分析检测用户导入”工作表".into(),
            ));
        }
    }
    if result.is_empty() {
        return Err(AppError::Validation(
            "模板中没有可导入的用户数据；示例行不会参与导入".into(),
        ));
    }
    let mut usernames = HashMap::new();
    for row in &result {
        if let Some(previous) = usernames.insert(row.username.clone(), row.module) {
            return Err(AppError::Validation(format!(
                "用户名“{}”同时出现在{}和{}工作表中，请只保留一处",
                row.username,
                previous.label(),
                row.module.label()
            )));
        }
    }
    Ok(result)
}

fn parse_legacy_user_import_workbook_range(
    range: &calamine::Range<DataType>,
) -> Result<Vec<UserImportRow>> {
    let mut rows = range.rows();
    let header_row = rows
        .next()
        .ok_or_else(|| AppError::Validation("工作表“用户导入”缺少表头".into()))?;
    let headers = header_row
        .iter()
        .map(|cell| normalize_import_header(&cell.to_string()))
        .collect::<Vec<_>>();
    let find_column = |names: &[&str]| {
        headers
            .iter()
            .position(|header| names.iter().any(|name| header == name))
    };
    let username_column = find_column(&["用户名", "登录用户名", "账号"])
        .ok_or_else(|| AppError::Validation("工作表“用户导入”缺少“用户名*”列".into()))?;
    let employee_no_column = find_column(&["工号", "员工工号", "人员工号"]);
    let password_column = find_column(&["初始密码", "密码"]);
    let primary_division_column = find_column(&["主归属部门"]);
    let legacy_division_column = find_column(&["所属部门", "部门"]);
    let group_column = find_column(&["所属实验室", "实验室"]);
    let business_division_columns = headers
        .iter()
        .enumerate()
        .filter_map(|(index, header)| header.starts_with("可承担业务部门").then_some(index))
        .collect::<Vec<_>>();
    let role_columns = headers
        .iter()
        .enumerate()
        .filter_map(|(index, header)| {
            (header == "角色" || header.starts_with("角色")).then_some(index)
        })
        .collect::<Vec<_>>();
    if role_columns.is_empty() {
        return Err(AppError::Validation(
            "工作表“用户导入”至少需要一列角色，例如“角色1”".into(),
        ));
    }

    let mut result = Vec::new();
    for (index, row) in rows.enumerate() {
        let username = cell_string(row.get(username_column));
        if username.is_empty() || username.starts_with("示例-") {
            continue;
        }
        let mut roles = role_columns
            .iter()
            .map(|column| cell_string(row.get(*column)))
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        roles.sort();
        roles.dedup();
        let mut divisions = business_division_columns
            .iter()
            .flat_map(|column| split_affiliation_values(&cell_string(row.get(*column))))
            .collect::<Vec<_>>();
        let primary_division = primary_division_column
            .or(legacy_division_column)
            .map(|column| cell_string(row.get(column)))
            .filter(|value| !value.is_empty())
            .or_else(|| divisions.first().cloned())
            .unwrap_or_default();
        if !primary_division.is_empty() && !divisions.contains(&primary_division) {
            divisions.push(primary_division.clone());
        }
        divisions.sort();
        divisions.dedup();
        let mut groups = group_column
            .map(|column| split_affiliation_values(&cell_string(row.get(column))))
            .unwrap_or_default();
        groups.sort();
        groups.dedup();
        let module = if groups.is_empty() {
            UserImportModule::Work
        } else {
            UserImportModule::Rd
        };
        result.push(UserImportRow {
            module,
            sheet: "用户导入",
            row: index + 2,
            employee_no: import_employee_no(
                employee_no_column.and_then(|column| row.get(column)),
                "用户导入",
                index + 2,
                &username,
            )?,
            username,
            password: password_column
                .map(|column| cell_string(row.get(column)))
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "123456".into()),
            division: primary_division,
            divisions,
            group: groups.first().cloned().unwrap_or_default(),
            groups,
            roles,
        });
    }
    Ok(result)
}

fn validate_import_identities(
    conn: &postgres_compat::Connection,
    rows: &mut [UserImportRow],
    admin: bool,
) -> Result<Vec<Option<i64>>> {
    let mut usernames = HashSet::new();
    let mut numbers = HashSet::new();
    rows.iter_mut()
        .map(|row| {
            let invalid = |reason: &str| {
                AppError::Validation(format!(
                    "工作表“{}”第{}行，用户名「{}」、工号「{}」：{reason}",
                    row.sheet,
                    row.row,
                    row.username,
                    row.employee_no.as_deref().unwrap_or("未填写")
                ))
            };
            if !usernames.insert(row.username.clone()) {
                return Err(invalid("工作簿内用户名重复"));
            }
            let number = user_repo::normalize_employee_no(row.employee_no.as_deref())
                .map_err(|error| invalid(&error.to_string()))?;
            let named: Option<(i64, Option<String>, bool)> = conn
                .query_row(
                    "SELECT id,employee_no,deleted_at IS NOT NULL FROM users WHERE username=?1",
                    [&row.username],
                    |result| Ok((result.get(0)?, result.get(1)?, result.get(2)?)),
                )
                .optional()?;
            if named.as_ref().is_some_and(|(_, _, deleted)| *deleted) {
                return Err(invalid("账号已删除，请先通过回收站处理"));
            }
            let named_id = named.as_ref().map(|(id, _, _)| *id);
            let target = if let Some(number) = number.as_deref() {
                if !numbers.insert(number.to_ascii_lowercase()) {
                    return Err(invalid("工作簿内工号重复（不区分大小写）"));
                }
                let owner = user_repo::employee_no_owner(conn, number)?;
                if owner.is_some() && owner != named_id {
                    return Err(invalid("工号已关联或保留给其他账号，请核对用户名"));
                }
                let current = named.as_ref().and_then(|(_, value, _)| value.as_deref());
                if !admin && current.is_none() {
                    return Err(invalid("仅系统管理员可通过导入设置工号"));
                }
                if current.is_some_and(|current| !current.eq_ignore_ascii_case(number))
                    || (owner.is_some() && current.is_none())
                {
                    return Err(invalid("工号不是该账号的当前工号；更正请使用用户编辑"));
                }
                owner.or(named_id)
            } else {
                named_id
            };
            row.employee_no = number;
            Ok(target)
        })
        .collect()
}

async fn import_users(
    State((pool, _config)): State<(DbPool, Arc<AppConfig>)>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<ApiResponse<serde_json::Value>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    require_user_manager(&ctx)?;
    let mut file_data = Vec::new();
    let mut file_name = String::new();
    let mut update_existing = false;
    let mut preview_only = false;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::Internal(format!("读取上传文件失败: {}", e)))?
    {
        let field_name = field.name().unwrap_or("").to_string();
        if field_name == "file" {
            file_name = field.file_name().unwrap_or("").to_string();
            file_data = field
                .bytes()
                .await
                .map_err(|e| AppError::Internal(format!("读取文件内容失败: {}", e)))?
                .to_vec();
        } else if field_name == "update_existing" {
            update_existing = field
                .text()
                .await
                .map(|value| value == "true")
                .unwrap_or(false);
        } else if field_name == "preview_only" {
            preview_only = field
                .text()
                .await
                .map(|value| value == "true")
                .unwrap_or(false);
        }
    }
    if file_data.is_empty() {
        return Err(AppError::Validation("未选择文件".into()));
    }
    if !file_name.to_ascii_lowercase().ends_with(".xlsx") {
        return Err(AppError::Validation(
            "请选择系统下载的 .xlsx 用户导入模板".into(),
        ));
    }
    let mut rows = parse_user_import_workbook(&file_data)?;
    let targets = validate_import_identities(&*pool.get()?, &mut rows, ctx.is_system_admin())?;
    if preview_only {
        return Ok(Json(ApiResponse::ok(
            serde_json::json!({"checked": rows.len()}),
        )));
    }
    let mut created = 0i64;
    let mut updated = 0i64;
    let mut skipped = 0i64;
    let mut roles_mapped = 0i64;
    let mut roles_ignored = 0i64;
    let mut users_without_roles = 0i64;
    let mut module_counts: HashMap<UserImportModule, [i64; 3]> = HashMap::new();
    let mut errors: Vec<String> = vec![];
    let warnings: Vec<String> = vec![];
    let conn = pool.get()?;
    let role_map = role_repo::list_all(&pool)?
        .into_iter()
        .map(|role| (role.name.clone(), role))
        .collect::<HashMap<_, _>>();
    let role_modules_by_id = role_import_modules_on_conn(&conn)?;
    let mut role_modules = HashMap::new();
    for role in role_map.values() {
        if let Some(module) = role_modules_by_id.get(&role.id).copied().flatten() {
            role_modules.insert(role.name.clone(), module);
        }
    }
    let mut assignable_role_ids = HashSet::new();
    for role in role_map.values() {
        if leader_assignable_role_on_conn(&conn, role)? {
            assignable_role_ids.insert(role.id);
        }
    }
    for (row, existing_id) in rows.into_iter().zip(targets) {
        if row.password.len() < 6 {
            errors.push(format!("行{}: 密码长度不足 6 位", row.row));
            skipped += 1;
            module_counts.entry(row.module).or_default()[2] += 1;
            continue;
        }
        if existing_id.is_some() && !update_existing {
            errors.push(format!(
                "行{}: 用户名「{}」已存在，已跳过",
                row.row, row.username
            ));
            skipped += 1;
            module_counts.entry(row.module).or_default()[2] += 1;
            continue;
        }
        let mut row_errors = Vec::new();
        if matches!(row.module, UserImportModule::Rd) {
            if row.division.is_empty() {
                row_errors.push(format!(
                    "{}第{}行: 研发送样用户必须填写唯一归属部门",
                    row.module.label(),
                    row.row
                ));
            }
            if row.divisions.len() > 1 {
                row_errors.push(format!(
                    "{}第{}行: 研发送样用户只能填写一个归属部门",
                    row.module.label(),
                    row.row
                ));
            }
        }
        for role_name in &row.roles {
            if let Some(module) = role_modules.get(role_name) {
                if *module != row.module {
                    row_errors.push(format!(
                        "{}第{}行: 角色「{}」属于{}，不能导入{}用户表",
                        row.module.label(),
                        row.row,
                        role_name,
                        module.label(),
                        row.module.label()
                    ));
                }
            }
        }
        let division_id: Option<i64> = if !row.division.is_empty() && row.divisions.len() <= 1 {
            match conn.query_row(
                "SELECT id FROM divisions WHERE name=?1 AND is_active=1",
                [&row.division],
                |r| r.get(0),
            ) {
                Ok(id) => Some(id),
                Err(_) => {
                    row_errors.push(format!(
                        "行{}: 部门「{}」不存在或已停用",
                        row.row, row.division
                    ));
                    None
                }
            }
        } else {
            None
        };
        let group_id: Option<i64> = if !row.group.is_empty() && row.groups.len() <= 1 {
            match conn.query_row(
                "SELECT id FROM project_groups WHERE name=?1",
                [&row.group],
                |r| r.get(0),
            ) {
                Ok(id) => Some(id),
                Err(_) => {
                    row_errors.push(format!("行{}: 实验室「{}」不存在", row.row, row.group));
                    None
                }
            }
        } else {
            None
        };
        let mut division_ids = Vec::new();
        for division in &row.divisions {
            match conn.query_row(
                "SELECT id FROM divisions WHERE name=?1 AND is_active=1",
                [division],
                |r| r.get(0),
            ) {
                Ok(id) => division_ids.push(id),
                Err(_) => row_errors.push(format!("部门不存在或已停用: {}", division)),
            }
        }
        if division_ids.is_empty() {
            if let Some(division_id) = division_id {
                division_ids.push(division_id);
            }
        }
        let mut group_ids = Vec::new();
        for group in &row.groups {
            match conn.query_row(
                "SELECT id FROM project_groups WHERE name=?1",
                [group],
                |r| r.get(0),
            ) {
                Ok(id) => group_ids.push(id),
                Err(_) => row_errors.push(format!("实验室不存在: {}", group)),
            }
        }
        if group_ids.is_empty() {
            if let Some(group_id) = group_id {
                group_ids.push(group_id);
            }
        }
        if row_errors.is_empty() {
            if let Err(err) = validate_user_affiliations(&pool, &division_ids, &group_ids) {
                row_errors.push(format!("行{}: {}", row.row, err));
            }
        }
        let (role_ids, ignored_roles) = resolve_import_roles(
            &row.roles,
            &role_map,
            ctx.is_system_admin(),
            &assignable_role_ids,
        );
        for (role_name, reason) in ignored_roles {
            match reason {
                IgnoredRoleReason::Forbidden => {
                    row_errors.push(format!(
                        "行{}: 当前账号无权分配角色「{}」",
                        row.row, role_name
                    ));
                }
                IgnoredRoleReason::Missing => {
                    row_errors.push(format!(
                        "行{}: 角色「{}」在系统中不存在",
                        row.row, role_name
                    ));
                }
            }
            roles_ignored += 1;
        }
        if !row_errors.is_empty() {
            errors.extend(row_errors);
            skipped += 1;
            module_counts.entry(row.module).or_default()[2] += 1;
            continue;
        }
        let existing_user = existing_id
            .map(|id| user_repo::find_by_id(&pool, id))
            .transpose()?
            .flatten();
        let has_rd_role = if !role_ids.is_empty() {
            role_is_rd(&pool, &role_ids)?
        } else if let Some(ref existing) = existing_user {
            role_is_rd(&pool, &existing.role_ids)?
        } else {
            false
        };
        let effective_groups_empty = group_ids.is_empty()
            && (existing_user.is_none() || matches!(row.module, UserImportModule::Rd));
        if matches!(row.module, UserImportModule::Rd) && has_rd_role && effective_groups_empty {
            errors.push(format!("行{}: 研发送样角色必须设置所属实验室", row.row));
            skipped += 1;
            module_counts.entry(row.module).or_default()[2] += 1;
            continue;
        }
        let mapped_role_count = role_ids.len() as i64;
        let has_no_roles = role_ids.is_empty();
        let data = UserCreate {
            username: row.username.clone(),
            employee_no: if ctx.is_system_admin() {
                row.employee_no.clone()
            } else {
                None
            },
            password: row.password.clone(),
            require_actual_submitter: false,
            division_id: division_ids.first().copied(),
            primary_division_id: division_ids.first().copied(),
            group_id: group_ids.first().copied(),
            business_division_ids: division_ids.clone(),
            division_ids,
            group_ids,
            role_id: role_ids.first().copied(),
            role_ids: role_ids.clone(),
        };
        if let Some(id) = existing_id {
            if !ctx.is_system_admin()
                && (id == ctx.user.id
                    || user_repo::find_by_id(&pool, id)?
                        .map_or(Ok(true), |target| target_is_protected(&pool, &target))?)
            {
                errors.push(format!("{}第{}行：无权批量更新该账号", row.sheet, row.row));
                skipped += 1;
                module_counts.entry(row.module).or_default()[2] += 1;
                continue;
            }
            let update_divisions = !data.division_ids.is_empty();
            let update_groups =
                !data.group_ids.is_empty() || matches!(row.module, UserImportModule::Rd);
            let update = crate::models::user::UserUpdate {
                username: None,
                employee_no: data.employee_no.map(Some),
                password: None,
                require_actual_submitter: None,
                division_id: update_divisions.then_some(data.division_id),
                primary_division_id: update_divisions.then_some(data.primary_division_id),
                group_id: update_groups.then_some(data.group_id),
                division_ids: update_divisions.then_some(data.division_ids.clone()),
                business_division_ids: update_divisions
                    .then_some(data.business_division_ids.clone()),
                group_ids: update_groups.then_some(data.group_ids.clone()),
                is_admin: None,
                is_active: None,
                role_id: None,
                role_ids: (!role_ids.is_empty()).then_some(role_ids),
            };
            match user_repo::update(
                &pool,
                id,
                &update,
                ctx.user.id,
                &ctx.user.username,
                Some(&row.username),
            ) {
                Ok(_) => {
                    updated += 1;
                    module_counts.entry(row.module).or_default()[1] += 1;
                    roles_mapped += mapped_role_count;
                }
                Err(error) => {
                    errors.push(format!("行{}: {}", row.row, error));
                    skipped += 1;
                    module_counts.entry(row.module).or_default()[2] += 1;
                }
            }
            continue;
        }
        let hashed = auth_service::hash_password(&row.password)?;
        match user_repo::create(
            &pool,
            &data,
            &hashed,
            Some((ctx.user.id, &ctx.user.username)),
        ) {
            Ok(_) => {
                created += 1;
                module_counts.entry(row.module).or_default()[0] += 1;
                roles_mapped += mapped_role_count;
                if has_no_roles {
                    users_without_roles += 1;
                }
            }
            Err(error) => {
                errors.push(format!("行{}: {}", row.row, error));
                skipped += 1;
                module_counts.entry(row.module).or_default()[2] += 1;
            }
        }
    }
    let detail = format!(
        "批量导入用户: 新增 {} 条, 更新 {} 条, 跳过 {} 条, 映射角色 {} 个, 忽略角色 {} 个, 无角色用户 {} 个",
        created, updated, skipped, roles_mapped, roles_ignored, users_without_roles
    );
    crate::repo::audit_repo::log_actor(
        &pool,
        "import",
        "users",
        None,
        ctx.user.id,
        &ctx.user.username,
        &detail,
        "shared",
    )?;
    let result = serde_json::json!({
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "roles_mapped": roles_mapped,
        "roles_ignored": roles_ignored,
        "users_without_roles": users_without_roles,
        "modules": {
            "rd": {
                "created": module_counts.get(&UserImportModule::Rd).map(|counts| counts[0]).unwrap_or(0),
                "updated": module_counts.get(&UserImportModule::Rd).map(|counts| counts[1]).unwrap_or(0),
                "skipped": module_counts.get(&UserImportModule::Rd).map(|counts| counts[2]).unwrap_or(0)
            },
            "work": {
                "created": module_counts.get(&UserImportModule::Work).map(|counts| counts[0]).unwrap_or(0),
                "updated": module_counts.get(&UserImportModule::Work).map(|counts| counts[1]).unwrap_or(0),
                "skipped": module_counts.get(&UserImportModule::Work).map(|counts| counts[2]).unwrap_or(0)
            }
        },
        "warnings": warnings,
        "errors": errors
    });
    Ok(Json(ApiResponse::ok(result)))
}

#[cfg(test)]
mod user_import_tests {
    use super::*;
    use crate::service::authz_service::ROLE_ANALYST;

    #[test]
    fn parses_multiple_role_columns_and_skips_example_rows() {
        let mut workbook = Workbook::new();
        let sheet = workbook.add_worksheet();
        sheet.set_name("用户导入").unwrap();
        for (column, value) in [
            "用户名*",
            "初始密码",
            "所属部门",
            "所属实验室",
            "角色1",
            "角色2",
        ]
        .iter()
        .enumerate()
        {
            sheet.write_string(0, column as u16, *value).unwrap();
        }
        sheet.write_string(1, 0, "示例-不导入").unwrap();
        sheet.write_string(2, 0, "user001").unwrap();
        sheet.write_string(2, 1, "654321").unwrap();
        sheet.write_string(2, 2, "研究院").unwrap();
        sheet.write_string(2, 3, "实验室01").unwrap();
        sheet.write_string(2, 4, "分析检测员").unwrap();
        sheet.write_string(2, 5, "自定义角色").unwrap();
        let bytes = workbook.save_to_buffer().unwrap();

        let rows = parse_user_import_workbook(&bytes).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].username, "user001");
        assert_eq!(rows[0].password, "654321");
        assert_eq!(rows[0].roles, vec!["分析检测员", "自定义角色"]);
    }

    #[test]
    fn template_contains_current_role_candidates() {
        let rd_roles = vec![crate::models::role::Role {
            id: 7,
            name: "研发送样员".into(),
            description: "研发送样测试".into(),
            is_system: 0,
            sort_order: 10,
            template_id: None,
        }];
        let work_roles = vec![crate::models::role::Role {
            id: 8,
            name: "分析检测员".into(),
            description: "模板候选测试".into(),
            is_system: 1,
            sort_order: 11,
            template_id: None,
        }];
        let bytes = build_user_import_template(
            &rd_roles,
            &work_roles,
            &["研究院".into()],
            &["实验室01".into()],
        )
        .unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes.clone())).unwrap();
        let mut workbook_xml = String::new();
        std::io::Read::read_to_string(
            &mut archive.by_name("xl/workbook.xml").unwrap(),
            &mut workbook_xml,
        )
        .unwrap();
        assert_eq!(workbook_xml.matches("<sheet ").count(), 7);
        assert!(workbook_xml.contains("name=\"研发送样用户导入\""));
        assert!(workbook_xml.contains("name=\"分析检测用户导入\""));
        assert!(workbook_xml.contains("name=\"研发送样角色候选\""));
        assert_eq!(workbook_xml.matches("state=\"hidden\"").count(), 5);
        let mut workbook: calamine::Xlsx<_> =
            open_workbook_from_rs(Cursor::new(bytes.clone())).unwrap();
        let rd_range = workbook.worksheet_range("研发送样角色候选").unwrap();
        assert_eq!(
            rd_range.get_value((1, 0)).unwrap().to_string(),
            "研发送样员"
        );
        let work_range = workbook.worksheet_range("分析检测角色候选").unwrap();
        assert_eq!(
            work_range.get_value((1, 0)).unwrap().to_string(),
            "分析检测员"
        );

        let rd_import = workbook.worksheet_range("研发送样用户导入").unwrap();
        assert_eq!(rd_import.get_value((0, 0)).unwrap().to_string(), "工号");
        assert_eq!(
            rd_import.get_value((0, 3)).unwrap().to_string(),
            "归属部门*"
        );
        assert_eq!(
            rd_import.get_value((0, 4)).unwrap().to_string(),
            "所属实验室"
        );
        let work_import = workbook.worksheet_range("分析检测用户导入").unwrap();
        assert_eq!(
            work_import.get_value((0, 3)).unwrap().to_string(),
            "主归属部门"
        );
        assert!(work_import
            .get_value((0, 4))
            .unwrap()
            .to_string()
            .starts_with("角色"));
        assert!(work_import.get_value((0, 9)).is_none());
    }

    #[test]
    fn parses_both_module_sheets_and_keeps_analysis_without_lab() {
        let mut workbook = Workbook::new();
        let rd = workbook.add_worksheet();
        rd.set_name("研发送样用户导入").unwrap();
        for (column, value) in ["用户名*", "初始密码", "归属部门*", "所属实验室", "角色1"]
            .iter()
            .enumerate()
        {
            rd.write_string(0, column as u16, *value).unwrap();
        }
        for (column, value) in ["rd001", "654321", "研究院", "实验室01", "研发送样员"]
            .iter()
            .enumerate()
        {
            rd.write_string(1, column as u16, *value).unwrap();
        }
        let work = workbook.add_worksheet();
        work.set_name("分析检测用户导入").unwrap();
        for (column, value) in ["用户名*", "初始密码", "主归属部门", "角色1"]
            .iter()
            .enumerate()
        {
            work.write_string(0, column as u16, *value).unwrap();
        }
        for (column, value) in ["work001", "654321", "研究院", "分析检测员"]
            .iter()
            .enumerate()
        {
            work.write_string(1, column as u16, *value).unwrap();
        }
        let bytes = workbook.save_to_buffer().unwrap();
        let rows = parse_user_import_workbook(&bytes).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|row| {
            row.module == UserImportModule::Rd
                && row.username == "rd001"
                && row.division == "研究院"
                && row.groups == vec!["实验室01"]
        }));
        assert!(rows.iter().any(|row| {
            row.module == UserImportModule::Work
                && row.username == "work001"
                && row.groups.is_empty()
        }));
    }

    #[test]
    fn exported_workbook_uses_import_sheet_format() {
        let bytes = build_user_export_workbook(&[
            UserExportRow {
                module: UserExportModule::Rd,
                username: "rd001".into(),
                employee_no: "0007".into(),
                division: "研究院".into(),
                group: "实验室01".into(),
                roles: vec!["研发送样员".into(), "研发送样组长".into()],
            },
            UserExportRow {
                module: UserExportModule::Work,
                username: "work001".into(),
                employee_no: String::new(),
                division: "研究院".into(),
                group: String::new(),
                roles: vec!["分析检测员".into()],
            },
        ])
        .unwrap();
        let mut workbook: calamine::Xlsx<_> =
            open_workbook_from_rs(Cursor::new(bytes.clone())).unwrap();
        assert!(workbook.worksheet_range("研发送样用户导入").is_ok());
        assert!(workbook.worksheet_range("分析检测用户导入").is_ok());
        let rows = parse_user_import_workbook(&bytes).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|row| {
            row.username == "rd001"
                && row.employee_no.as_deref() == Some("0007")
                && row.module == UserImportModule::Rd
                && row.roles == vec!["研发送样员", "研发送样组长"]
        }));
        assert!(rows.iter().any(|row| {
            row.username == "work001"
                && row.module == UserImportModule::Work
                && row.roles == vec!["分析检测员"]
        }));
    }

    #[test]
    fn role_resolution_maps_existing_and_ignores_missing_or_forbidden() {
        let role_map = [
            crate::models::role::Role {
                id: 1,
                name: ROLE_ANALYST.into(),
                description: String::new(),
                is_system: 1,
                sort_order: 1,
                template_id: None,
            },
            crate::models::role::Role {
                id: 2,
                name: "自定义角色A".into(),
                description: String::new(),
                is_system: 0,
                sort_order: 2,
                template_id: None,
            },
        ]
        .into_iter()
        .map(|role| (role.name.clone(), role))
        .collect::<HashMap<_, _>>();
        let requested = vec![
            ROLE_ANALYST.into(),
            "自定义角色A".into(),
            "不存在角色".into(),
        ];

        let (leader_roles, leader_ignored) = resolve_import_roles(
            &requested,
            &role_map,
            false,
            &std::collections::HashSet::from([1]),
        );
        assert_eq!(leader_roles, vec![1]);
        assert_eq!(
            leader_ignored,
            vec![
                ("自定义角色A".into(), IgnoredRoleReason::Forbidden),
                ("不存在角色".into(), IgnoredRoleReason::Missing),
            ]
        );

        let (admin_roles, admin_ignored) = resolve_import_roles(
            &requested,
            &role_map,
            true,
            &std::collections::HashSet::from([1]),
        );
        assert_eq!(admin_roles, vec![1, 2]);
        assert_eq!(
            admin_ignored,
            vec![("不存在角色".into(), IgnoredRoleReason::Missing)]
        );
    }
}

#[cfg(test)]
mod permission_regression_tests {
    use super::*;

    fn fixture() -> (DbPool, i64, i64) {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute(
            "INSERT INTO roles(name,is_system) VALUES('test_user_manager',0)",
            [],
        )
        .unwrap();
        let role = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO role_permissions(role_id,permission_key) VALUES(?1,'manage:users')",
            [role],
        )
        .unwrap();
        let hash = auth_service::hash_password("test-password").unwrap();
        conn.execute("INSERT INTO users(username,password,is_admin,is_active) VALUES('permission_manager',?1,0,1)", [&hash]).unwrap();
        let manager = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO user_roles(user_id,role_id) VALUES(?1,?2)",
            postgres_compat::params![manager, role],
        )
        .unwrap();
        conn.execute("INSERT INTO users(username,password,is_admin,is_active) VALUES('permission_target',?1,0,1)", [&hash]).unwrap();
        let target = conn.last_insert_rowid();
        drop(conn);
        (pool, manager, target)
    }

    fn session(pool: &DbPool, user: i64) -> (HeaderMap, String) {
        let user = user_repo::find_by_id(pool, user).unwrap().unwrap();
        let token = auth_service::create_login_response(pool, user, false, None, None)
            .unwrap()
            .token;
        let mut headers = HeaderMap::new();
        headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
        (headers, token)
    }

    #[tokio::test]
    async fn employee_numbers_stay_with_their_account() {
        let (pool, manager, target) = fixture();
        let state = State((pool.clone(), Arc::new(AppConfig::load())));
        let admin = user_repo::find_by_username(&pool, "admin")
            .unwrap()
            .unwrap();
        let (admin_headers, _) = session(&pool, admin.id);
        let (manager_headers, _) = session(&pool, manager);
        let body = |value| Json(serde_json::from_value(value).unwrap());
        let denied = update_user(
            state.clone(),
            Path(manager),
            manager_headers,
            body(serde_json::json!({"employee_no":"009"})),
        )
        .await;
        assert!(matches!(denied, Err(AppError::Forbidden(_))));

        let saved = update_user(
            state.clone(),
            Path(target),
            admin_headers.clone(),
            body(serde_json::json!({"employee_no":" 00Ab "})),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        assert_eq!(saved.employee_no.as_deref(), Some("00Ab"));
        let renamed = update_user(
            state.clone(),
            Path(target),
            admin_headers.clone(),
            body(serde_json::json!({"username":"renamed_target","is_active":false})),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        assert_eq!(renamed.employee_no, saved.employee_no);

        let conn = pool.get().unwrap();
        let other_user = UserExportRow {
            module: UserExportModule::Work,
            username: "permission_manager".into(),
            employee_no: "00aB".into(),
            division: String::new(),
            group: String::new(),
            roles: vec![],
        };
        let mut rows =
            parse_user_import_workbook(&build_user_export_workbook(&[other_user]).unwrap())
                .unwrap();
        assert!(validate_import_identities(&conn, &mut rows, true).is_err());
        rows[0].username = renamed.username.clone();
        assert_eq!(
            validate_import_identities(&conn, &mut rows, true).unwrap(),
            [Some(target)]
        );
        rows.push(rows[0].clone());
        assert!(validate_import_identities(&conn, &mut rows, true).is_err());
        drop(conn);

        let cleared = update_user(
            state.clone(),
            Path(target),
            admin_headers.clone(),
            body(serde_json::json!({"employee_no":null})),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        assert!(cleared.employee_no.is_none());
        let conflict = update_user(
            state,
            Path(manager),
            admin_headers,
            body(serde_json::json!({"employee_no":"00aB"})),
        )
        .await;
        assert!(matches!(conflict, Err(AppError::EmployeeNoConflict(_))));
    }

    #[tokio::test]
    async fn employee_number_request_needs_explicit_system_admin_review() {
        let (pool, manager, target) = fixture();
        let state = State((pool.clone(), Arc::new(AppConfig::load())));
        let admin = user_repo::find_by_username(&pool, "admin")
            .unwrap()
            .unwrap();
        let conn = pool.get().unwrap();
        conn.execute("UPDATE users SET is_admin=0 WHERE id=?1", [admin.id])
            .unwrap();
        conn.execute(
            "INSERT INTO user_roles(user_id,role_id) SELECT ?1,id FROM roles WHERE system_key='system_admin' ON CONFLICT DO NOTHING",
            [admin.id],
        ).unwrap();
        drop(conn);
        let (admin_headers, _) = session(&pool, admin.id);
        let (manager_headers, _) = session(&pool, manager);
        let (target_headers, _) = session(&pool, target);
        let pending = |number: Option<&str>| {
            Json(EmployeeNoRequest {
                employee_no: number.map(str::to_owned),
            })
        };
        let decision = |number: &str, approve| {
            Json(EmployeeNoReview {
                pending_employee_no: number.into(),
                approve,
            })
        };
        let read = |profile: UserProfile| serde_json::to_value(profile).unwrap();

        let staff = request_employee_no(
            state.clone(),
            target_headers.clone(),
            pending(Some(" 0007a ")),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        assert_eq!(staff.user.id, target);
        assert_eq!(staff.pending_employee_no.as_deref(), Some("0007a"));
        assert!(staff.user.employee_no.is_none());
        assert!(serde_json::to_value(&staff.user)
            .unwrap()
            .get("pending_employee_no")
            .is_none());
        let own_profile = me(state.clone(), target_headers.clone())
            .await
            .unwrap()
            .0
            .data
            .unwrap();
        assert_eq!(read(own_profile)["pending_employee_no"], "0007a");
        let admin_profile = me(state.clone(), admin_headers.clone())
            .await
            .unwrap()
            .0
            .data
            .unwrap();
        assert!(!admin_profile.user.is_admin && admin_profile.is_system_admin);

        for (headers, can_see) in [
            (admin_headers.clone(), true),
            (manager_headers.clone(), false),
        ] {
            let users = list_users(state.clone(), headers)
                .await
                .unwrap()
                .0
                .data
                .unwrap();
            let staff = users
                .into_iter()
                .find(|entry| entry.user.id == target)
                .unwrap();
            assert_eq!(read(staff).get("pending_employee_no").is_some(), can_see);
        }
        assert!(matches!(
            review_employee_no(
                state.clone(),
                Path(target),
                manager_headers.clone(),
                decision("0007a", true)
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        let _ = request_employee_no(state.clone(), target_headers.clone(), pending(None))
            .await
            .unwrap();
        let _ = request_employee_no(
            state.clone(),
            target_headers.clone(),
            pending(Some("0007B")),
        )
        .await
        .unwrap();
        assert!(matches!(
            review_employee_no(
                state.clone(),
                Path(target),
                admin_headers.clone(),
                decision("0007a", true)
            )
            .await,
            Err(AppError::Conflict(_))
        ));
        let _ = review_employee_no(
            state.clone(),
            Path(target),
            admin_headers.clone(),
            decision("0007B", true),
        )
        .await
        .unwrap();
        let bound = me(state.clone(), target_headers.clone())
            .await
            .unwrap()
            .0
            .data
            .unwrap();
        assert_eq!(bound.user.employee_no.as_deref(), Some("0007B"));
        assert!(bound.pending_employee_no.is_none());
        assert!(matches!(
            request_employee_no(state.clone(), target_headers.clone(), pending(Some("0500"))).await,
            Err(AppError::Forbidden(_))
        ));

        pool.get().unwrap().execute(
            "INSERT INTO user_affiliation_group_links(user_id,affiliation_group_id) SELECT ?1,id FROM user_affiliation_groups WHERE code='analysis'",
            [target],
        ).unwrap();
        let _ = update_user(
            state.clone(),
            Path(target),
            admin_headers.clone(),
            Json(serde_json::from_value(serde_json::json!({"employee_no":"0099"})).unwrap()),
        )
        .await
        .unwrap();
        let corrected = me(state.clone(), target_headers)
            .await
            .unwrap()
            .0
            .data
            .unwrap();
        assert_eq!(corrected.user.employee_no.as_deref(), Some("0099"));
        assert_eq!(corrected.user.affiliation_groups, ["分析组"]);
        let _ = request_employee_no(
            state.clone(),
            manager_headers.clone(),
            pending(Some("0007b")),
        )
        .await
        .unwrap();
        assert!(matches!(
            review_employee_no(
                state.clone(),
                Path(manager),
                admin_headers.clone(),
                decision("0007b", true)
            )
            .await,
            Err(AppError::EmployeeNoConflict(_))
        ));
        let _ = review_employee_no(
            state.clone(),
            Path(manager),
            admin_headers,
            decision("0007b", false),
        )
        .await
        .unwrap();
        let rejected = me(state, manager_headers).await.unwrap().0.data.unwrap();
        assert!(rejected.pending_employee_no.is_none() && rejected.user.employee_no.is_none());

        let audit_count: i64 = pool.get().unwrap().query_row(
            "SELECT COUNT(*) FROM audit_log WHERE table_name='users' AND user_id=?1 AND (detail LIKE '%绑定工号%' OR detail LIKE '%工号申请%')",
            [admin.id],
            |row| row.get(0),
        ).unwrap();
        assert_eq!(audit_count, 2);
    }

    #[tokio::test]
    async fn public_account_cannot_request_an_employee_number() {
        let (pool, _, target) = fixture();
        pool.get().unwrap().execute(
            "UPDATE users SET role_id=(SELECT id FROM roles WHERE system_key IN ('rd_public_account','public_account') ORDER BY id LIMIT 1) WHERE id=?1",
            [target],
        ).unwrap();
        let headers = session(&pool, target).0;
        let state = State((pool, Arc::new(AppConfig::load())));
        assert!(matches!(
            request_employee_no(
                state,
                headers,
                Json(EmployeeNoRequest {
                    employee_no: Some("0010".into())
                })
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
    }

    #[tokio::test]
    async fn legacy_role_id_cannot_bypass_manager_role_validation() {
        let (pool, manager, target) = fixture();
        let admin_role: i64 = pool
            .get()
            .unwrap()
            .query_row(
                "SELECT id FROM roles WHERE system_key='system_admin'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let manager_user = user_repo::find_by_id(&pool, manager).unwrap().unwrap();
        assert!(
            !leader_assignable_roles(&pool, &manager_user.role_ids).unwrap(),
            "untemplated custom role must not pass the assignment whitelist"
        );
        let (headers, _) = session(&pool, manager);
        let body: UserUpdate =
            serde_json::from_value(serde_json::json!({"role_id": admin_role})).unwrap();
        let result = update_user(
            State((pool.clone(), Arc::new(AppConfig::load()))),
            Path(target),
            headers,
            Json(body),
        )
        .await;
        assert!(
            matches!(result, Err(AppError::Forbidden(_))),
            "unexpected update error: {:?}",
            result.as_ref().err()
        );
        let target = user_repo::find_by_id(&pool, target).unwrap().unwrap();
        assert!(target.role_id.is_none());
        assert!(!target.permissions.iter().any(|value| value == "*"));

        let mut conflicting: UserUpdate = serde_json::from_value(
            serde_json::json!({"role_id": admin_role,"role_ids": [admin_role+1]}),
        )
        .unwrap();
        assert!(normalize_update_roles(&mut conflicting).is_err());
        let admin = user_repo::find_by_username(&pool, "admin")
            .unwrap()
            .unwrap();
        let (admin_headers, _) = session(&pool, admin.id);
        let body: UserUpdate =
            serde_json::from_value(serde_json::json!({"role_id": admin_role})).unwrap();
        let _ = update_user(
            State((pool.clone(), Arc::new(AppConfig::load()))),
            Path(target.id),
            admin_headers,
            Json(body),
        )
        .await
        .unwrap();
        let granted = user_repo::find_by_id(&pool, target.id).unwrap().unwrap();
        assert!(granted.is_admin);
        assert_eq!(granted.role_ids, vec![admin_role]);
    }

    #[tokio::test]
    async fn both_password_change_paths_revoke_existing_sessions() {
        let (pool, manager, target) = fixture();
        let (headers, first) = session(&pool, target);
        let (_, second) = session(&pool, target);
        let _ = change_password(
            State((pool.clone(), Arc::new(AppConfig::load()))),
            headers,
            Json(ChangePasswordRequest {
                old_password: "test-password".into(),
                new_password: "changed-password".into(),
            }),
        )
        .await
        .unwrap();
        assert!(auth_service::verify_active_token(&pool, &first).is_err());
        assert!(auth_service::verify_active_token(&pool, &second).is_err());

        let (_, token) = session(&pool, target);
        let (manager_headers, _) = session(&pool, manager);
        let body: UserUpdate =
            serde_json::from_value(serde_json::json!({"password":"reset-password"})).unwrap();
        let _ = update_user(
            State((pool.clone(), Arc::new(AppConfig::load()))),
            Path(target),
            manager_headers,
            Json(body),
        )
        .await
        .unwrap();
        assert!(auth_service::verify_active_token(&pool, &token).is_err());
        let target = user_repo::find_by_id(&pool, target).unwrap().unwrap();
        assert!(auth_service::verify_password(
            "reset-password",
            &target.password
        ));
    }
}
