use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
pub struct NotificationChannel {
    pub id: i64,
    pub name: String,
    pub channel_type: String,
    pub webhook_url_masked: String,
    pub has_secret: bool,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct NotificationChannelInput {
    pub name: String,
    /// Empty/omitted on update means keep the saved Webhook address.
    pub webhook_url: Option<String>,
    pub secret: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct NotificationRuleTarget {
    pub target_kind: String,
    pub sample_info_type_key: String,
}

#[derive(Debug, Serialize)]
pub struct NotificationRule {
    pub id: i64,
    pub name: String,
    pub event_type: String,
    pub group_id: Option<i64>,
    pub group_name: Option<String>,
    pub group_ids: Vec<i64>,
    pub group_names: Vec<String>,
    pub project_name: String,
    pub detection_type: String,
    pub sample_info_type_key: String,
    pub targets: Vec<NotificationRuleTarget>,
    pub channel_id: Option<i64>,
    pub channel_name: Option<String>,
    pub recipient_user_ids: Vec<i64>,
    pub dingtalk_mention_user_ids: Vec<i64>,
    pub dingtalk_follow_recipients: bool,
    pub is_default: bool,
    pub is_active: bool,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct NotificationRuleInput {
    pub name: String,
    pub group_id: Option<i64>,
    #[serde(default)]
    pub group_ids: Vec<i64>,
    pub project_name: Option<String>,
    pub detection_type: Option<String>,
    pub sample_info_type_key: Option<String>,
    #[serde(default)]
    pub targets: Vec<NotificationRuleTargetInput>,
    pub channel_id: Option<i64>,
    #[serde(default)]
    pub recipient_user_ids: Vec<i64>,
    #[serde(default)]
    pub dingtalk_mention_user_ids: Vec<i64>,
    #[serde(default)]
    pub dingtalk_follow_recipients: bool,
    pub is_default: Option<bool>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct NotificationRuleTargetInput {
    pub target_kind: String,
    #[serde(default)]
    pub sample_info_type_key: String,
}

#[derive(Debug, Serialize)]
pub struct NotificationDelivery {
    pub id: i64,
    pub event_id: i64,
    pub channel_name: String,
    pub status: String,
    pub attempts: i64,
    pub response_summary: String,
    pub last_error: String,
    pub sent_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct NotificationSummary {
    pub pending_count: i64,
    pub failed_count: i64,
    pub partial_count: i64,
    pub sent_today_count: i64,
    pub skipped_count: i64,
    pub public_base_url: String,
    pub legacy_webhook_configured: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct NotificationLinkSettings {
    pub public_base_url: String,
}

#[derive(Debug, Serialize)]
pub struct NotificationEventStatus {
    pub id: i64,
    pub event_type: String,
    pub business_no: String,
    pub status: String,
    pub reason: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
pub struct NotificationRetryInput {
    pub reason: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct NotificationEventQuery {
    pub status: Option<String>,
    pub keyword: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct InboxQuery {
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    pub only_unread: Option<bool>,
    pub keyword: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct InboxPage {
    pub items: Vec<InAppNotification>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub unread_count: i64,
}

#[derive(Debug, Default, Deserialize)]
pub struct DeliveryQuery {
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    pub event_id: Option<i64>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DingTalkContact {
    pub user_id: i64,
    pub username: String,
    pub is_active: bool,
    pub mobile: String,
}

#[derive(Debug, Deserialize)]
pub struct DingTalkContactInput {
    pub mobile: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct NotificationChannelTestInput {
    #[serde(default)]
    pub mention_user_ids: Vec<i64>,
}

#[derive(Debug, Serialize)]
pub struct NotificationRecipient {
    pub id: i64,
    pub username: String,
    pub analysis: bool,
    pub personnel: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationTemplateField {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub source_label: String,
    #[serde(default)]
    pub follow_source_label: Option<bool>,
    pub visible: bool,
    pub bold: bool,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationTemplate {
    pub key: String,
    pub name: String,
    pub title: String,
    pub fields: Vec<NotificationTemplateField>,
    #[serde(default)]
    pub available_fields: Vec<NotificationTemplateField>,
    pub footer: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NotificationTemplateInput {
    pub title: String,
    pub fields: Vec<NotificationTemplateField>,
    pub footer: String,
}

#[derive(Debug, Serialize)]
pub struct InAppNotification {
    pub id: i64,
    pub title: String,
    pub body: String,
    pub target_url: String,
    pub analysis_group_id: Option<i64>,
    pub is_read: bool,
    pub created_at: String,
}
