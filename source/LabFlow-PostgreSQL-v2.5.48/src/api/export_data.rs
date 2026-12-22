use crate::error::{AppError, Result};
use crate::service::authz_service;
/// 导出数据查询层 - v0.3.21 版本
/// 支持 10 个 Sheet 的数据查询
/// v0.3.21 关键修复：汇总表使用 group_concat 子查询获取实验室名（拼接显示），GROUP BY 不含实验室维度
///   这样每条 (项目, 方法) 只有一行，数量不会翻倍（修复 v0.3.19/0.3.20 的 JOIN 展开问题）
use postgres_compat::Connection;

// ========== 通用数据结构 ==========

/// 扁平行数据（Sheet 1 使用）
pub type FlatRow = (
    String,
    String,
    String,
    String,
    f64,
    i64,
    String,
    f64,
    Option<String>,
);
// (实验室, 项目代号, 仪器, 方法, 单价倍率, 数量, 实际检测类型, 系数, 高项)

/// 仪器汇总行（Sheet 2）
#[derive(Debug, Clone, serde::Serialize)]
pub struct InstrumentDailyRow {
    pub date: String,
    pub instrument: String,
    pub lab: String,
    pub project: String,
    pub method: String,
    pub multiplier: f64,
    pub quantity: i64,
    pub high_item: Option<String>,
}

/// 项目汇总行（Sheet 3）
#[derive(Debug, Clone, serde::Serialize)]
pub struct ProjectSummaryRow {
    pub project: String,
    pub lab: String,
    pub instrument: String,
    pub method: String,
    pub multiplier: f64,
    pub quantity: i64,
    pub unit_price: f64,
    pub high_item: Option<String>,
}

/// 实验室汇总行（Sheet 4）
#[derive(Debug, Clone, serde::Serialize)]
pub struct LabSummaryRow {
    pub lab: String,
    pub project: String,
    pub instrument: String,
    pub method: String,
    pub multiplier: f64,
    pub quantity: i64,
    pub unit_price: f64,
    pub high_item: Option<String>,
}

pub(super) struct StepChargeRow {
    project: String,
    lab: String,
    method: String,
    instrument: String,
    method_type: String,
    multiplier: f64,
    unit_price: f64,
    quantity: i64,
    high_item: Option<String>,
}

const NORMAL_CHARGE_PRICE: &str = "COALESCE(wr.unit_price_snapshot,m.amount)";
const NORMAL_CHARGE_MULTIPLIER: &str = "COALESCE(wr.multiplier,m.multiplier,1.0)";
const STEP_CHARGE_TYPE: &str = "COALESCE(NULLIF(wr.detection_type_snapshot,''),
    (SELECT mt.name FROM method_type_links ml JOIN method_types mt ON mt.id=ml.method_type_id
     WHERE ml.method_id=d.method_id AND mt.deleted_at IS NULL ORDER BY mt.sort_order,mt.id LIMIT 1),'未分类')";

fn normal_charge_source(scope: &str, group_by_type: bool) -> String {
    let method_type = if group_by_type {
        "LEFT JOIN LATERAL (SELECT t.name FROM method_type_links l JOIN method_types t ON t.id=l.method_type_id
         WHERE l.method_id=m.id AND t.deleted_at IS NULL ORDER BY t.sort_order,t.id LIMIT 1) mt ON TRUE"
    } else {
        ""
    };
    format!("FROM work_records wr
        LEFT JOIN project_groups pg ON pg.id=wr.group_id
        JOIN projects p ON p.id=wr.project_id LEFT JOIN methods m ON m.id=wr.method_id
        {method_type}
        WHERE wr.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM step_work_entries e WHERE e.work_record_id=wr.id)
          AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
          AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
          AND (?3 IS NULL OR wr.subject_user_id=?3){scope}")
}

fn step_charge_source(scope: &str) -> String {
    let virtual_scope = scope
        .replace(
            "wr.auth_division_id",
            "COALESCE(wr.detection_division_id,wr.execution_division_id,wr.division_id,(SELECT division_id FROM project_groups WHERE id=wr.group_id))",
        )
        .replace(
            "wr.ownership_status<>'pending_confirmation'",
            "COALESCE(wr.ownership_status,'confirmed')<>'pending_confirmation'",
        );
    format!("FROM step_detection_charges c JOIN step_detections d ON d.id=c.detection_id
        JOIN projects p ON p.id=d.project_id LEFT JOIN project_groups pg ON pg.id=d.group_id
        LEFT JOIN methods m ON m.id=d.method_id
        JOIN LATERAL jsonb_populate_record(
            NULL::work_records,
            COALESCE(
                (SELECT to_jsonb(rw) FROM work_records rw WHERE rw.id=c.rework_record_id AND rw.deleted_at IS NULL),
                d.accounting_scope
            )
        ) wr ON (c.rework_record_id IS NOT NULL OR d.accounting_scope IS NOT NULL)
        WHERE c.voided_at IS NULL AND c.charged_at>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
          AND c.charged_at<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ){virtual_scope}")
}

pub(super) fn query_step_charge_rows(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<StepChargeRow>> {
    step_charge_rows(conn, start, end, subject_user_id, allowed_division_ids)
}

fn step_charge_rows(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<StepChargeRow>> {
    if subject_user_id.is_some() {
        return Ok(Vec::new());
    }
    let scope = detection_scope_sql_on_conn(conn, allowed_division_ids)?;
    let sql = format!(
        "SELECT p.name,COALESCE(pg.name,'未知'),
        COALESCE(NULLIF(wr.method_name_snapshot,''),NULLIF(m.full_name,''),m.name,'未绑定方法'),
        COALESCE(NULLIF(wr.instrument_code_snapshot,''),'未绑定'),
        {STEP_CHARGE_TYPE},
        c.multiplier,c.unit_price,c.quantity::BIGINT,{high_item}
        {source}",
        high_item = record_high_item_sql("wr", true),
        source = step_charge_source(&scope)
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_of_day_bound(end)],
        |row| {
            Ok(StepChargeRow {
                project: row.get(0)?,
                lab: row.get(1)?,
                method: row.get(2)?,
                instrument: row.get(3)?,
                method_type: row.get(4)?,
                multiplier: row.get(5)?,
                unit_price: row.get(6)?,
                quantity: row.get(7)?,
                high_item: row.get(8)?,
            })
        },
    )?;
    Ok(rows.collect::<postgres_compat::Result<Vec<_>>>()?)
}

pub(super) struct ReceivableDetail {
    pub id: i64,
    pub step_charge: bool,
    pub business_date: String,
    pub cents: Option<String>,
    pub billed_quantity: i64,
    pub project: String,
    pub category: String,
    pub document_no: String,
    pub employee_no: String,
    pub employee_name: String,
}

pub(super) fn query_receivable_details(
    conn: &Connection,
    start: &str,
    end: &str,
    max_rows: usize,
) -> Result<Vec<ReceivableDetail>> {
    let scope = detection_scope_sql_on_conn(conn, None)?;
    let source = normal_charge_source(&scope, false);
    let steps = step_charge_source(&scope);
    let method_type = method_type_snapshot_sql("wr");
    let eligible_step_owner = "work.ownership_status IS DISTINCT FROM 'pending_confirmation'
        AND (NULLIF(current_setting('workload.export_detection_division_ids',true),'') IS NULL
             OR work.detection_division_id=ANY(string_to_array(current_setting('workload.export_detection_division_ids',true), ',')::BIGINT[]))";
    let sql = format!("WITH billing AS (
        SELECT wr.id, FALSE AS step_charge, wr.recorded_at_tz AS booked_at,
            wr.quantity, {NORMAL_CHARGE_PRICE} AS unit_price, {NORMAL_CHARGE_MULTIPLIER} AS multiplier,
            p.name AS project, {method_type} AS category, COALESCE(wr.business_no,'') AS document_no,
            wr.subject_user_id
        {source}
        UNION ALL
        SELECT c.id, TRUE, c.charged_at, c.quantity, c.unit_price, c.multiplier, p.name, {STEP_CHARGE_TYPE},
            COALESCE((SELECT w.business_no FROM work_records w WHERE w.id=COALESCE(c.rework_record_id,wr.id)),''),
            CASE WHEN c.rework_record_id IS NOT NULL THEN (
                SELECT work.subject_user_id FROM work_records work
                WHERE work.id=c.rework_record_id AND work.deleted_at IS NULL AND {eligible_step_owner}
            ) ELSE (
                SELECT MIN(work.subject_user_id)
                FROM detection_quantity_groups g
                LEFT JOIN labflow_required_group_steps required ON required.detection_id=g.detection_id AND required.group_id=g.id
                LEFT JOIN labflow_step_group_entries e ON e.detection_id=g.detection_id AND e.group_id=g.id
                    AND e.step_id=required.step_id AND NOT e.rework AND e.deleted_at IS NULL
                LEFT JOIN work_records work ON work.id=e.work_record_id
                WHERE g.detection_id=d.id AND COALESCE(g.billing_multiplier,d.multiplier)=c.multiplier
                HAVING COUNT(DISTINCT work.subject_user_id)=1
                    AND bool_and(work.subject_user_id IS NOT NULL AND ({eligible_step_owner}) IS TRUE)
            ) END
        {steps}
    ) SELECT billing.id, step_charge, to_char(booked_at,'YYYY-MM-DD'),
        CASE WHEN quantity>=0 AND unit_price>=0 AND unit_price<'Infinity'::float8
               AND multiplier>=0 AND multiplier<'Infinity'::float8
             THEN ROUND(quantity::numeric * unit_price::text::numeric * multiplier::text::numeric * 100)::text END,
        quantity::BIGINT, project, category, document_no, COALESCE(u.employee_no,''), COALESCE(u.username,'')
    FROM billing LEFT JOIN users u ON u.id=billing.subject_user_id LIMIT {max_rows}");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_of_day_bound(end), None::<i64>],
        |row| {
            Ok(ReceivableDetail {
                id: row.get(0)?,
                step_charge: row.get(1)?,
                business_date: row.get(2)?,
                cents: row.get(3)?,
                billed_quantity: row.get(4)?,
                project: row.get(5)?,
                category: row.get(6)?,
                document_no: row.get(7)?,
                employee_no: row.get(8)?,
                employee_name: row.get(9)?,
            })
        },
    )?;
    Ok(rows.collect::<postgres_compat::Result<_>>()?)
}

/// 人员原始记录行（Sheet 5）
#[derive(Debug, Clone, serde::Serialize)]
pub struct PersonRecordRow {
    pub recorded_at: String,
    pub lab: String,
    pub project: String,
    pub method: String,
    pub method_type: String,
    pub multiplier: f64,
    pub quantity: i64,
    pub user_name: String,
    pub employee_no: String,
    pub created_by_name: String,
    pub created_by_employee_no: String,
    pub sampler: String,
    pub detected_by: String,
    pub high_item: Option<String>,
    pub instrument: String,
}

/// 分析检测人员原始记录行（Sheet 5）。
/// 与研发送样共用基础字段，但部门维度只属于分析检测导出。
#[derive(Debug, Clone, serde::Serialize)]
pub struct AnalysisPersonRecordRow {
    pub recorded_at: String,
    pub detection_department: String,
    pub sending_department: String,
    pub lab: String,
    pub project: String,
    pub method: String,
    pub method_type: String,
    pub instrument: String,
    pub multiplier: Option<f64>,
    pub coefficient: Option<f64>,
    pub workload: Option<f64>,
    pub quantity: i64,
    pub user_name: String,
    pub employee_no: String,
    pub created_by_name: String,
    pub created_by_employee_no: String,
    pub high_item: Option<String>,
}

/// 人员汇总行（Sheet 6）
#[derive(Debug, Clone, serde::Serialize)]
pub struct PersonSummaryRow {
    pub user_id: Option<i64>,
    pub user_name: String,
    pub employee_no: String,
    pub project: String,
    pub instrument: String,
    pub method_type: String, // 数据库中的实际检测类型
    pub method: String,
    pub coefficient: f64,
    pub multiplier: f64,
    pub quantity: i64,
    pub workload: f64,
    pub high_item: Option<String>,
}

/// 按检测类型逐行展示的人员工作量汇总行。
/// 工作量只由数量和系数决定；金额倍率不参与此结构。
#[derive(Debug, Clone, serde::Serialize)]
pub struct PersonTypeWorkloadRow {
    pub user_id: Option<i64>,
    pub user_name: String,
    pub employee_no: String,
    pub method_type: String,
    pub coefficient: f64,
    pub quantity: i64,
    pub workload: f64,
    pub high_item: Option<String>,
}

/// 辅助工作明细行（单独导出 Sheet）。
#[derive(Debug, Clone, serde::Serialize)]
pub struct AuxiliaryWorkRow {
    pub user_id: Option<i64>,
    pub user_name: String,
    pub employee_no: String,
    pub project: String,
    pub auxiliary_method: String,
    pub area_name: String,
    pub coefficient: f64,
    pub quantity: i64,
    pub workload: f64,
}

/// 实验室总表行（Sheet 7）
#[derive(Debug, Clone, serde::Serialize)]
pub struct LabTotalRow {
    pub lab: String,
    pub project: String,
    pub method_type: String,
    pub multiplier: f64,
    pub unit_price: f64, // 方法单价（原 amount）
    pub quantity: i64,
    pub high_item: Option<String>,
}

/// 项目总表行（Sheet 8）
#[derive(Debug, Clone, serde::Serialize)]
pub struct ProjectTotalRow {
    pub project: String,
    pub method_type: String,
    pub multiplier: f64,
    pub unit_price: f64, // 方法单价（原 amount）
    pub quantity: i64,
    pub high_item: Option<String>,
}

/// 仪器汇总表行（Sheet 9）
#[derive(Debug, Clone, serde::Serialize)]
pub struct InstrumentSummaryRow {
    pub instrument: String,
    pub quantity: i64,
    pub instrument_type: String, // lc/gc/icp等
    pub multiplier: f64,
    pub high_item: Option<String>,
}

/// 理化汇总表行（Sheet 10）
#[derive(Debug, Clone, serde::Serialize)]
pub struct PhysChemRow {
    pub method: String,
    pub multiplier: f64,
    pub quantity: i64,
    pub high_item: Option<String>,
}

// ========== 辅助函数 ==========

pub(super) fn record_high_item_sql(alias: &str, analysis_legacy_fallback: bool) -> String {
    let project = if analysis_legacy_fallback {
        ",p.high_item"
    } else {
        ""
    };
    format!(
        "NULLIF(BTRIM(COALESCE(NULLIF(BTRIM({alias}.high_item_snapshot),''),{alias}.high_item{project})),'')"
    )
}

pub(super) fn high_items_sql(value: &str) -> String {
    format!("string_agg(DISTINCT {value}, '、' ORDER BY {value})")
}

fn analysis_high_items_sql() -> String {
    format!(
        "{} FILTER (WHERE NOT {})",
        high_items_sql(&record_high_item_sql("wr", true)),
        legacy_auxiliary_record_sql("wr")
    )
}

/// Detection-only queries already filter `NOT legacy_auxiliary_record_sql("wr")`
/// in `WHERE`, so repeating that correlated subquery inside `FILTER` only
/// balloons planner work and hurts cardinality estimates.
fn detection_high_items_sql() -> String {
    high_items_sql(&record_high_item_sql("wr", true))
}

/// 从项目名称提取代号（取 - 前部分）
pub fn extract_code(name: &str) -> &str {
    name.split('-').next().unwrap_or(name)
}

pub fn month_bounds(ref_date: &str) -> (String, String) {
    let parts: Vec<&str> = ref_date.split('-').collect();
    if parts.len() < 2 {
        return (ref_date.to_string(), ref_date.to_string());
    }
    let year: i32 = parts[0].parse().unwrap_or(2026);
    let month: u32 = parts[1].parse().unwrap_or(1);
    let start = format!("{}-{:02}-01", year, month);
    let end = if month == 12 {
        format!("{}-01-01", year + 1)
    } else {
        format!("{}-{:02}-01", year, month + 1)
    };
    (start, end)
}

pub fn configure_dimension_filters(
    conn: &Connection,
    group_id: Option<i64>,
    detection_division_ids: Option<&str>,
    sending_division_ids: Option<&str>,
    include_pending_ownership: bool,
    allowed_sending_division_ids: Option<&[i64]>,
) -> Result<()> {
    fn normalize(raw: Option<&str>, label: &str) -> Result<String> {
        let Some(raw) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
            return Ok(String::new());
        };
        let mut ids = raw
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| {
                value
                    .parse::<i64>()
                    .map_err(|_| AppError::Validation(format!("{label}筛选值无效")))
            })
            .collect::<Result<Vec<_>>>()?;
        ids.sort_unstable();
        ids.dedup();
        if ids.is_empty() {
            return Ok(String::new());
        }
        Ok(ids.iter().map(i64::to_string).collect::<Vec<_>>().join(","))
    }

    let detection = normalize(detection_division_ids, "检测部门")?;
    let sending = normalize(sending_division_ids, "送样部门")?;
    // The role scope is based on the detector/execution department. Sending
    // department is an independent filter: the final query still applies the
    // role scope before this filter, so an arbitrary sending department never
    // widens the visible data set.
    let _ = allowed_sending_division_ids;
    conn.execute(
        "SELECT set_config('workload.export_group_id',?1,true),
                set_config('workload.export_detection_division_ids',?2,true),
                set_config('workload.export_sending_division_ids',?3,true),
                set_config('workload.export_include_pending_ownership',?4,true)",
        postgres_compat::params![
            group_id.map(|id| id.to_string()).unwrap_or_default(),
            detection,
            sending,
            include_pending_ownership.to_string(),
        ],
    )?;
    Ok(())
}

pub(crate) fn configure_text_filters(
    conn: &Connection,
    lab_name: Option<&str>,
    project_name: Option<&str>,
    instrument_code: Option<&str>,
    method_name: Option<&str>,
) -> Result<()> {
    conn.execute(
        "SELECT set_config('workload.export_lab_name',?1,true),
                set_config('workload.export_project_name',?2,true),
                set_config('workload.export_instrument_code',?3,true),
                set_config('workload.export_method_name',?4,true)",
        postgres_compat::params![
            lab_name.unwrap_or_default(),
            project_name.unwrap_or_default(),
            instrument_code.unwrap_or_default(),
            method_name.unwrap_or_default(),
        ],
    )?;
    Ok(())
}

struct ActiveExportFilters {
    group_id: bool,
    detection_divisions: bool,
    sending_divisions: bool,
    include_pending_ownership: bool,
    lab_name: bool,
    project_name: bool,
    instrument_code: bool,
    method_name: bool,
    export_kind: String,
}

impl ActiveExportFilters {
    fn all_enabled() -> Self {
        Self {
            group_id: true,
            detection_divisions: true,
            sending_divisions: true,
            include_pending_ownership: false,
            lab_name: true,
            project_name: true,
            instrument_code: true,
            method_name: true,
            export_kind: String::new(),
        }
    }

    fn load(conn: &Connection) -> Result<Self> {
        Ok(conn.query_row(
            "SELECT
                NULLIF(current_setting('workload.export_group_id',true),'') IS NOT NULL,
                NULLIF(current_setting('workload.export_detection_division_ids',true),'') IS NOT NULL,
                NULLIF(current_setting('workload.export_sending_division_ids',true),'') IS NOT NULL,
                COALESCE(current_setting('workload.export_include_pending_ownership',true),'false')='true',
                NULLIF(current_setting('workload.export_lab_name',true),'') IS NOT NULL,
                NULLIF(current_setting('workload.export_project_name',true),'') IS NOT NULL,
                NULLIF(current_setting('workload.export_instrument_code',true),'') IS NOT NULL,
                NULLIF(current_setting('workload.export_method_name',true),'') IS NOT NULL,
                COALESCE(current_setting('workload.export_kind',true),'')",
            [],
            |row| {
                Ok(Self {
                    group_id: row.get(0)?,
                    detection_divisions: row.get(1)?,
                    sending_divisions: row.get(2)?,
                    include_pending_ownership: row.get(3)?,
                    lab_name: row.get(4)?,
                    project_name: row.get(5)?,
                    instrument_code: row.get(6)?,
                    method_name: row.get(7)?,
                    export_kind: row.get(8)?,
                })
            },
        )?)
    }
}

pub(crate) fn text_filter_predicate_sql(alias: &str) -> String {
    text_filter_predicate_sql_with_filters(alias, false, &ActiveExportFilters::all_enabled())
}

fn text_filter_predicate_sql_with_filters(
    alias: &str,
    exclude_auxiliary: bool,
    filters: &ActiveExportFilters,
) -> String {
    let mut parts = Vec::new();
    if filters.lab_name {
        let lab = "NULLIF(current_setting('workload.export_lab_name',true),'')";
        parts.push(format!(
            "({lab} IS NULL OR {alias}.lab_name_snapshot={lab}
                OR EXISTS(SELECT 1 FROM project_groups text_lab WHERE text_lab.id={alias}.group_id AND text_lab.name={lab}))"
        ));
    }
    if filters.project_name {
        let project = "NULLIF(current_setting('workload.export_project_name',true),'')";
        parts.push(format!(
            "({project} IS NULL OR {alias}.project_name_snapshot={project}
                OR split_part({alias}.project_name_snapshot,'-',1)={project}
                OR EXISTS(SELECT 1 FROM projects text_project WHERE text_project.id={alias}.project_id
                    AND (text_project.name={project} OR split_part(text_project.name,'-',1)={project})))"
        ));
    }
    if filters.instrument_code {
        let instrument = "NULLIF(current_setting('workload.export_instrument_code',true),'')";
        parts.push(format!(
            "({instrument} IS NULL OR COALESCE(NULLIF({alias}.instrument_code_snapshot,''),'未绑定')={instrument})"
        ));
    }
    if filters.method_name {
        let method = "NULLIF(current_setting('workload.export_method_name',true),'')";
        parts.push(format!(
            "({method} IS NULL OR {alias}.method_name_snapshot={method}
                OR EXISTS(SELECT 1 FROM methods text_method WHERE text_method.id={alias}.method_id
                    AND (text_method.name={method} OR text_method.full_name={method}
                         OR text_method.name || CASE WHEN COALESCE({alias}.instrument_code_snapshot,'')=''
                             THEN '' ELSE ' [' || {alias}.instrument_code_snapshot || ']' END={method})))"
        ));
    }
    if parts.is_empty() {
        return String::new();
    }
    let checks = format!("({})", parts.join(" AND "));
    if exclude_auxiliary {
        format!(" AND {checks}")
    } else {
        let auxiliary = legacy_auxiliary_record_sql(alias);
        format!(" AND ({auxiliary} OR {checks})")
    }
}

/// The viewer is distinct from the optional personnel filter: managers may still
/// read their own unassigned historical auxiliary records.
pub(crate) fn configure_auxiliary_viewer(conn: &Connection, viewer_user_id: i64) -> Result<()> {
    conn.execute(
        "SELECT set_config('workload.export_viewer_user_id',?1,true)",
        [viewer_user_id.to_string()],
    )?;
    Ok(())
}

/// `None` is reserved for unrestricted administrator scope. An empty scope must
/// not expose other people's history. Explicit department snapshots never use
/// current user membership as a fallback.
pub(crate) fn auxiliary_scope_sql(
    alias: &str,
    allowed_division_ids: Option<&[i64]>,
    viewer_user_id: Option<i64>,
) -> String {
    let authorization = match allowed_division_ids {
        None => String::new(),
        Some(ids) => {
            let department = if ids.is_empty() {
                "FALSE".to_string()
            } else {
                format!(
                    "{alias}.detection_division_id IN ({})",
                    ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",")
                )
            };
            let viewer = viewer_user_id.map(|id| id.to_string()).unwrap_or_else(|| {
                "NULLIF(current_setting('workload.export_viewer_user_id',true),'')::BIGINT"
                    .to_string()
            });
            format!(
                " AND ({department} OR ({alias}.detection_division_id IS NULL AND {alias}.user_id={viewer}))"
            )
        }
    };
    // A source link makes the main row authoritative even when soft-deleted;
    // otherwise deleting it would resurrect its compatibility mirror.
    format!("{authorization}
        AND COALESCE({alias}.status,'有效')<>'作废'
        AND current_setting('workload.export_kind',true) IS DISTINCT FROM 'detection'
        AND (NULLIF(current_setting('workload.export_detection_division_ids',true),'') IS NULL
             OR {alias}.detection_division_id = ANY(string_to_array(current_setting('workload.export_detection_division_ids',true), ',')::BIGINT[]))
        AND NOT EXISTS (SELECT 1 FROM work_records auxiliary_source WHERE auxiliary_source.source_type='auxiliary_work' AND auxiliary_source.source_record_id={alias}.id)")
}

pub(super) fn export_kind_filter_sql(alias: &str) -> String {
    let auxiliary = legacy_auxiliary_record_sql(alias);
    format!(
        " AND CASE current_setting('workload.export_kind',true)
        WHEN 'detection' THEN NOT {auxiliary} WHEN 'auxiliary' THEN {auxiliary} ELSE TRUE END"
    )
}

pub(crate) fn legacy_auxiliary_record_sql(alias: &str) -> String {
    // Revoking an item association does not erase the reviewed evidence that the original work was auxiliary.
    format!(
        "COALESCE(CASE WHEN EXISTS (SELECT 1 FROM legacy_auxiliary_links legacy_auxiliary
              WHERE legacy_auxiliary.source_table='work_records' AND legacy_auxiliary.source_record_id={alias}.id) THEN TRUE
          WHEN {alias}.instrument_type_snapshot='辅助工作' OR {alias}.source_type='auxiliary_work' THEN TRUE
          WHEN NULLIF({alias}.detection_type_snapshot,'') IS NOT NULL THEN {alias}.detection_type_snapshot='辅助工作'
          ELSE EXISTS (SELECT 1 FROM method_type_links auxiliary_link
                     JOIN method_types auxiliary_type ON auxiliary_type.id=auxiliary_link.method_type_id
                     WHERE auxiliary_link.method_id={alias}.method_id AND auxiliary_type.name='辅助工作') END,FALSE)"
    )
}

fn method_type_snapshot_sql(alias: &str) -> String {
    format!(
        "COALESCE(NULLIF({alias}.detection_type_snapshot,''),
          (SELECT string_agg(DISTINCT export_type.name, '、' ORDER BY export_type.name)
           FROM method_type_links export_link JOIN method_types export_type ON export_type.id=export_link.method_type_id
           WHERE export_link.method_id={alias}.method_id),'未分类')"
    )
}

fn detection_scope_sql_on_conn(
    conn: &Connection,
    allowed_division_ids: Option<&[i64]>,
) -> Result<String> {
    let filters = ActiveExportFilters::load(conn)?;
    if filters.export_kind == "auxiliary" {
        return Ok(" AND 1=0".to_string());
    }
    Ok(format!(
        "{} AND NOT {}",
        division_scope_sql_with_filters(allowed_division_ids, true, &filters),
        legacy_auxiliary_record_sql("wr")
    ))
}

fn division_scope_sql_on_conn(
    conn: &Connection,
    allowed_division_ids: Option<&[i64]>,
) -> Result<String> {
    let filters = ActiveExportFilters::load(conn)?;
    Ok(division_scope_sql_with_filters(
        allowed_division_ids,
        false,
        &filters,
    ))
}

fn division_scope_sql_with_filters(
    allowed_division_ids: Option<&[i64]>,
    exclude_auxiliary: bool,
    filters: &ActiveExportFilters,
) -> String {
    let mut sql = match allowed_division_ids {
        None => String::new(),
        Some([]) => " AND 1=0".to_string(),
        Some(ids) => {
            let values = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
            format!(
                " AND {} IN ({values})",
                authz_service::work_record_authorization_division_sql("wr")
            )
        }
    };
    let auxiliary_record = if !exclude_auxiliary
        && (filters.group_id
            || filters.sending_divisions
            || filters.export_kind == "detection"
            || filters.export_kind == "auxiliary")
    {
        Some(legacy_auxiliary_record_sql("wr"))
    } else {
        None
    };
    if filters.group_id {
        if let Some(aux) = auxiliary_record.as_deref() {
            sql.push_str(&format!(
                " AND ({aux} OR wr.group_id = NULLIF(current_setting('workload.export_group_id',true),'')::BIGINT)"
            ));
        } else {
            sql.push_str(
                " AND wr.group_id = NULLIF(current_setting('workload.export_group_id',true),'')::BIGINT",
            );
        }
    }
    if !filters.include_pending_ownership {
        sql.push_str(" AND wr.ownership_status<>'pending_confirmation'");
    }
    if filters.detection_divisions {
        sql.push_str(
            " AND wr.detection_division_id = ANY(string_to_array(current_setting('workload.export_detection_division_ids',true), ',')::BIGINT[])",
        );
    }
    if filters.sending_divisions {
        if let Some(aux) = auxiliary_record.as_deref() {
            sql.push_str(&format!(
                " AND ({aux} OR COALESCE(wr.sending_division_id,wr.execution_division_id,wr.division_id,(SELECT division_id FROM project_groups WHERE id=wr.group_id)) = ANY(string_to_array(current_setting('workload.export_sending_division_ids',true), ',')::BIGINT[]))"
            ));
        } else {
            sql.push_str(
                " AND COALESCE(wr.sending_division_id,wr.execution_division_id,wr.division_id,(SELECT division_id FROM project_groups WHERE id=wr.group_id)) = ANY(string_to_array(current_setting('workload.export_sending_division_ids',true), ',')::BIGINT[])",
            );
        }
    }
    sql.push_str(&text_filter_predicate_sql_with_filters(
        "wr",
        exclude_auxiliary,
        filters,
    ));
    if !exclude_auxiliary {
        match filters.export_kind.as_str() {
            "detection" => {
                if let Some(aux) = auxiliary_record.as_deref() {
                    sql.push_str(&format!(" AND NOT {aux}"));
                }
            }
            "auxiliary" => {
                if let Some(aux) = auxiliary_record.as_deref() {
                    sql.push_str(&format!(" AND {aux}"));
                }
            }
            _ => {}
        }
    }
    sql
}

/// Date pickers end at the final second; include its fractional timestamps too.
pub(crate) fn end_of_day_bound(end: &str) -> String {
    let end = end.trim();
    if !end.contains('T') && !end.contains(' ') {
        format!("{end}T23:59:59.999999")
    } else if end.ends_with("T23:59:59") || end.ends_with(" 23:59:59") {
        format!("{end}.999999")
    } else {
        end.to_owned()
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct FilterDivision {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ExportFilterOptions {
    pub detection_departments: Vec<FilterDivision>,
    pub sending_departments: Vec<FilterDivision>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DepartmentPairSummaryRow {
    pub detection_department: String,
    pub sending_department: String,
    pub total_quantity: i64,
    pub record_count: i64,
    pub coefficient_score: f64,
    pub lab_count: i64,
    pub high_item: Option<String>,
}

pub fn query_department_pair_summary_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_sending_division_ids: Option<&[i64]>,
) -> Result<Vec<DepartmentPairSummaryRow>> {
    let end_closed = end_of_day_bound(end);
    let division_scope = detection_scope_sql_on_conn(conn, allowed_sending_division_ids)?;
    let high_items = detection_high_items_sql();
    let sql = format!(
        "SELECT
            COALESCE(NULLIF(wr.detection_division_name_snapshot,''), detection.name, '未配置') AS detection_department,
            COALESCE(NULLIF(wr.sending_division_name_snapshot,''), sending.name, '未配置') AS sending_department,
            COALESCE(SUM(wr.detection_quantity_cached),0)::BIGINT,
            COUNT(wr.id),
            COALESCE(SUM(wr.quantity * wr.coefficient_snapshot),0.0)::DOUBLE PRECISION,
            COUNT(DISTINCT COALESCE(wr.sending_group_id,wr.group_id)), {high_items}
         FROM work_records wr
         LEFT JOIN projects p ON p.id=wr.project_id
         LEFT JOIN divisions detection ON detection.id=wr.detection_division_id
         LEFT JOIN divisions sending ON sending.id=COALESCE(wr.sending_division_id,wr.execution_division_id,wr.division_id)
         WHERE wr.deleted_at IS NULL AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ) AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id=?3){division_scope}
         GROUP BY detection.id,detection.name,wr.detection_division_name_snapshot,
                  sending.id,sending.name,wr.sending_division_name_snapshot
         ORDER BY detection_department,sending_department"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(DepartmentPairSummaryRow {
                detection_department: row.get(0)?,
                sending_department: row.get(1)?,
                total_quantity: row.get(2)?,
                record_count: row.get(3)?,
                coefficient_score: row.get::<_, f64>(4).unwrap_or(0.0),
                lab_count: row.get(5)?,
                high_item: row.get(6)?,
            })
        },
    )?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

pub fn query_filter_options(
    conn: &Connection,
    start: &str,
    end: &str,
    detection_division_ids: Option<&str>,
    include_pending_ownership: bool,
    subject_user_id: Option<i64>,
    allowed_sending_division_ids: Option<&[i64]>,
) -> Result<ExportFilterOptions> {
    configure_dimension_filters(
        conn,
        None,
        detection_division_ids,
        None,
        include_pending_ownership,
        allowed_sending_division_ids,
    )?;
    let end_closed = end_of_day_bound(end);
    let mut base = String::from(
        " FROM work_records wr
           LEFT JOIN divisions detection ON detection.id=wr.detection_division_id
           LEFT JOIN divisions sending ON sending.id=COALESCE(wr.sending_division_id,wr.execution_division_id,wr.division_id)
          WHERE wr.deleted_at IS NULL AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ) AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)",
    );
    if let Some(user_id) = subject_user_id {
        base.push_str(&format!(" AND wr.subject_user_id={user_id}"));
    }
    base.push_str(&division_scope_sql_on_conn(
        conn,
        allowed_sending_division_ids,
    )?);

    let mut detection_stmt = conn.prepare(&format!(
        "SELECT DISTINCT detection.id,COALESCE(detection.name,'未配置检测部门') {base}
          AND wr.detection_division_id IS NOT NULL ORDER BY 2"
    ))?;
    let detection_departments = detection_stmt
        .query_map(postgres_compat::params![start, end_closed], |row| {
            Ok(FilterDivision {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;

    let mut sending_stmt = conn.prepare(&format!(
        "SELECT DISTINCT sending.id,COALESCE(sending.name,'未配置送样部门') {base}
          AND COALESCE(wr.sending_division_id,wr.execution_division_id,wr.division_id) IS NOT NULL ORDER BY 2"
    ))?;
    let sending_departments = sending_stmt
        .query_map(postgres_compat::params![start, end_closed], |row| {
            Ok(FilterDivision {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;

    Ok(ExportFilterOptions {
        detection_departments,
        sending_departments,
    })
}

// ========== Sheet 1: 各实验室项目方法对应表 ==========

pub fn query_sheet1_data(
    conn: &Connection,
    start: &str,
    end: &str,
    group_id: Option<i64>,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<FlatRow>> {
    let end_closed = end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let high_items = detection_high_items_sql();
    let mut sql = format!(
        "SELECT COALESCE(pg.name, '未知') as lab_name,
                p.name, COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未绑定方法'), COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未绑定方法'), COALESCE(wr.coefficient_snapshot,1.0),
                COALESCE(wr.multiplier, m.multiplier, 1.0),
                SUM(wr.detection_quantity_cached)::BIGINT,
                {high_items},
                COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'),
                COALESCE(NULLIF(wr.detection_type_snapshot,''),(SELECT mt.name
                          FROM method_type_links mtl
                          JOIN method_types mt ON mt.id=mtl.method_type_id
                          WHERE mtl.method_id=wr.method_id AND mt.deleted_at IS NULL
                          ORDER BY mt.sort_order, mt.id
                          LIMIT 1), '未分类')
         FROM work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         WHERE wr.deleted_at IS NULL
           AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id = ?3)",
    );

    let params: Vec<Box<dyn postgres_compat::types::ToSql>> = vec![
        Box::new(start.to_string()),
        Box::new(end_closed),
        Box::new(subject_user_id),
    ];

    sql.push_str(&detection_scope_sql_on_conn(conn, allowed_division_ids)?);
    if let Some(gid) = group_id {
        sql.push_str(&format!(" AND wr.group_id = {}", gid));
    }

    sql.push_str(" GROUP BY pg.id, pg.name, p.id, m.id, wr.method_id, wr.multiplier, wr.high_item, wr.instrument_code_snapshot, wr.method_name_snapshot, wr.coefficient_snapshot, wr.detection_type_snapshot HAVING SUM(wr.detection_quantity_cached) > 0 ORDER BY lab_name, p.name, m.name");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
        |row| {
            let lab: String = row.get(0)?;
            let project: String = row.get(1)?;
            let _full_name: String = row.get(2).unwrap_or_default();
            let method: String = row.get(3).unwrap_or_default();
            let coefficient: f64 = row.get(4).unwrap_or(1.0);
            let multiplier: f64 = row.get(5).unwrap_or(1.0);
            let quantity: i64 = row.get(6)?;

            let project_code = extract_code(&project).to_string();
            let high_item: Option<String> = row.get(7).unwrap_or(None);
            let instrument: String = row.get(8).unwrap_or_else(|_| "未绑定".into());
            let method_type: String = row.get(9).unwrap_or_else(|_| "未分类".into());
            Ok((
                lab,
                project_code,
                instrument,
                method,
                multiplier,
                quantity,
                method_type,
                coefficient,
                high_item,
            ))
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ========= Sheet 2: 仪器-汇总 =========

pub fn query_sheet2_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<InstrumentDailyRow>> {
    let end_closed = end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let division_scope = detection_scope_sql_on_conn(conn, allowed_division_ids)?;
    let high_items = detection_high_items_sql();
    let sql = format!("SELECT to_char(wr.recorded_at_tz, 'YYYY-MM-DD') AS record_date,
                COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未绑定方法'),
                COALESCE(pg.name, '未知') AS lab_name,
                p.name AS project_name,
                COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未绑定方法') AS method_name,
                COALESCE(wr.multiplier, m.multiplier, 1.0),
                SUM(wr.detection_quantity_cached)::BIGINT AS total_qty,
                {high_items},
                COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定')
         FROM work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         WHERE wr.deleted_at IS NULL
           AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id = ?3){division_scope}
         GROUP BY record_date, pg.id, pg.name, m.id, p.id, wr.multiplier, wr.high_item, wr.instrument_code_snapshot, wr.method_name_snapshot
          HAVING SUM(wr.detection_quantity_cached) > 0
         ORDER BY record_date, m.full_name, lab_name, p.name");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            let date: String = row.get(0)?;
            let instrument: String = row.get(8).unwrap_or_else(|_| "未绑定".into());

            Ok(InstrumentDailyRow {
                date,
                instrument,
                lab: row.get(2)?,
                project: row.get(3)?,
                method: row.get(4).unwrap_or_default(),
                multiplier: row.get::<_, f64>(5).unwrap_or(1.0),
                quantity: row.get(6)?,
                high_item: row.get(7).unwrap_or(None),
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ========= Sheet 3: 项目-汇总 =========

pub(super) fn query_sheet3_data_with_steps(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
    step_charges: &[StepChargeRow],
) -> Result<Vec<ProjectSummaryRow>> {
    let end_closed = end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let division_scope = detection_scope_sql_on_conn(conn, allowed_division_ids)?;
    let high_items = detection_high_items_sql();
    let source = normal_charge_source(&division_scope, false);
    let sql = format!("SELECT p.name AS project_name,
                COALESCE(pg.name, '未知') AS lab_name,
                COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未绑定方法'),
                COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未绑定方法') AS method_name,
                {NORMAL_CHARGE_MULTIPLIER},
                {NORMAL_CHARGE_PRICE},
                SUM(wr.quantity)::BIGINT AS total_qty,
                {high_items},
                COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定')
         {source}
         GROUP BY p.id, pg.id, pg.name, m.id, wr.multiplier, wr.high_item, wr.instrument_code_snapshot, wr.method_name_snapshot, wr.unit_price_snapshot
         ORDER BY p.name, lab_name, m.name");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            let instrument: String = row.get(8).unwrap_or_else(|_| "未绑定".into());

            Ok(ProjectSummaryRow {
                project: row.get(0)?,
                lab: row.get(1)?,
                instrument,
                method: row.get(3).unwrap_or_default(),
                multiplier: row.get::<_, f64>(4).unwrap_or(1.0),
                quantity: row.get(6)?,
                unit_price: row.get::<_, f64>(5).unwrap_or(0.0),
                high_item: row.get(7).unwrap_or(None),
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    result.extend(step_charges.iter().map(|row| ProjectSummaryRow {
        project: row.project.clone(),
        lab: row.lab.clone(),
        instrument: row.instrument.clone(),
        method: row.method.clone(),
        multiplier: row.multiplier,
        quantity: row.quantity,
        unit_price: row.unit_price,
        high_item: row.high_item.clone(),
    }));
    Ok(result)
}

pub fn query_sheet3_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<ProjectSummaryRow>> {
    let steps = step_charge_rows(conn, start, end, subject_user_id, allowed_division_ids)?;
    query_sheet3_data_with_steps(
        conn,
        start,
        end,
        subject_user_id,
        allowed_division_ids,
        &steps,
    )
}

// ========= Sheet 4: 实验室-汇总 =========

pub(super) fn query_sheet4_data_with_steps(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
    step_charges: &[StepChargeRow],
) -> Result<Vec<LabSummaryRow>> {
    let end_closed = end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let division_scope = detection_scope_sql_on_conn(conn, allowed_division_ids)?;
    let high_items = detection_high_items_sql();
    let source = normal_charge_source(&division_scope, false);
    let sql = format!("SELECT COALESCE(pg.name, '未知') AS lab_name,
                p.name AS project_name,
                COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未绑定方法'),
                COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未绑定方法') AS method_name,
                {NORMAL_CHARGE_MULTIPLIER},
                {NORMAL_CHARGE_PRICE},
                SUM(wr.quantity)::BIGINT AS total_qty,
                {high_items},
                COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定')
         {source}
         GROUP BY p.id, pg.id, pg.name, m.id, wr.multiplier, wr.high_item, wr.instrument_code_snapshot, wr.method_name_snapshot, wr.unit_price_snapshot
         ORDER BY lab_name, p.name, m.name");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            let instrument: String = row.get(8).unwrap_or_else(|_| "未绑定".into());

            Ok(LabSummaryRow {
                lab: row.get(0)?,
                project: row.get(1)?,
                instrument,
                method: row.get(3).unwrap_or_default(),
                multiplier: row.get::<_, f64>(4).unwrap_or(1.0),
                quantity: row.get(6)?,
                unit_price: row.get::<_, f64>(5).unwrap_or(0.0),
                high_item: row.get(7).unwrap_or(None),
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    result.extend(step_charges.iter().map(|row| LabSummaryRow {
        lab: row.lab.clone(),
        project: row.project.clone(),
        instrument: row.instrument.clone(),
        method: row.method.clone(),
        multiplier: row.multiplier,
        quantity: row.quantity,
        unit_price: row.unit_price,
        high_item: row.high_item.clone(),
    }));
    Ok(result)
}

pub fn query_sheet4_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<LabSummaryRow>> {
    let steps = step_charge_rows(conn, start, end, subject_user_id, allowed_division_ids)?;
    query_sheet4_data_with_steps(
        conn,
        start,
        end,
        subject_user_id,
        allowed_division_ids,
        &steps,
    )
}

// ========= Sheet 5: 人员-汇总（原始记录） ==========

pub fn query_sheet5_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<AnalysisPersonRecordRow>> {
    let end_closed = end_of_day_bound(end);

    let division_scope = division_scope_sql_on_conn(conn, allowed_division_ids)?;
    let auxiliary_record = legacy_auxiliary_record_sql("wr");
    let auxiliary_scope = auxiliary_scope_sql("awr", allowed_division_ids, None);
    let work_time = "wr.recorded_at_tz";
    let sending_department = authz_service::work_record_sending_division_sql("wr");
    let sql = format!("WITH person_records AS (
         SELECT {work_time} AS business_time, 'work_record' AS origin, wr.id,
                COALESCE(NULLIF(wr.detection_division_name_snapshot,''), (SELECT d.name FROM divisions d WHERE d.id=wr.detection_division_id), '未配置') AS detection_department,
                CASE WHEN {auxiliary_record} THEN '' ELSE COALESCE(NULLIF(wr.sending_division_name_snapshot,''), (SELECT d.name FROM divisions d WHERE d.id={sending_department}), '未配置') END AS sending_department,
                CASE WHEN {auxiliary_record} THEN '' ELSE BTRIM(SPLIT_PART(COALESCE(NULLIF(wr.lab_name_snapshot,''), pg.name, '未知'), ',', 1)) END AS lab_name,
                CASE WHEN {auxiliary_record} THEN '' ELSE COALESCE(NULLIF(wr.project_name_snapshot,''),p.name) END AS project_name,
                CASE WHEN {auxiliary_record} THEN COALESCE(NULLIF(linked_aux.auxiliary_work_name_snapshot,''),NULLIF(wr.method_name_snapshot,''),m.name,'未绑定方法')
                     ELSE COALESCE(NULLIF(wr.method_name_snapshot,''),NULLIF(m.full_name,''),m.name,'未绑定方法') || COALESCE(' · 子步骤：' || step.name_snapshot || CASE WHEN step.rework THEN '（返工）' ELSE '' END, '') END AS method_name,
                CASE WHEN {auxiliary_record} THEN '辅助工作' ELSE COALESCE(NULLIF(wr.detection_type_snapshot,''),(SELECT string_agg(DISTINCT mt.name, ',') FROM method_type_links ml JOIN method_types mt ON mt.id=ml.method_type_id WHERE ml.method_id=wr.method_id),'其他') END AS method_types,
                wr.quantity,
                wr.user_name,
                COALESCE(u.employee_no,'') AS employee_no,
                CASE WHEN {auxiliary_record} THEN NULL ELSE {high_item} END AS high_item,
                CASE WHEN {auxiliary_record} THEN '' ELSE COALESCE(NULLIF(wr.instrument_code_snapshot,''),i.code,'') END AS instrument,
                CASE WHEN NOT {auxiliary_record} THEN COALESCE(wr.multiplier,1.0)::DOUBLE PRECISION END AS multiplier,
                CASE WHEN {auxiliary_record} THEN COALESCE(wr.coefficient_snapshot,1.0)::DOUBLE PRECISION END AS coefficient,
                COALESCE(NULLIF(wr.created_by_username_snapshot,''),creator.username,'') AS created_by_name,
                COALESCE(creator.employee_no,'') AS created_by_employee_no
         FROM work_records wr
         LEFT JOIN LATERAL (
           SELECT ds.name_snapshot, swe.rework FROM step_work_entries swe
           JOIN detection_steps ds ON ds.id=swe.step_id WHERE swe.work_record_id=wr.id
         ) step ON TRUE
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN instruments i ON i.id=m.instrument_id
         LEFT JOIN users u ON u.id=wr.subject_user_id AND wr.ownership_status IS DISTINCT FROM 'pending_confirmation'
         LEFT JOIN users creator ON creator.id=wr.created_by_user_id
         LEFT JOIN auxiliary_work_records linked_aux ON wr.source_type='auxiliary_work' AND wr.source_record_id=linked_aux.id
         WHERE wr.deleted_at IS NULL
           AND {work_time}>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND {work_time}<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id = ?3){division_scope}
         UNION ALL
         SELECT awr.recorded_at, 'auxiliary_record', awr.id,
                COALESCE(NULLIF(awr.detection_division_name_snapshot,''),d.name,'历史未归属部门'),
                '', '', '', awr.auxiliary_work_name_snapshot, '辅助工作', awr.quantity,
                awr.user_name_snapshot, COALESCE(u.employee_no,''), NULL, '', NULL, awr.coefficient_snapshot,
                COALESCE(creator.username,''), COALESCE(creator.employee_no,'')
         FROM auxiliary_work_records awr
         LEFT JOIN users u ON u.id=awr.user_id
         LEFT JOIN users creator ON creator.id=awr.created_by
         LEFT JOIN divisions d ON d.id=awr.detection_division_id
         WHERE awr.deleted_at IS NULL
           AND awr.recorded_at>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND awr.recorded_at<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR awr.user_id=?3){auxiliary_scope}
         ) SELECT to_char(business_time,'YYYY-MM-DD HH24:MI:SS'),
                  detection_department, sending_department, lab_name, project_name, method_name, method_types,
                  quantity, user_name, employee_no, high_item, instrument, multiplier, coefficient, quantity*coefficient,
                  created_by_name, created_by_employee_no
           FROM person_records ORDER BY business_time DESC, origin, id DESC
           LIMIT NULLIF(current_setting('workload.export_row_limit',true),'')::BIGINT
           OFFSET NULLIF(current_setting('workload.export_row_offset',true),'')::BIGINT", high_item = record_high_item_sql("wr", true));

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(AnalysisPersonRecordRow {
                recorded_at: row.get(0)?,
                detection_department: row.get(1)?,
                sending_department: row.get(2)?,
                lab: row.get(3)?,
                project: row.get(4)?,
                method: row.get(5).unwrap_or_default(),
                method_type: row.get(6)?,
                quantity: row.get(7)?,
                user_name: row.get(8)?,
                employee_no: row.get(9)?,
                high_item: row.get(10)?,
                instrument: row.get(11)?,
                multiplier: row.get(12)?,
                coefficient: row.get(13)?,
                workload: row.get(14)?,
                created_by_name: row.get(15)?,
                created_by_employee_no: row.get(16)?,
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ========== Sheet 6: 人员汇总表 ==========

pub fn query_sheet6_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<PersonSummaryRow>> {
    let end_closed = end_of_day_bound(end);
    let division_scope = division_scope_sql_on_conn(conn, allowed_division_ids)?;
    let auxiliary_record = legacy_auxiliary_record_sql("wr");
    let method_type = method_type_snapshot_sql("wr");
    let high_items = analysis_high_items_sql();

    let sql = format!(
        "SELECT COALESCE((SELECT username FROM users WHERE id=wr.subject_user_id), '历史未绑定：' || MAX(wr.user_name)),
                CASE WHEN bool_or(wr.ownership_status IS DISTINCT FROM 'pending_confirmation') THEN COALESCE((SELECT employee_no FROM users WHERE id=wr.subject_user_id), '') ELSE '' END,
                string_agg(DISTINCT CASE WHEN {auxiliary_record} THEN '' ELSE COALESCE(NULLIF(wr.instrument_code_snapshot,''), i.code, '未绑定仪器') END, ', ') AS instrument_name,
                CASE WHEN {auxiliary_record} THEN '辅助工作' ELSE {method_type} END AS method_type,
                COALESCE(mapped_item.name, NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未知方法') || COALESCE(' · 子步骤：' || step.name_snapshot || CASE WHEN step.rework THEN '（返工）' ELSE '' END, '') AS method_name,
                COALESCE(wr.coefficient_snapshot, m.coefficient, 1.0) AS coefficient,
                SUM(wr.quantity)::BIGINT AS total_qty,
                SUM(wr.quantity * COALESCE(wr.coefficient_snapshot, m.coefficient, 1.0))::DOUBLE PRECISION AS total_workload,
                wr.subject_user_id, {high_items}
         FROM work_records wr
         LEFT JOIN LATERAL (
           SELECT ds.name_snapshot, swe.rework FROM step_work_entries swe
           JOIN detection_steps ds ON ds.id=swe.step_id WHERE swe.work_record_id=wr.id
         ) step ON TRUE
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         LEFT JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN instruments i ON i.id = COALESCE(wr.instrument_id_snapshot, m.instrument_id)
         LEFT JOIN legacy_auxiliary_links legacy_aux ON legacy_aux.source_table='work_records' AND legacy_aux.source_record_id=wr.id AND legacy_aux.revoked_at IS NULL
         LEFT JOIN auxiliary_work_items mapped_item ON mapped_item.id=legacy_aux.auxiliary_work_item_id
         WHERE wr.deleted_at IS NULL
           AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id = ?3){division_scope}
         GROUP BY wr.subject_user_id, CASE WHEN wr.subject_user_id IS NULL THEN wr.user_name END,
                  CASE WHEN {auxiliary_record} THEN '辅助工作' ELSE {method_type} END,
                  COALESCE(mapped_item.name, NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), m.name, '未知方法') || COALESCE(' · 子步骤：' || step.name_snapshot || CASE WHEN step.rework THEN '（返工）' ELSE '' END, ''),
                  COALESCE(wr.coefficient_snapshot, m.coefficient, 1.0),
                  legacy_aux.auxiliary_work_item_id
         ORDER BY 1, method_type, method_name, coefficient"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(PersonSummaryRow {
                user_id: row.get(8)?,
                user_name: row.get(0)?,
                employee_no: row.get(1)?,
                project: String::new(),
                instrument: row.get(2)?,
                method_type: row.get(3)?,
                method: row.get(4)?,
                coefficient: row.get::<_, f64>(5).unwrap_or(1.0),
                multiplier: 1.0,
                quantity: row.get(6)?,
                workload: row.get::<_, f64>(7).unwrap_or(0.0),
                high_item: row.get(9)?,
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    let auxiliary_scope = auxiliary_scope_sql("awr", allowed_division_ids, None);
    let auxiliary_sql = format!(
        "SELECT COALESCE((SELECT username FROM users WHERE id=awr.user_id), '历史未绑定：' || MAX(awr.user_name_snapshot)), COALESCE((SELECT employee_no FROM users WHERE id=awr.user_id), ''), awr.auxiliary_work_name_snapshot, awr.coefficient_snapshot, SUM(awr.quantity)::BIGINT, SUM(awr.quantity * awr.coefficient_snapshot)::DOUBLE PRECISION, awr.user_id FROM auxiliary_work_records awr WHERE awr.deleted_at IS NULL AND awr.recorded_at >= CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ) AND awr.recorded_at <= CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ) AND (CAST(?3 AS BIGINT) IS NULL OR awr.user_id = CAST(?3 AS BIGINT)){auxiliary_scope} GROUP BY awr.user_id, CASE WHEN awr.user_id IS NULL THEN awr.user_name_snapshot END, awr.auxiliary_work_name_snapshot, awr.coefficient_snapshot ORDER BY 1, awr.auxiliary_work_name_snapshot"
    );
    let mut auxiliary = conn.prepare(&auxiliary_sql)?;
    let auxiliary_rows = auxiliary.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(PersonSummaryRow {
                user_id: row.get(6)?,
                user_name: row.get(0)?,
                employee_no: row.get(1)?,
                project: String::new(),
                instrument: String::new(),
                method_type: "辅助工作".into(),
                method: row.get(2)?,
                coefficient: row.get::<_, f64>(3).unwrap_or(1.0),
                multiplier: 1.0,
                quantity: row.get(4)?,
                workload: row.get::<_, f64>(5).unwrap_or(0.0),
                high_item: None,
            })
        },
    )?;
    result.extend(auxiliary_rows.collect::<std::result::Result<Vec<_>, _>>()?);
    result.sort_by(|a, b| {
        a.user_name
            .cmp(&b.user_name)
            .then(a.user_id.cmp(&b.user_id))
            .then(a.method_type.cmp(&b.method_type))
            .then(a.method.cmp(&b.method))
    });
    Ok(result)
}

/// 查询人员工作量汇总（检测类型逐行）。
/// 系数优先取记录快照，保证历史工作量不受后续主数据修改影响。
pub fn query_person_type_workload_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<PersonTypeWorkloadRow>> {
    let end_closed = end_of_day_bound(end);
    let division_scope = division_scope_sql_on_conn(conn, allowed_division_ids)?;
    let auxiliary_record = legacy_auxiliary_record_sql("wr");
    let method_type = method_type_snapshot_sql("wr");
    let high_items = analysis_high_items_sql();
    let sql = format!(
        "SELECT COALESCE((SELECT username FROM users WHERE id=wr.subject_user_id), '历史未绑定：' || MAX(wr.user_name)),
                CASE WHEN bool_or(wr.ownership_status IS DISTINCT FROM 'pending_confirmation') THEN COALESCE((SELECT employee_no FROM users WHERE id=wr.subject_user_id), '') ELSE '' END,
                CASE WHEN {auxiliary_record} THEN '辅助工作' ELSE {method_type} END AS method_type,
                COALESCE(wr.coefficient_snapshot, m.coefficient, 1.0) AS coefficient,
                SUM(wr.quantity)::BIGINT AS total_qty,
                SUM(wr.quantity * COALESCE(wr.coefficient_snapshot, m.coefficient, 1.0))::DOUBLE PRECISION AS total_workload,
                wr.subject_user_id, {high_items}
         FROM work_records wr
         LEFT JOIN projects p ON p.id=wr.project_id
         LEFT JOIN methods m ON m.id = wr.method_id
         WHERE wr.deleted_at IS NULL
           AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id = ?3){division_scope}
         GROUP BY wr.subject_user_id, CASE WHEN wr.subject_user_id IS NULL THEN wr.user_name END,
                  CASE WHEN {auxiliary_record} THEN '辅助工作' ELSE {method_type} END,
                  COALESCE(wr.coefficient_snapshot, m.coefficient, 1.0)
         ORDER BY 1, method_type, coefficient"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(PersonTypeWorkloadRow {
                user_id: row.get(6)?,
                user_name: row.get(0)?,
                employee_no: row.get(1)?,
                method_type: row.get(2)?,
                coefficient: row.get::<_, f64>(3).unwrap_or(1.0),
                quantity: row.get(4)?,
                workload: row.get::<_, f64>(5).unwrap_or(0.0),
                high_item: row.get(7)?,
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    let auxiliary_scope = auxiliary_scope_sql("awr", allowed_division_ids, None);
    let auxiliary_sql = format!(
        "SELECT COALESCE((SELECT username FROM users WHERE id=awr.user_id), '历史未绑定：' || MAX(awr.user_name_snapshot)), COALESCE((SELECT employee_no FROM users WHERE id=awr.user_id), ''), awr.coefficient_snapshot, SUM(awr.quantity)::BIGINT, SUM(awr.quantity * awr.coefficient_snapshot)::DOUBLE PRECISION, awr.user_id FROM auxiliary_work_records awr WHERE awr.deleted_at IS NULL AND awr.recorded_at >= CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ) AND awr.recorded_at <= CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ) AND (CAST(?3 AS BIGINT) IS NULL OR awr.user_id = CAST(?3 AS BIGINT)){auxiliary_scope} GROUP BY awr.user_id, CASE WHEN awr.user_id IS NULL THEN awr.user_name_snapshot END, awr.coefficient_snapshot ORDER BY 1"
    );
    let mut auxiliary = conn.prepare(&auxiliary_sql)?;
    let auxiliary_rows = auxiliary.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(PersonTypeWorkloadRow {
                user_id: row.get(5)?,
                user_name: row.get(0)?,
                employee_no: row.get(1)?,
                method_type: "辅助工作".into(),
                coefficient: row.get::<_, f64>(2).unwrap_or(1.0),
                quantity: row.get(3)?,
                workload: row.get::<_, f64>(4).unwrap_or(0.0),
                high_item: None,
            })
        },
    )?;
    result.extend(auxiliary_rows.collect::<std::result::Result<Vec<_>, _>>()?);
    result.sort_by(|a, b| {
        a.user_name
            .cmp(&b.user_name)
            .then(a.user_id.cmp(&b.user_id))
            .then(a.method_type.cmp(&b.method_type))
    });
    Ok(result)
}

/// 查询辅助工作明细。辅助工作记录优先使用写入时保存的系数快照，
/// 仅对历史缺失快照的记录回退到方法当前系数，再回退到 1.0。
pub fn query_auxiliary_work_details(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<AuxiliaryWorkRow>> {
    let end_closed = end_of_day_bound(end);
    let auxiliary_scope = auxiliary_scope_sql("awr", allowed_division_ids, None);
    let sql = format!(
        "SELECT COALESCE((SELECT username FROM users WHERE id=awr.user_id), '历史未绑定：' || MAX(awr.user_name_snapshot)),
                COALESCE((SELECT employee_no FROM users WHERE id=awr.user_id), ''),
                '' AS project_name,
                awr.auxiliary_work_name_snapshot,
                awr.coefficient_snapshot,
                SUM(awr.quantity)::BIGINT,
                SUM(awr.quantity * awr.coefficient_snapshot)::DOUBLE PRECISION,
                COALESCE(NULLIF(awr.area_name_snapshot,''),'未分区'), awr.user_id
         FROM auxiliary_work_records awr
         WHERE awr.deleted_at IS NULL
           AND awr.recorded_at >= CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND awr.recorded_at <= CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (CAST(?3 AS BIGINT) IS NULL OR awr.user_id = CAST(?3 AS BIGINT)){auxiliary_scope}
         GROUP BY awr.user_id, CASE WHEN awr.user_id IS NULL THEN awr.user_name_snapshot END, awr.auxiliary_work_name_snapshot, awr.coefficient_snapshot, COALESCE(NULLIF(awr.area_name_snapshot,''),'未分区')
         ORDER BY 1, 2, 3"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(AuxiliaryWorkRow {
                user_id: row.get(8)?,
                user_name: row.get(0)?,
                employee_no: row.get(1)?,
                project: row.get(2)?,
                auxiliary_method: row.get(3)?,
                area_name: row.get(7)?,
                coefficient: row.get::<_, f64>(4).unwrap_or(1.0),
                quantity: row.get(5)?,
                workload: row.get::<_, f64>(6).unwrap_or(0.0),
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    let division_scope = division_scope_sql_on_conn(conn, allowed_division_ids)?;
    let auxiliary_record = legacy_auxiliary_record_sql("wr");
    let legacy_sql = format!(
        "SELECT COALESCE((SELECT username FROM users WHERE id=wr.subject_user_id), '历史未绑定：' || MAX(wr.user_name)),
                CASE WHEN bool_or(wr.ownership_status IS DISTINCT FROM 'pending_confirmation') THEN COALESCE((SELECT employee_no FROM users WHERE id=wr.subject_user_id), '') ELSE '' END, '' AS project_name,
                COALESCE(mapped_item.name, NULLIF(wr.method_name_snapshot,''), '辅助工作'),
                COALESCE(wr.coefficient_snapshot, 1.0), SUM(wr.quantity)::BIGINT,
                SUM(wr.quantity * COALESCE(wr.coefficient_snapshot, 1.0))::DOUBLE PRECISION,
                CASE WHEN legacy_aux.id IS NOT NULL THEN COALESCE(NULLIF(legacy_aux.area_name_snapshot,''),'未分区')
                  ELSE COALESCE(NULLIF(linked_aux.area_name_snapshot,''),'未分区') END, wr.subject_user_id
         FROM work_records wr LEFT JOIN auxiliary_work_records linked_aux ON wr.source_type='auxiliary_work' AND wr.source_record_id=linked_aux.id
         LEFT JOIN legacy_auxiliary_links legacy_aux ON legacy_aux.source_table='work_records' AND legacy_aux.source_record_id=wr.id AND legacy_aux.revoked_at IS NULL
         LEFT JOIN auxiliary_work_items mapped_item ON mapped_item.id=legacy_aux.auxiliary_work_item_id
         WHERE wr.deleted_at IS NULL AND {auxiliary_record}
           AND wr.recorded_at_tz >= CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND wr.recorded_at_tz <= CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (CAST(?3 AS BIGINT) IS NULL OR wr.subject_user_id = CAST(?3 AS BIGINT)){division_scope}
         GROUP BY wr.subject_user_id, CASE WHEN wr.subject_user_id IS NULL THEN wr.user_name END,
           COALESCE(mapped_item.name, NULLIF(wr.method_name_snapshot,''), '辅助工作'), legacy_aux.auxiliary_work_item_id, wr.coefficient_snapshot,
           CASE WHEN legacy_aux.id IS NOT NULL THEN COALESCE(NULLIF(legacy_aux.area_name_snapshot,''),'未分区')
             ELSE COALESCE(NULLIF(linked_aux.area_name_snapshot,''),'未分区') END
         ORDER BY 1, 3"
    );
    let mut legacy = conn.prepare(&legacy_sql)?;
    let legacy_rows = legacy.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(AuxiliaryWorkRow {
                user_id: row.get(8)?,
                user_name: row.get(0)?,
                employee_no: row.get(1)?,
                project: row.get(2)?,
                auxiliary_method: row.get(3)?,
                area_name: row.get(7)?,
                coefficient: row.get::<_, f64>(4).unwrap_or(1.0),
                quantity: row.get(5)?,
                workload: row.get::<_, f64>(6).unwrap_or(0.0),
            })
        },
    )?;
    result.extend(legacy_rows.collect::<std::result::Result<Vec<_>, _>>()?);
    result.sort_by(|a, b| {
        a.user_name
            .cmp(&b.user_name)
            .then(a.user_id.cmp(&b.user_id))
            .then(a.auxiliary_method.cmp(&b.auxiliary_method))
            .then(a.area_name.cmp(&b.area_name))
    });
    Ok(result)
}

// ========= Sheet 7: 实验室总表 ==========

pub(super) fn query_sheet7_data_with_steps(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
    step_charges: &[StepChargeRow],
) -> Result<Vec<LabTotalRow>> {
    let end_closed = end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let division_scope = detection_scope_sql_on_conn(conn, allowed_division_ids)?;
    let high_items = detection_high_items_sql();
    let source = normal_charge_source(&division_scope, true);
    let sql = format!(
        "SELECT COALESCE(pg.name, '未知') AS lab_name,
                p.name AS project_name,
                COALESCE(mt.name, '未分类') AS method_type,
                {NORMAL_CHARGE_MULTIPLIER},
                {NORMAL_CHARGE_PRICE},
                SUM(wr.quantity)::BIGINT AS total_qty, {high_items}
         {source}
         GROUP BY pg.id, pg.name, p.id, mt.name, m.amount, wr.unit_price_snapshot, m.multiplier, wr.multiplier
         ORDER BY lab_name, p.name, mt.name"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(LabTotalRow {
                lab: row.get(0)?,
                project: row.get(1)?,
                method_type: row.get(2)?,
                multiplier: row.get::<_, f64>(3).unwrap_or(1.0),
                unit_price: row.get::<_, f64>(4).unwrap_or(0.0),
                quantity: row.get(5)?,
                high_item: row.get(6)?,
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    result.extend(step_charges.iter().map(|row| LabTotalRow {
        lab: row.lab.clone(),
        project: row.project.clone(),
        method_type: row.method_type.clone(),
        multiplier: row.multiplier,
        quantity: row.quantity,
        unit_price: row.unit_price,
        high_item: row.high_item.clone(),
    }));
    Ok(result)
}

pub fn query_sheet7_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<LabTotalRow>> {
    let steps = step_charge_rows(conn, start, end, subject_user_id, allowed_division_ids)?;
    query_sheet7_data_with_steps(
        conn,
        start,
        end,
        subject_user_id,
        allowed_division_ids,
        &steps,
    )
}

// ========== Sheet 8: 项目总表 ==========

pub(super) fn query_sheet8_data_with_steps(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
    step_charges: &[StepChargeRow],
) -> Result<Vec<ProjectTotalRow>> {
    let end_closed = end_of_day_bound(end);

    let division_scope = detection_scope_sql_on_conn(conn, allowed_division_ids)?;
    let high_items = detection_high_items_sql();
    let source = normal_charge_source(&division_scope, true);
    let sql = format!(
        "SELECT p.name AS project_name,
                COALESCE(mt.name, '未分类') AS method_type,
                {NORMAL_CHARGE_MULTIPLIER},
                {NORMAL_CHARGE_PRICE},
                SUM(wr.quantity)::BIGINT AS total_qty, {high_items}
         {source}
         GROUP BY p.id, mt.name, m.amount, wr.unit_price_snapshot, m.multiplier, wr.multiplier
         ORDER BY p.name, mt.name"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(ProjectTotalRow {
                project: row.get(0)?,
                method_type: row.get(1)?,
                multiplier: row.get::<_, f64>(2).unwrap_or(1.0),
                unit_price: row.get::<_, f64>(3).unwrap_or(0.0),
                quantity: row.get(4)?,
                high_item: row.get(5)?,
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    result.extend(step_charges.iter().map(|row| ProjectTotalRow {
        project: row.project.clone(),
        method_type: row.method_type.clone(),
        multiplier: row.multiplier,
        quantity: row.quantity,
        unit_price: row.unit_price,
        high_item: row.high_item.clone(),
    }));
    Ok(result)
}

pub fn query_sheet8_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<ProjectTotalRow>> {
    let steps = step_charge_rows(conn, start, end, subject_user_id, allowed_division_ids)?;
    query_sheet8_data_with_steps(
        conn,
        start,
        end,
        subject_user_id,
        allowed_division_ids,
        &steps,
    )
}

// ========== Sheet 9: 仪器汇总表 ==========

pub fn query_sheet9_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<InstrumentSummaryRow>> {
    let end_closed = end_of_day_bound(end);

    let division_scope = detection_scope_sql_on_conn(conn, allowed_division_ids)?;
    let high_items = detection_high_items_sql();
    let sql = format!(
        "SELECT COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'),
                SUM(wr.detection_quantity_cached)::BIGINT AS total_qty,
                COALESCE(NULLIF(wr.instrument_type_snapshot,''), '其他'), {high_items}
         FROM work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         WHERE wr.deleted_at IS NULL
           AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id = ?3){division_scope}
         GROUP BY COALESCE(CAST(wr.instrument_id_snapshot AS TEXT), 'legacy:' || COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定')),
                  COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'),
                  COALESCE(NULLIF(wr.instrument_type_snapshot,''), '其他')
          HAVING SUM(wr.detection_quantity_cached) > 0
         ORDER BY total_qty DESC");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(InstrumentSummaryRow {
                instrument: row.get(0)?,
                quantity: row.get(1)?,
                instrument_type: row.get(2)?,
                multiplier: 1.0,
                high_item: row.get(3)?,
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ========== Sheet 10: 理化汇总表 ==========

pub fn query_sheet10_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<PhysChemRow>> {
    let end_closed = end_of_day_bound(end);

    let division_scope = detection_scope_sql_on_conn(conn, allowed_division_ids)?;
    let high_items = detection_high_items_sql();
    let sql = format!(
        "SELECT m.name || CASE WHEN COALESCE(wr.instrument_code_snapshot,'')='' THEN '' ELSE ' [' || wr.instrument_code_snapshot || ']' END AS method_name,
                SUM(wr.detection_quantity_cached)::BIGINT AS total_qty, {high_items}
         FROM work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN method_type_links mtl ON m.id = mtl.method_id
         LEFT JOIN method_types mt ON mtl.method_type_id = mt.id
         WHERE wr.deleted_at IS NULL
           AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id = ?3){division_scope}
           AND mt.name = '理化'
         GROUP BY wr.method_id, wr.instrument_id_snapshot, m.name, wr.instrument_code_snapshot
          HAVING SUM(wr.detection_quantity_cached) > 0
         ORDER BY total_qty DESC");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(PhysChemRow {
                method: row.get(0).unwrap_or_default(),
                quantity: row.get(1)?,
                multiplier: 1.0,
                high_item: row.get(2)?,
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

/// 类型汇总行（Sheet 11）
#[derive(Debug, Clone, serde::Serialize)]
pub struct TypeSummaryRow {
    pub method_type: String,
    pub quantity: i64,
    pub unit_price: f64,
    pub multiplier: f64,
    pub high_item: Option<String>,
}

// ========== Sheet 11: 类型汇总表 ==========

pub fn query_sheet11_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
) -> Result<Vec<TypeSummaryRow>> {
    let end_closed = end_of_day_bound(end);
    let auxiliary_record = legacy_auxiliary_record_sql("wr");
    let high_items = high_items_sql(&record_high_item_sql("wr", true));

    let sql = format!(
        "SELECT COALESCE(mt.name, '其他') AS method_type,
                SUM(wr.detection_quantity_cached)::BIGINT AS total_qty,
                m.amount, {high_items}
         FROM work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN method_type_links mtl ON m.id = mtl.method_id
         LEFT JOIN method_types mt ON mtl.method_type_id = mt.id
         WHERE wr.deleted_at IS NULL
           AND wr.recorded_at_tz>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ)
           AND wr.recorded_at_tz<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
           AND (?3 IS NULL OR wr.subject_user_id = ?3) AND NOT {auxiliary_record}
         GROUP BY mt.name, m.amount
         ORDER BY method_type, m.amount"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id],
        |row| {
            Ok(TypeSummaryRow {
                method_type: row.get(0)?,
                quantity: row.get(1)?,
                unit_price: row.get::<_, f64>(2).unwrap_or(0.0),
                multiplier: 1.0,
                high_item: row.get(3)?,
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

#[cfg(test)]
mod identity_tests {
    use super::*;

    #[test]
    fn mapped_auxiliary_exports_preserve_snapshots_without_multitype_expansion() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for table in [
            "users",
            "work_records",
            "auxiliary_work_records",
            "projects",
            "project_groups",
            "methods",
            "method_types",
            "method_type_links",
            "instruments",
            "auxiliary_work_items",
            "legacy_auxiliary_links",
            "step_work_entries",
            "detection_steps",
        ] {
            tx.execute_batch(&format!(
                "CREATE TEMP TABLE {table} ON COMMIT DROP AS SELECT * FROM {table} WITH NO DATA"
            ))
            .unwrap();
        }
        tx.execute_batch(
            "ALTER TABLE projects ADD PRIMARY KEY(id);
             ALTER TABLE project_groups ADD PRIMARY KEY(id);
             INSERT INTO users(id,username,employee_no) VALUES(99001,'export-owner','0017'),(99002,'operator-account','0093');
             INSERT INTO projects(id,name) VALUES(99010,'ordinary-project');
             INSERT INTO project_groups(id,name,division_id) VALUES(99020,'original-lab',99030);
             INSERT INTO methods(id,name,coefficient) VALUES(99040,'original-method',99);
             INSERT INTO method_types(id,name) VALUES(99050,'液相'),(99051,'气相');
             INSERT INTO method_type_links(method_id,method_type_id) VALUES(99040,99050),(99040,99051);
             INSERT INTO auxiliary_work_items(id,name,coefficient) VALUES(99060,'configured-helper',999);
             INSERT INTO work_records(id,project_id,group_id,method_id,subject_user_id,user_name,quantity,coefficient_snapshot,recorded_at,detection_division_id,instrument_type_snapshot,method_name_snapshot)
               VALUES(99070,99010,99020,99040,99001,'old-owner',2,3,'2035-01-02T12:00:00',99030,'液相','ordinary-method'),
                     (99071,99010,99020,99040,99001,'old-owner',4,2,'2035-01-02T13:00:00',99030,'辅助工作','old-helper');
             UPDATE work_records SET created_by_user_id=99002,created_by_username_snapshot='old-operator';
             INSERT INTO detection_steps(id,name_snapshot) VALUES(99100,'历史前处理');
             INSERT INTO step_work_entries(work_record_id,step_id,rework) VALUES(99070,99100,TRUE);
             INSERT INTO auxiliary_work_records(id,user_id,user_name_snapshot,auxiliary_work_name_snapshot,auxiliary_work_item_id,coefficient_snapshot,quantity,recorded_at,detection_division_id)
               VALUES(99080,99001,'old-owner','configured-helper',99060,2,3,'2035-01-02T14:00:00',99030);
             INSERT INTO legacy_auxiliary_links(id,source_table,source_record_id,auxiliary_work_item_id,area_name_snapshot,category_snapshot)
               VALUES(1,'work_records',99071,99060,'associated-area','associated-category');
             UPDATE work_records SET recorded_at_ts=labflow_rd_timestamp_or_null(recorded_at),recorded_at_tz=labflow_try_timestamptz(recorded_at),auth_division_id=COALESCE(detection_division_id,execution_division_id,division_id),detection_quantity_cached=quantity,ownership_status=COALESCE(ownership_status,'confirmed');"
        ).unwrap();
        configure_dimension_filters(&tx, None, None, None, false, None).unwrap();
        let people = query_sheet6_data(&tx, "2035-01-01", "2035-01-03", Some(99001), None).unwrap();
        assert_eq!(people.iter().map(|row| row.quantity).sum::<i64>(), 9);
        assert_eq!(people.iter().map(|row| row.workload).sum::<f64>(), 20.0);
        assert!(people
            .iter()
            .all(|row| row.user_id == Some(99001) && row.employee_no == "0017"));
        assert!(people.iter().any(|row| row.method
            == "ordinary-method · 子步骤：历史前处理（返工）"
            && row.workload == 6.0));
        assert!(people
            .iter()
            .filter(|row| row.method_type == "辅助工作")
            .all(|row| row.instrument.is_empty()));
        let types =
            query_person_type_workload_data(&tx, "2035-01-01", "2035-01-03", Some(99001), None)
                .unwrap();
        assert_eq!(types.iter().map(|row| row.quantity).sum::<i64>(), 9);
        assert_eq!(types.iter().map(|row| row.workload).sum::<f64>(), 20.0);
        assert!(types.iter().all(|row| row.employee_no == "0017"));
        let auxiliary =
            query_auxiliary_work_details(&tx, "2035-01-01", "2035-01-03", Some(99001), None)
                .unwrap();
        let mapped = auxiliary
            .iter()
            .find(|row| row.area_name == "associated-area")
            .unwrap();
        assert_eq!(
            (
                mapped.auxiliary_method.as_str(),
                mapped.quantity,
                mapped.coefficient,
                mapped.workload
            ),
            ("configured-helper", 4, 2.0, 8.0)
        );
        let original =
            query_sheet5_data(&tx, "2035-01-01", "2035-01-03", Some(99001), None).unwrap();
        assert!(original
            .iter()
            .any(|row| row.method == "ordinary-method · 子步骤：历史前处理（返工）"));
        assert!(original
            .iter()
            .any(|row| row.method == "old-helper" && row.project.is_empty() && row.lab.is_empty()));
        assert_eq!(original.len(), 3);
        assert_eq!(original[0].method, "configured-helper");
        assert_eq!(original[0].user_name, "old-owner");
        assert_eq!(original[0].employee_no, "0017");
        assert_eq!(original[2].created_by_name, "old-operator");
        assert_eq!(original[2].created_by_employee_no, "0093");
        assert_eq!(original[0].multiplier, None);
        assert_eq!(original[0].coefficient, Some(2.0));
        assert_eq!(original[0].workload, Some(6.0));
        assert_eq!(original[0].recorded_at, "2035-01-02 14:00:00");
        tx.execute_batch(
            "UPDATE work_records SET lab_name_snapshot='historical-lab, second-lab',
             project_name_snapshot='historical-project', instrument_code_snapshot='LC-11',
             multiplier=0, high_item_snapshot='A2' WHERE id=99070;
             INSERT INTO auxiliary_work_records(id,user_id,user_name_snapshot,auxiliary_work_name_snapshot,coefficient_snapshot,quantity,recorded_at,detection_division_id)
             VALUES(99081,99001,'old-owner','mirror',9,9,'2035-01-02T15:00:00',99030),
                   (99082,99001,'old-owner','other department',9,9,'2035-01-02T16:00:00',99031);
             UPDATE work_records SET source_type='auxiliary_work',source_record_id=99081 WHERE id=99071;",
        ).unwrap();
        configure_dimension_filters(&tx, None, Some("99030"), Some("99030"), false, None).unwrap();
        let selected =
            query_sheet5_data(&tx, "2035-01-01", "2035-01-03", Some(99001), Some(&[99030]))
                .unwrap();
        assert_eq!(
            selected.iter().map(|row| row.quantity).collect::<Vec<_>>(),
            [3, 4, 2]
        );
        let detection = &selected[2];
        assert_eq!(detection.lab, "historical-lab");
        assert_eq!(detection.project, "historical-project");
        assert_eq!(detection.instrument, "LC-11");
        assert_eq!(detection.multiplier, Some(0.0));
        assert_eq!(detection.high_item.as_deref(), Some("A2"));
        use std::io::{Cursor, Read};
        let mut workbook = rust_xlsxwriter::Workbook::new();
        let fmt = super::super::export_write::Fmt::new();
        super::super::export_write::write_analysis_sheet5(
            workbook.add_worksheet(),
            &selected,
            &fmt,
            "检测人",
        )
        .unwrap();
        let mut archive =
            zip::ZipArchive::new(Cursor::new(workbook.save_to_buffer().unwrap())).unwrap();
        let mut contents = String::new();
        archive
            .by_name("xl/sharedStrings.xml")
            .unwrap()
            .read_to_string(&mut contents)
            .unwrap();
        for text in [
            "工号",
            "录入账号工号",
            "仪器",
            "单价倍率",
            "LC-11",
            "configured-helper",
            "辅助工作量",
        ] {
            assert!(contents.contains(text), "missing {text}");
        }
        contents.clear();
        archive
            .by_name("xl/worksheets/sheet1.xml")
            .unwrap()
            .read_to_string(&mut contents)
            .unwrap();
        let multiplier_cell = contents.split_once(r#"r="M5""#).unwrap().1;
        assert!(multiplier_cell
            .split_once("</c>")
            .unwrap()
            .0
            .contains("<v>0</v>"));
        assert!(!contents.contains(r#"r="M3""#));
        tx.execute_batch(
            "UPDATE work_records SET source_type='analysis', source_record_id=NULL WHERE id=99071;
            DELETE FROM auxiliary_work_records WHERE id IN (99081,99082);",
        )
        .unwrap();
        configure_dimension_filters(&tx, None, None, None, false, None).unwrap();
        tx.execute("UPDATE legacy_auxiliary_links SET revoked_at=now()", [])
            .unwrap();
        let reverted =
            query_auxiliary_work_details(&tx, "2035-01-01", "2035-01-03", Some(99001), None)
                .unwrap();
        assert!(reverted
            .iter()
            .any(|row| row.auxiliary_method == "old-helper" && row.workload == 8.0));
    }

    #[test]
    fn export_date_bound_includes_final_microsecond_and_preserves_precise_times() {
        let conn = postgres_compat::Connection::open_test_database().unwrap();
        for end in ["2091-01-31", "2091-01-31T23:59:59"] {
            let bound = end_of_day_bound(end);
            let count: i64 = conn.query_row("WITH records(recorded_at) AS (VALUES ('2091-01-31T23:59:59.500'),('2091-01-31T23:59:59.999999'),('2091-02-01T00:00:00')) SELECT COUNT(*) FROM records WHERE recorded_at<=?1",[bound],|row|row.get(0)).unwrap();
            assert_eq!(count, 2);
        }
        assert_eq!(
            end_of_day_bound("2091-01-31T12:15:00"),
            "2091-01-31T12:15:00"
        );
    }

    #[test]
    fn professional_text_filters_match_project_codes_and_method_labels_without_allocating_auxiliary(
    ) {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().expect("connection");
        crate::db::test_migrations::run(&conn).expect("migrations");
        let tx = conn.unchecked_transaction().expect("transaction");
        tx.execute_batch("CREATE TEMP TABLE users ON COMMIT DROP AS SELECT * FROM users WITH NO DATA;
            CREATE TEMP TABLE work_records ON COMMIT DROP AS SELECT * FROM work_records WITH NO DATA;
            CREATE TEMP TABLE auxiliary_work_records ON COMMIT DROP AS SELECT * FROM auxiliary_work_records WITH NO DATA;
            CREATE TEMP TABLE projects ON COMMIT DROP AS SELECT * FROM projects WITH NO DATA;
            CREATE TEMP TABLE project_groups ON COMMIT DROP AS SELECT * FROM project_groups WITH NO DATA;
            CREATE TEMP TABLE methods ON COMMIT DROP AS SELECT * FROM methods WITH NO DATA;
            CREATE TEMP TABLE method_types ON COMMIT DROP AS SELECT * FROM method_types WITH NO DATA;
            CREATE TEMP TABLE method_type_links ON COMMIT DROP AS SELECT * FROM method_type_links WITH NO DATA;
            ALTER TABLE projects ADD PRIMARY KEY(id);
            ALTER TABLE project_groups ADD PRIMARY KEY(id);
            ALTER TABLE methods ADD PRIMARY KEY(id);
            INSERT INTO users(id,username) VALUES(93001,'viewer');
            INSERT INTO projects(id,name) VALUES(93011,'P1-description'),(93012,'P2-description');
            INSERT INTO project_groups(id,name) VALUES(93021,'L1'),(93022,'L2');
            INSERT INTO methods(id,name,full_name,coefficient,amount,multiplier) VALUES(93031,'M1','M1 full',3,10,2),(93032,'M2','M2 full',3,10,2);
            INSERT INTO method_types(id,name) VALUES(93051,'理化');
            INSERT INTO method_type_links(method_id,method_type_id) VALUES(93031,93051),(93032,93051);
            INSERT INTO work_records(id,subject_user_id,user_name,quantity,coefficient_snapshot,recorded_at,detection_division_id,project_id,group_id,method_id,instrument_code_snapshot,instrument_type_snapshot,lab_name_snapshot,project_name_snapshot,method_name_snapshot)
              VALUES(1,93001,'viewer',2,3,'2035-01-02T12:00:00',93041,93011,93021,93031,'I1','','old_L1','old_P1','old_M1'),
                    (2,93001,'viewer',4,3,'2035-01-02T12:00:00',93041,93012,93022,93032,'I2','','L2','P2-description','M2'),
                    (3,93001,'viewer',5,3,'2035-01-02T12:00:00',93041,93012,93022,93032,'I2','辅助工作','L2','P2-description','M2');
            INSERT INTO auxiliary_work_records(id,user_id,user_name_snapshot,auxiliary_work_name_snapshot,coefficient_snapshot,quantity,recorded_at)
              VALUES(1,93001,'viewer','independent_helper',3,7,'2035-01-02T12:00:00');
            UPDATE work_records SET recorded_at_ts=labflow_rd_timestamp_or_null(recorded_at),recorded_at_tz=labflow_try_timestamptz(recorded_at),auth_division_id=COALESCE(detection_division_id,execution_division_id,division_id),detection_quantity_cached=quantity,ownership_status=COALESCE(ownership_status,'confirmed');").expect("fixtures");
        configure_dimension_filters(&tx, None, None, None, false, None).unwrap();
        configure_auxiliary_viewer(&tx, 93001).unwrap();
        configure_text_filters(&tx, Some("L1"), Some("P1"), Some("I1"), Some("M1 [I1]")).unwrap();
        let scoped =
            query_sheet6_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041])).unwrap();
        assert_eq!(scoped.iter().map(|row| row.quantity).sum::<i64>(), 14);
        let types =
            query_person_type_workload_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap();
        assert_eq!(types.iter().map(|row| row.workload).sum::<f64>(), 42.0);
        let auxiliary =
            query_auxiliary_work_details(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap();
        assert_eq!(auxiliary.iter().map(|row| row.quantity).sum::<i64>(), 12);
        configure_text_filters(&tx, Some("L1' OR TRUE"), None, None, None).unwrap();
        let no_detection =
            query_sheet6_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041])).unwrap();
        assert_eq!(no_detection.iter().map(|row| row.quantity).sum::<i64>(), 12);
        configure_text_filters(&tx, None, None, None, None).unwrap();
        let reset =
            query_sheet6_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041])).unwrap();
        assert_eq!(reset.iter().map(|row| row.quantity).sum::<i64>(), 18);
        let records =
            query_sheet5_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041])).unwrap();
        let auxiliary_record = records
            .iter()
            .find(|row| row.method_type == "辅助工作")
            .unwrap();
        assert!(auxiliary_record.lab.is_empty());
        assert!(auxiliary_record.project.is_empty());
        assert!(auxiliary_record.sending_department.is_empty());
        assert!(auxiliary_record.high_item.is_none());
        assert!(records
            .iter()
            .filter(|row| row.method_type != "辅助工作")
            .all(|row| !row.lab.is_empty() && !row.project.is_empty()));
        assert_eq!(
            query_sheet1_data(&tx, "2035-01-01", "2035-01-03", None, None, Some(&[93041]))
                .unwrap()
                .iter()
                .map(|row| row.5)
                .sum::<i64>(),
            6
        );
        assert_eq!(
            query_sheet2_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap()
                .iter()
                .map(|row| row.quantity)
                .sum::<i64>(),
            6
        );
        let project =
            query_sheet3_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041])).unwrap();
        assert_eq!(project.iter().map(|row| row.quantity).sum::<i64>(), 6);
        assert_eq!(
            project
                .iter()
                .map(|row| row.quantity as f64 * row.unit_price * row.multiplier)
                .sum::<f64>(),
            120.0
        );
        assert_eq!(
            query_sheet4_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap()
                .iter()
                .map(|row| row.quantity)
                .sum::<i64>(),
            6
        );
        let lab = query_sheet7_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041])).unwrap();
        assert_eq!(lab.iter().map(|row| row.quantity).sum::<i64>(), 6);
        assert_eq!(
            lab.iter()
                .map(|row| row.quantity as f64 * row.unit_price * row.multiplier)
                .sum::<f64>(),
            120.0
        );
        assert_eq!(
            query_sheet8_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap()
                .iter()
                .map(|row| row.quantity)
                .sum::<i64>(),
            6
        );
        assert_eq!(
            query_sheet9_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap()
                .iter()
                .map(|row| row.quantity)
                .sum::<i64>(),
            6
        );
        assert_eq!(
            query_sheet10_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap()
                .iter()
                .map(|row| row.quantity)
                .sum::<i64>(),
            6
        );
        assert_eq!(
            query_sheet11_data(&tx, "2035-01-01", "2035-01-03", None)
                .unwrap()
                .iter()
                .map(|row| row.quantity)
                .sum::<i64>(),
            6
        );
        assert_eq!(
            query_department_pair_summary_data(
                &tx,
                "2035-01-01",
                "2035-01-03",
                None,
                Some(&[93041])
            )
            .unwrap()
            .iter()
            .map(|row| row.total_quantity)
            .sum::<i64>(),
            6
        );
        assert_eq!(
            query_sheet5_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap()
                .iter()
                .map(|row| row.quantity)
                .sum::<i64>(),
            18
        );
        configure_dimension_filters(&tx, Some(93021), None, None, false, None).unwrap();
        let selected_lab =
            query_sheet6_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041])).unwrap();
        assert_eq!(selected_lab.iter().map(|row| row.quantity).sum::<i64>(), 14);
        configure_dimension_filters(&tx, Some(93021), None, Some("93999"), false, None).unwrap();
        let selected_sending =
            query_person_type_workload_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap();
        assert_eq!(
            selected_sending.iter().map(|row| row.quantity).sum::<i64>(),
            12
        );
        let auxiliary =
            query_auxiliary_work_details(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap();
        assert_eq!(auxiliary.iter().map(|row| row.quantity).sum::<i64>(), 12);
        configure_dimension_filters(&tx, None, Some("93041"), None, false, None).unwrap();
        let selected_department =
            query_sheet6_data(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041])).unwrap();
        assert_eq!(
            selected_department
                .iter()
                .map(|row| row.quantity)
                .sum::<i64>(),
            11
        );
        let auxiliary =
            query_auxiliary_work_details(&tx, "2035-01-01", "2035-01-03", None, Some(&[93041]))
                .unwrap();
        assert_eq!(auxiliary.iter().map(|row| row.quantity).sum::<i64>(), 5);
    }

    #[test]
    fn auxiliary_exports_enforce_department_snapshots_and_exact_source_links() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().expect("connection");
        crate::db::test_migrations::run(&conn).expect("migrations");
        let tx = conn.unchecked_transaction().expect("transaction");
        tx.execute_batch("CREATE TEMP TABLE users ON COMMIT DROP AS SELECT * FROM users WITH NO DATA;
            CREATE TEMP TABLE work_records ON COMMIT DROP AS SELECT * FROM work_records WITH NO DATA;
            CREATE TEMP TABLE auxiliary_work_records ON COMMIT DROP AS SELECT * FROM auxiliary_work_records WITH NO DATA;
            CREATE TEMP TABLE methods ON COMMIT DROP AS SELECT * FROM methods WITH NO DATA;
            CREATE TEMP TABLE method_types ON COMMIT DROP AS SELECT * FROM method_types WITH NO DATA;
            CREATE TEMP TABLE method_type_links ON COMMIT DROP AS SELECT * FROM method_type_links WITH NO DATA;
            INSERT INTO methods(id,name,coefficient) VALUES(92301,'helper_method',99);
            INSERT INTO method_types(id,name) VALUES(92302,'辅助工作');
            INSERT INTO method_type_links(method_id,method_type_id) VALUES(92301,92302);
            INSERT INTO users(id,username) VALUES(92001,'viewer'),(92002,'same_department'),(92003,'other_department');
            INSERT INTO auxiliary_work_records(id,user_id,user_name_snapshot,auxiliary_work_name_snapshot,coefficient_snapshot,quantity,recorded_at,detection_division_id)
              VALUES(1,92001,'viewer','own_history',2,3,'2035-01-02T12:00:00',NULL),
                    (2,92002,'same_department','same_department',2,2,'2035-01-02T12:00:00',92101),
                    (3,92001,'viewer','own_department',2,5,'2035-01-02T12:00:00',92101),
                    (4,92001,'viewer','other_department',2,7,'2035-01-02T12:00:00',92102),
                    (5,92003,'other_department','other_history',2,11,'2035-01-02T12:00:00',NULL),
                    (6,NULL,'unbound','unbound_history',2,13,'2035-01-02T12:00:00',NULL),
                    (7,92001,'viewer','linked_legacy',2,31,'2035-01-02T12:00:00',92101),
                    (8,92001,'viewer','deleted_history',2,14,'2035-01-02T12:00:00',NULL);
            UPDATE auxiliary_work_records SET deleted_at=CURRENT_TIMESTAMP WHERE id=8;
            INSERT INTO work_records(id,subject_user_id,user_name,quantity,coefficient_snapshot,recorded_at,instrument_type_snapshot,detection_division_id,source_type,source_record_id)
              VALUES(1,92002,'same_department',17,2,'2035-01-02T12:00:00','辅助工作',92101,NULL,NULL),
                    (2,92003,'other_department',19,2,'2035-01-02T12:00:00','辅助工作',92102,NULL,NULL),
                    (3,NULL,'unbound',23,2,'2035-01-02T12:00:00','辅助工作',NULL,NULL,NULL),
                    (4,92001,'viewer',31,2,'2035-01-02T12:00:00','',92101,'auxiliary_work',7);
            INSERT INTO work_records(id,subject_user_id,user_name,quantity,coefficient_snapshot,recorded_at,instrument_type_snapshot,detection_division_id,method_id)
              VALUES(5,92002,'same_department',37,2,'2035-01-02T12:00:00','',92101,92301);
            UPDATE work_records SET recorded_at_ts=labflow_rd_timestamp_or_null(recorded_at),recorded_at_tz=labflow_try_timestamptz(recorded_at),auth_division_id=COALESCE(detection_division_id,execution_division_id,division_id),detection_quantity_cached=quantity,ownership_status=COALESCE(ownership_status,'confirmed');").expect("fixtures");
        configure_dimension_filters(&tx, None, None, None, false, None).expect("scope");
        configure_auxiliary_viewer(&tx, 92001).expect("viewer");

        let assert_totals = |allowed: Option<&[i64]>, expected: i64| {
            let methods =
                query_sheet6_data(&tx, "2035-01-01", "2035-01-03", None, allowed).unwrap();
            let types =
                query_person_type_workload_data(&tx, "2035-01-01", "2035-01-03", None, allowed)
                    .unwrap();
            let details =
                query_auxiliary_work_details(&tx, "2035-01-01", "2035-01-03", None, allowed)
                    .unwrap();
            assert_eq!(
                methods.iter().map(|row| row.quantity).sum::<i64>(),
                expected
            );
            assert_eq!(types.iter().map(|row| row.quantity).sum::<i64>(), expected);
            assert_eq!(
                details.iter().map(|row| row.quantity).sum::<i64>(),
                expected
            );
            assert!(methods.iter().all(|row| row.method_type == "辅助工作"));
            assert!(types.iter().all(|row| row.method_type == "辅助工作"));
            assert_eq!(
                methods.iter().map(|row| row.workload).sum::<f64>(),
                (expected * 2) as f64
            );
            assert_eq!(
                types.iter().map(|row| row.workload).sum::<f64>(),
                (expected * 2) as f64
            );
            assert_eq!(
                details.iter().map(|row| row.workload).sum::<f64>(),
                (expected * 2) as f64
            );
        };
        assert_totals(Some(&[92101]), 95);
        assert_totals(Some(&[]), 3);
        assert_totals(None, 168);
        configure_dimension_filters(&tx, None, Some("92101"), None, false, None).unwrap();
        assert_totals(Some(&[92101]), 92);
        assert_totals(Some(&[]), 0);
        assert_totals(None, 92);
        configure_dimension_filters(&tx, None, None, None, false, None).unwrap();
        let own = query_auxiliary_work_details(
            &tx,
            "2035-01-01",
            "2035-01-03",
            Some(92001),
            Some(&[92101]),
        )
        .unwrap();
        assert_eq!(own.iter().map(|row| row.quantity).sum::<i64>(), 39);

        // The main row remains authoritative: deleting it removes the work;
        // restoring it counts one copy rather than reviving the mirror.
        tx.execute_batch("UPDATE work_records SET deleted_at=CURRENT_TIMESTAMP WHERE id=4")
            .unwrap();
        assert_totals(Some(&[92101]), 64);
        tx.execute_batch("UPDATE work_records SET deleted_at=NULL WHERE id=4")
            .unwrap();
        assert_totals(Some(&[92101]), 95);
    }

    #[test]
    fn personnel_exports_use_ids_and_keep_unbound_history_global_only() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().expect("connection");
        crate::db::test_migrations::run(&conn).expect("migrations");
        let tx = conn.unchecked_transaction().expect("transaction");
        tx.execute_batch("CREATE TEMP TABLE users ON COMMIT DROP AS SELECT * FROM users WITH NO DATA;
            CREATE TEMP TABLE work_records ON COMMIT DROP AS SELECT * FROM work_records WITH NO DATA;
            CREATE TEMP TABLE auxiliary_work_records ON COMMIT DROP AS SELECT * FROM auxiliary_work_records WITH NO DATA;
            INSERT INTO users(id,username) VALUES(91001,'renamed'),(91002,'original');
            INSERT INTO work_records(id,subject_user_id,user_name,quantity,coefficient_snapshot,recorded_at,instrument_type_snapshot)
              VALUES(919001,91001,'original',2,3,'2035-01-02T12:00:00','辅助工作'),
                    (919002,91001,'renamed',3,3,'2035-01-02T12:00:00','辅助工作'),
                    (919003,NULL,'original',7,3,'2035-01-02T12:00:00','辅助工作');
            INSERT INTO auxiliary_work_records(user_id,user_name_snapshot,auxiliary_work_name_snapshot,coefficient_snapshot,quantity,recorded_at)
              VALUES(91001,'original','helper',3,2,'2035-01-02T12:00:00'),
                    (91001,'renamed','helper',3,3,'2035-01-02T12:00:00'),
                    (NULL,'original','helper',3,7,'2035-01-02T12:00:00');
            UPDATE work_records SET recorded_at_ts=labflow_rd_timestamp_or_null(recorded_at),recorded_at_tz=labflow_try_timestamptz(recorded_at),auth_division_id=COALESCE(detection_division_id,execution_division_id,division_id),detection_quantity_cached=quantity,ownership_status=COALESCE(ownership_status,'confirmed');").expect("fixtures");
        configure_dimension_filters(&tx, None, None, None, false, None).expect("scope");
        assert!(
            query_sheet6_data(&tx, "2035-01-01", "2035-01-03", Some(91002), None)
                .unwrap()
                .is_empty()
        );
        assert!(query_person_type_workload_data(
            &tx,
            "2035-01-01",
            "2035-01-03",
            Some(91002),
            None
        )
        .unwrap()
        .is_empty());
        assert!(
            query_auxiliary_work_details(&tx, "2035-01-01", "2035-01-03", Some(91002), None)
                .unwrap()
                .is_empty()
        );
        let own = query_sheet6_data(&tx, "2035-01-01", "2035-01-03", Some(91001), None).unwrap();
        assert_eq!(own.len(), 2);
        assert!(own
            .iter()
            .all(|row| row.user_name == "renamed" && row.quantity == 5));
        tx.execute_batch("CREATE TEMP TABLE projects (LIKE projects INCLUDING ALL) ON COMMIT DROP;
            INSERT INTO projects(id,name,group_id) VALUES(91010,'test',91011);
            UPDATE work_records SET project_id=91010,group_id=CASE WHEN quantity=2 THEN 91011 ELSE 91012 END,
                instrument_type_snapshot=CASE WHEN quantity=2 THEN '' ELSE instrument_type_snapshot END;").unwrap();
        let lab =
            query_sheet1_data(&tx, "2035-01-01", "2035-01-03", Some(91011), None, None).unwrap();
        assert_eq!(lab.iter().map(|row| row.5).sum::<i64>(), 2);
        configure_dimension_filters(&tx, Some(91011), None, None, false, None).unwrap();
        let scoped =
            query_person_type_workload_data(&tx, "2035-01-01", "2035-01-03", Some(91001), None)
                .unwrap();
        assert_eq!(scoped.iter().map(|row| row.quantity).sum::<i64>(), 10); // 2 lab samples + 3 legacy and 5 independent auxiliary work.
        configure_dimension_filters(&tx, None, None, None, false, None).unwrap();
        let all =
            query_person_type_workload_data(&tx, "2035-01-01", "2035-01-03", None, None).unwrap();
        assert_eq!(all.iter().map(|row| row.quantity).sum::<i64>(), 24);
        assert_eq!(
            all.iter()
                .filter(|row| row.user_name == "历史未绑定：original")
                .count(),
            2
        );
    }
}
