use crate::db::DbPool;
use crate::error::{AppError, Result};
use crate::models::notification::{
    DeliveryQuery, DingTalkContact, DingTalkContactInput, InboxPage, InboxQuery,
    NotificationChannelInput, NotificationChannelTestInput, NotificationLinkSettings,
    NotificationRetryInput, NotificationRuleInput, NotificationTemplate, NotificationTemplateInput,
};
use crate::models::{ApiResponse, PaginatedResponse};
use crate::repo::{audit_repo, notification_repo, settings_repo};
use crate::service::{authz_service, notification_service};
use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use serde_json::Value;

fn can_view(ctx: &authz_service::AuthContext) -> bool {
    ctx.has_permission("manage:notifications")
}
fn require_view(pool: &DbPool, headers: &HeaderMap) -> Result<authz_service::AuthContext> {
    let ctx = authz_service::authenticate(pool, headers)?;
    if can_view(&ctx) {
        Ok(ctx)
    } else {
        Err(AppError::Forbidden("缺少通知中心配置权限".into()))
    }
}
fn require_manage(pool: &DbPool, headers: &HeaderMap) -> Result<authz_service::AuthContext> {
    let ctx = authz_service::authenticate(pool, headers)?;
    if ctx.has_permission("manage:notifications") {
        Ok(ctx)
    } else {
        Err(AppError::Forbidden("缺少通知中心配置权限".into()))
    }
}

pub fn router(pool: DbPool) -> Router {
    Router::new()
        .route("/api/notifications/summary", get(summary))
        .route(
            "/api/notifications/link-settings",
            axum::routing::put(save_link_settings),
        )
        .route(
            "/api/notifications/channels",
            get(channels).post(create_channel),
        )
        .route(
            "/api/notifications/channels/:id",
            axum::routing::put(update_channel).delete(delete_channel),
        )
        .route("/api/notifications/channels/:id/test", post(test_channel))
        .route("/api/notifications/rules", get(rules).post(create_rule))
        .route(
            "/api/notifications/content-template/:event_key",
            get(get_template).put(save_template),
        )
        .route(
            "/api/notifications/rules/:id",
            axum::routing::put(update_rule).delete(delete_rule),
        )
        .route("/api/notifications/deliveries", get(deliveries))
        .route("/api/notifications/deliveries/page", get(deliveries_page))
        .route("/api/notifications/events", get(event_statuses))
        .route("/api/notifications/recipients", get(recipient_candidates))
        .route(
            "/api/notifications/dingtalk-contacts",
            get(dingtalk_contacts),
        )
        .route(
            "/api/notifications/dingtalk-contacts/:id",
            axum::routing::put(save_dingtalk_contact),
        )
        .route("/api/notifications/events/:id/retry", post(retry_event))
        .route("/api/notifications/process", post(process))
        .route("/api/notifications/business-templates", get(templates))
        .route(
            "/api/notifications/business-templates/:key/preview",
            post(preview_template),
        )
        .route(
            "/api/notifications/business-templates/:key",
            axum::routing::put(update_template),
        )
        .route("/api/notifications/inbox", get(inbox))
        .route("/api/notifications/inbox/page", get(inbox_page))
        .route(
            "/api/notifications/inbox/unread-count",
            get(inbox_unread_count),
        )
        .route(
            "/api/notifications/inbox/read-all",
            axum::routing::put(mark_all_inbox_read),
        )
        .route(
            "/api/notifications/inbox/:id/read",
            axum::routing::put(mark_inbox_read),
        )
        .with_state(pool)
}

async fn templates(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<NotificationTemplate>>>> {
    require_view(&pool, &headers)?;
    let mut items = vec![
        notification_service::load_template(&pool, notification_service::TEMPLATE_RD)?,
        notification_service::load_template(&pool, notification_service::TEMPLATE_RD_REJECTED)?,
        notification_service::load_template(&pool, notification_service::TEMPLATE_RD_RESUBMITTED)?,
        notification_service::load_template(&pool, notification_service::TEMPLATE_SAMPLE_INFO)?,
        notification_service::load_template(&pool, notification_service::TEMPLATE_SAMPLE_REJECTED)?,
        notification_service::load_template(
            &pool,
            notification_service::TEMPLATE_PERSONNEL_CHANGE,
        )?,
        notification_service::load_template(
            &pool,
            notification_service::TEMPLATE_PERSONNEL_CHANGE_REJECTED,
        )?,
        notification_service::load_template(
            &pool,
            notification_service::TEMPLATE_PERSONNEL_CHANGE_APPROVED,
        )?,
    ];
    for sample_type in crate::repo::sample_info_type_repo::list_all(&pool)? {
        items.push(notification_service::load_template(
            &pool,
            &notification_service::sample_type_template_key(&sample_type.type_key),
        )?);
        items.push(notification_service::load_template(
            &pool,
            &format!(
                "{}:{}",
                notification_service::TEMPLATE_SAMPLE_REJECTED,
                sample_type.type_key
            ),
        )?);
    }
    Ok(Json(ApiResponse::ok(items)))
}

fn prepare_template_input(
    pool: &DbPool,
    key: &str,
    input: &mut NotificationTemplateInput,
) -> Result<NotificationTemplate> {
    let valid_sample_type = if let Some(type_key) = key
        .strip_prefix("sample_info:")
        .or_else(|| key.strip_prefix("sample_info_rejected:"))
    {
        crate::repo::sample_info_type_repo::list_all(pool)?
            .into_iter()
            .any(|item| item.type_key == type_key && item.is_active != 0)
    } else {
        false
    };
    if !matches!(
        key,
        notification_service::TEMPLATE_RD
            | notification_service::TEMPLATE_RD_REJECTED
            | notification_service::TEMPLATE_RD_RESUBMITTED
            | notification_service::TEMPLATE_SAMPLE_INFO
            | notification_service::TEMPLATE_SAMPLE_REJECTED
            | notification_service::TEMPLATE_PERSONNEL_CHANGE
            | notification_service::TEMPLATE_PERSONNEL_CHANGE_REJECTED
            | notification_service::TEMPLATE_PERSONNEL_CHANGE_APPROVED
    ) && !valid_sample_type
    {
        return Err(AppError::Validation("不支持的通知模板类型".into()));
    }
    if input.title.trim().is_empty() {
        return Err(AppError::Validation("通知标题不能为空".into()));
    }
    let current = notification_service::load_template(pool, key)?;
    let mut seen = std::collections::HashSet::new();
    for field in &mut input.fields {
        field.key = notification_repo::canonical_template_field_key(key, &field.key).to_string();
        let source = current
            .fields
            .iter()
            .chain(current.available_fields.iter())
            .find(|candidate| candidate.key == field.key)
            .ok_or_else(|| {
                AppError::Validation("通知字段已停用或不属于当前类型，请刷新字段后重试".into())
            })?;
        if !seen.insert(field.key.clone()) {
            return Err(AppError::Validation("通知模板包含重复字段".into()));
        }
        if field.sort_order < 1 {
            return Err(AppError::Validation("字段显示顺序必须大于零".into()));
        }
        field.source_label = source.source_label.clone();
        let follows = field.follow_source_label.unwrap_or_else(|| {
            field.label == source.label && source.follow_source_label.unwrap_or(false)
        });
        field.follow_source_label = Some(follows);
        if follows {
            field.label = source.source_label.clone();
        }
        if field.label.trim().is_empty() {
            return Err(AppError::Validation("字段显示名称不能为空".into()));
        }
    }
    Ok(current)
}

async fn preview_template(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(key): Path<String>,
    Json(mut input): Json<NotificationTemplateInput>,
) -> Result<Json<ApiResponse<Value>>> {
    require_view(&pool, &headers)?;
    let mut template = prepare_template_input(&pool, &key, &mut input)?;
    template.title = input.title;
    template.footer = input.footer;
    template.fields = input.fields;
    let (resource_type, type_key) = key.split_once(':').unwrap_or((&key, ""));
    let mut payload = serde_json::json!({"record_id":1, "type_key":type_key, "detection_type":"液相", "instrument_type":"液相", "instrument_code":"仪器示例",
        "batch_no":"样品批号示例", "business_no":"送样编号示例", "submitted_by":"送样人示例", "submitted_at":"2026-10-14 09:00:00",
        "division_name":"部门示例", "lab_name":"实验室示例", "project_name":"项目示例", "method_name":"方法示例", "quantity":"3",
        "notes":"注意事项示例", "notice_no":"通知编号示例", "change_type":"变动类型示例", "person_name":"人员示例"});
    for field in &template.fields {
        payload
            .as_object_mut()
            .unwrap()
            .entry(field.key.clone())
            .or_insert_with(|| serde_json::json!(format!("{}示例", field.source_label)));
    }
    let base = notification_repo::public_base_url_on_conn(&*pool.get()?)?;
    let target = notification_repo::notification_target_url(resource_type, 1, &payload, "");
    let link = notification_service::public_notification_link(&base, &target);
    let (title, markdown) = notification_service::render_template_message(
        &template,
        &payload,
        "通知示例",
        link.as_deref(),
    );
    Ok(Json(ApiResponse::ok(
        serde_json::json!({"title":title,"markdown":markdown}),
    )))
}

async fn update_template(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(key): Path<String>,
    Json(mut input): Json<NotificationTemplateInput>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = require_manage(&pool, &headers)?;
    prepare_template_input(&pool, &key, &mut input)?;
    let value = serde_json::to_value(&input.fields)
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    notification_repo::save_template_on_conn(&tx, &key, &input.title, &input.footer, &value)?;
    audit_repo::log_actor_on_conn(
        &tx,
        "update",
        "notification_templates",
        Some(0),
        ctx.user.id,
        &ctx.user.username,
        &format!("更新通知模板: {key}"),
        "notifications",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(())))
}

async fn summary(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<crate::models::notification::NotificationSummary>>> {
    require_view(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(notification_repo::summary(&pool)?)))
}

async fn save_link_settings(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Json(input): Json<NotificationLinkSettings>,
) -> Result<Json<ApiResponse<NotificationLinkSettings>>> {
    let ctx = require_manage(&pool, &headers)?;
    let public_base_url = notification_service::normalize_public_base_url(&input.public_base_url)?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let key = notification_repo::PUBLIC_BASE_URL_KEY;
    let before = serde_json::json!(notification_repo::public_base_url_on_conn(&tx)?);
    let after = serde_json::json!(public_base_url);
    settings_repo::upsert_on_conn(&tx, key, &after.to_string())?;
    audit_repo::log_structured_actor_on_conn(
        &tx,
        "update",
        "system_settings",
        None,
        ctx.user.id,
        &ctx.user.username,
        "更新通知公网地址",
        "notifications",
        key,
        Some(&before),
        Some(&after),
        "management",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(NotificationLinkSettings {
        public_base_url,
    })))
}
async fn channels(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<crate::models::notification::NotificationChannel>>>> {
    require_view(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(notification_repo::list_channels(
        &pool,
    )?)))
}
async fn create_channel(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Json(input): Json<NotificationChannelInput>,
) -> Result<Json<ApiResponse<i64>>> {
    let ctx = require_manage(&pool, &headers)?;
    let webhook_url = input.webhook_url.as_deref().unwrap_or("");
    if input.name.trim().is_empty() || !webhook_url.trim().starts_with("https://") {
        return Err(AppError::Validation(
            "渠道名称不能为空，钉钉 Webhook 必须以 https:// 开头".into(),
        ));
    }
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let id = notification_repo::create_channel_on_conn(&tx, &input)?;
    audit_repo::log_actor_on_conn(
        &tx,
        "create",
        "notification_channels",
        Some(id),
        ctx.user.id,
        &ctx.user.username,
        &format!("新建钉钉通知渠道: {}", input.name),
        "notifications",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(id)))
}
async fn update_channel(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(input): Json<NotificationChannelInput>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = require_manage(&pool, &headers)?;
    if input.name.trim().is_empty()
        || input
            .webhook_url
            .as_deref()
            .map(|value| !value.trim().starts_with("https://"))
            .unwrap_or(false)
    {
        return Err(AppError::Validation(
            "渠道名称不能为空，钉钉 Webhook 必须以 https:// 开头".into(),
        ));
    }
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    notification_repo::update_channel_on_conn(&tx, id, &input)?;
    audit_repo::log_actor_on_conn(
        &tx,
        "update",
        "notification_channels",
        Some(id),
        ctx.user.id,
        &ctx.user.username,
        &format!("更新钉钉通知渠道: {}", input.name),
        "notifications",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(())))
}
async fn delete_channel(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = require_manage(&pool, &headers)?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let name = notification_repo::delete_channel_on_conn(&tx, id)?;
    audit_repo::log_actor_on_conn(
        &tx,
        "delete",
        "notification_channels",
        Some(id),
        ctx.user.id,
        &ctx.user.username,
        &format!("删除钉钉通知渠道: {name}"),
        "notifications",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(())))
}

async fn test_channel(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    input: Option<Json<NotificationChannelTestInput>>,
) -> Result<Json<ApiResponse<String>>> {
    let ctx = require_manage(&pool, &headers)?;
    let sender_pool = pool.clone();
    let mention_user_ids = input
        .map(|Json(input)| input.mention_user_ids)
        .unwrap_or_default();
    tokio::task::spawn_blocking(move || {
        notification_service::test_channel(&sender_pool, id, &mention_user_ids)
    })
    .await
    .map_err(|error| AppError::Internal(error.to_string()))??;
    let audit_result = audit_repo::log_actor(
        &pool,
        "test",
        "notification_channels",
        Some(id),
        ctx.user.id,
        &ctx.user.username,
        "测试钉钉通知渠道发送",
        "notifications",
    );
    let message = if let Err(error) = audit_result {
        tracing::warn!(channel_id = id, %error, "测试消息已发送，但通知测试审计写入失败");
        "测试消息已发送，但操作日志保存失败，请管理员检查日志；无需重复发送"
    } else {
        "测试消息已发送"
    };
    Ok(Json(ApiResponse::ok_msg(message)))
}
async fn rules(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<crate::models::notification::NotificationRule>>>> {
    require_view(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(notification_repo::list_rules(&pool)?)))
}
async fn get_template(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(event_key): Path<String>,
) -> Result<Json<ApiResponse<Value>>> {
    require_view(&pool, &headers)?;
    let template = notification_service::load_template(&pool, &event_key)?;
    Ok(Json(ApiResponse::ok(
        serde_json::json!({"event_key":event_key,"title":template.title,"footer":template.footer,"fields":template.fields,"available_fields":template.available_fields}),
    )))
}

async fn save_template(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(event_key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = require_manage(&pool, &headers)?;
    let mut input: NotificationTemplateInput = serde_json::from_value(body)
        .map_err(|_| AppError::Validation("通知模板格式无效，请检查标题和字段配置".into()))?;
    prepare_template_input(&pool, &event_key, &mut input)?;
    let fields = serde_json::to_value(&input.fields)
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    notification_repo::save_template_on_conn(
        &tx,
        &event_key,
        &input.title,
        &input.footer,
        &fields,
    )?;
    audit_repo::log_actor_on_conn(
        &tx,
        "update",
        "notification_templates",
        None,
        ctx.user.id,
        &ctx.user.username,
        "更新通知内容模板",
        "notifications",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok_msg("通知模板已保存")))
}

async fn create_rule(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Json(input): Json<NotificationRuleInput>,
) -> Result<Json<ApiResponse<i64>>> {
    let ctx = require_manage(&pool, &headers)?;
    if input.name.trim().is_empty() {
        return Err(AppError::Validation("规则名称不能为空".into()));
    }
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let id = notification_repo::create_rule_on_conn(&tx, &input)?;
    audit_repo::log_actor_on_conn(
        &tx,
        "create",
        "notification_rules",
        Some(id),
        ctx.user.id,
        &ctx.user.username,
        &format!("新建送样通知规则: {}", input.name),
        "notifications",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(id)))
}
async fn update_rule(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(input): Json<NotificationRuleInput>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = require_manage(&pool, &headers)?;
    if input.name.trim().is_empty() {
        return Err(AppError::Validation("规则名称不能为空".into()));
    }
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    notification_repo::update_rule_on_conn(&tx, id, &input)?;
    audit_repo::log_actor_on_conn(
        &tx,
        "update",
        "notification_rules",
        Some(id),
        ctx.user.id,
        &ctx.user.username,
        &format!("更新送样通知规则: {}", input.name),
        "notifications",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(())))
}
async fn delete_rule(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = require_manage(&pool, &headers)?;
    let mut conn = pool.get()?;
    let tx = conn.transaction()?;
    let name = notification_repo::delete_rule_on_conn(&tx, id)?;
    audit_repo::log_actor_on_conn(
        &tx,
        "delete",
        "notification_rules",
        Some(id),
        ctx.user.id,
        &ctx.user.username,
        &format!("删除通知规则: {name}"),
        "notifications",
    )?;
    tx.commit()?;
    Ok(Json(ApiResponse::ok(())))
}

async fn deliveries(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<crate::models::notification::NotificationDelivery>>>> {
    require_view(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(notification_repo::deliveries(
        &pool, 200,
    )?)))
}
async fn deliveries_page(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(query): Query<DeliveryQuery>,
) -> Result<Json<ApiResponse<PaginatedResponse<crate::models::notification::NotificationDelivery>>>>
{
    require_view(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(notification_repo::deliveries_page(
        &pool, &query,
    )?)))
}
async fn process(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<String>>> {
    require_manage(&pool, &headers)?;
    let count =
        tokio::task::spawn_blocking(move || notification_service::process_pending(&pool, 50))
            .await
            .map_err(|error| AppError::Internal(error.to_string()))??;
    Ok(Json(ApiResponse::ok_msg(format!(
        "已处理 {} 条待发送通知",
        count
    ))))
}

async fn event_statuses(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(query): Query<crate::models::notification::NotificationEventQuery>,
) -> Result<Json<ApiResponse<Vec<crate::models::notification::NotificationEventStatus>>>> {
    require_view(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(notification_repo::event_statuses(
        &pool, &query,
    )?)))
}

async fn dingtalk_contacts(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<DingTalkContact>>>> {
    require_manage(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(
        crate::repo::dingtalk_mention_repo::list_contacts(&pool)?,
    )))
}

async fn save_dingtalk_contact(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(input): Json<DingTalkContactInput>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = require_manage(&pool, &headers)?;
    crate::repo::dingtalk_mention_repo::save_contact(
        &pool,
        id,
        &input.mobile,
        ctx.user.id,
        &ctx.user.username,
    )?;
    Ok(Json(ApiResponse::ok_msg("钉钉身份绑定已更新")))
}

async fn recipient_candidates(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<crate::models::notification::NotificationRecipient>>>> {
    require_manage(&pool, &headers)?;
    let candidates = crate::repo::user_repo::list_all(&pool)?
        .into_iter()
        .filter(|user| user.is_active)
        .filter_map(|user| {
            let ctx = authz_service::AuthContext {
                role_names: user.role_names.clone(),
                user,
            };
            let analysis = ctx.has_permission("entry:workload");
            let personnel = ctx.is_system_admin()
                || (ctx.has_permission("feedback:personnel:view")
                    && (ctx.is_analysis_leader() || ctx.is_rd_leader()));
            (analysis || personnel).then(|| crate::models::notification::NotificationRecipient {
                id: ctx.user.id,
                username: ctx.user.username,
                analysis,
                personnel,
            })
        })
        .collect();
    Ok(Json(ApiResponse::ok(candidates)))
}

async fn retry_event(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(input): Json<NotificationRetryInput>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = require_manage(&pool, &headers)?;
    notification_repo::retry_event(&pool, id, &input.reason, ctx.user.id, &ctx.user.username)?;
    Ok(Json(ApiResponse::ok_msg(
        "已加入补发队列；成功渠道和已生成的个人通知不会重复发送",
    )))
}
async fn inbox(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<crate::models::notification::InAppNotification>>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(notification_repo::inbox(
        &pool,
        ctx.user.id,
    )?)))
}

async fn inbox_page(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Query(query): Query<InboxQuery>,
) -> Result<Json<ApiResponse<InboxPage>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(notification_repo::inbox_page(
        &pool,
        ctx.user.id,
        &query,
    )?)))
}

async fn mark_inbox_read(
    State(pool): State<DbPool>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<ApiResponse<()>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    notification_repo::mark_inbox_read(&pool, id, ctx.user.id)?;
    Ok(Json(ApiResponse::ok(())))
}

async fn inbox_unread_count(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<i64>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(
        notification_repo::inbox_unread_count(&pool, ctx.user.id)?,
    )))
}

async fn mark_all_inbox_read(
    State(pool): State<DbPool>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<i64>>> {
    let ctx = authz_service::authenticate(&pool, &headers)?;
    Ok(Json(ApiResponse::ok(
        notification_repo::mark_all_inbox_read(&pool, ctx.user.id)?,
    )))
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn dingtalk_identity_configuration_requires_notification_management() {
        let pool = crate::db::init_pool("dingtalk-identity-api-tests");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute("INSERT INTO users(username,password,is_admin,is_active) VALUES('dingtalk-normal-account','unused',0,1)", []).unwrap();
        let target = conn.last_insert_rowid();
        let admin: i64 = conn
            .query_row("SELECT id FROM users WHERE username='admin'", [], |row| {
                row.get(0)
            })
            .unwrap();
        let mut headers = Vec::new();
        for id in [target, admin] {
            let user = crate::repo::user_repo::find_by_id(&pool, id)
                .unwrap()
                .unwrap();
            let login = crate::service::auth_service::create_login_response(
                &pool,
                user,
                false,
                Some("dingtalk-permissions-test"),
                Some("test"),
            )
            .unwrap();
            let mut header = axum::http::HeaderMap::new();
            header.insert(
                axum::http::header::AUTHORIZATION,
                format!("Bearer {}", login.token).parse().unwrap(),
            );
            headers.push(header);
        }
        assert!(super::dingtalk_contacts(
            axum::extract::State(pool.clone()),
            axum::http::HeaderMap::new()
        )
        .await
        .is_err());
        assert!(matches!(
            super::dingtalk_contacts(axum::extract::State(pool.clone()), headers[0].clone()).await,
            Err(crate::error::AppError::Forbidden(_))
        ));
        let input = || {
            axum::Json(crate::models::notification::DingTalkContactInput {
                mobile: "13800138000".into(),
            })
        };
        assert!(matches!(
            super::save_dingtalk_contact(
                axum::extract::State(pool.clone()),
                headers[0].clone(),
                axum::extract::Path(target),
                input()
            )
            .await,
            Err(crate::error::AppError::Forbidden(_))
        ));
        let _ = super::save_dingtalk_contact(
            axum::extract::State(pool.clone()),
            headers[1].clone(),
            axum::extract::Path(target),
            input(),
        )
        .await
        .unwrap();
        let contacts =
            super::dingtalk_contacts(axum::extract::State(pool.clone()), headers[1].clone())
                .await
                .unwrap()
                .0
                .data
                .unwrap();
        assert!(contacts
            .iter()
            .any(|contact| contact.user_id == target && contact.mobile == "13800138000"));
        let normal = serde_json::to_value(
            crate::repo::user_repo::find_by_id(&pool, target)
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        assert!(!normal.to_string().contains("13800138000"));
        assert!(super::test_channel(
            axum::extract::State(pool.clone()),
            headers[1].clone(),
            axum::extract::Path(-1),
            None
        )
        .await
        .is_err());
        assert!(super::test_channel(
            axum::extract::State(pool.clone()),
            headers[1].clone(),
            axum::extract::Path(-1),
            Some(axum::Json(
                crate::models::notification::NotificationChannelTestInput {
                    mention_user_ids: vec![999999]
                }
            ))
        )
        .await
        .is_err());
    }

    use super::*;

    #[tokio::test]
    async fn notification_configuration_rolls_back_on_audit_failure_and_preserves_history_on_delete(
    ) {
        let pool = crate::db::init_pool("notification-configuration-transaction-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        let admin: i64 = conn
            .query_row("SELECT id FROM users WHERE username='admin'", [], |row| {
                row.get(0)
            })
            .unwrap();
        let user = crate::repo::user_repo::find_by_id(&pool, admin)
            .unwrap()
            .unwrap();
        let login = crate::service::auth_service::create_login_response(
            &pool,
            user,
            false,
            Some("notify-config-transaction"),
            Some("test"),
        )
        .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {}", login.token).parse().unwrap(),
        );
        let channel_input = |name: &str| {
            Json(
                serde_json::from_value::<NotificationChannelInput>(serde_json::json!({
                    "name":name,"webhook_url":"https://example.invalid/robot?access_token=test"
                }))
                .unwrap(),
            )
        };
        let rule_input = |name: &str| {
            Json(
                serde_json::from_value::<NotificationRuleInput>(serde_json::json!({
                    "name":name,"targets":[{"target_kind":"rd_work_record"}]
                }))
                .unwrap(),
            )
        };
        let channel = create_channel(
            State(pool.clone()),
            headers.clone(),
            channel_input("original-channel"),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        let rule = create_rule(
            State(pool.clone()),
            headers.clone(),
            rule_input("original-rule"),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        let snapshot = || {
            conn.query_row("SELECT (SELECT COUNT(*) FROM notification_channels),(SELECT COUNT(*) FROM notification_rules),(SELECT COUNT(*) FROM notification_templates),(SELECT COUNT(*) FROM audit_log WHERE module='notifications')",[],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,i64>(2)?,row.get::<_,i64>(3)?))).unwrap()
        };
        let before = snapshot();
        let link_input = |value: &str| {
            Json(NotificationLinkSettings {
                public_base_url: value.into(),
            })
        };
        conn.execute("ALTER TABLE audit_log ADD CONSTRAINT block_notification_audit CHECK (module<>'notifications') NOT VALID",[]).unwrap();
        assert!(save_link_settings(
            State(pool.clone()),
            headers.clone(),
            link_input("https://labflow.example.test/")
        )
        .await
        .is_err());
        assert!(notification_repo::public_base_url_on_conn(&conn)
            .unwrap()
            .is_empty());
        assert!(create_channel(
            State(pool.clone()),
            headers.clone(),
            channel_input("failed-create")
        )
        .await
        .is_err());
        assert!(update_channel(
            State(pool.clone()),
            headers.clone(),
            Path(channel),
            channel_input("failed-update")
        )
        .await
        .is_err());
        assert!(create_rule(
            State(pool.clone()),
            headers.clone(),
            rule_input("failed-create")
        )
        .await
        .is_err());
        assert!(update_rule(
            State(pool.clone()),
            headers.clone(),
            Path(rule),
            rule_input("failed-update")
        )
        .await
        .is_err());
        assert!(
            delete_rule(State(pool.clone()), headers.clone(), Path(rule))
                .await
                .is_err()
        );
        assert!(
            delete_channel(State(pool.clone()), headers.clone(), Path(channel))
                .await
                .is_err()
        );
        let template_input = || {
            serde_json::from_value::<NotificationTemplateInput>(
                serde_json::json!({"title":"Changed title","footer":"Changed footer","fields":[]}),
            )
            .unwrap()
        };
        assert!(update_template(
            State(pool.clone()),
            headers.clone(),
            Path(notification_service::TEMPLATE_RD.into()),
            Json(template_input())
        )
        .await
        .is_err());
        assert!(save_template(
            State(pool.clone()),
            headers.clone(),
            Path("sample_info_rejected:icp".into()),
            Json(
                serde_json::json!({"title":"Changed title","footer":"Changed footer","fields":[]})
            )
        )
        .await
        .is_err());
        assert_eq!(snapshot(), before);
        assert_eq!(
            conn.query_row(
                "SELECT name FROM notification_channels WHERE id=?1",
                [channel],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "original-channel"
        );
        assert_eq!(
            conn.query_row(
                "SELECT name FROM notification_rules WHERE id=?1",
                [rule],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "original-rule"
        );
        conn.execute(
            "ALTER TABLE audit_log DROP CONSTRAINT block_notification_audit",
            [],
        )
        .unwrap();
        assert!(matches!(
            save_link_settings(
                State(pool.clone()),
                HeaderMap::new(),
                link_input("https://labflow.example.test")
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            save_link_settings(
                State(pool.clone()),
                headers.clone(),
                link_input("https://labflow.example.test/path")
            )
            .await,
            Err(AppError::Validation(_))
        ));
        let saved = save_link_settings(
            State(pool.clone()),
            headers.clone(),
            link_input("https://labflow.example.test/"),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        assert_eq!(saved.public_base_url, "https://labflow.example.test");
        assert_eq!(
            notification_repo::summary(&pool).unwrap().public_base_url,
            "https://labflow.example.test"
        );
        let preview = preview_template(
            State(pool.clone()),
            headers.clone(),
            Path("sample_info_rejected:icp".into()),
            Json(template_input()),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        assert!(preview["markdown"]
            .as_str()
            .unwrap()
            .contains("https://labflow.example.test/sample-info/entry?record_id=1&type=icp"));
        let cleared = save_link_settings(State(pool.clone()), headers.clone(), link_input(""))
            .await
            .unwrap()
            .0
            .data
            .unwrap();
        assert!(cleared.public_base_url.is_empty());
        assert!(notification_repo::summary(&pool)
            .unwrap()
            .public_base_url
            .is_empty());
        save_template(State(pool.clone()),headers.clone(),Path("sample_info_rejected:icp".into()),Json(serde_json::json!({"title":"Saved rejected title","footer":"Saved footer","fields":[]}))).await.unwrap();
        let loaded =
            notification_service::load_template(&pool, "sample_info_rejected:icp").unwrap();
        assert_eq!(loaded.title, "Saved rejected title");
        let available = templates(State(pool.clone()), headers.clone())
            .await
            .unwrap()
            .0
            .data
            .unwrap();
        assert!(available
            .iter()
            .any(|item| item.key == "sample_info_rejected:icp"));
        assert!(prepare_template_input(
            &pool,
            "sample_info_rejected:missing-type",
            &mut template_input()
        )
        .is_err());

        conn.execute(
            "INSERT INTO project_groups(name) VALUES('Delete test lab')",
            [],
        )
        .unwrap();
        let group = conn.last_insert_rowid();
        let linked_rule = || {
            Json(
                serde_json::from_value(serde_json::json!({
                    "name": "original-rule", "channel_id": channel, "is_active": false,
                    "group_ids": [group], "targets": [{"target_kind":"rd_work_record"}]
                }))
                .unwrap(),
            )
        };
        let _ = update_rule(
            State(pool.clone()),
            headers.clone(),
            Path(rule),
            linked_rule(),
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO notification_events(event_type,resource_type,resource_id,dedupe_key,payload_json,status) VALUES('sample_submitted','rd_work_record',1,'delete-test-history','{}','sent')",
            [],
        ).unwrap();
        let event = conn.last_insert_rowid();
        conn.execute("INSERT INTO notification_deliveries(event_id,channel_id,status,attempts,response_summary) VALUES(?1,?2,'sent',1,'original delivery')", postgres_compat::params![event, channel]).unwrap();
        conn.execute("INSERT INTO in_app_notifications(event_id,user_id,title,body) VALUES(?1,?2,'original title','original notification')", postgres_compat::params![event, admin]).unwrap();

        assert!(matches!(
            delete_rule(State(pool.clone()), HeaderMap::new(), Path(rule)).await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            delete_channel(State(pool.clone()), HeaderMap::new(), Path(channel)).await,
            Err(AppError::Forbidden(_))
        ));
        let before = snapshot();
        assert!(matches!(
            delete_channel(State(pool.clone()), headers.clone(), Path(channel)).await,
            Err(AppError::Conflict(message)) if message.contains("含停用规则")
        ));
        assert_eq!(snapshot(), before);

        let _ = delete_rule(State(pool.clone()), headers.clone(), Path(rule))
            .await
            .unwrap();
        let _ = delete_channel(State(pool.clone()), headers.clone(), Path(channel))
            .await
            .unwrap();
        assert_eq!(
            snapshot(),
            (before.0 - 1, before.1 - 1, before.2, before.3 + 2)
        );
        assert!(matches!(
            create_rule(State(pool.clone()), headers, linked_rule()).await,
            Err(AppError::Validation(message)) if message.contains("通知渠道不存在")
        ));
        let remaining_links: i64 = conn.query_row(
            "SELECT (SELECT COUNT(*) FROM notification_rule_targets WHERE rule_id=?1)+(SELECT COUNT(*) FROM notification_rule_groups WHERE rule_id=?1)",
            [rule], |row| row.get(0),
        ).unwrap();
        assert_eq!(remaining_links, 0);
        let deliveries = notification_repo::deliveries(&pool, 10).unwrap();
        assert_eq!(deliveries.len(), 1);
        assert_eq!(deliveries[0].event_id, event);
        assert_eq!(deliveries[0].status, "sent");
        assert_eq!(deliveries[0].channel_name, "已删除渠道");
        assert_eq!(deliveries[0].response_summary, "original delivery");
        let history: (String, String) = conn.query_row(
            "SELECT e.status,n.body FROM notification_events e JOIN in_app_notifications n ON n.event_id=e.id WHERE e.id=?1",
            [event], |row| Ok((row.get(0)?,row.get(1)?)),
        ).unwrap();
        assert_eq!(history, ("sent".into(), "original notification".into()));
    }

    #[tokio::test]
    async fn inbox_count_and_read_all_require_auth_and_only_touch_current_user() {
        let pool = crate::db::init_pool("notification-inbox-api-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        let mut accounts = Vec::new();
        for name in ["inbox-person-a", "inbox-person-b"] {
            conn.execute(
                "INSERT INTO users(username,password,is_admin,is_active) VALUES(?1,'unused',0,1)",
                [name],
            )
            .unwrap();
            let id = conn.last_insert_rowid();
            let user = crate::repo::user_repo::find_by_id(&pool, id)
                .unwrap()
                .unwrap();
            let login = crate::service::auth_service::create_login_response(
                &pool,
                user,
                false,
                Some("inbox-test-device"),
                Some("test"),
            )
            .unwrap();
            let mut headers = HeaderMap::new();
            headers.insert(
                axum::http::header::AUTHORIZATION,
                format!("Bearer {}", login.token).parse().unwrap(),
            );
            accounts.push((id, headers));
        }
        conn.execute("INSERT INTO in_app_notifications(event_id,user_id,title,body) SELECT 40000+n,?1,'我的通知','内容' FROM generate_series(1,105) AS n", [accounts[0].0]).unwrap();
        conn.execute("INSERT INTO in_app_notifications(event_id,user_id,title,body) VALUES(50001,?1,'他人通知','内容')", [accounts[1].0]).unwrap();
        let other: i64 = conn
            .query_row(
                "SELECT id FROM in_app_notifications WHERE user_id=?1",
                [accounts[1].0],
                |row| row.get(0),
            )
            .unwrap();
        assert!(inbox_unread_count(State(pool.clone()), HeaderMap::new())
            .await
            .is_err());
        assert!(mark_all_inbox_read(State(pool.clone()), HeaderMap::new())
            .await
            .is_err());
        assert_eq!(
            inbox_unread_count(State(pool.clone()), accounts[0].1.clone())
                .await
                .unwrap()
                .0
                .data,
            Some(105)
        );
        assert!(matches!(
            mark_inbox_read(State(pool.clone()), accounts[0].1.clone(), Path(other)).await,
            Err(AppError::NotFound(_))
        ));
        assert_eq!(
            mark_all_inbox_read(State(pool.clone()), accounts[0].1.clone())
                .await
                .unwrap()
                .0
                .data,
            Some(105)
        );
        assert_eq!(
            mark_all_inbox_read(State(pool.clone()), accounts[0].1.clone())
                .await
                .unwrap()
                .0
                .data,
            Some(0)
        );
        assert_eq!(
            inbox_unread_count(State(pool.clone()), accounts[0].1.clone())
                .await
                .unwrap()
                .0
                .data,
            Some(0)
        );
        assert_eq!(
            inbox_unread_count(State(pool.clone()), accounts[1].1.clone())
                .await
                .unwrap()
                .0
                .data,
            Some(1)
        );
    }

    #[tokio::test]
    async fn template_preview_checks_permissions_and_does_not_write_notifications() {
        let pool = crate::db::init_pool("notification-template-api-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute(
            "INSERT INTO roles(name,is_system) VALUES('notification-template-manager',0)",
            [],
        )
        .unwrap();
        let role = conn.last_insert_rowid();
        conn.execute("INSERT INTO role_permissions(role_id,permission_key) VALUES(?1,'manage:notifications')", [role]).unwrap();
        let mut headers = Vec::new();
        for (name, manager) in [("template-ordinary", false), ("template-manager", true)] {
            conn.execute(
                "INSERT INTO users(username,password,is_admin,is_active) VALUES(?1,'unused',0,1)",
                [name],
            )
            .unwrap();
            let id = conn.last_insert_rowid();
            if manager {
                conn.execute(
                    "INSERT INTO user_roles(user_id,role_id) VALUES(?1,?2)",
                    postgres_compat::params![id, role],
                )
                .unwrap();
            }
            let user = crate::repo::user_repo::find_by_id(&pool, id)
                .unwrap()
                .unwrap();
            let login = crate::service::auth_service::create_login_response(
                &pool,
                user,
                false,
                Some("template-test-device"),
                Some("test"),
            )
            .unwrap();
            let mut item = HeaderMap::new();
            item.insert(
                axum::http::header::AUTHORIZATION,
                format!("Bearer {}", login.token).parse().unwrap(),
            );
            headers.push(item);
        }
        let key = notification_service::TEMPLATE_RD.to_string();
        let input: NotificationTemplateInput = serde_json::from_value(serde_json::json!({
            "title":"预览 {{注意事项}}", "footer":"示例页脚", "fields":[
                {"key":"notes","label":"伪造名称","source_label":"伪造来源","follow_source_label":true,"visible":true,"bold":true,"sort_order":1}
            ]
        })).unwrap();
        let snapshot = || {
            conn.query_row("SELECT (SELECT COUNT(*) FROM notification_templates),(SELECT COUNT(*) FROM notification_events),(SELECT COUNT(*) FROM notification_deliveries),(SELECT COUNT(*) FROM audit_log)", [], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,i64>(2)?,row.get::<_,i64>(3)?))).unwrap()
        };
        let before = snapshot();
        assert!(matches!(
            preview_template(
                State(pool.clone()),
                headers[0].clone(),
                Path(key.clone()),
                Json(input.clone())
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            update_template(
                State(pool.clone()),
                headers[0].clone(),
                Path(key.clone()),
                Json(input.clone())
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        let preview = preview_template(
            State(pool.clone()),
            headers[1].clone(),
            Path(key.clone()),
            Json(input.clone()),
        )
        .await
        .unwrap()
        .0
        .data
        .unwrap();
        let source_label: String = conn
            .query_row(
                "SELECT label FROM rd_record_columns WHERE name='notes'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(preview["markdown"]
            .as_str()
            .unwrap()
            .contains(&source_label));
        assert!(!preview["markdown"].as_str().unwrap().contains("伪造"));
        assert_eq!(snapshot(), before);
        let mut duplicate = input.clone();
        duplicate.fields.push(duplicate.fields[0].clone());
        assert!(matches!(
            prepare_template_input(&pool, &key, &mut duplicate),
            Err(AppError::Validation(_))
        ));
        let mut invalid = input.clone();
        invalid.fields[0].key = "not_a_business_field".into();
        assert!(matches!(
            prepare_template_input(&pool, &key, &mut invalid),
            Err(AppError::Validation(_))
        ));
        let _ = update_template(
            State(pool.clone()),
            headers[1].clone(),
            Path(key.clone()),
            Json(input),
        )
        .await
        .unwrap();
        let loaded = notification_service::load_template(&pool, &key).unwrap();
        assert_eq!(loaded.fields[0].label, source_label);
        assert_eq!(loaded.fields[0].follow_source_label, Some(true));
        assert_eq!(snapshot().1, before.1);
        assert_eq!(snapshot().2, before.2);
    }

    #[tokio::test]
    async fn notification_retry_and_recipient_candidates_require_notification_management() {
        let pool = crate::db::init_pool("notification-retry-permission-test");
        let conn = pool.get().unwrap();
        crate::db::test_migrations::run(&conn).unwrap();
        conn.execute(
            "INSERT INTO roles(name,is_system) VALUES('notify-retry-manager',0)",
            [],
        )
        .unwrap();
        let role = conn.last_insert_rowid();
        conn.execute("INSERT INTO role_permissions(role_id,permission_key) VALUES(?1,'manage:notifications')",[role]).unwrap();
        let mut headers = Vec::new();
        for (name, manager) in [
            ("notify-retry-ordinary", false),
            ("notify-retry-manager", true),
        ] {
            conn.execute(
                "INSERT INTO users(username,password,is_admin,is_active) VALUES(?1,'unused',0,1)",
                [name],
            )
            .unwrap();
            let id = conn.last_insert_rowid();
            if manager {
                conn.execute(
                    "INSERT INTO user_roles(user_id,role_id) VALUES(?1,?2)",
                    [id, role],
                )
                .unwrap();
            }
            let user = crate::repo::user_repo::find_by_id(&pool, id)
                .unwrap()
                .unwrap();
            let login = crate::service::auth_service::create_login_response(
                &pool,
                user,
                false,
                Some("notify-retry-test"),
                Some("test"),
            )
            .unwrap();
            let mut item = HeaderMap::new();
            item.insert(
                axum::http::header::AUTHORIZATION,
                format!("Bearer {}", login.token).parse().unwrap(),
            );
            headers.push(item);
        }
        notification_repo::enqueue_event(&pool, "rd_work_record", 6101, &serde_json::json!({}))
            .unwrap();
        conn.execute("UPDATE notification_events SET status='failed'", [])
            .unwrap();
        let event: i64 = conn
            .query_row("SELECT id FROM notification_events LIMIT 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        let input = || {
            Json(NotificationRetryInput {
                reason: "修复后补发".into(),
            })
        };
        assert!(matches!(
            retry_event(
                State(pool.clone()),
                headers[0].clone(),
                Path(event),
                input()
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            recipient_candidates(State(pool.clone()), headers[0].clone()).await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            deliveries_page(
                State(pool.clone()),
                headers[0].clone(),
                Query(DeliveryQuery::default())
            )
            .await,
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            retry_event(
                State(pool.clone()),
                headers[1].clone(),
                Path(event),
                Json(NotificationRetryInput {
                    reason: String::new()
                })
            )
            .await,
            Err(AppError::Validation(_))
        ));
        // Managing notifications is sufficient; no user-management grant is needed.
        recipient_candidates(State(pool.clone()), headers[1].clone())
            .await
            .unwrap();
        retry_event(
            State(pool.clone()),
            headers[1].clone(),
            Path(event),
            input(),
        )
        .await
        .unwrap();
        assert!(matches!(
            retry_event(
                State(pool.clone()),
                headers[1].clone(),
                Path(event),
                input()
            )
            .await,
            Err(AppError::Conflict(_))
        ));
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM audit_log WHERE action='retry'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }
}
