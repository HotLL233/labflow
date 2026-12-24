use crate::db::DbPool;
use crate::error::Result;
use crate::models::ApiResponse;
use axum::{
    extract::{Query, State},
    http::HeaderMap,
    routing::get,
    Json, Router,
};
use postgres_compat::Connection;
use serde::{Deserialize, Serialize};

#[derive(Default, Deserialize)]
pub struct StatsQuery {
    pub start: Option<String>,
    pub end: Option<String>,
    pub group_by: Option<String>, // day | week | month
    pub subject_user_id: Option<i64>,
    pub lab_name: Option<String>,
    pub project_name: Option<String>,
    pub instrument_code: Option<String>,
    pub method_name: Option<String>,
    pub group_id: Option<i64>,
    pub division_id: Option<i64>, // v0.4.28: 事业部过滤
    pub detection_division_ids: Option<String>,
    pub sending_division_ids: Option<String>,
    /// execution (default) or project. Analysis records have no submitter
    /// department because they are the execution-side business record.
    pub ownership_basis: Option<String>,
    pub include_pending_ownership: Option<bool>,
}

#[derive(Serialize)]
pub struct StatsSummary {
    pub total_quantity: i64,
    pub total_records: i64,
    pub user_count: i64,
    pub project_count: i64,
    pub coefficient_score: f64,
    #[serde(rename = "details")]
    pub breakdown: Vec<PeriodBreakdown>,
}

#[derive(Serialize)]
pub struct PeriodBreakdown {
    pub period: String,
    pub total_quantity: i64,
    pub record_count: i64,
    pub coefficient_score: f64,
}

#[derive(Serialize)]
pub struct UserStats {
    pub user_id: Option<i64>,
    pub user_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub employee_no: Option<String>,
    pub total_quantity: i64,
    pub record_count: i64,
    pub coefficient_score: f64,
}

#[derive(Serialize)]
pub struct ProjectStats {
    pub project_id: i64,
    pub project_name: String,
    pub group_name: String,
    pub total_quantity: i64,
    pub record_count: i64,
    pub coefficient_score: f64,
}

#[derive(Serialize)]
pub struct TypeStats {
    pub instrument_type: String,
    pub total_quantity: i64,
    pub record_count: i64,
    pub coefficient_score: f64,
}

#[derive(Serialize)]
pub struct InstrumentStats {
    pub instrument: String,
    pub instrument_type: String,
    pub total_quantity: i64,
    pub record_count: i64,
    pub user_count: i64,
    pub coefficient_score: f64,
    pub total_duration_minutes: f64,
    pub daily_capacity_minutes: f64,
    pub available_minutes: f64,
    pub saturation_rate: f64,
    pub saturation_status: String,
    pub duration_record_count: i64,
}

pub fn router(pool: DbPool) -> Router {
    Router::new()
        .route("/api/stats/summary", get(summary))
        .route("/api/stats/by-user", get(by_user))
        .route("/api/stats/by-project", get(by_project))
        .route("/api/stats/by-type", get(by_type))
        .route("/api/stats/by-instrument", get(by_instrument))
        .route("/api/stats/by-division", get(by_division)) // v0.4.28
        .with_state(pool)
}

fn stats_scope(
    pool: &DbPool,
    headers: &HeaderMap,
    requested_subject: Option<i64>,
) -> Result<(Option<i64>, Option<Vec<i64>>, i64)> {
    let ctx = crate::service::authz_service::authenticate(pool, headers)?;
    crate::service::authz_service::require_permission(&ctx, "stats:portal:workload")?;
    let allowed_division_ids =
        crate::service::authz_service::work_allowed_division_ids(pool, &ctx)?;
    // The statistics portal permission only opens the portal. The explicit
    // workload-view permission controls whether the result is own-only or
    // the configured department range.
    let subject_user_id =
        super::workload_report_handler::scoped_subject(&ctx, requested_subject, false)?;
    Ok((subject_user_id, allowed_division_ids, ctx.user.id))
}

fn build_where(
    start: Option<&str>,
    end: Option<&str>,
    user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> (String, Vec<String>) {
    let mut clauses = vec!["wr.deleted_at IS NULL".to_string()];
    let mut params = vec![];
    if let Some(s) = start.map(str::trim).filter(|value| !value.is_empty()) {
        let i = params.len() + 1;
        clauses.push(format!(
            "wr.recorded_at_tz>=CAST(CAST(?{i} AS TEXT) AS TIMESTAMPTZ)"
        ));
        params.push(s.to_string());
    }
    if let Some(e) = end.map(str::trim).filter(|value| !value.is_empty()) {
        let i = params.len() + 1;
        clauses.push(format!(
            "wr.recorded_at_tz<=CAST(CAST(?{i} AS TEXT) AS TIMESTAMPTZ)"
        ));
        params.push(super::export_data::end_of_day_bound(e));
    }
    if let Some(user) = user_id {
        let i = params.len() + 1;
        clauses.push(format!("wr.subject_user_id=?{}", i));
        params.push(user.to_string());
    }
    if let Some(ids) = allowed_division_ids {
        if ids.is_empty() {
            clauses.push("1=0".to_string());
        } else {
            let values = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
            clauses.push(format!(
                "{} IN ({values})",
                crate::service::authz_service::work_record_authorization_division_sql("wr")
            ));
        }
    }
    (clauses.join(" AND "), params)
}

fn apply_ownership_filters(
    (mut where_clause, mut params): (String, Vec<String>),
    query: &StatsQuery,
) -> Result<(String, Vec<String>)> {
    if let Some(group_id) = query.group_id {
        let idx = params.len() + 1;
        where_clause.push_str(&format!(
            " AND ({} OR wr.group_id=?{idx})",
            super::export_data::legacy_auxiliary_record_sql("wr")
        ));
        params.push(group_id.to_string());
    }
    if !query.include_pending_ownership.unwrap_or(false) {
        where_clause.push_str(" AND wr.ownership_status<>'pending_confirmation'");
    }
    if let Some(division_id) = query.division_id {
        let idx = params.len() + 1;
        where_clause.push_str(&format!(
            " AND {}=?{idx}",
            crate::service::authz_service::work_record_authorization_division_sql("wr")
        ));
        params.push(division_id.to_string());
    }
    if let Some(ids) = query
        .detection_division_ids
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        let idx = params.len() + 1;
        where_clause.push_str(&format!(
            " AND wr.detection_division_id = ANY(string_to_array(?{idx}, ',')::BIGINT[])"
        ));
        params.push(ids.to_string());
    }
    if let Some(ids) = query
        .sending_division_ids
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        let idx = params.len() + 1;
        where_clause.push_str(&format!(
            " AND ({} OR {} = ANY(string_to_array(?{idx}, ',')::BIGINT[]))",
            super::export_data::legacy_auxiliary_record_sql("wr"),
            crate::service::authz_service::work_record_sending_division_sql("wr")
        ));
        params.push(ids.to_string());
    }
    where_clause.push_str(&super::export_data::text_filter_predicate_sql("wr"));
    where_clause.push_str(&super::export_data::export_kind_filter_sql("wr"));
    Ok((where_clause, params))
}

fn coeff_sql() -> &'static str {
    "COALESCE(SUM(wr.quantity * wr.coefficient_snapshot), 0.0)::DOUBLE PRECISION"
}

/// SQL FROM 片段：work_records + projects（不含实验室关联，避免笛卡尔积）
/// 注意：summary 等聚合查询不能用 LEFT JOIN project_lab_links，
/// 否则一个项目关联 N 个实验室时，同一条记录会被重复计算 N 次
fn from_base() -> &'static str {
    "work_records wr \
     JOIN projects p ON wr.project_id=p.id"
}

// Personnel totals include public auxiliary work without assigning it to a project.
fn personnel_cte(
    conn: &Connection,
    query: &StatsQuery,
    subject: Option<i64>,
    divisions: Option<&[i64]>,
    viewer: Option<i64>,
) -> Result<(String, Vec<String>)> {
    super::export_data::configure_text_filters(
        conn,
        query.lab_name.as_deref(),
        query.project_name.as_deref(),
        query.instrument_code.as_deref(),
        query.method_name.as_deref(),
    )?;
    super::export_data::configure_dimension_filters(
        conn,
        query.group_id,
        query.detection_division_ids.as_deref(),
        query.sending_division_ids.as_deref(),
        query.include_pending_ownership.unwrap_or(false),
        None,
    )?;
    let (wc, mut params) = apply_ownership_filters(
        build_where(
            query.start.as_deref(),
            query.end.as_deref(),
            subject,
            divisions,
        ),
        query,
    )?;
    let mut auxiliary_where = vec!["awr.deleted_at IS NULL".to_string()];
    for (bound, comparison) in [(query.start.as_deref(), ">="), (query.end.as_deref(), "<=")] {
        if let Some(value) = bound.map(str::trim).filter(|value| !value.is_empty()) {
            params.push(if comparison == "<=" {
                super::export_data::end_of_day_bound(value)
            } else {
                value.to_string()
            });
            auxiliary_where.push(format!(
                "awr.recorded_at {comparison} CAST(CAST(?{} AS TEXT) AS TIMESTAMPTZ)",
                params.len()
            ));
        }
    }
    if let Some(subject) = subject {
        params.push(subject.to_string());
        auxiliary_where.push(format!("awr.user_id=?{}", params.len()));
    }
    if let Some(division) = query.division_id {
        params.push(division.to_string());
        auxiliary_where.push(format!("awr.detection_division_id=?{}", params.len()));
    }
    let auxiliary = super::export_data::legacy_auxiliary_record_sql("wr");
    let auxiliary_scope = super::export_data::auxiliary_scope_sql("awr", divisions, viewer);
    Ok((
        format!(
            "WITH personnel_records AS (
              SELECT wr.subject_user_id,COALESCE(u.username,wr.user_name) AS user_name,
               wr.quantity,wr.detection_quantity_cached::BIGINT AS detection_quantity,wr.coefficient_snapshot,CASE WHEN wr.ownership_status='pending_confirmation'
                   THEN '' ELSE COALESCE(u.employee_no,'') END AS employee_no,
               CASE WHEN {auxiliary} THEN NULL::BIGINT ELSE wr.project_id END AS project_id,
               wr.recorded_at_tz AS recorded_at
             FROM {} LEFT JOIN users u ON u.id=wr.subject_user_id WHERE {wc}
             UNION ALL
             SELECT awr.user_id,COALESCE(u.username,awr.user_name_snapshot),awr.quantity,awr.quantity::BIGINT,
               awr.coefficient_snapshot,COALESCE(u.employee_no,''),NULL::BIGINT,awr.recorded_at
             FROM auxiliary_work_records awr LEFT JOIN users u ON u.id=awr.user_id
             WHERE {}{auxiliary_scope})",
            from_base(),
            auxiliary_where.join(" AND ")
        ),
        params,
    ))
}

async fn summary(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(q): Query<StatsQuery>,
) -> Result<Json<ApiResponse<StatsSummary>>> {
    super::run_blocking(move || {
        let (scoped_user, allowed_division_ids, viewer) =
            stats_scope(&pool, &headers, q.subject_user_id)?;
        let conn = pool.get()?;
        let _scope = conn.unchecked_transaction()?;
        Ok(Json(ApiResponse::ok(query_summary(
            &conn,
            &q,
            scoped_user,
            allowed_division_ids.as_deref(),
            Some(viewer),
        )?)))
    })
    .await
}

pub(super) fn query_summary(
    conn: &Connection,
    q: &StatsQuery,
    subject: Option<i64>,
    departments: Option<&[i64]>,
    viewer: Option<i64>,
) -> Result<StatsSummary> {
    let (cte, params) = personnel_cte(conn, q, subject, departments, viewer)?;
    let param_refs: Vec<&dyn postgres_compat::types::ToSql> = params
        .iter()
        .map(|s| s as &dyn postgres_compat::types::ToSql)
        .collect();

    let gb = q.group_by.as_deref().unwrap_or("day");
    let period_expr = match gb {
        "week" => "to_char(CAST(wr.recorded_at AS timestamp), 'IYYY-\"W\"IW')",
        "month" => "to_char(wr.recorded_at,'YYYY-MM')",
        _ => "to_char(wr.recorded_at,'YYYY-MM-DD')",
    };
    // Single scan via GROUPING SETS replaces two separate executions of personnel_cte.
    let combined_sql = format!(
        "{cte}
         SELECT GROUPING({period_expr}) AS is_total,
                {period_expr} AS period,
                COALESCE(SUM(wr.detection_quantity),0)::BIGINT,
                COUNT(*),
                COUNT(DISTINCT COALESCE(CAST(wr.subject_user_id AS TEXT),'legacy:' || wr.user_name)),
                COUNT(DISTINCT wr.project_id),
                {}
           FROM personnel_records wr
          GROUP BY GROUPING SETS ((), ({period_expr}))
          ORDER BY is_total DESC, period ASC",
        coeff_sql(),
    );
    let mut stmt = conn.prepare(&combined_sql)?;
    let mut tq = 0_i64;
    let mut tr = 0_i64;
    let mut uc = 0_i64;
    let mut pc = 0_i64;
    let mut cs = 0.0_f64;
    let mut breakdown = Vec::new();
    let rows = stmt.query_map(
        postgres_compat::params_from_iter(param_refs.iter()),
        |row| {
            Ok((
                row.get::<_, i32>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, f64>(6).unwrap_or(0.0),
            ))
        },
    )?;
    for row in rows {
        let (is_total, period, qty, count, users, projects, score) = row?;
        if is_total == 1 {
            tq = qty;
            tr = count;
            uc = users;
            pc = projects;
            cs = score;
        } else if let Some(period) = period {
            breakdown.push(PeriodBreakdown {
                period,
                total_quantity: qty,
                record_count: count,
                coefficient_score: score,
            });
        }
    }

    Ok(StatsSummary {
        total_quantity: tq,
        total_records: tr,
        user_count: uc,
        project_count: pc,
        coefficient_score: cs,
        breakdown,
    })
}

async fn by_user(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(q): Query<StatsQuery>,
) -> Result<Json<ApiResponse<Vec<UserStats>>>> {
    super::run_blocking(move || {
        let (scoped_user, allowed_division_ids, viewer) =
            stats_scope(&pool, &headers, q.subject_user_id)?;
        let conn = pool.get()?;
        let _scope = conn.unchecked_transaction()?;
        Ok(Json(ApiResponse::ok(query_by_user(
            &conn,
            &q,
            scoped_user,
            allowed_division_ids.as_deref(),
            Some(viewer),
        )?)))
    })
    .await
}

pub(super) fn query_by_user(
    conn: &Connection,
    q: &StatsQuery,
    subject: Option<i64>,
    departments: Option<&[i64]>,
    viewer: Option<i64>,
) -> Result<Vec<UserStats>> {
    let (cte, params) = personnel_cte(conn, q, subject, departments, viewer)?;
    let param_refs: Vec<&dyn postgres_compat::types::ToSql> = params
        .iter()
        .map(|s| s as &dyn postgres_compat::types::ToSql)
        .collect();

    let mut stmt = conn.prepare(&format!(
        "{cte} SELECT MAX(wr.user_name), SUM(wr.detection_quantity)::BIGINT, COUNT(*), {}, MAX(wr.subject_user_id),MAX(wr.employee_no)
         FROM personnel_records wr
         GROUP BY COALESCE(CAST(wr.subject_user_id AS TEXT),'legacy:' || wr.user_name)
         ORDER BY SUM(wr.detection_quantity) DESC",
        coeff_sql()
    ))?;
    let rows = stmt.query_map(
        postgres_compat::params_from_iter(param_refs.iter()),
        |row| {
            Ok(UserStats {
                user_id: row.get(4)?,
                user_name: row.get(0)?,
                employee_no: if viewer.is_none() {
                    Some(row.get(5)?)
                } else {
                    None
                },
                total_quantity: row.get(1)?,
                record_count: row.get(2)?,
                coefficient_score: row.get::<_, f64>(3).unwrap_or(0.0),
            })
        },
    )?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

fn detection_filters(
    conn: &Connection,
    q: &StatsQuery,
    subject: Option<i64>,
    departments: Option<&[i64]>,
) -> Result<(String, Vec<String>)> {
    super::export_data::configure_text_filters(
        conn,
        q.lab_name.as_deref(),
        q.project_name.as_deref(),
        q.instrument_code.as_deref(),
        q.method_name.as_deref(),
    )?;
    let (conditions, params) = apply_ownership_filters(
        build_where(q.start.as_deref(), q.end.as_deref(), subject, departments),
        q,
    )?;
    let auxiliary = super::export_data::legacy_auxiliary_record_sql("wr");
    Ok((format!("{conditions} AND NOT ({auxiliary})"), params))
}

async fn by_project(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(q): Query<StatsQuery>,
) -> Result<Json<ApiResponse<Vec<ProjectStats>>>> {
    super::run_blocking(move || {
        let (scoped_user, allowed_division_ids, _) =
            stats_scope(&pool, &headers, q.subject_user_id)?;
        let conn = pool.get()?;
        let _scope = conn.unchecked_transaction()?;
        Ok(Json(ApiResponse::ok(query_by_project(
            &conn,
            &q,
            scoped_user,
            allowed_division_ids.as_deref(),
        )?)))
    })
    .await
}

pub(super) fn query_by_project(
    conn: &Connection,
    q: &StatsQuery,
    subject: Option<i64>,
    departments: Option<&[i64]>,
) -> Result<Vec<ProjectStats>> {
    let (wc, params) = detection_filters(conn, q, subject, departments)?;
    let param_refs: Vec<&dyn postgres_compat::types::ToSql> = params
        .iter()
        .map(|s| s as &dyn postgres_compat::types::ToSql)
        .collect();

    // v0.3.23 修复：用 group_concat 子查询替代 LEFT JOIN project_lab_links，
    // 避免一个项目关联多个实验室时产生笛卡尔积导致数量翻倍
    let mut stmt = conn.prepare(&format!(
        "SELECT p.id, p.name,
                COALESCE(pg.name, '未分组') AS group_name,
                SUM(wr.detection_quantity_cached)::BIGINT, COUNT(*), {}
         FROM {} LEFT JOIN project_groups pg ON pg.id = wr.group_id WHERE {} GROUP BY p.id, p.name, pg.id, pg.name ORDER BY p.name",
        coeff_sql(), from_base(), wc
    ))?;
    let rows = stmt.query_map(
        postgres_compat::params_from_iter(param_refs.iter()),
        |row| {
            Ok(ProjectStats {
                project_id: row.get(0)?,
                project_name: row.get(1)?,
                group_name: row.get(2).unwrap_or_else(|_| "未分组".to_string()),
                total_quantity: row.get(3)?,
                record_count: row.get(4)?,
                coefficient_score: row.get::<_, f64>(5).unwrap_or(0.0),
            })
        },
    )?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

async fn by_type(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(q): Query<StatsQuery>,
) -> Result<Json<ApiResponse<Vec<TypeStats>>>> {
    super::run_blocking(move || {
        let (scoped_user, allowed_division_ids, _) =
            stats_scope(&pool, &headers, q.subject_user_id)?;
        let conn = pool.get()?;
        let _scope = conn.unchecked_transaction()?;
        Ok(Json(ApiResponse::ok(query_by_type(
            &conn,
            &q,
            scoped_user,
            allowed_division_ids.as_deref(),
        )?)))
    })
    .await
}

pub(super) fn query_by_type(
    conn: &Connection,
    q: &StatsQuery,
    subject: Option<i64>,
    departments: Option<&[i64]>,
) -> Result<Vec<TypeStats>> {
    let (wc, params) = detection_filters(conn, q, subject, departments)?;
    let param_refs: Vec<&dyn postgres_compat::types::ToSql> = params
        .iter()
        .map(|s| s as &dyn postgres_compat::types::ToSql)
        .collect();
    let sql = format!(
        "SELECT CASE WHEN COALESCE(NULLIF(wr.instrument_type_snapshot,''),'其他')='辅助工作'
                     THEN '辅助工作-' || COALESCE(NULLIF(wr.method_name_snapshot,''),'未知方法')
                     ELSE COALESCE(NULLIF(wr.instrument_type_snapshot,''),'其他')
                END AS itype,
                SUM(wr.detection_quantity_cached)::BIGINT, COUNT(*), {}
         FROM work_records wr
         WHERE {} GROUP BY itype ORDER BY itype",
        coeff_sql(),
        wc
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params_from_iter(param_refs.iter()),
        |row| {
            Ok(TypeStats {
                instrument_type: row.get(0)?,
                total_quantity: row.get(1)?,
                record_count: row.get(2)?,
                coefficient_score: row.get::<_, f64>(3).unwrap_or(0.0),
            })
        },
    )?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

async fn by_instrument(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(q): Query<StatsQuery>,
) -> Result<Json<ApiResponse<Vec<InstrumentStats>>>> {
    super::run_blocking(move || {
        let (scoped_user, allowed_division_ids, _) =
            stats_scope(&pool, &headers, q.subject_user_id)?;
        let conn = pool.get()?;
        let _scope = conn.unchecked_transaction()?;
        Ok(Json(ApiResponse::ok(query_by_instrument(
            &conn,
            &q,
            scoped_user,
            allowed_division_ids.as_deref(),
        )?)))
    })
    .await
}

fn stats_period_days(q: &StatsQuery) -> i64 {
    let parse = |raw: Option<&str>| {
        raw.and_then(|value| {
            let trimmed = value.trim();
            let date_part = trimmed.get(..10)?;
            chrono::NaiveDate::parse_from_str(date_part, "%Y-%m-%d").ok()
        })
    };
    match (parse(q.start.as_deref()), parse(q.end.as_deref())) {
        (Some(start), Some(end)) if end >= start => (end - start).num_days() + 1,
        _ => 1,
    }
}

fn saturation_status_label(duration_record_count: i64, rate: f64) -> &'static str {
    if duration_record_count <= 0 {
        "未配置时长"
    } else if rate < 0.30 {
        "空闲"
    } else if rate < 0.75 {
        "正常"
    } else if rate < 0.95 {
        "高负荷"
    } else if rate <= 1.05 {
        "饱和"
    } else {
        "超负荷"
    }
}

pub(super) fn query_by_instrument(
    conn: &Connection,
    q: &StatsQuery,
    subject: Option<i64>,
    departments: Option<&[i64]>,
) -> Result<Vec<InstrumentStats>> {
    let (wc, params) = detection_filters(conn, q, subject, departments)?;
    let param_refs: Vec<&dyn postgres_compat::types::ToSql> = params
        .iter()
        .map(|s| s as &dyn postgres_compat::types::ToSql)
        .collect();
    let period_days = stats_period_days(q) as f64;
    let mut stmt = conn.prepare(&format!(
        "SELECT COALESCE(NULLIF(wr.instrument_code_snapshot,''),'未绑定') AS instrument,
                COALESCE(NULLIF(wr.instrument_type_snapshot,''),'其他') AS instrument_type,
                SUM(wr.detection_quantity_cached)::BIGINT, COUNT(*), COUNT(DISTINCT COALESCE(CAST(wr.subject_user_id AS TEXT),'legacy:' || wr.user_name)), {},
                COALESCE(SUM(CASE WHEN COALESCE(wr.duration_minutes_snapshot, m.duration_minutes) IS NOT NULL THEN COALESCE(wr.duration_minutes_snapshot, m.duration_minutes) * wr.detection_quantity_cached ELSE 0.0 END), 0.0)::DOUBLE PRECISION,
                COALESCE(MAX(inst.daily_capacity_minutes), CASE WHEN COALESCE(NULLIF(wr.instrument_type_snapshot,''),'其他') IN ('液相','气相','气质','液质') THEN 1440.0 ELSE 480.0 END)::DOUBLE PRECISION,
                COUNT(CASE WHEN COALESCE(wr.duration_minutes_snapshot, m.duration_minutes) IS NOT NULL THEN 1 END)::BIGINT
         FROM work_records wr
         LEFT JOIN methods m ON m.id=wr.method_id
         LEFT JOIN instruments inst ON inst.id=COALESCE(wr.instrument_id_snapshot, m.instrument_id)
         WHERE {}
         GROUP BY COALESCE(CAST(wr.instrument_id_snapshot AS TEXT), 'legacy:' || COALESCE(NULLIF(wr.instrument_code_snapshot,''),'未绑定')),
                  COALESCE(NULLIF(wr.instrument_code_snapshot,''),'未绑定'),
                  COALESCE(NULLIF(wr.instrument_type_snapshot,''),'其他')
         ORDER BY COALESCE(NULLIF(wr.instrument_code_snapshot,''),'未绑定')", coeff_sql(), wc
    ))?;
    let rows = stmt.query_map(
        postgres_compat::params_from_iter(param_refs.iter()),
        |row| {
            let total_duration_minutes = row.get::<_, f64>(6).unwrap_or(0.0);
            let daily_capacity_minutes = row.get::<_, f64>(7).unwrap_or(480.0).max(1.0);
            let duration_record_count = row.get::<_, i64>(8).unwrap_or(0);
            let available_minutes = daily_capacity_minutes * period_days;
            let saturation_rate = if available_minutes > 0.0 {
                total_duration_minutes / available_minutes
            } else {
                0.0
            };
            let saturation_status =
                saturation_status_label(duration_record_count, saturation_rate).to_string();
            Ok(InstrumentStats {
                instrument: row.get(0)?,
                instrument_type: row.get(1)?,
                total_quantity: row.get(2)?,
                record_count: row.get(3)?,
                user_count: row.get(4)?,
                coefficient_score: row.get::<_, f64>(5).unwrap_or(0.0),
                total_duration_minutes,
                daily_capacity_minutes,
                available_minutes,
                saturation_rate,
                saturation_status,
                duration_record_count,
            })
        },
    )?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// v0.4.28: 按事业部统计
#[derive(Serialize)]
pub struct DivisionStats {
    pub division_id: Option<i64>,
    pub division_name: String,
    pub total_quantity: i64,
    pub record_count: i64,
    pub coefficient_score: f64,
    pub lab_count: i64,
}

async fn by_division(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(q): Query<StatsQuery>,
) -> Result<Json<ApiResponse<Vec<DivisionStats>>>> {
    super::run_blocking(move || {
        let (scoped_user, allowed_division_ids, _) =
            stats_scope(&pool, &headers, q.subject_user_id)?;
        let conn = pool.get()?;
        let _scope = conn.unchecked_transaction()?;
        Ok(Json(ApiResponse::ok(query_by_division(
            &conn,
            &q,
            scoped_user,
            allowed_division_ids.as_deref(),
        )?)))
    })
    .await
}

pub(super) fn query_by_division(
    conn: &Connection,
    q: &StatsQuery,
    subject: Option<i64>,
    departments: Option<&[i64]>,
) -> Result<Vec<DivisionStats>> {
    let (wc, params) = detection_filters(conn, q, subject, departments)?;
    let refs: Vec<&dyn postgres_compat::types::ToSql> = params
        .iter()
        .map(|value| value as &dyn postgres_compat::types::ToSql)
        .collect();
    let sql = format!(
        "SELECT d.id,COALESCE(d.name,'N/A'),COALESCE(SUM(wr.detection_quantity_cached),0)::BIGINT,COUNT(wr.id),{},COUNT(DISTINCT wr.group_id)
         FROM work_records wr JOIN projects p ON p.id=wr.project_id
         LEFT JOIN divisions d ON d.id=wr.detection_division_id
         WHERE {wc} GROUP BY d.id,d.name ORDER BY COALESCE(d.name,'N/A')",
        coeff_sql(),
    );
    let mut statement = conn.prepare(&sql)?;
    let rows = statement.query_map(postgres_compat::params_from_iter(refs.iter()), |row| {
        Ok(DivisionStats {
            division_id: row.get(0)?,
            division_name: row.get(1)?,
            total_quantity: row.get(2)?,
            record_count: row.get(3)?,
            coefficient_score: row.get::<_, f64>(4).unwrap_or(0.0),
            lab_count: row.get(5)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn auxiliary_personnel_totals_cover_both_sources_scope_and_legacy_charts() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute_batch("INSERT INTO divisions(name) VALUES('aux68_A'),('aux68_B');
            INSERT INTO users(username,password,division_id) SELECT 'aux68_alice','hash',id FROM divisions WHERE name='aux68_A';
            INSERT INTO users(username,password,division_id) SELECT 'aux68_bob','hash',id FROM divisions WHERE name='aux68_B';
            INSERT INTO users(username,password,division_id) SELECT 'aux68_only','hash',id FROM divisions WHERE name='aux68_A';
            INSERT INTO project_groups(name,division_id) SELECT 'aux68_lab',id FROM divisions WHERE name='aux68_A';
            INSERT INTO projects(name,group_id,coefficient) SELECT 'aux68_project',id,999 FROM project_groups WHERE name='aux68_lab';
            INSERT INTO work_records(project_id,group_id,subject_user_id,user_name,quantity,coefficient_snapshot,multiplier,recorded_at,detection_division_id,instrument_type_snapshot,business_no)
              SELECT p.id,g.id,u.id,u.username,v.quantity,v.coefficient,99,'2091-03-08T23:59:59.500',g.division_id,v.type,'aux68_main_' || v.type
              FROM projects p JOIN project_groups g ON g.id=p.group_id JOIN users u ON u.username='aux68_alice'
              CROSS JOIN (VALUES (2,3.0,'液相'),(5,2.0,'辅助工作')) AS v(quantity,coefficient,type) WHERE p.name='aux68_project';
            INSERT INTO auxiliary_work_records(user_id,user_name_snapshot,auxiliary_work_name_snapshot,quantity,coefficient_snapshot,recorded_at,detection_division_id,status)
              SELECT u.id,u.username,v.item,v.quantity,v.coefficient,'2091-03-08T23:59:59.500',CASE WHEN v.department THEN u.division_id END,v.status
              FROM (VALUES ('aux68_alice','independent',3,2.0,TRUE,'有效'),('aux68_only','zero',4,0.0,TRUE,'有效'),
                ('aux68_alice','unknown',1,0.0,TRUE,'历史状态'),('aux68_alice','unassigned',6,2.0,FALSE,'有效'),
                ('aux68_bob','unassigned_other',9,2.0,FALSE,'有效'),('aux68_bob','foreign',11,3.0,TRUE,'有效'),
                ('aux68_alice','void',19,9.0,TRUE,'作废'),('aux68_alice','linked',7,4.0,TRUE,'有效'))
              AS v(person,item,quantity,coefficient,department,status) JOIN users u ON u.username=v.person;
            INSERT INTO work_records(project_id,user_name,subject_user_id,quantity,coefficient_snapshot,recorded_at,detection_division_id,source_type,source_record_id,business_no)
              SELECT p.id,awr.user_name_snapshot,awr.user_id,awr.quantity,awr.coefficient_snapshot,'2091-03-08T23:59:59.500',awr.detection_division_id,'auxiliary_work',awr.id,'aux68_linked'
              FROM auxiliary_work_records awr CROSS JOIN projects p WHERE awr.auxiliary_work_name_snapshot='linked' AND p.name='aux68_project';").unwrap();
        let alice = crate::repo::user_repo::find_by_username(&pool, "aux68_alice")
            .unwrap()
            .unwrap();
        let only = crate::repo::user_repo::find_by_username(&pool, "aux68_only")
            .unwrap()
            .unwrap();
        let a = alice.division_id.unwrap();
        let admin = crate::repo::user_repo::find_by_username(&pool, "admin")
            .unwrap()
            .unwrap();
        let token =
            crate::service::auth_service::create_login_response(&pool, admin, false, None, None)
                .unwrap()
                .token;
        let mut headers = HeaderMap::new();
        headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
        let query = || StatsQuery {
            start: Some("2091-03-08".into()),
            end: Some("2091-03-08".into()),
            ..Default::default()
        };
        let totals = summary(State(pool.clone()), headers.clone(), Query(query()))
            .await
            .unwrap()
            .0
            .data
            .unwrap();
        assert_eq!(totals.coefficient_score, 113.0);
        assert_eq!(totals.project_count, 1);
        assert_eq!(totals.breakdown.len(), 1);
        assert_eq!(totals.breakdown[0].coefficient_score, 113.0);
        for group_by in ["week", "month"] {
            let mut q = query();
            q.group_by = Some(group_by.into());
            let grouped = summary(State(pool.clone()), headers.clone(), Query(q))
                .await
                .unwrap()
                .0
                .data
                .unwrap();
            assert_eq!(grouped.breakdown[0].coefficient_score, 113.0);
        }
        let people = by_user(State(pool.clone()), headers, Query(query()))
            .await
            .unwrap()
            .0
            .data
            .unwrap();
        assert!(people.iter().any(|row| row.user_id == Some(only.id)
            && row.total_quantity == 4
            && row.coefficient_score == 0.0));
        assert_eq!(
            people.iter().map(|row| row.coefficient_score).sum::<f64>(),
            113.0
        );
        let tx = conn.unchecked_transaction().unwrap();
        let (cte, params) = personnel_cte(&tx, &query(), None, Some(&[a]), Some(alice.id)).unwrap();
        let scoped: (i64, f64, i64) = tx
            .query_row(
                &format!(
                    "{cte} SELECT SUM(wr.detection_quantity)::BIGINT,{},COUNT(*) FROM personnel_records wr",
                    coeff_sql()
                ),
                postgres_compat::params_from_iter(params.iter()),
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(scoped, (28, 62.0, 7));
        let mut business = query();
        business.group_id = Some(i64::MAX);
        business.sending_division_ids = Some(i64::MAX.to_string());
        let (cte, params) =
            personnel_cte(&tx, &business, None, Some(&[a]), Some(alice.id)).unwrap();
        let public_only: f64 = tx
            .query_row(
                &format!("{cte} SELECT {} FROM personnel_records wr", coeff_sql()),
                postgres_compat::params_from_iter(params.iter()),
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(public_only, 56.0);
        super::super::export_data::configure_auxiliary_viewer(&tx, alice.id).unwrap();
        let exported = super::super::export_data::query_person_type_workload_data(
            &tx,
            "2091-03-08",
            "2091-03-08",
            None,
            Some(&[a]),
        )
        .unwrap();
        assert_eq!(exported.iter().map(|row| row.workload).sum::<f64>(), 56.0);
        assert!(exported.iter().any(|row| row.user_id == Some(only.id)));
    }

    #[test]
    fn legacy_stats_date_bounds_include_fractional_last_second() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        conn.execute(
            include_str!("../db/postgres_v2_3_77_try_timestamptz.sql"),
            [],
        )
        .unwrap();
        for end in ["2091-01-31", "2091-01-31T23:59:59", "2091-01-31 23:59:59"] {
            let (wc, params) = build_where(Some("2091-01-31"), Some(end), None, None);
            let sql = format!(
                "WITH wr AS (SELECT recorded_at,labflow_try_timestamptz(recorded_at) AS recorded_at_tz,NULL::TEXT AS deleted_at FROM (VALUES ('2091-01-31T00:00'),('2091-01-31T23:59:59.500'),('2091-01-31T23:59:59.999999'),('2091-02-01T00:00:00'),('2091-02-01T23:00:00'),('invalid-date')) AS sample(recorded_at)) SELECT COUNT(*) FROM wr WHERE {wc}"
            );
            let n: i64 = conn
                .query_row(
                    &sql,
                    postgres_compat::params_from_iter(params.iter()),
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(n, 3, "end={end}");
        }
    }

    #[test]
    fn workload_score_does_not_apply_unit_price_multiplier() {
        assert_eq!(
            coeff_sql(),
            "COALESCE(SUM(wr.quantity * wr.coefficient_snapshot), 0.0)::DOUBLE PRECISION"
        );
    }

    #[test]
    fn personnel_cte_exposes_detection_quantity_separately_from_step_quantity() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        let query = StatsQuery {
            start: None,
            end: None,
            group_by: None,
            subject_user_id: None,
            lab_name: None,
            project_name: None,
            instrument_code: None,
            method_name: None,
            group_id: None,
            division_id: None,
            detection_division_ids: None,
            sending_division_ids: None,
            ownership_basis: None,
            include_pending_ownership: None,
        };
        let (sql, _) = personnel_cte(&conn, &query, None, None, None).unwrap();
        assert!(sql.contains("wr.detection_quantity_cached::BIGINT AS detection_quantity"));
        assert!(sql.contains("wr.quantity"));
    }

    #[test]
    fn instrument_saturation_uses_method_duration_times_quantity_and_type_capacity() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute("INSERT INTO project_groups(name) VALUES ('SAT-LAB')", [])
            .unwrap();
        let group_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO projects(name,group_id) VALUES ('SAT-PROJ',?1)",
            [group_id],
        )
        .unwrap();
        let project_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO instruments(code,name,instrument_type,daily_capacity_minutes) VALUES ('SAT-LC','SAT-LC','液相',1440.0), ('SAT-TIT','SAT-TIT','理化',100.0)",
            [],
        )
        .unwrap();
        let lc_id: i64 = conn
            .query_row("SELECT id FROM instruments WHERE code='SAT-LC'", [], |r| {
                r.get(0)
            })
            .unwrap();
        let tit_id: i64 = conn
            .query_row("SELECT id FROM instruments WHERE code='SAT-TIT'", [], |r| {
                r.get(0)
            })
            .unwrap();
        conn.execute(
            "INSERT INTO methods(name,instrument_id,duration_minutes) VALUES ('M-LC',?1,35.0), ('M-TIT',?2,25.0)",
            postgres_compat::params![lc_id, tit_id],
        )
        .unwrap();
        let m_lc: i64 = conn
            .query_row("SELECT id FROM methods WHERE name='M-LC'", [], |r| r.get(0))
            .unwrap();
        let m_tit: i64 = conn
            .query_row("SELECT id FROM methods WHERE name='M-TIT'", [], |r| {
                r.get(0)
            })
            .unwrap();
        conn.execute(
            "INSERT INTO work_records(project_id,method_id,user_name,quantity,recorded_at,instrument_id_snapshot,instrument_code_snapshot,instrument_type_snapshot,duration_minutes_snapshot,business_no)
             VALUES (?1,?2,'tester',4,'2026-12-01T10:00:00',?3,'SAT-LC','液相',35.0,'SAT-WR-1'),
                    (?1,?4,'tester',4,'2026-12-01T11:00:00',?5,'SAT-TIT','理化',25.0,'SAT-WR-2')",
            postgres_compat::params![project_id, m_lc, lc_id, m_tit, tit_id],
        )
        .unwrap();
        let query = StatsQuery {
            start: Some("2026-12-01".into()),
            end: Some("2026-12-01".into()),
            ..StatsQuery::default()
        };
        let rows = query_by_instrument(&conn, &query, None, None).unwrap();
        let lc = rows.iter().find(|r| r.instrument == "SAT-LC").unwrap();
        assert!((lc.total_duration_minutes - 140.0).abs() < 1e-6);
        assert!((lc.available_minutes - 1440.0).abs() < 1e-6);
        assert_eq!(lc.saturation_status, "空闲");
        let tit = rows.iter().find(|r| r.instrument == "SAT-TIT").unwrap();
        assert!((tit.total_duration_minutes - 100.0).abs() < 1e-6);
        assert!((tit.available_minutes - 100.0).abs() < 1e-6);
        assert_eq!(tit.saturation_status, "饱和");
    }
}
