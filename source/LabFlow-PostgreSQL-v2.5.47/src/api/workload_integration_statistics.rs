use super::{
    authorize, begin_read, read_data, selected_departments, IntegrationState, Kind, PullError,
    PullResult,
};
use crate::api::{
    export_data as export,
    stats_handler::{self as stats, StatsQuery},
    workload_report_handler::{integration_statistics_report, ReportQuery},
};
use crate::{
    error::{AppError, Result},
    models::ApiResponse,
};
use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    Json,
};
use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const MAX_REPORT_ROWS: usize = 20_000;
const MAX_REPORT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReportRequest {
    pub(super) start: Option<NaiveDate>,
    pub(super) end: Option<NaiveDate>,
    pub(super) group_by: Option<String>,
    pub(super) page: Option<i64>,
    pub(super) page_size: Option<i64>,
}

fn value(value: impl Serialize) -> Result<Value> {
    serde_json::to_value(value).map_err(|error| AppError::Internal(error.to_string()))
}

fn with_amounts(rows: impl Serialize) -> Result<Value> {
    let mut data = value(rows)?;
    for row in data.as_array_mut().into_iter().flatten() {
        let field = |key| {
            row[key]
                .as_f64()
                .ok_or_else(|| AppError::Validation("金额汇总含无效计费数据".into()))
        };
        let total = field("quantity")? * field("unit_price")? * field("multiplier")?;
        if !total.is_finite() {
            return Err(AppError::Validation("金额汇总超出范围".into()));
        }
        row["total_amount"] = json!(total);
    }
    Ok(data)
}

pub(super) fn query_report(
    state: &IntegrationState,
    token: &str,
    report: &str,
    request: ReportRequest,
) -> PullResult<Value> {
    let conn = state.pool.get().map_err(AppError::from)?;
    let link = authorize(&conn, token)?;
    let access = link.config.access();
    if !access.analysis_statistics {
        return Err(AppError::Forbidden("此令牌未授权读取分析检测统计".into()).into());
    }
    let kind = link.config.kind;
    match report {
        "sheet3" | "sheet4" | "sheet7" | "sheet8"
            if !access.testing_receivables || matches!(kind, Kind::Auxiliary) =>
        {
            return Err(AppError::Forbidden("此报表需要检测应收授权".into()).into());
        }
        "by-project" | "by-type" | "by-instrument" | "by-division" | "sheet1" | "sheet2"
        | "sheet9" | "sheet10" | "sheet11"
            if matches!(kind, Kind::Auxiliary) =>
        {
            return Err(AppError::Forbidden("此报表需要检测工作范围".into()).into());
        }
        "sheet12" if matches!(kind, Kind::Detection) => {
            return Err(AppError::Forbidden("此报表需要辅助工作范围".into()).into());
        }
        _ => {}
    }
    let (first, last) = link.config.date_bounds()?;
    let (start, end) = match (request.start, request.end) {
        (None, None) => (last.with_day(1).expect("last covered month"), last),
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
    let period = request.group_by.as_deref().unwrap_or("day");
    if !matches!(period, "day" | "week" | "month") {
        return Err(AppError::Validation("groupBy 仅支持 day、week 或 month".into()).into());
    }
    let page = request.page.unwrap_or(1);
    let page_size = request.page_size.unwrap_or(200);
    if page <= 0 || !(1..=200).contains(&page_size) {
        return Err(AppError::Validation("page 须大于 0，pageSize 须为 1–200".into()).into());
    }
    if (!matches!(report, "sheet5" | "workload-report")
        && (request.page.is_some() || request.page_size.is_some()))
        || (!matches!(report, "summary" | "workload-report") && request.group_by.is_some())
    {
        return Err(AppError::Validation("该报表不支持所选分页或周期参数".into()).into());
    }
    let (start, end) = (start.to_string(), end.to_string());
    let departments = selected_departments(&link.config);
    let tx = begin_read(&conn)?;
    export::configure_dimension_filters(&tx, None, departments.as_deref(), None, false, None)?;
    let result = report_data(
        &tx,
        report,
        &start,
        &end,
        kind,
        departments,
        period,
        page,
        page_size,
    )?;
    tx.commit().map_err(AppError::from)?;
    if authorize(&conn, token)?.revision != link.revision {
        return Err(PullError::stale());
    }
    if result
        .as_array()
        .is_some_and(|rows| rows.len() > MAX_REPORT_ROWS)
        || serde_json::to_vec(&result)
            .map_err(|error| AppError::Internal(error.to_string()))?
            .len()
            > MAX_REPORT_BYTES
    {
        return Err(AppError::Validation("报表超过单次返回上限，请缩小日期范围".into()).into());
    }
    Ok(json!({"report": report, "start": start, "end": end, "result": result}))
}

fn report_data(
    conn: &postgres_compat::Connection,
    report: &str,
    start: &str,
    end: &str,
    kind: Kind,
    departments: Option<String>,
    period: &str,
    page: i64,
    page_size: i64,
) -> Result<Value> {
    export::configure_dimension_filters(conn, None, departments.as_deref(), None, false, None)?;
    conn.execute(
        "SELECT set_config('workload.export_kind',?1,true)",
        [kind.filter().unwrap_or("")],
    )?;
    let query = StatsQuery {
        start: Some(start.to_owned()),
        end: Some(end.to_owned()),
        group_by: Some(period.to_owned()),
        detection_division_ids: departments.clone(),
        ..StatsQuery::default()
    };
    match report {
        "summary" => value(stats::query_summary(conn, &query, None, None, None)?),
        "by-user" => value(stats::query_by_user(conn, &query, None, None, None)?),
        "by-project" => value(stats::query_by_project(conn, &query, None, None)?),
        "by-type" => value(stats::query_by_type(conn, &query, None, None)?),
        "by-instrument" => value(stats::query_by_instrument(conn, &query, None, None)?),
        "by-division" => value(stats::query_by_division(conn, &query, None, None)?),
        "sheet1" => value(export::query_sheet1_data(conn, start, end, None, None, None)?
            .into_iter().map(|(lab, project, instrument, method, multiplier, quantity, method_type, coefficient, high_item)|
                json!({"lab":lab, "project":project, "instrument":instrument, "method":method, "multiplier":multiplier,
                    "quantity":quantity, "method_type":method_type, "coefficient":coefficient, "high_item":high_item}))
            .collect::<Vec<_>>()),
        "sheet2" => value(export::query_sheet2_data(conn, start, end, None, None)?),
        "sheet3" => with_amounts(export::query_sheet3_data(conn, start, end, None, None)?),
        "sheet4" => with_amounts(export::query_sheet4_data(conn, start, end, None, None)?),
        "sheet5" => {
            let offset = (page - 1).checked_mul(page_size)
                .ok_or_else(|| AppError::Validation("页码超出范围".into()))?;
            conn.execute("SELECT set_config('workload.export_row_limit',?1,true),set_config('workload.export_row_offset',?2,true)",
                postgres_compat::params![(page_size + 1).to_string(), offset.to_string()])?;
            let mut rows = export::query_sheet5_data(conn, start, end, None, None)?;
            let has_more = rows.len() > page_size as usize;
            rows.truncate(page_size as usize);
            Ok(json!({"page":page, "pageSize":page_size, "hasMore":has_more, "items":rows}))
        }
        "sheet6" => value(export::query_sheet6_data(conn, start, end, None, None)?),
        "sheet7" => with_amounts(export::query_sheet7_data(conn, start, end, None, None)?),
        "sheet8" => with_amounts(export::query_sheet8_data(conn, start, end, None, None)?),
        "sheet9" => value(export::query_sheet9_data(conn, start, end, None, None)?),
        "sheet10" => value(export::query_sheet10_data(conn, start, end, None, None)?),
        "sheet11" => value(export::query_department_pair_summary_data(conn, start, end, None, None)?),
        "sheet12" => value(export::query_auxiliary_work_details(conn, start, end, None, None)?),
        "sheet13" => value(export::query_person_type_workload_data(conn, start, end, None, None)?),
        "workload-report" => integration_statistics_report(conn, ReportQuery {
            start: Some(start.to_owned()), end: Some(end.to_owned()), group_by: Some(period.to_owned()),
            detection_division_ids: departments, kind: kind.filter().map(str::to_owned), page: Some(page), page_size: Some(page_size),
            ..ReportQuery::default()
        }),
        _ => Err(AppError::NotFound("分析检测报表不存在".into())),
    }
}

pub(super) async fn read(
    State(state): State<IntegrationState>,
    Path(report): Path<String>,
    headers: HeaderMap,
    Query(query): Query<ReportRequest>,
) -> PullResult<Json<ApiResponse<Value>>> {
    read_data(state, headers, move |state, token| {
        query_report(state, token, &report, query)
    })
    .await
}
