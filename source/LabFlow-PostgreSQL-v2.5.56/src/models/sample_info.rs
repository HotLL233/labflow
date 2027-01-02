use serde::{Deserialize, Serialize};

/// 数据库行映射
#[derive(Debug, Serialize)]
pub struct SampleInfoRecord {
    pub id: i64,
    pub business_no: String,
    pub display_seq: String,
    pub status: String,
    pub seq_no: i64,
    pub batch_no: String,
    pub user_name: String,
    pub lab_name: String,
    pub project_name: String,
    pub project_id: Option<i64>,
    pub submitted_at: String,
    pub detection_date: String,
    pub sampled_by: String,
    pub sampled_at: Option<String>,
    pub detected_by: String,
    pub main_components: String,
    pub detection_type: String,
    pub type_key: String,
    pub division_id: Option<i64>,
    pub division_name: Option<String>,
    pub quantity: i64,
    pub extra_fields: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: Option<String>,
    pub deleted_at: Option<String>,
    pub group_id: Option<i64>,
    pub created_by_user_id: Option<i64>,
    pub return_reason: String,
    pub returned_by: String,
    pub returned_at: Option<String>,
    pub return_confirmed_by: String,
    pub return_confirmed_at: Option<String>,
    pub source_record_id: Option<i64>,
    pub source_business_no: Option<String>,
    pub voided_at: Option<String>,
    pub voided_by: String,
    pub void_reason: String,
    pub eval_status: String,
    pub eval_reason: String,
    pub evaluated_by: String,
    pub evaluated_at: Option<String>,
    pub eval_count: i64,
    pub reply_count: i64,
    pub evaluation_enabled: bool,
    pub project_division_id: Option<i64>,
    pub project_division_name_snapshot: String,
    pub execution_division_id: Option<i64>,
    pub execution_division_name_snapshot: String,
    pub execution_group_id: Option<i64>,
    pub execution_group_name_snapshot: String,
    pub submitted_division_id: Option<i64>,
    pub submitted_division_name_snapshot: String,
    pub business_user_id: Option<i64>,
    pub business_username_snapshot: String,
    pub ownership_status: String,
    pub workload_recorded: bool,
    pub recorded_quantity: i64,
}

/// 创建请求
#[derive(Debug, Deserialize, Serialize)]
pub struct SampleInfoCreate {
    #[serde(default)]
    pub batch_no: String,
    #[serde(default)]
    pub user_name: String,
    #[serde(default)]
    pub lab_name: String,
    #[serde(default)]
    pub project_name: String,
    #[serde(default)]
    pub project_id: Option<i64>,
    #[serde(default)]
    pub group_id: Option<i64>,
    pub submitted_at: Option<String>,
    pub detection_date: Option<String>,
    #[serde(default)]
    pub main_components: String,
    pub detection_type: String,
    pub type_key: String,
    pub division_id: Option<i64>,
    #[serde(default = "default_quantity")]
    pub quantity: i64,
    pub notes: Option<String>,
    pub extra_fields: Option<serde_json::Value>,
}

/// 查询响应（含所有字段，去掉 deleted_at）
#[derive(Debug, Clone, Serialize)]
pub struct SampleInfoResponse {
    pub id: i64,
    pub business_no: String,
    pub display_seq: String,
    pub status: String,
    pub seq_no: i64,
    pub batch_no: String,
    pub user_name: String,
    pub lab_name: String,
    pub project_name: String,
    pub project_id: Option<i64>,
    pub submitted_at: String,
    pub detection_date: String,
    pub sampled_by: String,
    pub sampled_at: Option<String>,
    pub detected_by: String,
    pub main_components: String,
    pub detection_type: String,
    pub type_key: String,
    pub division_id: Option<i64>,
    pub quantity: i64,
    pub division_name: Option<String>,
    pub extra_fields: Option<serde_json::Value>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: Option<String>,
    pub deleted_at: Option<String>,
    pub group_id: Option<i64>,
    pub created_by_user_id: Option<i64>,
    pub return_reason: String,
    pub returned_by: String,
    pub returned_at: Option<String>,
    pub return_confirmed_by: String,
    pub return_confirmed_at: Option<String>,
    pub source_record_id: Option<i64>,
    pub source_business_no: Option<String>,
    pub voided_at: Option<String>,
    pub voided_by: String,
    pub void_reason: String,
    pub eval_status: String,
    pub eval_reason: String,
    pub evaluated_by: String,
    pub evaluated_at: Option<String>,
    pub eval_count: i64,
    pub reply_count: i64,
    pub evaluation_enabled: bool,
    pub project_division_id: Option<i64>,
    pub project_division_name_snapshot: String,
    pub execution_division_id: Option<i64>,
    pub execution_division_name_snapshot: String,
    pub execution_group_id: Option<i64>,
    pub execution_group_name_snapshot: String,
    pub submitted_division_id: Option<i64>,
    pub submitted_division_name_snapshot: String,
    pub business_user_id: Option<i64>,
    pub business_username_snapshot: String,
    pub ownership_status: String,
    pub workload_recorded: bool,
    pub recorded_quantity: i64,
}

impl From<SampleInfoRecord> for SampleInfoResponse {
    fn from(r: SampleInfoRecord) -> Self {
        SampleInfoResponse {
            id: r.id,
            business_no: r.business_no,
            display_seq: r.display_seq,
            status: r.status,
            seq_no: r.seq_no,
            batch_no: r.batch_no,
            user_name: r.user_name,
            lab_name: r.lab_name,
            project_name: r.project_name,
            project_id: r.project_id,
            submitted_at: r.submitted_at,
            detection_date: r.detection_date,
            sampled_by: r.sampled_by,
            sampled_at: r.sampled_at,
            detected_by: r.detected_by,
            main_components: r.main_components,
            detection_type: r.detection_type,
            type_key: r.type_key,
            division_id: r.division_id,
            quantity: r.quantity,
            division_name: r.division_name,
            extra_fields: r.extra_fields.and_then(|s| serde_json::from_str(&s).ok()),
            notes: r.notes,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
            group_id: r.group_id,
            created_by_user_id: r.created_by_user_id,
            return_reason: r.return_reason,
            returned_by: r.returned_by,
            returned_at: r.returned_at,
            return_confirmed_by: r.return_confirmed_by,
            return_confirmed_at: r.return_confirmed_at,
            source_record_id: r.source_record_id,
            source_business_no: r.source_business_no,
            voided_at: r.voided_at,
            voided_by: r.voided_by,
            void_reason: r.void_reason,
            eval_status: r.eval_status,
            eval_reason: r.eval_reason,
            evaluated_by: r.evaluated_by,
            evaluated_at: r.evaluated_at,
            eval_count: r.eval_count,
            reply_count: r.reply_count,
            evaluation_enabled: r.evaluation_enabled,
            project_division_id: r.project_division_id,
            project_division_name_snapshot: r.project_division_name_snapshot,
            execution_division_id: r.execution_division_id,
            execution_division_name_snapshot: r.execution_division_name_snapshot,
            execution_group_id: r.execution_group_id,
            execution_group_name_snapshot: r.execution_group_name_snapshot,
            submitted_division_id: r.submitted_division_id,
            submitted_division_name_snapshot: r.submitted_division_name_snapshot,
            business_user_id: r.business_user_id,
            business_username_snapshot: r.business_username_snapshot,
            ownership_status: r.ownership_status,
            workload_recorded: r.workload_recorded,
            recorded_quantity: r.recorded_quantity,
        }
    }
}

/// 更新请求
#[derive(Debug, Deserialize)]
pub struct SampleInfoUpdate {
    pub status: Option<String>,
    pub batch_no: Option<String>,
    pub user_name: Option<String>,
    pub lab_name: Option<String>,
    pub project_name: Option<String>,
    pub project_id: Option<i64>,
    pub group_id: Option<i64>,
    pub submitted_at: Option<String>,
    pub detection_date: Option<String>,
    pub main_components: Option<String>,
    pub division_id: Option<i64>,
    pub quantity: Option<i64>,
    pub notes: Option<String>,
    pub extra_fields: Option<serde_json::Value>,
}

/// 查询参数
#[derive(Debug, Clone, Default, Deserialize)]
pub struct SampleInfoQuery {
    pub record_id: Option<i64>,
    pub scope: Option<String>,
    pub detection_type: Option<String>,
    pub type_key: Option<String>,
    pub type_keys: Option<String>,
    pub status: Option<String>,
    pub eval_status: Option<String>,
    pub export_mode: Option<String>,
    pub user_name: Option<String>,
    pub lab_name: Option<String>,
    pub project_name: Option<String>,
    pub division_id: Option<i64>,
    /// submitted (default), execution or project. This is only a reporting
    /// dimension; server-side role scope remains the authorization boundary.
    pub ownership_basis: Option<String>,
    pub include_pending_ownership: Option<bool>,
    pub group_id: Option<i64>,
    pub created_by_user_id: Option<i64>,
    pub start: Option<String>,
    pub end: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    pub extra_fields: Option<String>,
    pub column_filters: Option<String>,
    pub keyword: Option<String>,
    pub include_deleted: Option<bool>,
    /// 当前页面的临时排序条件；不写入数据库，也不影响其他用户。
    #[serde(default)]
    pub sort_by: Option<String>,
    #[serde(default)]
    pub sort_dir: Option<String>,
    /// 服务端根据当前登录角色写入，绝不接受浏览器传入的数据范围。
    #[serde(default, skip_deserializing)]
    pub scope_filters: Vec<SampleInfoScopeFilter>,
}

#[derive(Debug, Deserialize)]
pub struct SampleInfoFilterQuery {
    #[serde(flatten)]
    pub query: SampleInfoQuery,
    pub field: String,
    pub search: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct SampleInfoFilterOption {
    pub value: String,
    pub label: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct SampleInfoFilterOptions {
    pub field: String,
    pub options: Vec<SampleInfoFilterOption>,
    pub total: i64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Default)]
pub struct SampleInfoScopeFilter {
    /// Server-controlled authorization basis, independent of reporting filters.
    pub execution_department: bool,
    pub division_ids: Vec<i64>,
    pub type_keys: Vec<String>,
    pub created_by_user_id: Option<i64>,
    pub business_user_id: Option<i64>,
}

impl SampleInfoScopeFilter {
    pub fn division_sql(&self, prefix: &str) -> String {
        if self.execution_department {
            format!("COALESCE({prefix}execution_division_id,{prefix}division_id)")
        } else {
            format!("{prefix}division_id")
        }
    }

    pub fn allows(
        &self,
        division_id: Option<i64>,
        execution_division_id: Option<i64>,
        type_key: &str,
        created_by_user_id: Option<i64>,
        business_user_id: Option<i64>,
    ) -> bool {
        if self.created_by_user_id.is_some() || self.business_user_id.is_some() {
            return self
                .created_by_user_id
                .is_some_and(|id| created_by_user_id == Some(id))
                || self
                    .business_user_id
                    .is_some_and(|id| business_user_id == Some(id));
        }
        let division = if self.execution_department {
            execution_division_id.or(division_id)
        } else {
            division_id
        };
        (self.division_ids.is_empty() || division.is_some_and(|id| self.division_ids.contains(&id)))
            && (self.type_keys.is_empty() || self.type_keys.iter().any(|key| key == type_key))
    }
}

fn default_quantity() -> i64 {
    1
}

/// 状态流转请求
#[derive(Debug, Deserialize)]
pub struct SampleInfoStatusUpdate {
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SampleInfoEvaluationAttachment {
    pub id: i64,
    pub evaluation_id: i64,
    pub record_id: i64,
    pub file_name: String,
    pub file_size: i64,
    pub mime_type: String,
    pub is_image: bool,
    pub uploaded_by: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SampleInfoEvaluation {
    pub id: i64,
    pub record_id: i64,
    pub entry_type: String,
    pub eval_result: String,
    pub content: String,
    pub author_name: String,
    pub author_user_id: Option<i64>,
    pub author_account: String,
    pub author_role: String,
    pub created_at: String,
    #[serde(default)]
    pub attachments: Vec<SampleInfoEvaluationAttachment>,
}

#[derive(Debug, Deserialize)]
pub struct SampleInfoEvaluationCreate {
    #[serde(default)]
    pub entry_type: String,
    #[serde(default)]
    pub eval_result: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub author_name: String,
    #[serde(default)]
    pub has_attachments: bool,
}

#[derive(Debug, Serialize)]
pub struct SampleInfoEvaluationListResponse {
    pub record: SampleInfoResponse,
    pub items: Vec<SampleInfoEvaluation>,
    pub can_evaluate: bool,
    pub can_reply: bool,
    pub quick_reasons: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::SampleInfoCreate;

    #[test]
    fn sample_info_queries_never_accept_browser_authorization_scopes() {
        let query: super::SampleInfoQuery = serde_json::from_value(serde_json::json!({
            "scope_filters": [{"division_ids": [999], "created_by_user_id": 1}],
            "column_filters": "{\"notes\":[\"注意事项\"]}",
            "keyword": "送样"
        }))
        .unwrap();
        assert!(query.scope_filters.is_empty());
        assert_eq!(query.keyword.as_deref(), Some("送样"));
        let candidate: super::SampleInfoFilterQuery = serde_json::from_value(serde_json::json!({
            "field": "notes", "scope_filters": [{"division_ids": [999]}]
        }))
        .unwrap();
        assert!(candidate.query.scope_filters.is_empty());
        assert_eq!(candidate.field, "notes");
    }

    #[test]
    fn hidden_configurable_fields_may_be_omitted() {
        let body: SampleInfoCreate = serde_json::from_value(serde_json::json!({
            "detection_type": "ICP",
            "type_key": "icp"
        }))
        .expect("hidden preset fields should use defaults");
        assert_eq!(body.main_components, "");
        assert_eq!(body.batch_no, "");
        assert_eq!(body.lab_name, "");
        assert_eq!(body.project_name, "");
        assert_eq!(body.quantity, 1);
    }
}
