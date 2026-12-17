use super::{
    authorize, begin_read, read_data, read_page, sample_info, selected_departments, statistics,
    Dataset, DatasetAccess, IntegrationState, Kind, Link, PullError, PullQuery, PullResult,
};
use crate::api::workload_report_handler::{integration_workload_cte, rows};
use crate::error::AppError;
use crate::models::ApiResponse;
use crate::repo::user_repo;
use axum::{
    extract::{Query, State},
    http::HeaderMap,
    Json,
};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{json, Value};

const DEFAULT_PAGE_SIZE: i64 = 200;
const MAX_PAGE_SIZE: i64 = 500;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UnifiedDataQuery {
    dataset: Option<String>,
    start: Option<NaiveDate>,
    end: Option<NaiveDate>,
    updated_after: Option<String>,
    kind: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
    after_id: Option<i64>,
    snapshot: Option<String>,
    limit: Option<usize>,
    report: Option<String>,
    group_by: Option<String>,
    type_key: Option<String>,
    status: Option<String>,
}

fn resolve_date_range(
    link: &Link,
    start: Option<NaiveDate>,
    end: Option<NaiveDate>,
) -> PullResult<(NaiveDate, NaiveDate)> {
    let (first, last) = link.config.date_bounds()?;
    let (resolved_start, resolved_end) = match (start, end) {
        (None, None) => (first, last),
        (Some(s), Some(e)) if s <= e => (s, e),
        _ => {
            return Err(AppError::Validation(
                "请同时指定有效的 start 和 end，起始日不得晚于结束日".into(),
            )
            .into())
        }
    };
    if resolved_start < first || resolved_end > last {
        return Err(AppError::Forbidden("查询日期超出此接入授权的月份".into()).into());
    }
    Ok((resolved_start, resolved_end))
}

fn resolve_page(page: Option<i64>, page_size: Option<i64>) -> PullResult<(i64, i64, i64)> {
    let page = page.unwrap_or(1);
    let page_size = page_size.unwrap_or(DEFAULT_PAGE_SIZE);
    if page <= 0 || !(1..=MAX_PAGE_SIZE).contains(&page_size) {
        return Err(AppError::Validation(format!(
            "page 须大于 0，pageSize 须为 1–{MAX_PAGE_SIZE}"
        ))
        .into());
    }
    let offset = (page - 1)
        .checked_mul(page_size)
        .ok_or_else(|| AppError::Validation("页码超出范围".into()))?;
    Ok((page, page_size, offset))
}

fn resolve_effective_kind(config_kind: Kind, requested: Option<&str>) -> PullResult<Kind> {
    let Some(raw) = requested.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(config_kind);
    };
    let parsed = match raw {
        "detection" => Kind::Detection,
        "auxiliary" => Kind::Auxiliary,
        "both" => Kind::Both,
        _ => {
            return Err(
                AppError::Validation("kind 仅支持 detection、auxiliary 或 both".into()).into(),
            )
        }
    };
    match (config_kind, parsed) {
        (Kind::Detection, Kind::Auxiliary | Kind::Both) => {
            Err(AppError::Forbidden("此令牌仅授权读取检测工作数据".into()).into())
        }
        (Kind::Auxiliary, Kind::Detection | Kind::Both) => {
            Err(AppError::Forbidden("此令牌仅授权读取辅助工作数据".into()).into())
        }
        _ => Ok(parsed),
    }
}

fn manifest_for_link(link: &Link) -> PullResult<Value> {
    let access: DatasetAccess = link.config.access();
    let (first, last) = link.config.date_bounds()?;
    let mut datasets = Vec::new();
    if access.analysis_records {
        datasets.push(json!({
            "dataset": "analysis_records",
            "label": "分析检测原始记录全量源数据",
            "example": format!("{}?dataset=analysis_records&start={first}&end={last}&page=1&pageSize=200", super::DATA_ENDPOINT),
            "supportsIncremental": true,
            "incrementalParam": "updatedAfter",
            "includesAmounts": access.testing_receivables && !matches!(link.config.kind, Kind::Auxiliary),
        }));
    }
    if access.employee_workload {
        datasets.push(json!({
            "dataset": "employee_workload",
            "label": "人员工作量汇总流水",
            "example": format!("{}?dataset=employee_workload&afterId=0", super::DATA_ENDPOINT),
        }));
    }
    if access.testing_receivables && !matches!(link.config.kind, Kind::Auxiliary) {
        datasets.push(json!({
            "dataset": "testing_receivables",
            "label": "检测应收明细",
            "example": format!("{}?dataset=testing_receivables&afterId=0", super::DATA_ENDPOINT),
        }));
    }
    if access.analysis_statistics {
        datasets.push(json!({
            "dataset": "analysis_statistics",
            "label": "分析检测统计报表",
            "example": format!("{}?dataset=analysis_statistics&report=summary&start={first}&end={last}", super::DATA_ENDPOINT),
        }));
    }
    if access.sample_info {
        datasets.push(json!({
            "dataset": "sample_info",
            "label": "样品信息登记全量源数据及附件",
            "example": format!("{}?dataset=sample_info&start={first}&end={last}&page=1&pageSize=100", super::DATA_ENDPOINT),
            "attachmentEntry": super::DATA_ATTACHMENT_FILE,
        }));
    }
    if access.master_data {
        datasets.push(json!({
            "dataset": "master_data",
            "label": "分析检测基础主数据字典（仪器/方法/部门/项目/人员）",
            "example": format!("{}?dataset=master_data", super::DATA_ENDPOINT),
        }));
    }
    Ok(json!({
        "appId": "labflow",
        "apiVersion": 2,
        "entry": super::DATA_ENDPOINT,
        "attachmentEntry": super::DATA_ATTACHMENT_FILE,
        "scope": {
            "name": link.config.name,
            "kind": link.config.kind,
            "fromDate": first.to_string(),
            "throughDate": last.to_string(),
            "departments": link.config.departments,
        },
        "datasets": datasets,
    }))
}

fn query_analysis_records(
    state: &IntegrationState,
    token: &str,
    query: UnifiedDataQuery,
) -> PullResult<Value> {
    let conn = state.pool.get().map_err(AppError::from)?;
    let link = authorize(&conn, token)?;
    let access = link.config.access();
    if !access.analysis_records {
        return Err(AppError::Forbidden("此令牌未授权读取分析检测原始记录".into()).into());
    }
    let effective_kind = resolve_effective_kind(link.config.kind, query.kind.as_deref())?;
    let (start, end) = resolve_date_range(&link, query.start, query.end)?;
    let (page, page_size, offset) = resolve_page(query.page, query.page_size)?;
    let updated_after = query
        .updated_after
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);

    let tx = begin_read(&conn)?;
    let (cte, mut params) = integration_workload_cte(
        &tx,
        start,
        end,
        effective_kind.filter(),
        link.config.departments.ids(),
    )?;

    let mut extra_filter = String::new();
    if let Some(cutoff) = &updated_after {
        params.push(cutoff.clone());
        let idx = params.len();
        extra_filter = format!(
            " AND COALESCE(NULLIF(CASE WHEN r.origin='work_record' THEN wr.updated_at ELSE to_char(awr.updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS') END, ''), to_char(r.recorded_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS')) >= ?{idx}"
        );
    }

    let limit_idx = params.len() + 1;
    let offset_idx = params.len() + 2;
    params.push((page_size + 1).to_string());
    params.push(offset.to_string());

    let include_amounts = access.testing_receivables && !matches!(effective_kind, Kind::Auxiliary);
    let sql = format!(
        "{cte}
        SELECT
            r.id,
            r.origin,
            r.kind,
            to_char(r.recorded_at, 'YYYY-MM-DD') AS recorded_at,
            COALESCE(NULLIF(CASE WHEN r.origin='work_record' THEN wr.updated_at ELSE to_char(awr.updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS') END, ''), to_char(r.recorded_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS')) AS updated_at,
            COALESCE(CASE WHEN r.origin='work_record' THEN wr.business_no ELSE '' END, '') AS business_no,
            COALESCE(CASE WHEN r.origin='work_record' THEN wr.batch_no ELSE '' END, '') AS batch_no,
            r.employee_no,
            r.user_name,
            r.person_name_snapshot,
            r.lab,
            r.detection_department_id,
            r.department,
            r.sending_department_id,
            COALESCE(NULLIF(wr.sending_division_name_snapshot, ''), sd.name, '') AS sending_division_name,
            r.project,
            COALESCE(r.high_item, '') AS high_item,
            r.instrument_id,
            r.instrument,
            COALESCE(NULLIF(wr.instrument_type_snapshot, ''), inst.instrument_type, '') AS instrument_type,
            inst.daily_capacity_minutes,
            r.method_id,
            r.method,
            CASE WHEN r.origin='work_record' THEN COALESCE(wr.duration_minutes_snapshot, m.duration_minutes) ELSE NULL END AS duration_minutes,
            r.quantity,
            r.detection_quantity,
            COALESCE(CASE WHEN r.origin='work_record' THEN wr.multiplier ELSE 1.0 END, 1.0)::DOUBLE PRECISION AS multiplier,
            r.coefficient,
            r.workload,
            COALESCE(CASE WHEN r.origin='work_record' THEN wr.extra_info ELSE awr.notes END, '') AS extra_info,
            r.auxiliary_category,
            r.auxiliary_area,
            r.auxiliary_name,
            r.ownership_status,
            m.amount
        FROM records r
        LEFT JOIN work_records wr ON r.origin = 'work_record' AND wr.id = r.id
        LEFT JOIN auxiliary_work_records awr ON r.origin = 'auxiliary_record' AND awr.id = r.id
        LEFT JOIN instruments inst ON inst.id = r.instrument_id
        LEFT JOIN methods m ON m.id = r.method_id
        LEFT JOIN divisions sd ON sd.id = r.sending_department_id
        WHERE 1=1 {extra_filter}
        ORDER BY r.recorded_at DESC, r.id DESC
        LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    );

    let mut items = rows(&tx, &sql, &params, |row| {
        let id: i64 = row.get(0)?;
        let origin: String = row.get(1)?;
        let kind: String = row.get(2)?;
        let recorded_at: String = row.get(3)?;
        let updated_at: String = row.get(4)?;
        let business_no: String = row.get(5)?;
        let batch_no: String = row.get(6)?;
        let raw_employee_no: String = row.get(7)?;
        let user_name: String = row.get(8)?;
        let person_name_snapshot: String = row.get(9)?;
        let lab: String = row.get(10)?;
        let detection_division_id: Option<i64> = row.get(11)?;
        let detection_division_name: String = row.get(12)?;
        let sending_division_id: Option<i64> = row.get(13)?;
        let sending_division_name: String = row.get(14)?;
        let project: String = row.get(15)?;
        let high_item: String = row.get(16)?;
        let instrument_id: Option<i64> = row.get(17)?;
        let instrument_code: String = row.get(18)?;
        let instrument_type: String = row.get(19)?;
        let instrument_daily_capacity_minutes: Option<f64> = row.get(20)?;
        let method_id: Option<i64> = row.get(21)?;
        let method_name: String = row.get(22)?;
        let duration_minutes: Option<f64> = row.get(23)?;
        let quantity: i64 = row.get(24)?;
        let detection_quantity: i64 = row.get(25)?;
        let multiplier: f64 = row.get(26)?;
        let coefficient: f64 = row.get(27)?;
        let workload: f64 = row.get(28)?;
        let extra_info: String = row.get(29)?;
        let auxiliary_category: String = row.get(30)?;
        let auxiliary_area: String = row.get(31)?;
        let auxiliary_name: String = row.get(32)?;
        let ownership_status: String = row.get(33)?;
        let unit_price: Option<f64> = row.get(34)?;

        let employee_code = user_repo::normalize_employee_no(Some(&raw_employee_no))
            .ok()
            .flatten();
        let mut warnings: Vec<&'static str> = Vec::new();
        if employee_code.is_none() {
            warnings.push("missing_employee_no");
        }
        if kind == "detection" && duration_minutes.is_none() {
            warnings.push("missing_method_duration");
        }
        let total_duration_minutes = duration_minutes.map(|m| m * (quantity as f64));

        let mut item = json!({
            "id": id,
            "origin": origin,
            "kind": kind,
            "recordedAt": recorded_at,
            "updatedAt": updated_at,
            "businessNo": business_no,
            "batchNo": batch_no,
            "employeeCode": employee_code,
            "employeeName": user_name,
            "personNameSnapshot": person_name_snapshot,
            "labName": lab,
            "detectionDivisionId": detection_division_id,
            "detectionDivisionName": detection_division_name,
            "sendingDivisionId": sending_division_id,
            "sendingDivisionName": sending_division_name,
            "project": project,
            "highItem": high_item,
            "instrumentId": instrument_id,
            "instrumentCode": instrument_code,
            "instrumentType": instrument_type,
            "instrumentDailyCapacityMinutes": instrument_daily_capacity_minutes,
            "methodId": method_id,
            "methodName": method_name,
            "methodDurationMinutes": duration_minutes,
            "totalDurationMinutes": total_duration_minutes,
            "quantity": quantity,
            "detectionQuantity": detection_quantity,
            "multiplier": multiplier,
            "coefficient": coefficient,
            "workload": workload,
            "extraInfo": extra_info,
            "auxiliaryCategory": auxiliary_category,
            "auxiliaryArea": auxiliary_area,
            "auxiliaryName": auxiliary_name,
            "ownershipStatus": ownership_status,
            "dataWarnings": warnings,
        });

        if include_amounts && kind == "detection" {
            let amount_cents = unit_price
                .filter(|p| p.is_finite() && *p >= 0.0)
                .map(|p| (p * (quantity as f64) * multiplier * 100.0).round() as i64);
            item["unitPrice"] = json!(unit_price);
            item["amountCents"] = json!(amount_cents);
        }
        Ok(item)
    })?;
    tx.commit().map_err(AppError::from)?;

    if authorize(&conn, token)?.revision != link.revision {
        return Err(PullError::stale());
    }

    let has_more = items.len() > page_size as usize;
    items.truncate(page_size as usize);

    Ok(json!({
        "dataset": "analysis_records",
        "start": start.to_string(),
        "end": end.to_string(),
        "page": page,
        "pageSize": page_size,
        "hasMore": has_more,
        "items": items,
    }))
}

fn query_master_data(state: &IntegrationState, token: &str) -> PullResult<Value> {
    let conn = state.pool.get().map_err(AppError::from)?;
    let link = authorize(&conn, token)?;
    let access = link.config.access();
    if !access.master_data {
        return Err(AppError::Forbidden("此令牌未授权读取基础主数据字典".into()).into());
    }
    let tx = begin_read(&conn)?;

    let division_filter = match selected_departments(&link.config) {
        Some(ids) => format!(" AND id IN ({ids})"),
        None => String::new(),
    };
    let mut div_stmt = tx
        .prepare(&format!(
            "SELECT id, name FROM divisions WHERE deleted_at IS NULL {division_filter} ORDER BY id ASC"
        ))
        .map_err(AppError::from)?;
    let divisions = div_stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "name": row.get::<_, String>(1)?,
            }))
        })
        .map_err(AppError::from)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(AppError::from)?;

    let mut lab_stmt = tx
        .prepare("SELECT id, name FROM project_groups WHERE deleted_at IS NULL ORDER BY id ASC")
        .map_err(AppError::from)?;
    let labs = lab_stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "name": row.get::<_, String>(1)?,
            }))
        })
        .map_err(AppError::from)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(AppError::from)?;

    let mut proj_stmt = tx
        .prepare("SELECT id, name, full_name, group_id, project_status, method_type, (is_active <> 0) FROM projects WHERE deleted_at IS NULL ORDER BY id ASC")
        .map_err(AppError::from)?;
    let projects = proj_stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "code": row.get::<_, String>(1)?,
                "fullName": row.get::<_, Option<String>>(2)?,
                "labId": row.get::<_, Option<i64>>(3)?,
                "projectStatus": row.get::<_, String>(4)?,
                "methodType": row.get::<_, String>(5)?,
                "isActive": row.get::<_, bool>(6)?,
            }))
        })
        .map_err(AppError::from)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(AppError::from)?;

    let mut inst_stmt = tx
        .prepare("SELECT id, code, name, instrument_type, daily_capacity_minutes, (is_active <> 0) FROM instruments WHERE deleted_at IS NULL ORDER BY id ASC")
        .map_err(AppError::from)?;
    let instruments = inst_stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "code": row.get::<_, String>(1)?,
                "name": row.get::<_, String>(2)?,
                "instrumentType": row.get::<_, String>(3)?,
                "dailyCapacityMinutes": row.get::<_, f64>(4)?,
                "isActive": row.get::<_, bool>(5)?,
            }))
        })
        .map_err(AppError::from)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(AppError::from)?;

    let mut method_stmt = tx
        .prepare("SELECT id, name, full_name, method_code, duration_minutes, coefficient, multiplier, (is_common <> 0), (is_active <> 0) FROM methods WHERE deleted_at IS NULL ORDER BY id ASC")
        .map_err(AppError::from)?;
    let methods = method_stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "name": row.get::<_, String>(1)?,
                "fullName": row.get::<_, Option<String>>(2)?,
                "methodCode": row.get::<_, String>(3)?,
                "durationMinutes": row.get::<_, Option<f64>>(4)?,
                "coefficient": row.get::<_, f64>(5)?,
                "multiplier": row.get::<_, f64>(6)?,
                "isCommon": row.get::<_, bool>(7)?,
                "isActive": row.get::<_, bool>(8)?,
            }))
        })
        .map_err(AppError::from)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(AppError::from)?;

    let mut user_stmt = tx
        .prepare("SELECT id, username, employee_no, division_id, group_id, (is_active <> 0) FROM users WHERE deleted_at IS NULL ORDER BY id ASC")
        .map_err(AppError::from)?;
    let users = user_stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "username": row.get::<_, String>(1)?,
                "employeeCode": row.get::<_, Option<String>>(2)?,
                "divisionId": row.get::<_, Option<i64>>(3)?,
                "labId": row.get::<_, Option<i64>>(4)?,
                "isActive": row.get::<_, bool>(5)?,
            }))
        })
        .map_err(AppError::from)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(AppError::from)?;

    tx.commit().map_err(AppError::from)?;
    if authorize(&conn, token)?.revision != link.revision {
        return Err(PullError::stale());
    }

    Ok(json!({
        "dataset": "master_data",
        "divisions": divisions,
        "labs": labs,
        "projects": projects,
        "instruments": instruments,
        "methods": methods,
        "users": users,
    }))
}

pub(super) async fn read(
    State(state): State<IntegrationState>,
    headers: HeaderMap,
    Query(query): Query<UnifiedDataQuery>,
) -> PullResult<Json<ApiResponse<Value>>> {
    let dataset = query
        .dataset
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("manifest")
        .to_owned();

    match dataset.as_str() {
        "manifest" => {
            read_data(state, headers, move |state, token| {
                let conn = state.pool.get().map_err(AppError::from)?;
                let link = authorize(&conn, token)?;
                manifest_for_link(&link)
            })
            .await
        }
        "analysis_records" => {
            read_data(state, headers, move |state, token| {
                query_analysis_records(state, token, query)
            })
            .await
        }
        "master_data" => {
            read_data(state, headers, move |state, token| {
                query_master_data(state, token)
            })
            .await
        }
        "employee_workload" | "employee-workload" => {
            let pull_query = PullQuery {
                after_id: query.after_id.unwrap_or(0),
                snapshot: query.snapshot,
                limit: query.limit,
            };
            read_data(state, headers, move |state, token| {
                let page = read_page(state, pull_query, token, Dataset::Workload)?;
                Ok(serde_json::to_value(page).map_err(|e| AppError::Internal(e.to_string()))?)
            })
            .await
        }
        "testing_receivables" | "testing-receivables" => {
            let pull_query = PullQuery {
                after_id: query.after_id.unwrap_or(0),
                snapshot: query.snapshot,
                limit: query.limit,
            };
            read_data(state, headers, move |state, token| {
                let page = read_page(state, pull_query, token, Dataset::Receivables)?;
                Ok(serde_json::to_value(page).map_err(|e| AppError::Internal(e.to_string()))?)
            })
            .await
        }
        "analysis_statistics" | "analysis-statistics" => {
            let report = query
                .report
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .unwrap_or("summary")
                .to_owned();
            let req = statistics::ReportRequest {
                start: query.start,
                end: query.end,
                group_by: query.group_by,
                page: query.page,
                page_size: query.page_size,
            };
            read_data(state, headers, move |state, token| {
                statistics::query_report(state, token, &report, req)
            })
            .await
        }
        "sample_info" | "sample-info-records" => {
            let sample_query = sample_info::SampleInfoPullQuery {
                start: query.start,
                end: query.end,
                type_key: query.type_key,
                status: query.status,
                page: query.page,
                page_size: query.page_size,
            };
            read_data(state, headers, move |state, token| {
                sample_info::query_sample_info_records(state, token, sample_query)
            })
            .await
        }
        _ => Err(AppError::Validation(format!("不支持的数据集标识：{dataset}")).into()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::LinkConfig;
    use super::*;
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    fn sample_link(access: DatasetAccess, kind: Kind) -> Link {
        Link {
            id: 1,
            revision: 1,
            expired: false,
            needs_rotation: false,
            config: LinkConfig {
                name: "test-link".into(),
                kind,
                departments: super::super::Departments::All,
                from_month: "2026-10".into(),
                through_month: Some("2026-12".into()),
                expires_on: None,
                enabled: true,
                access: Some(access),
            },
        }
    }

    #[test]
    fn manifest_only_exposes_authorized_datasets_and_full_date_range() {
        let link = sample_link(
            DatasetAccess {
                analysis_records: true,
                employee_workload: false,
                testing_receivables: false,
                analysis_statistics: false,
                sample_info: false,
                master_data: true,
            },
            Kind::Detection,
        );
        let manifest = manifest_for_link(&link).unwrap();
        let names: Vec<&str> = manifest["datasets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d["dataset"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["analysis_records", "master_data"]);

        let (start, end) = resolve_date_range(&link, None, None).unwrap();
        assert_eq!(start.to_string(), "2026-10-01");
        assert_eq!(end.to_string(), "2026-12-31");
    }

    #[test]
    fn unified_data_returns_wide_analysis_records_even_without_employee_no_and_enforces_scope() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();

        conn.execute(
            "INSERT INTO divisions(name,code) VALUES ('检测一部','D1')",
            [],
        )
        .unwrap();
        let div_id = conn.last_insert_rowid();
        conn.execute("INSERT INTO project_groups(name) VALUES ('418-实验室')", [])
            .unwrap();
        let group_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO projects(name,group_id) VALUES ('YWJS',?1)",
            [group_id],
        )
        .unwrap();
        let proj_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO instruments(code,instrument_type,daily_capacity_minutes) VALUES ('LC-01','液相',1440.0)",
            [],
        )
        .unwrap();
        let inst_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO methods(name,duration_minutes,coefficient,amount) VALUES ('水分',30.0,1.5,100.0)",
            [],
        )
        .unwrap();
        let method_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO work_records(project_id,user_name,quantity,recorded_at,method_id,group_id,multiplier,division_id,detection_division_id,detection_division_name_snapshot,project_name_snapshot,lab_name_snapshot,method_name_snapshot,coefficient_snapshot,instrument_id_snapshot,instrument_code_snapshot,instrument_type_snapshot,duration_minutes_snapshot,batch_no,updated_at)
             VALUES (?1,'无工号历史人员',4,'2026-12-05',?2,?3,2.0,?4,?4,'检测一部','YWJS','418-实验室','水分',1.5,?5,'LC-01','液相',30.0,'B-99','2026-12-05 12:00:00')",
            postgres_compat::params![proj_id, method_id, group_id, div_id, inst_id],
        )
        .unwrap();

        let token = "hxw_1111111111111111111111111111111111111111111111111111111111111111";
        let digest = super::super::digest(token);
        let cfg = json!({
            "name": "unified-analysis",
            "kind": "detection",
            "departments": { "mode": "all" },
            "from_month": "2026-10",
            "through_month": "2026-12",
            "expires_on": null,
            "enabled": true,
            "access": {
                "analysis_records": true,
                "employee_workload": false,
                "testing_receivables": false,
                "analysis_statistics": false,
                "sample_info": false,
                "master_data": true
            }
        });
        conn.execute(
            "INSERT INTO workload_api_links(config,token_digest) VALUES (?1,?2)",
            postgres_compat::params![cfg.to_string(), digest],
        )
        .unwrap();

        let state = IntegrationState {
            pool: pool.clone(),
            snapshots: Arc::default(),
            read_slots: Arc::new(Semaphore::new(2)),
        };

        let res = query_analysis_records(
            &state,
            &digest,
            UnifiedDataQuery {
                dataset: Some("analysis_records".into()),
                start: None,
                end: None,
                updated_after: None,
                kind: None,
                page: None,
                page_size: None,
                after_id: None,
                snapshot: None,
                limit: None,
                report: None,
                group_by: None,
                type_key: None,
                status: None,
            },
        )
        .unwrap();
        let items = res["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["quantity"], 4);
        assert_eq!(items[0]["totalDurationMinutes"], 120.0);
        assert_eq!(items[0]["instrumentDailyCapacityMinutes"], 1440.0);
        assert!(items[0]["employeeCode"].is_null());
        assert!(items[0]["amountCents"].is_null());

        let master = query_master_data(&state, &digest).unwrap();
        assert_eq!(master["instruments"].as_array().unwrap().len(), 1);
        assert_eq!(master["methods"].as_array().unwrap().len(), 1);

        let err = sample_info::query_sample_info_records(
            &state,
            &digest,
            sample_info::SampleInfoPullQuery {
                start: None,
                end: None,
                type_key: None,
                status: None,
                page: None,
                page_size: None,
            },
        )
        .unwrap_err();
        assert_eq!(err.0, axum::http::StatusCode::FORBIDDEN);
    }
}
