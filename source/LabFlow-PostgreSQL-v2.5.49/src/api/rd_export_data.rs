use super::export_data::{high_items_sql, record_high_item_sql};
use crate::error::Result;
/// 导出数据查询层 - v0.3.21 版本
/// 支持 10 个 Sheet 的数据查询
/// v0.3.21 关键修复：汇总表使用 group_concat 子查询获取实验室名（拼接显示），GROUP BY 不含实验室维度
///   这样每条 (项目, 方法) 只有一行，数量不会翻倍（修复 v0.3.19/0.3.20 的 JOIN 展开问题）
use postgres_compat::Connection;

// ========== 通用数据结构 ==========

// 复用 export_data 的 Sheet 行结构类型，确保与 export_write::write_sheetN 期望的类型一致
// （rd 模块与分析检测共用同一套导出结构，仅底层查询表不同）
pub use super::export_data::{
    FlatRow, InstrumentDailyRow, InstrumentSummaryRow, LabSummaryRow, LabTotalRow, PersonRecordRow,
    PersonSummaryRow, PhysChemRow, ProjectSummaryRow, ProjectTotalRow, TypeSummaryRow,
};

// ========== 辅助函数 ==========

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

// Department scopes are calculated from role configuration. The IDs originate
// from the database, but are still rendered as integers only to keep all export
// sheets on the same parameter layout across PostgreSQL and compatibility tests.
pub(super) fn division_scope_clause(allowed_division_ids: Option<&[i64]>) -> String {
    let execution_scope = match allowed_division_ids {
        None => String::new(),
        Some([]) => " AND 1=0".to_string(),
        Some(ids) => format!(
            " AND COALESCE(wr.execution_division_id,wr.division_id,(SELECT division_id FROM project_groups WHERE id=wr.group_id)) IN ({})",
            ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",")
        ),
    };
    format!(
        "{execution_scope}
         AND (COALESCE(current_setting('workload.export_include_pending_ownership',true),'false')='true'
              OR wr.ownership_status<>'pending_confirmation')
         AND (NULLIF(current_setting('workload.export_division_id',true),'') IS NULL
              OR CAST(current_setting('workload.export_division_id',true) AS BIGINT) = 0
              OR CASE COALESCE(current_setting('workload.export_ownership_basis',true),'execution')
                   WHEN 'project' THEN wr.project_division_id
                   WHEN 'submitted' THEN wr.submitted_division_id
                   ELSE wr.execution_division_id
                 END = CAST(current_setting('workload.export_division_id',true) AS BIGINT))"
    )
}

fn apply_division_scope(sql: &str, allowed_division_ids: Option<&[i64]>) -> String {
    sql.replacen(
        "/* rd_division_scope */",
        &division_scope_clause(allowed_division_ids),
        1,
    )
}

fn rd_high_items_sql() -> String {
    high_items_sql(&record_high_item_sql("wr", false))
}

fn auxiliary_rd_record_sql(alias: &str) -> String {
    // Partial or mixed sampling does not prove that the whole submission was auxiliary work.
    format!(
        "(COALESCE({alias}.instrument_type_snapshot,'')='辅助工作' OR (
          (SELECT COALESCE(SUM(rd_aux.quantity),0) FROM work_records rd_aux
             WHERE rd_aux.source_type='rd_sample' AND rd_aux.source_record_id={alias}.id AND rd_aux.deleted_at IS NULL)={alias}.quantity
          AND {alias}.quantity>0
          AND NOT EXISTS (SELECT 1 FROM work_records rd_aux
            WHERE rd_aux.source_type='rd_sample' AND rd_aux.source_record_id={alias}.id AND rd_aux.deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM legacy_auxiliary_links rd_link WHERE rd_link.source_table='work_records'
                AND rd_link.source_record_id=rd_aux.id))))"
    )
}

fn apply_accounting_scope(sql: &str, allowed_division_ids: Option<&[i64]>) -> String {
    sql.replacen(
        "/* rd_division_scope */",
        &format!(
            "{} AND NOT {}",
            division_scope_clause(allowed_division_ids),
            auxiliary_rd_record_sql("wr")
        ),
        1,
    )
}

// Completed charges use the frozen price and the source's existing authorization scope.
fn rd_step_charges(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<(ProjectSummaryRow, String)>> {
    let frozen_high_item = record_high_item_sql("frozen", false);
    let source_high_item = record_high_item_sql("wr", false);
    let sql = apply_accounting_scope(&format!("SELECT p.name,COALESCE(pg.name,'未知'),COALESCE(NULLIF(frozen.instrument_code_snapshot,''),'未绑定'),COALESCE(NULLIF(frozen.method_name_snapshot,''),m.name,''),c.multiplier,c.quantity::BIGINT,c.unit_price,COALESCE(NULLIF(frozen.detection_type_snapshot,''),'未分类'),COALESCE({frozen_high_item},{source_high_item})
        FROM step_detection_charges c JOIN step_detections d ON d.id=c.detection_id
        JOIN rd_work_records wr ON d.source_type='rd_sample' AND wr.id=d.source_record_id
        JOIN LATERAL jsonb_populate_record(NULL::work_records,d.accounting_scope) frozen ON d.accounting_scope IS NOT NULL
        JOIN projects p ON p.id=d.project_id LEFT JOIN project_groups pg ON pg.id=d.group_id LEFT JOIN methods m ON m.id=d.method_id
        WHERE c.voided_at IS NULL AND wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
        AND c.charged_at>=CAST(CAST(?1 AS TEXT) AS TIMESTAMPTZ) AND c.charged_at<=CAST(CAST(?2 AS TEXT) AS TIMESTAMPTZ)
        AND (?3 IS NULL OR d.group_id=?3)
        AND (?4 IS NULL OR wr.subject_user_id=?4) /* rd_division_scope */"), allowed_division_ids);
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![
            start,
            super::export_data::end_of_day_bound(end),
            scope_group_id,
            subject_user_id
        ],
        |row| {
            Ok((
                ProjectSummaryRow {
                    project: row.get(0)?,
                    lab: row.get(1)?,
                    instrument: row.get(2)?,
                    method: row.get(3)?,
                    multiplier: row.get(4)?,
                    quantity: row.get(5)?,
                    unit_price: row.get(6)?,
                    high_item: row.get(8)?,
                },
                row.get(7)?,
            ))
        },
    )?;
    Ok(rows.collect::<postgres_compat::Result<Vec<_>>>()?)
}

// ========== Sheet 1: 各实验室项目方法对应表 ==========

pub fn query_sheet1_data(
    conn: &Connection,
    start: &str,
    end: &str,
    group_id: Option<i64>,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<FlatRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let high_items = rd_high_items_sql();
    let mut sql = format!(
        "SELECT COALESCE(pg.name, '未知') as lab_name,
                p.name, COALESCE(m.full_name, m.name), m.name, m.coefficient,
                SUM(wr.quantity)::BIGINT,
                COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'),
                COALESCE((SELECT mt.name
                          FROM method_type_links mtl
                          JOIN method_types mt ON mt.id=mtl.method_type_id
                          WHERE mtl.method_id=wr.method_id AND mt.deleted_at IS NULL
                          ORDER BY mt.sort_order, mt.id
                          LIMIT 1), '未分类'), {high_items}
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)",
    );

    let params: Vec<Box<dyn postgres_compat::types::ToSql>> = vec![
        Box::new(start.to_string()),
        Box::new(end_closed),
        Box::new(subject_user_id),
        Box::new(scope_group_id),
    ];

    if let Some(gid) = group_id {
        sql.push_str(&format!(" AND wr.group_id = {}", gid));
    }
    sql.push_str(&division_scope_clause(allowed_division_ids));
    sql.push_str(&format!(" AND NOT {}", auxiliary_rd_record_sql("wr")));

    sql.push_str(" GROUP BY pg.id, pg.name, p.id, m.id, wr.method_id, wr.instrument_code_snapshot ORDER BY lab_name, p.name, m.name");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
        |row| {
            let lab: String = row.get(0)?;
            let project: String = row.get(1)?;
            let _full_name: String = row.get(2).unwrap_or_default();
            let method: String = row.get(3).unwrap_or_default();
            let coefficient: f64 = row.get(4).unwrap_or(1.0);
            let quantity: i64 = row.get(5)?;

            let project_code = extract_code(&project).to_string();
            let instrument: String = row.get(6).unwrap_or_else(|_| "未绑定".into());
            let method_type: String = row.get(7).unwrap_or_else(|_| "未分类".into());

            Ok((
                lab,
                project_code,
                instrument,
                method,
                1.0,
                quantity,
                method_type,
                coefficient,
                row.get(8)?,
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
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<InstrumentDailyRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let high_items = rd_high_items_sql();
    let sql = apply_accounting_scope(&format!("SELECT date(wr.recorded_at) AS record_date,
                COALESCE(m.full_name, m.name),
                COALESCE(pg.name, '未知') AS lab_name,
                p.name AS project_name,
                m.name AS method_name,
                SUM(wr.quantity)::BIGINT AS total_qty,
                COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'), {high_items}
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           /* rd_division_scope */
         GROUP BY LEFT(wr.recorded_at, 10), pg.id, pg.name, m.id, p.id, wr.instrument_code_snapshot
         ORDER BY record_date, m.full_name, lab_name, p.name"), allowed_division_ids);

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id, scope_group_id],
        |row| {
            let date: String = row.get(0)?;
            let instrument: String = row.get(6).unwrap_or_else(|_| "未绑定".into());

            Ok(InstrumentDailyRow {
                date,
                instrument,
                lab: row.get(2)?,
                project: row.get(3)?,
                method: row.get(4).unwrap_or_default(),
                multiplier: 1.0,
                quantity: row.get(5)?,
                high_item: row.get(7)?,
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ========= Sheet 3: 项目-汇总 =========

pub fn query_sheet3_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<ProjectSummaryRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let high_items = rd_high_items_sql();
    let sql = apply_accounting_scope(&format!("SELECT p.name AS project_name,
                COALESCE(pg.name, '未知') AS lab_name,
                COALESCE(m.full_name, m.name),
                m.name AS method_name,
                COALESCE(wr.unit_price_snapshot,m.amount),
                COALESCE(wr.billing_multiplier_snapshot,m.multiplier,1.0),
                SUM(wr.quantity)::BIGINT AS total_qty,
                COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'), {high_items}
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND NOT EXISTS (SELECT 1 FROM step_detections d WHERE d.source_type='rd_sample' AND d.source_record_id=wr.id)
           AND NOT (wr.step_accounting_new AND EXISTS (SELECT 1 FROM method_work_steps step WHERE step.method_id=wr.method_id AND step.enabled)
             AND NOT EXISTS (SELECT 1 FROM work_records historic WHERE historic.source_type='rd_sample' AND historic.source_record_id=wr.id))
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           /* rd_division_scope */
         GROUP BY p.id, pg.id, pg.name, m.id, wr.instrument_code_snapshot, wr.unit_price_snapshot, wr.billing_multiplier_snapshot
         ORDER BY p.name, lab_name, m.name"), allowed_division_ids);

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id, scope_group_id],
        |row| {
            let instrument: String = row.get(7).unwrap_or_else(|_| "未绑定".into());

            Ok(ProjectSummaryRow {
                project: row.get(0)?,
                lab: row.get(1)?,
                instrument,
                method: row.get(3).unwrap_or_default(),
                multiplier: row.get::<_, f64>(5).unwrap_or(1.0),
                high_item: row.get(8)?,
                quantity: row.get(6)?,
                unit_price: row.get::<_, f64>(4).unwrap_or(0.0),
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    result.extend(
        rd_step_charges(
            conn,
            start,
            end,
            subject_user_id,
            scope_group_id,
            allowed_division_ids,
        )?
        .into_iter()
        .map(|(row, _method_type)| row),
    );
    Ok(result)
}

// ========= Sheet 4: 实验室-汇总 =========

pub fn query_sheet4_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<LabSummaryRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let high_items = rd_high_items_sql();
    let sql = apply_accounting_scope(&format!("SELECT COALESCE(pg.name, '未知') AS lab_name,
                p.name AS project_name,
                COALESCE(m.full_name, m.name),
                m.name AS method_name,
                COALESCE(wr.unit_price_snapshot,m.amount),
                COALESCE(wr.billing_multiplier_snapshot,m.multiplier,1.0),
                SUM(wr.quantity)::BIGINT AS total_qty,
                COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'), {high_items}
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND NOT EXISTS (SELECT 1 FROM step_detections d WHERE d.source_type='rd_sample' AND d.source_record_id=wr.id)
           AND NOT (wr.step_accounting_new AND EXISTS (SELECT 1 FROM method_work_steps step WHERE step.method_id=wr.method_id AND step.enabled)
             AND NOT EXISTS (SELECT 1 FROM work_records historic WHERE historic.source_type='rd_sample' AND historic.source_record_id=wr.id))
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           /* rd_division_scope */
         GROUP BY p.id, pg.id, pg.name, m.id, wr.instrument_code_snapshot, wr.unit_price_snapshot, wr.billing_multiplier_snapshot
         ORDER BY lab_name, p.name, m.name"), allowed_division_ids);

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id, scope_group_id],
        |row| {
            let instrument: String = row.get(7).unwrap_or_else(|_| "未绑定".into());

            Ok(LabSummaryRow {
                lab: row.get(0)?,
                project: row.get(1)?,
                instrument,
                method: row.get(3).unwrap_or_default(),
                high_item: row.get(8)?,
                multiplier: row.get::<_, f64>(5).unwrap_or(1.0),
                quantity: row.get(6)?,
                unit_price: row.get::<_, f64>(4).unwrap_or(0.0),
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    result.extend(
        rd_step_charges(
            conn,
            start,
            end,
            subject_user_id,
            scope_group_id,
            allowed_division_ids,
        )?
        .into_iter()
        .map(|(row, _method_type)| LabSummaryRow {
            lab: row.lab,
            project: row.project,
            instrument: row.instrument,
            method: row.method,
            high_item: row.high_item,
            multiplier: row.multiplier,
            quantity: row.quantity,
            unit_price: row.unit_price,
        }),
    );
    Ok(result)
}

// ========= Sheet 5: 人员-汇总（原始记录） ==========

pub fn query_sheet5_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
    record_user_name: Option<&str>,
) -> Result<Vec<PersonRecordRow>> {
    let (start, end) = crate::repo::record_repo::work_record_date_bounds(Some(start), Some(end))?;

    // v2.2.8 修复：统计所有送样记录，显示送样人（不是检测人员）
    let high_item = record_high_item_sql("wr", false);
    let auxiliary_record = auxiliary_rd_record_sql("wr");
    let sql = apply_division_scope(&format!("SELECT to_char(wr.recorded_at_ts,'YYYY-MM-DD HH24:MI:SS'),
                BTRIM(SPLIT_PART(COALESCE(NULLIF(wr.lab_name_snapshot,''),pg.name,'未知'),',',1)) AS lab_name,
                COALESCE(NULLIF(wr.project_name_snapshot,''),p.name) AS project_name,
                COALESCE(NULLIF(wr.method_name_snapshot,''),NULLIF(m.full_name,''),m.name,'') AS method_name,
                COALESCE((SELECT string_agg(DISTINCT mt2.name, ',') FROM method_type_links mtl2 JOIN method_types mt2 ON mt2.id=mtl2.method_type_id WHERE mtl2.method_id=wr.method_id), '其他') AS method_types,
                wr.quantity,
                wr.user_name,
                COALESCE(sender.employee_no,''),
                CASE WHEN NOT {auxiliary_record} THEN {high_item} END AS high_item,
                COALESCE(NULLIF(wr.instrument_code_snapshot,''),i.code,'') AS instrument,
                COALESCE(NULLIF(wr.created_by_username_snapshot,''),creator.username,''),
                COALESCE(creator.employee_no,''), COALESCE(wr.sampler,''), COALESCE(wr.detected_by,'')
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN instruments i ON i.id=m.instrument_id
         LEFT JOIN users sender ON sender.id=wr.subject_user_id AND wr.ownership_status IS DISTINCT FROM 'pending_confirmation'
         LEFT JOIN users creator ON creator.id=wr.created_by_user_id
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND wr.recorded_at_ts >= CAST(CAST(?1 AS TEXT) AS timestamp)
           AND wr.recorded_at_ts <= CAST(CAST(?2 AS TEXT) AS timestamp)
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           AND (CAST(?5 AS TEXT) IS NULL OR wr.user_name = CAST(?5 AS TEXT))
           /* rd_division_scope */
         ORDER BY wr.recorded_at_ts DESC, wr.id DESC"), allowed_division_ids);

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![
            start,
            end,
            subject_user_id,
            scope_group_id,
            record_user_name
        ],
        |row| {
            Ok(PersonRecordRow {
                recorded_at: row.get(0)?,
                lab: row.get(1)?,
                project: row.get(2)?,
                method: row.get(3).unwrap_or_default(),
                high_item: row.get(8)?,
                method_type: row.get(4)?,
                multiplier: 1.0,
                quantity: row.get(5)?,
                user_name: row.get(6)?,
                employee_no: row.get(7)?,
                instrument: row.get(9)?,
                created_by_name: row.get(10)?,
                created_by_employee_no: row.get(11)?,
                sampler: row.get(12)?,
                detected_by: row.get(13)?,
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ========== Sheet 6: 送样人汇总表（统计送样量，不含工作量系数） ==========

pub fn query_sheet6_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<PersonSummaryRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    // v2.2.8 修复：统计送样人的送样量
    let high_items = rd_high_items_sql();
    let auxiliary_record = auxiliary_rd_record_sql("wr");
    let sql = apply_division_scope(&format!("SELECT COALESCE((SELECT username FROM users WHERE id=wr.subject_user_id), '历史未绑定：' || MAX(wr.user_name)),
                CASE WHEN bool_or(wr.ownership_status IS DISTINCT FROM 'pending_confirmation') THEN COALESCE((SELECT employee_no FROM users WHERE id=wr.subject_user_id),'') ELSE '' END,
                COALESCE(mt.name, '未分类') AS method_type,
                CAST(1.0 AS DOUBLE PRECISION) AS coefficient_placeholder,
                SUM(wr.quantity)::BIGINT AS total_qty, wr.subject_user_id, {high_items} FILTER (WHERE NOT {auxiliary_record})
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN method_type_links mtl ON m.id = mtl.method_id
         LEFT JOIN method_types mt ON mtl.method_type_id = mt.id
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           /* rd_division_scope */
         GROUP BY wr.subject_user_id, CASE WHEN wr.subject_user_id IS NULL THEN wr.user_name END, mt.name
         ORDER BY 1, wr.subject_user_id, mt.name"), allowed_division_ids);

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id, scope_group_id],
        |row| {
            Ok(PersonSummaryRow {
                user_id: row.get(5)?,
                user_name: row.get(0)?,
                employee_no: row.get(1)?,
                project: String::new(),
                instrument: String::new(),
                method_type: row.get(2)?,
                method: String::new(),
                coefficient: row.get(3)?,
                multiplier: 1.0,
                quantity: row.get(4)?,
                workload: row.get::<_, i64>(4).unwrap_or(0) as f64
                    * row.get::<_, f64>(3).unwrap_or(1.0),
                high_item: row.get(6)?,
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ========= Sheet 7: 实验室总表 ==========

pub fn query_sheet7_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<LabTotalRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    // v0.3.25 修复：使用 wr.group_id 对应的 project_groups.name 显示单个实验室
    let high_items = rd_high_items_sql();
    let sql = apply_accounting_scope(&format!("SELECT COALESCE(pg.name, '未知') AS lab_name,
                p.name AS project_name,
                COALESCE(mt.name, '未分类') AS method_type,
                COALESCE(wr.unit_price_snapshot,m.amount),
                COALESCE(wr.billing_multiplier_snapshot,m.multiplier,1.0),
                SUM(wr.quantity)::BIGINT AS total_qty, {high_items}
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN LATERAL (SELECT t.name FROM method_type_links l JOIN method_types t ON t.id=l.method_type_id WHERE l.method_id=m.id AND t.deleted_at IS NULL ORDER BY t.sort_order,t.id LIMIT 1) mt ON TRUE
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND NOT EXISTS (SELECT 1 FROM step_detections d WHERE d.source_type='rd_sample' AND d.source_record_id=wr.id)
           AND NOT (wr.step_accounting_new AND EXISTS (SELECT 1 FROM method_work_steps step WHERE step.method_id=wr.method_id AND step.enabled)
             AND NOT EXISTS (SELECT 1 FROM work_records historic WHERE historic.source_type='rd_sample' AND historic.source_record_id=wr.id))
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           /* rd_division_scope */
         GROUP BY pg.id, pg.name, p.id, mt.name, m.amount, m.multiplier, wr.unit_price_snapshot, wr.billing_multiplier_snapshot
         ORDER BY lab_name, p.name, mt.name"), allowed_division_ids);

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id, scope_group_id],
        |row| {
            Ok(LabTotalRow {
                lab: row.get(0)?,
                project: row.get(1)?,
                method_type: row.get(2)?,
                multiplier: row.get::<_, f64>(4).unwrap_or(1.0),
                unit_price: row.get::<_, f64>(3).unwrap_or(0.0),
                quantity: row.get(5)?,
                high_item: row.get(6)?,
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    result.extend(
        rd_step_charges(
            conn,
            start,
            end,
            subject_user_id,
            scope_group_id,
            allowed_division_ids,
        )?
        .into_iter()
        .map(|(row, method_type)| LabTotalRow {
            lab: row.lab,
            project: row.project,
            method_type,
            multiplier: row.multiplier,
            unit_price: row.unit_price,
            quantity: row.quantity,
            high_item: row.high_item,
        }),
    );
    Ok(result)
}

// ========== Sheet 8: 项目总表 ==========

pub fn query_sheet8_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<ProjectTotalRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    let high_items = rd_high_items_sql();
    let sql = apply_accounting_scope(&format!("SELECT p.name AS project_name,
                COALESCE(mt.name, '未分类') AS method_type,
                COALESCE(wr.unit_price_snapshot,m.amount),
                COALESCE(wr.billing_multiplier_snapshot,m.multiplier,1.0),
                SUM(wr.quantity)::BIGINT AS total_qty, {high_items}
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN LATERAL (SELECT t.name FROM method_type_links l JOIN method_types t ON t.id=l.method_type_id WHERE l.method_id=m.id AND t.deleted_at IS NULL ORDER BY t.sort_order,t.id LIMIT 1) mt ON TRUE
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND NOT EXISTS (SELECT 1 FROM step_detections d WHERE d.source_type='rd_sample' AND d.source_record_id=wr.id)
           AND NOT (wr.step_accounting_new AND EXISTS (SELECT 1 FROM method_work_steps step WHERE step.method_id=wr.method_id AND step.enabled)
             AND NOT EXISTS (SELECT 1 FROM work_records historic WHERE historic.source_type='rd_sample' AND historic.source_record_id=wr.id))
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           /* rd_division_scope */
         GROUP BY p.id, mt.name, m.amount, m.multiplier, wr.unit_price_snapshot, wr.billing_multiplier_snapshot
         ORDER BY p.name, mt.name"), allowed_division_ids);

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id, scope_group_id],
        |row| {
            Ok(ProjectTotalRow {
                project: row.get(0)?,
                method_type: row.get(1)?,
                multiplier: row.get::<_, f64>(3).unwrap_or(1.0),
                unit_price: row.get::<_, f64>(2).unwrap_or(0.0),
                quantity: row.get(4)?,
                high_item: row.get(5)?,
            })
        },
    )?;

    let mut result = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    result.extend(
        rd_step_charges(
            conn,
            start,
            end,
            subject_user_id,
            scope_group_id,
            allowed_division_ids,
        )?
        .into_iter()
        .map(|(row, method_type)| ProjectTotalRow {
            project: row.project,
            method_type,
            multiplier: row.multiplier,
            unit_price: row.unit_price,
            quantity: row.quantity,
            high_item: row.high_item,
        }),
    );
    Ok(result)
}

// ========== Sheet 9: 仪器汇总表 ==========

pub fn query_sheet9_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<InstrumentSummaryRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    let high_items = rd_high_items_sql();
    let sql = apply_accounting_scope(
        &format!("SELECT COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'),
                SUM(wr.quantity)::BIGINT AS total_qty,
                COALESCE(NULLIF(wr.instrument_type_snapshot,''), '其他'), {high_items}
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           /* rd_division_scope */
         GROUP BY COALESCE(CAST(wr.instrument_id_snapshot AS TEXT), 'legacy:' || COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定')),
                  COALESCE(NULLIF(wr.instrument_code_snapshot,''), '未绑定'),
                  COALESCE(NULLIF(wr.instrument_type_snapshot,''), '其他')
         ORDER BY total_qty DESC"),
        allowed_division_ids,
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id, scope_group_id],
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
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<PhysChemRow>> {
    let end_closed = super::export_data::end_of_day_bound(end);

    let high_items = rd_high_items_sql();
    let sql = apply_accounting_scope(
        &format!("SELECT m.name || CASE WHEN COALESCE(wr.instrument_code_snapshot,'')='' THEN '' ELSE ' [' || wr.instrument_code_snapshot || ']' END AS method_name,
                SUM(wr.quantity)::BIGINT AS total_qty, {high_items}
         FROM rd_work_records wr
         LEFT JOIN project_groups pg ON pg.id = wr.group_id
         JOIN projects p ON wr.project_id = p.id
         LEFT JOIN methods m ON wr.method_id = m.id
         LEFT JOIN method_type_links mtl ON m.id = mtl.method_id
         LEFT JOIN method_types mt ON mtl.method_type_id = mt.id
          WHERE wr.deleted_at IS NULL AND wr.status NOT IN ('已退回','已退回已确认','退回待修改','已作废')
           AND wr.recorded_at >= ?1
           AND wr.recorded_at <= ?2
           AND (?3 IS NULL OR wr.subject_user_id = ?3)
           AND (?4 IS NULL OR wr.group_id = ?4)
           /* rd_division_scope */
           AND mt.name = '理化'
         GROUP BY wr.method_id, wr.instrument_id_snapshot, m.name, wr.instrument_code_snapshot
         ORDER BY total_qty DESC"),
        allowed_division_ids,
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params![start, end_closed, subject_user_id, scope_group_id],
        |row| {
            Ok(PhysChemRow {
                method: row.get(0).unwrap_or_default(),
                multiplier: 1.0,
                high_item: row.get(2)?,
                quantity: row.get(1)?,
            })
        },
    )?;

    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

// ========== Sheet 11: 类型汇总表 ==========

pub fn query_sheet11_data(
    conn: &Connection,
    start: &str,
    end: &str,
    subject_user_id: Option<i64>,
    scope_group_id: Option<i64>,
    allowed_division_ids: Option<&[i64]>,
) -> Result<Vec<TypeSummaryRow>> {
    let mut rows: Vec<_> = query_sheet8_data(
        conn,
        start,
        end,
        subject_user_id,
        scope_group_id,
        allowed_division_ids,
    )?
    .into_iter()
    .map(|row| TypeSummaryRow {
        method_type: row.method_type,
        quantity: row.quantity,
        unit_price: row.unit_price,
        multiplier: row.multiplier,
        high_item: row.high_item,
    })
    .collect();
    rows.sort_by(|left, right| {
        left.method_type
            .cmp(&right.method_type)
            .then_with(|| left.unit_price.total_cmp(&right.unit_price))
            .then_with(|| left.multiplier.total_cmp(&right.multiplier))
    });
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rd_sender_detail_keeps_snapshots_and_narrows_with_the_selected_sender() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for table in ["projects", "project_groups", "rd_work_records"] {
            tx.execute_batch(&format!(
                "CREATE TEMP TABLE {table} ON COMMIT DROP AS SELECT * FROM {table} WITH NO DATA"
            ))
            .unwrap();
        }
        tx.execute_batch(
            "INSERT INTO projects(id,name) VALUES(8001,'current-project');
             INSERT INTO project_groups(id,name,division_id) VALUES(8002,'current-lab',8003);
             INSERT INTO rd_work_records(id,project_id,group_id,status,recorded_at,subject_user_id,user_name,quantity,lab_name_snapshot,project_name_snapshot,method_name_snapshot,high_item_snapshot,instrument_code_snapshot)
             VALUES(1,8001,8002,'待取样','2035-01-02T23:59:59.999999',8101,'sender',7,'old-lab, other','old-project','old-method','A2','LC-11'),
                   (2,8001,8002,'待取样','2035-01-02T23:59:59.999999',8102,'other',8,'','','','',''),
                   (3,8001,8002,'已作废','2035-01-02T23:59:59.999999',8101,'sender',9,'','','','','');
             UPDATE rd_work_records SET recorded_at_ts=labflow_rd_timestamp_or_null(recorded_at),recorded_at_tz=labflow_try_timestamptz(recorded_at),ownership_status=COALESCE(ownership_status,'confirmed');",
        )
        .unwrap();
        let all = query_sheet5_data(
            &tx,
            "2035-01-02",
            "2035-01-02",
            None,
            None,
            Some(&[8003]),
            None,
        )
        .unwrap();
        assert_eq!(
            all.iter().map(|row| row.quantity).collect::<Vec<_>>(),
            [8, 7]
        );
        let selected = query_sheet5_data(
            &tx,
            "2035-01-02",
            "2035-01-02",
            Some(8101),
            Some(8002),
            Some(&[8003]),
            Some("sender"),
        )
        .unwrap();
        assert_eq!(selected.len(), 1);
        let row = &selected[0];
        assert_eq!(row.recorded_at, "2035-01-02 23:59:59");
        assert_eq!(
            (
                row.lab.as_str(),
                row.project.as_str(),
                row.method.as_str(),
                row.instrument.as_str(),
                row.high_item.as_deref()
            ),
            ("old-lab", "old-project", "old-method", "LC-11", Some("A2"))
        );
        assert!(query_sheet5_data(
            &tx,
            "2035-01-02",
            "2035-01-02",
            Some(8101),
            None,
            Some(&[8003]),
            Some("other")
        )
        .unwrap()
        .is_empty());
    }

    #[test]
    fn rd_amount_sheets_share_billing_and_do_not_duplicate_method_types() {
        let conn = Connection::open_test_database().unwrap();
        conn.execute_batch(
            "CREATE TABLE project_groups (id INTEGER PRIMARY KEY, name TEXT);
             CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT);
             CREATE TABLE methods (
                 id INTEGER PRIMARY KEY, name TEXT, full_name TEXT,
                 amount REAL, multiplier REAL
             );
             CREATE TABLE method_types (id INTEGER PRIMARY KEY, name TEXT, sort_order INTEGER DEFAULT 0, deleted_at TEXT);
             CREATE TABLE method_type_links (method_id INTEGER, method_type_id INTEGER);
             CREATE TABLE method_work_steps (method_id BIGINT, enabled BOOLEAN);
             CREATE TABLE step_detections (id BIGINT PRIMARY KEY, source_type TEXT, source_record_id BIGINT, project_id BIGINT, group_id BIGINT, method_id BIGINT, accounting_scope JSONB);
             CREATE TABLE step_detection_charges (detection_id BIGINT, quantity BIGINT, unit_price DOUBLE PRECISION, multiplier DOUBLE PRECISION, charged_at TIMESTAMPTZ, voided_at TIMESTAMPTZ);
             CREATE TABLE work_records (id BIGINT PRIMARY KEY,source_type TEXT,source_record_id BIGINT,quantity BIGINT,deleted_at TEXT, instrument_code_snapshot TEXT,method_name_snapshot TEXT,detection_type_snapshot TEXT,high_item TEXT,high_item_snapshot TEXT);
             CREATE TABLE legacy_auxiliary_links (source_table TEXT,source_record_id BIGINT,revoked_at TEXT);
              CREATE TABLE rd_work_records (
                  id INTEGER PRIMARY KEY, project_id INTEGER, method_id INTEGER,
                  quantity INTEGER, recorded_at TEXT, group_id INTEGER, deleted_at TEXT,
                  status TEXT NOT NULL,
                  instrument_code_snapshot TEXT, instrument_type_snapshot TEXT,
                  subject_user_id INTEGER GENERATED ALWAYS AS (10) VIRTUAL
              );
             INSERT INTO project_groups VALUES (1, 'Lab01');
             INSERT INTO projects VALUES (1, 'Project01');
             INSERT INTO methods VALUES (1, 'Method01', 'Method01 Full', 10.0, 2.5);
             INSERT INTO method_types(id,name) VALUES (1, 'Type01'), (2, 'Type02');
             INSERT INTO method_type_links VALUES (1, 1), (1, 2);
             INSERT INTO rd_work_records VALUES (1, 1, 1, 3, '2026-07-17T10:00:00', 1, NULL, '待取样', 'LC-01', '液相');"
        ).unwrap();
        conn.execute_batch(
            "ALTER TABLE rd_work_records
             ADD COLUMN ownership_status TEXT NOT NULL DEFAULT 'confirmed';
             ALTER TABLE rd_work_records ADD COLUMN unit_price_snapshot DOUBLE PRECISION;
             ALTER TABLE rd_work_records ADD COLUMN billing_multiplier_snapshot DOUBLE PRECISION;
             ALTER TABLE rd_work_records ADD COLUMN step_accounting_new BOOLEAN NOT NULL DEFAULT FALSE;
             ALTER TABLE rd_work_records ADD COLUMN project_division_id BIGINT;
             ALTER TABLE rd_work_records ADD COLUMN submitted_division_id BIGINT;
             ALTER TABLE rd_work_records ADD COLUMN execution_division_id BIGINT;
             ALTER TABLE rd_work_records ADD COLUMN high_item TEXT;
             ALTER TABLE rd_work_records ADD COLUMN high_item_snapshot TEXT",
        )
        .unwrap();

        // Pending new submissions are not billed; existing history retains its original accounting.
        conn.execute_batch("INSERT INTO method_work_steps VALUES (1, TRUE); UPDATE rd_work_records SET step_accounting_new=TRUE WHERE id=1;").unwrap();
        assert!(
            query_sheet3_data(&conn, "2026-07-17", "2026-07-17", None, None, None)
                .unwrap()
                .is_empty()
        );
        assert!(
            query_sheet4_data(&conn, "2026-07-17", "2026-07-17", None, None, None)
                .unwrap()
                .is_empty()
        );
        assert!(
            query_sheet7_data(&conn, "2026-07-17", "2026-07-17", None, None, None)
                .unwrap()
                .is_empty()
        );
        assert!(
            query_sheet8_data(&conn, "2026-07-17", "2026-07-17", None, None, None)
                .unwrap()
                .is_empty()
        );
        assert!(
            query_sheet11_data(&conn, "2026-07-17", "2026-07-17", None, None, None)
                .unwrap()
                .is_empty()
        );
        conn.execute(
            "UPDATE rd_work_records SET step_accounting_new=FALSE WHERE id=1",
            [],
        )
        .unwrap();
        assert_eq!(
            query_sheet3_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap()[0]
                .quantity,
            3
        );
        conn.execute_batch("UPDATE rd_work_records SET step_accounting_new=TRUE WHERE id=1; INSERT INTO work_records(id,source_type,source_record_id,quantity,deleted_at) VALUES(99,'rd_sample',1,1,NULL);").unwrap();
        assert_eq!(
            query_sheet3_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap()[0]
                .quantity,
            3
        );
        conn.execute_batch("DELETE FROM work_records WHERE id=99; UPDATE rd_work_records SET step_accounting_new=FALSE WHERE id=1;").unwrap();

        assert_eq!(
            query_sheet3_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap()[0]
                .multiplier,
            2.5
        );
        assert_eq!(
            query_sheet4_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap()[0]
                .multiplier,
            2.5
        );
        assert_eq!(
            query_sheet7_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap()[0]
                .multiplier,
            2.5
        );
        assert_eq!(
            query_sheet8_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap()[0]
                .multiplier,
            2.5
        );
        let types =
            query_sheet11_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap();
        assert_eq!(types.len(), 1);
        assert_eq!(types[0].method_type, "Type01");
        assert_eq!(
            types[0].quantity as f64 * types[0].unit_price * types[0].multiplier,
            75.0
        );
        assert_eq!(
            query_sheet3_data(&conn, "2026-07-17", "2026-07-17", Some(10), None, None)
                .unwrap()
                .len(),
            1
        );
        assert!(
            query_sheet3_data(&conn, "2026-07-17", "2026-07-17", Some(11), None, None)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            query_sheet3_data(&conn, "2026-07-17", "2026-07-17", None, Some(1), None)
                .unwrap()
                .len(),
            1
        );
        assert!(
            query_sheet3_data(&conn, "2026-07-17", "2026-07-17", None, Some(2), None)
                .unwrap()
                .is_empty()
        );
        conn.execute_batch(
            "INSERT INTO rd_work_records(id,project_id,method_id,quantity,recorded_at,group_id,status,instrument_code_snapshot,instrument_type_snapshot)
               VALUES(2,1,1,7,'2026-07-17T11:00:00',1,'待取样','aux','辅助工作'),
                     (3,1,1,3,'2026-07-17T12:00:00',1,'待取样','LC-01','液相'),
                     (4,1,1,3,'2026-07-17T13:00:00',1,'待取样','LC-01','液相'),
                     (5,1,1,5,'2026-07-17T14:00:00',1,'待取样','LC-01','液相');
             INSERT INTO work_records(id,source_type,source_record_id,quantity,deleted_at) VALUES(31,'rd_sample',3,1,NULL),(32,'rd_sample',3,2,NULL),
               (41,'rd_sample',4,1,NULL),(42,'rd_sample',4,2,NULL),(51,'rd_sample',5,1,NULL);
             INSERT INTO legacy_auxiliary_links VALUES('work_records',31,NULL),('work_records',41,NULL),
               ('work_records',42,NULL),('work_records',51,NULL);",
        )
        .unwrap();
        let projects =
            query_sheet8_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap();
        assert_eq!(projects.iter().map(|row| row.quantity).sum::<i64>(), 11);
        let labs = query_sheet7_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap();
        assert_eq!(labs.iter().map(|row| row.quantity).sum::<i64>(), 11);
        conn.execute(
            "UPDATE legacy_auxiliary_links SET revoked_at='revoked' WHERE source_record_id=42",
            [],
        )
        .unwrap();
        let restored =
            query_sheet8_data(&conn, "2026-07-17", "2026-07-17", None, None, None).unwrap();
        assert_eq!(restored.iter().map(|row| row.quantity).sum::<i64>(), 11);
    }

    #[test]
    fn division_scope_clause_only_contains_numeric_ids() {
        let global_scope = division_scope_clause(None);
        assert!(!global_scope.contains(" IN ("));
        assert!(global_scope.contains("ownership_status"));
        assert!(division_scope_clause(Some(&[])).starts_with(" AND 1=0"));
        let scoped = division_scope_clause(Some(&[4, 12]));
        assert!(scoped.contains(" IN (4,12)"));
        assert!(!scoped.contains("4,12x"));
    }

    #[test]
    fn rd_step_charges_filters_by_subject_user_id_and_excludes_deleted() {
        let pool = crate::db::init_pool("postgres-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        let rows = rd_step_charges(
            &conn,
            "2026-07-17T00:00:00+08:00",
            "2026-07-17T23:59:59+08:00",
            Some(999_999),
            None,
            None,
        )
        .unwrap();
        assert!(rows.is_empty());
    }
}
