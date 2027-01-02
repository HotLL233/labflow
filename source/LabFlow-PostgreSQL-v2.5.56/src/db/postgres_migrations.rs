use crate::error::Result;
use serde_json::{json, Value};

pub fn run(connection: &postgres_compat::Connection, initial_admin_password: &str) -> Result<()> {
    let initialized: bool = connection.query_row(
        "SELECT to_regclass('schema_migrations') IS NOT NULL",
        [],
        |row| row.get(0),
    )?;
    if !initialized {
        connection.execute_batch(include_str!("postgres_schema.sql"))?;
    }
    let sample_workload_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.4-sample-workload')",
        [],
        |row| row.get(0),
    )?;
    if !sample_workload_migrated {
        connection.execute_batch(include_str!("postgres_v2_3_4_sample_workload.sql"))?;
    }
    let seeded: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.0-beta.2-server-seed')",
        [],
        |row| row.get(0),
    )?;
    if !seeded {
        connection.execute_batch(include_str!("postgres_seed.sql"))?;
        connection.execute(
            "INSERT INTO schema_migrations(version) VALUES ('1.1.0-beta.2-server-seed') ON CONFLICT DO NOTHING",
            [],
        )?;
    }
    let sample_info_action_columns_v2_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.12-sample-info-action-columns')",
        [],
        |row| row.get(0),
    )?;
    if !sample_info_action_columns_v2_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_12_sample_info_action_columns.sql"
        ))?;
    }
    let sample_info_action_columns_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.5-sample-info-action-columns')",
        [],
        |row| row.get(0),
    )?;
    if !sample_info_action_columns_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_5_sample_info_action_columns.sql"
        ))?;
    }
    let notifications_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.0-beta.10-notifications')",
        [],
        |row| row.get(0),
    )?;
    if !notifications_migrated {
        connection.execute_batch(include_str!("postgres_notification_migration.sql"))?;
    }
    let form_config_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.1-form-config-and-rd-custom-fields')",
        [],
        |row| row.get(0),
    )?;
    if !form_config_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_1_migration.sql"))?;
    }
    let beta_15_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.5-beta.1-sample-rules-drafts')",
        [],
        |row| row.get(0),
    )?;
    if !beta_15_migrated {
        connection.execute_batch(include_str!("postgres_v115_beta1_migration.sql"))?;
    }
    let draft_attachments_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.5-beta.1-draft-attachments')",
        [],
        |row| row.get(0),
    )?;
    if !draft_attachments_migrated {
        connection.execute_batch(include_str!(
            "postgres_v115_beta1_draft_attachments_migration.sql"
        ))?;
    }
    let beta_2_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.5-beta.2-notification-display-and-record-columns')",
        [],
        |row| row.get(0),
    )?;
    if !beta_2_migrated {
        connection.execute_batch(include_str!("postgres_v115_beta2_migration.sql"))?;
        migrate_legacy_notification_templates(connection)?;
        ensure_notification_fields(connection)?;
    }
    let beta_3_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.5-beta.3-portal-visibility-common-methods')",
        [],
        |row| row.get(0),
    )?;
    if !beta_3_migrated {
        connection.execute_batch(include_str!("postgres_v115_beta3_migration.sql"))?;
    }
    let beta_6_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.5-beta.6-sample-type-fields-and-notifications')",
        [],
        |row| row.get(0),
    )?;
    if !beta_6_migrated {
        connection.execute_batch(include_str!("postgres_v115_beta6_migration.sql"))?;
    }
    let beta_7_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.5-beta.7-method-code-index-compatibility')",
        [],
        |row| row.get(0),
    )?;
    if !beta_7_migrated {
        connection.execute_batch(include_str!("postgres_v115_beta7_migration.sql"))?;
    }
    let beta_8_return_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.5-beta.8-rd-return-workflow')",
        [],
        |row| row.get(0),
    )?;
    if !beta_8_return_migrated {
        connection.execute_batch(include_str!("postgres_v115_beta8_rd_return_migration.sql"))?;
    }
    let final_rd_workflow_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.5-final-rd-sender-and-return-workflow')",
        [],
        |row| row.get(0),
    )?;
    if !final_rd_workflow_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_5_final_rd_workflow.sql"))?;
    }
    let notification_dedup_title_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-beta.1-notification-dedup-and-title')",
        [],
        |row| row.get(0),
    )?;
    if !notification_dedup_title_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_6_notification_dedup_title.sql"))?;
    }
    let beta_2_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-beta.2-public-account-rd-permissions-sessions')",
        [],
        |row| row.get(0),
    )?;
    if !beta_2_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_6_beta2_roles_sessions.sql"))?;
    }
    let beta_2_completion_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-beta.2-public-account-workflow-completion')",
        [],
        |row| row.get(0),
    )?;
    if !beta_2_completion_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_beta2_workflow_completion.sql"
        ))?;
    }
    let beta_4_rd_columns_void_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-beta.4-rd-columns-and-return-void')",
        [],
        |row| row.get(0),
    )?;
    if !beta_4_rd_columns_void_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_6_beta4_rd_columns_void.sql"))?;
    }
    let beta_6_role_scopes_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-beta.6-role-scopes-notification-multi-groups')",
        [],
        |row| row.get(0),
    )?;
    if !beta_6_role_scopes_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_beta6_role_scopes_notification_groups.sql"
        ))?;
    }
    let beta_7_notification_targets_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-beta.7-notification-targets')",
        [],
        |row| row.get(0),
    )?;
    if !beta_7_notification_targets_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_beta7_notification_targets.sql"
        ))?;
    }
    let beta_10_option_details_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-beta.10-rd-option-detail-rules')",
        [],
        |row| row.get(0),
    )?;
    if !beta_10_option_details_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_beta10_option_detail_rules.sql"
        ))?;
    }
    let hotfix_4_user_affiliations_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.4-user-multi-affiliations')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_4_user_affiliations_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_hotfix4_user_affiliations.sql"
        ))?;
    }
    let hotfix_6_work_scopes_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.6-work-division-scopes')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_6_work_scopes_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_6_hotfix6_work_scopes.sql"))?;
    }
    let hotfix_6_common_method_scopes_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.6-common-method-division-scopes')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_6_common_method_scopes_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_hotfix6_common_method_scopes.sql"
        ))?;
    }
    let hotfix_8_trash_active_index_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.8-trash-active-index')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_8_trash_active_index_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_hotfix8_trash_active_index.sql"
        ))?;
    }
    let hotfix_9_rd_rejection_notifications_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.9-rd-rejection-group-notifications')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_9_rd_rejection_notifications_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_hotfix9_rd_rejection_notifications.sql"
        ))?;
    }
    let hotfix_14_sample_sequence_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.14-sample-info-sequence')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_14_sample_sequence_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_6_hotfix14_sample_sequence.sql"))?;
        connection.execute(
            "INSERT INTO schema_migrations(version) VALUES ('1.1.6-hotfix.14-sample-info-sequence') ON CONFLICT DO NOTHING",
            [],
        )?;
    }
    let hotfix_16_rd_resubmission_notifications_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.16-rd-resubmission-notifications')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_16_rd_resubmission_notifications_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_hotfix16_rd_resubmission_notifications.sql"
        ))?;
    }
    let hotfix_18_sheet1_type_columns_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.18-sheet1-type-columns')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_18_sheet1_type_columns_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_hotfix18_sheet1_type_columns.sql"
        ))?;
    }
    let hotfix_19_analysis_public_account_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.19-analysis-public-account')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_19_analysis_public_account_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_hotfix19_analysis_public_account.sql"
        ))?;
    }
    let hotfix_20_rd_sample_withdraw_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.6-hotfix.20-rd-sample-withdraw')",
        [],
        |row| row.get(0),
    )?;
    if !hotfix_20_rd_sample_withdraw_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_6_hotfix20_rd_sample_withdraw.sql"
        ))?;
    }
    let beta_1_sample_info_return_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.7-beta.1-sample-info-return-workflow')",
        [],
        |row| row.get(0),
    )?;
    if !beta_1_sample_info_return_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_7_beta1_sample_info_return.sql"))?;
    }
    let beta_2_return_visibility_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.7-beta.2-sample-info-return-visibility')",
        [],
        |row| row.get(0),
    )?;
    if !beta_2_return_visibility_migrated {
        connection.execute_batch(include_str!("postgres_v1_1_7_beta2_return_visibility.sql"))?;
    }
    let beta_3_dynamic_return_edit_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.7-beta.3-dynamic-return-edit')",
        [],
        |row| row.get(0),
    )?;
    if !beta_3_dynamic_return_edit_migrated {
        connection.execute(
            "INSERT INTO schema_migrations(version) VALUES ('1.1.7-beta.3-dynamic-return-edit') ON CONFLICT DO NOTHING",
            [],
        )?;
    }
    let beta_5_analysis_public_account_cards_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.7-beta.5-analysis-public-account-cards')",
        [],
        |row| row.get(0),
    )?;
    if !beta_5_analysis_public_account_cards_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_7_beta5_analysis_public_account_cards.sql"
        ))?;
    }
    let beta_5_analysis_public_account_home_cards_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.7-beta.5-analysis-public-account-home-cards')",
        [],
        |row| row.get(0),
    )?;
    if !beta_5_analysis_public_account_home_cards_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_7_beta5_analysis_public_account_home_cards.sql"
        ))?;
    }
    let beta_6_analysis_public_account_business_scope_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.7-beta.6-analysis-public-account-business-scope')",
        [],
        |row| row.get(0),
    )?;
    if !beta_6_analysis_public_account_business_scope_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_7_beta6_analysis_public_account_business_scope.sql"
        ))?;
    }
    let beta_8_sample_info_return_permissions_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.1.7-beta.8-sample-info-return-permissions')",
        [],
        |row| row.get(0),
    )?;
    if !beta_8_sample_info_return_permissions_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_1_7_beta8_sample_info_return_permissions.sql"
        ))?;
    }
    let alpha_1_role_templates_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.1-role-templates')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_1_role_templates_migrated {
        connection.execute_batch(include_str!("postgres_v1_2_0_alpha1_role_templates.sql"))?;
    }
    let alpha_2_user_departments_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.2-user-primary-and-business-departments')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_2_user_departments_migrated {
        connection.execute_batch(include_str!("postgres_v1_2_0_alpha2_user_departments.sql"))?;
    }
    let alpha_3_record_ownership_snapshots_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.3-record-ownership-snapshots')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_3_record_ownership_snapshots_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha3_record_ownership_snapshots.sql"
        ))?;
    }
    let alpha_4_organization_governance_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.4-organization-governance')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_4_organization_governance_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha4_organization_governance.sql"
        ))?;
    }
    let alpha_4_department_role_assignment_sources_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.4-department-role-assignment-sources')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_4_department_role_assignment_sources_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha4_department_role_assignment_sources.sql"
        ))?;
    }
    let alpha_5_analysis_export_dimensions_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.5-analysis-export-dimensions')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_5_analysis_export_dimensions_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha5_analysis_export_dimensions.sql"
        ))?;
    }
    let alpha_6_scoped_workload_export_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.6-scoped-workload-export')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_6_scoped_workload_export_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha6_scoped_workload_export.sql"
        ))?;
    }
    let alpha_7_ownership_confirmation_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.7-ownership-confirmation-snapshots')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_7_ownership_confirmation_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha7_ownership_confirmation.sql"
        ))?;
    }
    let alpha_8_strict_role_scopes_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.8-strict-role-data-scopes')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_8_strict_role_scopes_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha8_strict_role_scopes.sql"
        ))?;
    }
    let alpha_10_known_fixes_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.10-known-fixes')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_10_known_fixes_migrated {
        connection.execute_batch(include_str!("postgres_v1_2_0_alpha10_known_fixes.sql"))?;
    }
    let alpha_10_method_type_fix_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.10-method-type-single')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_10_method_type_fix_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha10_method_type_single.sql"
        ))?;
    }
    let alpha_11_login_persistence_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.11-login-persistence')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_11_login_persistence_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha11_login_persistence.sql"
        ))?;
    }
    let alpha_12_sending_analysis_permissions_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.2.0-alpha.12-sending-analysis-permissions')",
        [],
        |row| row.get(0),
    )?;
    if !alpha_12_sending_analysis_permissions_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_2_0_alpha12_sending_analysis_permissions.sql"
        ))?;
    }
    let v2_3_6_workload_permissions_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.6-workload-permissions-and-action-form')",
        [],
        |row| row.get(0),
    )?;
    if !v2_3_6_workload_permissions_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_6_workload_permissions_and_action_form.sql"
        ))?;
    }
    let v2_3_7_workload_permission_repair_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.7-workload-permission-whitelist-and-role-repair')",
        [],
        |row| row.get(0),
    )?;
    if !v2_3_7_workload_permission_repair_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_7_workload_permission_whitelist_and_role_repair.sql"
        ))?;
    }
    let v2_3_8_sample_workload_operator_ownership_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.8-sample-workload-operator-ownership')",
        [],
        |row| row.get(0),
    )?;
    if !v2_3_8_sample_workload_operator_ownership_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_8_sample_workload_operator_ownership.sql"
        ))?;
    }
    let personnel_feedback_notification_target_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='1.3.2-personnel-feedback-notification-target')",
        [],
        |row| row.get(0),
    )?;
    if !personnel_feedback_notification_target_migrated {
        connection.execute_batch(include_str!(
            "postgres_v1_3_2_personnel_feedback_notification_target.sql"
        ))?;
    }
    let personnel_feedback_rejection_notification_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.1.0-personnel-feedback-rejection-notification')",
        [],
        |row| row.get(0),
    )?;
    if !personnel_feedback_rejection_notification_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_1_0_personnel_feedback_rejection_notification.sql"
        ))?;
    }
    let help_tutorial_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.2.0-help-tutorial')",
        [],
        |row| row.get(0),
    )?;
    if !help_tutorial_migrated {
        connection.execute_batch(include_str!("postgres_v2_2_0_help_tutorial.sql"))?;
    }
    let sample_info_editor_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.2.4-sample-info-editor')",
        [],
        |row| row.get(0),
    )?;
    if !sample_info_editor_migrated {
        connection.execute_batch(include_str!("postgres_v2_2_4_sample_info_editor.sql"))?;
    }
    let v2_2_8_performance_indexes_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.2.8-performance-indexes')",
        [],
        |row| row.get(0),
    )?;
    if !v2_2_8_performance_indexes_migrated {
        connection.execute_batch(include_str!("postgres_v2_2_8_performance_indexes.sql"))?;
    }
    let v2_2_11_export_template_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.2.11-workload-export-template')",
        [],
        |row| row.get(0),
    )?;
    if !v2_2_11_export_template_migrated {
        migrate_v2_2_11_export_template(connection)?;
    }
    // A previous 2.2.11 build could already have recorded the migration marker
    // before the runtime writer/template alignment was complete.  Run the
    // corrective pass under a separate marker so upgraded databases are fixed
    // without touching the 2.2.10 baseline or administrator custom templates.
    let v2_2_11_export_template_v2_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.2.11-workload-export-template-v2')",
        [],
        |row| row.get(0),
    )?;
    if !v2_2_11_export_template_v2_migrated {
        migrate_v2_2_11_export_template_v2(connection)?;
    }
    let v2_2_12_workload_export_template_locked: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.2.12-workload-export-template-lock')",
        [],
        |row| row.get(0),
    )?;
    if !v2_2_12_workload_export_template_locked {
        migrate_v2_2_12_workload_export_template_lock(connection)?;
    }
    let v2_2_16_detection_type_visibility_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.2.16-detection-type-visibility')",
        [],
        |row| row.get(0),
    )?;
    if !v2_2_16_detection_type_visibility_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_2_16_detection_type_visibility.sql"
        ))?;
    }
    let v2_2_17_auxiliary_work_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.2.17-auxiliary-work')",
        [],
        |row| row.get(0),
    )?;
    if !v2_2_17_auxiliary_work_migrated {
        connection.execute_batch(include_str!("postgres_v2_2_17_auxiliary_work.sql"))?;
        connection.execute("INSERT INTO schema_migrations(version) VALUES('2.2.17-auxiliary-work') ON CONFLICT DO NOTHING", [])?;
    }
    let auxiliary_department_snapshot_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.44-auxiliary-department-snapshot')",
        [],
        |row| row.get(0),
    )?;
    if !auxiliary_department_snapshot_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_44_auxiliary_department_snapshot.sql"
        ))?;
    }
    let workload_classification_snapshots_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.48-workload-classification-snapshots')",
        [],
        |row| row.get(0),
    )?;
    if !workload_classification_snapshots_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_48_workload_classification_snapshots.sql"
        ))?;
    }
    let sample_workload_targets_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.53-sample-workload-targets')",
        [],
        |row| row.get(0),
    )?;
    if !sample_workload_targets_migrated {
        connection.execute_batch(include_str!("postgres_v2_3_53_sample_workload_targets.sql"))?;
    }
    let v2_3_18_sample_workload_quantity_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.18-sample-workload-quantity')",
        [],
        |row| row.get(0),
    )?;
    if !v2_3_18_sample_workload_quantity_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_18_sample_workload_quantity.sql"
        ))?;
    }
    let v2_3_20_column_width_mode_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.20-column-width-mode')",
        [],
        |row| row.get(0),
    )?;
    if !v2_3_20_column_width_mode_migrated {
        connection.execute_batch(include_str!("postgres_v2_3_20_column_width_mode.sql"))?;
    }
    // 早期本地构建可能已写入 2.3.25 标记，却尚未添加样品信息字段。
    // SQL 使用 IF NOT EXISTS，每次启动都可安全补齐这四列。
    connection.execute_batch(include_str!(
        "postgres_v2_3_25_record_column_display_mode.sql"
    ))?;
    let persistent_permissions: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.4.13-persistent-role-permissions')", [], |row| row.get(0),
    )?;
    if !persistent_permissions {
        let tx = connection.unchecked_transaction()?;
        // Seed only a fresh installation; upgrades preserve both grants and revocations.
        if !initialized {
            tx.execute("INSERT INTO role_permissions(role_id,permission_key) SELECT id,'manage:notifications' FROM roles WHERE system_key IN ('system_admin','analysis_leader') ON CONFLICT DO NOTHING", [])?;
        }
        tx.execute("INSERT INTO schema_migrations(version) VALUES('2.4.13-persistent-role-permissions') ON CONFLICT DO NOTHING", [])?;
        tx.commit()?;
    }
    let v2_3_38_personnel_feedback_template_permissions_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.38-personnel-feedback-template-permissions')",
        [],
        |row| row.get(0),
    )?;
    if !v2_3_38_personnel_feedback_template_permissions_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_38_personnel_feedback_template_permissions.sql"
        ))?;
    }
    let v2_3_45_work_lab_rd_records_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.45-work-lab-rd-records')",
        [],
        |row| row.get(0),
    )?;
    if !v2_3_45_work_lab_rd_records_migrated {
        // execute_batch splits on semicolons, including those in function bodies.
        connection.execute(
            "CREATE OR REPLACE FUNCTION labflow_rd_timestamp_or_null(input TEXT)
             RETURNS TIMESTAMP LANGUAGE plpgsql STABLE AS
             'BEGIN
              IF input !~ ''^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?)?$'' THEN
                RETURN NULL;
              END IF;
              RETURN CAST(input AS timestamp);
              EXCEPTION WHEN data_exception THEN RETURN NULL; END;'",
            [],
        )?;
        connection.execute_batch(include_str!("postgres_v2_3_45_work_lab_rd_records.sql"))?;
    }
    let rd_column_filters_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.46-rd-column-filters')",
        [],
        |row| row.get(0),
    )?;
    if !rd_column_filters_migrated {
        connection.execute(include_str!("postgres_v2_3_46_rd_column_filters.sql"), [])?;
        connection.execute("INSERT INTO schema_migrations(version) VALUES ('2.3.46-rd-column-filters') ON CONFLICT DO NOTHING", [])?;
    }
    let personnel_workflow_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.61-personnel-workflow')",
        [],
        |row| row.get(0),
    )?;
    if !personnel_workflow_migrated {
        connection.execute_batch(include_str!("postgres_v2_3_61_personnel_workflow.sql"))?;
    }
    let auxiliary_maintenance_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.68-auxiliary-maintenance')",
        [],
        |row| row.get(0),
    )?;
    if !auxiliary_maintenance_migrated {
        connection.execute_batch(include_str!("postgres_v2_3_68_auxiliary_maintenance.sql"))?;
    }
    let auxiliary_areas_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.70-auxiliary-areas')",
        [],
        |row| row.get(0),
    )?;
    if !auxiliary_areas_migrated {
        connection.execute_batch(include_str!("postgres_v2_3_70_auxiliary_areas.sql"))?;
    }
    let independent_auxiliary_areas_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.71-independent-auxiliary-areas')",
        [],
        |row| row.get(0),
    )?;
    if !independent_auxiliary_areas_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!(
            "postgres_v2_3_71_independent_auxiliary_areas.sql"
        ))?;
        tx.commit()?;
    }
    let auxiliary_item_ids_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.73-auxiliary-item-ids')",
        [],
        |row| row.get(0),
    )?;
    if !auxiliary_item_ids_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_3_73_auxiliary_item_ids.sql"))?;
        tx.commit()?;
    }
    let legacy_auxiliary_links_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.77-legacy-auxiliary-links')",
        [],
        |row| row.get(0),
    )?;
    if !legacy_auxiliary_links_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute(include_str!("postgres_v2_3_77_try_jsonb.sql"), [])?;
        tx.execute(include_str!("postgres_v2_3_77_try_timestamptz.sql"), [])?;
        tx.execute_batch(include_str!("postgres_v2_3_77_legacy_auxiliary_links.sql"))?;
        tx.commit()?;
    }
    let dingtalk_mentions_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.78-dingtalk-mentions')",
        [],
        |row| row.get(0),
    )?;
    if !dingtalk_mentions_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_3_78_dingtalk_mentions.sql"))?;
        tx.commit()?;
    }
    let web_brand_defaults_restored: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.4.1-restore-web-brand-defaults')",
        [],
        |row| row.get(0),
    )?;
    if !web_brand_defaults_restored {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!(
            "postgres_v2_4_1_restore_web_brand_defaults.sql"
        ))?;
        tx.commit()?;
    }
    let workload_timestamp_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.4.2-workload-timestamp-precision')",
        [],
        |row| row.get(0),
    )?;
    if !workload_timestamp_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute(include_str!("postgres_v2_4_2_workload_timestamp.sql"), [])?;
        tx.execute(
            "INSERT INTO schema_migrations(version) VALUES ('2.4.2-workload-timestamp-precision') ON CONFLICT DO NOTHING",
            [],
        )?;
        tx.commit()?;
    }
    let notification_integrity_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.4.3-notification-integrity')",
        [],
        |row| row.get(0),
    )?;
    if !notification_integrity_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_4_3_notification_integrity.sql"))?;
        tx.commit()?;
    }
    let method_ids_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.70-stable-method-ids')",
        [],
        |row| row.get(0),
    )?;
    if !method_ids_migrated {
        connection.execute_batch(include_str!("postgres_v2_3_70_stable_method_ids.sql"))?;
    }
    let sample_notification_read_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.70-sample-notification-read')",
        [],
        |row| row.get(0),
    )?;
    if !sample_notification_read_migrated {
        connection.execute_batch(include_str!(
            "postgres_v2_3_70_sample_notification_read.sql"
        ))?;
    }
    let manual_submitter_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.4.13-manual-sample-submitter')",
        [],
        |row| row.get(0),
    )?;
    if !manual_submitter_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_4_13_manual_sample_submitter.sql"))?;
        tx.commit()?;
    }
    let role_purpose_templates_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.4.14-role-purpose-templates')",
        [], |row| row.get(0),
    )?;
    if !role_purpose_templates_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_4_14_role_purpose_templates.sql"))?;
        tx.commit()?;
    }
    let sample_submissions_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.3-sample-submissions')",
        [],
        |row| row.get(0),
    )?;
    if !sample_submissions_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_3_sample_submissions.sql"))?;
        tx.commit()?;
    }
    let step_workload_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.6-step-workload')",
        [],
        |row| row.get(0),
    )?;
    if !step_workload_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_6_step_workload.sql"))?;
        tx.commit()?;
    }
    let detection_quantity_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.9-detection-quantity')",
        [],
        |row| row.get(0),
    )?;
    if !detection_quantity_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_9_detection_quantity.sql"))?;
        tx.commit()?;
    }
    let workload_api_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.10-workload-api')",
        [],
        |row| row.get(0),
    )?;
    if !workload_api_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_10_workload_api.sql"))?;
        tx.commit()?;
    }
    let oidc_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.12-oidc-pilot')",
        [],
        |row| row.get(0),
    )?;
    if !oidc_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_12_oidc_pilot.sql"))?;
        tx.commit()?;
    }
    let billing_snapshots_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.14-billing-snapshots')",
        [],
        |row| row.get(0),
    )?;
    if !billing_snapshots_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute(include_str!("postgres_v2_5_14_billing_capture.sql"), [])?;
        tx.execute_batch(include_str!("postgres_v2_5_14_billing_snapshots.sql"))?;
        tx.commit()?;
    }
    let group_billing_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.18-group-billing')",
        [],
        |row| row.get(0),
    )?;
    if !group_billing_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_18_group_billing.sql"))?;
        tx.commit()?;
    }
    let step_treatments_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.19-step-treatments')",
        [],
        |row| row.get(0),
    )?;
    if !step_treatments_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_19_step_treatments.sql"))?;
        tx.commit()?;
    }
    let employee_no_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.20-employee-no')",
        [],
        |row| row.get(0),
    )?;
    if !employee_no_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_20_employee_no.sql"))?;
        tx.commit()?;
    }
    let employee_no_requests_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.21-employee-no-requests')",
        [],
        |row| row.get(0),
    )?;
    if !employee_no_requests_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_21_employee_no_requests.sql"))?;
        tx.commit()?;
    }
    let duration_capacity_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.42-method-duration-capacity')",
        [],
        |row| row.get(0),
    )?;
    if !duration_capacity_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!(
            "postgres_v2_5_42_method_duration_and_capacity.sql"
        ))?;
        tx.commit()?;
    }
    let perf_v2_5_48_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.48-performance-architecture')",
        [],
        |row| row.get(0),
    )?;
    if !perf_v2_5_48_migrated {
        let tx = connection.unchecked_transaction()?;
        crate::db::postgres_v2_5_48_performance::run(&tx)?;
        tx.commit()?;
        let _ = connection.execute_batch(
            "ANALYZE work_records; ANALYZE rd_work_records; ANALYZE sample_info_records; ANALYZE step_detections; ANALYZE step_work_entries;",
        );
    }
    let tour_v2_5_50_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.50-tour-system')",
        [],
        |row| row.get(0),
    )?;
    if !tour_v2_5_50_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_50_tour.sql"))?;
        tx.commit()?;
    }
    let v2_5_54_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.54-user-styles-void-trace')",
        [],
        |row| row.get(0),
    )?;
    if !v2_5_54_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_54_user_styles_void_trace.sql"))?;
        tx.commit()?;
    }
    let v2_5_54_seq_eval_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.54-seq-eval')",
        [],
        |row| row.get(0),
    )?;
    if !v2_5_54_seq_eval_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_54_seq_eval.sql"))?;
        // Execute dollar-quoted trigger function via single statement (execute_batch splits on semicolons)
        tx.execute(
            "CREATE OR REPLACE FUNCTION labflow_trg_sample_info_perf_before()
             RETURNS TRIGGER LANGUAGE plpgsql AS $$
             BEGIN
                 IF TG_OP = 'INSERT' OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
                     NEW.submitted_at_ts := labflow_rd_timestamp_or_null(NEW.submitted_at);
                 END IF;
                 IF TG_OP = 'INSERT' OR NEW.extra_fields IS DISTINCT FROM OLD.extra_fields THEN
                     NEW.extra_fields_jsonb := labflow_try_jsonb(NEW.extra_fields);
                 END IF;
                 NEW.search_text := lower(CONCAT_WS(' ',
                     NEW.business_no, NEW.display_seq, CAST(NEW.seq_no AS TEXT), NEW.batch_no, NEW.user_name,
                     NEW.lab_name, NEW.project_name, NEW.submitted_at, NEW.detection_date, NEW.sampled_by,
                     NEW.detected_by, NEW.main_components, NEW.detection_type, NEW.type_key, NEW.notes,
                     NEW.return_reason, NEW.eval_reason, NEW.evaluated_by, NEW.extra_fields
                 ));
                 RETURN NEW;
             END;
             $$",
            [],
        )?;
        tx.execute(
            "DROP TRIGGER IF EXISTS trg_sample_info_perf_before ON sample_info_records",
            [],
        )?;
        tx.execute(
            "CREATE TRIGGER trg_sample_info_perf_before
             BEFORE INSERT OR UPDATE OF business_no, display_seq, seq_no, batch_no, user_name, lab_name, project_name, submitted_at, detection_date, sampled_by, detected_by, main_components, detection_type, type_key, notes, return_reason, eval_reason, evaluated_by, extra_fields
             ON sample_info_records
             FOR EACH ROW EXECUTE FUNCTION labflow_trg_sample_info_perf_before()",
            [],
        )?;
        tx.execute(
            "UPDATE sample_info_records
                SET search_text = lower(CONCAT_WS(' ',
                    business_no, display_seq, CAST(seq_no AS TEXT), batch_no, user_name,
                    lab_name, project_name, submitted_at, detection_date, sampled_by,
                    detected_by, main_components, detection_type, type_key, notes,
                    return_reason, eval_reason, evaluated_by, extra_fields
                ))
              WHERE display_seq <> ''",
            [],
        )?;
        tx.commit()?;
    }
    let v2_5_54_eval_media_migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.5.54-eval-media-presets')",
        [],
        |row| row.get(0),
    )?;
    if !v2_5_54_eval_media_migrated {
        let tx = connection.unchecked_transaction()?;
        tx.execute_batch(include_str!("postgres_v2_5_54_eval_media_presets.sql"))?;
        tx.commit()?;
    }
    if !initialized {
        let password_hash = bcrypt::hash(initial_admin_password, bcrypt::DEFAULT_COST)
            .map_err(|error| crate::error::AppError::Internal(error.to_string()))?;
        connection.execute(
            "UPDATE users SET password=?1, updated_at=datetime('now','localtime') WHERE username='admin'",
            postgres_compat::params![password_hash],
        )?;
    }
    Ok(())
}

/// Upgrade the shipped workload export template while preserving administrator customisations.
/// Older installs used the generic "人员汇总表" sheet definition, which caused the runtime
/// writer's personnel/workload layout to be overwritten on every export.
fn migrate_v2_2_11_export_template(connection: &postgres_compat::Connection) -> Result<()> {
    let raw = connection
        .query_row(
            "SELECT value FROM system_settings WHERE key='export_template_workload'",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok();
    if let Some(raw) = raw {
        if let Ok(mut config) = serde_json::from_str::<Value>(&raw) {
            if let Some(sheets) = config.get_mut("sheets").and_then(Value::as_object_mut) {
                if let Some(sheet6) = sheets.get_mut("sheet6").and_then(Value::as_object_mut) {
                    let old_title = sheet6
                        .get("title")
                        .and_then(Value::as_str)
                        .map(|title| title == "人员汇总表")
                        .unwrap_or(false);
                    if old_title {
                        sheet6.insert("title".into(), Value::String("人员工作量汇总".into()));
                    }
                    let legacy_columns = sheet6
                        .get("columns")
                        .and_then(Value::as_object)
                        .map(|columns| {
                            columns.len() == 4
                                && columns.contains_key("user_name")
                                && columns.contains_key("quantity")
                                && columns.contains_key("count")
                                && columns.contains_key("instruments")
                        })
                        .unwrap_or(false);
                    if legacy_columns {
                        sheet6.insert(
                            "columns".into(),
                            serde_json::json!({
                                "user_name":{"label":"项目","width":14},
                                "instrument":{"label":"仪器","width":24},
                                "method_type":{"label":"类型","width":16},
                                "method":{"label":"方法","width":30},
                                "coefficient":{"label":"系数","width":10},
                                "quantity":{"label":"数量","width":10},
                                "workload":{"label":"工作量明细","width":16},
                                "total_workload":{"label":"人员工作量汇总","width":18}
                            }),
                        );
                    }
                }
                sheets.entry("sheet12").or_insert_with(|| {
                    serde_json::json!({
                        "id":"sheet12",
                        "title":"辅助工作明细汇总",
                        "color":"#FF9800",
                        "enabled":true,
                        "columns":{
                            "user_name":{"label":"项目","width":14},
                            "auxiliary_method":{"label":"辅助工作名称","width":28},
                            "coefficient":{"label":"系数","width":10},
                            "quantity":{"label":"数量","width":10},
                            "workload":{"label":"明细工作量","width":16},
                            "total_workload":{"label":"辅助工作量汇总","width":18}
                        }
                    })
                });
            }
            connection.execute(
                "UPDATE system_settings SET value=?1,updated_at=to_char(CURRENT_TIMESTAMP,'YYYY-MM-DD HH24:MI:SS') WHERE key='export_template_workload'",
                postgres_compat::params![config.to_string()],
            )?;
        }
    }
    connection.execute(
        "INSERT INTO schema_migrations(version) VALUES ('2.2.11-workload-export-template') ON CONFLICT DO NOTHING",
        [],
    )?;
    Ok(())
}

/// Corrective export-template pass for databases upgraded by the first 2.2.11
/// package.  The old package could leave Sheet 6 as the four-column
/// “人员汇总表”; that configuration overrides the writer and produces the
/// legacy export seen by users.
fn migrate_v2_2_11_export_template_v2(connection: &postgres_compat::Connection) -> Result<()> {
    let raw = connection
        .query_row(
            "SELECT value FROM system_settings WHERE key='export_template_workload'",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok();
    if let Some(raw) = raw {
        if let Ok(mut config) = serde_json::from_str::<Value>(&raw) {
            if let Some(sheets) = config.get_mut("sheets").and_then(Value::as_object_mut) {
                if let Some(sheet6) = sheets.get_mut("sheet6").and_then(Value::as_object_mut) {
                    let legacy = sheet6
                        .get("columns")
                        .and_then(Value::as_object)
                        .map(|columns| {
                            columns.contains_key("count") || columns.contains_key("instruments")
                        })
                        .unwrap_or(true);
                    if legacy || sheet6.get("title").and_then(Value::as_str) == Some("人员汇总表")
                    {
                        sheet6.insert("title".into(), Value::String("人员工作量汇总".into()));
                        sheet6.insert(
                            "columns".into(),
                            serde_json::json!({
                                "user_name": {"label":"项目","width":14},
                                "instrument": {"label":"仪器","width":24},
                                "method_type": {"label":"类型","width":16},
                                "method": {"label":"方法","width":30},
                                "coefficient": {"label":"系数","width":10},
                                "quantity": {"label":"数量","width":10},
                                "workload": {"label":"工作量明细","width":16},
                                "total_workload": {"label":"人员工作量汇总","width":18}
                            }),
                        );
                    }
                }
                sheets.entry("sheet12").or_insert_with(|| {
                    serde_json::json!({
                        "id":"sheet12", "title":"辅助工作明细汇总",
                        "color":"#FF9800", "enabled":true,
                        "columns": {
                            "user_name": {"label":"项目","width":14},
                            "auxiliary_method": {"label":"辅助工作名称","width":28},
                            "coefficient": {"label":"系数","width":10},
                            "quantity": {"label":"数量","width":10},
                            "workload": {"label":"明细工作量","width":16},
                            "total_workload": {"label":"辅助工作量汇总","width":18}
                        }
                    })
                });
                sheets.entry("sheet13").or_insert_with(|| {
                    serde_json::json!({
                        "id":"sheet13", "title":"人员工作量汇总",
                        "color":"#3F51B5", "enabled":true,
                        "columns": {
                            "user_name": {"label":"检测人","width":16},
                            "total_workload": {"label":"总工作量","width":14},
                            "method_type": {"label":"检测类型","width":18},
                            "coefficient": {"label":"系数","width":10},
                            "quantity": {"label":"数量","width":10},
                            "workload": {"label":"工作量","width":14}
                        }
                    })
                });
            }
            connection.execute(
                "UPDATE system_settings SET value=?1,updated_at=to_char(CURRENT_TIMESTAMP,'YYYY-MM-DD HH24:MI:SS') WHERE key='export_template_workload'",
                postgres_compat::params![config.to_string()],
            )?;
        }
    }
    connection.execute(
        "INSERT INTO schema_migrations(version) VALUES ('2.2.11-workload-export-template-v2') ON CONFLICT DO NOTHING",
        [],
    )?;
    Ok(())
}

/// Normalize the three workload sheets on every upgraded database. Their
/// physical schemas are owned by the export writer; old template columns and
/// labels must not be able to reintroduce the legacy layout.
fn migrate_v2_2_12_workload_export_template_lock(
    connection: &postgres_compat::Connection,
) -> Result<()> {
    let raw = connection
        .query_row(
            "SELECT value FROM system_settings WHERE key='export_template_workload'",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok();
    if let Some(raw) = raw {
        if let Ok(mut config) = serde_json::from_str::<Value>(&raw) {
            if let Some(sheets) = config.get_mut("sheets").and_then(Value::as_object_mut) {
                let definitions = [
                    (
                        "sheet6",
                        "人员工作量明细",
                        "#00BCD4",
                        serde_json::json!({
                            "user_name": {"label":"项目","width":14},
                            "instrument": {"label":"仪器","width":24},
                            "method_type": {"label":"类型","width":16},
                            "method": {"label":"方法","width":30},
                            "coefficient": {"label":"系数","width":10},
                            "quantity": {"label":"数量","width":10},
                            "workload": {"label":"工作量明细","width":16},
                            "total_workload": {"label":"人员工作量汇总","width":18}
                        }),
                    ),
                    (
                        "sheet12",
                        "辅助工作明细汇总",
                        "#FF9800",
                        serde_json::json!({
                            "user_name": {"label":"项目","width":14},
                            "auxiliary_method": {"label":"辅助工作名称","width":28},
                            "coefficient": {"label":"系数","width":10},
                            "quantity": {"label":"数量","width":10},
                            "workload": {"label":"明细工作量","width":16},
                            "total_workload": {"label":"辅助工作量汇总","width":18}
                        }),
                    ),
                    (
                        "sheet13",
                        "人员工作量汇总",
                        "#3F51B5",
                        serde_json::json!({
                            "user_name": {"label":"检测人","width":16},
                            "total_workload": {"label":"总工作量","width":14},
                            "method_type": {"label":"检测类型","width":18},
                            "coefficient": {"label":"系数","width":10},
                            "quantity": {"label":"数量","width":10},
                            "workload": {"label":"工作量","width":14}
                        }),
                    ),
                ];
                for (id, title, color, columns) in definitions {
                    let entry = sheets.entry(id).or_insert_with(|| serde_json::json!({}));
                    if !entry.is_object() {
                        *entry = serde_json::json!({});
                    }
                    let sheet = entry
                        .as_object_mut()
                        .expect("workload sheet config must be an object");
                    sheet.insert("id".into(), Value::String(id.into()));
                    sheet.insert("title".into(), Value::String(title.into()));
                    sheet.insert("color".into(), Value::String(color.into()));
                    if !sheet.get("enabled").is_some_and(Value::is_boolean) {
                        sheet.insert("enabled".into(), Value::Bool(true));
                    }
                    sheet.insert("columns".into(), columns);
                }
            }
            connection.execute(
                "UPDATE system_settings SET value=?1,updated_at=to_char(CURRENT_TIMESTAMP,'YYYY-MM-DD HH24:MI:SS') WHERE key='export_template_workload'",
                postgres_compat::params![config.to_string()],
            )?;
        }
    }
    connection.execute(
        "INSERT INTO schema_migrations(version) VALUES ('2.2.12-workload-export-template-lock') ON CONFLICT DO NOTHING",
        [],
    )?;
    Ok(())
}

fn migrate_legacy_notification_templates(connection: &postgres_compat::Connection) -> Result<()> {
    for (old_key, new_key) in [
        ("notification_template_rd_work_record", "rd_work_record"),
        ("notification_template_sample_info", "sample_info"),
    ] {
        let value = connection
            .query_row(
                "SELECT value FROM system_settings WHERE key=?1",
                [old_key],
                |row| row.get::<_, String>(0),
            )
            .ok();
        let Some(value) = value else { continue };
        let Ok(config) = serde_json::from_str::<Value>(&value) else {
            continue;
        };
        let title = config.get("title").and_then(Value::as_str).unwrap_or("");
        let footer = config.get("footer").and_then(Value::as_str).unwrap_or("");
        let fields = config.get("fields").cloned().unwrap_or_else(|| json!([]));
        if title.trim().is_empty() || !fields.is_array() {
            continue;
        }
        connection.execute(
            "UPDATE notification_templates SET title=?1,footer=COALESCE(NULLIF(?2,''),footer),field_config_json=?3,is_active=1 WHERE event_key=?4",
            postgres_compat::params![title, footer, fields.to_string(), new_key],
        )?;
    }
    Ok(())
}

fn ensure_notification_fields(connection: &postgres_compat::Connection) -> Result<()> {
    let defaults = [
        ("sample_info", "main_components", "主要成分"),
        ("sample_info", "notes", "备注"),
        ("sample_info", "attachment_count", "附件数量"),
        ("sample_info", "status", "状态"),
        ("rd_work_record", "batch_no", "批号"),
        ("rd_work_record", "instrument_code", "仪器"),
        ("rd_work_record", "status", "状态"),
        ("rd_work_record", "notes", "备注"),
    ];
    for (template_key, field_key, label) in defaults {
        let Some(config) = connection
            .query_row(
                "SELECT field_config_json FROM notification_templates WHERE event_key=?1 AND is_active=1",
                [template_key],
                |row| row.get::<_, String>(0),
            )
            .ok()
            .and_then(|value| serde_json::from_str::<Value>(&value).ok()) else { continue };
        let mut fields = config.as_array().cloned().unwrap_or_default();
        if fields
            .iter()
            .any(|field| field.get("key").and_then(Value::as_str) == Some(field_key))
        {
            continue;
        }
        fields.push(json!({"key":field_key,"label":label,"visible":true,"enabled":true,"bold":false,"sort_order":fields.len()+1}));
        connection.execute(
            "UPDATE notification_templates SET field_config_json=?,updated_at=to_char(CURRENT_TIMESTAMP,'YYYY-MM-DD HH24:MI:SS') WHERE event_key=?",
            postgres_compat::params![Value::Array(fields).to_string(), template_key],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn revoked_notification_permission_is_not_regranted_after_restarts() {
        if std::env::var("WORKLOAD_TEST_DATABASE_URL").is_err() {
            return;
        }
        let conn = postgres_compat::Connection::open_test_database().expect("isolated PostgreSQL");
        super::run(&conn, "admin123").unwrap();
        conn.execute("DELETE FROM role_permissions WHERE permission_key='manage:notifications' AND role_id IN (SELECT id FROM roles WHERE system_key='analysis_leader')", []).unwrap();
        for _ in 0..2 {
            super::run(&conn, "admin123").unwrap();
            let restored: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM roles r JOIN role_permissions p ON p.role_id=r.id WHERE r.system_key='analysis_leader' AND p.permission_key='manage:notifications')", [], |row| row.get(0)).unwrap();
            assert!(!restored);
        }
    }
    #[test]
    fn web_brand_restore_only_changes_untouched_v240_seed_defaults() {
        let conn = postgres_compat::Connection::open_test_database().expect("test database");
        super::run(&conn, "admin123").unwrap();
        for key in ["theme", "portal_styles", "layout_home"] {
            let original: String = conn
                .query_row(
                    "SELECT value FROM system_settings WHERE key=?1",
                    [key],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(original.contains("知微"), "{key}: new installation default");
            let renamed = original.replace("知微", "labflow");
            let custom = original.replace("知微", "我的实验室");
            let custom_color = renamed
                .replace("#667eea", "#123456")
                .replace("#e65100", "#123456");
            let cases: [(&str, &str, &str); 5] = [
                (&renamed, "2026-07-22 14:39:46", &original),
                (&renamed, "2026-11-01 12:00:00", &renamed),
                (&custom, "2026-07-22 14:39:46", &custom),
                (&custom_color, "2026-07-22 14:39:46", &custom_color),
                ("invalid JSON", "2026-07-22 14:39:46", "invalid JSON"),
            ];
            for (value, updated_at, expected) in cases {
                conn.execute(
                    "UPDATE system_settings SET value=?1,updated_at=?2 WHERE key=?3",
                    postgres_compat::params![value, updated_at, key],
                )
                .unwrap();
                conn.execute(
                    "DELETE FROM schema_migrations WHERE version='2.4.1-restore-web-brand-defaults'",
                    [],
                )
                .unwrap();
                super::run(&conn, "admin123").unwrap();
                let actual: String = conn
                    .query_row(
                        "SELECT value FROM system_settings WHERE key=?1",
                        [key],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(actual, expected, "{key}: {updated_at}");
                super::run(&conn, "admin123").unwrap();
                let after_restart: String = conn
                    .query_row(
                        "SELECT value FROM system_settings WHERE key=?1",
                        [key],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(after_restart, expected, "{key}: restart");
            }
        }
    }

    #[test]
    fn auxiliary_item_id_migration_backfills_deleted_items_without_rewriting_history() {
        let conn = postgres_compat::Connection::open_test_database().expect("test database");
        super::run(&conn, "admin123").unwrap();
        conn.execute_batch(
            "ALTER TABLE auxiliary_work_items DROP COLUMN item_code;
             DELETE FROM schema_migrations WHERE version='2.3.73-auxiliary-item-ids';
             INSERT INTO auxiliary_work_items(id,name,scope_type,coefficient,deleted_at) VALUES
               (900001,'existing-live-item','public',2.5,NULL),
               (900002,'existing-deleted-item','laboratory',3.5,now()),
               (123456789,'large-item-id','public',0,NULL);
             INSERT INTO auxiliary_work_records(auxiliary_work_item_id,user_name_snapshot,auxiliary_work_name_snapshot,coefficient_snapshot,quantity,recorded_at,group_name_snapshot)
             VALUES(900001,'historical-person','historical-name',7,2,now(),'historical-lab');",
        )
        .unwrap();
        let read = || {
            conn.prepare("SELECT id,item_code FROM auxiliary_work_items ORDER BY id")
                .unwrap()
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                .unwrap()
                .collect::<std::result::Result<Vec<_>, _>>()
                .unwrap()
        };
        super::run(&conn, "admin123").unwrap();
        let expected = vec![
            (900001, "A-00900001".to_string()),
            (900002, "A-00900002".to_string()),
            (123456789, "A-123456789".to_string()),
        ];
        assert_eq!(read(), expected);
        assert_eq!(
            conn.query_row(
                "SELECT auxiliary_work_item_id,user_name_snapshot,auxiliary_work_name_snapshot,coefficient_snapshot,quantity,group_name_snapshot FROM auxiliary_work_records",
                [],
                |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,f64>(3)?,r.get::<_,i64>(4)?,r.get::<_,String>(5)?))
            ).unwrap(),
            (900001,"historical-person".into(),"historical-name".into(),7.0,2,"historical-lab".into())
        );
        super::run(&conn, "admin123").unwrap();
        assert_eq!(read(), expected, "restarts must not regenerate item IDs");
        assert!(conn
            .execute(
                "INSERT INTO auxiliary_work_items(name,item_code) VALUES('duplicate-code','A-00900001')",
                []
            )
            .is_err());
        let marker: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version='2.3.73-auxiliary-item-ids'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(marker, 1);
    }

    #[test]
    fn independent_auxiliary_area_migration_preserves_references_and_runs_once() {
        let conn = postgres_compat::Connection::open_test_database().expect("test database");
        super::run(&conn, "admin123").unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM auxiliary_work_areas", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(
            count, 0,
            "unreferenced detection types must not become areas"
        );
        let first: i64 = conn
            .query_row(
                "INSERT INTO auxiliary_work_areas(name) VALUES('empty-sequence') RETURNING id",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(first, 1);
        conn.execute_batch(
            "DROP TABLE legacy_auxiliary_links;
             DROP TABLE legacy_auxiliary_batches;
             DELETE FROM schema_migrations WHERE version='2.3.77-legacy-auxiliary-links';
             ALTER TABLE auxiliary_work_items DROP CONSTRAINT auxiliary_work_items_area_type_id_fkey;
             ALTER TABLE auxiliary_work_records DROP CONSTRAINT auxiliary_work_records_area_type_id_fkey;
             DROP TABLE auxiliary_work_areas;
             ALTER TABLE auxiliary_work_items ADD CONSTRAINT auxiliary_work_items_area_type_id_fkey FOREIGN KEY(area_type_id) REFERENCES method_types(id) ON DELETE RESTRICT;
             ALTER TABLE auxiliary_work_records ADD CONSTRAINT auxiliary_work_records_area_type_id_fkey FOREIGN KEY(area_type_id) REFERENCES method_types(id) ON DELETE RESTRICT;
             DELETE FROM schema_migrations WHERE version='2.3.71-independent-auxiliary-areas';
             INSERT INTO method_types(id,name,sort_order,deleted_at) VALUES
               (900001,'migration-live-area',7000000000,NULL),
               (900002,'migration-deleted-item-area',NULL,'2026-10-01'),
               (900003,'migration-history-only-area',-7,'2026-10-01'),
               (900004,'migration-unreferenced-type',4,NULL);
             INSERT INTO auxiliary_work_items(name,scope_type,area_type_id,deleted_at) VALUES
               ('migration-live-item','public',900001,NULL),
               ('migration-deleted-item','public',900002,now());
             INSERT INTO auxiliary_work_records(user_name_snapshot,auxiliary_work_name_snapshot,quantity,coefficient_snapshot,recorded_at,area_type_id,area_name_snapshot,deleted_at)
             VALUES('history','old-item',7,2.5,now(),900003,'saved-area-name',now());
             INSERT INTO methods(name) VALUES('migration-linked-method');
             INSERT INTO method_type_links(method_id,method_type_id) SELECT id,900004 FROM methods WHERE name='migration-linked-method';",
        ).unwrap();
        for id in [900002, 900004] {
            crate::repo::trash_repo::move_to_trash_on_conn(
                &conn,
                "方法类型",
                "method_types",
                id,
                "master",
                "shared",
                "migration-deleted-type",
                "",
                &serde_json::json!({"id":id}),
                "test",
                "admin",
                None,
                None,
                "旧辅助区域引用",
                false,
            )
            .unwrap();
        }

        super::run(&conn, "admin123").unwrap();
        let areas: i64 = conn
            .query_row("SELECT COUNT(*) FROM auxiliary_work_areas", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(areas, 3);
        let live: (String, bool, i64) = conn
            .query_row(
                "SELECT name,enabled,sort_order FROM auxiliary_work_areas WHERE id=900001",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(live, ("migration-live-area".into(), true, 7_000_000_000));
        let deleted: (bool, i64) = conn
            .query_row(
                "SELECT enabled,sort_order FROM auxiliary_work_areas WHERE id=900002",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(deleted, (true, 0));
        let old_trash: (i64, String) = conn.query_row(
            "SELECT can_purge,dependency_summary FROM trash_entries WHERE table_name='method_types' AND record_id=900002",
            [], |r| Ok((r.get(0)?,r.get(1)?)),
        ).unwrap();
        assert_eq!(old_trash, (1, "关联方法 0 个".into()));
        let linked_trash: i64 = conn.query_row(
            "SELECT can_purge FROM trash_entries WHERE table_name='method_types' AND record_id=900004",
            [], |r| r.get(0),
        ).unwrap();
        assert_eq!(linked_trash, 0, "linked detection methods remain protected");
        let history: (i64, String, i64, f64) = conn.query_row(
            "SELECT area_type_id,area_name_snapshot,quantity,coefficient_snapshot FROM auxiliary_work_records WHERE auxiliary_work_name_snapshot='old-item'",
            [],
            |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
        ).unwrap();
        assert_eq!(history, (900003, "saved-area-name".into(), 7, 2.5));
        let next: i64 = conn
            .query_row(
                "INSERT INTO auxiliary_work_areas(name) VALUES('new-independent-area') RETURNING id",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(next, 900004);
        conn.execute(
            "UPDATE method_types SET name='changed-detection-type' WHERE id=900001",
            [],
        )
        .unwrap();
        super::run(&conn, "admin123").unwrap();
        let retained: String = conn
            .query_row(
                "SELECT name FROM auxiliary_work_areas WHERE id=900001",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(retained, "migration-live-area");
        conn.execute(
            "DELETE FROM method_types WHERE id IN (900001,900002,900003)",
            [],
        )
        .unwrap();
        let markers: i64 = conn.query_row(
            "SELECT COUNT(*) FROM schema_migrations WHERE version='2.3.71-independent-auxiliary-areas'",
            [], |r| r.get(0),
        ).unwrap();
        assert_eq!(markers, 1);
    }

    #[test]
    fn workload_classification_snapshot_migration_is_idempotent_and_preserves_history() {
        let conn = postgres_compat::Connection::open_test_database().expect("test database");
        super::run(&conn, "admin123").expect("initial migrations");
        conn.execute(
            "INSERT INTO project_groups(name) VALUES('snapshot_history_lab')",
            [],
        )
        .unwrap();
        let lab = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO projects(name,group_id) VALUES('snapshot_history_project',?1)",
            [lab],
        )
        .unwrap();
        let project = conn.last_insert_rowid();
        conn.execute("INSERT INTO work_records(project_id,user_name,quantity,recorded_at,coefficient_snapshot) VALUES(?1,'history',7,'2026-10-11T10:00:00',3)",[project]).unwrap();
        let record = conn.last_insert_rowid();
        for _ in 0..2 {
            conn.execute_batch(include_str!(
                "postgres_v2_3_48_workload_classification_snapshots.sql"
            ))
            .unwrap();
        }
        let historic: (String,String,i64,f64) = conn.query_row("SELECT detection_type_snapshot,auxiliary_type_snapshot,quantity,coefficient_snapshot FROM work_records WHERE id=?1",[record],|row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).unwrap();
        assert_eq!(historic, ("".into(), "".into(), 7, 3.0));
        let markers: i64 = conn.query_row("SELECT COUNT(*) FROM schema_migrations WHERE version='2.3.48-workload-classification-snapshots'",[],|row| row.get(0)).unwrap();
        assert_eq!(markers, 1);
    }

    use super::*;
    use postgres_compat::Connection;

    #[test]
    fn stable_method_id_migration_only_fills_empty_codes_and_preserves_history() {
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").unwrap();
        conn.execute_batch(
            "DELETE FROM schema_migrations WHERE version='2.3.70-stable-method-ids';
             INSERT INTO project_groups(name) VALUES('stable-id-history-lab');
             INSERT INTO projects(name,group_id) SELECT 'stable-id-history-project',id FROM project_groups WHERE name='stable-id-history-lab';
             INSERT INTO methods(method_code,name,coefficient,is_active,deleted_at) VALUES
               ('','stable-id-empty',2.5,1,NULL),
               ('','stable-id-deleted',3,0,'2026-10-01'),
               ('M-KEEP','stable-id-existing',4,1,NULL),
               ('0','stable-id-nonempty-zero',5,1,NULL);",
        ).unwrap();
        let method: i64 = conn
            .query_row(
                "SELECT id FROM methods WHERE name='stable-id-empty'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        conn.execute("INSERT INTO work_records(project_id,method_id,user_name,quantity,recorded_at,method_name_snapshot,coefficient_snapshot) SELECT id,?1,'history',7,'2026-10-01T10:00:00','原始方法名称',1.25 FROM projects WHERE name='stable-id-history-project'", [method]).unwrap();
        let record = conn.last_insert_rowid();

        run(&conn, "admin123").unwrap();
        let live_code: String = conn
            .query_row(
                "SELECT method_code FROM methods WHERE id=?1",
                [method],
                |row| row.get(0),
            )
            .unwrap();
        let deleted_code: String = conn.query_row("SELECT method_code FROM methods WHERE name='stable-id-deleted' AND deleted_at='2026-10-01' AND is_active=0", [], |row| row.get(0)).unwrap();
        assert!(live_code.starts_with("M-LEGACY-"));
        assert!(deleted_code.starts_with("M-LEGACY-"));
        assert_ne!(live_code, deleted_code);
        for (name, expected) in [
            ("stable-id-existing", "M-KEEP"),
            ("stable-id-nonempty-zero", "0"),
        ] {
            let code: String = conn
                .query_row(
                    "SELECT method_code FROM methods WHERE name=?1",
                    [name],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(code, expected);
        }
        let history: (i64, String, f64, i64) = conn.query_row(
            "SELECT method_id,method_name_snapshot,coefficient_snapshot,quantity FROM work_records WHERE id=?1", [record],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).unwrap();
        assert_eq!(history, (method, "原始方法名称".into(), 1.25, 7));
        let coefficient: f64 = conn
            .query_row(
                "SELECT coefficient FROM methods WHERE id=?1",
                [method],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(coefficient, 2.5);
        run(&conn, "admin123").unwrap();
        let retained: String = conn
            .query_row(
                "SELECT method_code FROM methods WHERE id=?1",
                [method],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retained, live_code);
        let markers: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version='2.3.70-stable-method-ids'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(markers, 1);
    }

    #[test]
    fn work_lab_rd_permission_migration_is_scoped_and_runs_once() {
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("initial migrations");
        conn.execute_batch("DELETE FROM schema_migrations WHERE version='2.3.45-work-lab-rd-records';
            DELETE FROM role_permissions WHERE permission_key='records:rd:view-work-lab';
            DELETE FROM role_template_permissions WHERE permission_key='records:rd:view-work-lab';
            INSERT INTO roles(name,is_system,template_id) SELECT 'v45_derived_analyst',0,id FROM role_templates WHERE name='分析检测员模板';
            INSERT INTO roles(name,is_system) VALUES('v45_unrelated_workload',0);
            INSERT INTO role_permissions(role_id,permission_key) SELECT id,'entry:workload' FROM roles WHERE name='v45_unrelated_workload';
            INSERT INTO roles(name,is_system,system_key) VALUES('v45_custom_analyst_key',0,'analyst');
            INSERT INTO roles(name,is_system,template_id,deleted_at) SELECT 'v45_deleted_analyst',0,id,'2026-10-10' FROM role_templates WHERE name='分析检测员模板';").unwrap();
        run(&conn, "admin123").expect("upgrade migration");
        for key in ["analyst", "analysis_leader", "analysis_public_account"] {
            let granted: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM roles r JOIN role_permissions p ON p.role_id=r.id WHERE r.is_system=1 AND r.system_key=?1 AND p.permission_key='records:rd:view-work-lab')",[key],|row|row.get(0)).unwrap();
            assert!(granted, "missing {key}");
        }
        for (name, expected) in [
            ("v45_derived_analyst", true),
            ("v45_unrelated_workload", false),
            ("v45_custom_analyst_key", false),
            ("v45_deleted_analyst", false),
            ("研发送样员", false),
        ] {
            let granted: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM roles r JOIN role_permissions p ON p.role_id=r.id WHERE r.name=?1 AND p.permission_key='records:rd:view-work-lab')",[name],|row|row.get(0)).unwrap();
            assert_eq!(granted, expected, "unexpected grant for {name}");
        }
        let inherited_actions: i64 = conn.query_row("SELECT COUNT(*) FROM role_permissions p JOIN roles r ON r.id=p.role_id WHERE r.name='v45_derived_analyst' AND p.permission_key IN ('records:rd:view-all','records:rd:view-lab','records:rd:edit-created','sample:collect')",[],|row|row.get(0)).unwrap();
        assert_eq!(inherited_actions, 0);
        let templates: i64 = conn.query_row("SELECT COUNT(*) FROM role_template_permissions WHERE permission_key='records:rd:view-work-lab'",[],|row|row.get(0)).unwrap();
        assert_eq!(templates, 2);
        conn.execute_batch(
            "DELETE FROM role_permissions WHERE permission_key='records:rd:view-work-lab';
            DELETE FROM role_template_permissions WHERE permission_key='records:rd:view-work-lab';",
        )
        .unwrap();
        run(&conn, "admin123").expect("restart after administrator revocation");
        let regranted: i64 = conn.query_row("SELECT (SELECT COUNT(*) FROM role_permissions WHERE permission_key='records:rd:view-work-lab')+(SELECT COUNT(*) FROM role_template_permissions WHERE permission_key='records:rd:view-work-lab')",[],|row|row.get(0)).unwrap();
        assert_eq!(regranted, 0);
        assert!(crate::models::role::is_valid_permission(
            "records:rd:view-work-lab"
        ));
    }

    #[test]
    fn replaces_legacy_full_method_code_index() {
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("initial migrations");
        conn.execute_batch(
            "UPDATE methods SET method_code='M-LEGACY-' || id WHERE method_code='';
             DROP INDEX IF EXISTS uq_methods_code_present;
             CREATE UNIQUE INDEX idx_methods_code ON methods(method_code);
             INSERT INTO methods(method_code,name,full_name,coefficient,multiplier,amount,is_active,notes)
             VALUES('','历史空编号方法','',1,1,0,1,'');
             DELETE FROM schema_migrations
             WHERE version='1.1.5-beta.7-method-code-index-compatibility';",
        )
        .expect("simulate legacy index");

        run(&conn, "admin123").expect("compatibility migration");

        let legacy_index_exists: bool = conn
            .query_row(
                "SELECT to_regclass('idx_methods_code') IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .expect("legacy index state");
        let replacement_index: String = conn
            .query_row(
                "SELECT indexdef FROM pg_indexes WHERE schemaname=current_schema() AND indexname='uq_methods_code_present'",
                [],
                |row| row.get(0),
            )
            .expect("replacement index");
        assert!(!legacy_index_exists);
        assert!(replacement_index.contains("WHERE (method_code <> ''::text)"));

        conn.execute(
            "INSERT INTO methods(method_code,name,full_name,coefficient,multiplier,amount,is_active,notes)
             VALUES('','第二条空编号方法','',1,1,0,1,'')",
            [],
        )
        .expect("partial index must allow multiple unnumbered legacy methods");
    }

    #[test]
    fn final_rd_workflow_migration_backfills_activity_time_and_is_idempotent() {
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("initial migrations");
        conn.execute_batch(
            "ALTER TABLE rd_work_records DROP COLUMN last_activity_at;
             DELETE FROM schema_migrations
             WHERE version='1.1.5-final-rd-sender-and-return-workflow';
             INSERT INTO project_groups(name) VALUES('workflow-migration-lab');
             INSERT INTO projects(group_id,name) VALUES(
               (SELECT id FROM project_groups WHERE name='workflow-migration-lab'),
               'workflow-migration-project'
             );
             INSERT INTO rd_work_records(project_id,user_name,quantity,recorded_at)
             VALUES(
               (SELECT id FROM projects WHERE name='workflow-migration-project'),
               'workflow-migration-sender',1,'2000-01-01T10:00:00'
             );",
        )
        .expect("simulate pre-1.1.5 schema");

        run(&conn, "admin123").expect("final workflow migration");
        let activity_at: String = conn
            .query_row(
                "SELECT last_activity_at FROM rd_work_records WHERE user_name='workflow-migration-sender'",
                [],
                |row| row.get(0),
            )
            .expect("backfilled activity timestamp");
        assert_eq!(activity_at, "2000-01-01T10:00:00");

        run(&conn, "admin123").expect("idempotent final workflow migration");
    }

    #[test]
    fn notification_title_migration_upgrades_only_the_legacy_default() {
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("initial migrations");
        conn.execute(
            "INSERT INTO notification_templates(event_key,title,footer,field_config_json,is_active)
             VALUES('rd_work_record','新研发送样记录','', '[]', 1)
             ON CONFLICT(event_key) DO UPDATE SET title=excluded.title",
            [],
        )
        .expect("legacy RD template");
        conn.execute(
            "DELETE FROM schema_migrations
             WHERE version='1.1.6-beta.1-notification-dedup-and-title'",
            [],
        )
        .expect("reset notification title migration");

        run(&conn, "admin123").expect("upgrade legacy notification title");
        let upgraded: String = conn
            .query_row(
                "SELECT title FROM notification_templates WHERE event_key='rd_work_record'",
                [],
                |row| row.get(0),
            )
            .expect("upgraded title");
        assert_eq!(upgraded, "【{{检测类型}}】新研发送样记录");

        conn.execute(
            "UPDATE notification_templates SET title='实验室自定义通知标题'
             WHERE event_key='rd_work_record'",
            [],
        )
        .expect("custom notification title");
        conn.execute(
            "DELETE FROM schema_migrations
             WHERE version='1.1.6-beta.1-notification-dedup-and-title'",
            [],
        )
        .expect("reset notification title migration again");

        run(&conn, "admin123").expect("preserve custom notification title");
        let preserved: String = conn
            .query_row(
                "SELECT title FROM notification_templates WHERE event_key='rd_work_record'",
                [],
                |row| row.get(0),
            )
            .expect("preserved title");
        assert_eq!(preserved, "实验室自定义通知标题");
    }

    #[test]
    fn option_detail_rules_migration_upgrades_legacy_select_other_field() {
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("initial migrations");
        conn.execute_batch(
            "UPDATE rd_record_columns
             SET data_type='select_other', option_detail_rules=''
             WHERE name='notes';
             DELETE FROM schema_migrations
             WHERE version='1.1.6-beta.10-rd-option-detail-rules';",
        )
        .expect("simulate beta.9 select_other field");

        run(&conn, "admin123").expect("option detail migration");
        let (data_type, rules): (String, String) = conn
            .query_row(
                "SELECT data_type,option_detail_rules FROM rd_record_columns WHERE name='notes'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("migrated notes field");
        assert_eq!(data_type, "select");
        assert!(rules.contains("其他"));
        assert!(rules.contains("补充说明"));
    }

    #[test]
    fn replaces_legacy_full_trash_index_with_active_only_index() {
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("initial migrations");
        conn.execute_batch(
            "DROP INDEX IF EXISTS idx_trash_active_entity;
             CREATE UNIQUE INDEX idx_trash_active_entity ON trash_entries(table_name,record_id);
             DELETE FROM schema_migrations
             WHERE version='1.1.6-hotfix.8-trash-active-index';",
        )
        .expect("simulate legacy trash index");

        run(&conn, "admin123").expect("trash index migration");
        let index_def: String = conn
            .query_row(
                "SELECT indexdef FROM pg_indexes
                 WHERE schemaname=current_schema() AND indexname='idx_trash_active_entity'",
                [],
                |row| row.get(0),
            )
            .expect("active trash index");
        let normalized = index_def.to_ascii_lowercase();
        assert!(normalized.contains("where"));
        assert!(normalized.contains("restored_at is null"));
        assert!(normalized.contains("purged_at is null"));

        conn.execute(
            "INSERT INTO trash_entries(entity_type,table_name,record_id,category,module,display_name,deleted_by_username)
             VALUES('实验室','project_groups',880,'master','shared','历史实验室','tester')",
            [],
        )
        .expect("historical trash entry");
        conn.execute(
            "UPDATE trash_entries SET restored_at='2026-08-05 12:00:00'
             WHERE table_name='project_groups' AND record_id=880",
            [],
        )
        .expect("restore historical entry");
        conn.execute(
            "INSERT INTO trash_entries(entity_type,table_name,record_id,category,module,display_name,deleted_by_username)
             VALUES('实验室','project_groups',880,'master','shared','再次删除实验室','tester')",
            [],
        )
        .expect("a restored entry must not block a later delete");
        let entries: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM trash_entries WHERE table_name='project_groups' AND record_id=880",
                [],
                |row| row.get(0),
            )
            .expect("history count");
        assert_eq!(entries, 2);
    }

    #[test]
    fn sample_workload_migration_adds_deduplicated_source_columns() {
        if std::env::var("WORKLOAD_TEST_DATABASE_URL").is_err() {
            return;
        }
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("initial migrations");
        let source_columns: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM information_schema.columns
                 WHERE table_schema=current_schema() AND table_name='work_records'
                   AND column_name IN ('source_type','source_record_id')",
                [],
                |row| row.get(0),
            )
            .expect("source columns");
        assert_eq!(source_columns, 2);
        let unique_index_exists: bool = conn
            .query_row(
                "SELECT to_regclass('uq_work_records_sample_source') IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .expect("source uniqueness index");
        assert!(!unique_index_exists);
        let source_index_exists: bool = conn
            .query_row(
                "SELECT to_regclass('idx_work_records_sample_source') IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .expect("source lookup index");
        assert!(source_index_exists);
    }

    #[test]
    fn personnel_workflow_permissions_are_scoped_and_revocation_survives_restart() {
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("personnel workflow migration");
        for (role_key, permission, expected) in [
            ("analyst", "feedback:personnel:view", true),
            ("rd_sender", "feedback:personnel:view", true),
            ("analysis_leader", "feedback:personnel:edit", true),
            ("rd_leader", "feedback:personnel:edit", true),
            ("analyst", "feedback:personnel:edit", false),
            ("rd_sender", "feedback:personnel:edit", false),
        ] {
            let granted: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM roles r JOIN role_permissions p ON p.role_id=r.id
                 WHERE r.system_key=?1 AND p.permission_key=?2)",
                    postgres_compat::params![role_key, permission],
                    |row| row.get(0),
                )
                .expect("personnel permission");
            assert_eq!(granted, expected, "{role_key}: {permission}");
        }
        conn.execute_batch(
            "DELETE FROM role_permissions WHERE permission_key='feedback:personnel:edit'
             AND role_id IN (SELECT id FROM roles WHERE system_key='analysis_leader');",
        )
        .expect("revoke maintenance");
        run(&conn, "admin123").expect("restart migrations");
        let restored: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM roles r JOIN role_permissions p ON p.role_id=r.id
             WHERE r.system_key='analysis_leader' AND p.permission_key='feedback:personnel:edit')",
                [],
                |row| row.get(0),
            )
            .expect("revocation state");
        assert!(!restored);
        let lease_column: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM information_schema.columns
             WHERE table_schema=current_schema() AND table_name='notification_events'
             AND column_name='processing_token')",
                [],
                |row| row.get(0),
            )
            .expect("notification lease ownership column");
        assert!(lease_column);
    }

    #[test]
    fn workload_permission_migration_repairs_analysis_roles() {
        if std::env::var("WORKLOAD_TEST_DATABASE_URL").is_err() {
            return;
        }
        let conn = Connection::open_test_database().expect("PostgreSQL test database");
        run(&conn, "admin123").expect("initial migrations");

        for (role_name, permission_key) in [
            ("分析检测员", "sample:record-workload"),
            ("分析检测员", "sample-info:record-workload"),
            ("分析检测组长", "sample:record-workload"),
            ("分析检测组长", "sample-info:record-workload"),
        ] {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(
                       SELECT 1 FROM role_permissions rp
                       JOIN roles r ON r.id=rp.role_id
                       WHERE r.name=?1 AND rp.permission_key=?2
                     )",
                    postgres_compat::params![role_name, permission_key],
                    |row| row.get(0),
                )
                .expect("role permission state");
            assert!(exists, "missing {permission_key} for {role_name}");
        }

        let migration_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='2.3.7-workload-permission-whitelist-and-role-repair')",
                [],
                |row| row.get(0),
            )
            .expect("migration marker");
        assert!(migration_exists);
    }
}
