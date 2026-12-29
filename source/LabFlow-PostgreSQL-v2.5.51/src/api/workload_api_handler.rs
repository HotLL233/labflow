use super::{
    export_data,
    workload_report_handler::{integration_workload_cte, rows},
};
use crate::{
    db::DbPool,
    error::{AppError, Result},
    models::ApiResponse,
    repo::{audit_repo, user_repo},
    service::authz_service::{self, AuthContext},
};
use axum::{
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use chrono::{Datelike, FixedOffset, Months, NaiveDate, Utc};
use postgres_compat::{Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;
use uuid::Uuid;

const DATA_ENDPOINT: &str = "/api/lab/integration/v1/data";
const DATA_ATTACHMENT_FILE: &str = "/api/lab/integration/v1/data/attachments/:att_id";
const ENDPOINT: &str = "/api/lab/integration/v1/employee-workload";
const RECEIVABLES: &str = "/api/lab/integration/v1/testing-receivables";
const MANIFEST: &str = "/api/lab/integration/v1/manifest";
const STATISTICS: &str = "/api/lab/integration/v1/analysis-statistics";
const SAMPLE_INFO_RECORDS: &str = "/api/lab/integration/v1/sample-info-records";
const SAMPLE_INFO_ATTACHMENT_FILE: &str =
    "/api/lab/integration/v1/sample-info-attachments/:att_id/file";
const TOKEN_HEADER: &str = "x-labos-integration-token";
const TOKEN_PREFIX: &str = "hxw_";
const DIGEST_NAMESPACE: &str = "hengxi:";
const MAX_ROWS: usize = 200_000;
const MAX_CENTS: i64 = 9_007_199_254_740_991;
const MAX_SNAPSHOTS: usize = 4;
const SNAPSHOT_TTL: Duration = Duration::from_secs(300);

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Dataset {
    Workload,
    Receivables,
}

type Snapshots = HashMap<(i64, Dataset), (Instant, Arc<Snapshot>)>;

#[derive(Clone)]
struct IntegrationState {
    pool: DbPool,
    snapshots: Arc<Mutex<Snapshots>>,
    read_slots: Arc<Semaphore>,
}

pub(super) fn router(pool: DbPool) -> Router {
    Router::new()
        .route("/api/admin/workload-api-links", get(list).post(create))
        .route(
            "/api/admin/workload-api-links/:id",
            put(update).delete(delete_link),
        )
        .route("/api/admin/workload-api-links/:id/rotate", post(rotate))
        .route(DATA_ENDPOINT, get(data::read))
        .route(DATA_ATTACHMENT_FILE, get(sample_info::download_attachment))
        .route(MANIFEST, get(manifest))
        .route(
            ENDPOINT,
            get(pull).layer(axum::Extension(Dataset::Workload)),
        )
        .route(
            RECEIVABLES,
            get(pull).layer(axum::Extension(Dataset::Receivables)),
        )
        .route(&format!("{STATISTICS}/:report"), get(statistics::read))
        .route(SAMPLE_INFO_RECORDS, get(sample_info::list_records))
        .route(
            SAMPLE_INFO_ATTACHMENT_FILE,
            get(sample_info::download_attachment),
        )
        .layer(DefaultBodyLimit::max(32 * 1024))
        .layer(middleware::from_fn(no_store))
        .with_state(IntegrationState {
            pool,
            snapshots: Arc::default(),
            read_slots: Arc::new(Semaphore::new(2)),
        })
}

async fn no_store(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Detection,
    Auxiliary,
    Both,
}

impl Kind {
    fn filter(self) -> Option<&'static str> {
        match self {
            Self::Detection => Some("detection"),
            Self::Auxiliary => Some("auxiliary"),
            Self::Both => None,
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct DatasetAccess {
    #[serde(default)]
    analysis_records: bool,
    #[serde(default)]
    employee_workload: bool,
    #[serde(default)]
    testing_receivables: bool,
    #[serde(default)]
    analysis_statistics: bool,
    #[serde(default)]
    sample_info: bool,
    #[serde(default)]
    master_data: bool,
}

impl Default for DatasetAccess {
    fn default() -> Self {
        Self {
            analysis_records: false,
            employee_workload: true,
            testing_receivables: false,
            analysis_statistics: false,
            sample_info: false,
            master_data: false,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
enum Departments {
    All,
    Selected { ids: Vec<i64> },
}

impl Departments {
    fn ids(&self) -> Option<&[i64]> {
        match self {
            Self::All => None,
            Self::Selected { ids } => Some(ids),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct LinkConfig {
    name: String,
    kind: Kind,
    departments: Departments,
    from_month: String,
    through_month: Option<String>,
    expires_on: Option<NaiveDate>,
    enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    access: Option<DatasetAccess>,
}

impl LinkConfig {
    fn access(&self) -> DatasetAccess {
        self.access.unwrap_or_default()
    }

    fn is_expired(&self) -> bool {
        let beijing_today = (chrono::Utc::now() + chrono::Duration::hours(8)).date_naive();
        self.expires_on.is_some_and(|date| date < beijing_today)
    }

    fn validate(&mut self, conn: &Connection, previous: Option<&Self>) -> Result<()> {
        let access = self.access();
        if !access.analysis_records
            && !access.employee_workload
            && !access.testing_receivables
            && !access.analysis_statistics
            && !access.sample_info
            && !access.master_data
        {
            return Err(AppError::Validation("至少选择一个开放数据范围".into()));
        }
        if access.testing_receivables && matches!(self.kind, Kind::Auxiliary) {
            return Err(AppError::Validation(
                "检测应收需要包含检测工作的接入范围".into(),
            ));
        }
        self.name = self.name.trim().to_owned();
        if self.name.is_empty()
            || self.name.chars().count() > 80
            || self.name.chars().any(char::is_control)
        {
            return Err(AppError::Validation("接口名称须填写 1–80 个字符".into()));
        }
        if parse_month(&self.from_month)?.year() < 1000 {
            return Err(AppError::Validation("起始月份不能早于 1000-01".into()));
        }
        if let Some(end) = &self.through_month {
            parse_month(end)?;
            if end < &self.from_month {
                return Err(AppError::Validation("结束月份不能早于起始月份".into()));
            }
        }
        if self
            .expires_on
            .is_some_and(|date| !(1..=9999).contains(&date.year()))
            || (self.enabled && self.is_expired())
        {
            return Err(AppError::Validation(
                "启用接口的令牌到期日不能早于今天".into(),
            ));
        }
        if let Departments::Selected { ids } = &mut self.departments {
            if ids.is_empty() || ids.len() > 200 || ids.iter().any(|id| *id <= 0) {
                return Err(AppError::Validation("请选择 1–200 个检测部门".into()));
            }
            ids.sort_unstable();
            ids.dedup();
            let old_ids = previous
                .and_then(|config| config.departments.ids())
                .unwrap_or_default();
            let added = ids
                .iter()
                .filter(|id| !old_ids.contains(id))
                .map(i64::to_string)
                .collect::<Vec<_>>();
            if !added.is_empty() {
                let found: i64 = conn.query_row(
                    &format!(
                        "SELECT COUNT(*) FROM divisions WHERE deleted_at IS NULL AND id IN ({})",
                        added.join(",")
                    ),
                    [],
                    |row| row.get(0),
                )?;
                if found as usize != added.len() {
                    return Err(AppError::Validation("所选检测部门不存在或已删除".into()));
                }
            }
        }
        Ok(())
    }

    fn date_bounds(&self) -> Result<(NaiveDate, NaiveDate)> {
        let current = Utc::now()
            .with_timezone(&FixedOffset::east_opt(8 * 3600).expect("valid Beijing offset"))
            .date_naive()
            .with_day(1)
            .expect("first day of month");
        let start = parse_month(&self.from_month)?;
        let through = self
            .through_month
            .as_deref()
            .map(parse_month)
            .transpose()?
            .map_or(current, |end| end.min(current));
        if start > through || start.year() < 1000 {
            return Err(AppError::Validation(
                "接入范围没有已开始的月份，请核对起止月份".into(),
            ));
        }
        let end = through
            .checked_add_months(Months::new(1))
            .and_then(|date| date.pred_opt())
            .ok_or_else(|| AppError::Validation("所选月份超出范围".into()))?;
        Ok((start, end))
    }
}

fn parse_month(value: &str) -> Result<NaiveDate> {
    if value.len() == 7
        && value.as_bytes().iter().enumerate().all(|(index, byte)| {
            if index == 4 {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
    {
        if let Ok(date) = NaiveDate::parse_from_str(&format!("{value}-01"), "%Y-%m-%d") {
            if date.year() > 0 {
                return Ok(date);
            }
        }
    }
    Err(AppError::Validation("月份须使用 YYYY-MM 格式".into()))
}

#[derive(Serialize)]
struct Link {
    id: i64,
    revision: i64,
    expired: bool,
    needs_rotation: bool,
    config: LinkConfig,
}

impl Link {
    fn from_row((id, revision, value, needs_rotation): (i64, i64, String, bool)) -> Result<Self> {
        let config: LinkConfig = serde_json::from_str(&value)
            .map_err(|_| AppError::Internal("工作量 API 接入配置格式无效".into()))?;
        Ok(Self {
            id,
            revision,
            expired: config.is_expired(),
            needs_rotation,
            config,
        })
    }
}

fn link_row(row: &Row) -> postgres_compat::Result<(i64, i64, String, bool)> {
    let token_digest: String = row.get(3)?;
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        !token_digest.starts_with(DIGEST_NAMESPACE),
    ))
}

fn config_text(config: &LinkConfig) -> Result<String> {
    serde_json::to_string(config).map_err(|_| AppError::Internal("工作量 API 配置编码失败".into()))
}

#[derive(Serialize)]
struct LinkList {
    data_endpoint: &'static str,
    endpoint: &'static str,
    manifest_endpoint: &'static str,
    receivables_endpoint: &'static str,
    statistics_endpoint: &'static str,
    sample_info_endpoint: &'static str,
    links: Vec<Link>,
}

#[derive(Serialize)]
struct IssuedLink {
    link: Link,
    token: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    revision: i64,
    config: LinkConfig,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revision {
    revision: i64,
}

fn require_admin(pool: &DbPool, headers: &HeaderMap) -> Result<AuthContext> {
    let actor = authz_service::authenticate(pool, headers)?;
    if !actor.user.is_admin {
        return Err(AppError::Forbidden(
            "仅系统管理员账号可管理工作量 API 接入".into(),
        ));
    }
    Ok(actor)
}

fn issue_token() -> String {
    format!(
        "{TOKEN_PREFIX}{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    )
}

fn digest(token: &str) -> String {
    format!("{DIGEST_NAMESPACE}{:x}", Sha256::digest(token.as_bytes()))
}

fn audit(
    conn: &Connection,
    actor: &AuthContext,
    action: &str,
    before: Option<&Link>,
    after: Option<&Link>,
) -> Result<()> {
    let link = after
        .or(before)
        .ok_or_else(|| AppError::Internal("工作量 API 接入审计缺少配置".into()))?;
    let before = before.map(|link| serde_json::json!(link.config));
    let after = after.map(|link| serde_json::json!(link.config));
    let label = match action {
        "create" => "生成工作量 API 接入",
        "rotate" => "轮换工作量 API 接入令牌",
        "delete" => "删除工作量 API 接入",
        _ => "更新工作量 API 接入范围或状态",
    };
    audit_repo::log_structured_actor_on_conn(
        conn,
        action,
        "workload_api_links",
        Some(link.id),
        actor.user.id,
        &actor.user.username,
        &format!("{label}：{}", link.config.name),
        "shared",
        "",
        before.as_ref(),
        after.as_ref(),
        "management",
    )
}

async fn list(
    State(state): State<IntegrationState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<LinkList>>> {
    require_admin(&state.pool, &headers)?;
    let conn = state.pool.get()?;
    let mut stmt = conn.prepare(
        "SELECT id,revision,config,token_digest FROM workload_api_links ORDER BY id DESC",
    )?;
    let links = stmt
        .query_map([], link_row)?
        .map(|row| Link::from_row(row?))
        .collect::<Result<Vec<_>>>()?;
    Ok(Json(ApiResponse::ok(LinkList {
        data_endpoint: DATA_ENDPOINT,
        endpoint: ENDPOINT,
        manifest_endpoint: MANIFEST,
        receivables_endpoint: RECEIVABLES,
        statistics_endpoint: STATISTICS,
        sample_info_endpoint: SAMPLE_INFO_RECORDS,
        links,
    })))
}

async fn create(
    State(state): State<IntegrationState>,
    headers: HeaderMap,
    Json(mut config): Json<LinkConfig>,
) -> Result<Json<ApiResponse<IssuedLink>>> {
    let actor = require_admin(&state.pool, &headers)?;
    let mut conn = state.pool.get()?;
    let tx = conn.transaction()?;
    config.validate(&tx, None)?;
    let token = issue_token();
    let link = Link::from_row(tx.query_row(
        "INSERT INTO workload_api_links(token_digest,config) VALUES(?1,?2) RETURNING id,revision,config,token_digest",
        postgres_compat::params![digest(&token), config_text(&config)?],
        link_row,
    )?)?;
    audit(&tx, &actor, "create", None, Some(&link))?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(IssuedLink { link, token })))
}

fn locked_link(conn: &Connection, id: i64, revision: i64) -> Result<Link> {
    let before = Link::from_row(
        conn.query_row(
            "SELECT id,revision,config,token_digest FROM workload_api_links WHERE id=?1 FOR UPDATE",
            [id],
            link_row,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("工作量 API 接入不存在".into()))?,
    )?;
    if before.revision != revision {
        return Err(AppError::Conflict(
            "接入配置已变更，请刷新列表后重试".into(),
        ));
    }
    Ok(before)
}

async fn update(
    State(state): State<IntegrationState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(mut body): Json<Update>,
) -> Result<Json<ApiResponse<Link>>> {
    let actor = require_admin(&state.pool, &headers)?;
    let mut conn = state.pool.get()?;
    let tx = conn.transaction()?;
    let before = locked_link(&tx, id, body.revision)?;
    if body.config.access.is_none() {
        body.config.access = before.config.access;
    }
    body.config.validate(&tx, Some(&before.config))?;
    let link = Link::from_row(tx.query_row(
        "UPDATE workload_api_links SET config=?1,revision=revision+1 WHERE id=?2 RETURNING id,revision,config,token_digest",
        postgres_compat::params![config_text(&body.config)?, id],
        link_row,
    )?)?;
    audit(&tx, &actor, "update", Some(&before), Some(&link))?;
    tx.commit()?;
    clear_link_snapshots(&state, id);
    Ok(Json(ApiResponse::ok(link)))
}

async fn rotate(
    State(state): State<IntegrationState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(body): Json<Revision>,
) -> Result<Json<ApiResponse<IssuedLink>>> {
    let actor = require_admin(&state.pool, &headers)?;
    let mut conn = state.pool.get()?;
    let tx = conn.transaction()?;
    let before = locked_link(&tx, id, body.revision)?;
    let token = issue_token();
    let link = Link::from_row(tx.query_row(
        "UPDATE workload_api_links SET token_digest=?1,revision=revision+1 WHERE id=?2 RETURNING id,revision,config,token_digest",
        postgres_compat::params![digest(&token), id],
        link_row,
    )?)?;
    audit(&tx, &actor, "rotate", Some(&before), Some(&link))?;
    tx.commit()?;
    clear_link_snapshots(&state, id);
    Ok(Json(ApiResponse::ok(IssuedLink { link, token })))
}

async fn delete_link(
    State(state): State<IntegrationState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Query(query): Query<Revision>,
) -> Result<Json<ApiResponse<()>>> {
    let actor = require_admin(&state.pool, &headers)?;
    let mut conn = state.pool.get()?;
    let tx = conn.transaction()?;
    let before = locked_link(&tx, id, query.revision)?;
    tx.execute("DELETE FROM workload_api_links WHERE id=?1", [id])?;
    audit(&tx, &actor, "delete", Some(&before), None)?;
    tx.commit()?;
    clear_link_snapshots(&state, id);
    Ok(Json(ApiResponse::ok_msg("工作量 API 接入已删除")))
}

fn clear_link_snapshots(state: &IntegrationState, id: i64) {
    if let Ok(mut snapshots) = state.snapshots.lock() {
        snapshots.retain(|(link_id, _), _| *link_id != id);
    }
}

fn integration_ok<T: Serialize>(data: T) -> Json<ApiResponse<T>> {
    Json(ApiResponse {
        code: 200,
        ..ApiResponse::ok(data)
    })
}

async fn manifest() -> Json<ApiResponse<serde_json::Value>> {
    integration_ok(serde_json::json!({
        "appId": "labflow",
        "apiVersion": 1,
        "datasets": ["employee-workload", "testing-receivables", "sample-info-records"],
        "sampleInfoAttachmentEndpoint": SAMPLE_INFO_ATTACHMENT_FILE
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PullQuery {
    #[serde(default)]
    after_id: i64,
    snapshot: Option<String>,
    limit: Option<usize>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct IntegrationRow {
    #[serde(serialize_with = "serialize_id")]
    id: i64,
    business_date: String,
    #[serde(serialize_with = "serialize_id")]
    amount_cents: i64,
    quantity: String,
    employee_code: String,
    employee_name: String,
    project: String,
    category: String,
    #[serde(flatten)]
    charge: Option<ChargeFields>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChargeFields {
    state: &'static str,
    document_no: String,
    billed_quantity: i64,
}

fn serialize_id<S: serde::Serializer>(
    value: &i64,
    serializer: S,
) -> std::result::Result<S::Ok, S::Error> {
    serializer.collect_str(value)
}

struct Snapshot {
    key: Uuid,
    revision: i64,
    until: Instant,
    first_month: String,
    through_month: String,
    amount_cents: i64,
    rows: Vec<IntegrationRow>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PullPage {
    snapshot: String,
    first_month: String,
    through_month: String,
    total_count: usize,
    #[serde(serialize_with = "serialize_id")]
    total_amount_cents: i64,
    has_more: bool,
    next_after_id: String,
    items: Vec<IntegrationRow>,
}

impl Snapshot {
    fn page(&self, after_id: i64, limit: usize) -> PullResult<PullPage> {
        let start = if after_id == 0 {
            0
        } else {
            self.rows
                .binary_search_by_key(&after_id, |row| row.id)
                .ok()
                .map(|index| index + 1)
                .filter(|index| *index < self.rows.len())
                .ok_or_else(|| AppError::Validation("分页游标无效".into()))?
        };
        let end = (start + limit).min(self.rows.len());
        let items = &self.rows[start..end];
        Ok(PullPage {
            snapshot: self.key.to_string(),
            first_month: self.first_month.clone(),
            through_month: self.through_month.clone(),
            total_count: self.rows.len(),
            total_amount_cents: self.amount_cents,
            has_more: end < self.rows.len(),
            next_after_id: items.last().map_or(0, |row| row.id).to_string(),
            items: items.to_vec(),
        })
    }
}

#[derive(Debug)]
struct PullError(StatusCode, AppError);

type PullResult<T> = std::result::Result<T, PullError>;

impl PullError {
    fn invalid_token() -> Self {
        Self(
            StatusCode::UNAUTHORIZED,
            AppError::Forbidden("工作量 API 令牌无效、已到期或已停用".into()),
        )
    }

    fn busy() -> Self {
        Self(
            StatusCode::TOO_MANY_REQUESTS,
            AppError::Validation("工作量 API 正在处理其他请求，请稍后重试".into()),
        )
    }

    fn stale() -> Self {
        AppError::Conflict("分页快照已失效，请从第一页重新读取".into()).into()
    }
}

impl From<AppError> for PullError {
    fn from(error: AppError) -> Self {
        let status = match &error {
            AppError::Validation(_) => StatusCode::BAD_REQUEST,
            AppError::Forbidden(_) => StatusCode::FORBIDDEN,
            AppError::Conflict(_) => StatusCode::CONFLICT,
            AppError::NotFound(_) => StatusCode::NOT_FOUND,
            _ => StatusCode::SERVICE_UNAVAILABLE,
        };
        Self(status, error)
    }
}

impl IntoResponse for PullError {
    fn into_response(self) -> Response {
        let mut response = self.1.into_response();
        *response.status_mut() = self.0;
        response
    }
}

fn token_digest(headers: &HeaderMap) -> PullResult<String> {
    let mut values = headers.get_all(TOKEN_HEADER).iter();
    let token = values
        .next()
        .and_then(|value| value.to_str().ok())
        .ok_or_else(PullError::invalid_token)?;
    let valid = token.strip_prefix(TOKEN_PREFIX).is_some_and(|value| {
        value.len() == 64
            && value
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    });
    if !valid || values.next().is_some() {
        return Err(PullError::invalid_token());
    }
    Ok(digest(token))
}

fn authorize(conn: &Connection, token_digest: &str) -> PullResult<Link> {
    let row = conn
        .query_row(
            "SELECT id,revision,config,token_digest FROM workload_api_links WHERE token_digest=?1",
            [token_digest],
            link_row,
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(PullError::invalid_token)?;
    let link = Link::from_row(row)?;
    if !link.config.enabled || link.expired || link.needs_rotation {
        return Err(PullError::invalid_token());
    }
    if link
        .config
        .departments
        .ids()
        .is_some_and(|ids| ids.is_empty() || ids.iter().any(|id| *id <= 0))
    {
        return Err(AppError::Forbidden("此令牌没有有效的检测部门范围".into()).into());
    }
    Ok(link)
}

fn live_snapshots(state: &IntegrationState) -> PullResult<MutexGuard<'_, Snapshots>> {
    let mut snapshots = state
        .snapshots
        .lock()
        .map_err(|_| AppError::Internal("工作量 API 快照不可用".into()))?;
    snapshots.retain(|_, (until, _)| *until > Instant::now());
    Ok(snapshots)
}

fn bounded_text(value: &str) -> String {
    let space =
        |character: char| character.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&character);
    let trimmed = value.trim_matches(space);
    let end = trimmed
        .char_indices()
        .nth(120)
        .map_or(trimmed.len(), |(index, _)| index);
    trimmed[..end].trim_end_matches(space).to_owned()
}

fn begin_read(conn: &Connection) -> Result<postgres_compat::Transaction<'_>> {
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
        SET LOCAL statement_timeout='12s'; SET LOCAL TIME ZONE INTERVAL '+08:00' HOUR TO MINUTE",
    )?;
    Ok(tx)
}

fn selected_departments(config: &LinkConfig) -> Option<String> {
    config
        .departments
        .ids()
        .map(|ids| ids.iter().map(i64::to_string).collect::<Vec<_>>().join(","))
}

fn workload_rows(
    conn: &Connection,
    config: &LinkConfig,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<Vec<IntegrationRow>> {
    let (cte, params) = integration_workload_cte(
        conn,
        start,
        end,
        config.kind.filter(),
        config.departments.ids(),
    )?;
    let sql = format!("{cte} SELECT id, origin='auxiliary_record', to_char(recorded_at,'YYYY-MM-DD'),
        employee_no, user_name, workload, project, quantity, coefficient,
        CASE WHEN kind='auxiliary' THEN '辅助工作 · '||auxiliary_category ELSE '检测工作 · '||type_name END
        FROM records LIMIT {}", MAX_ROWS + 1);
    let raw = rows(conn, &sql, &params, |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, bool>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, f64>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, i64>(7)?,
            row.get::<_, f64>(8)?,
            row.get::<_, String>(9)?,
        ))
    })?;
    if raw.len() > MAX_ROWS {
        return Err(AppError::Validation(
            "授权范围内的工作量记录超过 200000 条，未生成快照".into(),
        ));
    }
    let mut rows = Vec::with_capacity(raw.len());
    for (
        record_id,
        auxiliary_table,
        business_date,
        employee_no,
        employee_name,
        workload,
        project,
        quantity,
        coefficient,
        category,
    ) in raw
    {
        if !(1..=i64::MAX / 2).contains(&record_id)
            || quantity < 0
            || !coefficient.is_finite()
            || coefficient < 0.0
            || !(0.0..=1_000_000_000.0).contains(&workload)
        {
            return Err(AppError::Validation(format!(
                "{business_date} 有工作量明细编号或数量超出运营接口范围，未生成快照"
            )));
        }
        let employee_code = user_repo::normalize_employee_no(Some(&employee_no))?.ok_or_else(|| {
            AppError::Validation(format!("{business_date} 有工作量明细未绑定人员工号，请在用户管理或历史归属中补齐后重试"))
        })?;
        rows.push(IntegrationRow {
            id: record_id * 2 - i64::from(!auxiliary_table),
            business_date,
            amount_cents: 0,
            quantity: format!("{:.4}", workload + 0.0)
                .trim_end_matches('0')
                .trim_end_matches('.')
                .to_owned(),
            employee_code,
            employee_name: bounded_text(&employee_name),
            project: bounded_text(&project),
            category: bounded_text(&category),
            charge: None,
        });
    }
    Ok(rows)
}

fn receivable_rows(
    conn: &Connection,
    config: &LinkConfig,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<Vec<IntegrationRow>> {
    export_data::configure_dimension_filters(
        conn,
        None,
        selected_departments(config).as_deref(),
        None,
        false,
        None,
    )?;
    let raw = export_data::query_receivable_details(
        conn,
        &start.to_string(),
        &end.to_string(),
        MAX_ROWS + 1,
    )?;
    if raw.len() > MAX_ROWS {
        return Err(AppError::Validation(
            "授权范围内的检测应收超过 200000 条，未生成快照".into(),
        ));
    }
    raw.into_iter()
        .map(|row| {
            let amount_cents = row
                .cents
                .as_deref()
                .and_then(|value| value.parse::<i64>().ok())
                .filter(|value| (0..=MAX_CENTS).contains(value));
            let Some(amount_cents) = amount_cents else {
                return Err(AppError::Validation(format!(
                    "{} 有检测应收缺少有效单价、倍率或金额超限，未生成快照",
                    row.business_date
                )));
            };
            if !(1..=i64::MAX / 2).contains(&row.id) {
                return Err(AppError::Validation(
                    "检测应收明细编号超出范围，未生成快照".into(),
                ));
            }
            let employee_code = user_repo::normalize_employee_no(Some(&row.employee_no))
                .ok()
                .flatten()
                .unwrap_or_default();
            let employee_name = if row.step_charge && employee_code.is_empty() {
                String::new()
            } else {
                bounded_text(&row.employee_name)
            };
            Ok(IntegrationRow {
                id: row.id * 2 - i64::from(!row.step_charge),
                business_date: row.business_date,
                amount_cents,
                quantity: "0".into(),
                employee_code,
                employee_name,
                project: bounded_text(&row.project),
                category: bounded_text(&row.category),
                charge: Some(ChargeFields {
                    state: "accrued",
                    document_no: bounded_text(&row.document_no),
                    billed_quantity: row.billed_quantity,
                }),
            })
        })
        .collect()
}

fn make_snapshot(conn: &Connection, link: &Link, dataset: Dataset) -> Result<Snapshot> {
    let (start, end) = link.config.date_bounds()?;
    let tx = begin_read(conn)?;
    let mut rows = match dataset {
        Dataset::Workload => workload_rows(&tx, &link.config, start, end)?,
        Dataset::Receivables => receivable_rows(&tx, &link.config, start, end)?,
    };
    tx.commit()?;
    rows.sort_unstable_by_key(|row| row.id);
    if rows.windows(2).any(|pair| pair[0].id == pair[1].id) {
        let label = match dataset {
            Dataset::Workload => "工作量",
            Dataset::Receivables => "检测应收",
        };
        return Err(AppError::Validation(format!(
            "{label}明细编号重复，未生成快照"
        )));
    }
    let amount_cents = rows
        .iter()
        .try_fold(0i64, |total, row| {
            total
                .checked_add(row.amount_cents)
                .filter(|sum| *sum <= MAX_CENTS)
        })
        .ok_or_else(|| AppError::Validation("检测应收合计超出运营接口范围，未生成快照".into()))?;
    Ok(Snapshot {
        key: Uuid::new_v4(),
        revision: link.revision,
        until: Instant::now() + SNAPSHOT_TTL,
        first_month: link.config.from_month.clone(),
        through_month: end.format("%Y-%m").to_string(),
        amount_cents,
        rows,
    })
}

fn read_page(
    state: &IntegrationState,
    query: PullQuery,
    token_digest: &str,
    dataset: Dataset,
) -> PullResult<PullPage> {
    let limit = query.limit.unwrap_or(200);
    if !(1..=200).contains(&limit)
        || query.after_id < 0
        || query.snapshot.is_some() != (query.after_id > 0)
    {
        return Err(AppError::Validation(
            "分页大小须为 1–200；续读须提供快照和上页最后一条编号".into(),
        )
        .into());
    }
    let conn = state.pool.get().map_err(AppError::from)?;
    let link = authorize(&conn, token_digest)?;
    let access = link.config.access();
    let allowed = match dataset {
        Dataset::Workload => access.employee_workload,
        Dataset::Receivables => {
            access.testing_receivables && !matches!(link.config.kind, Kind::Auxiliary)
        }
    };
    if !allowed {
        return Err(AppError::Forbidden("此令牌未授权读取该数据集".into()).into());
    }
    let cache_key = (link.id, dataset);
    if let Some(key) = query.snapshot.as_deref() {
        let key =
            Uuid::parse_str(key).map_err(|_| AppError::Validation("分页快照标识无效".into()))?;
        let snapshot = {
            let mut snapshots = live_snapshots(state)?;
            let entry = snapshots
                .get_mut(&cache_key)
                .filter(|(_, snapshot)| snapshot.key == key && snapshot.revision == link.revision)
                .ok_or_else(PullError::stale)?;
            entry.0 = Instant::now() + SNAPSHOT_TTL;
            Arc::clone(&entry.1)
        };
        return snapshot.page(query.after_id, limit);
    }
    {
        let snapshots = live_snapshots(state)?;
        if snapshots.len() >= MAX_SNAPSHOTS && !snapshots.contains_key(&cache_key) {
            return Err(PullError::busy());
        }
    }
    let snapshot = Arc::new(make_snapshot(&conn, &link, dataset)?);
    if authorize(&conn, token_digest)?.revision != link.revision {
        return Err(PullError::stale());
    }
    let page = snapshot.page(0, limit)?;
    let mut snapshots = live_snapshots(state)?;
    if snapshots.len() >= MAX_SNAPSHOTS && !snapshots.contains_key(&cache_key) {
        return Err(PullError::busy());
    }
    snapshots.remove(&cache_key);
    if page.has_more {
        snapshots.insert(cache_key, (Instant::now() + SNAPSHOT_TTL, snapshot));
    }
    Ok(page)
}

async fn read_data<T: Send + 'static>(
    state: IntegrationState,
    headers: HeaderMap,
    read: impl FnOnce(&IntegrationState, &str) -> PullResult<T> + Send + 'static,
) -> PullResult<Json<ApiResponse<T>>>
where
    T: Serialize,
{
    let digest = token_digest(&headers)?;
    let permit = state
        .read_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| PullError::busy())?;
    let data = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        read(&state, &digest)
    })
    .await
    .map_err(|_| AppError::Internal("工作量 API 读取任务失败".into()))??;
    Ok(integration_ok(data))
}

async fn pull(
    State(state): State<IntegrationState>,
    axum::Extension(dataset): axum::Extension<Dataset>,
    headers: HeaderMap,
    Query(query): Query<PullQuery>,
) -> PullResult<Json<ApiResponse<PullPage>>> {
    read_data(state, headers, move |state, token| {
        read_page(state, query, token, dataset)
    })
    .await
}

#[path = "workload_integration_data.rs"]
mod data;
#[path = "workload_integration_sample_info.rs"]
mod sample_info;
#[path = "workload_integration_statistics.rs"]
mod statistics;

#[cfg(test)]
#[path = "workload_api_tests.rs"]
mod tests;
