use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::sample_info::{
    SampleInfoEvaluation, SampleInfoEvaluationAttachment, SampleInfoResponse,
};
use crate::repo::{audit_repo, sample_info_repo, trace_repo};
use std::collections::HashMap;

pub const DEFAULT_QUICK_REASONS: &[&str] = &[
    "数据异常",
    "图谱/峰形异常",
    "未检出目标物",
    "样品前处理问题",
    "检测方法不匹配",
];

pub fn is_image_mime(mime: &str, file_name: &str) -> bool {
    if mime.to_ascii_lowercase().starts_with("image/") {
        return true;
    }
    let ext = std::path::Path::new(file_name)
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"
    )
}

pub fn resolve_quick_reasons(pool: &DbPool, type_key: &str) -> Result<Vec<String>> {
    use postgres_compat::OptionalExtension;
    let conn = pool.get()?;
    let type_raw: Option<String> = conn
        .query_row(
            "SELECT COALESCE(eval_quick_reasons,'') FROM sample_info_types WHERE type_key=?1 AND deleted_at IS NULL LIMIT 1",
            [type_key],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(raw) = type_raw {
        let parsed = crate::repo::sample_info_type_repo::parse_quick_reasons(&raw);
        if !parsed.is_empty() {
            return Ok(parsed);
        }
    }
    let global_raw: Option<String> = conn
        .query_row(
            "SELECT value FROM system_settings WHERE key='sample_info_eval_quick_reasons' LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(raw) = global_raw {
        let parsed = crate::repo::sample_info_type_repo::parse_quick_reasons(&raw);
        if !parsed.is_empty() {
            return Ok(parsed);
        }
    }
    Ok(DEFAULT_QUICK_REASONS
        .iter()
        .map(|s| (*s).to_string())
        .collect())
}

fn load_attachments_for_eval_ids(
    conn: &postgres_compat::Connection,
    eval_ids: &[i64],
) -> Result<HashMap<i64, Vec<SampleInfoEvaluationAttachment>>> {
    let mut map: HashMap<i64, Vec<SampleInfoEvaluationAttachment>> = HashMap::new();
    if eval_ids.is_empty() {
        return Ok(map);
    }
    let placeholders = (1..=eval_ids.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT id, evaluation_id, record_id, file_name, file_size, mime_type, uploaded_by, created_at
           FROM sample_info_evaluation_attachments
          WHERE evaluation_id IN ({placeholders}) AND deleted_at IS NULL
          ORDER BY id ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(postgres_compat::params_from_iter(eval_ids.iter()), |row| {
        let file_name: String = row.get::<_, String>(3).unwrap_or_default();
        let mime_type: String = row
            .get::<_, String>(5)
            .unwrap_or_else(|_| "application/octet-stream".into());
        Ok(SampleInfoEvaluationAttachment {
            id: row.get(0)?,
            evaluation_id: row.get(1)?,
            record_id: row.get(2)?,
            is_image: is_image_mime(&mime_type, &file_name),
            file_name,
            file_size: row.get::<_, i64>(4).unwrap_or(0),
            mime_type,
            uploaded_by: row.get::<_, String>(6).unwrap_or_default(),
            created_at: row.get::<_, String>(7).unwrap_or_default(),
        })
    })?;
    for row in rows {
        let att = row?;
        map.entry(att.evaluation_id).or_default().push(att);
    }
    Ok(map)
}

pub fn list_by_record(pool: &DbPool, record_id: i64) -> Result<Vec<SampleInfoEvaluation>> {
    let conn = pool.get()?;
    let mut stmt = conn.prepare(
        "SELECT id, record_id, entry_type, eval_result, content, author_name,
                author_user_id, author_account, author_role, created_at
           FROM sample_info_evaluations
          WHERE record_id=?1 AND deleted_at IS NULL
          ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map([record_id], |row| {
        Ok(SampleInfoEvaluation {
            id: row.get(0)?,
            record_id: row.get(1)?,
            entry_type: row.get::<_, String>(2).unwrap_or_default(),
            eval_result: row.get::<_, String>(3).unwrap_or_default(),
            content: row.get::<_, String>(4).unwrap_or_default(),
            author_name: row.get::<_, String>(5).unwrap_or_default(),
            author_user_id: row.get(6)?,
            author_account: row.get::<_, String>(7).unwrap_or_default(),
            author_role: row.get::<_, String>(8).unwrap_or_default(),
            created_at: row.get::<_, String>(9).unwrap_or_default(),
            attachments: Vec::new(),
        })
    })?;
    let mut items = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    let eval_ids: Vec<i64> = items.iter().map(|i| i.id).collect();
    let mut att_map = load_attachments_for_eval_ids(&conn, &eval_ids)?;
    for item in &mut items {
        if let Some(atts) = att_map.remove(&item.id) {
            item.attachments = atts;
        }
    }
    Ok(items)
}

pub fn list_by_record_ids(
    conn: &postgres_compat::Connection,
    ids: &[i64],
) -> Result<HashMap<i64, Vec<SampleInfoEvaluation>>> {
    let mut map: HashMap<i64, Vec<SampleInfoEvaluation>> = HashMap::new();
    if ids.is_empty() {
        return Ok(map);
    }
    let placeholders = (1..=ids.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT id, record_id, entry_type, eval_result, content, author_name,
                author_user_id, author_account, author_role, created_at
           FROM sample_info_evaluations
          WHERE record_id IN ({placeholders}) AND deleted_at IS NULL
          ORDER BY record_id ASC, created_at ASC, id ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(postgres_compat::params_from_iter(ids.iter()), |row| {
        Ok(SampleInfoEvaluation {
            id: row.get(0)?,
            record_id: row.get(1)?,
            entry_type: row.get::<_, String>(2).unwrap_or_default(),
            eval_result: row.get::<_, String>(3).unwrap_or_default(),
            content: row.get::<_, String>(4).unwrap_or_default(),
            author_name: row.get::<_, String>(5).unwrap_or_default(),
            author_user_id: row.get(6)?,
            author_account: row.get::<_, String>(7).unwrap_or_default(),
            author_role: row.get::<_, String>(8).unwrap_or_default(),
            created_at: row.get::<_, String>(9).unwrap_or_default(),
            attachments: Vec::new(),
        })
    })?;
    let mut eval_ids = Vec::new();
    for row in rows {
        let entry = row?;
        eval_ids.push(entry.id);
        map.entry(entry.record_id).or_default().push(entry);
    }
    let mut att_map = load_attachments_for_eval_ids(conn, &eval_ids)?;
    for entries in map.values_mut() {
        for item in entries.iter_mut() {
            if let Some(atts) = att_map.remove(&item.id) {
                item.attachments = atts;
            }
        }
    }
    Ok(map)
}

#[allow(clippy::too_many_arguments)]
pub fn create_entry(
    pool: &DbPool,
    record_id: i64,
    entry_type: &str,
    eval_result: &str,
    content: &str,
    author_name: &str,
    author_user_id: i64,
    author_account: &str,
    author_role: &str,
) -> Result<(SampleInfoEvaluation, SampleInfoResponse)> {
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;

    let existing = sample_info_repo::get_by_id_on_conn(&tx, record_id)?;
    if existing.deleted_at.is_some() {
        return Err(AppError::Validation("记录已删除，无法评价或回复".into()));
    }
    if existing.status != "已检测" {
        return Err(AppError::Validation(
            "仅已检测完成的记录可以评价或回复".into(),
        ));
    }
    if !existing.evaluation_enabled {
        return Err(AppError::Validation("该检测类型未开启检测评价".into()));
    }

    let now = (chrono::Utc::now() + chrono::Duration::hours(8))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();
    let id: i64 = tx.query_row(
        "INSERT INTO sample_info_evaluations(
            record_id, entry_type, eval_result, content,
            author_name, author_user_id, author_account, author_role, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         RETURNING id",
        postgres_compat::params![
            record_id,
            entry_type,
            eval_result,
            content,
            author_name,
            author_user_id,
            author_account,
            author_role,
            &now
        ],
        |row| row.get(0),
    )?;

    let (eval_count, reply_count): (i64, i64) = tx.query_row(
        "SELECT
             COUNT(*) FILTER (WHERE entry_type='evaluation')::BIGINT,
             COUNT(*) FILTER (WHERE entry_type='reply')::BIGINT
           FROM sample_info_evaluations
          WHERE record_id=?1 AND deleted_at IS NULL",
        [record_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    if entry_type == "evaluation" {
        tx.execute(
            "UPDATE sample_info_records
                SET eval_status=?1, eval_reason=?2, evaluated_by=?3, evaluated_at=?4,
                    eval_count=?5, reply_count=?6, updated_at=datetime('now','localtime')
              WHERE id=?7",
            postgres_compat::params![
                eval_result,
                content,
                author_name,
                &now,
                eval_count,
                reply_count,
                record_id
            ],
        )?;
    } else {
        tx.execute(
            "UPDATE sample_info_records
                SET eval_count=?1, reply_count=?2, updated_at=datetime('now','localtime')
              WHERE id=?3",
            postgres_compat::params![eval_count, reply_count, record_id],
        )?;
    }

    let updated = SampleInfoResponse::from(sample_info_repo::get_by_id_on_conn(&tx, record_id)?);
    let entry = SampleInfoEvaluation {
        id,
        record_id,
        entry_type: entry_type.to_string(),
        eval_result: eval_result.to_string(),
        content: content.to_string(),
        author_name: author_name.to_string(),
        author_user_id: Some(author_user_id),
        author_account: author_account.to_string(),
        author_role: author_role.to_string(),
        created_at: now,
        attachments: Vec::new(),
    };

    let (action, detail) = if entry_type == "evaluation" {
        (
            "evaluate",
            format!(
                "样品 {}（{}）新增检测评价：{}（评价人：{}·{}）{}",
                if updated.display_seq.is_empty() {
                    format!("#{}", updated.seq_no)
                } else {
                    updated.display_seq.clone()
                },
                updated.business_no,
                eval_result,
                author_name,
                author_role,
                if content.is_empty() {
                    String::new()
                } else {
                    format!("，原因分析：{content}")
                }
            ),
        )
    } else {
        (
            "evaluate_reply",
            format!(
                "样品 {}（{}）评价回复（{}·{}）：{}",
                if updated.display_seq.is_empty() {
                    format!("#{}", updated.seq_no)
                } else {
                    updated.display_seq.clone()
                },
                updated.business_no,
                author_name,
                author_role,
                content
            ),
        )
    };
    let after = serde_json::to_value(&entry).ok();
    audit_repo::log_structured_on_conn(
        &tx,
        action,
        "sample_info_records",
        Some(record_id),
        author_account,
        &detail,
        "sample_info",
        &updated.business_no,
        None,
        after.as_ref(),
        "record",
    )?;
    trace_repo::log_event_on_conn(
        &tx,
        "sample_info",
        "sample_info_records",
        record_id,
        &updated.business_no,
        action,
        Some(&updated.status),
        Some(&updated.status),
        author_name,
        &detail,
        None,
        after.as_ref(),
    )?;

    tx.commit()?;
    Ok((entry, updated))
}

pub fn prior_evaluator_user_ids(
    pool: &DbPool,
    record_id: i64,
    exclude_user_id: i64,
) -> Result<Vec<i64>> {
    let conn = pool.get()?;
    let mut stmt = conn.prepare(
        "SELECT DISTINCT author_user_id
           FROM sample_info_evaluations
          WHERE record_id=?1 AND deleted_at IS NULL
            AND author_user_id IS NOT NULL AND author_user_id <> ?2",
    )?;
    let rows = stmt.query_map(postgres_compat::params![record_id, exclude_user_id], |r| {
        r.get::<_, i64>(0)
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

pub fn find_eval_owner(pool: &DbPool, record_id: i64, eval_id: i64) -> Result<(i64, Option<i64>)> {
    use postgres_compat::OptionalExtension;
    let conn = pool.get()?;
    let row: Option<(i64, Option<i64>)> = conn
        .query_row(
            "SELECT record_id, author_user_id
               FROM sample_info_evaluations
              WHERE id=?1 AND record_id=?2 AND deleted_at IS NULL",
            postgres_compat::params![eval_id, record_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    row.ok_or_else(|| AppError::NotFound("评价或回复记录不存在".into()))
}

pub fn count_attachments_for_eval(pool: &DbPool, eval_id: i64) -> Result<i64> {
    let conn = pool.get()?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*)::BIGINT FROM sample_info_evaluation_attachments WHERE evaluation_id=?1 AND deleted_at IS NULL",
        [eval_id],
        |r| r.get(0),
    )?;
    Ok(count)
}

#[allow(clippy::too_many_arguments)]
pub fn add_attachment(
    pool: &DbPool,
    eval_id: i64,
    record_id: i64,
    business_no: &str,
    file_name: &str,
    stored_name: &str,
    file_size: i64,
    mime_type: &str,
    uploaded_by: &str,
) -> Result<SampleInfoEvaluationAttachment> {
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let now = (chrono::Utc::now() + chrono::Duration::hours(8))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();
    let id: i64 = tx.query_row(
        "INSERT INTO sample_info_evaluation_attachments(
            evaluation_id, record_id, file_name, stored_name, file_size, mime_type, uploaded_by, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         RETURNING id",
        postgres_compat::params![eval_id, record_id, file_name, stored_name, file_size, mime_type, uploaded_by, &now],
        |r| r.get(0),
    )?;
    let att = SampleInfoEvaluationAttachment {
        id,
        evaluation_id: eval_id,
        record_id,
        is_image: is_image_mime(mime_type, file_name),
        file_name: file_name.to_string(),
        file_size,
        mime_type: mime_type.to_string(),
        uploaded_by: uploaded_by.to_string(),
        created_at: now,
    };
    let after = serde_json::to_value(&att).ok();
    audit_repo::log_structured_on_conn(
        &tx,
        "eval_attachment_upload",
        "sample_info_evaluation_attachments",
        Some(id),
        uploaded_by,
        &format!("上传评价附件：「{file_name}」（{} bytes）", file_size),
        "sample_info",
        business_no,
        None,
        after.as_ref(),
        "record",
    )?;
    trace_repo::log_event_on_conn(
        &tx,
        "sample_info",
        "sample_info_records",
        record_id,
        business_no,
        "eval_attachment_upload",
        None,
        None,
        uploaded_by,
        &format!("上传评价附件：「{file_name}」"),
        None,
        after.as_ref(),
    )?;
    tx.commit()?;
    Ok(att)
}

pub fn find_attachment_by_id(
    pool: &DbPool,
    att_id: i64,
) -> Result<(SampleInfoEvaluationAttachment, String)> {
    use postgres_compat::OptionalExtension;
    let conn = pool.get()?;
    let row: Option<(SampleInfoEvaluationAttachment, String)> = conn
        .query_row(
            "SELECT id, evaluation_id, record_id, file_name, file_size, mime_type, uploaded_by, created_at, stored_name
               FROM sample_info_evaluation_attachments
              WHERE id=?1 AND deleted_at IS NULL",
            [att_id],
            |row| {
                let file_name: String = row.get::<_, String>(3).unwrap_or_default();
                let mime_type: String = row
                    .get::<_, String>(5)
                    .unwrap_or_else(|_| "application/octet-stream".into());
                Ok((
                    SampleInfoEvaluationAttachment {
                        id: row.get(0)?,
                        evaluation_id: row.get(1)?,
                        record_id: row.get(2)?,
                        is_image: is_image_mime(&mime_type, &file_name),
                        file_name,
                        file_size: row.get::<_, i64>(4).unwrap_or(0),
                        mime_type,
                        uploaded_by: row.get::<_, String>(6).unwrap_or_default(),
                        created_at: row.get::<_, String>(7).unwrap_or_default(),
                    },
                    row.get::<_, String>(8)?,
                ))
            },
        )
        .optional()?;
    row.ok_or_else(|| AppError::NotFound("评价附件不存在".into()))
}

pub fn list_attachments_by_record_ids(
    conn: &postgres_compat::Connection,
    ids: &[i64],
) -> Result<HashMap<i64, Vec<(String, String, i64)>>> {
    let mut map: HashMap<i64, Vec<(String, String, i64)>> = HashMap::new();
    if ids.is_empty() {
        return Ok(map);
    }
    let placeholders = (1..=ids.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT record_id, file_name, stored_name, file_size
           FROM sample_info_evaluation_attachments
          WHERE deleted_at IS NULL AND record_id IN ({placeholders})
          ORDER BY record_id ASC, id ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(postgres_compat::params_from_iter(ids.iter()), |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3).unwrap_or(0),
        ))
    })?;
    for row in rows {
        let (rec_id, fname, stored, fsize) = row?;
        map.entry(rec_id).or_default().push((fname, stored, fsize));
    }
    Ok(map)
}
