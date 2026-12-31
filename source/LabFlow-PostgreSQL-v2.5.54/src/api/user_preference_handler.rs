use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::ApiResponse;
use crate::service::authz_service;
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    Json, Router,
};
use serde::{Deserialize, Serialize};

const MAX_STYLE_BYTES: usize = 65_536;
const MAX_PRESETS_PER_MODULE: i64 = 3;

fn validate_module_key(key: &str) -> Result<()> {
    let valid = !key.is_empty()
        && key.len() <= 40
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-');
    if !valid {
        return Err(AppError::Validation("表格样式标识无效".into()));
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct UserTableStyleResponse {
    pub module_key: String,
    pub value: serde_json::Value,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UserTableStyleUpdate {
    pub value: serde_json::Value,
}

#[derive(Debug, Serialize)]
pub struct UserTableStylePresetResponse {
    pub id: i64,
    pub module_key: String,
    pub name: String,
    pub value: serde_json::Value,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UserTableStylePresetSave {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    pub value: serde_json::Value,
}

pub fn router(pool: DbPool) -> Router {
    Router::new()
        .route(
            "/api/user-preferences/table-style/:module_key",
            axum::routing::get(get_table_style)
                .put(upsert_table_style)
                .delete(delete_table_style),
        )
        .route(
            "/api/user-preferences/table-style/:module_key/presets",
            axum::routing::get(list_presets).post(save_preset),
        )
        .route(
            "/api/user-preferences/table-style/:module_key/presets/:id",
            axum::routing::delete(delete_preset),
        )
        .with_state(pool)
}

async fn get_table_style(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(module_key): Path<String>,
) -> Result<Json<ApiResponse<UserTableStyleResponse>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    validate_module_key(&module_key)?;
    if ctx.user.is_public_account {
        return Ok(Json(ApiResponse::ok_msg("公共账号仅使用本机样式")));
    }
    use postgres_compat::OptionalExtension;
    let conn = pool.get()?;
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT style_json, updated_at FROM user_table_styles WHERE user_id=?1 AND module_key=?2",
            postgres_compat::params![ctx.user.id, &module_key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        Some((raw, updated_at)) => {
            let value = serde_json::from_str(&raw).unwrap_or(serde_json::Value::Null);
            Ok(Json(ApiResponse::ok(UserTableStyleResponse {
                module_key,
                value,
                updated_at,
            })))
        }
        None => Ok(Json(ApiResponse::ok_msg("未配置个人云端样式"))),
    }
}

async fn upsert_table_style(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(module_key): Path<String>,
    Json(body): Json<UserTableStyleUpdate>,
) -> Result<Json<ApiResponse<UserTableStyleResponse>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    validate_module_key(&module_key)?;
    if ctx.user.is_public_account {
        return Err(AppError::Forbidden(
            "公共账号不支持云端样式同步，仅保存本机".into(),
        ));
    }
    if !body.value.is_object() {
        return Err(AppError::Validation("表格样式格式无效".into()));
    }
    let style_json = serde_json::to_string(&body.value)
        .map_err(|e| AppError::Validation(format!("样式序列化失败: {e}")))?;
    if style_json.len() > MAX_STYLE_BYTES {
        return Err(AppError::Validation("表格样式数据过大".into()));
    }
    let conn = pool.get()?;
    let updated_at: String = conn.query_row(
        "INSERT INTO user_table_styles (user_id, module_key, style_json, updated_at)
         VALUES (?1, ?2, ?3, to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS'))
         ON CONFLICT (user_id, module_key)
         DO UPDATE SET style_json = EXCLUDED.style_json,
                       updated_at = to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS')
         RETURNING updated_at",
        postgres_compat::params![ctx.user.id, &module_key, &style_json],
        |r| r.get(0),
    )?;
    Ok(Json(ApiResponse::ok(UserTableStyleResponse {
        module_key,
        value: body.value,
        updated_at,
    })))
}

async fn delete_table_style(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(module_key): Path<String>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    validate_module_key(&module_key)?;
    if ctx.user.is_public_account {
        return Err(AppError::Forbidden(
            "公共账号不支持云端样式同步，仅使用本机".into(),
        ));
    }
    let conn = pool.get()?;
    conn.execute(
        "DELETE FROM user_table_styles WHERE user_id=?1 AND module_key=?2",
        postgres_compat::params![ctx.user.id, &module_key],
    )?;
    Ok(Json(ApiResponse::ok_msg("已清除个人云端样式")))
}

async fn list_presets(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(module_key): Path<String>,
) -> Result<Json<ApiResponse<Vec<UserTableStylePresetResponse>>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    validate_module_key(&module_key)?;
    if ctx.user.is_public_account {
        return Ok(Json(ApiResponse::ok(vec![])));
    }
    let conn = pool.get()?;
    let mut stmt = conn.prepare(
        "SELECT id, module_key, name, style_json, updated_at
           FROM user_table_style_presets
          WHERE user_id=?1 AND module_key=?2
          ORDER BY updated_at DESC, id DESC",
    )?;
    let rows = stmt.query_map(postgres_compat::params![ctx.user.id, &module_key], |r| {
        let raw: String = r.get(3)?;
        Ok(UserTableStylePresetResponse {
            id: r.get(0)?,
            module_key: r.get(1)?,
            name: r.get(2)?,
            value: serde_json::from_str(&raw).unwrap_or(serde_json::Value::Null),
            updated_at: r.get(4)?,
        })
    })?;
    Ok(Json(ApiResponse::ok(
        rows.collect::<std::result::Result<Vec<_>, _>>()?,
    )))
}

async fn save_preset(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(module_key): Path<String>,
    Json(body): Json<UserTableStylePresetSave>,
) -> Result<Json<ApiResponse<UserTableStylePresetResponse>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    validate_module_key(&module_key)?;
    if ctx.user.is_public_account {
        return Err(AppError::Forbidden(
            "公共账号不支持云端视图预设，仅保存在本机".into(),
        ));
    }
    let name = body.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation("视图名称不能为空".into()));
    }
    if name.chars().count() > 30 {
        return Err(AppError::Validation("视图名称不能超过 30 个字".into()));
    }
    if !body.value.is_object() {
        return Err(AppError::Validation("表格样式格式无效".into()));
    }
    let style_json = serde_json::to_string(&body.value)
        .map_err(|e| AppError::Validation(format!("样式序列化失败: {e}")))?;
    if style_json.len() > MAX_STYLE_BYTES {
        return Err(AppError::Validation("表格样式数据过大".into()));
    }

    use postgres_compat::OptionalExtension;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let (id, updated_at): (i64, String) = if let Some(target_id) = body.id {
        let updated: Option<(i64, String)> = tx
            .query_row(
                "UPDATE user_table_style_presets
                    SET name=?1, style_json=?2,
                        updated_at=to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS')
                  WHERE id=?3 AND user_id=?4 AND module_key=?5
                  RETURNING id, updated_at",
                postgres_compat::params![&name, &style_json, target_id, ctx.user.id, &module_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match updated {
            Some(row) => row,
            None => return Err(AppError::NotFound("目标个人视图不存在".into())),
        }
    } else {
        let count: i64 = tx.query_row(
            "SELECT COUNT(*)::BIGINT FROM user_table_style_presets WHERE user_id=?1 AND module_key=?2",
            postgres_compat::params![ctx.user.id, &module_key],
            |r| r.get(0),
        )?;
        if count >= MAX_PRESETS_PER_MODULE {
            return Err(AppError::Validation(
                "最多保存 3 套个人视图样式，请选择覆盖已有视图或删除后再保存".into(),
            ));
        }
        tx.query_row(
            "INSERT INTO user_table_style_presets (user_id, module_key, name, style_json)
             VALUES (?1, ?2, ?3, ?4)
             RETURNING id, updated_at",
            postgres_compat::params![ctx.user.id, &module_key, &name, &style_json],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?
    };
    tx.execute(
        "INSERT INTO user_table_styles (user_id, module_key, style_json, updated_at)
         VALUES (?1, ?2, ?3, to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS'))
         ON CONFLICT (user_id, module_key)
         DO UPDATE SET style_json = EXCLUDED.style_json,
                       updated_at = to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS')",
        postgres_compat::params![ctx.user.id, &module_key, &style_json],
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(UserTableStylePresetResponse {
        id,
        module_key,
        name,
        value: body.value,
        updated_at,
    })))
}

async fn delete_preset(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path((module_key, id)): Path<(String, i64)>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    validate_module_key(&module_key)?;
    if ctx.user.is_public_account {
        return Err(AppError::Forbidden(
            "公共账号不支持云端视图预设，仅保存在本机".into(),
        ));
    }
    let conn = pool.get()?;
    let affected = conn.execute(
        "DELETE FROM user_table_style_presets WHERE id=?1 AND user_id=?2 AND module_key=?3",
        postgres_compat::params![id, ctx.user.id, &module_key],
    )?;
    if affected == 0 {
        return Err(AppError::NotFound("个人视图不存在".into()));
    }
    Ok(Json(ApiResponse::ok_msg("已删除个人视图")))
}
