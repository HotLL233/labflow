use super::{authorize, begin_read, IntegrationState, PullError, PullResult};
use crate::api::sample_info_attachment_handler::attachment_content_disposition;
use crate::config::AppConfig;
use crate::error::AppError;
use crate::models::ApiResponse;
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    response::IntoResponse,
    Json,
};
use chrono::NaiveDate;
use postgres_compat::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SampleInfoPullQuery {
    pub(super) start: Option<NaiveDate>,
    pub(super) end: Option<NaiveDate>,
    pub(super) type_key: Option<String>,
    pub(super) status: Option<String>,
    pub(super) page: Option<i64>,
    pub(super) page_size: Option<i64>,
}

fn parse_extra_fields(raw: Option<&str>) -> Value {
    let Some(text) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return json!({});
    };
    serde_json::from_str::<Value>(text).unwrap_or_else(|_| json!({}))
}

fn record_division_allowed(
    departments: Option<&[i64]>,
    execution_division_id: Option<i64>,
    division_id: Option<i64>,
) -> bool {
    let Some(allowed) = departments else {
        return true;
    };
    execution_division_id
        .or(division_id)
        .is_some_and(|id| allowed.contains(&id))
}

fn record_date_in_bounds(submitted_at: &str, start: NaiveDate, end: NaiveDate) -> bool {
    submitted_at
        .trim()
        .get(..10)
        .and_then(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").ok())
        .is_some_and(|date| date >= start && date <= end)
}

pub(super) fn query_sample_info_records(
    state: &IntegrationState,
    token: &str,
    query: SampleInfoPullQuery,
) -> PullResult<Value> {
    let conn = state.pool.get().map_err(AppError::from)?;
    let link = authorize(&conn, token)?;
    if !link.config.access().sample_info {
        return Err(AppError::Forbidden("此令牌未授权读取样品信息登记记录".into()).into());
    }
    let (first, last) = link.config.date_bounds()?;
    let (start, end) = match (query.start, query.end) {
        (None, None) => (first, last),
        (Some(start), Some(end)) if start <= end => (start, end),
        _ => {
            return Err(AppError::Validation(
                "请同时指定有效的 start 和 end，起始日不得晚于结束日".into(),
            )
            .into())
        }
    };
    if start < first || end > last {
        return Err(AppError::Forbidden("查询日期超出此接入授权的月份".into()).into());
    }
    let page = query.page.unwrap_or(1);
    let page_size = query.page_size.unwrap_or(100);
    if page <= 0 || !(1..=200).contains(&page_size) {
        return Err(AppError::Validation("page 须大于 0，pageSize 须为 1–200".into()).into());
    }
    let offset = (page - 1)
        .checked_mul(page_size)
        .ok_or_else(|| AppError::Validation("页码超出范围".into()))?;

    let next_day = end
        .succ_opt()
        .ok_or_else(|| AppError::Validation("结束日期超出范围".into()))?;
    let mut clauses = vec![
        "r.deleted_at IS NULL".to_string(),
        "r.submitted_at_ts >= CAST(CAST(?1 AS TEXT) AS TIMESTAMP)".to_string(),
        "r.submitted_at_ts < CAST(CAST(?2 AS TEXT) AS TIMESTAMP)".to_string(),
    ];
    let mut params: Vec<String> = vec![start.to_string(), next_day.to_string()];
    if let Some(ids) = link.config.departments.ids() {
        let joined = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
        clauses.push(format!(
            "COALESCE(r.execution_division_id, r.division_id) IN ({joined})"
        ));
    }
    if let Some(type_key) = query
        .type_key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let idx = params.len() + 1;
        clauses.push(format!("r.type_key = ?{idx}"));
        params.push(type_key.to_string());
    }
    if let Some(status) = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let idx = params.len() + 1;
        clauses.push(format!("r.status = ?{idx}"));
        params.push(status.to_string());
    }
    let where_sql = clauses.join(" AND ");
    let tx = begin_read(&conn)?;

    let count_sql = format!("SELECT COUNT(*) FROM sample_info_records r WHERE {where_sql}");
    let total: i64 = {
        let refs: Vec<&dyn postgres_compat::types::ToSql> = params
            .iter()
            .map(|value| value as &dyn postgres_compat::types::ToSql)
            .collect();
        tx.query_row(
            &count_sql,
            postgres_compat::params_from_iter(refs.iter()),
            |row| row.get(0),
        )
        .map_err(AppError::from)?
    };

    let limit_idx = params.len() + 1;
    let offset_idx = params.len() + 2;
    let list_sql = format!(
        "SELECT r.id, COALESCE(r.business_no,''), r.status, r.seq_no, r.batch_no, r.user_name, \
                r.lab_name, r.project_name, r.project_id, r.submitted_at, r.detection_date, \
                r.sampled_by, r.sampled_at, r.detected_by, r.main_components, r.detection_type, \
                r.type_key, COALESCE(st.label, r.type_key), r.division_id, COALESCE(d.name,''), \
                r.execution_division_id, COALESCE(r.execution_division_name_snapshot,''), \
                r.quantity, r.extra_fields, r.notes, r.created_at, r.updated_at, r.group_id \
         FROM sample_info_records r \
         LEFT JOIN divisions d ON d.id = r.division_id \
         LEFT JOIN sample_info_types st ON st.type_key = r.type_key \
         WHERE {where_sql} \
         ORDER BY r.id DESC \
         LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    );
    let mut query_params = params.clone();
    query_params.push(page_size.to_string());
    query_params.push(offset.to_string());
    let refs: Vec<&dyn postgres_compat::types::ToSql> = query_params
        .iter()
        .map(|value| value as &dyn postgres_compat::types::ToSql)
        .collect();
    let mut stmt = tx.prepare(&list_sql).map_err(AppError::from)?;
    let rows = stmt
        .query_map(postgres_compat::params_from_iter(refs.iter()), |row| {
            let extra_raw: Option<String> = row.get(23)?;
            Ok((
                row.get::<_, i64>(0)?,
                json!({
                    "id": row.get::<_, i64>(0)?,
                    "business_no": row.get::<_, String>(1)?,
                    "status": row.get::<_, String>(2)?,
                    "seq_no": row.get::<_, i64>(3)?,
                    "batch_no": row.get::<_, String>(4)?,
                    "user_name": row.get::<_, String>(5)?,
                    "lab_name": row.get::<_, String>(6)?,
                    "project_name": row.get::<_, String>(7)?,
                    "project_id": row.get::<_, Option<i64>>(8)?,
                    "submitted_at": row.get::<_, String>(9)?,
                    "detection_date": row.get::<_, String>(10)?,
                    "sampled_by": row.get::<_, String>(11)?,
                    "sampled_at": row.get::<_, Option<String>>(12)?,
                    "detected_by": row.get::<_, String>(13)?,
                    "main_components": row.get::<_, String>(14)?,
                    "detection_type": row.get::<_, String>(15)?,
                    "type_key": row.get::<_, String>(16)?,
                    "type_label": row.get::<_, String>(17)?,
                    "division_id": row.get::<_, Option<i64>>(18)?,
                    "division_name": row.get::<_, String>(19)?,
                    "execution_division_id": row.get::<_, Option<i64>>(20)?,
                    "execution_division_name": row.get::<_, String>(21)?,
                    "quantity": row.get::<_, i64>(22)?,
                    "extra_fields": parse_extra_fields(extra_raw.as_deref()),
                    "notes": row.get::<_, String>(24)?,
                    "created_at": row.get::<_, String>(25)?,
                    "updated_at": row.get::<_, Option<String>>(26)?,
                    "group_id": row.get::<_, Option<i64>>(27)?,
                }),
            ))
        })
        .map_err(AppError::from)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(AppError::from)?;
    drop(stmt);

    let record_ids: Vec<i64> = rows.iter().map(|(id, _)| *id).collect();
    let mut attachments_by_record: HashMap<i64, Vec<Value>> = HashMap::new();
    if !record_ids.is_empty() {
        let id_list = record_ids
            .iter()
            .map(i64::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let mut att_stmt = tx
            .prepare(&format!(
                "SELECT id, record_id, file_name, file_size, file_type, created_at \
                 FROM sample_info_attachments \
                 WHERE deleted_at IS NULL AND record_id IN ({id_list}) \
                 ORDER BY created_at DESC, id DESC"
            ))
            .map_err(AppError::from)?;
        let att_rows = att_stmt
            .query_map([], |row| {
                let att_id: i64 = row.get(0)?;
                let record_id: i64 = row.get(1)?;
                Ok((
                    record_id,
                    json!({
                        "id": att_id,
                        "record_id": record_id,
                        "file_name": row.get::<_, String>(2)?,
                        "file_size": row.get::<_, i64>(3)?,
                        "file_type": row.get::<_, String>(4)?,
                        "created_at": row.get::<_, String>(5)?,
                        "download_path": format!("/api/lab/integration/v1/sample-info-attachments/{att_id}/file"),
                        "unified_download_path": format!("/api/lab/integration/v1/data/attachments/{att_id}"),
                    }),
                ))
            })
            .map_err(AppError::from)?;
        for item in att_rows {
            let (record_id, value) = item.map_err(AppError::from)?;
            attachments_by_record
                .entry(record_id)
                .or_default()
                .push(value);
        }
    }
    tx.commit().map_err(AppError::from)?;

    if authorize(&conn, token)?.revision != link.revision {
        return Err(PullError::stale());
    }

    let items: Vec<Value> = rows
        .into_iter()
        .map(|(id, mut item)| {
            let atts = attachments_by_record.remove(&id).unwrap_or_default();
            item["attachments"] = Value::Array(atts);
            item
        })
        .collect();
    let has_more = offset + (items.len() as i64) < total;
    Ok(json!({
        "start": start.to_string(),
        "end": end.to_string(),
        "page": page,
        "pageSize": page_size,
        "total": total,
        "hasMore": has_more,
        "items": items,
    }))
}

pub(super) async fn list_records(
    State(state): State<IntegrationState>,
    headers: HeaderMap,
    Query(query): Query<SampleInfoPullQuery>,
) -> PullResult<Json<ApiResponse<Value>>> {
    super::read_data(state, headers, move |state, token| {
        query_sample_info_records(state, token, query)
    })
    .await
}

pub(super) async fn download_attachment(
    State(state): State<IntegrationState>,
    headers: HeaderMap,
    Path(att_id): Path<i64>,
) -> std::result::Result<impl IntoResponse, PullError> {
    let token_digest = super::token_digest(&headers)?;
    let _slot = state
        .read_slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|error| AppError::Internal(error.to_string()))?;

    let pool = state.pool.clone();
    let (file_name, stored_name, file_type) = tokio::task::spawn_blocking(move || -> PullResult<(String, String, String)> {
        let conn = pool.get().map_err(AppError::from)?;
        let link = authorize(&conn, &token_digest)?;
        if !link.config.access().sample_info {
            return Err(AppError::Forbidden("此令牌未授权读取样品信息登记附件".into()).into());
        }
        let (first, last) = link.config.date_bounds()?;
        let row: Option<(String, String, String, String, Option<i64>, Option<i64>)> = conn
            .query_row(
                "SELECT a.file_name, a.stored_name, a.file_type, r.submitted_at, r.execution_division_id, r.division_id
                 FROM sample_info_attachments a
                 JOIN sample_info_records r ON r.id = a.record_id
                 WHERE a.id = ?1 AND a.deleted_at IS NULL AND r.deleted_at IS NULL",
                [att_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()
            .map_err(AppError::from)?;
        let (file_name, stored_name, file_type, submitted_at, exec_div, div_id) =
            row.ok_or_else(|| AppError::NotFound("附件不存在".into()))?;
        if !record_division_allowed(link.config.departments.ids(), exec_div, div_id)
            || !record_date_in_bounds(&submitted_at, first, last)
        {
            return Err(AppError::Forbidden("附件所属记录超出此令牌授权范围".into()).into());
        }
        Ok((file_name, stored_name, file_type))
    })
    .await
    .map_err(|error| AppError::Internal(error.to_string()))??;

    let file_path = AppConfig::load().attachments_dir().join(&stored_name);
    let bytes = tokio::fs::read(&file_path)
        .await
        .map_err(|error| AppError::NotFound(format!("附件文件不存在: {error}")))?;
    let ct = if file_type.trim().is_empty() {
        "application/octet-stream".to_string()
    } else {
        file_type
    };
    let disposition = attachment_content_disposition(&file_name, &ct);
    Ok((
        [
            (header::CONTENT_TYPE, ct),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        bytes,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use serde_json::json;
    use std::sync::{Arc, Mutex};
    use tokio::sync::Semaphore;

    #[test]
    fn sample_info_integration_returns_records_and_attachment_metadata() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute(
            "INSERT INTO divisions(name,code) VALUES ('整合部','INT')",
            [],
        )
        .unwrap();
        let div_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO sample_info_records(status,seq_no,batch_no,user_name,lab_name,project_name,submitted_at,detection_date,main_components,detection_type,type_key,division_id,execution_division_id,quantity,extra_fields)
             VALUES ('待取样',1,'B-001','tester','LAB-1','PROJ-1','2026-12-01 09:00:00','2026-12-01','C1','ICP','icp',?1,?1,3,'{\"temp\":\"25C\"}')",
            [div_id],
        )
        .unwrap();
        let rec_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO sample_info_attachments(record_id,file_name,stored_name,file_size,file_type) VALUES (?1,'report.pdf','nonexistent.pdf',128,'application/pdf')",
            [rec_id],
        )
        .unwrap();
        let att_id = conn.last_insert_rowid();

        let token = "hxw_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let mut headers = HeaderMap::new();
        headers.insert(super::super::TOKEN_HEADER, HeaderValue::from_static(token));
        let digest = super::super::token_digest(&headers).unwrap();
        let cfg = json!({
            "name": "hengxii-sample-info",
            "kind": "detection",
            "departments": { "mode": "selected", "ids": [div_id] },
            "from_month": "2026-12",
            "through_month": "2026-12",
            "expires_on": null,
            "enabled": true,
            "access": {
                "employee_workload": false,
                "testing_receivables": false,
                "analysis_statistics": false,
                "sample_info": true
            }
        });
        conn.execute(
            "INSERT INTO workload_api_links(token_digest,config) VALUES (?1,?2)",
            postgres_compat::params![digest, cfg.to_string()],
        )
        .unwrap();

        let state = IntegrationState {
            pool,
            snapshots: Arc::new(Mutex::new(HashMap::new())),
            read_slots: Arc::new(Semaphore::new(2)),
        };
        let payload = query_sample_info_records(
            &state,
            &digest,
            SampleInfoPullQuery {
                start: Some(NaiveDate::from_ymd_opt(2026, 12, 1).unwrap()),
                end: Some(NaiveDate::from_ymd_opt(2026, 12, 31).unwrap()),
                type_key: None,
                status: None,
                page: Some(1),
                page_size: Some(20),
            },
        )
        .unwrap();
        let items = payload["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["batch_no"], "B-001");
        assert_eq!(items[0]["extra_fields"]["temp"], "25C");
        let atts = items[0]["attachments"].as_array().unwrap();
        assert_eq!(atts.len(), 1);
        assert_eq!(atts[0]["file_name"], "report.pdf");
        assert_eq!(
            atts[0]["download_path"],
            format!("/api/lab/integration/v1/sample-info-attachments/{att_id}/file")
        );
    }

    #[tokio::test]
    async fn download_attachment_authenticates_raw_hxw_token_via_digest() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute(
            "INSERT INTO divisions(name,code) VALUES ('整合部','INT')",
            [],
        )
        .unwrap();
        let div_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO sample_info_records(status,seq_no,batch_no,user_name,lab_name,project_name,submitted_at,detection_date,main_components,detection_type,type_key,division_id,execution_division_id,quantity,extra_fields)
             VALUES ('待取样',1,'B-002','tester','LAB-1','PROJ-1','2026-12-01 09:00:00','2026-12-01','C1','ICP','icp',?1,?1,1,'{}')",
            [div_id],
        )
        .unwrap();
        let rec_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO sample_info_attachments(record_id,file_name,stored_name,file_size,file_type) VALUES (?1,'report.pdf','missing-file.pdf',128,'application/pdf')",
            [rec_id],
        )
        .unwrap();
        let att_id = conn.last_insert_rowid();

        let raw_token = "hxw_abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
        let mut headers = HeaderMap::new();
        headers.insert(
            super::super::TOKEN_HEADER,
            HeaderValue::from_static(raw_token),
        );
        let digest = super::super::token_digest(&headers).unwrap();
        let cfg = json!({
            "name": "hengxii-sample-info-att",
            "kind": "detection",
            "departments": { "mode": "selected", "ids": [div_id] },
            "from_month": "2026-12",
            "through_month": "2026-12",
            "expires_on": null,
            "enabled": true,
            "access": {
                "employee_workload": false,
                "testing_receivables": false,
                "analysis_statistics": false,
                "sample_info": true
            }
        });
        conn.execute(
            "INSERT INTO workload_api_links(token_digest,config) VALUES (?1,?2)",
            postgres_compat::params![digest, cfg.to_string()],
        )
        .unwrap();
        drop(conn);

        let state = IntegrationState {
            pool,
            snapshots: Arc::new(Mutex::new(HashMap::new())),
            read_slots: Arc::new(Semaphore::new(2)),
        };

        // Valid raw token passes authorize() and proceeds to attachment file lookup (NOT_FOUND, not UNAUTHORIZED)
        let res = download_attachment(State(state.clone()), headers, Path(att_id)).await;
        let err = match res {
            Ok(_) => panic!("expected missing file NotFound error after auth succeeds"),
            Err(err) => err,
        };
        assert_eq!(
            err.into_response().status(),
            axum::http::StatusCode::NOT_FOUND
        );

        // Invalid token still returns UNAUTHORIZED
        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(
            super::super::TOKEN_HEADER,
            HeaderValue::from_static("hxw_invalid"),
        );
        let bad_res = download_attachment(State(state), bad_headers, Path(att_id)).await;
        let bad_err = match bad_res {
            Ok(_) => panic!("expected UNAUTHORIZED for invalid token"),
            Err(err) => err,
        };
        assert_eq!(
            bad_err.into_response().status(),
            axum::http::StatusCode::UNAUTHORIZED
        );
    }
}
