use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::repo::audit_repo;
use postgres_compat::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UserTourState {
    #[serde(default = "default_tour_version")]
    pub version: u32,
    #[serde(default)]
    pub dismissed: bool,
    #[serde(default)]
    pub completed_chapters: Vec<String>,
}

fn default_tour_version() -> u32 {
    1
}

impl Default for UserTourState {
    fn default() -> Self {
        Self {
            version: 1,
            dismissed: false,
            completed_chapters: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TourStepRecord {
    pub id: String,
    pub route: String,
    #[serde(default)]
    pub selector: Option<String>,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub interactive: bool,
    #[serde(default)]
    pub how: Option<String>,
    #[serde(default)]
    pub example: Option<String>,
    #[serde(default)]
    pub pitfall: Option<String>,
    #[serde(default)]
    pub require_perm: Option<Vec<String>>,
    #[serde(default)]
    pub require_rd_public: bool,
    #[serde(default)]
    pub require_analysis_public: bool,
    #[serde(default)]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TourChapterRecord {
    pub chapter_id: String,
    pub is_builtin: bool,
    pub title: String,
    pub tag: String,
    pub description: String,
    pub require_perms: Vec<String>,
    pub steps: Vec<TourStepRecord>,
    pub include_in_auto_flow: bool,
    pub is_enabled: bool,
    pub sort_order: i32,
    pub revision_no: i32,
    pub revision_count: i64,
    pub updated_by: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TourChapterSnapshot {
    pub chapter_id: String,
    #[serde(default)]
    pub is_builtin: bool,
    pub title: String,
    #[serde(default = "default_tag")]
    pub tag: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub require_perms: Vec<String>,
    #[serde(default)]
    pub steps: Vec<TourStepRecord>,
    #[serde(default)]
    pub include_in_auto_flow: bool,
    #[serde(default = "default_true")]
    pub is_enabled: bool,
    #[serde(default = "default_sort_order")]
    pub sort_order: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TourChapterUpsertInput {
    #[serde(default)]
    pub chapter_id: Option<String>,
    #[serde(default)]
    pub is_builtin: bool,
    pub title: String,
    #[serde(default = "default_tag")]
    pub tag: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub require_perms: Vec<String>,
    pub steps: Vec<TourStepRecord>,
    #[serde(default)]
    pub include_in_auto_flow: bool,
    #[serde(default = "default_true")]
    pub is_enabled: bool,
    #[serde(default = "default_sort_order")]
    pub sort_order: i32,
    #[serde(default)]
    pub change_note: Option<String>,
    /// 首次修改系统内置向导时传入系统初始快照，自动存档为 v0 备份
    #[serde(default)]
    pub baseline_snapshot: Option<TourChapterSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TourChapterRevisionRecord {
    pub id: i64,
    pub chapter_id: String,
    pub revision_no: i32,
    pub is_builtin: bool,
    pub snapshot: TourChapterSnapshot,
    pub change_note: String,
    pub saved_by: String,
    pub saved_at: String,
}

fn default_tag() -> String {
    "自定义向导".to_string()
}

fn default_true() -> bool {
    true
}

fn default_sort_order() -> i32 {
    100
}

fn sanitize_chapter_id(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err(AppError::Validation(
            "章节 ID 长度需在 1～64 字符之间".into(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AppError::Validation(
            "章节 ID 仅允许字母、数字、下划线和连字符".into(),
        ));
    }
    Ok(trimmed.to_string())
}

fn clean_opt_text(value: Option<String>, max_len: usize) -> Option<String> {
    value.and_then(|s| {
        let t = s.trim();
        if t.is_empty() {
            None
        } else {
            Some(t.chars().take(max_len).collect())
        }
    })
}

fn clean_perms(perms: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for p in perms {
        let t = p.trim();
        if t.is_empty() || t.len() > 80 {
            continue;
        }
        if seen.insert(t.to_string()) {
            out.push(t.to_string());
        }
        if out.len() >= 32 {
            break;
        }
    }
    out
}

fn validate_and_clean_steps(steps: Vec<TourStepRecord>) -> Result<Vec<TourStepRecord>> {
    if steps.is_empty() {
        return Err(AppError::Validation("向导至少需要包含 1 个步骤".into()));
    }
    if steps.len() > 60 {
        return Err(AppError::Validation(
            "单个向导章节最多包含 60 个步骤".into(),
        ));
    }
    let mut out = Vec::with_capacity(steps.len());
    for (idx, step) in steps.into_iter().enumerate() {
        let title = step.title.trim();
        if title.is_empty() {
            return Err(AppError::Validation(format!(
                "第 {} 步缺少步骤标题",
                idx + 1
            )));
        }
        let body = step.body.trim();
        if body.is_empty() {
            return Err(AppError::Validation(format!(
                "第 {} 步缺少操作说明",
                idx + 1
            )));
        }
        let route = step.route.trim();
        if route.is_empty() || route.len() > 240 {
            return Err(AppError::Validation(format!(
                "第 {} 步页面路径无效",
                idx + 1
            )));
        }
        let id = if step.id.trim().is_empty() {
            format!("step_{}", idx + 1)
        } else {
            step.id.trim().chars().take(64).collect()
        };
        let perms = step.require_perm.map(clean_perms).filter(|v| !v.is_empty());
        out.push(TourStepRecord {
            id,
            route: route.to_string(),
            selector: clean_opt_text(step.selector, 400),
            title: title.chars().take(120).collect(),
            body: body.chars().take(1000).collect(),
            required: step.required,
            interactive: step.interactive,
            how: clean_opt_text(step.how, 400),
            example: clean_opt_text(step.example, 400),
            pitfall: clean_opt_text(step.pitfall, 400),
            require_perm: perms,
            require_rd_public: step.require_rd_public,
            require_analysis_public: step.require_analysis_public,
            hint: clean_opt_text(step.hint, 80),
        });
    }
    Ok(out)
}

fn row_to_chapter(row: &postgres_compat::Row<'_>) -> postgres_compat::Result<TourChapterRecord> {
    let perms_raw: String = row.get(5)?;
    let steps_raw: String = row.get(6)?;
    let require_perms = serde_json::from_str::<Vec<String>>(&perms_raw).unwrap_or_default();
    let steps = serde_json::from_str::<Vec<TourStepRecord>>(&steps_raw).unwrap_or_default();
    Ok(TourChapterRecord {
        chapter_id: row.get(0)?,
        is_builtin: row.get(1)?,
        title: row.get(2)?,
        tag: row.get(3)?,
        description: row.get(4)?,
        require_perms,
        steps,
        include_in_auto_flow: row.get(7)?,
        is_enabled: row.get(8)?,
        sort_order: row.get(9)?,
        revision_no: row.get(10)?,
        updated_by: row.get(11)?,
        updated_at: row.get(12)?,
        revision_count: row.get(13)?,
    })
}

fn chapter_to_snapshot(chapter: &TourChapterRecord) -> TourChapterSnapshot {
    TourChapterSnapshot {
        chapter_id: chapter.chapter_id.clone(),
        is_builtin: chapter.is_builtin,
        title: chapter.title.clone(),
        tag: chapter.tag.clone(),
        description: chapter.description.clone(),
        require_perms: chapter.require_perms.clone(),
        steps: chapter.steps.clone(),
        include_in_auto_flow: chapter.include_in_auto_flow,
        is_enabled: chapter.is_enabled,
        sort_order: chapter.sort_order,
    }
}

fn get_chapter_on_conn(
    conn: &postgres_compat::Connection,
    chapter_id: &str,
) -> Result<Option<TourChapterRecord>> {
    let rec = conn
        .query_row(
            "SELECT c.chapter_id, c.is_builtin, c.title, c.tag, c.description,
                    c.require_perms::TEXT, c.steps_json::TEXT,
                    c.include_in_auto_flow, c.is_enabled, c.sort_order,
                    c.revision_no, c.updated_by,
                    TO_CHAR(c.updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS'),
                    (SELECT COUNT(*)::BIGINT FROM tour_chapter_revisions r WHERE r.chapter_id = c.chapter_id)
             FROM tour_chapters c
             WHERE c.chapter_id = ?1",
            postgres_compat::params![chapter_id],
            row_to_chapter,
        )
        .optional()?;
    Ok(rec)
}

fn insert_revision_on_conn(
    conn: &postgres_compat::Connection,
    chapter_id: &str,
    revision_no: i32,
    is_builtin: bool,
    snapshot: &TourChapterSnapshot,
    change_note: &str,
    saved_by: &str,
) -> Result<()> {
    let snapshot_json =
        serde_json::to_string(snapshot).map_err(|e| AppError::Internal(e.to_string()))?;
    conn.execute(
        "INSERT INTO tour_chapter_revisions
            (chapter_id, revision_no, is_builtin, snapshot_json, change_note, saved_by, saved_at)
         VALUES (?1, ?2, ?3, CAST(CAST(?4 AS TEXT) AS JSONB), ?5, ?6, NOW())",
        postgres_compat::params![
            chapter_id,
            revision_no,
            is_builtin,
            snapshot_json,
            change_note,
            saved_by,
        ],
    )?;
    Ok(())
}

pub fn get_user_state(pool: &DbPool, user_id: i64) -> Result<UserTourState> {
    let conn = pool.get()?;
    let raw: Option<String> = conn
        .query_row(
            "SELECT state_json::TEXT FROM user_tour_states WHERE user_id = ?1",
            postgres_compat::params![user_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(raw
        .and_then(|s| serde_json::from_str::<UserTourState>(&s).ok())
        .unwrap_or_default())
}

pub fn save_user_state(
    pool: &DbPool,
    user_id: i64,
    mut body: UserTourState,
) -> Result<UserTourState> {
    if body.version == 0 {
        body.version = 1;
    }
    let mut seen = HashSet::new();
    let mut cleaned = Vec::new();
    for ch in body.completed_chapters.into_iter() {
        let trimmed = ch.trim();
        if trimmed.is_empty() || trimmed.len() > 64 {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            cleaned.push(trimmed.to_string());
        }
        if cleaned.len() >= 128 {
            break;
        }
    }
    body.completed_chapters = cleaned;
    let json = serde_json::to_string(&body).map_err(|e| AppError::Internal(e.to_string()))?;
    let conn = pool.get()?;
    conn.execute(
        "INSERT INTO user_tour_states (user_id, state_json, updated_at)
         VALUES (?1, CAST(CAST(?2 AS TEXT) AS JSONB), NOW())
         ON CONFLICT (user_id)
         DO UPDATE SET state_json = CAST(CAST(?2 AS TEXT) AS JSONB), updated_at = NOW()",
        postgres_compat::params![user_id, json],
    )?;
    Ok(body)
}

pub fn list_chapters(pool: &DbPool) -> Result<Vec<TourChapterRecord>> {
    let conn = pool.get()?;
    let mut stmt = conn.prepare(
        "SELECT c.chapter_id, c.is_builtin, c.title, c.tag, c.description,
                c.require_perms::TEXT, c.steps_json::TEXT,
                c.include_in_auto_flow, c.is_enabled, c.sort_order,
                c.revision_no, c.updated_by,
                TO_CHAR(c.updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS'),
                COALESCE(rc.cnt, 0)::BIGINT
         FROM tour_chapters c
         LEFT JOIN (
            SELECT chapter_id, COUNT(*)::BIGINT AS cnt
            FROM tour_chapter_revisions
            GROUP BY chapter_id
         ) rc ON rc.chapter_id = c.chapter_id
         ORDER BY c.sort_order ASC, c.created_at ASC, c.chapter_id ASC",
    )?;
    let rows = stmt.query_map([], row_to_chapter)?;
    let mut result = Vec::new();
    for item in rows {
        result.push(item?);
    }
    Ok(result)
}

pub fn list_revision_counts(pool: &DbPool) -> Result<std::collections::HashMap<String, i64>> {
    let conn = pool.get()?;
    let mut stmt = conn.prepare(
        "SELECT chapter_id, COUNT(*)::BIGINT
         FROM tour_chapter_revisions
         GROUP BY chapter_id",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    let mut map = std::collections::HashMap::new();
    for item in rows {
        let (k, v) = item?;
        map.insert(k, v);
    }
    Ok(map)
}

pub fn create_custom_chapter(
    pool: &DbPool,
    input: TourChapterUpsertInput,
    operator: &str,
) -> Result<TourChapterRecord> {
    let title = input.title.trim();
    if title.is_empty() || title.chars().count() > 80 {
        return Err(AppError::Validation("向导名称长度需在 1～80 字之间".into()));
    }
    let tag = if input.tag.trim().is_empty() {
        default_tag()
    } else {
        input.tag.trim().chars().take(24).collect()
    };
    let description: String = input.description.trim().chars().take(300).collect();
    let perms = clean_perms(input.require_perms);
    let steps = validate_and_clean_steps(input.steps)?;

    let chapter_id = match input.chapter_id {
        Some(raw) if !raw.trim().is_empty() => sanitize_chapter_id(&raw)?,
        _ => {
            let ms = chrono::Utc::now().timestamp_millis();
            format!("custom_{}", ms)
        }
    };

    let perms_json =
        serde_json::to_string(&perms).map_err(|e| AppError::Internal(e.to_string()))?;
    let steps_json =
        serde_json::to_string(&steps).map_err(|e| AppError::Internal(e.to_string()))?;

    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    if get_chapter_on_conn(&tx, &chapter_id)?.is_some() {
        return Err(AppError::Validation(format!(
            "向导章节 ID「{}」已存在",
            chapter_id
        )));
    }
    tx.execute(
        "INSERT INTO tour_chapters
            (chapter_id, is_builtin, title, tag, description, require_perms, steps_json,
             include_in_auto_flow, is_enabled, sort_order, revision_no, updated_by, created_at, updated_at)
         VALUES (?1, FALSE, ?2, ?3, ?4, CAST(CAST(?5 AS TEXT) AS JSONB), CAST(CAST(?6 AS TEXT) AS JSONB),
                 ?7, ?8, ?9, 1, ?10, NOW(), NOW())",
        postgres_compat::params![
            chapter_id,
            title,
            tag,
            description,
            perms_json,
            steps_json,
            input.include_in_auto_flow,
            input.is_enabled,
            input.sort_order,
            operator,
        ],
    )?;
    let created = get_chapter_on_conn(&tx, &chapter_id)?
        .ok_or_else(|| AppError::Internal("创建向导章节后读取失败".into()))?;
    let after = serde_json::to_value(&created).ok();
    let detail = format!(
        "新建自定义向导「{}」（{}，共 {} 步）",
        created.title,
        created.chapter_id,
        created.steps.len()
    );
    audit_repo::log_structured_on_conn(
        &tx,
        "tour_chapter_create",
        "tour_chapters",
        None,
        operator,
        &detail,
        "tour",
        &created.chapter_id,
        None,
        after.as_ref(),
        "record",
    )?;
    tx.commit()?;
    Ok(created)
}

/// 更新向导章节（支持自定义向导与系统内置向导）；
/// 每次修改前自动将上一版（或内置向导的系统初始默认版 v0）存入 `tour_chapter_revisions`。
pub fn upsert_chapter_with_backup(
    pool: &DbPool,
    raw_chapter_id: &str,
    input: TourChapterUpsertInput,
    operator: &str,
) -> Result<TourChapterRecord> {
    let chapter_id = sanitize_chapter_id(raw_chapter_id)?;
    let title = input.title.trim();
    if title.is_empty() || title.chars().count() > 80 {
        return Err(AppError::Validation("向导名称长度需在 1～80 字之间".into()));
    }
    let tag = if input.tag.trim().is_empty() {
        default_tag()
    } else {
        input.tag.trim().chars().take(24).collect()
    };
    let description: String = input.description.trim().chars().take(300).collect();
    let perms = clean_perms(input.require_perms);
    let steps = validate_and_clean_steps(input.steps)?;
    let perms_json =
        serde_json::to_string(&perms).map_err(|e| AppError::Internal(e.to_string()))?;
    let steps_json =
        serde_json::to_string(&steps).map_err(|e| AppError::Internal(e.to_string()))?;
    let custom_note = clean_opt_text(input.change_note, 200);

    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let existing = get_chapter_on_conn(&tx, &chapter_id)?;
    let before_val: Option<Value> = existing.as_ref().and_then(|c| serde_json::to_value(c).ok());

    let next_rev = if let Some(prev) = &existing {
        let backup_note = match &custom_note {
            Some(note) => format!("修改前自动备份（本次说明：{}）", note),
            None => "修改前自动备份".to_string(),
        };
        insert_revision_on_conn(
            &tx,
            &chapter_id,
            prev.revision_no,
            prev.is_builtin,
            &chapter_to_snapshot(prev),
            &backup_note,
            operator,
        )?;
        let rev = prev.revision_no + 1;
        tx.execute(
            "UPDATE tour_chapters
             SET title=?1, tag=?2, description=?3,
                 require_perms=CAST(CAST(?4 AS TEXT) AS JSONB),
                 steps_json=CAST(CAST(?5 AS TEXT) AS JSONB),
                 include_in_auto_flow=?6, is_enabled=?7, sort_order=?8,
                 revision_no=?9, updated_by=?10, updated_at=NOW()
             WHERE chapter_id=?11",
            postgres_compat::params![
                title,
                tag,
                description,
                perms_json,
                steps_json,
                input.include_in_auto_flow,
                input.is_enabled,
                input.sort_order,
                rev,
                operator,
                chapter_id,
            ],
        )?;
        rev
    } else {
        if !input.is_builtin {
            return Err(AppError::NotFound(format!(
                "未找到向导章节「{}」",
                chapter_id
            )));
        }
        // 首次修改系统内置向导：自动将系统默认版存档为 v0 备份，确保随时可回滚
        if let Some(mut baseline) = input.baseline_snapshot {
            baseline.chapter_id = chapter_id.clone();
            baseline.is_builtin = true;
            let has_v0: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM tour_chapter_revisions WHERE chapter_id=?1 AND revision_no=0)",
                postgres_compat::params![chapter_id],
                |row| row.get(0),
            )?;
            if !has_v0 {
                insert_revision_on_conn(
                    &tx,
                    &chapter_id,
                    0,
                    true,
                    &baseline,
                    "系统初始默认版（首次修改前自动备份）",
                    operator,
                )?;
            }
        }
        let max_rev: i32 = tx.query_row(
            "SELECT COALESCE(MAX(revision_no), 0)::INTEGER FROM tour_chapter_revisions WHERE chapter_id=?1",
            postgres_compat::params![chapter_id],
            |row| row.get(0),
        )?;
        let rev = (max_rev + 1).max(1);
        tx.execute(
            "INSERT INTO tour_chapters
                (chapter_id, is_builtin, title, tag, description, require_perms, steps_json,
                 include_in_auto_flow, is_enabled, sort_order, revision_no, updated_by, created_at, updated_at)
             VALUES (?1, TRUE, ?2, ?3, ?4, CAST(CAST(?5 AS TEXT) AS JSONB), CAST(CAST(?6 AS TEXT) AS JSONB),
                     ?7, ?8, ?9, ?10, ?11, NOW(), NOW())",
            postgres_compat::params![
                chapter_id,
                title,
                tag,
                description,
                perms_json,
                steps_json,
                input.include_in_auto_flow,
                input.is_enabled,
                input.sort_order,
                rev,
                operator,
            ],
        )?;
        rev
    };

    let updated = get_chapter_on_conn(&tx, &chapter_id)?
        .ok_or_else(|| AppError::Internal("更新向导章节后读取失败".into()))?;
    let after = serde_json::to_value(&updated).ok();
    let detail = format!(
        "更新{}向导「{}」（{}，v{}，共 {} 步，已自动备份上一版）",
        if updated.is_builtin {
            "系统内置"
        } else {
            "自定义"
        },
        updated.title,
        updated.chapter_id,
        next_rev,
        updated.steps.len()
    );
    audit_repo::log_structured_on_conn(
        &tx,
        "tour_chapter_update",
        "tour_chapters",
        None,
        operator,
        &detail,
        "tour",
        &updated.chapter_id,
        before_val.as_ref(),
        after.as_ref(),
        "record",
    )?;
    tx.commit()?;
    Ok(updated)
}

pub fn list_revisions(
    pool: &DbPool,
    raw_chapter_id: &str,
) -> Result<Vec<TourChapterRevisionRecord>> {
    let chapter_id = sanitize_chapter_id(raw_chapter_id)?;
    let conn = pool.get()?;
    let mut stmt = conn.prepare(
        "SELECT id, chapter_id, revision_no, is_builtin, snapshot_json::TEXT, change_note, saved_by,
                TO_CHAR(saved_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS')
         FROM tour_chapter_revisions
         WHERE chapter_id = ?1
         ORDER BY id DESC
         LIMIT 50",
    )?;
    let rows = stmt.query_map(postgres_compat::params![chapter_id], |row| {
        let snap_raw: String = row.get(4)?;
        let snapshot =
            serde_json::from_str::<TourChapterSnapshot>(&snap_raw).unwrap_or(TourChapterSnapshot {
                chapter_id: row.get(1)?,
                is_builtin: row.get(3)?,
                title: String::new(),
                tag: default_tag(),
                description: String::new(),
                require_perms: Vec::new(),
                steps: Vec::new(),
                include_in_auto_flow: false,
                is_enabled: true,
                sort_order: default_sort_order(),
            });
        Ok(TourChapterRevisionRecord {
            id: row.get(0)?,
            chapter_id: row.get(1)?,
            revision_no: row.get(2)?,
            is_builtin: row.get(3)?,
            snapshot,
            change_note: row.get(5)?,
            saved_by: row.get(6)?,
            saved_at: row.get(7)?,
        })
    })?;
    let mut out = Vec::new();
    for item in rows {
        out.push(item?);
    }
    Ok(out)
}

/// 回滚到指定历史备份版本（回滚前同样先自动备份当前版本，防止误回滚丢失内容）
pub fn rollback_chapter(
    pool: &DbPool,
    raw_chapter_id: &str,
    revision_id: i64,
    operator: &str,
) -> Result<TourChapterRecord> {
    let chapter_id = sanitize_chapter_id(raw_chapter_id)?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;

    let target: Option<(i32, bool, String)> = tx
        .query_row(
            "SELECT revision_no, is_builtin, snapshot_json::TEXT
             FROM tour_chapter_revisions
             WHERE id = ?1 AND chapter_id = ?2",
            postgres_compat::params![revision_id, chapter_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let (target_rev_no, target_is_builtin, snap_raw) =
        target.ok_or_else(|| AppError::NotFound("未找到指定的历史备份版本".into()))?;
    let snapshot: TourChapterSnapshot = serde_json::from_str(&snap_raw)
        .map_err(|e| AppError::Internal(format!("历史备份快照解析失败: {}", e)))?;

    let existing = get_chapter_on_conn(&tx, &chapter_id)?;
    let before_val: Option<Value> = existing.as_ref().and_then(|c| serde_json::to_value(c).ok());
    if let Some(prev) = &existing {
        insert_revision_on_conn(
            &tx,
            &chapter_id,
            prev.revision_no,
            prev.is_builtin,
            &chapter_to_snapshot(prev),
            &format!("回滚到 v{} 前自动备份", target_rev_no),
            operator,
        )?;
    }

    let max_rev: i32 = tx.query_row(
        "SELECT COALESCE(MAX(revision_no), 0)::INTEGER FROM tour_chapter_revisions WHERE chapter_id=?1",
        postgres_compat::params![chapter_id],
        |row| row.get(0),
    )?;
    let next_rev = (max_rev + 1).max(existing.as_ref().map(|c| c.revision_no + 1).unwrap_or(1));
    let perms_json = serde_json::to_string(&snapshot.require_perms)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let steps_json =
        serde_json::to_string(&snapshot.steps).map_err(|e| AppError::Internal(e.to_string()))?;

    tx.execute(
        "INSERT INTO tour_chapters
            (chapter_id, is_builtin, title, tag, description, require_perms, steps_json,
             include_in_auto_flow, is_enabled, sort_order, revision_no, updated_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, CAST(CAST(?6 AS TEXT) AS JSONB), CAST(CAST(?7 AS TEXT) AS JSONB),
                 ?8, ?9, ?10, ?11, ?12, NOW(), NOW())
         ON CONFLICT (chapter_id) DO UPDATE SET
             title=EXCLUDED.title,
             tag=EXCLUDED.tag,
             description=EXCLUDED.description,
             require_perms=EXCLUDED.require_perms,
             steps_json=EXCLUDED.steps_json,
             include_in_auto_flow=EXCLUDED.include_in_auto_flow,
             is_enabled=EXCLUDED.is_enabled,
             sort_order=EXCLUDED.sort_order,
             revision_no=EXCLUDED.revision_no,
             updated_by=EXCLUDED.updated_by,
             updated_at=NOW()",
        postgres_compat::params![
            chapter_id,
            target_is_builtin,
            snapshot.title,
            snapshot.tag,
            snapshot.description,
            perms_json,
            steps_json,
            snapshot.include_in_auto_flow,
            snapshot.is_enabled,
            snapshot.sort_order,
            next_rev,
            operator,
        ],
    )?;

    let restored = get_chapter_on_conn(&tx, &chapter_id)?
        .ok_or_else(|| AppError::Internal("回滚向导章节后读取失败".into()))?;
    let after = serde_json::to_value(&restored).ok();
    let detail = format!(
        "回滚向导「{}」（{}）至历史备份 v{}（当前生成 v{}）",
        restored.title, restored.chapter_id, target_rev_no, next_rev
    );
    audit_repo::log_structured_on_conn(
        &tx,
        "tour_chapter_rollback",
        "tour_chapters",
        None,
        operator,
        &detail,
        "tour",
        &restored.chapter_id,
        before_val.as_ref(),
        after.as_ref(),
        "record",
    )?;
    tx.commit()?;
    Ok(restored)
}

/// 将已修改的系统内置向导恢复为系统默认版（先自动备份当前修改版，再删除覆盖行）
pub fn reset_builtin_chapter(pool: &DbPool, raw_chapter_id: &str, operator: &str) -> Result<()> {
    let chapter_id = sanitize_chapter_id(raw_chapter_id)?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let existing = get_chapter_on_conn(&tx, &chapter_id)?;
    let Some(prev) = existing else {
        tx.commit()?;
        return Ok(());
    };
    if !prev.is_builtin {
        return Err(AppError::Validation(
            "仅系统内置向导支持恢复系统默认".into(),
        ));
    }
    let before_val = serde_json::to_value(&prev).ok();
    insert_revision_on_conn(
        &tx,
        &chapter_id,
        prev.revision_no,
        true,
        &chapter_to_snapshot(&prev),
        "恢复系统默认前自动备份",
        operator,
    )?;
    tx.execute(
        "DELETE FROM tour_chapters WHERE chapter_id = ?1",
        postgres_compat::params![chapter_id],
    )?;
    let detail = format!(
        "恢复系统内置向导「{}」（{}）为初始默认版（已自动备份 v{}）",
        prev.title, prev.chapter_id, prev.revision_no
    );
    audit_repo::log_structured_on_conn(
        &tx,
        "tour_chapter_reset",
        "tour_chapters",
        None,
        operator,
        &detail,
        "tour",
        &prev.chapter_id,
        before_val.as_ref(),
        None,
        "record",
    )?;
    tx.commit()?;
    Ok(())
}

/// 删除管理员录制的自定义向导（删除前先自动备份快照到历史记录）
pub fn delete_custom_chapter(pool: &DbPool, raw_chapter_id: &str, operator: &str) -> Result<()> {
    let chapter_id = sanitize_chapter_id(raw_chapter_id)?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let prev = get_chapter_on_conn(&tx, &chapter_id)?
        .ok_or_else(|| AppError::NotFound(format!("未找到向导章节「{}」", chapter_id)))?;
    if prev.is_builtin {
        return Err(AppError::Validation(
            "系统内置向导不可删除，如需还原请使用「恢复系统默认」".into(),
        ));
    }
    let before_val = serde_json::to_value(&prev).ok();
    insert_revision_on_conn(
        &tx,
        &chapter_id,
        prev.revision_no,
        false,
        &chapter_to_snapshot(&prev),
        "删除前自动备份",
        operator,
    )?;
    tx.execute(
        "DELETE FROM tour_chapters WHERE chapter_id = ?1",
        postgres_compat::params![chapter_id],
    )?;
    let detail = format!(
        "删除自定义向导「{}」（{}，已自动备份 v{}）",
        prev.title, prev.chapter_id, prev.revision_no
    );
    audit_repo::log_structured_on_conn(
        &tx,
        "tour_chapter_delete",
        "tour_chapters",
        None,
        operator,
        &detail,
        "tour",
        &prev.chapter_id,
        before_val.as_ref(),
        None,
        "record",
    )?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_pool() -> DbPool {
        let pool = crate::db::init_pool("test-memory");
        let conn = pool.get().unwrap();
        crate::db::postgres_migrations::run(&conn, "test-admin-password").unwrap();
        pool
    }

    fn sample_step(id: &str, title: &str) -> TourStepRecord {
        TourStepRecord {
            id: id.into(),
            route: "/sample-info/entry".into(),
            selector: Some("[data-tour=\"si-form-grid\"]".into()),
            title: title.into(),
            body: "按提示填写字段内容".into(),
            required: true,
            interactive: true,
            how: Some("逐格填写".into()),
            example: Some("示例批号".into()),
            pitfall: None,
            require_perm: None,
            require_rd_public: false,
            require_analysis_public: false,
            hint: None,
        }
    }

    #[test]
    fn user_tour_state_persists_deduplicates_and_isolates_users() {
        let pool = test_pool();
        let conn = pool.get().unwrap();
        let admin_id: i64 = conn
            .query_row("SELECT id FROM users WHERE username='admin'", [], |row| {
                row.get(0)
            })
            .unwrap();
        drop(conn);

        let initial = get_user_state(&pool, admin_id).unwrap();
        assert_eq!(initial, UserTourState::default());

        let saved = save_user_state(
            &pool,
            admin_id,
            UserTourState {
                version: 0,
                dismissed: true,
                completed_chapters: vec![
                    "common".into(),
                    "common".into(),
                    "  ".into(),
                    "rd_entry_fill".into(),
                ],
            },
        )
        .unwrap();
        assert_eq!(saved.version, 1);
        assert!(saved.dismissed);
        assert_eq!(saved.completed_chapters, vec!["common", "rd_entry_fill"]);

        let loaded = get_user_state(&pool, admin_id).unwrap();
        assert_eq!(loaded, saved);
    }

    #[test]
    fn custom_and_builtin_tour_edits_auto_backup_rollback_and_reset() {
        let pool = test_pool();

        // 1. 新建自定义向导
        let created = create_custom_chapter(
            &pool,
            TourChapterUpsertInput {
                chapter_id: Some("custom_mass_sop".into()),
                is_builtin: false,
                title: "质谱登记规范 v1".into(),
                tag: "自定义录制".into(),
                description: "质谱样品登记标准流程".into(),
                require_perms: vec!["entry:sample-info".into()],
                steps: vec![sample_step("s1", "第一步：选质谱")],
                include_in_auto_flow: true,
                is_enabled: true,
                sort_order: 200,
                change_note: None,
                baseline_snapshot: None,
            },
            "admin",
        )
        .unwrap();
        assert_eq!(created.revision_no, 1);
        assert_eq!(created.revision_count, 0);

        // 2. 修改自定义向导 -> 自动备份 v1
        let updated = upsert_chapter_with_backup(
            &pool,
            "custom_mass_sop",
            TourChapterUpsertInput {
                chapter_id: None,
                is_builtin: false,
                title: "质谱登记规范 v2".into(),
                tag: "自定义录制".into(),
                description: "新增附件要求".into(),
                require_perms: vec!["entry:sample-info".into()],
                steps: vec![
                    sample_step("s1", "第一步：选质谱"),
                    sample_step("s2", "第二步：上传图谱"),
                ],
                include_in_auto_flow: true,
                is_enabled: true,
                sort_order: 200,
                change_note: Some("补充附件说明".into()),
                baseline_snapshot: None,
            },
            "admin",
        )
        .unwrap();
        assert_eq!(updated.revision_no, 2);
        assert_eq!(updated.revision_count, 1);

        let revs = list_revisions(&pool, "custom_mass_sop").unwrap();
        assert_eq!(revs.len(), 1);
        assert_eq!(revs[0].revision_no, 1);
        assert_eq!(revs[0].snapshot.title, "质谱登记规范 v1");
        assert!(revs[0].change_note.contains("补充附件说明"));

        // 3. 回滚到 v1 -> 先自动备份 v2，再恢复 v1 内容生成 v3
        let rolled = rollback_chapter(&pool, "custom_mass_sop", revs[0].id, "admin").unwrap();
        assert_eq!(rolled.title, "质谱登记规范 v1");
        assert_eq!(rolled.steps.len(), 1);
        assert_eq!(rolled.revision_no, 3);
        let revs_after = list_revisions(&pool, "custom_mass_sop").unwrap();
        assert_eq!(revs_after.len(), 2);
        assert_eq!(revs_after[0].snapshot.title, "质谱登记规范 v2");

        // 4. 修改系统内置向导 -> 自动备份系统默认版 v0
        let baseline = TourChapterSnapshot {
            chapter_id: "common".into(),
            is_builtin: true,
            title: "通用入门（系统默认）".into(),
            tag: "基础操作".into(),
            description: "默认说明".into(),
            require_perms: vec![],
            steps: vec![sample_step("b1", "默认步骤1")],
            include_in_auto_flow: true,
            is_enabled: true,
            sort_order: 10,
        };
        let builtin_v1 = upsert_chapter_with_backup(
            &pool,
            "common",
            TourChapterUpsertInput {
                chapter_id: None,
                is_builtin: true,
                title: "通用入门（公司定制版）".into(),
                tag: "基础操作".into(),
                description: "已修改系统内置向导".into(),
                require_perms: vec![],
                steps: vec![sample_step("b1", "定制步骤1")],
                include_in_auto_flow: true,
                is_enabled: true,
                sort_order: 10,
                change_note: Some("改为内部术语".into()),
                baseline_snapshot: Some(baseline),
            },
            "admin",
        )
        .unwrap();
        assert!(builtin_v1.is_builtin);
        assert_eq!(builtin_v1.revision_no, 1);
        assert_eq!(builtin_v1.revision_count, 1);

        // 内置向导禁止直接删除
        assert!(delete_custom_chapter(&pool, "common", "admin").is_err());

        // 5. 恢复系统默认 -> 自动备份定制版 v1，并清除覆盖行
        reset_builtin_chapter(&pool, "common", "admin").unwrap();
        let all_chapters = list_chapters(&pool).unwrap();
        assert!(!all_chapters.iter().any(|c| c.chapter_id == "common"));
        let builtin_revs = list_revisions(&pool, "common").unwrap();
        assert_eq!(builtin_revs.len(), 2);
        assert_eq!(builtin_revs[0].snapshot.title, "通用入门（公司定制版）");
        assert_eq!(builtin_revs[1].revision_no, 0);
        assert_eq!(builtin_revs[1].snapshot.title, "通用入门（系统默认）");

        // 6. 删除自定义向导 -> 先备份再删除
        delete_custom_chapter(&pool, "custom_mass_sop", "admin").unwrap();
        assert!(!list_chapters(&pool)
            .unwrap()
            .iter()
            .any(|c| c.chapter_id == "custom_mass_sop"));
        assert_eq!(list_revisions(&pool, "custom_mass_sop").unwrap().len(), 3);
    }
}
