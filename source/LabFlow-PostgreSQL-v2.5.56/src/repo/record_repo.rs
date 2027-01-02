use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::record::{RecordCreate, RecordResponse, RecordUpdate};
use crate::repo::{audit_repo, trace_repo, trash_repo};
use crate::service::authz_service;
use postgres_compat::OptionalExtension;
use sha2::{Digest, Sha256};

const SELECT_RECORD: &str = "SELECT wr.id, wr.business_no, wr.project_id, wr.method_id,
            COALESCE(NULLIF(wr.project_name_snapshot,''), p.name),
            COALESCE(NULLIF(wr.lab_name_snapshot,''), pg.name, '未知'),
            wr.user_name, wr.quantity, wr.multiplier, wr.recorded_at, wr.created_at,
            wr.deleted_at,
            COALESCE(NULLIF(wr.method_name_snapshot,''), NULLIF(m.full_name,''), NULLIF(m.name,'')),
            method_types_agg.types,
            COALESCE(NULLIF(wr.instrument_code_snapshot,''), i.code, ''),
            COALESCE(NULLIF(wr.instrument_type_snapshot,''), i.instrument_type, ''),
            COALESCE(NULLIF(wr.high_item_snapshot,''), wr.high_item, p.high_item),
            COALESCE(wr.coefficient_snapshot,1.0), wr.subject_user_id, wr.created_by_user_id,
            wr.project_division_id, wr.execution_division_id, wr.execution_group_id,
            wr.detection_division_id, wr.sending_division_id, wr.sending_group_id, wr.extra_fields,
            ds.name_snapshot,
            swe.rework
     FROM work_records wr
     JOIN projects p ON wr.project_id=p.id
     LEFT JOIN methods m ON wr.method_id=m.id
     LEFT JOIN instruments i ON i.id=m.instrument_id
     LEFT JOIN project_groups pg ON pg.id=wr.group_id
     LEFT JOIN step_work_entries swe ON swe.work_record_id=wr.id
     LEFT JOIN detection_steps ds ON ds.id=swe.step_id
     LEFT JOIN LATERAL (
         SELECT string_agg(DISTINCT mt.name, ',') AS types
         FROM method_type_links mtl
         JOIN method_types mt ON mtl.method_type_id=mt.id
         WHERE mtl.method_id=wr.method_id
     ) method_types_agg ON true";

fn map_record(row: &postgres_compat::Row<'_>) -> postgres_compat::Result<RecordResponse> {
    let extra: serde_json::Value = row
        .get::<_, Option<String>>(26)?
        .and_then(|value| serde_json::from_str(&value).ok())
        .unwrap_or(serde_json::Value::Null);
    Ok(RecordResponse {
        id: row.get(0)?,
        business_no: row.get::<_, String>(1).unwrap_or_default(),
        project_id: row.get(2)?,
        method_id: row.get(3)?,
        project_name: row.get(4)?,
        group_name: row.get(5)?,
        user_name: row.get(6)?,
        quantity: row.get(7)?,
        multiplier: row.get::<_, f64>(8).unwrap_or(1.0),
        recorded_at: row.get(9)?,
        created_at: row.get(10)?,
        deleted_at: row.get(11)?,
        method_name: row.get(12)?,
        step_name: row.get(27)?,
        step_rework: row.get(28)?,
        method_type: row.get(13)?,
        instrument_code: row.get(14)?,
        instrument_type: row.get(15)?,
        high_item: row.get(16)?,
        coefficient_snapshot: row.get::<_, f64>(17).unwrap_or(1.0),
        subject_user_id: row.get(18)?,
        created_by_user_id: row.get(19)?,
        project_division_id: row.get(20)?,
        execution_division_id: row.get(21)?,
        execution_group_id: row.get(22)?,
        detection_division_id: row.get(23)?,
        sending_division_id: row.get(24)?,
        sending_group_id: row.get(25)?,
        source_method_id: extra
            .get("source_method_id")
            .and_then(|value| value.as_i64()),
        source_method_name: extra
            .get("source_method_name")
            .and_then(|value| value.as_str())
            .map(str::to_string),
        multiplier_source: extra
            .get("multiplier_source")
            .and_then(|value| value.as_str())
            .map(str::to_string),
        method_default_multiplier_snapshot: extra
            .get("method_default_multiplier_snapshot")
            .and_then(|value| value.as_f64()),
    })
}

fn snapshot(record: &RecordResponse) -> serde_json::Value {
    serde_json::json!({
        "business_no": record.business_no, "project_id": record.project_id,
        "project_name": record.project_name, "method_id": record.method_id,
        "method_name": record.method_name, "instrument_code": record.instrument_code,
        "instrument_type": record.instrument_type, "lab_name": record.group_name,
        "user_name": record.user_name, "quantity": record.quantity,
        "multiplier": record.multiplier,
        "recorded_at": record.recorded_at, "high_item": record.high_item,
        "detection_division_id": record.detection_division_id,
        "sending_division_id": record.sending_division_id,
        "sending_group_id": record.sending_group_id,
        "coefficient_snapshot": record.coefficient_snapshot, "deleted_at": record.deleted_at,
        "source_method_id": record.source_method_id, "source_method_name": record.source_method_name,
        "multiplier_source": record.multiplier_source,
        "method_default_multiplier_snapshot": record.method_default_multiplier_snapshot,
    })
}

fn structured_log(
    conn: &postgres_compat::Connection,
    action: &str,
    record: &RecordResponse,
    operator: &str,
    detail: &str,
    before: Option<&serde_json::Value>,
    after: Option<&serde_json::Value>,
) -> Result<()> {
    audit_repo::log_structured_on_conn(
        conn,
        action,
        "work_records",
        Some(record.id),
        operator,
        detail,
        "work",
        &record.business_no,
        before,
        after,
        "record",
    )?;
    trace_repo::log_event_on_conn(
        conn,
        "work",
        "work_records",
        record.id,
        &record.business_no,
        action,
        None,
        None,
        operator,
        detail,
        before,
        after,
    )
}

pub(crate) fn validate_workload_coefficient(coefficient: f64) -> Result<f64> {
    if !coefficient.is_finite() || coefficient < 0.0 {
        return Err(AppError::Validation(
            "工作量系数必须为有限的非负数，请管理员检查方法或项目配置".into(),
        ));
    }
    Ok(coefficient)
}

pub(crate) fn workload_coefficient(
    conn: &postgres_compat::Connection,
    project_id: i64,
    method_id: Option<i64>,
) -> Result<f64> {
    let coefficient = match method_id {
        Some(id) => conn.query_row(
            "SELECT COALESCE(coefficient,1.0) FROM methods WHERE id=?1",
            [id],
            |row| row.get(0),
        )?,
        None => conn.query_row(
            "SELECT COALESCE(coefficient,1.0) FROM projects WHERE id=?1",
            [project_id],
            |row| row.get(0),
        )?,
    };
    validate_workload_coefficient(coefficient)
}

pub(crate) fn validate_record_bindings(
    conn: &postgres_compat::Connection,
    project_id: i64,
    method_id: Option<i64>,
    group_id: Option<i64>,
) -> Result<()> {
    let project_exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM projects WHERE id=?1 AND is_active=1 AND COALESCE(project_status,'ongoing')='ongoing'",
        [project_id],
        |row| row.get(0),
    )?;
    if project_exists == 0 {
        return Err(AppError::Validation("项目不存在或已归档".into()));
    }

    if let Some(method_id) = method_id {
        let valid_method: i64 = conn.query_row(
            "SELECT COUNT(*)
             FROM methods m
             JOIN instruments i ON i.id=m.instrument_id
             JOIN project_method_links pml ON pml.method_id=m.id
             WHERE m.id=?1 AND pml.project_id=?2 AND m.is_active=1 AND i.is_active=1",
            postgres_compat::params![method_id, project_id],
            |row| row.get(0),
        )?;
        if valid_method == 0 {
            return Err(AppError::Validation(
                "检测方法不存在、未关联当前项目，或绑定仪器已停用".into(),
            ));
        }
    }

    if let Some(group_id) = group_id {
        let valid_lab: i64 = conn.query_row(
            "SELECT COUNT(*) FROM project_lab_links WHERE project_id=?1 AND group_id=?2",
            postgres_compat::params![project_id, group_id],
            |row| row.get(0),
        )?;
        if valid_lab == 0 {
            return Err(AppError::Validation("所选实验室未关联当前项目".into()));
        }
    }
    Ok(())
}

/// 标准计量关联在来源锁内复核；未绑定仪器和明确自定义的方法仍可补录。
fn validate_sample_workload_bindings(
    conn: &postgres_compat::Connection,
    project_id: i64,
    method_id: Option<i64>,
    group_id: Option<i64>,
    division_id: Option<i64>,
    source_record_id: i64,
) -> Result<()> {
    let target = conn.query_row(
        "SELECT pg.division_id,
           COALESCE(COALESCE(p.project_status,'ongoing')='ongoing' AND d.id IS NOT NULL AND d.is_active=1 AND d.deleted_at IS NULL
             AND (COALESCE(p.project_division_id,(SELECT division_id FROM project_groups WHERE id=p.group_id))=d.id
                  OR EXISTS(SELECT 1 FROM project_collaboration_divisions pcd WHERE pcd.project_id=p.id AND pcd.division_id=d.id)),FALSE)
         FROM projects p
         JOIN project_lab_links pll ON pll.project_id=p.id AND pll.group_id=?2
         JOIN project_groups pg ON pg.id=pll.group_id
         LEFT JOIN divisions d ON d.id=pg.division_id
         WHERE p.id=?1 AND p.is_active=1 AND p.deleted_at IS NULL AND pg.deleted_at IS NULL
           AND ((COALESCE(p.project_status,'ongoing')='ongoing' AND d.is_active=1 AND d.deleted_at IS NULL
                 AND (COALESCE(p.project_division_id,(SELECT division_id FROM project_groups WHERE id=p.group_id))=d.id
                      OR EXISTS(SELECT 1 FROM project_collaboration_divisions pcd WHERE pcd.project_id=p.id AND pcd.division_id=d.id)))
                OR EXISTS(SELECT 1 FROM sample_info_records sr WHERE sr.id=?3
                  AND COALESCE(sr.execution_group_id,sr.group_id,(SELECT id FROM project_groups WHERE name=sr.lab_name AND deleted_at IS NULL))=pg.id
                  AND CASE WHEN sr.project_id IS NOT NULL THEN sr.project_id=p.id ELSE sr.project_name=p.name END))
         FOR SHARE OF p,pll,pg",
        postgres_compat::params![project_id,group_id,source_record_id],
        |row| Ok((row.get::<_, Option<i64>>(0)?,row.get::<_, bool>(1)?)),
    ).optional()?;
    let Some((target_division, standard_target)) = target else {
        return Err(AppError::Validation(
            "标准项目或实验室已变化，请重新选择".into(),
        ));
    };
    if target_division != division_id {
        return Err(AppError::Validation("执行部门已变化，请重新选择".into()));
    }
    if standard_target {
        let valid_division = conn.query_row(
            "SELECT id FROM divisions WHERE id=?1 AND is_active=1 AND deleted_at IS NULL FOR SHARE",
            postgres_compat::params![division_id], |row| row.get::<_, i64>(0),
        ).optional()?;
        if valid_division.is_none() {
            return Err(AppError::Validation("执行部门已停用，请重新选择".into()));
        }
    }

    if let Some(method_id) = method_id {
        let valid_method = conn.query_row(
            "SELECT m.instrument_id FROM methods m
             LEFT JOIN instruments i ON i.id=m.instrument_id
             WHERE m.id=?1 AND m.is_active=1 AND m.deleted_at IS NULL
               AND (m.instrument_id IS NULL OR (i.id IS NOT NULL AND i.is_active=1 AND i.deleted_at IS NULL))
             FOR SHARE OF m",
            [method_id],
            |row| row.get::<_, Option<i64>>(0),
        ).optional()?;
        if valid_method.is_none() {
            return Err(AppError::Validation(
                "检测方法不存在、已停用，或绑定仪器不可用".into(),
            ));
        }
        if let Some(instrument_id) = valid_method.flatten() {
            let valid_instrument = conn.query_row(
                "SELECT id FROM instruments WHERE id=?1 AND is_active=1 AND deleted_at IS NULL FOR SHARE",
                [instrument_id], |row| row.get::<_, i64>(0),
            ).optional()?;
            if valid_instrument.is_none() {
                return Err(AppError::Validation("绑定仪器已停用，请重新选择".into()));
            }
        }
    }
    Ok(())
}

/// 只按持久化来源和未变化的计量/人员归属识别样品元数据编辑，客户端不能声明例外。
pub(crate) fn sample_workload_bindings_unchanged(
    conn: &postgres_compat::Connection,
    id: i64,
    body: &RecordUpdate,
) -> Result<bool> {
    conn.query_row(
        "SELECT project_id,method_id,group_id,division_id,user_name,subject_user_id,
                source_type IN ('sample_info_sample','sample_info') AND source_record_id>0
                  AND EXISTS(SELECT 1 FROM sample_info_records sr WHERE sr.id=work_records.source_record_id),
                source_type,source_record_id
         FROM work_records WHERE id=?1",
        [id],
        |row| {
            let project_id: i64 = row.get(0)?;
            let method_id: Option<i64> = row.get(1)?;
            let group_id: Option<i64> = row.get(2)?;
            let division_id: Option<i64> = row.get(3)?;
            let user_name: String = row.get(4)?;
            let subject_user_id: Option<i64> = row.get(5)?;
            let valid_source = row.get::<_, Option<bool>>(6)?.unwrap_or(false);
            let source_type: Option<String> = row.get(7)?;
            let source_record_id: Option<i64> = row.get(8)?;
            // Handler 的来源字段不可由 JSON 反序列化；有内部快照时连 NULL 绑定也须完全相同。
            let expected_snapshot = body.source_type.is_some();
            let same_id = |requested: Option<i64>, stored: Option<i64>| {
                if expected_snapshot { requested == stored } else { requested.is_none_or(|value| stored == Some(value)) }
            };
            Ok(valid_source
                && body.project_id.is_none_or(|value| project_id == value)
                && same_id(body.method_id,method_id)
                && same_id(body.group_id,group_id)
                && same_id(body.division_id,division_id)
                && body.user_name.as_ref().is_none_or(|value| &user_name == value)
                && same_id(body.sender_user_id,subject_user_id)
                && body.source_type.as_ref().is_none_or(|value| source_type.as_ref() == Some(value))
                && body.source_record_id.is_none_or(|value| source_record_id == Some(value)))
        },
    )
    .map_err(Into::into)
}

pub(crate) fn metering_bindings_unchanged(
    conn: &postgres_compat::Connection,
    id: i64,
    body: &RecordUpdate,
) -> Result<bool> {
    conn.query_row(
        "SELECT project_id,method_id,group_id,division_id,user_name,subject_user_id,
                COALESCE(labflow_try_jsonb(extra_fields)->>'metering_override','')='true'
         FROM work_records WHERE id=?1",
        [id],
        |row| {
            let project_id: i64 = row.get(0)?;
            let method_id: Option<i64> = row.get(1)?;
            let group_id: Option<i64> = row.get(2)?;
            let division_id: Option<i64> = row.get(3)?;
            let user_name: String = row.get(4)?;
            let subject_user_id: Option<i64> = row.get(5)?;
            Ok(row.get::<_, bool>(6)?
                && body.project_id.is_none_or(|value| project_id == value)
                && body.method_id.is_none_or(|value| method_id == Some(value))
                && body.group_id.is_none_or(|value| group_id == Some(value))
                && body
                    .division_id
                    .is_none_or(|value| division_id == Some(value))
                && body
                    .user_name
                    .as_ref()
                    .is_none_or(|value| &user_name == value)
                && body
                    .sender_user_id
                    .is_none_or(|value| subject_user_id == Some(value)))
        },
    )
    .map_err(Into::into)
}

/// Use the same end-of-day convention as workload exports. Invalid legacy row
/// timestamps are kept without a range and excluded safely when a range is set.
pub(crate) fn work_record_date_bounds(
    start: Option<&str>,
    end: Option<&str>,
) -> Result<(Option<String>, Option<String>)> {
    let start = start
        .filter(|value| !value.trim().is_empty())
        .map(|value| super::rd_record_repo::date_bound(value, false).map(|bound| bound.0))
        .transpose()?;
    let end = end
        .filter(|value| !value.trim().is_empty())
        .map(|value| {
            super::rd_record_repo::date_bound(
                &crate::api::export_data::end_of_day_bound(value),
                false,
            )
            .map(|bound| bound.0)
        })
        .transpose()?;
    if let (Some(start), Some(end)) = (&start, &end) {
        if start > end {
            return Err(AppError::Validation("开始时间不能晚于结束时间".into()));
        }
    }
    Ok((start, end))
}

pub fn list(
    pool: &DbPool,
    project_id: Option<i64>,
    group_id: Option<i64>,
    subject_user_id: Option<i64>,
    created_by_user_id: Option<i64>,
    user_name: Option<&str>,
    division_id: Option<i64>,
    start: Option<&str>,
    end: Option<&str>,
    page: i64,
    page_size: i64,
    include_deleted: bool,
    allowed_division_ids: Option<&[i64]>,
    detection_division_ids: Option<&str>,
    sending_division_ids: Option<&str>,
    include_pending_ownership: bool,
) -> Result<(Vec<RecordResponse>, i64)> {
    list_with_target(
        pool,
        project_id,
        group_id,
        subject_user_id,
        created_by_user_id,
        user_name,
        division_id,
        start,
        end,
        page,
        page_size,
        include_deleted,
        allowed_division_ids,
        detection_division_ids,
        sending_division_ids,
        include_pending_ownership,
        None,
        None,
    )
}

pub fn list_with_target(
    pool: &DbPool,
    project_id: Option<i64>,
    group_id: Option<i64>,
    subject_user_id: Option<i64>,
    created_by_user_id: Option<i64>,
    user_name: Option<&str>,
    division_id: Option<i64>,
    start: Option<&str>,
    end: Option<&str>,
    page: i64,
    page_size: i64,
    include_deleted: bool,
    allowed_division_ids: Option<&[i64]>,
    detection_division_ids: Option<&str>,
    sending_division_ids: Option<&str>,
    include_pending_ownership: bool,
    record_id: Option<i64>,
    step_detection_id: Option<i64>,
) -> Result<(Vec<RecordResponse>, i64)> {
    if record_id.is_some_and(|id| id <= 0) || step_detection_id.is_some_and(|id| id <= 0) {
        return Err(AppError::Validation("记录定位标识无效".into()));
    }
    let (start, end) = work_record_date_bounds(start, end)?;
    let conn = pool.get()?;
    let mut clauses = vec![];
    let mut params: Vec<Box<dyn postgres_compat::types::ToSql>> = vec![];
    let detection_ids = parse_dimension_ids(detection_division_ids, "检测部门")?;
    let sending_ids = parse_dimension_ids(sending_division_ids, "送样部门")?;
    if let Some(id) = record_id {
        clauses.push(format!("wr.id={id}"));
    }
    if let Some(id) = step_detection_id {
        clauses.push(format!("EXISTS(SELECT 1 FROM step_work_entries entry WHERE entry.work_record_id=wr.id AND entry.detection_id={id})"));
    }
    if !include_deleted {
        clauses.push("wr.deleted_at IS NULL".to_string());
    }
    if !include_pending_ownership {
        clauses.push("wr.ownership_status<>'pending_confirmation'".to_string());
    }
    if let Some(value) = project_id {
        clauses.push(format!("wr.project_id={value}"));
    }
    if let Some(value) = group_id {
        clauses.push(format!("wr.group_id={value}"));
    }
    if let Some(value) = division_id {
        clauses.push(format!(
            "{}={value}",
            authz_service::work_record_authorization_division_sql("wr")
        ));
    }
    if let Some(ids) = allowed_division_ids {
        if ids.is_empty() {
            clauses.push("1=0".to_string());
        } else {
            let values = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
            clauses.push(format!(
                "{} IN ({values})",
                authz_service::work_record_authorization_division_sql("wr")
            ));
        }
    }
    if let Some(ids) = detection_ids {
        if ids.is_empty() {
            clauses.push("1=0".to_string());
        } else {
            let values = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
            clauses.push(format!("wr.detection_division_id IN ({values})"));
        }
    }
    if let Some(ids) = sending_ids {
        if ids.is_empty() {
            clauses.push("1=0".to_string());
        } else {
            let values = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
            clauses.push(format!(
                "{} IN ({values})",
                authz_service::work_record_sending_division_sql("wr")
            ));
        }
    }
    if let Some(value) = subject_user_id {
        clauses.push(format!("wr.subject_user_id={value}"));
    }
    if let Some(value) = created_by_user_id {
        clauses.push(format!("wr.created_by_user_id={value}"));
    }
    if let Some(value) = user_name {
        let i = params.len() + 1;
        clauses.push(format!("wr.user_name=?{i}"));
        params.push(Box::new(value.to_string()));
    }
    if let Some(value) = start {
        let i = params.len() + 1;
        clauses.push(format!(
            "wr.recorded_at_ts>=CAST(CAST(?{i} AS TEXT) AS timestamp)"
        ));
        params.push(Box::new(value));
    }
    if let Some(value) = end {
        let i = params.len() + 1;
        clauses.push(format!(
            "wr.recorded_at_ts<=CAST(CAST(?{i} AS TEXT) AS timestamp)"
        ));
        params.push(Box::new(value));
    }
    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    let sql = format!(
        "{} {} ORDER BY wr.recorded_at_ts DESC NULLS LAST,wr.id DESC LIMIT {} OFFSET {}",
        SELECT_RECORD,
        where_sql,
        page_size,
        (page - 1) * page_size
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
        map_record,
    )?;
    let items = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    let count: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM work_records wr {}", where_sql),
        postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
        |row| row.get(0),
    )?;
    Ok((items, count))
}

pub fn parse_dimension_ids(raw: Option<&str>, label: &str) -> Result<Option<Vec<i64>>> {
    let Some(raw) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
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
    Ok(Some(ids))
}

pub(crate) fn get_by_id_on_conn(
    conn: &postgres_compat::Connection,
    id: i64,
) -> Result<RecordResponse> {
    conn.query_row(
        &format!("{} WHERE wr.id=?1", SELECT_RECORD),
        [id],
        map_record,
    )
    .map_err(|error| match error {
        postgres_compat::Error::QueryReturnedNoRows => AppError::NotFound("记录不存在".into()),
        _ => error.into(),
    })
}

pub fn get_by_id(pool: &DbPool, id: i64) -> Result<RecordResponse> {
    let conn = pool.get()?;
    get_by_id_on_conn(&conn, id)
}

pub(crate) fn get_by_ids_on_conn(
    conn: &postgres_compat::Connection,
    ids: &[i64],
) -> Result<Vec<RecordResponse>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = (1..=ids.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(",");
    let mut stmt = conn.prepare(&format!("{SELECT_RECORD} WHERE wr.id IN ({placeholders})"))?;
    let rows = stmt.query_map(postgres_compat::params_from_iter(ids.iter()), map_record)?;
    Ok(rows.collect::<postgres_compat::Result<Vec<_>>>()?)
}

pub fn source_quantity(pool: &DbPool, source_type: &str, source_record_id: i64) -> Result<i32> {
    let conn = pool.get()?;
    if let Some(quantity) = step_source_quantity(&conn, source_type, source_record_id)? {
        return Ok(quantity);
    }
    let quantity = conn.query_row(
        "SELECT COALESCE(SUM(quantity),0)::BIGINT FROM work_records WHERE source_type=?1 AND source_record_id=?2 AND deleted_at IS NULL",
        postgres_compat::params![source_type, source_record_id],
        |row| row.get::<_, i64>(0),
    )?;
    i32::try_from(quantity).map_err(|_| {
        AppError::Validation("来源累计工作量数量超出支持范围，请联系管理员核对".into())
    })
}

pub fn exists_source(pool: &DbPool, source_type: &str, source_record_id: i64) -> Result<bool> {
    let conn = pool.get()?;
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM work_records WHERE source_type=?1 AND source_record_id=?2 AND deleted_at IS NULL)", postgres_compat::params![source_type,source_record_id], |row| row.get(0))?)
}

pub fn source_fully_recorded(
    pool: &DbPool,
    source_type: &str,
    source_record_id: i64,
    required_quantity: i32,
) -> Result<bool> {
    Ok(source_quantity(pool, source_type, source_record_id)? >= required_quantity)
}

/// 样品信息登记历史版本曾使用过 `sample_info` 作为来源类型；保留兼容判断，
/// 让升级后的列表仍能识别已经录入过的工作量。
pub fn sample_info_source_quantity(pool: &DbPool, source_record_id: i64) -> Result<i32> {
    let conn = pool.get()?;
    if let Some(quantity) = step_source_quantity(&conn, "sample_info_sample", source_record_id)? {
        return Ok(quantity);
    }
    let quantity = conn.query_row(
        "SELECT COALESCE(SUM(quantity),0)::BIGINT FROM work_records WHERE source_type IN ('sample_info_sample','sample_info') AND source_record_id=?1 AND deleted_at IS NULL",
        [source_record_id],
        |row| row.get::<_, i64>(0),
    )?;
    i32::try_from(quantity).map_err(|_| {
        AppError::Validation("来源累计工作量数量超出支持范围，请联系管理员核对".into())
    })
}

pub fn exists_sample_info_source(pool: &DbPool, source_record_id: i64) -> Result<bool> {
    let conn = pool.get()?;
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM work_records WHERE source_type IN ('sample_info_sample','sample_info') AND source_record_id=?1 AND deleted_at IS NULL)", [source_record_id], |row| row.get(0))?)
}

fn step_source_quantity(
    conn: &postgres_compat::Connection,
    source_type: &str,
    source_record_id: i64,
) -> Result<Option<i32>> {
    let kind = if source_type == "sample_info" {
        "sample_info_sample"
    } else {
        source_type
    };
    let quantity: Option<i64> = conn.query_row(
        "SELECT (SELECT d.completed_quantity_cached FROM step_detections d WHERE d.source_type=?1 AND d.source_record_id=?2 AND NOT d.superseded)",
        postgres_compat::params![kind, source_record_id],
        |row| row.get(0),
    )?;
    quantity
        .map(|value| {
            i32::try_from(value)
                .map_err(|_| AppError::Validation("来源累计数量超出支持范围".into()))
        })
        .transpose()
}

/// 所有增加来源工作量的操作先锁来源行，再锁工作记录，统一串行校验累计数量。
pub(crate) fn lock_source_capacity(
    conn: &postgres_compat::Connection,
    source_type: Option<&str>,
    source_record_id: Option<i64>,
) -> Result<Option<i64>> {
    let (Some(source_type), Some(source_record_id)) = (source_type, source_record_id) else {
        return Ok(None);
    };
    let source_table = match source_type {
        "rd_sample" => "rd_work_records",
        // 历史数据用 sample_info 作为来源类型，与 sample_info_source_quantity 的兼容口径一致。
        "sample_info_sample" | "sample_info" => "sample_info_records",
        _ => return Ok(None),
    };
    let source_quantity: Option<i64> = conn
        .query_row(
            &format!("SELECT quantity FROM {source_table} WHERE id=?1 FOR UPDATE"),
            [source_record_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(source_quantity)
}

pub(crate) fn ensure_source_has_no_workload(
    conn: &postgres_compat::Connection,
    source_type: &str,
    source_id: i64,
) -> Result<()> {
    let type_cond = if source_type == "sample_info_sample" {
        "source_type IN ('sample_info_sample','sample_info')"
    } else {
        "source_type=?2"
    };
    let linked: bool = if source_type == "sample_info_sample" {
        conn.query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM work_records WHERE source_record_id=?1 AND {type_cond} AND deleted_at IS NULL)"
            ),
            [source_id],
            |row| row.get(0),
        )?
    } else {
        conn.query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM work_records WHERE source_record_id=?1 AND {type_cond} AND deleted_at IS NULL)"
            ),
            postgres_compat::params![source_id, source_type],
            |row| row.get(0),
        )?
    };
    if linked {
        return Err(AppError::Conflict(
            "来源仍有关联工作量，请先处理关联记录".into(),
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn ensure_available_source_quantity(
    conn: &postgres_compat::Connection,
    source_type: Option<&str>,
    source_record_id: Option<i64>,
    source_capacity: Option<i64>,
    requested_quantity: i32,
    excluded_record_id: Option<i64>,
    previous_quantity: Option<i32>,
) -> Result<()> {
    if requested_quantity <= 0 {
        return Err(AppError::Validation("数量必须大于0".into()));
    }
    let (Some(source_type), Some(source_record_id)) = (source_type, source_record_id) else {
        return Ok(());
    };
    if !matches!(
        source_type,
        "rd_sample" | "sample_info_sample" | "sample_info"
    ) {
        return Ok(());
    }
    let source_quantity =
        source_capacity.ok_or_else(|| AppError::Validation("取样来源记录不存在".into()))?;
    let recorded: i64 = if source_type == "rd_sample" {
        conn.query_row(
            "SELECT COALESCE(SUM(quantity),0)::BIGINT FROM work_records
             WHERE source_type='rd_sample' AND source_record_id=?1 AND deleted_at IS NULL
               AND (CAST(?2 AS BIGINT) IS NULL OR id<>CAST(?2 AS BIGINT))",
            postgres_compat::params![source_record_id, excluded_record_id],
            |row| row.get(0),
        )?
    } else {
        conn.query_row(
            "SELECT COALESCE(SUM(quantity),0)::BIGINT FROM work_records
             WHERE source_type IN ('sample_info_sample','sample_info')
               AND source_record_id=?1 AND deleted_at IS NULL
               AND (CAST(?2 AS BIGINT) IS NULL OR id<>CAST(?2 AS BIGINT))",
            postgres_compat::params![source_record_id, excluded_record_id],
            |row| row.get(0),
        )?
    };
    let remaining = source_quantity.saturating_sub(recorded).max(0);
    // 历史超量可严格下调；新增、增加和恢复不能扩大异常。
    let reducing_historical_excess = previous_quantity
        .is_some_and(|previous| i64::from(previous) > remaining && requested_quantity < previous);
    if i64::from(requested_quantity) > remaining && !reducing_historical_excess {
        return Err(AppError::Validation(format!(
            "本次录入数量不能超过剩余数量 {remaining}"
        )));
    }
    Ok(())
}

pub(crate) fn guard_existing_source_quantity(
    conn: &postgres_compat::Connection,
    id: i64,
    requested_quantity: Option<i32>,
    restoring: bool,
) -> Result<()> {
    // 来源关联不可编辑，先读关联后遵循来源行 → 工作记录行的统一锁顺序。
    let (source_type, source_record_id): (Option<String>, Option<i64>) = conn
        .query_row(
            "SELECT source_type,source_record_id FROM work_records WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("记录不存在".into()))?;
    let step_detection = crate::repo::step_detection_repo::detection_for_record(conn, id)?;
    let source_capacity = if requested_quantity.is_some() || restoring || step_detection.is_some() {
        lock_source_capacity(conn, source_type.as_deref(), source_record_id)?
    } else {
        None
    };
    if let Some(detection_id) = step_detection {
        conn.query_row(
            "SELECT id FROM step_detections WHERE id=?1 FOR UPDATE",
            [detection_id],
            |row| row.get::<_, i64>(0),
        )?;
    }
    let (quantity, deleted_at): (i32, Option<String>) = conn
        .query_row(
            "SELECT quantity,deleted_at FROM work_records WHERE id=?1 FOR UPDATE",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("记录不存在".into()))?;
    if restoring && deleted_at.is_none() {
        return Err(AppError::Validation("记录未被删除，无需恢复".into()));
    }
    if restoring {
        let source_table = match source_type.as_deref() {
            Some("rd_sample") => Some("rd_work_records"),
            Some("sample_info_sample" | "sample_info") => Some("sample_info_records"),
            _ => None,
        };
        if let (Some(table), Some(source_id)) = (source_table, source_record_id) {
            let active: bool = match table {
                "rd_work_records" => conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM rd_work_records WHERE id=?1 AND deleted_at IS NULL AND status='已取样' AND sampled_at IS NOT NULL)",
                    [source_id], |row| row.get(0))?,
                "sample_info_records" => conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sample_info_records WHERE id=?1 AND deleted_at IS NULL AND sampled_at IS NOT NULL AND status IN ('待检测','已检测'))",
                    [source_id], |row| row.get(0))?,
                _ => false,
            };
            if !active {
                return Err(AppError::Conflict(
                    "请先恢复来源记录，再恢复关联工作量".into(),
                ));
            }
        }
    }
    if !restoring && deleted_at.is_some() {
        return Err(AppError::Validation("记录已被删除，无法编辑".into()));
    }
    if let Some(requested) = requested_quantity {
        if requested <= 0 {
            return Err(AppError::Validation("数量必须大于0".into()));
        }
        if step_detection.is_some() {
            if requested != quantity && !restoring {
                crate::repo::step_detection_repo::guard_quantity_edit(conn, id, requested)?;
            }
            return Ok(());
        }
        // 仅修改元数据时，历史累计超量或来源已清理不应阻止编辑。
        if requested == quantity && !restoring {
            return Ok(());
        }
    } else if !restoring || step_detection.is_some() {
        return Ok(());
    }
    ensure_available_source_quantity(
        conn,
        source_type.as_deref(),
        source_record_id,
        source_capacity,
        requested_quantity.unwrap_or(quantity),
        Some(id),
        (!restoring).then_some(quantity),
    )
}

pub fn create(pool: &DbPool, body: &RecordCreate, operator: &str) -> Result<RecordResponse> {
    create_inner(pool, body, operator, true, None)
}

/// 样品工作量标准关联独立于登记原文；自定义仅在 method_id 为空时生效。
pub fn create_sample_workload(
    pool: &DbPool,
    body: &RecordCreate,
    operator: &str,
    custom: Option<(&str, Option<&str>)>,
) -> Result<RecordResponse> {
    create_inner(pool, body, operator, false, custom)
}

pub(crate) fn refresh_classification_snapshots(
    conn: &postgres_compat::Connection,
    id: i64,
) -> Result<()> {
    // 新记录和换方法时捕获分类；配置改变不重写历史记录或工作量系数。
    let categories = serde_json::to_string(
        &crate::repo::settings_repo::workload_auxiliary_categories_on_conn(conn)?,
    )
    .map_err(|error| AppError::Internal(error.to_string()))?;
    conn.execute(
        "UPDATE work_records wr SET
          detection_type_snapshot=CASE
            WHEN wr.source_type='auxiliary_work' OR wr.instrument_type_snapshot='辅助工作'
              OR EXISTS(SELECT 1 FROM method_type_links ml JOIN method_types mt ON mt.id=ml.method_type_id
                        WHERE ml.method_id=wr.method_id AND mt.name='辅助工作') THEN '辅助工作'
            ELSE COALESCE((SELECT string_agg(DISTINCT mt.name,'、' ORDER BY mt.name)
                           FROM method_type_links ml JOIN method_types mt ON mt.id=ml.method_type_id
                           WHERE ml.method_id=wr.method_id),NULLIF(wr.instrument_type_snapshot,''),'未分类') END,
          auxiliary_type_snapshot=CASE
            WHEN wr.source_type='auxiliary_work' OR wr.instrument_type_snapshot='辅助工作'
              OR EXISTS(SELECT 1 FROM method_type_links ml JOIN method_types mt ON mt.id=ml.method_type_id
                        WHERE ml.method_id=wr.method_id AND mt.name='辅助工作') THEN
              COALESCE((SELECT COALESCE(NULLIF(awr.auxiliary_type_snapshot,''),
                         NULLIF(CAST(CAST(?2 AS TEXT) AS JSONB)->>('item:' || awr.auxiliary_work_item_id),''),'未分类')
                        FROM auxiliary_work_records awr WHERE wr.source_type='auxiliary_work' AND awr.id=wr.source_record_id),
                       NULLIF(CAST(CAST(?2 AS TEXT) AS JSONB)->>('method:' || wr.method_id),''),'未分类')
            ELSE '' END
         WHERE wr.id=?1",
        postgres_compat::params![id,categories],
    )?;
    Ok(())
}

fn create_inner(
    pool: &DbPool,
    body: &RecordCreate,
    operator: &str,
    strict_bindings: bool,
    custom: Option<(&str, Option<&str>)>,
) -> Result<RecordResponse> {
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let step_selection = body
        .extra_fields
        .as_ref()
        .and_then(|value| value.get("step_work"))
        .filter(|value| !value.is_null())
        .map(|value| {
            serde_json::from_value::<crate::repo::step_detection_repo::StepSelection>(value.clone())
                .map_err(|_| AppError::Validation("检测步骤选择无效".into()))
        })
        .transpose()?;
    let submission = if let Some(key) = step_selection
        .as_ref()
        .and_then(|value| value.submission_id.as_deref())
    {
        let actor: i64 = tx.query_row(
            "SELECT id FROM users WHERE username=?1",
            [operator],
            |row| row.get(0),
        )?;
        let mut payload =
            serde_json::to_value(body).map_err(|error| AppError::Internal(error.to_string()))?;
        if body.recorded_at_defaulted {
            if let Some(object) = payload.as_object_mut() {
                object.insert("recorded_at".into(), serde_json::Value::Null);
            }
        }
        let submission = crate::repo::submission_repo::Submission::new(key, &payload)?;
        if let Some(id) = submission.replay_on_conn(&tx, actor, "step_work")? {
            return get_by_id_on_conn(&tx, id);
        }
        Some((submission, actor))
    } else {
        None
    };
    let source_capacity =
        lock_source_capacity(&tx, body.source_type.as_deref(), body.source_record_id)?;
    let rd_source = if body.source_type.as_deref() == Some("rd_sample") {
        let source = tx.query_row(
            "SELECT project_id,method_id,COALESCE(NULLIF(method_name_snapshot,''),
                       (SELECT COALESCE(NULLIF(full_name,''),name) FROM methods WHERE id=rd_work_records.method_id),''),group_id,division_id,
                    deleted_at IS NULL AND status='已取样' AND sampled_at IS NOT NULL
             FROM rd_work_records WHERE id=?1", postgres_compat::params![body.source_record_id],
            |row| Ok((row.get::<_,i64>(0)?,row.get::<_,Option<i64>>(1)?,row.get::<_,String>(2)?,row.get::<_,Option<i64>>(3)?,row.get::<_,Option<i64>>(4)?,row.get::<_,bool>(5)?)),
        )?;
        if !source.5
            || source.0 != body.project_id
            || source.3 != body.group_id
            || source.4 != body.division_id
            || body
                .original_method_id
                .is_some_and(|method| Some(method) != source.1)
        {
            return Err(AppError::Validation(
                "研发送样来源已变化，请重新打开工作量弹窗".into(),
            ));
        }
        Some(source)
    } else {
        None
    };
    let rd_method_selected = rd_source.is_some()
        && (body.original_method_id.is_some()
            || body
                .extra_fields
                .as_ref()
                .and_then(|fields| fields.get("actual_method_selected"))
                .and_then(|value| value.as_bool())
                == Some(true));
    let method_configuration = body
        .method_id
        .map(|id| crate::repo::method_repo::lock_method_configuration(&tx, id))
        .transpose()?;
    if let Some(expected) = body.method_config_revision.as_deref() {
        if method_configuration
            .as_ref()
            .is_none_or(|method| method.method_config_revision != expected)
        {
            return Err(AppError::Validation(
                "方法配置已变化，请重新加载方法并核对系数、倍率和单价后确认".into(),
            ));
        }
    }
    if body
        .multiplier_source
        .as_deref()
        .is_some_and(|source| !matches!(source, "method" | "manual"))
    {
        return Err(AppError::Validation("金额倍率来源无效".into()));
    }
    if strict_bindings {
        let submitted_method = if rd_method_selected {
            None
        } else {
            body.original_method_id.or(body.method_id)
        };
        validate_record_bindings(&tx, body.project_id, submitted_method, body.group_id)?;
        if body.original_method_id.is_some() || rd_method_selected {
            let actual_method_id = body
                .method_id
                .ok_or_else(|| AppError::Validation("请选择实际计量方法".into()))?;
            if rd_source
                .as_ref()
                .is_some_and(|source| source.1 == Some(actual_method_id))
            {
                if crate::repo::method_repo::rd_source_method(&tx, actual_method_id)?.is_none() {
                    return Err(AppError::Validation(
                        "原送样方法已停用，请选择有效的实际计量方法".into(),
                    ));
                }
            } else {
                crate::repo::method_repo::validate_metering_method(
                    &tx,
                    actual_method_id,
                    body.division_id,
                    body.group_id,
                )?;
            }
        }
    } else {
        let source_id = body
            .source_record_id
            .ok_or_else(|| AppError::Validation("缺少样品来源".into()))?;
        let editable: bool = tx.query_row(
            "SELECT deleted_at IS NULL AND sampled_at IS NOT NULL AND status IN ('待检测','已检测')
             FROM sample_info_records WHERE id=?1",
            [source_id], |row| row.get(0),
        ).optional()?.unwrap_or(false);
        if !matches!(
            body.source_type.as_deref(),
            Some("sample_info_sample" | "sample_info")
        ) || !editable
        {
            return Err(AppError::Validation(
                "样品来源已变化，当前不可录入工作量".into(),
            ));
        }
        if let Some(expected) = body
            .extra_fields
            .as_ref()
            .and_then(|value| value.get("source_access_snapshot"))
        {
            let current = tx.query_row(
                "SELECT division_id,execution_division_id,type_key,group_id,execution_group_id
                 FROM sample_info_records WHERE id=?1", [source_id], |row| {
                    Ok(serde_json::json!({"division_id":row.get::<_,Option<i64>>(0)?,
                        "execution_division_id":row.get::<_,Option<i64>>(1)?,"type_key":row.get::<_,String>(2)?,
                        "group_id":row.get::<_,Option<i64>>(3)?,"execution_group_id":row.get::<_,Option<i64>>(4)?}))
                },
            )?;
            if &current != expected {
                return Err(AppError::Validation(
                    "样品授权信息已变化，请重新打开工作量弹窗".into(),
                ));
            }
        }
        validate_sample_workload_bindings(
            &tx,
            body.project_id,
            body.method_id,
            body.group_id,
            body.division_id,
            source_id,
        )?;
    }
    let multiplier = if body.multiplier_source.as_deref() == Some("method") {
        method_configuration
            .as_ref()
            .map(|method| method.multiplier)
            .or(body.multiplier)
    } else {
        body.multiplier
    };
    if multiplier.is_some_and(|value| !value.is_finite() || value < 0.0) {
        return Err(AppError::Validation("单价倍率必须为有限的非负数".into()));
    }
    let selected_templates = step_selection.as_ref().map(|selection| {
        if selection.template_ids.is_empty() {
            vec![selection.template_id]
        } else {
            selection.template_ids.clone()
        }
    });
    if let Some(ids) = &selected_templates {
        let unique: std::collections::HashSet<_> = ids.iter().copied().collect();
        if ids.is_empty()
            || ids.len() > 100
            || unique.len() != ids.len()
            || !ids.contains(&step_selection.as_ref().unwrap().template_id)
            || (ids.len() > 1 && step_selection.as_ref().unwrap().rework)
        {
            return Err(AppError::Validation(
                "步骤选择无效；返工请逐步骤录入".into(),
            ));
        }
    }
    let step = crate::repo::step_detection_repo::prepare(
        &tx,
        body.source_type.as_deref(),
        body.source_record_id,
        source_capacity,
        body.method_id,
        body.project_id,
        body.group_id,
        multiplier,
        operator,
        body.quantity,
        step_selection,
    )?;
    if step.is_none() {
        ensure_available_source_quantity(
            &tx,
            body.source_type.as_deref(),
            body.source_record_id,
            source_capacity,
            body.quantity,
            None,
            None,
        )?;
    } else if body.quantity <= 0 {
        return Err(AppError::Validation("数量必须大于0".into()));
    }
    let steps = if let (Some(step), Some(ids)) = (step, selected_templates) {
        let mut steps = Vec::new();
        let candidates: Vec<(i64, i64, f64)> = tx.prepare(
            "SELECT template_id,id,coefficient_snapshot FROM detection_steps WHERE detection_id=?1 ORDER BY sort_order,id"
        )?.query_map([step.detection_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)))?
            .collect::<postgres_compat::Result<_>>()?;
        for (template, step_id, coefficient) in candidates {
            if ids.contains(&template) {
                steps.push(Some(crate::repo::step_detection_repo::PreparedStep {
                    detection_id: step.detection_id,
                    group_id: step.group_id,
                    step_id,
                    coefficient,
                    multiplier: step.multiplier,
                    rework: step.rework,
                    extra_charge: step.extra_charge,
                    sample_start: step.sample_start,
                }));
            }
        }
        if steps.len() != ids.len() {
            return Err(AppError::Validation(
                "所选步骤不属于该检测，请刷新后重试".into(),
            ));
        }
        steps
    } else {
        vec![None]
    };
    let mut first_id = None;
    for step in steps {
        let multiplier = step.as_ref().map(|step| step.multiplier).or(multiplier);
        let coefficient = match &step {
            Some(step) => step.coefficient,
            None => workload_coefficient(&tx, body.project_id, body.method_id)?,
        };
        let pending_business_no = format!("WK-PENDING-{}", uuid::Uuid::new_v4());
        // 自定义录入时用方法库为空，方法/仪器快照回退到手工填写的名称。
        let custom_method = custom.map(|(name, _)| name).unwrap_or("");
        let custom_instrument = custom.and_then(|(_, instrument)| instrument).unwrap_or("");
        let mut captured_fields = body
            .extra_fields
            .clone()
            .filter(serde_json::Value::is_object)
            .unwrap_or_else(|| serde_json::json!({}));
        if body.original_method_id.is_some() || rd_method_selected {
            captured_fields["metering_override"] = serde_json::json!(true);
        }
        if let Some(method) = method_configuration
            .as_ref()
            .filter(|_| body.method_config_revision.is_some() || body.multiplier_source.is_some())
        {
            captured_fields["method_default_multiplier_snapshot"] =
                serde_json::json!(method.multiplier);
            captured_fields["method_config_revision"] =
                serde_json::json!(method.method_config_revision);
        }
        if let Some(source) = &body.multiplier_source {
            captured_fields["multiplier_source"] = serde_json::json!(source);
        }
        if let Some(ref source) = rd_source {
            captured_fields["source_method_id"] = serde_json::json!(source.1);
            captured_fields["source_method_name"] = serde_json::json!(source.2);
        }
        let extra_fields = serde_json::to_string(&captured_fields)
            .map_err(|error| AppError::Internal(error.to_string()))?;

        // v0.3.26 性能优化：将子查询改为单个 LEFT JOIN，减少查询次数
        let inserted = match tx.execute(
        "INSERT INTO work_records
         (project_id,method_id,user_name,quantity,recorded_at,group_id,division_id,multiplier,high_item,
           project_division_id,project_division_name_snapshot,execution_division_id,execution_division_name_snapshot,execution_group_id,execution_group_name_snapshot,
           project_name_snapshot,lab_name_snapshot,method_name_snapshot,instrument_code_snapshot,instrument_type_snapshot,high_item_snapshot,coefficient_snapshot,duration_minutes_snapshot,
           subject_user_id,created_by_user_id,created_by_username_snapshot,instrument_id_snapshot,
           detection_division_id,detection_division_name_snapshot,
           sending_division_id,sending_division_name_snapshot,sending_group_id,sending_group_name_snapshot,
            source_type,source_record_id,extra_fields,business_no)
         SELECT ?1,?2,?3,?4,?5,?6,?7,
                COALESCE(?8,m.multiplier,1.0),
                COALESCE(?9,p.high_item),p.project_division_id,COALESCE(p.project_division_name_snapshot,''),
                COALESCE(?7,pg.division_id),COALESCE(d.name,''),?6,COALESCE(pg.name,''),
                p.name,COALESCE(pg.name,''),
                COALESCE(NULLIF(m.full_name,''),m.name,NULLIF(?14,''),''),
                COALESCE(i.code,NULLIF(?15,''),''),
                COALESCE(i.instrument_type,''),
                COALESCE(?9,p.high_item,''),?17,m.duration_minutes,
                COALESCE(?10,subject.id),
                creator.id,?11,
                m.instrument_id,
                subject.division_id,COALESCE(detection_division.name,''),
                COALESCE(?7,pg.division_id),COALESCE(d.name,''),?6,COALESCE(pg.name,''),?12,?13,?16,?18
         FROM projects p
         LEFT JOIN project_groups pg ON pg.id=?6
         LEFT JOIN divisions d ON d.id=COALESCE(?7,pg.division_id)
         LEFT JOIN methods m ON m.id=?2
         LEFT JOIN instruments i ON i.id=m.instrument_id
         LEFT JOIN users subject ON subject.id=COALESCE(?10,(SELECT id FROM users WHERE username=?3 ORDER BY id LIMIT 1))
         LEFT JOIN divisions detection_division ON detection_division.id=subject.division_id
         LEFT JOIN users creator ON creator.username=?11
         WHERE p.id=?1",
        postgres_compat::params![body.project_id,body.method_id,&body.user_name,body.quantity,&body.recorded_at,
            body.group_id,body.division_id,multiplier,body.high_item,body.sender_user_id,operator,
             body.source_type,body.source_record_id,custom_method,custom_instrument,extra_fields,coefficient,pending_business_no],
    ) {
        Ok(inserted) => inserted,
        Err(error) => return Err(error.into()),
    };
        if inserted == 0 {
            return Err(AppError::Validation("项目不存在".into()));
        }
        let id = tx.last_insert_rowid();
        if let Some(step) = &step {
            crate::repo::step_detection_repo::attach(&tx, id, body.quantity, step)?;
        }
        if !strict_bindings {
            // 计量执行实验室可另选，送样维度仍取锁定的原登记来源。
            tx.execute(
            "UPDATE work_records wr SET
               sending_division_id=COALESCE(sr.execution_division_id,sr.division_id),
               sending_division_name_snapshot=COALESCE(NULLIF(sr.execution_division_name_snapshot,''),sd.name,''),
               sending_group_id=COALESCE(sr.execution_group_id,sr.group_id,
                 (SELECT id FROM project_groups WHERE name=sr.lab_name AND deleted_at IS NULL)),
               sending_group_name_snapshot=sr.lab_name
             FROM sample_info_records sr LEFT JOIN divisions sd ON sd.id=COALESCE(sr.execution_division_id,sr.division_id)
             WHERE wr.id=?1 AND sr.id=?2",
            postgres_compat::params![id,body.source_record_id],
        )?;
        }
        refresh_classification_snapshots(&tx, id)?;
        if let Some(step) = &step {
            // Freeze the accounting scope after source ownership and classification snapshots are resolved.
            tx.execute("UPDATE step_detections d SET accounting_scope=jsonb_build_object(
            'id',w.id,'project_id',w.project_id,'method_id',w.method_id,'group_id',w.group_id,
            'division_id',w.division_id,'execution_division_id',COALESCE(w.execution_division_id,w.division_id,(SELECT division_id FROM project_groups WHERE id=w.group_id),0),
            'detection_division_id',w.detection_division_id,'sending_division_id',COALESCE(w.sending_division_id,w.execution_division_id,w.division_id,(SELECT division_id FROM project_groups WHERE id=w.group_id),0),
            'ownership_status',w.ownership_status,'project_name_snapshot',w.project_name_snapshot,
            'lab_name_snapshot',w.lab_name_snapshot,'method_name_snapshot',w.method_name_snapshot,
            'instrument_code_snapshot',w.instrument_code_snapshot,'instrument_type_snapshot',w.instrument_type_snapshot,
            'detection_type_snapshot',w.detection_type_snapshot,'source_type',w.source_type,'high_item',w.high_item)
            FROM work_records w WHERE d.id=?1 AND w.id=?2 AND d.accounting_scope IS NULL",
            postgres_compat::params![step.detection_id,id])?;
        }
        let business_no = trace_repo::make_business_no("WK", &body.recorded_at, id);
        tx.execute(
            "UPDATE work_records SET business_no=?1 WHERE id=?2",
            postgres_compat::params![business_no, id],
        )?;
        let record = get_by_id_on_conn(&tx, id)?;
        let mut after = snapshot(&record);
        after["extra_fields"] = captured_fields;
        let detail = format!(
            "创建分析检测记录 {}：项目「{}」/ 方法「{}」，数量 {}",
            record.business_no,
            record.project_name,
            record.method_name.as_deref().unwrap_or("未知"),
            record.quantity
        );
        structured_log(
            &tx,
            "create",
            &record,
            operator,
            &detail,
            None,
            Some(&after),
        )?;
        if first_id.is_none() {
            first_id = Some(id);
        }
    }
    let id = first_id.expect("at least one work record");
    if let Some((submission, actor)) = submission {
        submission.remember_on_conn(&tx, actor, "step_work", id)?;
    }
    let record = get_by_id_on_conn(&tx, id)?;
    tx.commit()?;
    Ok(record)
}

pub(crate) fn record_metadata_update_only(body: &RecordUpdate) -> bool {
    body.user_name.is_none()
        && body.sender_user_id.is_none()
        && body.multiplier.is_none()
        && body.project_id.is_none()
        && body.method_id.is_none()
        && body.group_id.is_none()
        && body.division_id.is_none()
        && body.batch_no.is_none()
        && body.high_item.is_none()
        && body.extra_fields.is_none()
        && body.source_type.is_none()
        && body.source_record_id.is_none()
}

pub(crate) fn record_notes_on_conn(conn: &postgres_compat::Connection, id: i64) -> Result<String> {
    Ok(conn.query_row(
        "SELECT COALESCE(NULLIF(labflow_try_jsonb(extra_fields)->>'source_notes',''),extra_info,'') FROM work_records WHERE id=?1",
        [id],
        |row| row.get(0),
    )?)
}

pub fn update(
    pool: &DbPool,
    id: i64,
    body: &RecordUpdate,
    operator: &str,
) -> Result<RecordResponse> {
    update_checked(pool, id, body, operator, None)
}

pub fn update_checked(
    pool: &DbPool,
    id: i64,
    body: &RecordUpdate,
    operator: &str,
    expected_revision: Option<&str>,
) -> Result<RecordResponse> {
    if expected_revision.is_some() && !record_metadata_update_only(body) {
        return Err(AppError::Validation(
            "此入口仅允许修改数量、工作量时间和备注".into(),
        ));
    }
    update_with_revision(pool, id, body, operator, expected_revision)
}

pub(crate) fn update_with_revision(
    pool: &DbPool,
    id: i64,
    body: &RecordUpdate,
    operator: &str,
    expected_revision: Option<&str>,
) -> Result<RecordResponse> {
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    guard_existing_source_quantity(&tx, id, body.quantity, false)?;
    let step_detection = crate::repo::step_detection_repo::detection_for_record(&tx, id)?;
    if step_detection.is_some()
        && (body.project_id.is_some()
            || body.method_id.is_some()
            || body.group_id.is_some()
            || body.division_id.is_some()
            || body.multiplier.is_some()
            || body.extra_fields.is_some())
    {
        return Err(AppError::Validation(
            "多步骤记录不能直接更改方法、归属或计费配置".into(),
        ));
    }
    if let Some(expected) = expected_revision {
        tx.query_row(
            "SELECT id FROM work_records WHERE id=?1 FOR UPDATE",
            [id],
            |row| row.get::<_, i64>(0),
        )?;
        if maintenance_revision_on_conn(&tx, id)? != expected {
            return Err(AppError::Conflict("记录已变化，请刷新后核对再编辑".into()));
        }
    }
    let existing = get_by_id_on_conn(&tx, id)?;
    if existing.deleted_at.is_some() {
        return Err(AppError::Validation("记录已被删除，无法编辑".into()));
    }
    let mut before = snapshot(&existing);
    let previous_notes = record_notes_on_conn(&tx, id)?;
    before["notes"] = serde_json::json!(previous_notes);
    let next_project_id = body.project_id.unwrap_or(existing.project_id);
    let next_method_id = body.method_id.or(existing.method_id);
    let changed_method = if step_detection.is_none() && next_method_id != existing.method_id {
        let configuration = next_method_id
            .map(|id| crate::repo::method_repo::lock_method_configuration(&tx, id))
            .transpose()?;
        let requires_steps: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM method_work_steps WHERE method_id=?1 AND enabled)",
            [next_method_id],
            |row| row.get(0),
        )?;
        if requires_steps {
            return Err(AppError::Validation(
                "新方法需要分步录入，请撤销原记录后重新录入".into(),
            ));
        }
        configuration
    } else {
        None
    };
    let next_group_id = body.group_id.or_else(|| {
        tx.query_row(
            "SELECT group_id FROM work_records WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .ok()
        .flatten()
    });
    let sample_metadata_only = sample_workload_bindings_unchanged(&tx, id, body)?;
    let metering_metadata_only = metering_bindings_unchanged(&tx, id, body)?;
    if body.source_type.is_some() && !sample_metadata_only {
        return Err(AppError::Validation(
            "样品计量绑定或来源已变化，请重新打开记录后编辑".into(),
        ));
    }
    // 常规编辑复核目标绑定；checked元数据不重绑，原行已在同一事务内校验版本。
    if expected_revision.is_none() || !record_metadata_update_only(body) {
        validate_record_bindings(
            &tx,
            next_project_id,
            if sample_metadata_only || metering_metadata_only {
                None
            } else {
                next_method_id
            },
            next_group_id,
        )?;
    }
    let coefficient = if next_method_id != existing.method_id
        || (next_method_id.is_none() && next_project_id != existing.project_id)
    {
        Some(workload_coefficient(&tx, next_project_id, next_method_id)?)
    } else {
        None
    };
    let mut changes = Vec::new();
    if let Some(value) = &body.user_name {
        if value != &existing.user_name
            || body
                .sender_user_id
                .is_some_and(|id| Some(id) != existing.subject_user_id)
        {
            changes.push(format!("人员 {} → {}", existing.user_name, value));
            tx.execute(
                "UPDATE work_records SET user_name=?1,
                 subject_user_id=COALESCE(?3,(SELECT id FROM users WHERE username=?1 ORDER BY id LIMIT 1)),
                 detection_division_id=(SELECT division_id FROM users WHERE id=COALESCE(?3,(SELECT id FROM users WHERE username=?1 ORDER BY id LIMIT 1))),
                 detection_division_name_snapshot=COALESCE((SELECT d.name FROM divisions d WHERE d.id=(SELECT division_id FROM users WHERE id=COALESCE(?3,(SELECT id FROM users WHERE username=?1 ORDER BY id LIMIT 1)))), '')
                 WHERE id=?2",
                postgres_compat::params![value, id, body.sender_user_id],
            )?;
        }
    }
    if let Some(value) = body.quantity {
        if value != existing.quantity {
            changes.push(format!("数量 {} → {}", existing.quantity, value));
            tx.execute(
                "UPDATE work_records SET quantity=?1 WHERE id=?2",
                postgres_compat::params![value, id],
            )?;
        }
    }
    if let Some(value) = &body.recorded_at {
        if value != &existing.recorded_at {
            changes.push(format!("日期 {} → {}", existing.recorded_at, value));
            tx.execute(
                "UPDATE work_records SET recorded_at=?1 WHERE id=?2",
                postgres_compat::params![value, id],
            )?;
        }
    }
    if let Some(value) = &body.notes {
        let notes = value.trim();
        if notes.chars().count() > 2000 || notes.contains('\0') {
            return Err(AppError::Validation(
                "备注不能超过2000个字符或包含无效字符".into(),
            ));
        }
        if notes != previous_notes {
            tx.execute(
                "UPDATE work_records SET extra_info=?1,
                 extra_fields=CASE WHEN jsonb_typeof(labflow_try_jsonb(extra_fields))='object'
                   THEN jsonb_set(labflow_try_jsonb(extra_fields),'{source_notes}',to_jsonb(CAST(?1 AS TEXT)),true)::text
                   ELSE extra_fields END
                 WHERE id=?2",
                postgres_compat::params![notes,id],
            )?;
            changes.push("备注已更新".into());
        }
    }
    if let Some(value) = body.multiplier {
        if (value - existing.multiplier).abs() > f64::EPSILON {
            changes.push(format!(
                "单价倍率 {:.2} → {:.2}",
                existing.multiplier, value
            ));
            tx.execute(
                "UPDATE work_records SET multiplier=?1,
                 extra_fields=CASE WHEN jsonb_typeof(labflow_try_jsonb(extra_fields)->'method_default_multiplier_snapshot')='number'
                   THEN jsonb_set(labflow_try_jsonb(extra_fields),'{multiplier_source}','\"manual\"'::jsonb,true)::text
                   ELSE extra_fields END WHERE id=?2",
                postgres_compat::params![value, id],
            )?;
        }
    }
    if let Some(value) = body.project_id {
        if value != existing.project_id {
            changes.push(format!("项目ID {} → {}", existing.project_id, value));
            tx.execute("UPDATE work_records SET project_id=?1,project_name_snapshot=(SELECT name FROM projects WHERE id=?1),project_division_id=(SELECT project_division_id FROM projects WHERE id=?1),project_division_name_snapshot=COALESCE((SELECT project_division_name_snapshot FROM projects WHERE id=?1),''),high_item_snapshot=COALESCE((SELECT high_item FROM projects WHERE id=?1),'') WHERE id=?2",postgres_compat::params![value,id])?;
        }
    }
    if let Some(value) = body.method_id {
        if Some(value) != existing.method_id {
            changes.push(format!("方法ID {:?} → {}", existing.method_id, value));
            tx.execute("UPDATE work_records SET method_id=?1,method_name_snapshot=COALESCE((SELECT COALESCE(NULLIF(full_name,''),name) FROM methods WHERE id=?1),''),instrument_id_snapshot=(SELECT instrument_id FROM methods WHERE id=?1),instrument_code_snapshot=COALESCE((SELECT i.code FROM methods m JOIN instruments i ON i.id=m.instrument_id WHERE m.id=?1),''),instrument_type_snapshot=COALESCE((SELECT i.instrument_type FROM methods m JOIN instruments i ON i.id=m.instrument_id WHERE m.id=?1),''),duration_minutes_snapshot=(SELECT duration_minutes FROM methods WHERE id=?1) WHERE id=?2",postgres_compat::params![value,id])?;
            refresh_classification_snapshots(&tx, id)?;
            if let Some(configuration) = &changed_method {
                let billing_snapshot = serde_json::json!({"method_default_multiplier_snapshot":configuration.multiplier,
                    "method_config_revision":configuration.method_config_revision,
                    "multiplier_source":if body.multiplier.unwrap_or(existing.multiplier) == configuration.multiplier { "method" } else { "manual" }});
                tx.execute("UPDATE work_records SET extra_fields=(CASE WHEN jsonb_typeof(labflow_try_jsonb(extra_fields))='object' THEN labflow_try_jsonb(extra_fields) ELSE '{}'::jsonb END || CAST(CAST(?1 AS TEXT) AS JSONB))::TEXT WHERE id=?2", postgres_compat::params![billing_snapshot.to_string(),id])?;
            }
        }
    }
    if let Some(coefficient) = coefficient {
        tx.execute(
            "UPDATE work_records SET coefficient_snapshot=?1 WHERE id=?2",
            postgres_compat::params![coefficient, id],
        )?;
    }
    if let Some(value) = body.group_id.filter(|_| !sample_metadata_only) {
        changes.push(format!("实验室更新为ID {}", value));
        tx.execute("UPDATE work_records SET group_id=?1,division_id=COALESCE((SELECT division_id FROM project_groups WHERE id=?1),division_id),lab_name_snapshot=COALESCE((SELECT name FROM project_groups WHERE id=?1),''),execution_group_id=?1,execution_group_name_snapshot=COALESCE((SELECT name FROM project_groups WHERE id=?1),''),execution_division_id=COALESCE((SELECT division_id FROM project_groups WHERE id=?1),division_id),execution_division_name_snapshot=COALESCE((SELECT d.name FROM divisions d WHERE d.id=COALESCE((SELECT division_id FROM project_groups WHERE id=?1),division_id)), ''),sending_group_id=?1,sending_group_name_snapshot=COALESCE((SELECT name FROM project_groups WHERE id=?1),''),sending_division_id=COALESCE((SELECT division_id FROM project_groups WHERE id=?1),division_id),sending_division_name_snapshot=COALESCE((SELECT d.name FROM divisions d WHERE d.id=COALESCE((SELECT division_id FROM project_groups WHERE id=?1),division_id)), '') WHERE id=?2",postgres_compat::params![value,id])?;
    }
    if let Some(value) = body.division_id.filter(|_| !sample_metadata_only) {
        changes.push(format!("部门更新为ID {}", value));
        tx.execute(
            "UPDATE work_records SET division_id=?1,execution_division_id=COALESCE(?1,(SELECT division_id FROM project_groups WHERE id=group_id)),execution_division_name_snapshot=COALESCE((SELECT d.name FROM divisions d WHERE d.id=COALESCE(?1,(SELECT division_id FROM project_groups WHERE id=group_id))), ''),sending_division_id=COALESCE(?1,(SELECT division_id FROM project_groups WHERE id=group_id)),sending_division_name_snapshot=COALESCE((SELECT d.name FROM divisions d WHERE d.id=COALESCE(?1,(SELECT division_id FROM project_groups WHERE id=group_id))), '') WHERE id=?2",
            postgres_compat::params![value, id],
        )?;
    }
    if let Some(value) = &body.high_item {
        let normalized = if value.trim().is_empty() {
            None
        } else {
            Some(value.trim())
        };
        if normalized != existing.high_item.as_deref() {
            changes.push(format!("高项 {:?} → {:?}", existing.high_item, normalized));
            tx.execute("UPDATE work_records SET high_item=?1,high_item_snapshot=COALESCE(?1,'') WHERE id=?2",postgres_compat::params![normalized,id])?;
        }
    }
    if changes.is_empty() {
        return Err(AppError::Validation("没有需要更新的字段".into()));
    }
    tx.execute(
        "UPDATE work_records SET updated_at=datetime('now','localtime') WHERE id=?1",
        [id],
    )?;
    if let Some(detection_id) = step_detection {
        crate::repo::step_detection_repo::reconcile_record(&tx, id, detection_id)?;
    }
    let updated = get_by_id_on_conn(&tx, id)?;
    let mut after = snapshot(&updated);
    after["notes"] = serde_json::json!(record_notes_on_conn(&tx, id)?);
    let detail = format!("修改 {}：{}", updated.business_no, changes.join("，"));
    structured_log(
        &tx,
        "update",
        &updated,
        operator,
        &detail,
        Some(&before),
        Some(&after),
    )?;
    tx.commit()?;
    get_by_id_on_conn(&conn, id)
}

pub(crate) fn record_maintenance_revision(row_json: &str) -> String {
    format!("{:x}", Sha256::digest(row_json.as_bytes()))
}

pub(crate) fn maintenance_revision_on_conn(
    conn: &postgres_compat::Connection,
    id: i64,
) -> Result<String> {
    let row_json: String = conn.query_row(
        "SELECT to_jsonb(wr)::text FROM work_records wr WHERE wr.id=?1",
        [id],
        |row| row.get(0),
    )?;
    Ok(record_maintenance_revision(&row_json))
}

pub fn soft_delete(pool: &DbPool, id: i64, operator: &str, reason: &str) -> Result<()> {
    soft_delete_checked(pool, id, operator, reason, None)
}

pub fn soft_delete_checked(
    pool: &DbPool,
    id: i64,
    operator: &str,
    reason: &str,
    expected_revision: Option<&str>,
) -> Result<()> {
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    guard_existing_source_quantity(&tx, id, None, false)?;
    let step_detection = crate::repo::step_detection_repo::detection_for_record(&tx, id)?;
    let existing = get_by_id_on_conn(&tx, id)?;
    if existing.deleted_at.is_some() {
        return Err(AppError::Validation("记录已被删除".into()));
    }
    if let Some(expected) = expected_revision {
        if maintenance_revision_on_conn(&tx, id)? != expected {
            return Err(AppError::Conflict("记录已变化，请刷新后核对再删除".into()));
        }
    }
    let before = snapshot(&existing);
    tx.execute("UPDATE work_records SET deleted_at=datetime('now','localtime'),updated_at=datetime('now','localtime') WHERE id=?1",[id])?;
    if let Some(detection_id) = step_detection {
        crate::repo::step_detection_repo::reconcile_record(&tx, id, detection_id)?;
    }
    let updated = get_by_id_on_conn(&tx, id)?;
    let after = snapshot(&updated);
    let owner_group_id: Option<i64> = tx
        .query_row(
            "SELECT group_id FROM work_records WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .ok()
        .flatten();
    trash_repo::move_to_trash_on_conn(
        &tx,
        "分析检测记录",
        "work_records",
        id,
        "records",
        "work",
        &updated.business_no,
        &updated.business_no,
        &before,
        reason,
        operator,
        updated.subject_user_id.or(updated.created_by_user_id),
        owner_group_id,
        "",
        true,
    )?;
    let detail = format!("删除分析检测记录 {}", updated.business_no);
    structured_log(
        &tx,
        "delete",
        &updated,
        operator,
        &detail,
        Some(&before),
        Some(&after),
    )?;
    tx.commit()?;
    Ok(())
}

pub fn restore(pool: &DbPool, id: i64, operator: &str) -> Result<RecordResponse> {
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    guard_existing_source_quantity(&tx, id, None, true)?;
    let existing = get_by_id_on_conn(&tx, id)?;
    if existing.deleted_at.is_none() {
        return Err(AppError::Validation("记录未被删除，无需恢复".into()));
    }
    crate::repo::step_detection_repo::guard_restore_multiplier(&tx, id)?;
    let before = snapshot(&existing);
    tx.execute("UPDATE work_records SET deleted_at=NULL,updated_at=datetime('now','localtime') WHERE id=?1",[id])?;
    if let Some(detection_id) = crate::repo::step_detection_repo::detection_for_record(&tx, id)? {
        crate::repo::step_detection_repo::reconcile_record(&tx, id, detection_id)?;
    }
    trash_repo::mark_restored_on_conn(&tx, "work_records", id, operator)?;
    let updated = get_by_id_on_conn(&tx, id)?;
    let after = snapshot(&updated);
    let detail = format!("恢复分析检测记录 {}", updated.business_no);
    structured_log(
        &tx,
        "restore",
        &updated,
        operator,
        &detail,
        Some(&before),
        Some(&after),
    )?;
    tx.commit()?;
    get_by_id_on_conn(&conn, id)
}

pub fn delete_by_user(
    pool: &DbPool,
    user_name: &str,
    created_by_user_id: Option<i64>,
    start: Option<&str>,
    end: Option<&str>,
    operator: &str,
    reason: &str,
) -> Result<i64> {
    delete_by_user_scoped(
        pool,
        user_name,
        created_by_user_id,
        None,
        start,
        end,
        operator,
        reason,
    )
}

pub fn delete_by_user_scoped(
    pool: &DbPool,
    user_name: &str,
    created_by_user_id: Option<i64>,
    subject_user_id: Option<i64>,
    start: Option<&str>,
    end: Option<&str>,
    operator: &str,
    reason: &str,
) -> Result<i64> {
    let (start, end) = work_record_date_bounds(start, end)?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let mut select =
        "SELECT id FROM work_records WHERE user_name=?1 AND deleted_at IS NULL".to_string();
    let mut params: Vec<Box<dyn postgres_compat::types::ToSql>> =
        vec![Box::new(user_name.to_string())];
    if let Some(user_id) = created_by_user_id {
        let i = params.len() + 1;
        select.push_str(&format!(" AND created_by_user_id=?{i}"));
        params.push(Box::new(user_id));
    }
    if let Some(user_id) = subject_user_id {
        let i = params.len() + 1;
        select.push_str(&format!(" AND subject_user_id=?{i}"));
        params.push(Box::new(user_id));
    }
    if let Some(value) = start {
        let i = params.len() + 1;
        select.push_str(&format!(
            " AND recorded_at_ts>=CAST(CAST(?{i} AS TEXT) AS timestamp)"
        ));
        params.push(Box::new(value));
    }
    if let Some(value) = end {
        let i = params.len() + 1;
        select.push_str(&format!(
            " AND recorded_at_ts<=CAST(CAST(?{i} AS TEXT) AS timestamp)"
        ));
        params.push(Box::new(value));
    }
    select.push_str(" ORDER BY CASE WHEN source_type='sample_info' THEN 'sample_info_sample' ELSE source_type END,
        source_record_id,(SELECT detection_id FROM step_work_entries WHERE work_record_id=work_records.id),id");
    let ids: Vec<i64> = {
        let mut stmt = tx.prepare(&select)?;
        let rows = stmt.query_map(
            postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
            |r| r.get(0),
        )?;
        rows.collect::<std::result::Result<Vec<_>, _>>()?
    };
    delete_batch_on_conn(&tx, &ids, operator, reason, "批量删除分析检测记录")?;
    tx.commit()?;
    Ok(ids.len() as i64)
}

pub fn soft_delete_range(
    pool: &DbPool,
    start: &str,
    end: &str,
    operator: &str,
    reason: &str,
) -> Result<i64> {
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let ids: Vec<i64> = {
        let mut stmt = tx.prepare(
            "SELECT id FROM work_records
             WHERE deleted_at IS NULL AND recorded_at>=?1 AND recorded_at<=?2
             ORDER BY CASE WHEN source_type='sample_info' THEN 'sample_info_sample' ELSE source_type END,
                      source_record_id,(SELECT detection_id FROM step_work_entries WHERE work_record_id=work_records.id),id",
        )?;
        let rows = stmt.query_map(postgres_compat::params![start, end], |row| row.get(0))?;
        rows.collect::<std::result::Result<Vec<_>, _>>()?
    };
    delete_batch_on_conn(&tx, &ids, operator, reason, "数据治理批量移入回收站")?;
    tx.commit()?;
    Ok(ids.len() as i64)
}

fn delete_batch_on_conn(
    tx: &postgres_compat::Connection,
    ids: &[i64],
    operator: &str,
    reason: &str,
    detail: &str,
) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let id_param = postgres_compat::Int8Array(ids.to_vec());
    // Batch load metadata needed for guards, step reconciliation, trash snapshots, and audit logs.
    let mut source_ids: Vec<i64> = Vec::new();
    let mut group_by_id: std::collections::HashMap<i64, Option<i64>> =
        std::collections::HashMap::with_capacity(ids.len());
    {
        let mut stmt =
            tx.prepare("SELECT id, group_id, source_type FROM work_records WHERE id = ANY(?1)")?;
        for row in stmt.query_map([id_param.clone()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })? {
            let (id, group_id, source_type) = row?;
            group_by_id.insert(id, group_id);
            if source_type.is_some() {
                source_ids.push(id);
            }
        }
    }
    for id in source_ids {
        guard_existing_source_quantity(tx, id, None, false)?;
    }
    let mut det_by_record: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    {
        let mut stmt = tx.prepare(
            "SELECT work_record_id, detection_id FROM step_work_entries WHERE work_record_id = ANY(?1)",
        )?;
        for row in stmt.query_map([id_param.clone()], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })? {
            let (wr_id, det_id) = row?;
            det_by_record.insert(wr_id, det_id);
        }
    }
    let mut records_by_id: std::collections::HashMap<i64, RecordResponse> =
        get_by_ids_on_conn(tx, ids)?
            .into_iter()
            .map(|r| (r.id, r))
            .collect();
    let deleted_at: String =
        tx.query_row("SELECT datetime('now','localtime')", [], |row| row.get(0))?;
    tx.execute(
        "UPDATE work_records SET deleted_at=?1, updated_at=?1 WHERE id = ANY(?2)",
        postgres_compat::params![deleted_at.as_str(), id_param],
    )?;
    let mut step_records = Vec::new();
    for &id in ids {
        if let Some(&detection_id) = det_by_record.get(&id) {
            step_records.push((id, detection_id));
        }
        let before_record = records_by_id
            .remove(&id)
            .ok_or_else(|| AppError::NotFound("记录不存在".into()))?;
        let before = snapshot(&before_record);
        let mut after_record = before_record;
        after_record.deleted_at = Some(deleted_at.clone());
        let after = snapshot(&after_record);
        let owner_group_id = group_by_id.get(&id).copied().flatten();
        trash_repo::move_to_trash_on_conn(
            tx,
            "分析检测记录",
            "work_records",
            id,
            "records",
            "work",
            &after_record.business_no,
            &after_record.business_no,
            &before,
            reason,
            operator,
            after_record
                .subject_user_id
                .or(after_record.created_by_user_id),
            owner_group_id,
            "",
            true,
        )?;
        structured_log(
            tx,
            "delete",
            &after_record,
            operator,
            &format!("{detail}：{}", after_record.business_no),
            Some(&before),
            Some(&after),
        )?;
    }
    for (id, detection_id) in step_records {
        crate::repo::step_detection_repo::reconcile_record(tx, id, detection_id)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workload_minutes_remain_visible_and_new_writes_use_seconds_without_recalculating_history() {
        let (pool, group, project, method) = setup();
        let conn = pool.get().unwrap();
        let owner: i64 = conn
            .query_row("SELECT id FROM users WHERE username='admin'", [], |r| {
                r.get(0)
            })
            .unwrap();
        let input: RecordCreate = serde_json::from_value(serde_json::json!({
            "project_id":project,"method_id":method,"group_id":group,
            "user_name":"admin","sender_user_id":owner,"quantity":2,"recorded_at":"2026-11-02T00:00"
        }))
        .unwrap();
        drop(conn);
        let current =
            crate::service::record_service::create_record(&pool, &input, "admin").unwrap();
        assert_eq!(current.recorded_at, "2026-11-02T00:00:00");
        let legacy = create(&pool, &input, "admin").unwrap();
        assert_eq!(legacy.recorded_at, "2026-11-02T00:00");
        let read = |day: &str| {
            list(
                &pool,
                None,
                Some(group),
                Some(owner),
                None,
                None,
                None,
                Some(day),
                Some(day),
                1,
                50,
                false,
                None,
                None,
                None,
                false,
            )
            .unwrap()
        };
        assert_eq!(read("2026-11-02").1, 2);
        let conn = pool.get().unwrap();
        let exported = crate::api::export_data::query_sheet5_data(
            &conn,
            "2026-11-02T00:00:00",
            "2026-11-02T23:59:59",
            Some(owner),
            None,
        )
        .unwrap();
        assert_eq!(
            exported.len(),
            2,
            "midnight legacy minutes must also appear in exports"
        );
        let raw: String = conn
            .query_row(
                "SELECT recorded_at FROM work_records WHERE id=?1",
                [legacy.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            raw, "2026-11-02T00:00",
            "historical text must not be rewritten"
        );
        drop(conn);
        let edit: RecordUpdate =
            serde_json::from_value(serde_json::json!({"recorded_at":"2026-11-01 23:59"})).unwrap();
        let moved =
            crate::service::record_service::update_record(&pool, current.id, &edit, "admin")
                .unwrap();
        assert_eq!(moved.recorded_at, "2026-11-01T23:59:00");
        assert_eq!(moved.coefficient_snapshot, current.coefficient_snapshot);
        assert_eq!(moved.subject_user_id, current.subject_user_id);
        assert_eq!(read("2026-11-02").1, 1);
        assert_eq!(read("2026-11-01").1, 1);
        for invalid in ["", "2026-02-30T09:30", "not-a-date"] {
            let bad: RecordUpdate =
                serde_json::from_value(serde_json::json!({"recorded_at":invalid})).unwrap();
            assert!(crate::service::record_service::update_record(
                &pool, current.id, &bad, "admin"
            )
            .is_err());
        }
        assert_eq!(
            get_by_id(&pool, current.id).unwrap().recorded_at,
            moved.recorded_at
        );
    }

    #[test]
    fn exact_record_target_keeps_subject_and_department_authorization() {
        let (pool, group, project, _) = setup();
        let conn = pool.get().unwrap();
        conn.execute("INSERT INTO users(username,password) VALUES('target-owner','hash'),('target-other','hash')", []).unwrap();
        let owner: i64 = conn
            .query_row(
                "SELECT id FROM users WHERE username='target-owner'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let other: i64 = conn
            .query_row(
                "SELECT id FROM users WHERE username='target-other'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let target: i64 = conn.query_row(
            "INSERT INTO work_records(project_id,group_id,subject_user_id,user_name,quantity,recorded_at,business_no)
             VALUES(?1,?2,?3,'target-owner',1,'2001-01-01T10:00:00','target-history') RETURNING id",
            postgres_compat::params![project, group, owner], |row| row.get(0),
        ).unwrap();
        drop(conn);
        let fetch = |subject, divisions, id| {
            list_with_target(
                &pool,
                None,
                Some(group),
                subject,
                None,
                None,
                None,
                None,
                None,
                1,
                50,
                false,
                divisions,
                None,
                None,
                false,
                Some(id),
                None,
            )
        };
        let own = fetch(Some(owner), None, target).unwrap();
        assert_eq!((own.1, own.0[0].id), (1, target));
        assert_eq!(fetch(Some(other), None, target).unwrap().1, 0);
        assert_eq!(fetch(Some(owner), Some(&[]), target).unwrap().1, 0);
        assert!(fetch(Some(owner), None, 0).is_err());
        assert_eq!(fetch(Some(owner), None, i64::MAX).unwrap().1, 0);
    }

    #[test]
    fn work_record_date_bounds_treat_empty_and_whitespace_as_unbounded() {
        for (start, end) in [
            (None, None),
            (Some(""), Some("")),
            (Some(" \t"), Some("\n ")),
        ] {
            assert_eq!(work_record_date_bounds(start, end).unwrap(), (None, None));
        }
        assert_eq!(
            work_record_date_bounds(Some(" "), Some("2098-01-31")).unwrap(),
            (None, Some("2098-01-31T23:59:59.999999".into()))
        );
        assert_eq!(
            work_record_date_bounds(Some("2098-01-31"), Some(" ")).unwrap(),
            (Some("2098-01-31T00:00:00".into()), None)
        );
    }

    #[test]
    fn work_record_filters_use_stable_people_dates_and_paging_before_fetching_rows() {
        let (pool, group, project, _) = setup();
        let conn = pool.get().unwrap();
        conn.execute(
            "INSERT INTO users(username,password) VALUES('work67-a','test')",
            [],
        )
        .unwrap();
        let first_user = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO users(username,password) VALUES('work67-b','test')",
            [],
        )
        .unwrap();
        let second_user = conn.last_insert_rowid();
        let insert = |subject, time: &str| {
            conn.execute("INSERT INTO work_records(project_id,group_id,subject_user_id,user_name,quantity,recorded_at,business_no) VALUES(?1,?2,?3,'同名历史快照',1,?4,?5)",postgres_compat::params![project,group,subject,time,format!("WK67-{}",uuid::Uuid::new_v4())]).unwrap();
            conn.last_insert_rowid()
        };
        let first = insert(first_user, "2098-01-31T00:00:00");
        let last = insert(first_user, "2098-01-31 23:59:59.999999");
        let tied_first = insert(second_user, "2098-01-31T12:00:00.100");
        let tied_last = insert(second_user, "2098-01-31T12:00:00.100");
        insert(first_user, "2098-02-01T00:00:00");
        let invalid = insert(first_user, "not-a-date");
        insert(first_user, "2098-01-30T23:59:59.999999");
        drop(conn);
        let read = |subject, start, end, page, page_size| {
            list(
                &pool,
                Some(project),
                Some(group),
                subject,
                None,
                None,
                None,
                start,
                end,
                page,
                page_size,
                false,
                None,
                None,
                None,
                false,
            )
            .unwrap()
        };
        for end in ["2098-01-31", "2098-01-31T23:59:59"] {
            let (rows, total) = read(None, Some("2098-01-31T00:00:00"), Some(end), 1, 50);
            assert_eq!(total, 4);
            assert_eq!(
                rows.iter().map(|row| row.id).collect::<Vec<_>>(),
                vec![last, tied_last, tied_first, first]
            );
            let (own, own_total) = read(Some(first_user), Some("2098-01-31"), Some(end), 1, 50);
            assert_eq!(own_total, 2);
            assert_eq!(
                own.iter().map(|row| row.id).collect::<Vec<_>>(),
                vec![last, first]
            );
        }
        let (page1, total) = read(
            Some(second_user),
            Some("2098-01-31T12:00:00.100"),
            Some("2098-01-31T12:00:00.100"),
            1,
            1,
        );
        let (page2, _) = read(
            Some(second_user),
            Some("2098-01-31T12:00:00.100"),
            Some("2098-01-31T12:00:00.100"),
            2,
            1,
        );
        assert_eq!(total, 2);
        assert_eq!((page1[0].id, page2[0].id), (tied_last, tied_first));
        assert!(read(None, None, None, 1, 50)
            .0
            .iter()
            .any(|row| row.id == invalid));
        for (start, end) in [
            (Some("2098-02-30"), None),
            (None, Some("2098-01-31T23:59:59T23:59:59")),
            (Some("2098-02-01"), Some("2098-01-31")),
        ] {
            assert!(work_record_date_bounds(start, end).is_err());
        }
    }

    #[test]
    fn classification_snapshots_follow_new_records_and_method_changes_not_setting_changes() {
        let (pool, group, project, method) = setup();
        let body: RecordCreate = serde_json::from_value(serde_json::json!({
            "project_id":project,"method_id":method,"group_id":group,
            "user_name":"detector","quantity":2,"recorded_at":"2026-10-12T10:00:00"
        }))
        .unwrap();
        let record = create(&pool, &body, "admin").unwrap();
        let conn = pool.get().unwrap();
        let read = |id: i64| {
            conn.query_row("SELECT detection_type_snapshot,auxiliary_type_snapshot,coefficient_snapshot FROM work_records WHERE id=?1",[id],|row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,f64>(2)?))).unwrap()
        };
        assert_eq!(read(record.id), ("液相".into(), "".into(), 1.5));
        conn.execute(
            "INSERT INTO method_types(name) VALUES('辅助工作') ON CONFLICT(name) DO NOTHING",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO method_type_links(method_id,method_type_id) SELECT ?1,id FROM method_types WHERE name='辅助工作'",[method]).unwrap();
        crate::repo::settings_repo::upsert_on_conn(
            &conn,
            "workload_auxiliary_categories",
            &serde_json::json!({format!("method:{method}"):"前处理"}).to_string(),
        )
        .unwrap();
        let quantity: RecordUpdate =
            serde_json::from_value(serde_json::json!({"quantity":3})).unwrap();
        update(&pool, record.id, &quantity, "admin").unwrap();
        assert_eq!(read(record.id), ("液相".into(), "".into(), 1.5));
        let auxiliary = create(&pool, &body, "admin").unwrap();
        assert_eq!(
            read(auxiliary.id),
            ("辅助工作".into(), "前处理".into(), 1.5)
        );
        crate::repo::settings_repo::upsert_on_conn(
            &conn,
            "workload_auxiliary_categories",
            &serde_json::json!({format!("method:{method}"):"维护"}).to_string(),
        )
        .unwrap();
        update(&pool, auxiliary.id, &quantity, "admin").unwrap();
        assert_eq!(
            read(auxiliary.id),
            ("辅助工作".into(), "前处理".into(), 1.5)
        );
        let latest = create(&pool, &body, "admin").unwrap();
        assert_eq!(read(latest.id), ("辅助工作".into(), "维护".into(), 1.5));
        crate::repo::settings_repo::upsert_on_conn(&conn, "workload_auxiliary_categories", "{}")
            .unwrap();
        let unclassified = create(&pool, &body, "admin").unwrap();
        assert_eq!(
            read(unclassified.id),
            ("辅助工作".into(), "未分类".into(), 1.5)
        );
        for damaged in ["not-json", "[]", "{\"method:0\":12}"] {
            crate::repo::settings_repo::upsert_on_conn(
                &conn,
                "workload_auxiliary_categories",
                damaged,
            )
            .unwrap();
            let safe = create(&pool, &body, "admin").unwrap();
            assert_eq!(read(safe.id), ("辅助工作".into(), "未分类".into(), 1.5));
        }
        conn.execute("INSERT INTO instruments(code,name,instrument_type) VALUES('SNAP-02','SnapshotOther','')",[]).unwrap();
        let second_instrument = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO methods(name,instrument_id) VALUES('snapshot_unclassified_method',?1)",
            [second_instrument],
        )
        .unwrap();
        let second_method = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO project_method_links(project_id,method_id) VALUES(?1,?2)",
            postgres_compat::params![project, second_method],
        )
        .unwrap();
        let method_change: RecordUpdate =
            serde_json::from_value(serde_json::json!({"method_id":second_method})).unwrap();
        update(&pool, latest.id, &method_change, "admin").unwrap();
        assert_eq!(read(latest.id), ("未分类".into(), "".into(), 1.0));
    }

    fn setup() -> (DbPool, i64, i64, i64) {
        let pool = crate::db::init_pool("postgres-test");
        crate::db::test_migrations::run(&pool.get().unwrap()).unwrap();
        let conn = pool.get().unwrap();
        conn.execute("INSERT INTO project_groups(name) VALUES('Lab01')", [])
            .unwrap();
        let group = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO projects(group_id,name,coefficient) VALUES(?1,'Project01',2.0)",
            [group],
        )
        .unwrap();
        let project = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO instruments(code,name,instrument_type) VALUES('LC-01','Liquid01','液相')",
            [],
        )
        .unwrap();
        let instrument = conn.last_insert_rowid();
        conn.execute("INSERT INTO methods(method_code,name,full_name,coefficient,instrument_id) VALUES('M-LC01-001','Method01','Method01 Full',1.5,?1)",[instrument]).unwrap();
        let method = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO project_lab_links(project_id,group_id) VALUES(?1,?2)",
            postgres_compat::params![project, group],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO project_method_links(project_id,method_id) VALUES(?1,?2)",
            postgres_compat::params![project, method],
        )
        .unwrap();
        drop(conn);
        (pool, group, project, method)
    }

    #[test]
    fn workload_coefficient_rejects_invalid_values_and_preserves_zero() {
        assert_eq!(validate_workload_coefficient(0.0).unwrap(), 0.0);
        assert_eq!(validate_workload_coefficient(20.0).unwrap(), 20.0);
        for coefficient in [-1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(validate_workload_coefficient(coefficient).is_err());
        }
    }

    #[test]
    fn new_amounts_keep_the_recorded_price_without_backfilling_legacy_prices() {
        let (pool, group, project, method) = setup();
        let conn = pool.get().unwrap();
        conn.execute(
            "UPDATE methods SET amount=20,multiplier=1.5 WHERE id=?1",
            [method],
        )
        .unwrap();
        let source = source_fixture(&pool, project, "rd_sample", 6);
        for expected in [20.0, 0.0] {
            conn.execute(
                "UPDATE methods SET amount=?1 WHERE id=?2",
                postgres_compat::params![expected, method],
            )
            .unwrap();
            let row = create(
                &pool,
                &source_workload(group, project, method, "rd_sample", source, 2),
                "admin",
            )
            .unwrap();
            assert_eq!(
                conn.query_row(
                    "SELECT unit_price_snapshot FROM work_records WHERE id=?1",
                    [row.id],
                    |row| row.get::<_, f64>(0)
                )
                .unwrap(),
                expected
            );
        }
        conn.execute(
            "UPDATE methods SET amount=40,multiplier=3 WHERE id=?1",
            [method],
        )
        .unwrap();
        let analysis = crate::api::export_data::query_sheet3_data(
            &conn,
            "2026-10-10",
            "2026-10-10",
            None,
            None,
        )
        .unwrap();
        assert_eq!(analysis.len(), 2);
        assert_eq!(
            analysis
                .iter()
                .map(|row| row.quantity as f64 * row.unit_price * row.multiplier)
                .sum::<f64>(),
            60.0
        );
        let rd = crate::api::rd_export_data::query_sheet11_data(
            &conn,
            "2026-10-10",
            "2026-10-10",
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            rd[0].quantity as f64 * rd[0].unit_price * rd[0].multiplier,
            180.0
        );
        conn.execute("UPDATE rd_work_records SET unit_price_snapshot=NULL,billing_multiplier_snapshot=NULL WHERE id=?1",[source]).unwrap();
        let old_rd = crate::api::rd_export_data::query_sheet11_data(
            &conn,
            "2026-10-10",
            "2026-10-10",
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            old_rd[0].quantity as f64 * old_rd[0].unit_price * old_rd[0].multiplier,
            720.0
        );
    }

    #[test]
    fn explicit_metering_method_preserves_legacy_bindings_revisions_and_manual_multiplier() {
        let (pool, group, project, original_method) = setup();
        let conn = pool.get().unwrap();
        conn.execute(
            "INSERT INTO methods(name,coefficient,multiplier,amount,instrument_id)
                      SELECT '水分-特殊处理',3,2,10,instrument_id FROM methods WHERE id=?1",
            [original_method],
        )
        .unwrap();
        let actual_method = conn.last_insert_rowid();
        let configuration = crate::repo::method_repo::get_by_id(&pool, actual_method).unwrap();
        let mut body: RecordCreate = serde_json::from_value(serde_json::json!({
            "project_id":project,"method_id":actual_method,"original_method_id":original_method,
            "method_config_revision":configuration.method_config_revision,"multiplier_source":"method",
            "group_id":group,"user_name":"detector","quantity":2,
            "multiplier":99,"recorded_at":"2026-11-12T09:00:00"
        })).unwrap();
        let recorded = create(&pool, &body, "admin").unwrap();
        assert_eq!(
            (
                recorded.method_id,
                recorded.coefficient_snapshot,
                recorded.multiplier
            ),
            (Some(actual_method), 3.0, 2.0)
        );
        assert_eq!(recorded.method_default_multiplier_snapshot, Some(2.0));
        assert_eq!(recorded.multiplier_source.as_deref(), Some("method"));
        assert_eq!(
            (recorded.source_method_id, recorded.source_method_name),
            (None, None)
        );
        let metadata: RecordUpdate =
            serde_json::from_value(serde_json::json!({"recorded_at":"2026-11-13T09:00:00"}))
                .unwrap();
        let edited = update(&pool, recorded.id, &metadata, "admin").unwrap();
        assert_eq!(edited.method_id, Some(actual_method));
        assert!(edited.recorded_at.starts_with("2026-11-13"));
        let manual_edit: RecordUpdate =
            serde_json::from_value(serde_json::json!({"multiplier":4})).unwrap();
        let edited = update(&pool, recorded.id, &manual_edit, "admin").unwrap();
        assert_eq!(edited.multiplier, 4.0);
        assert_eq!(edited.multiplier_source.as_deref(), Some("manual"));
        assert_eq!(edited.method_default_multiplier_snapshot, Some(2.0));
        body.original_method_id = None;
        assert!(
            create(&pool, &body, "admin").is_err(),
            "old requests still require the project-method link"
        );
        let legacy: RecordCreate = serde_json::from_value(serde_json::json!({
            "project_id":project,"method_id":original_method,"group_id":group,
            "user_name":"detector","quantity":1,"recorded_at":"2026-11-12T09:00:00"
        }))
        .unwrap();
        let legacy = create(&pool, &legacy, "admin").unwrap();
        let legacy = update(&pool, legacy.id, &manual_edit, "admin").unwrap();
        assert_eq!(legacy.multiplier_source, None);
        assert_eq!(legacy.method_default_multiplier_snapshot, None);
        body.original_method_id = Some(original_method);
        body.multiplier_source = Some("manual".into());
        body.multiplier = Some(0.0);
        assert_eq!(create(&pool, &body, "admin").unwrap().multiplier, 0.0);
        conn.execute(
            "UPDATE methods SET coefficient=4 WHERE id=?1",
            [actual_method],
        )
        .unwrap();
        let before = audit_count(&pool);
        assert!(create(&pool, &body, "admin")
            .unwrap_err()
            .to_string()
            .contains("方法配置已变化"));
        assert_eq!(audit_count(&pool), before);
        assert_eq!(
            get_by_id(&pool, recorded.id).unwrap().coefficient_snapshot,
            3.0
        );
        assert!(
            crate::repo::method_repo::metering_methods(&pool, None, Some(group))
                .unwrap()
                .iter()
                .any(|method| method.id == actual_method)
        );
    }

    #[test]
    fn rd_actual_methods_share_source_capacity_and_keep_original_method_snapshot() {
        let (pool, group, project, original_method) = setup();
        let source = source_fixture(&pool, project, "rd_sample", 5);
        let conn = pool.get().unwrap();
        conn.execute(
            "INSERT INTO methods(name,coefficient,multiplier,amount,instrument_id)
                      SELECT '水分-特殊处理',3,2,10,instrument_id FROM methods WHERE id=?1",
            [original_method],
        )
        .unwrap();
        let actual_method = conn.last_insert_rowid();
        let configuration = crate::repo::method_repo::get_by_id(&pool, actual_method).unwrap();
        let mut body = source_workload(group, project, actual_method, "rd_sample", source, 2);
        body.original_method_id = Some(original_method);
        body.method_config_revision = Some(configuration.method_config_revision);
        body.multiplier_source = Some("method".into());
        let special = create(&pool, &body, "admin").unwrap();
        assert_eq!(special.source_method_id, Some(original_method));
        assert_eq!(special.source_method_name.as_deref(), Some("Method01 Full"));
        assert_eq!(
            (
                special.method_id,
                special.coefficient_snapshot,
                special.multiplier
            ),
            (Some(actual_method), 3.0, 2.0)
        );
        body.method_id = Some(original_method);
        body.method_config_revision = Some(
            crate::repo::method_repo::get_by_id(&pool, original_method)
                .unwrap()
                .method_config_revision,
        );
        body.quantity = 3;
        let ordinary = create(&pool, &body, "admin").unwrap();
        assert_eq!(ordinary.method_id, Some(original_method));
        assert_eq!(source_quantity(&pool, "rd_sample", source).unwrap(), 5);
        body.quantity = 1;
        assert!(
            create(&pool, &body, "admin").is_err(),
            "different actual methods cannot each consume a full source allowance"
        );
        conn.execute(
            "UPDATE methods SET name='renamed',coefficient=99 WHERE id=?1",
            [original_method],
        )
        .unwrap();
        let reread = get_by_id(&pool, special.id).unwrap();
        assert_eq!(reread.source_method_name.as_deref(), Some("Method01 Full"));
        assert_eq!(reread.coefficient_snapshot, 3.0);
        conn.execute(
            "UPDATE rd_work_records SET status='已退回' WHERE id=?1",
            [source],
        )
        .unwrap();
        body.quantity = 1;
        assert!(create(&pool, &body, "admin").is_err());
    }

    #[test]
    fn rd_default_hidden_from_work_and_missing_original_can_use_explicit_metering() {
        let (pool, group, project, original_method) = setup();
        let source = source_fixture(&pool, project, "rd_sample", 3);
        let conn = pool.get().unwrap();
        conn.execute(
            "UPDATE methods SET show_in_work=0 WHERE id=?1",
            [original_method],
        )
        .unwrap();
        assert!(
            !crate::repo::method_repo::metering_methods(&pool, None, Some(group))
                .unwrap()
                .iter()
                .any(|method| method.id == original_method)
        );
        assert!(
            crate::repo::method_repo::rd_source_method(&conn, original_method)
                .unwrap()
                .is_some()
        );
        let mut body = source_workload(group, project, original_method, "rd_sample", source, 1);
        body.original_method_id = Some(original_method);
        body.extra_fields = Some(serde_json::json!({"actual_method_selected":true}));
        assert_eq!(
            create(&pool, &body, "admin").unwrap().method_id,
            Some(original_method)
        );
        conn.execute("INSERT INTO methods(name,coefficient,instrument_id) SELECT 'Replacement',8,instrument_id FROM methods WHERE id=?1",[original_method]).unwrap();
        let replacement = conn.last_insert_rowid();
        conn.execute("UPDATE rd_work_records SET method_id=NULL,method_name_snapshot='原方法已删除' WHERE id=?1",[source]).unwrap();
        body.method_id = Some(replacement);
        body.original_method_id = None;
        let recorded = create(&pool, &body, "admin").unwrap();
        assert_eq!(recorded.source_method_id, None);
        assert_eq!(recorded.source_method_name.as_deref(), Some("原方法已删除"));
        assert_eq!(recorded.coefficient_snapshot, 8.0);
        conn.execute("UPDATE methods SET is_active=0 WHERE id=?1", [replacement])
            .unwrap();
        assert!(create(&pool, &body, "admin").is_err());
    }

    #[test]
    fn method_coefficients_drive_new_records_and_binding_changes_not_history() {
        let (pool, group, project, method) = setup();
        let conn = pool.get().unwrap();
        conn.execute("UPDATE projects SET coefficient=1 WHERE id=?1", [project])
            .unwrap();
        conn.execute("UPDATE methods SET coefficient=20 WHERE id=?1", [method])
            .unwrap();
        conn.execute("INSERT INTO work_records(project_id,method_id,user_name,quantity,recorded_at,coefficient_snapshot,business_no) VALUES(?1,?2,'legacy',2,'2026-10-14T08:00:00',1,'')",postgres_compat::params![project,method]).unwrap();
        let legacy_record = conn.last_insert_rowid();
        conn.execute("INSERT INTO methods(name,coefficient,instrument_id) SELECT 'ZeroMethod',0,instrument_id FROM methods WHERE id=?1",[method]).unwrap();
        let zero_method = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO project_method_links(project_id,method_id) VALUES(?1,?2)",
            postgres_compat::params![project, zero_method],
        )
        .unwrap();
        let mut body: RecordCreate = serde_json::from_value(serde_json::json!({
            "project_id":project,"method_id":method,"group_id":group,
            "user_name":"detector","quantity":3,"recorded_at":"2026-10-15T10:00:00"
        }))
        .unwrap();
        let record = create(&pool, &body, "admin").unwrap();
        assert!(record.business_no.starts_with("WK-20261015-"));
        assert!(!record.business_no.contains("PENDING"));
        let legacy = get_by_id(&pool, legacy_record).unwrap();
        assert_eq!(legacy.business_no, "");
        assert_eq!(legacy.coefficient_snapshot, 1.0);
        assert_eq!(record.coefficient_snapshot, 20.0);
        assert_eq!(record.quantity as f64 * record.coefficient_snapshot, 60.0);
        body.method_id = Some(zero_method);
        let zero = create(&pool, &body, "admin").unwrap();
        assert_eq!(zero.coefficient_snapshot, 0.0);
        conn.execute("UPDATE methods SET coefficient=30 WHERE id=?1", [method])
            .unwrap();
        conn.execute("UPDATE projects SET coefficient=9 WHERE id=?1", [project])
            .unwrap();
        let edit: RecordUpdate = serde_json::from_value(serde_json::json!({"quantity":4})).unwrap();
        let edited =
            crate::service::record_service::update_record(&pool, record.id, &edit, "admin")
                .unwrap();
        assert_eq!(edited.coefficient_snapshot, 20.0);
        assert_eq!(
            get_by_id(&pool, record.id).unwrap().coefficient_snapshot,
            20.0
        );
        conn.execute(
            "UPDATE work_records SET coefficient_snapshot=1 WHERE id=?1",
            [record.id],
        )
        .unwrap();
        let edit: RecordUpdate = serde_json::from_value(serde_json::json!({"quantity":5})).unwrap();
        assert_eq!(
            crate::service::record_service::update_record(&pool, record.id, &edit, "admin")
                .unwrap()
                .coefficient_snapshot,
            1.0
        );
        conn.execute(
            "INSERT INTO projects(name,coefficient,group_id) VALUES('OtherProject',11,?1)",
            [group],
        )
        .unwrap();
        let other_project = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO project_lab_links(project_id,group_id) VALUES(?1,?2)",
            postgres_compat::params![other_project, group],
        )
        .unwrap();
        for method_id in [method, zero_method] {
            conn.execute(
                "INSERT INTO project_method_links(project_id,method_id) VALUES(?1,?2)",
                postgres_compat::params![other_project, method_id],
            )
            .unwrap();
        }
        let edit: RecordUpdate =
            serde_json::from_value(serde_json::json!({"project_id":other_project})).unwrap();
        assert_eq!(
            crate::service::record_service::update_record(&pool, record.id, &edit, "admin")
                .unwrap()
                .coefficient_snapshot,
            1.0
        );
        for (method_id, coefficient) in [(zero_method, 0.0), (method, 30.0)] {
            let edit: RecordUpdate =
                serde_json::from_value(serde_json::json!({"method_id":method_id})).unwrap();
            assert_eq!(
                crate::service::record_service::update_record(&pool, record.id, &edit, "admin")
                    .unwrap()
                    .coefficient_snapshot,
                coefficient
            );
        }
        conn.execute("UPDATE methods SET coefficient=-1 WHERE id=?1", [method])
            .unwrap();
        body.method_id = Some(method);
        assert!(create(&pool, &body, "admin").is_err());
        let edit: RecordUpdate =
            serde_json::from_value(serde_json::json!({"method_id":method})).unwrap();
        assert!(
            crate::service::record_service::update_record(&pool, zero.id, &edit, "admin").is_err()
        );
        assert_eq!(get_by_id(&pool, zero.id).unwrap().coefficient_snapshot, 0.0);
        body.method_id = None;
        assert_eq!(
            create(&pool, &body, "admin").unwrap().coefficient_snapshot,
            9.0
        );
        conn.execute("UPDATE projects SET coefficient=0 WHERE id=?1", [project])
            .unwrap();
        let custom = create(&pool, &body, "admin").unwrap();
        assert_eq!(custom.coefficient_snapshot, 0.0);
        let edit: RecordUpdate =
            serde_json::from_value(serde_json::json!({"project_id":other_project})).unwrap();
        assert_eq!(
            crate::service::record_service::update_record(&pool, custom.id, &edit, "admin")
                .unwrap()
                .coefficient_snapshot,
            11.0
        );
        let legacy = get_by_id(&pool, legacy_record).unwrap();
        assert_eq!(
            (legacy.business_no.as_str(), legacy.coefficient_snapshot),
            ("", 1.0)
        );
    }

    fn source_fixture(pool: &DbPool, project: i64, source_type: &str, quantity: i32) -> i64 {
        let conn = pool.get().unwrap();
        if source_type == "rd_sample" {
            conn.execute(
                "INSERT INTO rd_work_records(project_id,user_name,quantity,recorded_at,group_id,status,sampled_at,method_id)
                 SELECT ?1,'sender',?2,'2026-10-10T09:00:00',group_id,'已取样','2026-10-10T09:30:00',
                        (SELECT method_id FROM project_method_links WHERE project_id=?1 ORDER BY method_id LIMIT 1)
                 FROM projects WHERE id=?1",
                postgres_compat::params![project, quantity],
            )
            .unwrap();
        } else {
            conn.execute(
                "INSERT INTO sample_info_records(seq_no,batch_no,user_name,lab_name,project_name,
                 submitted_at,detection_date,main_components,detection_type,quantity,status,sampled_at)
                 VALUES(1,'batch','sender','Lab01','Project01','2026-10-10','2026-10-10','','',?1,'待检测','2026-10-10T09:30:00')",
                [quantity],
            )
            .unwrap();
        }
        conn.last_insert_rowid()
    }

    fn source_workload(
        group: i64,
        project: i64,
        method: i64,
        source_type: &str,
        source_id: i64,
        quantity: i32,
    ) -> RecordCreate {
        serde_json::from_value(serde_json::json!({
            "project_id": project, "method_id": method, "group_id": group,
            "user_name": "detector", "quantity": quantity,
            "recorded_at": "2026-10-10T10:00:00",
            "source_type": source_type, "source_record_id": source_id
        }))
        .unwrap()
    }

    #[test]
    fn quick_step_treatments_split_samples_without_counting_work_twice() {
        use crate::repo::step_config_repo::{save, StepConfig, StepConfigItem, Treatment};
        use crate::repo::step_detection_repo::{change_groups, preview, GroupChange};
        use serde_json::{json, Value};
        let (pool, group, project, method) = setup();
        let conn = pool.get().unwrap();
        conn.execute("UPDATE methods SET amount=20 WHERE id=?1", [method])
            .unwrap();
        let mut config = save(
            &pool,
            method,
            &StepConfig {
                revision: 0,
                ordered: true,
                treatments: None,
                steps: ["A", "B", "C"]
                    .into_iter()
                    .map(|name| StepConfigItem {
                        id: None,
                        name: name.into(),
                        coefficient: 2.0,
                        enabled: true,
                    })
                    .collect(),
            },
            "admin",
        )
        .unwrap();
        let ids = config
            .steps
            .iter()
            .map(|step| step.id.unwrap())
            .collect::<Vec<_>>();
        let (step_a, step_b, step_c) = (ids[0], ids[1], ids[2]);
        config.treatments = Some(vec![
            Treatment {
                name: "普通处理".into(),
                step_ids: vec![step_a, step_c],
            },
            Treatment {
                name: "特殊处理".into(),
                step_ids: ids.clone(),
            },
        ]);
        let config = save(&pool, method, &config, "admin").unwrap();
        let source_id = source_fixture(&pool, project, "rd_sample", 10);
        let current = || {
            preview(&conn, "rd_sample", source_id, Some(method))
                .unwrap()
                .unwrap()
        };
        let mut body = source_workload(group, project, method, "rd_sample", source_id, 4);
        body.multiplier = Some(50.0);
        let request = |count: i32, multiplier: f64, steps: &[i64], selection: Value| {
            let mut row = body.clone();
            row.quantity = count;
            row.multiplier = Some(multiplier);
            row.extra_fields = Some(json!({"step_work":{
                "template_ids":steps,"template_id":steps[0],"group_id":selection["group"],"rework":selection["rework"].as_bool().unwrap_or(false),
                "submission_id":uuid::Uuid::new_v4().to_string(),
                "quick":{"config_revision":config.revision,"revision":selection["revision"],"treatment_index":selection["treatment"],"same_samples":selection["same"].as_bool().unwrap_or(false)}
            }}));
            row
        };
        assert!(create(
            &pool,
            &request(4, 50.0, &[step_b], json!({"treatment":0})),
            "admin"
        )
        .is_err());
        assert_eq!(current()["started"], false);
        let first = request(4, 50.0, &[step_a], json!({"treatment":0}));
        let first_result = create(&pool, &first, "admin").unwrap();
        assert_eq!(create(&pool, &first, "admin").unwrap().id, first_result.id);
        let mut changed = first.clone();
        changed.quantity = 3;
        assert!(create(&pool, &changed, "admin").is_err());
        let view = current();
        assert_eq!(view["unallocated_quantity"], 6);
        let ordinary = view["groups"][0]["id"].as_i64().unwrap();
        assert!(create(
            &pool,
            &request(
                1,
                50.0,
                &[step_b],
                json!({"group":ordinary,"revision":view["revision"],"rework":true})
            ),
            "admin"
        )
        .is_err());
        let ordinary_c = request(
            4,
            50.0,
            &[step_c],
            json!({"group":ordinary,"revision":view["revision"]}),
        );
        assert!(create(
            &pool,
            &request(
                7,
                100.0,
                &[step_a],
                json!({"treatment":1,"revision":view["revision"]})
            ),
            "admin"
        )
        .is_err());
        create(
            &pool,
            &request(
                6,
                100.0,
                &[step_a],
                json!({"treatment":1,"revision":view["revision"]}),
            ),
            "admin",
        )
        .unwrap();
        assert!(create(&pool, &ordinary_c, "admin").is_err());
        let view = current();
        create(
            &pool,
            &request(
                4,
                50.0,
                &[step_c],
                json!({"group":ordinary,"revision":view["revision"]}),
            ),
            "admin",
        )
        .unwrap();
        let view = current();
        let special = view["groups"][1]["id"].as_i64().unwrap();
        assert_eq!(view["completed_quantity"], 4);
        assert_eq!(source_quantity(&pool, "rd_sample", source_id).unwrap(), 4);
        let detection_id = view["detection_id"].as_i64().unwrap();
        let charges = || {
            conn.query_row("SELECT COALESCE(SUM(quantity*unit_price*multiplier),0)::DOUBLE PRECISION FROM step_detection_charges WHERE detection_id=?1 AND voided_at IS NULL", [detection_id], |row| row.get::<_,f64>(0)).unwrap()
        };
        assert_eq!(charges(), 0.0);
        assert!(create(
            &pool,
            &request(
                3,
                100.0,
                &[step_b, step_c],
                json!({"group":special,"revision":view["revision"]})
            ),
            "admin"
        )
        .is_err());
        let first_special = create(
            &pool,
            &request(
                3,
                100.0,
                &[step_b, step_c],
                json!({"group":special,"revision":view["revision"],"same":true}),
            ),
            "admin",
        )
        .unwrap();
        assert_eq!(current()["completed_quantity"], 7);
        assert_eq!(charges(), 0.0);
        let view = current();
        let other = view["groups"][2]["id"].as_i64().unwrap();
        assert_eq!(view["groups"][2]["progress"][0]["quantity"], 3);
        create(
            &pool,
            &request(
                3,
                100.0,
                &[step_b, step_c],
                json!({"group":other,"revision":view["revision"],"same":true}),
            ),
            "admin",
        )
        .unwrap();
        assert_eq!(source_quantity(&pool, "rd_sample", source_id).unwrap(), 10);
        assert_eq!(charges(), 16000.0);
        let stats: (i64, i64) = conn.query_row("SELECT SUM(labflow_detection_quantity(id))::BIGINT,SUM(quantity)::BIGINT FROM work_records WHERE source_type='rd_sample' AND source_record_id=?1 AND deleted_at IS NULL", [source_id], |row| Ok((row.get(0)?,row.get(1)?))).unwrap();
        assert_eq!(stats, (10, 26));
        let last_c: i64 = conn.query_row("SELECT e.work_record_id FROM step_work_entries e JOIN detection_steps s ON s.id=e.step_id WHERE e.group_id=?1 AND s.template_id=?2", postgres_compat::params![other,step_c], |row| row.get(0)).unwrap();
        soft_delete(&pool, last_c, "admin", "复核").unwrap();
        assert_eq!(source_quantity(&pool, "rd_sample", source_id).unwrap(), 7);
        assert_eq!(charges(), 0.0);
        restore(&pool, last_c, "admin").unwrap();
        assert_eq!(charges(), 16000.0);
        let view = current();
        let mut correction: GroupChange = serde_json::from_value(json!({"operation":"multiplier","group_id":special,"revision":view["revision"],"multiplier":20})).unwrap();
        let proposal =
            change_groups(&pool, detection_id, &correction, true, "admin", None).unwrap();
        assert_eq!(
            proposal["before"]["affected_group_ids"],
            json!([special, other])
        );
        correction.preview_token = proposal["preview_token"].as_str().map(str::to_owned);
        change_groups(&pool, detection_id, &correction, false, "admin", None).unwrap();
        assert_eq!(charges(), 6400.0);
        assert_eq!(get_by_id(&pool, first_special.id).unwrap().multiplier, 20.0);
        assert_eq!(get_by_id(&pool, first_result.id).unwrap().multiplier, 50.0);

        let work_ids = conn.prepare("SELECT work_record_id FROM step_work_entries WHERE detection_id=?1 ORDER BY work_record_id")
            .unwrap().query_map([detection_id], |row| row.get::<_, i64>(0)).unwrap()
            .collect::<postgres_compat::Result<Vec<_>>>().unwrap();
        let mut deleting = pool.get().unwrap();
        let delete_tx = deleting.transaction().unwrap();
        delete_batch_on_conn(&delete_tx, &work_ids, "admin", "重录", "测试删除").unwrap();
        delete_tx.commit().unwrap();
        let mut reset: GroupChange = serde_json::from_value(json!({"operation":"reset_method","group_id":ordinary,"revision":current()["revision"]})).unwrap();
        let proposal = change_groups(&pool, detection_id, &reset, true, "admin", None).unwrap();
        reset.preview_token = proposal["preview_token"].as_str().map(str::to_owned);
        change_groups(&pool, detection_id, &reset, false, "admin", None).unwrap();
        assert!(restore(&pool, first_result.id, "admin").is_err());
        let rerecorded = create(
            &pool,
            &request(4, 100.0, &[step_a], json!({"treatment":1})),
            "admin",
        )
        .unwrap();
        assert_ne!(current()["detection_id"], detection_id);
        assert_eq!(rerecorded.multiplier, 100.0);
    }

    #[test]
    fn manual_step_detection_requires_explicit_identity_and_keeps_charge_once() {
        use crate::repo::step_config_repo::{save, StepConfig, StepConfigItem};
        let (pool, group, project, method) = setup();
        pool.get()
            .unwrap()
            .execute(
                "UPDATE methods SET amount=20,multiplier=1.5 WHERE id=?1",
                [method],
            )
            .unwrap();
        let config = save(
            &pool,
            method,
            &StepConfig {
                treatments: None,
                revision: 0,
                ordered: true,
                steps: [2.0, 3.0]
                    .iter()
                    .enumerate()
                    .map(|(index, coefficient)| StepConfigItem {
                        id: None,
                        name: format!("步骤{}", index + 1),
                        coefficient: *coefficient,
                        enabled: true,
                    })
                    .collect(),
            },
            "admin",
        )
        .unwrap();
        let mut body = source_workload(group, project, method, "rd_sample", 0, 10);
        body.source_type = None;
        body.source_record_id = None;
        body.extra_fields = Some(
            serde_json::json!({"step_work":{"template_id":config.steps[0].id,"detection_quantity":10}}),
        );
        let first = create(&pool, &body, "admin").unwrap();
        let conn = pool.get().unwrap();
        let detection_id = crate::repo::step_detection_repo::detection_for_record(&conn, first.id)
            .unwrap()
            .unwrap();
        let view = crate::repo::step_detection_repo::preview(&conn, "manual", detection_id, None)
            .unwrap()
            .unwrap();
        let group_id = view["groups"][0]["id"].as_i64().unwrap();
        assert_eq!(view["quantity"], 10);
        drop(conn);
        body.extra_fields = Some(
            serde_json::json!({"step_work":{"template_id":config.steps[1].id,"detection_id":detection_id,"group_id":group_id}}),
        );
        let second = create(&pool, &body, "admin").unwrap();
        assert_eq!(second.coefficient_snapshot, 3.0);
        let conn = pool.get().unwrap();
        let amount: f64 = conn.query_row("SELECT COALESCE(SUM(quantity*unit_price*multiplier),0) FROM step_detection_charges WHERE detection_id=?1 AND voided_at IS NULL", [detection_id], |row| row.get(0)).unwrap();
        assert_eq!(amount, 300.0);
        drop(conn);
        assert!(create(&pool, &body, "admin").is_err());
    }

    #[test]
    fn step_group_split_and_merge_require_current_preview_and_preserve_records() {
        use crate::repo::step_config_repo::{save, StepConfig, StepConfigItem};
        use crate::repo::step_detection_repo::{change_groups, GroupChange};
        let (pool, group, project, method) = setup();
        pool.get()
            .unwrap()
            .execute(
                "UPDATE methods SET amount=20,multiplier=1.5 WHERE id=?1",
                [method],
            )
            .unwrap();
        let config = save(
            &pool,
            method,
            &StepConfig {
                treatments: None,
                revision: 0,
                ordered: true,
                steps: [2.0, 3.0]
                    .iter()
                    .enumerate()
                    .map(|(i, c)| StepConfigItem {
                        id: None,
                        name: format!("步骤{}", i + 1),
                        coefficient: *c,
                        enabled: true,
                    })
                    .collect(),
            },
            "admin",
        )
        .unwrap();
        let mut body = source_workload(group, project, method, "rd_sample", 0, 5);
        body.source_type = None;
        body.source_record_id = None;
        body.extra_fields = Some(
            serde_json::json!({"step_work":{"template_id":config.steps[0].id,"detection_quantity":10}}),
        );
        let first = create(&pool, &body, "admin").unwrap();
        let conn = pool.get().unwrap();
        let detection = crate::repo::step_detection_repo::detection_for_record(&conn, first.id)
            .unwrap()
            .unwrap();
        let view = crate::repo::step_detection_repo::preview(&conn, "manual", detection, None)
            .unwrap()
            .unwrap();
        let group1 = view["groups"][0]["id"].as_i64().unwrap();
        let revision = view["revision"].as_i64().unwrap();
        drop(conn);
        let mut change = GroupChange {
            revision,
            operation: "split".into(),
            group_id: group1,
            other_group_id: None,
            quantity: Some(6),
            name: Some("第二组".into()),
            multiplier: None,
            preview_token: None,
        };
        assert!(change_groups(&pool, detection, &change, true, "admin", None).is_err());
        change.quantity = Some(5);
        let preview = change_groups(&pool, detection, &change, true, "admin", None).unwrap();
        assert_eq!(preview["after"]["groups"].as_array().unwrap().len(), 2);
        assert_eq!(
            crate::repo::step_detection_repo::preview(
                &pool.get().unwrap(),
                "manual",
                detection,
                None
            )
            .unwrap()
            .unwrap()["groups"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(change_groups(&pool, detection, &change, false, "admin", None).is_err());
        change.preview_token = preview["preview_token"].as_str().map(str::to_owned);
        let applied = change_groups(&pool, detection, &change, false, "admin", None).unwrap();
        assert!(change_groups(&pool, detection, &change, false, "admin", None).is_err());
        let group2 = applied["after"]["groups"][1]["id"].as_i64().unwrap();
        for (target, step) in [(group1, 1), (group2, 0), (group2, 1)] {
            body.extra_fields = Some(
                serde_json::json!({"step_work":{"template_id":config.steps[step].id,"detection_id":detection,"group_id":target}}),
            );
            create(&pool, &body, "admin").unwrap();
        }
        let conn = pool.get().unwrap();
        let current = crate::repo::step_detection_repo::preview(&conn, "manual", detection, None)
            .unwrap()
            .unwrap();
        let amount: f64 = conn.query_row("SELECT SUM(quantity*unit_price*multiplier) FROM step_detection_charges WHERE detection_id=?1 AND voided_at IS NULL", [detection], |r| r.get(0)).unwrap();
        assert_eq!(amount, 300.0);
        drop(conn);
        let mut merge = GroupChange {
            revision: current["revision"].as_i64().unwrap(),
            operation: "merge".into(),
            group_id: group1,
            other_group_id: Some(group2),
            quantity: None,
            name: None,
            multiplier: None,
            preview_token: None,
        };
        let preview = change_groups(&pool, detection, &merge, true, "admin", None).unwrap();
        assert_eq!(
            preview["before"]["moved_work_record_ids"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        merge.preview_token = preview["preview_token"].as_str().map(str::to_owned);
        let done = change_groups(&pool, detection, &merge, false, "admin", None).unwrap();
        assert_eq!(done["after"]["groups"].as_array().unwrap().len(), 1);
        let conn = pool.get().unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM step_work_entries WHERE detection_id=?1 AND group_id=?2",
                postgres_compat::params![detection, group1],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            4
        );
        assert_eq!(conn.query_row("SELECT SUM(quantity*unit_price*multiplier) FROM step_detection_charges WHERE detection_id=?1 AND voided_at IS NULL", [detection], |r| r.get::<_,f64>(0)).unwrap(), 300.0);
    }

    #[test]
    fn step_group_billing_preserves_date_and_rejects_conflicting_restore() {
        use crate::repo::step_config_repo::{save, StepConfig, StepConfigItem};
        use crate::repo::step_detection_repo::{
            change_groups, detection_for_record, preview, GroupChange,
        };
        let (pool, group, project, method) = setup();
        pool.get()
            .unwrap()
            .execute(
                "UPDATE methods SET amount=10,multiplier=1 WHERE id=?1",
                [method],
            )
            .unwrap();
        let config = save(
            &pool,
            method,
            &StepConfig {
                treatments: None,
                revision: 0,
                ordered: true,
                steps: vec![StepConfigItem {
                    id: None,
                    name: "检测".into(),
                    coefficient: 2.0,
                    enabled: true,
                }],
            },
            "admin",
        )
        .unwrap();
        let template = config.steps[0].id.unwrap();
        let source = source_fixture(&pool, project, "rd_sample", 11);
        let mut body = source_workload(group, project, method, "rd_sample", source, 8);
        body.extra_fields = Some(
            serde_json::json!({"step_work": {"template_id":template, "groups":[{"name":"普通","quantity":8},{"name":"特殊","quantity":3}], "group_index":0}}),
        );
        let standard = create(&pool, &body, "admin").unwrap();
        let conn = pool.get().unwrap();
        let detection = detection_for_record(&conn, standard.id).unwrap().unwrap();
        let initial = preview(&conn, "rd_sample", source, None).unwrap().unwrap();
        assert_eq!(initial["groups"][0]["multiplier"], 1.0);
        assert!(initial["groups"][1]["multiplier"].is_null());
        let special = initial["groups"][1]["id"].as_i64().unwrap();
        drop(conn);
        body.quantity = 3;
        body.multiplier = Some(2.0);
        body.extra_fields =
            Some(serde_json::json!({"step_work":{"template_id":template,"group_id":special}}));
        let old_special = create(&pool, &body, "admin").unwrap();
        let conn = pool.get().unwrap();
        conn.execute("UPDATE step_detection_charges SET charged_at=TIMESTAMPTZ '2026-10-31 14:00:00+00' WHERE detection_id=?1", [detection]).unwrap();
        let view = preview(&conn, "rd_sample", source, None).unwrap().unwrap();
        drop(conn);
        let mut change = GroupChange {
            revision: view["revision"].as_i64().unwrap(),
            operation: "multiplier".into(),
            group_id: special,
            other_group_id: None,
            quantity: None,
            name: None,
            multiplier: Some(3.0),
            preview_token: None,
        };
        let estimate = change_groups(&pool, detection, &change, true, "admin", None).unwrap();
        assert_eq!(estimate["charge_before"], 140.0);
        assert_eq!(estimate["charge_after"], 170.0);
        change.preview_token = estimate["preview_token"].as_str().map(str::to_owned);
        change_groups(&pool, detection, &change, false, "admin", None).unwrap();
        let conn = pool.get().unwrap();
        let retained: i64 = conn.query_row("SELECT COUNT(*) FROM step_detection_charges WHERE detection_id=?1 AND voided_at IS NULL AND charged_at=TIMESTAMPTZ '2026-10-31 14:00:00+00'",[detection], |row| row.get(0)).unwrap();
        assert_eq!(retained, 2);
        drop(conn);
        soft_delete(&pool, old_special.id, "admin", "重录特殊处理").unwrap();
        body.quantity = 2;
        body.multiplier = Some(4.0);
        let replacement = create(&pool, &body, "admin").unwrap();
        assert_eq!(replacement.multiplier, 4.0);
        assert!(restore(&pool, old_special.id, "admin").is_err());
        body.quantity = 1;
        body.multiplier = Some(2.0);
        assert!(create(&pool, &body, "admin").is_err());
        body.multiplier = None;
        assert_eq!(create(&pool, &body, "admin").unwrap().multiplier, 4.0);
    }

    #[test]
    fn multiple_steps_are_atomic_and_charge_once() {
        use crate::repo::step_config_repo::{save, StepConfig, StepConfigItem};
        let (pool, group, project, method) = setup();
        let conn = pool.get().unwrap();
        conn.execute(
            "UPDATE methods SET amount=20,multiplier=1.5 WHERE id=?1",
            [method],
        )
        .unwrap();
        drop(conn);
        let config = save(
            &pool,
            method,
            &StepConfig {
                treatments: None,
                revision: 0,
                ordered: true,
                steps: [2.0, 3.0, 4.0]
                    .iter()
                    .enumerate()
                    .map(|(i, coefficient)| StepConfigItem {
                        id: None,
                        name: format!("步骤{}", i + 1),
                        coefficient: *coefficient,
                        enabled: true,
                    })
                    .collect(),
            },
            "admin",
        )
        .unwrap();
        let ids: Vec<i64> = config.steps.iter().map(|step| step.id.unwrap()).collect();
        let source = source_fixture(&pool, project, "rd_sample", 10);
        let mut body = source_workload(group, project, method, "rd_sample", source, 10);
        body.extra_fields = Some(
            serde_json::json!({"step_work":{"template_id":ids[0],"template_ids":[ids[0],ids[2]]}}),
        );
        assert!(create(&pool, &body, "admin").is_err());
        let conn = pool.get().unwrap();
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM step_detections WHERE source_type='rd_sample' AND source_record_id=?1", [source], |r| r.get::<_,i64>(0)).unwrap(), 0);
        drop(conn);
        body.extra_fields = Some(
            serde_json::json!({"step_work":{"template_id":ids[2],"template_ids":[ids[2],ids[0],ids[1]]}}),
        );
        create(&pool, &body, "admin").unwrap();
        let conn = pool.get().unwrap();
        let rows: (i64, f64) = conn.query_row("SELECT COUNT(*),SUM(w.coefficient_snapshot) FROM work_records w JOIN step_work_entries e ON e.work_record_id=w.id JOIN step_detections d ON d.id=e.detection_id WHERE d.source_type='rd_sample' AND d.source_record_id=?1", [source], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(rows, (3, 9.0));
        let charges: (i64, f64) = conn.query_row("SELECT COUNT(*),COALESCE(SUM(c.quantity*c.unit_price*c.multiplier),0) FROM step_detection_charges c JOIN step_detections d ON d.id=c.detection_id WHERE d.source_type='rd_sample' AND d.source_record_id=?1 AND c.voided_at IS NULL", [source], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(charges, (1, 300.0));
        let flat = crate::api::export_data::query_sheet1_data(
            &conn,
            "2026-10-10",
            "2026-10-10",
            Some(group),
            None,
            None,
        )
        .unwrap();
        assert_eq!(flat.iter().map(|row| row.5).sum::<i64>(), 10);
        let preview =
            crate::repo::step_detection_repo::preview(&conn, "rd_sample", source, Some(method))
                .unwrap()
                .unwrap();
        assert_eq!(preview["unit_price"], 20.0);
        let type_charges = crate::api::rd_export_data::query_sheet11_data(
            &conn,
            "2000-01-01",
            "2100-01-01",
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            type_charges
                .iter()
                .map(|row| row.quantity as f64 * row.unit_price * row.multiplier)
                .sum::<f64>(),
            300.0
        );
        let details =
            crate::repo::rd_record_repo::workload_entries(&pool, source, None, None, None).unwrap();
        assert_eq!(
            (details.recorded_quantity, details.visible_quantity),
            (10, 30)
        );
        assert!(matches!(
            crate::repo::rd_record_repo::soft_delete(&pool, source, "admin", "test"),
            Err(AppError::Conflict(_))
        ));
        let work_ids: Vec<i64> = conn.prepare("SELECT w.id FROM work_records w JOIN step_work_entries e ON e.work_record_id=w.id JOIN detection_steps s ON e.step_id=s.id WHERE w.source_type='rd_sample' AND w.source_record_id=?1 ORDER BY s.sort_order").unwrap().query_map([source], |row| row.get(0)).unwrap().collect::<std::result::Result<_,_>>().unwrap();
        body.quantity = 2;
        body.extra_fields = Some(
            serde_json::json!({"step_work":{"template_id":ids[2],"rework":true,"extra_charge":true}}),
        );
        let rework = create(&pool, &body, "admin").unwrap();
        assert_eq!(
            delete_by_user(
                &pool,
                "detector",
                None,
                Some("2026-10-10"),
                Some("2026-10-10"),
                "admin",
                "test"
            )
            .unwrap(),
            4
        );
        let active = || {
            conn.query_row(
                "SELECT COUNT(*) FROM step_detection_charges WHERE voided_at IS NULL",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
        };
        assert_eq!(active(), 0);
        for &id in &work_ids {
            restore(&pool, id, "admin").unwrap();
        }
        restore(&pool, rework.id, "admin").unwrap();
        assert_eq!(active(), 2);
        assert_eq!(
            soft_delete_range(
                &pool,
                "2026-10-10T00:00:00",
                "2026-10-10T23:59:59",
                "admin",
                "test"
            )
            .unwrap(),
            4
        );
        assert_eq!(active(), 0);
        crate::repo::rd_record_repo::soft_delete(&pool, source, "admin", "test").unwrap();
        assert!(matches!(
            restore(&pool, work_ids[0], "admin"),
            Err(AppError::Conflict(_))
        ));
        crate::repo::rd_record_repo::restore(&pool, source, "admin").unwrap();
        for &id in &work_ids {
            restore(&pool, id, "admin").unwrap();
        }
        restore(&pool, rework.id, "admin").unwrap();
        conn.execute(
            "UPDATE work_records SET deleted_at='2026-10-11' WHERE id IN (?1,?2)",
            postgres_compat::params![work_ids[2], rework.id],
        )
        .unwrap();
        assert_eq!(active(), 2);
        let migration = include_str!("../db/postgres_v2_5_14_billing_snapshots.sql");
        conn.execute_batch(migration).unwrap();
        conn.execute_batch(migration).unwrap();
        assert_eq!(active(), 0);
    }

    #[test]
    fn step_work_records_keep_individual_coefficients_and_one_charge() {
        use crate::repo::step_config_repo::{save, StepConfig, StepConfigItem};
        let (pool, group, project, method) = setup();
        let conn = pool.get().unwrap();
        conn.execute(
            "UPDATE methods SET amount=20,multiplier=1.5 WHERE id=?1",
            [method],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO divisions(name,is_active) VALUES('原计费部门',1)",
            [],
        )
        .unwrap();
        let original_division = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO divisions(name,is_active) VALUES('变更后部门',1)",
            [],
        )
        .unwrap();
        let other_division = conn.last_insert_rowid();
        conn.execute(
            "UPDATE project_groups SET division_id=?1 WHERE id=?2",
            postgres_compat::params![original_division, group],
        )
        .unwrap();
        drop(conn);
        let config = save(
            &pool,
            method,
            &StepConfig {
                treatments: None,
                revision: 0,
                ordered: true,
                steps: [2.0, 3.0, 4.0]
                    .iter()
                    .enumerate()
                    .map(|(i, coefficient)| StepConfigItem {
                        id: None,
                        name: format!("步骤{}", i + 1),
                        coefficient: *coefficient,
                        enabled: true,
                    })
                    .collect(),
            },
            "admin",
        )
        .unwrap();
        let source = source_fixture(&pool, project, "rd_sample", 10);
        let mut body = source_workload(group, project, method, "rd_sample", source, 10);
        assert!(create(&pool, &body, "admin").is_err());
        let mut last_record = 0;
        for (index, step) in config.steps.iter().enumerate() {
            if index == 1 {
                let mut updated = config.clone();
                updated.steps[1].enabled = false;
                updated.steps[1].coefficient = 9.0;
                save(&pool, method, &updated, "admin").unwrap();
            }
            body.extra_fields =
                Some(serde_json::json!({"step_work":{"template_id":step.id.unwrap()}}));
            let row = create(&pool, &body, "admin").unwrap();
            last_record = row.id;
            assert_eq!(row.coefficient_snapshot, [2.0, 3.0, 4.0][index]);
            let conn = pool.get().unwrap();
            let view =
                crate::repo::step_detection_repo::preview(&conn, "rd_sample", source, Some(method))
                    .unwrap()
                    .unwrap();
            assert_eq!(view["steps"].as_array().unwrap().len(), 3);
            assert_eq!(view["groups"][0]["progress"][index]["quantity"], 10);
            assert_eq!(view["project_id"], project);
            let (count, amount): (i64,f64) = conn.query_row(
                "SELECT COUNT(*),COALESCE(SUM(c.quantity*c.unit_price*c.multiplier),0) FROM step_detection_charges c JOIN step_detections d ON d.id=c.detection_id WHERE d.source_type='rd_sample' AND d.source_record_id=?1 AND c.voided_at IS NULL",
                [source], |row| Ok((row.get(0)?,row.get(1)?)),
            ).unwrap();
            assert_eq!(
                (count, amount),
                if index == 2 { (1, 300.0) } else { (0, 0.0) }
            );
            let rows = crate::api::export_data::query_sheet3_data(
                &conn,
                "2000-01-01",
                "2100-01-01",
                None,
                None,
            )
            .unwrap();
            assert_eq!(
                rows.iter()
                    .map(|row| row.quantity as f64 * row.unit_price * row.multiplier)
                    .sum::<f64>(),
                if index == 2 { 300.0 } else { 0.0 }
            );
            assert!(crate::api::export_data::query_sheet3_data(
                &conn,
                "2000-01-01",
                "2100-01-01",
                Some(1),
                None
            )
            .unwrap()
            .is_empty());
            let rd_rows = crate::api::rd_export_data::query_sheet3_data(
                &conn,
                "2000-01-01",
                "2100-01-01",
                None,
                None,
                None,
            )
            .unwrap();
            assert_eq!(
                rd_rows
                    .iter()
                    .map(|row| row.quantity as f64 * row.unit_price * row.multiplier)
                    .sum::<f64>(),
                if index == 2 { 300.0 } else { 0.0 }
            );
            assert!(crate::api::rd_export_data::query_sheet3_data(
                &conn,
                "2000-01-01",
                "2100-01-01",
                Some(1),
                None,
                None
            )
            .unwrap()
            .is_empty());
            let expected = if index == 2 { 300.0 } else { 0.0 };
            let rd4 = crate::api::rd_export_data::query_sheet4_data(
                &conn,
                "2000-01-01",
                "2100-01-01",
                None,
                None,
                None,
            )
            .unwrap();
            let rd7 = crate::api::rd_export_data::query_sheet7_data(
                &conn,
                "2000-01-01",
                "2100-01-01",
                None,
                None,
                None,
            )
            .unwrap();
            let rd8 = crate::api::rd_export_data::query_sheet8_data(
                &conn,
                "2000-01-01",
                "2100-01-01",
                None,
                None,
                None,
            )
            .unwrap();
            assert_eq!(
                rd4.iter()
                    .map(|r| r.quantity as f64 * r.unit_price * r.multiplier)
                    .sum::<f64>(),
                expected
            );
            assert_eq!(
                rd7.iter()
                    .map(|r| r.quantity as f64 * r.unit_price * r.multiplier)
                    .sum::<f64>(),
                expected
            );
            assert_eq!(
                rd8.iter()
                    .map(|r| r.quantity as f64 * r.unit_price * r.multiplier)
                    .sum::<f64>(),
                expected
            );
            assert!(crate::api::rd_export_data::query_sheet3_data(
                &conn,
                "2000-01-01",
                "2100-01-01",
                None,
                None,
                Some(&[])
            )
            .unwrap()
            .is_empty());
            if index == 2 {
                let first: i64 = conn
                    .query_row(
                        "SELECT MIN(work_record_id) FROM step_work_entries",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                conn.execute("UPDATE work_records SET detection_division_id=?1,execution_division_id=?1,division_id=?1 WHERE id=?2", postgres_compat::params![other_division,first]).unwrap();
                let old_scope = crate::api::export_data::query_sheet3_data(
                    &conn,
                    "2000-01-01",
                    "2100-01-01",
                    None,
                    Some(&[original_division]),
                )
                .unwrap();
                let new_scope = crate::api::export_data::query_sheet3_data(
                    &conn,
                    "2000-01-01",
                    "2100-01-01",
                    None,
                    Some(&[other_division]),
                )
                .unwrap();
                assert_eq!(
                    old_scope
                        .iter()
                        .map(|r| r.quantity as f64 * r.unit_price * r.multiplier)
                        .sum::<f64>(),
                    300.0
                );
                assert!(new_scope.is_empty());
            }
        }
        assert!(create(&pool, &body, "admin").is_err());
        soft_delete(&pool, last_record, "admin", "测试删除").unwrap();
        let conn = pool.get().unwrap();
        let active: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM step_detection_charges WHERE voided_at IS NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(active, 0);
        drop(conn);
        restore(&pool, last_record, "admin").unwrap();
        body.quantity = 2;
        body.extra_fields = Some(
            serde_json::json!({"step_work":{"template_id":config.steps[2].id.unwrap(),"rework":true,"extra_charge":true}}),
        );
        let rework = create(&pool, &body, "admin").unwrap();
        let amount = || -> f64 {
            pool.get().unwrap().query_row("SELECT COALESCE(SUM(quantity*unit_price*multiplier),0) FROM step_detection_charges WHERE voided_at IS NULL", [], |row| row.get(0)).unwrap()
        };
        assert_eq!(amount(), 360.0);
        let conn = pool.get().unwrap();
        let rows = crate::api::export_data::query_sheet7_data(
            &conn,
            "2000-01-01",
            "2100-01-01",
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            rows.iter()
                .map(|row| row.quantity as f64 * row.unit_price * row.multiplier)
                .sum::<f64>(),
            360.0
        );
        assert!(crate::api::export_data::query_sheet7_data(
            &conn,
            "2000-01-01",
            "2100-01-01",
            None,
            Some(&[])
        )
        .unwrap()
        .is_empty());
        drop(conn);
        soft_delete(&pool, rework.id, "admin", "测试返工删除").unwrap();
        assert_eq!(amount(), 300.0);
        restore(&pool, rework.id, "admin").unwrap();
        assert_eq!(amount(), 360.0);
        let edit: RecordUpdate = serde_json::from_value(serde_json::json!({"quantity":3})).unwrap();
        update(&pool, rework.id, &edit, "admin").unwrap();
        assert_eq!(amount(), 390.0);
        let conn = pool.get().unwrap();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM work_records WHERE source_type='rd_sample' AND source_record_id=?1", [source], |row| row.get(0)).unwrap();
        assert_eq!(count, 4);
    }

    #[test]
    fn step_quantity_groups_transaction_and_charge() {
        use crate::repo::step_config_repo::{save, StepConfig, StepConfigItem};
        let (pool, group, project, method) = setup();
        pool.get()
            .unwrap()
            .execute(
                "UPDATE methods SET amount=20,multiplier=1.5 WHERE id=?1",
                [method],
            )
            .unwrap();
        let config = save(
            &pool,
            method,
            &StepConfig {
                treatments: None,
                revision: 0,
                ordered: true,
                steps: [2.0, 3.0]
                    .iter()
                    .enumerate()
                    .map(|(i, c)| StepConfigItem {
                        id: None,
                        name: format!("步骤{}", i + 1),
                        coefficient: *c,
                        enabled: true,
                    })
                    .collect(),
            },
            "admin",
        )
        .unwrap();
        let source = source_fixture(&pool, project, "rd_sample", 10);
        let mut body = source_workload(group, project, method, "rd_sample", source, 5);
        body.extra_fields = Some(serde_json::json!({"step_work": {
            "template_id": config.steps[0].id.unwrap(), "groups": [
                {"name":"先做", "quantity":5}, {"name":"后做", "quantity":4}
            ], "group_index": 0
        }}));
        assert!(create(&pool, &body, "admin").is_err());
        let count: i64 = pool
            .get()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM step_detections", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
        body.extra_fields.as_mut().unwrap()["step_work"]["groups"][1]["quantity"] = 5.into();
        let first = create(&pool, &body, "admin").unwrap();
        assert_eq!(
            crate::repo::rd_record_repo::get_by_id(&pool, source)
                .unwrap()
                .recorded_quantity,
            0
        );
        let conn = pool.get().unwrap();
        let groups: Vec<i64> = conn
            .prepare("SELECT id FROM detection_quantity_groups ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<postgres_compat::Result<_>>()
            .unwrap();
        drop(conn);
        assert_eq!(groups.len(), 2);
        let conn = pool.get().unwrap();
        let detection = crate::repo::step_detection_repo::detection_for_record(&conn, first.id)
            .unwrap()
            .unwrap();
        let view = crate::repo::step_detection_repo::preview(&conn, "rd_sample", source, None)
            .unwrap()
            .unwrap();
        let snapshot: String = conn
            .query_row(
                "SELECT to_jsonb(s)::text FROM rd_work_records s WHERE id=?1",
                [source],
                |r| r.get(0),
            )
            .unwrap();
        drop(conn);
        let change = crate::repo::step_detection_repo::GroupChange {
            revision: view["revision"].as_i64().unwrap(),
            operation: "split".into(),
            group_id: groups[1],
            other_group_id: None,
            quantity: Some(2),
            name: Some("拆出".into()),
            multiplier: None,
            preview_token: None,
        };
        assert!(crate::repo::step_detection_repo::change_groups(
            &pool,
            detection,
            &change,
            true,
            "admin",
            Some("stale")
        )
        .is_err());
        assert!(crate::repo::step_detection_repo::change_groups(
            &pool,
            detection,
            &change,
            true,
            "admin",
            Some(&snapshot)
        )
        .is_ok());
        body.extra_fields = Some(
            serde_json::json!({"step_work":{"template_id":config.steps[1].id.unwrap(),"group_id":groups[1]}}),
        );
        assert!(create(&pool, &body, "admin").is_err());
        for (group_index, step_index) in [(0, 1), (1, 0), (1, 1)] {
            body.extra_fields = Some(
                serde_json::json!({"step_work":{"template_id":config.steps[step_index].id.unwrap(),"group_id":groups[group_index]}}),
            );
            create(&pool, &body, "admin").unwrap();
            let expected = if group_index == 0 {
                5
            } else if step_index == 0 {
                5
            } else {
                10
            };
            assert_eq!(
                crate::repo::rd_record_repo::get_by_id(&pool, source)
                    .unwrap()
                    .recorded_quantity,
                expected
            );
            let amount: f64 = pool.get().unwrap().query_row("SELECT COALESCE(SUM(quantity*unit_price*multiplier),0) FROM step_detection_charges WHERE voided_at IS NULL", [], |r| r.get(0)).unwrap();
            assert_eq!(
                amount,
                if group_index == 1 && step_index == 1 {
                    300.0
                } else {
                    0.0
                }
            );
        }
        assert!(create(&pool, &body, "admin").is_err());
    }
    fn audit_count(pool: &DbPool) -> i64 {
        pool.get()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM audit_log", [], |row| row.get(0))
            .unwrap()
    }

    fn trash_id(pool: &DbPool, record_id: i64) -> i64 {
        pool.get()
            .unwrap()
            .query_row(
                "SELECT id FROM trash_entries WHERE table_name='work_records' AND record_id=?1
                 AND restored_at IS NULL AND purged_at IS NULL",
                [record_id],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn source_totals_reject_overflow_instead_of_wrapping() {
        let (pool, _, project, _) = setup();
        let conn = pool.get().unwrap();
        for source_type in ["rd_sample", "sample_info_sample"] {
            let source = source_fixture(&pool, project, source_type, 10);
            conn.execute("INSERT INTO work_records(project_id,user_name,quantity,recorded_at,source_type,source_record_id,business_no)
              VALUES(?1,'detector',2000000000,'2026-10-10',?2,?3,?2 || '1'),(?1,'detector',2000000000,'2026-10-10',?2,?3,?2 || '2')",
              postgres_compat::params![project,source_type,source]).unwrap();
            assert!(source_quantity(&pool, source_type, source).is_err());
            if source_type == "sample_info_sample" {
                assert!(sample_info_source_quantity(&pool, source).is_err());
            }
        }
    }

    #[test]
    fn sample_cross_lab_keeps_sending_source_and_rejects_changed_scope() {
        let (pool, group, project, method) = setup();
        let conn = pool.get().unwrap();
        conn.execute(
            "INSERT INTO divisions(name,is_active) VALUES('execution',1)",
            [],
        )
        .unwrap();
        let execution = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO divisions(name,is_active) VALUES('sending',1)",
            [],
        )
        .unwrap();
        let sending = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO project_groups(name,division_id) VALUES('source-lab',?1)",
            [sending],
        )
        .unwrap();
        let source_group = conn.last_insert_rowid();
        conn.execute(
            "UPDATE project_groups SET division_id=?1 WHERE id=?2",
            postgres_compat::params![execution, group],
        )
        .unwrap();
        conn.execute(
            "UPDATE projects SET project_division_id=?1 WHERE id=?2",
            postgres_compat::params![execution, project],
        )
        .unwrap();
        let source = source_fixture(&pool, project, "sample_info_sample", 8);
        conn.execute("UPDATE sample_info_records SET group_id=?1,division_id=?2,lab_name='source-lab',type_key='icp',sampled_at='2026-10-10',status='待检测' WHERE id=?3",postgres_compat::params![source_group,sending,source]).unwrap();
        let mut body = source_workload(group, project, method, "sample_info_sample", source, 4);
        body.division_id = Some(execution);
        body.extra_fields = Some(
            serde_json::json!({"source_access_snapshot":{"division_id":sending,"execution_division_id":null,"type_key":"icp","group_id":source_group,"execution_group_id":null}}),
        );
        let record = create_sample_workload(&pool, &body, "admin", None).unwrap();
        assert_eq!(record.execution_division_id, Some(execution));
        assert_eq!(record.execution_group_id, Some(group));
        assert_eq!(record.sending_division_id, Some(sending));
        assert_eq!(record.sending_group_id, Some(source_group));
        conn.execute("UPDATE projects SET coefficient=9.0 WHERE id=?1", [project])
            .unwrap();
        conn.execute(
            "UPDATE methods SET full_name='Master name changed after recording' WHERE id=?1",
            [method],
        )
        .unwrap();
        conn.execute("INSERT INTO method_type_links(method_id,method_type_id) SELECT ?1,id FROM method_types WHERE name='辅助工作'",[method]).unwrap();
        conn.execute(
            "DELETE FROM project_method_links WHERE project_id=?1 AND method_id=?2",
            postgres_compat::params![project, method],
        )
        .unwrap();
        let metadata: RecordUpdate = serde_json::from_value(serde_json::json!({"project_id":project,"method_id":method,"group_id":group,"division_id":execution,"quantity":5,"multiplier":2.0,"recorded_at":"2026-10-11T10:00:00"})).unwrap();
        assert!(sample_workload_bindings_unchanged(&conn, record.id, &metadata).unwrap());
        let edited = update(&pool, record.id, &metadata, "admin").unwrap();
        assert_eq!(
            (
                edited.quantity,
                edited.multiplier,
                edited.coefficient_snapshot
            ),
            (5, 2.0, 1.5)
        );
        assert_eq!(edited.method_name.as_deref(), Some("Method01 Full"));
        assert_eq!(edited.execution_group_id, Some(group));
        assert_eq!(edited.sending_group_id, Some(source_group));
        assert_eq!(edited.sending_division_id, Some(sending));
        let classification: String = conn
            .query_row(
                "SELECT detection_type_snapshot FROM work_records WHERE id=?1",
                [record.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(classification, "液相");
        body.quantity = 1;
        conn.execute(
            "UPDATE sample_info_records SET type_key='mass' WHERE id=?1",
            [source],
        )
        .unwrap();
        assert!(create_sample_workload(&pool, &body, "admin", None).is_err());
        assert_eq!(sample_info_source_quantity(&pool, source).unwrap(), 5);
    }

    #[test]
    fn sample_metadata_edits_do_not_relax_mainstream_or_rd_bindings() {
        let (pool, group, project, method) = setup();
        let source = source_fixture(&pool, project, "sample_info", 10);
        let conn = pool.get().unwrap();
        conn.execute("UPDATE sample_info_records SET sampled_at='2026-10-10T09:00:00',status='待检测' WHERE id=?1",[source]).unwrap();
        let body = source_workload(group, project, method, "sample_info", source, 2);
        let mut mainstream = source_workload(group, project, method, "sample_info", source, 1);
        mainstream.source_type = None;
        mainstream.source_record_id = None;
        let ordinary = create(&pool, &mainstream, "admin").unwrap();
        conn.execute(
            "DELETE FROM project_method_links WHERE project_id=?1 AND method_id=?2",
            postgres_compat::params![project, method],
        )
        .unwrap();
        let sample = create_sample_workload(&pool, &body, "admin", None).unwrap();
        assert!(create(&pool, &mainstream, "admin").is_err());
        let rd_source = source_fixture(&pool, project, "rd_sample", 10);
        let rd = source_workload(group, project, method, "rd_sample", rd_source, 1);
        assert!(create(&pool, &rd, "admin").is_err());
        assert!(
            create_sample_workload(&pool, &rd, "admin", None).is_err(),
            "the sample-only creator cannot be used for RD"
        );

        let edit: RecordUpdate = serde_json::from_value(serde_json::json!({"project_id":project,"method_id":method,"group_id":group,"quantity":3,"multiplier":2.0,"recorded_at":"2026-10-11T10:00:00"})).unwrap();
        assert!(!sample_workload_bindings_unchanged(&conn, ordinary.id, &edit).unwrap());
        assert!(update(&pool, ordinary.id, &edit, "admin").is_err());
        let changed = update(&pool, sample.id, &edit, "admin").unwrap();
        assert_eq!(
            (
                changed.quantity,
                changed.multiplier,
                changed.coefficient_snapshot
            ),
            (3, 2.0, 1.5)
        );
        assert_eq!(changed.method_id, Some(method));
        for payload in [
            serde_json::json!({"project_id":project+10000,"quantity":4}),
            serde_json::json!({"method_id":method+10000,"quantity":4}),
            serde_json::json!({"group_id":group+10000,"quantity":4}),
            serde_json::json!({"division_id":10000,"quantity":4}),
            serde_json::json!({"user_name":"other-account","quantity":4}),
            serde_json::json!({"quantity":11}),
        ] {
            let invalid: RecordUpdate = serde_json::from_value(payload).unwrap();
            assert!(update(&pool, sample.id, &invalid, "admin").is_err());
        }
        assert_eq!(sample_info_source_quantity(&pool, source).unwrap(), 3);
        let mut guarded: RecordUpdate=serde_json::from_value(serde_json::json!({"project_id":project,"method_id":method,"group_id":group,"user_name":"detector","multiplier":3.0})).unwrap();
        guarded.source_type = Some("sample_info".into());
        guarded.source_record_id = Some(source);
        guarded.sender_user_id = sample.subject_user_id;
        assert!(sample_workload_bindings_unchanged(&conn, sample.id, &guarded).unwrap());
        conn.execute(
            "UPDATE work_records SET group_id=NULL WHERE id=?1",
            [sample.id],
        )
        .unwrap();
        assert!(
            update(&pool, sample.id, &guarded, "admin").is_err(),
            "an internally captured metadata snapshot cannot silently change a concurrent binding"
        );
        conn.execute(
            "UPDATE work_records SET group_id=?1,source_record_id=NULL WHERE id=?2",
            postgres_compat::params![group, sample.id],
        )
        .unwrap();
        assert!(!sample_workload_bindings_unchanged(&conn, sample.id, &edit).unwrap());
        assert!(update(&pool, sample.id, &guarded, "admin").is_err());
        guarded.source_type = Some("sample_info_sample".into());
        assert!(
            !sample_workload_bindings_unchanged(&conn, ordinary.id, &guarded).unwrap(),
            "only persisted SI provenance grants the metadata exception"
        );
    }

    #[test]
    fn sample_standard_target_rechecks_state_and_preserves_metering_snapshots() {
        let (pool, group, project, method) = setup();
        let source = source_fixture(&pool, project, "sample_info_sample", 11);
        let conn = pool.get().unwrap();
        conn.execute(
            "INSERT INTO divisions(name,is_active) VALUES('metering-department',1)",
            [],
        )
        .unwrap();
        let division = conn.last_insert_rowid();
        conn.execute(
            "UPDATE project_groups SET division_id=?1 WHERE id=?2",
            postgres_compat::params![division, group],
        )
        .unwrap();
        conn.execute(
            "UPDATE projects SET project_division_id=?1 WHERE id=?2",
            postgres_compat::params![division, project],
        )
        .unwrap();
        conn.execute("UPDATE sample_info_records SET sampled_at='2026-10-10T09:00:00',status='待检测' WHERE id=?1", [source]).unwrap();
        let mut body = source_workload(group, project, method, "sample_info_sample", source, 4);
        body.division_id = Some(division);
        body.extra_fields = Some(
            serde_json::json!({"source_notes":"note", "source_project_name":"original text", "match_source":"manual"}),
        );
        let record = create_sample_workload(&pool, &body, "admin", None).unwrap();
        assert_eq!(record.coefficient_snapshot, 1.5); // 标准方法系数，与项目系数 2.0 独立。
        let stored: String = conn
            .query_row(
                "SELECT extra_fields FROM work_records WHERE id=?1",
                [record.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&stored).unwrap(),
            body.extra_fields.clone().unwrap()
        );
        conn.execute(
            "UPDATE methods SET name='renamed',full_name='Renamed Full',coefficient=9 WHERE id=?1",
            [method],
        )
        .unwrap();
        let flat = crate::api::export_data::query_sheet1_data(
            &conn,
            "2026-10-10",
            "2026-10-10",
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(flat[0].3, "Method01 Full");
        assert_eq!(flat[0].7, 1.5);
        for status in ["退回待修改", "待取样"] {
            conn.execute(
                "UPDATE sample_info_records SET status=?1 WHERE id=?2",
                postgres_compat::params![status, source],
            )
            .unwrap();
            assert!(create_sample_workload(&pool, &body, "admin", None).is_err());
        }
        conn.execute("UPDATE sample_info_records SET status='已检测',deleted_at=CURRENT_TIMESTAMP WHERE id=?1",[source]).unwrap();
        assert!(create_sample_workload(&pool, &body, "admin", None).is_err());
        conn.execute(
            "UPDATE sample_info_records SET deleted_at=NULL WHERE id=?1",
            [source],
        )
        .unwrap();
        conn.execute(
            "DELETE FROM project_method_links WHERE project_id=?1 AND method_id=?2",
            postgres_compat::params![project, method],
        )
        .unwrap();
        body.quantity = 1;
        let unlinked = create_sample_workload(&pool, &body, "admin", None).unwrap();
        assert_eq!(unlinked.method_id, Some(method));
        assert_eq!(unlinked.coefficient_snapshot, 9.0);
        body.method_id = None;
        body.quantity = 3;
        create_sample_workload(
            &pool,
            &body,
            "admin",
            Some(("custom A", Some("manual instrument"))),
        )
        .unwrap();
        create_sample_workload(&pool, &body, "admin", Some(("custom B", None))).unwrap();
        assert!(create_sample_workload(&pool, &body, "admin", Some(("custom C", None))).is_err());
        let flat = crate::api::export_data::query_sheet1_data(
            &conn,
            "2026-10-10",
            "2026-10-10",
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(flat.len(), 4);
        assert!(flat.iter().any(|row| row.3 == "custom A" && row.5 == 3));
        assert!(flat.iter().any(|row| row.3 == "custom B" && row.5 == 3));
        assert!(crate::api::export_data::query_sheet2_data(
            &conn,
            "2026-10-10",
            "2026-10-10",
            None,
            None
        )
        .unwrap()
        .iter()
        .any(|row| row.method == "custom A"));
        assert!(crate::api::export_data::query_sheet5_data(
            &conn,
            "2026-10-10",
            "2026-10-10",
            None,
            None
        )
        .unwrap()
        .iter()
        .any(|row| row.method == "custom B"));
        assert_eq!(sample_info_source_quantity(&pool, source).unwrap(), 11);
    }

    #[test]
    fn checked_metadata_edits_keep_source_capacity_history_and_note_storage_intact() {
        for source_type in ["rd_sample", "sample_info_sample", "sample_info"] {
            let (pool, group, project, method) = setup();
            let source = source_fixture(&pool, project, source_type, 10);
            let record = create(
                &pool,
                &source_workload(group, project, method, source_type, source, 4),
                "admin",
            )
            .unwrap();
            create(
                &pool,
                &source_workload(group, project, method, source_type, source, 3),
                "admin",
            )
            .unwrap();
            let conn = pool.get().unwrap();
            conn.execute(
                "UPDATE work_records SET group_id=NULL,instrument_type_snapshot='辅助工作',updated_at='',
                 extra_info='old fallback',extra_fields=?1 WHERE id=?2",
                postgres_compat::params![r#"{"preserved":"keep","source_notes":"old note"}"#,record.id],
            ).unwrap();
            conn.execute(
                "UPDATE methods SET is_active=0,coefficient=999 WHERE id=?1",
                [method],
            )
            .unwrap();
            let revision = maintenance_revision_on_conn(&conn, record.id).unwrap();
            let audits_before = audit_count(&pool);
            let too_many =
                serde_json::from_value(serde_json::json!({"quantity":8,"notes":"must roll back"}))
                    .unwrap();
            assert!(matches!(
                update_checked(&pool, record.id, &too_many, "admin", Some(&revision)),
                Err(AppError::Validation(_))
            ));
            assert_eq!(audit_count(&pool), audits_before);
            assert_eq!(record_notes_on_conn(&conn, record.id).unwrap(), "old note");
            let edited = crate::service::record_service::update_record_metadata(
                &pool,record.id,
                &serde_json::from_value(serde_json::json!({"quantity":4,"recorded_at":"2026-10-10T23:30:00Z","notes":"corrected note"})).unwrap(),
                "admin",&revision,
            ).unwrap();
            assert_eq!(edited.recorded_at, "2026-10-11T07:30:00");
            assert_eq!(edited.quantity, 4);
            assert_eq!(edited.method_id, record.method_id);
            assert_eq!(edited.coefficient_snapshot, record.coefficient_snapshot);
            let extra: String = conn
                .query_row(
                    "SELECT extra_fields FROM work_records WHERE id=?1",
                    [record.id],
                    |row| row.get(0),
                )
                .unwrap();
            let extra: serde_json::Value = serde_json::from_str(&extra).unwrap();
            assert_eq!(extra["preserved"], "keep");
            assert_eq!(extra["source_notes"], "corrected note");
            assert!(matches!(
                update_checked(
                    &pool,
                    record.id,
                    &serde_json::from_value(serde_json::json!({"notes":"stale"})).unwrap(),
                    "admin",
                    Some(&revision)
                ),
                Err(AppError::Conflict(_))
            ));
            let revision = maintenance_revision_on_conn(&conn, record.id).unwrap();
            crate::service::record_service::update_record_metadata(
                &pool,
                record.id,
                &serde_json::from_value(serde_json::json!({"notes":""})).unwrap(),
                "admin",
                &revision,
            )
            .unwrap();
            assert_eq!(record_notes_on_conn(&conn, record.id).unwrap(), "");
            let cleared: (String,String)=conn.query_row(
                "SELECT extra_info,labflow_try_jsonb(extra_fields)->>'source_notes' FROM work_records WHERE id=?1",
                [record.id],|row|Ok((row.get(0)?,row.get(1)?)),
            ).unwrap();
            assert_eq!(cleared, ("".into(), "".into()));
            let audit: (String,String)=conn.query_row(
                "SELECT before_json,after_json FROM audit_log WHERE table_name='work_records' AND record_id=?1 AND action='update' ORDER BY id DESC LIMIT 1",
                [record.id],|row|Ok((row.get(0)?,row.get(1)?)),
            ).unwrap();
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&audit.0).unwrap()["notes"],
                "corrected note"
            );
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&audit.1).unwrap()["notes"],
                ""
            );
            for raw in ["{broken", r#"["non-object","preserved"]"#] {
                conn.execute(
                    "UPDATE work_records SET extra_fields=?1,extra_info='old fallback' WHERE id=?2",
                    postgres_compat::params![raw, record.id],
                )
                .unwrap();
                let revision = maintenance_revision_on_conn(&conn, record.id).unwrap();
                crate::service::record_service::update_record_metadata(
                    &pool,
                    record.id,
                    &serde_json::from_value(serde_json::json!({"notes":"safe fallback"})).unwrap(),
                    "admin",
                    &revision,
                )
                .unwrap();
                assert_eq!(
                    record_notes_on_conn(&conn, record.id).unwrap(),
                    "safe fallback"
                );
                assert_eq!(
                    conn.query_row(
                        "SELECT extra_fields FROM work_records WHERE id=?1",
                        [record.id],
                        |row| row.get::<_, String>(0)
                    )
                    .unwrap(),
                    raw
                );
            }
            let revision = maintenance_revision_on_conn(&conn, record.id).unwrap();
            assert!(matches!(
                crate::service::record_service::update_record_metadata(
                    &pool,
                    record.id,
                    &serde_json::from_value(
                        serde_json::json!({"method_id":method,"notes":"must not bind"})
                    )
                    .unwrap(),
                    "admin",
                    &revision,
                ),
                Err(AppError::Validation(_))
            ));
        }
    }

    #[test]
    fn source_quantity_edits_validate_remaining_and_preserve_failed_writes() {
        for source_type in ["rd_sample", "sample_info_sample", "sample_info"] {
            let (pool, group, project, method) = setup();
            let source = source_fixture(&pool, project, source_type, 10);
            let record = create(
                &pool,
                &source_workload(group, project, method, source_type, source, 4),
                "admin",
            )
            .unwrap();
            create(
                &pool,
                &source_workload(group, project, method, source_type, source, 3),
                "admin",
            )
            .unwrap();
            let audits_before = audit_count(&pool);
            for quantity in [8, 0, -1] {
                let body =
                    serde_json::from_value(serde_json::json!({"quantity": quantity})).unwrap();
                assert!(matches!(
                    update(&pool, record.id, &body, "admin"),
                    Err(AppError::Validation(_))
                ));
            }
            assert_eq!(get_by_id(&pool, record.id).unwrap().quantity, 4);
            assert_eq!(audit_count(&pool), audits_before);
            assert_eq!(
                trace_repo::list(&pool, "work_records", record.id)
                    .unwrap()
                    .len(),
                1
            );
            for quantity in [7, 2] {
                let body =
                    serde_json::from_value(serde_json::json!({"quantity": quantity})).unwrap();
                assert_eq!(
                    update(&pool, record.id, &body, "admin").unwrap().quantity,
                    quantity
                );
            }
        }
    }

    #[test]
    fn historical_excess_allows_metadata_and_strict_reduction_only() {
        for source_type in ["rd_sample", "sample_info_sample"] {
            let (pool, group, project, method) = setup();
            let source = source_fixture(&pool, project, source_type, 10);
            let record = create(
                &pool,
                &source_workload(group, project, method, source_type, source, 4),
                "admin",
            )
            .unwrap();
            create(
                &pool,
                &source_workload(group, project, method, source_type, source, 3),
                "admin",
            )
            .unwrap();
            let table = if source_type == "rd_sample" {
                "rd_work_records"
            } else {
                "sample_info_records"
            };
            pool.get()
                .unwrap()
                .execute(
                    &format!("UPDATE {table} SET quantity=5 WHERE id=?1"),
                    [source],
                )
                .unwrap();
            for body in [
                serde_json::json!({"multiplier": 1.2}),
                serde_json::json!({"quantity": 4, "multiplier": 1.4}),
            ] {
                update(
                    &pool,
                    record.id,
                    &serde_json::from_value(body).unwrap(),
                    "admin",
                )
                .unwrap();
            }
            let increase = serde_json::from_value(serde_json::json!({"quantity": 5})).unwrap();
            assert!(matches!(
                update(&pool, record.id, &increase, "admin"),
                Err(AppError::Validation(_))
            ));
            for quantity in [3, 2] {
                let body =
                    serde_json::from_value(serde_json::json!({"quantity": quantity})).unwrap();
                update(&pool, record.id, &body, "admin").unwrap();
            }
            // 来源被物理清理后，元数据可编辑，新增或数量变化仍必须拒绝。
            pool.get()
                .unwrap()
                .execute(&format!("DELETE FROM {table} WHERE id=?1"), [source])
                .unwrap();
            let metadata =
                serde_json::from_value(serde_json::json!({"quantity": 2, "multiplier": 1.6}))
                    .unwrap();
            update(&pool, record.id, &metadata, "admin").unwrap();
            let decrease = serde_json::from_value(serde_json::json!({"quantity": 1})).unwrap();
            assert!(matches!(
                update(&pool, record.id, &decrease, "admin"),
                Err(AppError::Validation(_))
            ));
        }
    }

    #[test]
    fn source_restores_validate_capacity_and_rollback_trash_and_audit() {
        for source_type in ["rd_sample", "sample_info_sample", "sample_info"] {
            let (pool, group, project, method) = setup();
            let source = source_fixture(&pool, project, source_type, 10);
            let record = create(
                &pool,
                &source_workload(group, project, method, source_type, source, 4),
                "admin",
            )
            .unwrap();
            create(
                &pool,
                &source_workload(group, project, method, source_type, source, 6),
                "admin",
            )
            .unwrap();
            soft_delete(&pool, record.id, "admin", "test").unwrap();
            let replacement = create(
                &pool,
                &source_workload(group, project, method, source_type, source, 4),
                "admin",
            )
            .unwrap();
            let entry_id = trash_id(&pool, record.id);
            let audits_before = audit_count(&pool);
            let trace_before = trace_repo::list(&pool, "work_records", record.id)
                .unwrap()
                .len();
            assert!(matches!(
                restore(&pool, record.id, "admin"),
                Err(AppError::Validation(_))
            ));
            assert!(matches!(
                trash_repo::restore(&pool, entry_id, 1, "admin"),
                Err(AppError::Validation(_))
            ));
            assert!(get_by_id(&pool, record.id).unwrap().deleted_at.is_some());
            assert!(trash_repo::get_active(&pool, entry_id).is_ok());
            assert_eq!(audit_count(&pool), audits_before);
            assert_eq!(
                trace_repo::list(&pool, "work_records", record.id)
                    .unwrap()
                    .len(),
                trace_before
            );

            soft_delete(&pool, replacement.id, "admin", "test").unwrap();
            assert!(restore(&pool, record.id, "admin")
                .unwrap()
                .deleted_at
                .is_none());
            assert!(trash_repo::get_active(&pool, entry_id).is_err());
            soft_delete(&pool, record.id, "admin", "test").unwrap();
            let entry_id = trash_id(&pool, record.id);
            trash_repo::restore(&pool, entry_id, 1, "admin").unwrap();
            assert!(get_by_id(&pool, record.id).unwrap().deleted_at.is_none());
            assert!(trash_repo::get_active(&pool, entry_id).is_err());
        }
    }

    #[test]
    fn concurrent_source_create_update_restore_share_capacity_including_sample_aliases() {
        for source_type in ["rd_sample", "sample_info_sample"] {
            let (pool, group, project, method) = setup();
            let source = source_fixture(&pool, project, source_type, 8);
            let edit_type = if source_type == "rd_sample" {
                source_type
            } else {
                "sample_info"
            };
            let editing = create(
                &pool,
                &source_workload(group, project, method, edit_type, source, 2),
                "admin",
            )
            .unwrap();
            create(
                &pool,
                &source_workload(group, project, method, source_type, source, 4),
                "admin",
            )
            .unwrap();
            let restoring = create(
                &pool,
                &source_workload(group, project, method, source_type, source, 2),
                "admin",
            )
            .unwrap();
            soft_delete(&pool, restoring.id, "admin", "test").unwrap();
            let gate = std::sync::Arc::new(std::sync::Barrier::new(4));
            let mut workers = Vec::new();
            for operation in 0..3 {
                let pool = pool.clone();
                let gate = gate.clone();
                let edit_id = editing.id;
                let restore_id = restoring.id;
                workers.push(std::thread::spawn(move || {
                    gate.wait();
                    match operation {
                        0 => create(
                            &pool,
                            &source_workload(group, project, method, source_type, source, 2),
                            "admin",
                        )
                        .map(|_| ()),
                        1 => update(
                            &pool,
                            edit_id,
                            &serde_json::from_value(serde_json::json!({"quantity": 4})).unwrap(),
                            "admin",
                        )
                        .map(|_| ()),
                        _ => restore(&pool, restore_id, "admin").map(|_| ()),
                    }
                }));
            }
            gate.wait();
            let outcomes: Vec<_> = workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .collect();
            assert_eq!(outcomes.iter().filter(|result| result.is_ok()).count(), 1);
            assert!(outcomes
                .iter()
                .filter_map(|result| result.as_ref().err())
                .all(|error| matches!(error, AppError::Validation(_))));
            let recorded = if source_type == "rd_sample" {
                source_quantity(&pool, source_type, source).unwrap()
            } else {
                sample_info_source_quantity(&pool, source).unwrap()
            };
            assert_eq!(recorded, 8);
        }
    }

    #[test]
    fn score_snapshot_and_trace_survive_master_data_change() {
        let (pool, group, project, method) = setup();
        let record = create(
            &pool,
            &RecordCreate {
                project_id: project,
                method_id: Some(method),
                original_method_id: None,
                method_config_revision: None,
                multiplier_source: None,
                user_name: "detector01".into(),
                sender_user_id: None,
                quantity: 3,
                recorded_at: "2026-07-18T09:00:00".into(),
                recorded_at_defaulted: false,
                group_id: Some(group),
                multiplier: None,
                high_item: Some("High01".into()),
                division_id: None,
                extra_fields: None,
                source_type: None,
                source_record_id: None,
            },
            "admin",
        )
        .unwrap();
        assert!(record.business_no.starts_with("WK-20260718-"));
        assert_eq!(record.coefficient_snapshot, 1.5);
        assert_eq!(record.instrument_code, "LC-01");
        assert_eq!(record.instrument_type, "液相");
        pool.get()
            .unwrap()
            .execute(
                "UPDATE projects SET coefficient=9.0,name='Changed' WHERE id=?1",
                [project],
            )
            .unwrap();
        pool.get().unwrap().execute("UPDATE instruments SET code='LC-RENAMED',instrument_type='其他' WHERE code='LC-01'",[]).unwrap();
        let reread = get_by_id(&pool, record.id).unwrap();
        assert_eq!(reread.coefficient_snapshot, 1.5);
        assert_eq!(reread.project_name, "Project01");
        assert_eq!(reread.instrument_code, "LC-01");
        assert_eq!(reread.instrument_type, "液相");
        let events = crate::repo::trace_repo::list(&pool, "work_records", record.id).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, "create");
    }

    #[test]
    fn public_account_creation_preserves_actual_detector_identity() {
        let (pool, group, project, method) = setup();
        let conn = pool.get().unwrap();
        conn.execute(
            "INSERT INTO users(username,password,is_admin,is_active) VALUES('analysis_public','hash',0,1)",
            [],
        )
        .unwrap();
        let public_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO users(username,password,is_admin,is_active) VALUES('detector02','hash',0,1)",
            [],
        )
        .unwrap();
        let detector_id = conn.last_insert_rowid();
        drop(conn);

        let record = create(
            &pool,
            &RecordCreate {
                project_id: project,
                method_id: Some(method),
                original_method_id: None,
                method_config_revision: None,
                multiplier_source: None,
                user_name: "detector02".into(),
                sender_user_id: Some(detector_id),
                quantity: 2,
                recorded_at: "2026-08-10T09:00:00".into(),
                recorded_at_defaulted: false,
                group_id: Some(group),
                multiplier: None,
                high_item: None,
                division_id: None,
                extra_fields: None,
                source_type: None,
                source_record_id: None,
            },
            "analysis_public",
        )
        .unwrap();

        assert_eq!(record.user_name, "detector02");
        assert_eq!(record.subject_user_id, Some(detector_id));
        assert_eq!(record.created_by_user_id, Some(public_id));
    }

    #[test]
    fn update_delete_restore_builds_structured_audit_timeline() {
        let (pool, group, project, method) = setup();
        let record = create(
            &pool,
            &RecordCreate {
                project_id: project,
                method_id: Some(method),
                original_method_id: None,
                method_config_revision: None,
                multiplier_source: None,
                user_name: "detector01".into(),
                sender_user_id: None,
                quantity: 3,
                recorded_at: "2026-07-18T09:00:00".into(),
                recorded_at_defaulted: false,
                group_id: Some(group),
                multiplier: None,
                high_item: None,
                division_id: None,
                extra_fields: None,
                source_type: None,
                source_record_id: None,
            },
            "creator01",
        )
        .unwrap();
        update(
            &pool,
            record.id,
            &RecordUpdate {
                user_name: None,
                sender_user_id: None,
                quantity: Some(5),
                recorded_at: None,
                multiplier: None,
                project_id: None,
                method_id: None,
                group_id: None,
                division_id: None,
                batch_no: None,
                notes: None,
                high_item: None,
                extra_fields: None,
                source_type: None,
                source_record_id: None,
            },
            "editor01",
        )
        .unwrap();
        soft_delete(&pool, record.id, "deleter01", "测试删除").unwrap();
        restore(&pool, record.id, "restorer01").unwrap();

        let events = crate::repo::trace_repo::list(&pool, "work_records", record.id).unwrap();
        assert_eq!(
            events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>(),
            vec!["create", "update", "delete", "restore"]
        );
        assert_eq!(events[1].operator, "editor01");
        assert_eq!(
            events[1]
                .before_data
                .as_ref()
                .and_then(|v| v.get("quantity"))
                .and_then(|v| v.as_i64()),
            Some(3)
        );
        assert_eq!(
            events[1]
                .after_data
                .as_ref()
                .and_then(|v| v.get("quantity"))
                .and_then(|v| v.as_i64()),
            Some(5)
        );

        let (audits, total) = crate::repo::audit_repo::list(
            &pool,
            1,
            20,
            Some("work"),
            None,
            None,
            Some(&record.business_no),
        )
        .unwrap();
        assert_eq!(total, 4);
        assert!(audits
            .iter()
            .all(|audit| audit.before_data.is_some() || audit.action == "create"));

        crate::db::test_migrations::run(&pool.get().unwrap()).unwrap();
        let events_after_rerun =
            crate::repo::trace_repo::list(&pool, "work_records", record.id).unwrap();
        assert_eq!(events_after_rerun.len(), 4);
    }

    #[test]
    fn record_multiplier_uses_method_default_and_preserves_zero() {
        let (pool, group, project, method) = setup();
        pool.get()
            .unwrap()
            .execute("UPDATE methods SET multiplier=1.6 WHERE id=?1", [method])
            .unwrap();
        let default_multiplier = create(
            &pool,
            &RecordCreate {
                project_id: project,
                method_id: Some(method),
                original_method_id: None,
                method_config_revision: None,
                multiplier_source: None,
                user_name: "detector01".into(),
                sender_user_id: None,
                quantity: 1,
                recorded_at: "2026-07-18T09:00:00".into(),
                recorded_at_defaulted: false,
                group_id: Some(group),
                multiplier: None,
                high_item: None,
                division_id: None,
                extra_fields: None,
                source_type: None,
                source_record_id: None,
            },
            "creator01",
        )
        .unwrap();
        let zero_multiplier = create(
            &pool,
            &RecordCreate {
                project_id: project,
                method_id: Some(method),
                original_method_id: None,
                method_config_revision: None,
                multiplier_source: None,
                user_name: "detector01".into(),
                sender_user_id: None,
                quantity: 1,
                recorded_at: "2026-07-18T10:00:00".into(),
                recorded_at_defaulted: false,
                group_id: Some(group),
                multiplier: Some(0.0),
                high_item: None,
                division_id: None,
                extra_fields: None,
                source_type: None,
                source_record_id: None,
            },
            "creator01",
        )
        .unwrap();
        assert!((default_multiplier.multiplier - 1.6).abs() < f64::EPSILON);
        assert_eq!(zero_multiplier.multiplier, 0.0);
        let stored_method_multiplier: f64 = pool
            .get()
            .unwrap()
            .query_row(
                "SELECT multiplier FROM methods WHERE id=?1",
                [method],
                |row| row.get(0),
            )
            .unwrap();
        assert!((stored_method_multiplier - 1.6).abs() < f64::EPSILON);
    }
}
