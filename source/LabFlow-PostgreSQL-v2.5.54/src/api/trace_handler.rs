use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::{trace::RecordEvent, ApiResponse};
use crate::repo::trace_repo;
use crate::service::authz_service;
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    Json, Router,
};
use serde::Serialize;
use std::collections::{HashSet, VecDeque};

fn table_for_module(module: &str) -> Result<&'static str> {
    match module {
        "work" => Ok("work_records"),
        "rd" => Ok("rd_work_records"),
        "sample-info" => Ok("sample_info_records"),
        _ => Err(AppError::Validation("无效的溯源模块".into())),
    }
}

#[derive(Debug, Serialize)]
pub struct TraceChainNode {
    pub id: i64,
    pub business_no: String,
    pub display_seq: String,
    pub sequence_no: i64,
    pub status: String,
    pub created_at: String,
    pub source_record_id: Option<i64>,
    pub is_current: bool,
}

#[derive(Debug, Serialize)]
pub struct TraceWorkloadEntry {
    pub id: i64,
    pub business_no: String,
    pub source_record_id: i64,
    pub user_name: String,
    pub quantity: i64,
    pub method_name: String,
    pub recorded_at: String,
    pub created_at: String,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct TraceChainResponse {
    pub module: String,
    pub current_id: i64,
    pub chain: Vec<TraceChainNode>,
    pub events: Vec<RecordEvent>,
    pub workloads: Vec<TraceWorkloadEntry>,
}

pub fn router(pool: DbPool) -> Router {
    Router::new()
        .route("/api/trace/:module/:id", axum::routing::get(list))
        .route(
            "/api/trace/:module/:id/chain",
            axum::routing::get(list_chain),
        )
        .with_state(pool)
}

async fn list(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path((module, id)): Path<(String, i64)>,
) -> Result<Json<ApiResponse<Vec<RecordEvent>>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    authz_service::require_permission(&ctx, "manage:audit")?;
    Ok(Json(ApiResponse::ok(trace_repo::list(
        &pool,
        table_for_module(&module)?,
        id,
    )?)))
}

async fn list_chain(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path((module, id)): Path<(String, i64)>,
) -> Result<Json<ApiResponse<TraceChainResponse>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    authz_service::require_permission(&ctx, "manage:audit")?;
    if module != "rd" && module != "sample-info" {
        return Err(AppError::Validation(
            "仅支持研发送样与样品信息登记溯源".into(),
        ));
    }

    let table_name = table_for_module(&module)?;
    let seq_expr = if module == "rd" { "id" } else { "seq_no" };
    let conn = pool.get()?;

    // Walk up source_record_id ancestors (max depth 20)
    let mut visited = HashSet::new();
    let mut root_id = id;
    for _ in 0..20 {
        if !visited.insert(root_id) {
            break;
        }
        let parent: Option<i64> = conn
            .query_row(
                &format!("SELECT source_record_id FROM {table_name} WHERE id=?1"),
                [root_id],
                |r| r.get(0),
            )
            .unwrap_or(None);
        match parent {
            Some(pid) if !visited.contains(&pid) => root_id = pid,
            _ => break,
        }
    }

    // BFS down descendants from root_id (max 50 nodes)
    let mut chain_ids = Vec::new();
    let mut seen = HashSet::new();
    let mut queue = VecDeque::new();
    queue.push_back(root_id);
    seen.insert(root_id);
    while let Some(cur) = queue.pop_front() {
        chain_ids.push(cur);
        if chain_ids.len() >= 50 {
            break;
        }
        if let Ok(mut stmt) = conn.prepare(&format!(
            "SELECT id FROM {table_name} WHERE source_record_id=?1 ORDER BY id ASC"
        )) {
            if let Ok(rows) = stmt.query_map([cur], |r| r.get::<_, i64>(0)) {
                for row in rows.flatten() {
                    if seen.insert(row) && chain_ids.len() + queue.len() < 50 {
                        queue.push_back(row);
                    }
                }
            }
        }
    }
    if !seen.contains(&id) {
        chain_ids.push(id);
    }

    let mut chain = Vec::new();
    for cid in &chain_ids {
        if let Ok(node) = conn.query_row(
            &format!(
                "SELECT id, COALESCE(business_no,''), COALESCE(display_seq,''), COALESCE({seq_expr}, id), COALESCE(status,''), COALESCE(created_at,''), source_record_id FROM {table_name} WHERE id=?1"
            ),
            [*cid],
            |r| {
                Ok(TraceChainNode {
                    id: r.get(0)?,
                    business_no: r.get(1)?,
                    display_seq: r.get(2)?,
                    sequence_no: r.get(3)?,
                    status: r.get(4)?,
                    created_at: r.get(5)?,
                    source_record_id: r.get(6)?,
                    is_current: *cid == id,
                })
            },
        ) {
            chain.push(node);
        }
    }

    let placeholders = (1..=chain_ids.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let events = {
        let sql = format!(
            "SELECT id, module, table_name, record_id, business_no, event_type,
                    from_status, to_status, operator, operated_at, reason, before_json, after_json
             FROM record_events
             WHERE table_name='{table_name}' AND record_id IN ({placeholders})
             ORDER BY operated_at ASC, id ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(postgres_compat::params_from_iter(chain_ids.iter()), |row| {
            let before: Option<String> = row.get(11)?;
            let after: Option<String> = row.get(12)?;
            Ok(RecordEvent {
                id: row.get(0)?,
                module: row.get(1)?,
                table_name: row.get(2)?,
                record_id: row.get(3)?,
                business_no: row.get(4)?,
                event_type: row.get(5)?,
                from_status: row.get(6)?,
                to_status: row.get(7)?,
                operator: row.get(8)?,
                operated_at: row.get(9)?,
                reason: row.get::<_, String>(10).unwrap_or_default(),
                before_data: before.and_then(|value| serde_json::from_str(&value).ok()),
                after_data: after.and_then(|value| serde_json::from_str(&value).ok()),
            })
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()?
    };

    let source_filter = if module == "rd" {
        "source_type='rd_sample'"
    } else {
        "source_type IN ('sample_info_sample','sample_info')"
    };
    let workloads = {
        let sql = format!(
            "SELECT w.id, COALESCE(w.business_no,''), COALESCE(w.source_record_id,0), COALESCE(w.user_name,''),
                    COALESCE(w.quantity,0)::BIGINT, COALESCE(NULLIF(w.method_name_snapshot,''), COALESCE(m.name,'')),
                    COALESCE(w.recorded_at,''), COALESCE(w.created_at,''), w.deleted_at
             FROM work_records w
             LEFT JOIN methods m ON m.id=w.method_id
             WHERE {source_filter} AND w.source_record_id IN ({placeholders})
             ORDER BY w.created_at ASC, w.id ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(postgres_compat::params_from_iter(chain_ids.iter()), |row| {
            Ok(TraceWorkloadEntry {
                id: row.get(0)?,
                business_no: row.get(1)?,
                source_record_id: row.get(2)?,
                user_name: row.get(3)?,
                quantity: row.get(4)?,
                method_name: row.get(5)?,
                recorded_at: row.get(6)?,
                created_at: row.get(7)?,
                deleted_at: row.get(8)?,
            })
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()?
    };

    Ok(Json(ApiResponse::ok(TraceChainResponse {
        module,
        current_id: id,
        chain,
        events,
        workloads,
    })))
}
