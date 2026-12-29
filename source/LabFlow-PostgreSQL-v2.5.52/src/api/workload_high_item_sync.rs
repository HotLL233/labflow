use super::*;

const MAX_HIGH_ITEM_SYNC_BATCH: usize = 100;
const MAX_HIGH_ITEM_PREVIEW_ROWS: usize = 500;
const MAX_HIGH_ITEM_CONFIRMATION_BYTES: usize = 256 * 1024;

#[derive(Debug, Deserialize)]
pub(super) struct HighItemPreviewQuery {
    module: Option<String>,
    start: Option<String>,
    end: Option<String>,
    project_id: Option<i64>,
    keyword: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct HighItemSyncRow {
    origin: String,
    id: i64,
    business_no: String,
    user_name: String,
    recorded_at: String,
    project_id: i64,
    project_name: String,
    lab_name: String,
    current_high_item: String,
    target_high_item: String,
}

#[derive(Debug, Serialize)]
pub(super) struct HighItemSyncPreview {
    rows: Vec<HighItemSyncRow>,
    total: i64,
    work_count: i64,
    rd_count: i64,
    step_count: i64,
    page: i64,
    page_size: i64,
    confirmation_token: String,
    expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HighItemConfirmationRow {
    origin: String,
    id: i64,
    project_id: i64,
    current_high_item: String,
    target_high_item: String,
    fingerprint: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct HighItemConfirmation {
    purpose: String,
    sub: i64,
    exp: usize,
    rows: Vec<HighItemConfirmationRow>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct HighItemSyncTarget {
    origin: String,
    id: i64,
}

#[derive(Debug, Deserialize)]
pub(super) struct HighItemApplyRequest {
    confirmation_token: String,
    items: Vec<HighItemSyncTarget>,
    reason: String,
}

#[derive(Debug, Serialize)]
pub(super) struct HighItemApplyResult {
    updated_count: usize,
    work_updated: usize,
    rd_updated: usize,
    step_updated: usize,
}

struct HighItemRecord {
    row: HighItemSyncRow,
    snapshot: String,
}

fn require_high_item_admin(ctx: &authz_service::AuthContext) -> Result<()> {
    if !ctx.is_system_admin() {
        return Err(AppError::Forbidden(
            "仅系统管理员可以同步历史高项名称".into(),
        ));
    }
    Ok(())
}

fn parse_module_filter(value: Option<&str>) -> Result<&'static str> {
    match value.unwrap_or("all").trim().to_ascii_lowercase().as_str() {
        "" | "all" => Ok("all"),
        "work" | "work_record" => Ok("work"),
        "rd" | "rd_work_record" => Ok("rd"),
        "step" | "step_detection" => Ok("step"),
        _ => Err(AppError::Validation("不支持的记录类型筛选".into())),
    }
}

fn parse_optional_date(value: Option<&str>, label: &str) -> Result<Option<NaiveDate>> {
    let Some(raw) = value.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let parsed = NaiveDate::parse_from_str(raw, "%Y-%m-%d")
        .ok()
        .filter(|d| d.format("%Y-%m-%d").to_string() == raw)
        .ok_or_else(|| AppError::Validation(format!("{label}请使用 YYYY-MM-DD 格式的有效日期")))?;
    Ok(Some(parsed))
}

fn sign_high_item_confirmation(claims: &HighItemConfirmation) -> Result<String> {
    encode(
        &Header::default(),
        claims,
        &EncodingKey::from_secret(super::coefficient_confirmation_key().as_bytes()),
    )
    .map_err(|error| AppError::Internal(format!("生成高项同步确认失败：{error}")))
}

fn read_high_item_confirmation(token: &str, user_id: i64) -> Result<HighItemConfirmation> {
    if token.len() > MAX_HIGH_ITEM_CONFIRMATION_BYTES {
        return Err(AppError::Validation("高项同步确认无效，请重新预览".into()));
    }
    let mut validation = Validation::default();
    validation.leeway = 0;
    let claims = decode::<HighItemConfirmation>(
        token,
        &DecodingKey::from_secret(super::coefficient_confirmation_key().as_bytes()),
        &validation,
    )
    .map_err(|_| AppError::Conflict("高项同步确认已过期或无效，请重新预览".into()))?
    .claims;
    if claims.purpose != "high_item_sync_v1" || claims.sub != user_id {
        return Err(AppError::Forbidden(
            "高项同步确认不属于当前管理员，请重新预览".into(),
        ));
    }
    if claims.rows.len() > MAX_HIGH_ITEM_PREVIEW_ROWS {
        return Err(AppError::Validation(
            "高项同步确认范围无效，请重新预览".into(),
        ));
    }
    Ok(claims)
}

fn record_snapshot_value(snapshot: &str) -> Result<serde_json::Value> {
    serde_json::from_str(snapshot)
        .map_err(|error| AppError::Internal(format!("读取历史高项记录快照失败：{error}")))
}

fn record_fingerprint(snapshot: &str) -> Result<String> {
    Ok(hex_sha256(
        record_snapshot_value(snapshot)?.to_string().as_bytes(),
    ))
}

fn mismatch_condition_sql(alias: &str) -> String {
    format!(
        "({alias}.deleted_at IS NULL
          AND p.deleted_at IS NULL
          AND (
            BTRIM(COALESCE({alias}.high_item_snapshot,'')) IS DISTINCT FROM BTRIM(COALESCE(p.high_item,''))
            OR (
              {alias}.high_item IS NOT NULL
              AND BTRIM({alias}.high_item) <> ''
              AND BTRIM({alias}.high_item) IS DISTINCT FROM BTRIM(COALESCE(p.high_item,''))
            )
          ))"
    )
}

fn single_origin_select_sql(origin: &str, table: &str, extra_filter: &str) -> String {
    format!(
        "SELECT '{origin}' AS origin,
            wr.id,
            COALESCE(wr.business_no,'') AS business_no,
            COALESCE(wr.user_name,'') AS user_name,
            COALESCE(wr.recorded_at,'') AS recorded_at,
            wr.project_id,
            COALESCE(NULLIF(wr.project_name_snapshot,''),p.name,'') AS project_name,
            COALESCE(NULLIF(wr.lab_name_snapshot,''),pg.name,'') AS lab_name,
            COALESCE(NULLIF(BTRIM(wr.high_item_snapshot),''),NULLIF(BTRIM(wr.high_item),''),'') AS current_high_item,
            BTRIM(COALESCE(p.high_item,'')) AS target_high_item,
            to_jsonb(wr)::text AS snapshot
         FROM {table} wr
         JOIN projects p ON p.id=wr.project_id
         LEFT JOIN project_groups pg ON pg.id=wr.group_id
         WHERE {mismatch}{extra}",
        mismatch = mismatch_condition_sql("wr"),
        extra = extra_filter,
    )
}

fn step_detection_select_sql(extra_filter: &str) -> String {
    format!(
        "SELECT 'step_detection' AS origin,
            sd.id,
            COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'business_no'),''),'STEP-'||sd.id::text) AS business_no,
            COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'user_name'),''),u.username,'') AS user_name,
            COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'recorded_at'),''),to_char(sd.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS')) AS recorded_at,
            sd.project_id,
            COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'project_name_snapshot'),''),p.name,'') AS project_name,
            COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'lab_name_snapshot'),''),pg.name,'') AS lab_name,
            COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'high_item_snapshot'),''),NULLIF(BTRIM(sd.accounting_scope->>'high_item'),''),'') AS current_high_item,
            BTRIM(COALESCE(p.high_item,'')) AS target_high_item,
            sd.accounting_scope::text AS snapshot
         FROM step_detections sd
         JOIN projects p ON p.id=sd.project_id
         LEFT JOIN project_groups pg ON pg.id=sd.group_id
         LEFT JOIN users u ON u.id=sd.created_by_user_id
         WHERE (sd.project_id IS NOT NULL
           AND sd.accounting_scope IS NOT NULL
           AND p.deleted_at IS NULL
           AND (
             BTRIM(COALESCE(sd.accounting_scope->>'high_item_snapshot','')) IS DISTINCT FROM BTRIM(COALESCE(p.high_item,''))
             OR (
               sd.accounting_scope->>'high_item' IS NOT NULL
               AND BTRIM(sd.accounting_scope->>'high_item') <> ''
               AND BTRIM(sd.accounting_scope->>'high_item') IS DISTINCT FROM BTRIM(COALESCE(p.high_item,''))
             )
           )){extra_filter}"
    )
}

fn map_high_item_record(row: &postgres_compat::Row<'_>) -> postgres_compat::Result<HighItemRecord> {
    Ok(HighItemRecord {
        row: HighItemSyncRow {
            origin: row.get(0)?,
            id: row.get(1)?,
            business_no: row.get(2)?,
            user_name: row.get(3)?,
            recorded_at: row.get(4)?,
            project_id: row.get(5)?,
            project_name: row.get(6)?,
            lab_name: row.get(7)?,
            current_high_item: row.get(8)?,
            target_high_item: row.get(9)?,
        },
        snapshot: row.get(10)?,
    })
}

fn build_filter_clause_for(
    recorded_at_expr: &str,
    project_id_expr: &str,
    keyword_expr: &str,
    start: Option<NaiveDate>,
    end: Option<NaiveDate>,
    project_id: Option<i64>,
    keyword: &str,
) -> Result<(String, Vec<Box<dyn postgres_compat::types::ToSql>>)> {
    let mut clauses = Vec::new();
    let mut params: Vec<Box<dyn postgres_compat::types::ToSql>> = Vec::new();
    let mut next_idx = 1usize;

    if let Some(s) = start {
        clauses.push(format!(
            "isfinite(labflow_try_timestamptz({recorded_at_expr})) AND labflow_try_timestamptz({recorded_at_expr})>=CAST(CAST(?{next_idx} AS TEXT) AS TIMESTAMPTZ)"
        ));
        params.push(Box::new(s.to_string()));
        next_idx += 1;
    }
    if let Some(e) = end {
        let next_day = e
            .succ_opt()
            .ok_or_else(|| AppError::Validation("结束日期超出可用范围".into()))?;
        clauses.push(format!(
            "isfinite(labflow_try_timestamptz({recorded_at_expr})) AND labflow_try_timestamptz({recorded_at_expr})<CAST(CAST(?{next_idx} AS TEXT) AS TIMESTAMPTZ)"
        ));
        params.push(Box::new(next_day.to_string()));
        next_idx += 1;
    }
    if let Some(pid) = project_id {
        if pid <= 0 {
            return Err(AppError::Validation("项目 ID 无效".into()));
        }
        clauses.push(format!("{project_id_expr}=?{next_idx}"));
        params.push(Box::new(pid));
        next_idx += 1;
    }
    if !keyword.is_empty() {
        clauses.push(format!("{keyword_expr} ILIKE ?{next_idx}"));
        params.push(Box::new(format!("%{keyword}%")));
    }

    let sql = if clauses.is_empty() {
        String::new()
    } else {
        format!(" AND {}", clauses.join(" AND "))
    };
    Ok((sql, params))
}

pub(super) fn preview_high_items(
    conn: &Connection,
    query: &HighItemPreviewQuery,
    user_id: i64,
) -> Result<HighItemSyncPreview> {
    let module = parse_module_filter(query.module.as_deref())?;
    let start = parse_optional_date(query.start.as_deref(), "开始日期")?;
    let end = parse_optional_date(query.end.as_deref(), "结束日期")?;
    if let (Some(s), Some(e)) = (start, end) {
        if s > e {
            return Err(AppError::Validation("开始日期不能晚于结束日期".into()));
        }
    }
    let keyword = query.keyword.as_deref().unwrap_or("").trim();
    if keyword.chars().count() > 100 {
        return Err(AppError::Validation("搜索关键词不能超过 100 字符".into()));
    }
    let page = query.page.unwrap_or(1);
    let page_size = query.page_size.unwrap_or(50);
    if page < 1 || !(1..=MAX_HIGH_ITEM_PREVIEW_ROWS as i64).contains(&page_size) {
        return Err(AppError::Validation(
            "页码必须大于 0，每页数量必须为 1 至 500".into(),
        ));
    }
    let offset = (page - 1)
        .checked_mul(page_size)
        .ok_or_else(|| AppError::Validation("页码超出可用范围".into()))?;

    let (shared_filter, params) = build_filter_clause_for(
        "wr.recorded_at",
        "wr.project_id",
        "CONCAT_WS(' ',wr.business_no,wr.user_name,wr.project_name_snapshot,p.name,wr.lab_name_snapshot,pg.name,wr.high_item_snapshot,wr.high_item,p.high_item)",
        start,
        end,
        query.project_id,
        keyword,
    )?;
    let (step_filter, _) = build_filter_clause_for(
        "COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'recorded_at'),''),to_char(sd.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS'))",
        "sd.project_id",
        "CONCAT_WS(' ',COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'business_no'),''),'STEP-'||sd.id::text),COALESCE(NULLIF(BTRIM(sd.accounting_scope->>'user_name'),''),u.username,''),COALESCE(sd.accounting_scope->>'project_name_snapshot',''),p.name,COALESCE(sd.accounting_scope->>'lab_name_snapshot',''),pg.name,COALESCE(sd.accounting_scope->>'high_item_snapshot',''),COALESCE(sd.accounting_scope->>'high_item',''),p.high_item)",
        start,
        end,
        query.project_id,
        keyword,
    )?;
    let work_extra = format!(" AND COALESCE(wr.source_type,'')<>'auxiliary_work'{shared_filter}");
    let work_select = single_origin_select_sql("work_record", "work_records", &work_extra);
    let rd_select = single_origin_select_sql("rd_work_record", "rd_work_records", &shared_filter);
    let step_select = step_detection_select_sql(&step_filter);

    let work_count: i64 = if module == "all" || module == "work" {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM ({work_select}) t"),
            postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
            |row| row.get(0),
        )?
    } else {
        0
    };
    let rd_count: i64 = if module == "all" || module == "rd" {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM ({rd_select}) t"),
            postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
            |row| row.get(0),
        )?
    } else {
        0
    };
    let step_count: i64 = if module == "all" || module == "step" {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM ({step_select}) t"),
            postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
            |row| row.get(0),
        )?
    } else {
        0
    };
    let total = work_count + rd_count + step_count;

    let union_sql = match module {
        "work" => work_select,
        "rd" => rd_select,
        "step" => step_select,
        _ => format!("{work_select} UNION ALL {rd_select} UNION ALL {step_select}"),
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT origin,id,business_no,user_name,recorded_at,project_id,project_name,lab_name,current_high_item,target_high_item,snapshot
         FROM ({union_sql}) combined
         ORDER BY labflow_try_timestamptz(recorded_at) DESC NULLS LAST, id DESC, origin ASC
         LIMIT {page_size} OFFSET {offset}"
    ))?;
    let records = stmt
        .query_map(
            postgres_compat::params_from_iter(params.iter().map(|p| p.as_ref())),
            map_high_item_record,
        )?
        .collect::<postgres_compat::Result<Vec<_>>>()?;

    let mut confirmation_rows = Vec::with_capacity(records.len());
    let mut rows = Vec::with_capacity(records.len());
    for record in records {
        confirmation_rows.push(HighItemConfirmationRow {
            origin: record.row.origin.clone(),
            id: record.row.id,
            project_id: record.row.project_id,
            current_high_item: record.row.current_high_item.clone(),
            target_high_item: record.row.target_high_item.clone(),
            fingerprint: record_fingerprint(&record.snapshot)?,
        });
        rows.push(record.row);
    }

    let expires_at = Utc::now() + chrono::Duration::minutes(10);
    let confirmation_token = sign_high_item_confirmation(&HighItemConfirmation {
        purpose: "high_item_sync_v1".into(),
        sub: user_id,
        exp: expires_at.timestamp() as usize,
        rows: confirmation_rows,
    })?;

    Ok(HighItemSyncPreview {
        rows,
        total,
        work_count,
        rd_count,
        step_count,
        page,
        page_size,
        confirmation_token,
        expires_at: expires_at.to_rfc3339(),
    })
}

pub(super) async fn preview(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(query): Query<HighItemPreviewQuery>,
) -> Result<Json<ApiResponse<HighItemSyncPreview>>> {
    tokio::task::spawn_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        require_high_item_admin(&ctx)?;
        let conn = pool.get()?;
        Ok(Json(ApiResponse::ok(preview_high_items(
            &conn,
            &query,
            ctx.user.id,
        )?)))
    })
    .await
    .map_err(|error| AppError::Internal(error.to_string()))?
}

pub(super) fn apply_high_items(
    conn: &mut Connection,
    request: &HighItemApplyRequest,
    ctx: &authz_service::AuthContext,
) -> Result<HighItemApplyResult> {
    require_high_item_admin(ctx)?;
    let reason = request.reason.trim();
    if reason.is_empty() || reason.chars().count() > 500 {
        return Err(AppError::Validation(
            "请填写 1 至 500 字符的同步原因".into(),
        ));
    }
    if request.items.is_empty() || request.items.len() > MAX_HIGH_ITEM_SYNC_BATCH {
        return Err(AppError::Validation(
            "每次请选择 1 至 100 条不重复的有效记录".into(),
        ));
    }
    let mut unique_targets = BTreeSet::new();
    for item in &request.items {
        if (item.origin != "work_record"
            && item.origin != "rd_work_record"
            && item.origin != "step_detection")
            || item.id <= 0
        {
            return Err(AppError::Validation("包含无效的记录标识".into()));
        }
        if !unique_targets.insert((item.origin.clone(), item.id)) {
            return Err(AppError::Validation(
                "每次请选择 1 至 100 条不重复的有效记录".into(),
            ));
        }
    }

    let claims = read_high_item_confirmation(&request.confirmation_token, ctx.user.id)?;
    let mut selected = Vec::with_capacity(unique_targets.len());
    for (origin, id) in &unique_targets {
        let matched = claims
            .rows
            .iter()
            .find(|row| &row.origin == origin && row.id == *id)
            .ok_or_else(|| AppError::Validation("选中记录不在本次预览范围内，请重新预览".into()))?;
        selected.push(matched);
    }

    let tx = conn.transaction()?;
    let project_ids = selected
        .iter()
        .map(|row| row.project_id)
        .collect::<BTreeSet<_>>();
    let mut project_high_items = BTreeMap::new();
    for project_id in project_ids {
        let high_item = tx
            .query_row(
                "SELECT BTRIM(COALESCE(high_item,'')) FROM projects WHERE id=?1 AND deleted_at IS NULL FOR UPDATE",
                [project_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        project_high_items.insert(project_id, high_item);
    }

    let mut work_updated = 0usize;
    let mut rd_updated = 0usize;
    let mut step_updated = 0usize;
    for expected in selected {
        let (table, module_name, select_sql) = if expected.origin == "work_record" {
            (
                "work_records",
                "work",
                format!(
                    "{} AND wr.id=?1 FOR UPDATE OF wr",
                    single_origin_select_sql(
                        &expected.origin,
                        "work_records",
                        " AND COALESCE(wr.source_type,'')<>'auxiliary_work'"
                    )
                ),
            )
        } else if expected.origin == "rd_work_record" {
            (
                "rd_work_records",
                "rd",
                format!(
                    "{} AND wr.id=?1 FOR UPDATE OF wr",
                    single_origin_select_sql(&expected.origin, "rd_work_records", "")
                ),
            )
        } else {
            (
                "step_detections",
                "step",
                format!(
                    "{} AND sd.id=?1 FOR UPDATE OF sd",
                    step_detection_select_sql("")
                ),
            )
        };
        let record = tx
            .query_row(&select_sql, [expected.id], map_high_item_record)
            .optional()?;
        let conflict = || {
            AppError::Conflict(format!(
                "记录 {}（{}）或关联项目高项在预览后已变化，本批次未同步，请重新预览",
                expected.id, expected.origin
            ))
        };
        let record = record.ok_or_else(conflict)?;
        if record.row.project_id != expected.project_id
            || record.row.current_high_item != expected.current_high_item
            || record.row.target_high_item != expected.target_high_item
            || project_high_items.get(&expected.project_id)
                != Some(&Some(expected.target_high_item.clone()))
            || record_fingerprint(&record.snapshot)? != expected.fingerprint
        {
            return Err(conflict());
        }

        let before = record_snapshot_value(&record.snapshot)?;
        let mut after = before.clone();
        after["high_item_snapshot"] = serde_json::json!(expected.target_high_item);
        if before
            .get("high_item")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty())
        {
            after["high_item"] = if expected.target_high_item.is_empty() {
                serde_json::Value::Null
            } else {
                serde_json::json!(expected.target_high_item)
            };
        }

        let changed = if expected.origin == "step_detection" {
            let after_json = serde_json::to_string(&after).map_err(|error| {
                AppError::Internal(format!("序列化子步骤高项快照失败：{error}"))
            })?;
            tx.execute(
                "UPDATE step_detections
                 SET accounting_scope=CAST(CAST(?1 AS TEXT) AS JSONB)
                 WHERE id=?2 AND project_id=?3",
                postgres_compat::params![after_json, expected.id, expected.project_id],
            )?
        } else {
            tx.execute(
                &format!(
                    "UPDATE {table}
                     SET high_item_snapshot=?1,
                         high_item=CASE WHEN high_item IS NOT NULL AND BTRIM(high_item)<>'' THEN NULLIF(?1,'') ELSE high_item END,
                         updated_at=datetime('now','localtime')
                     WHERE id=?2 AND project_id=?3 AND deleted_at IS NULL"
                ),
                postgres_compat::params![
                    expected.target_high_item,
                    expected.id,
                    expected.project_id
                ],
            )?
        };
        if changed != 1 {
            return Err(conflict());
        }

        let before_label = if expected.current_high_item.is_empty() {
            "（空）"
        } else {
            expected.current_high_item.as_str()
        };
        let after_label = if expected.target_high_item.is_empty() {
            "（空）"
        } else {
            expected.target_high_item.as_str()
        };
        let detail = format!(
            "历史高项名称同步：{reason}；项目 {}，高项 {} → {}",
            record.row.project_name, before_label, after_label
        );
        audit_repo::log_structured_actor_on_conn(
            &tx,
            "update",
            table,
            Some(expected.id),
            ctx.user.id,
            &ctx.user.username,
            &detail,
            module_name,
            &record.row.business_no,
            Some(&before),
            Some(&after),
            "governance_high_item_sync",
        )?;
        trace_repo::log_event_on_conn(
            &tx,
            module_name,
            table,
            expected.id,
            &record.row.business_no,
            "update",
            None,
            None,
            &ctx.user.username,
            &detail,
            Some(&before),
            Some(&after),
        )?;

        if expected.origin == "work_record" {
            work_updated += 1;
        } else if expected.origin == "rd_work_record" {
            rd_updated += 1;
        } else {
            step_updated += 1;
        }
    }

    tx.commit()?;
    Ok(HighItemApplyResult {
        updated_count: work_updated + rd_updated + step_updated,
        work_updated,
        rd_updated,
        step_updated,
    })
}

pub(super) async fn apply(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Json(request): Json<HighItemApplyRequest>,
) -> Result<Json<ApiResponse<HighItemApplyResult>>> {
    tokio::task::spawn_blocking(move || {
        let ctx = authz_service::authenticate(&pool, &headers)?;
        require_high_item_admin(&ctx)?;
        let mut conn = pool.get()?;
        Ok(Json(ApiResponse::ok(apply_high_items(
            &mut conn, &request, &ctx,
        )?)))
    })
    .await
    .map_err(|error| AppError::Internal(error.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::data_governance_handler::tests::coefficient_setup;

    #[test]
    fn high_item_sync_previews_and_applies_work_and_rd_records() {
        let (pool, ctx, project_id, method_id) = coefficient_setup();
        {
            let conn = pool.get().unwrap();
            let user_id: i64 = conn
                .query_row(
                    "SELECT id FROM users WHERE username='检测员-A'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            let group_id: i64 = conn
                .query_row(
                    "SELECT id FROM project_groups WHERE name='实验室-A'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            conn.execute(
                "INSERT INTO work_records(project_id,method_id,group_id,user_name,subject_user_id,quantity,recorded_at,business_no,project_name_snapshot,high_item,high_item_snapshot)
                 VALUES(?1,?2,?3,'检测员-A',?4,2,'2026-12-01 10:00:00','WK-HI-1','项目-A','旧高项','旧高项')",
                postgres_compat::params![project_id, method_id, group_id, user_id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO rd_work_records(project_id,method_id,group_id,user_name,subject_user_id,quantity,recorded_at,status,business_no,project_name_snapshot,high_item_snapshot)
                 VALUES(?1,?2,?3,'检测员-A',?4,3,'2026-12-02 10:00:00','已确认','RD-HI-1','项目-A','旧高项')",
                postgres_compat::params![project_id, method_id, group_id, user_id],
            )
            .unwrap();
            // Project updated to new high_item
            conn.execute(
                "UPDATE projects SET high_item='新高项-V2' WHERE id=?1",
                [project_id],
            )
            .unwrap();
        }

        let mut conn = pool.get().unwrap();
        let preview = preview_high_items(
            &conn,
            &HighItemPreviewQuery {
                module: None,
                start: None,
                end: None,
                project_id: Some(project_id),
                keyword: None,
                page: Some(1),
                page_size: Some(50),
            },
            ctx.user.id,
        )
        .unwrap();
        assert_eq!(preview.total, 2);
        assert_eq!(preview.work_count, 1);
        assert_eq!(preview.rd_count, 1);
        assert!(preview.rows.iter().all(|r| r.current_high_item == "旧高项"));
        assert!(preview
            .rows
            .iter()
            .all(|r| r.target_high_item == "新高项-V2"));

        let items = preview
            .rows
            .iter()
            .map(|r| HighItemSyncTarget {
                origin: r.origin.clone(),
                id: r.id,
            })
            .collect();
        let result = apply_high_items(
            &mut conn,
            &HighItemApplyRequest {
                confirmation_token: preview.confirmation_token,
                items,
                reason: "主数据高项更名同步".into(),
            },
            &ctx,
        )
        .unwrap();
        assert_eq!(result.updated_count, 2);
        assert_eq!(result.work_updated, 1);
        assert_eq!(result.rd_updated, 1);

        let wk_snap: (Option<String>, String) = conn
            .query_row(
                "SELECT high_item, high_item_snapshot FROM work_records WHERE business_no='WK-HI-1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(wk_snap.0.as_deref(), Some("新高项-V2"));
        assert_eq!(wk_snap.1, "新高项-V2");

        let rd_snap: String = conn
            .query_row(
                "SELECT high_item_snapshot FROM rd_work_records WHERE business_no='RD-HI-1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rd_snap, "新高项-V2");

        let after_preview = preview_high_items(
            &conn,
            &HighItemPreviewQuery {
                module: None,
                start: None,
                end: None,
                project_id: Some(project_id),
                keyword: None,
                page: Some(1),
                page_size: Some(50),
            },
            ctx.user.id,
        )
        .unwrap();
        assert_eq!(after_preview.total, 0);
    }

    #[test]
    fn high_item_sync_rejects_stale_preview_on_project_change() {
        let (pool, ctx, project_id, method_id) = coefficient_setup();
        {
            let conn = pool.get().unwrap();
            let user_id: i64 = conn
                .query_row(
                    "SELECT id FROM users WHERE username='检测员-A'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            conn.execute(
                "INSERT INTO work_records(project_id,method_id,user_name,subject_user_id,quantity,recorded_at,business_no,high_item_snapshot)
                 VALUES(?1,?2,'检测员-A',?3,1,'2026-12-01 10:00:00','WK-HI-2','旧高项')",
                postgres_compat::params![project_id, method_id, user_id],
            )
            .unwrap();
        }
        let mut conn = pool.get().unwrap();
        let preview = preview_high_items(
            &conn,
            &HighItemPreviewQuery {
                module: Some("work".into()),
                start: None,
                end: None,
                project_id: None,
                keyword: None,
                page: Some(1),
                page_size: Some(50),
            },
            ctx.user.id,
        )
        .unwrap();
        assert_eq!(preview.total, 1);

        // Mutate project high_item after preview
        conn.execute(
            "UPDATE projects SET high_item='另一个高项' WHERE id=?1",
            [project_id],
        )
        .unwrap();

        let err = apply_high_items(
            &mut conn,
            &HighItemApplyRequest {
                confirmation_token: preview.confirmation_token,
                items: vec![HighItemSyncTarget {
                    origin: preview.rows[0].origin.clone(),
                    id: preview.rows[0].id,
                }],
                reason: "测试冲突检测".into(),
            },
            &ctx,
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));
    }

    #[test]
    fn high_item_sync_previews_and_applies_step_detection_accounting_scope() {
        let (pool, ctx, project_id, method_id) = coefficient_setup();
        {
            let conn = pool.get().unwrap();
            let user_id: i64 = conn
                .query_row(
                    "SELECT id FROM users WHERE username='检测员-A'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            let group_id: i64 = conn
                .query_row(
                    "SELECT id FROM project_groups WHERE name='实验室-A'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            conn.execute(
                "INSERT INTO step_detections(method_id,quantity,unit_price,multiplier,created_by_user_id,project_id,group_id,accounting_scope)
                 VALUES(?1,2,100.0,1.0,?2,?3,?4,CAST(CAST(?5 AS TEXT) AS JSONB))",
                postgres_compat::params![
                    method_id,
                    user_id,
                    project_id,
                    group_id,
                    r#"{"business_no":"STEP-HI-1","user_name":"检测员-A","recorded_at":"2026-11-27 17:00:00","project_name_snapshot":"项目-A","lab_name_snapshot":"实验室-A","high_item":"A17","high_item_snapshot":""}"#,
                ],
            )
            .unwrap();
            conn.execute(
                "UPDATE projects SET high_item='二氟吡唑酸合成工艺研发' WHERE id=?1",
                [project_id],
            )
            .unwrap();
        }

        let mut conn = pool.get().unwrap();
        let preview = preview_high_items(
            &conn,
            &HighItemPreviewQuery {
                module: Some("step".into()),
                start: None,
                end: None,
                project_id: Some(project_id),
                keyword: Some("A17".into()),
                page: Some(1),
                page_size: Some(50),
            },
            ctx.user.id,
        )
        .unwrap();
        assert_eq!(preview.total, 1);
        assert_eq!(preview.step_count, 1);
        assert_eq!(preview.rows[0].origin, "step_detection");
        assert_eq!(preview.rows[0].current_high_item, "A17");
        assert_eq!(preview.rows[0].target_high_item, "二氟吡唑酸合成工艺研发");

        let result = apply_high_items(
            &mut conn,
            &HighItemApplyRequest {
                confirmation_token: preview.confirmation_token,
                items: vec![HighItemSyncTarget {
                    origin: preview.rows[0].origin.clone(),
                    id: preview.rows[0].id,
                }],
                reason: "同步子步骤高项".into(),
            },
            &ctx,
        )
        .unwrap();
        assert_eq!(result.updated_count, 1);
        assert_eq!(result.step_updated, 1);

        let scope: (String, String) = conn
            .query_row(
                "SELECT accounting_scope->>'high_item', accounting_scope->>'high_item_snapshot' FROM step_detections WHERE project_id=?1",
                [project_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(scope.0, "二氟吡唑酸合成工艺研发");
        assert_eq!(scope.1, "二氟吡唑酸合成工艺研发");
    }
}
