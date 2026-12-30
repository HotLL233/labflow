use crate::error::Result;
use postgres_compat::Transaction;

const STATEMENTS: &[&str] = &[
    // 1. Extension (serialized for parallel test schemas; installed in public so isolated schemas can reference public.gin_trgm_ops)
    "SELECT pg_advisory_xact_lock(2548001)",
    "CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public",
    // 2. Materialized columns on hot tables (original TEXT columns remain completely untouched)
    "ALTER TABLE work_records ADD COLUMN IF NOT EXISTS recorded_at_ts TIMESTAMP",
    "ALTER TABLE work_records ADD COLUMN IF NOT EXISTS recorded_at_tz TIMESTAMPTZ",
    "ALTER TABLE work_records ADD COLUMN IF NOT EXISTS auth_division_id BIGINT",
    "ALTER TABLE work_records ADD COLUMN IF NOT EXISTS detection_quantity_cached BIGINT NOT NULL DEFAULT 0",
    "ALTER TABLE step_detections ADD COLUMN IF NOT EXISTS completed_quantity_cached BIGINT NOT NULL DEFAULT 0",
    "ALTER TABLE rd_work_records ADD COLUMN IF NOT EXISTS recorded_at_ts TIMESTAMP",
    "ALTER TABLE rd_work_records ADD COLUMN IF NOT EXISTS recorded_at_tz TIMESTAMPTZ",
    "ALTER TABLE rd_work_records ADD COLUMN IF NOT EXISTS extra_fields_jsonb JSONB",
    "ALTER TABLE sample_info_records ADD COLUMN IF NOT EXISTS submitted_at_ts TIMESTAMP",
    "ALTER TABLE sample_info_records ADD COLUMN IF NOT EXISTS extra_fields_jsonb JSONB",
    "ALTER TABLE sample_info_records ADD COLUMN IF NOT EXISTS search_text TEXT NOT NULL DEFAULT ''",
    // 3. Rewrite labflow_step_group_entries OR join into mutually exclusive UNION ALL branches
    "CREATE OR REPLACE VIEW labflow_step_group_entries AS
     SELECT e.detection_id, g.id AS group_id, e.step_id, e.work_record_id, e.rework,
            w.quantity::BIGINT AS quantity, w.recorded_at, w.deleted_at
     FROM step_work_entries e
     JOIN work_records w ON w.id = e.work_record_id
     JOIN detection_quantity_groups g ON g.detection_id = e.detection_id AND g.id = e.group_id
     WHERE e.sample_start IS NULL
     UNION ALL
     SELECT e.detection_id, g.id AS group_id, e.step_id, e.work_record_id, e.rework,
            g.quantity::BIGINT AS quantity, w.recorded_at, w.deleted_at
     FROM step_work_entries e
     JOIN work_records w ON w.id = e.work_record_id
     JOIN detection_quantity_groups g ON g.detection_id = e.detection_id
      AND g.sample_start IS NOT NULL
      AND g.sample_start >= e.sample_start
      AND g.sample_start::BIGINT + g.quantity <= e.sample_start::BIGINT + w.quantity
     WHERE e.sample_start IS NOT NULL",
    // 4. Helper to atomically refresh cached step quantities for a detection
    "CREATE OR REPLACE FUNCTION labflow_refresh_detection_cache(p_detection_id BIGINT)
     RETURNS VOID LANGUAGE plpgsql AS $$
     BEGIN
         IF p_detection_id IS NULL THEN
             RETURN;
         END IF;
         UPDATE step_detections d
         SET completed_quantity_cached = COALESCE(
             (SELECT SUM(c.quantity) FROM labflow_step_group_completed c WHERE c.detection_id = d.id),
             0
         )::BIGINT
         WHERE d.id = p_detection_id;
         UPDATE work_records w
         SET detection_quantity_cached = labflow_detection_quantity(w.id)
         WHERE w.id IN (
             SELECT DISTINCT e.work_record_id
             FROM step_work_entries e
             WHERE e.detection_id = p_detection_id
         );
     END;
     $$",
    // 5. Row-level triggers maintaining derived columns
    "CREATE OR REPLACE FUNCTION labflow_trg_work_records_perf_before()
     RETURNS TRIGGER LANGUAGE plpgsql AS $$
     BEGIN
         IF TG_OP = 'INSERT' OR NEW.recorded_at IS DISTINCT FROM OLD.recorded_at THEN
             NEW.recorded_at_ts := labflow_rd_timestamp_or_null(NEW.recorded_at);
             NEW.recorded_at_tz := labflow_try_timestamptz(NEW.recorded_at);
         END IF;
         IF TG_OP = 'INSERT'
            OR NEW.detection_division_id IS DISTINCT FROM OLD.detection_division_id
            OR NEW.execution_division_id IS DISTINCT FROM OLD.execution_division_id
            OR NEW.division_id IS DISTINCT FROM OLD.division_id
            OR NEW.group_id IS DISTINCT FROM OLD.group_id THEN
             NEW.auth_division_id := COALESCE(
                 NEW.detection_division_id,
                 NEW.execution_division_id,
                 NEW.division_id,
                 (SELECT pg.division_id FROM project_groups pg WHERE pg.id = NEW.group_id)
             );
         END IF;
         IF TG_OP = 'INSERT' THEN
             NEW.detection_quantity_cached := COALESCE(NEW.quantity, 0)::BIGINT;
         ELSIF (NEW.quantity IS DISTINCT FROM OLD.quantity OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at)
               AND NOT EXISTS (SELECT 1 FROM step_work_entries e WHERE e.work_record_id = NEW.id) THEN
             NEW.detection_quantity_cached := COALESCE(NEW.quantity, 0)::BIGINT;
         END IF;
         RETURN NEW;
     END;
     $$",
    "DROP TRIGGER IF EXISTS trg_work_records_perf_before ON work_records",
    "CREATE TRIGGER trg_work_records_perf_before
     BEFORE INSERT OR UPDATE OF recorded_at, quantity, deleted_at, detection_division_id, execution_division_id, division_id, group_id
     ON work_records
     FOR EACH ROW EXECUTE FUNCTION labflow_trg_work_records_perf_before()",
    "CREATE OR REPLACE FUNCTION labflow_trg_work_records_step_after()
     RETURNS TRIGGER LANGUAGE plpgsql AS $$
     DECLARE
         det_id BIGINT;
     BEGIN
         FOR det_id IN
             SELECT DISTINCT e.detection_id
             FROM step_work_entries e
             WHERE e.work_record_id = NEW.id
         LOOP
             PERFORM labflow_refresh_detection_cache(det_id);
         END LOOP;
         RETURN NEW;
     END;
     $$",
    "DROP TRIGGER IF EXISTS trg_work_records_step_after ON work_records",
    "CREATE TRIGGER trg_work_records_step_after
     AFTER UPDATE OF quantity, deleted_at, recorded_at ON work_records
     FOR EACH ROW EXECUTE FUNCTION labflow_trg_work_records_step_after()",
    "CREATE OR REPLACE FUNCTION labflow_trg_step_work_entries_cache()
     RETURNS TRIGGER LANGUAGE plpgsql AS $$
     BEGIN
         IF TG_OP = 'DELETE' THEN
             PERFORM labflow_refresh_detection_cache(OLD.detection_id);
             UPDATE work_records w
             SET detection_quantity_cached = COALESCE(w.quantity, 0)::BIGINT
             WHERE w.id = OLD.work_record_id
               AND NOT EXISTS (SELECT 1 FROM step_work_entries e WHERE e.work_record_id = OLD.work_record_id);
             RETURN OLD;
         ELSIF TG_OP = 'UPDATE' THEN
             IF OLD.detection_id IS DISTINCT FROM NEW.detection_id THEN
                 PERFORM labflow_refresh_detection_cache(OLD.detection_id);
             END IF;
             PERFORM labflow_refresh_detection_cache(NEW.detection_id);
             RETURN NEW;
         ELSE
             PERFORM labflow_refresh_detection_cache(NEW.detection_id);
             RETURN NEW;
         END IF;
     END;
     $$",
    "DROP TRIGGER IF EXISTS trg_step_work_entries_cache ON step_work_entries",
    "CREATE TRIGGER trg_step_work_entries_cache
     AFTER INSERT OR UPDATE OR DELETE ON step_work_entries
     FOR EACH ROW EXECUTE FUNCTION labflow_trg_step_work_entries_cache()",
    "CREATE OR REPLACE FUNCTION labflow_trg_step_detections_cache()
     RETURNS TRIGGER LANGUAGE plpgsql AS $$
     BEGIN
         PERFORM labflow_refresh_detection_cache(NEW.id);
         RETURN NEW;
     END;
     $$",
    "DROP TRIGGER IF EXISTS trg_step_detections_cache ON step_detections",
    "CREATE TRIGGER trg_step_detections_cache
     AFTER UPDATE OF treatments ON step_detections
     FOR EACH ROW EXECUTE FUNCTION labflow_trg_step_detections_cache()",
    "CREATE OR REPLACE FUNCTION labflow_trg_project_groups_auth_div()
     RETURNS TRIGGER LANGUAGE plpgsql AS $$
     BEGIN
         IF NEW.division_id IS DISTINCT FROM OLD.division_id THEN
             UPDATE work_records
             SET auth_division_id = NEW.division_id
             WHERE group_id = NEW.id
               AND detection_division_id IS NULL
               AND execution_division_id IS NULL
               AND division_id IS NULL;
         END IF;
         RETURN NEW;
     END;
     $$",
    "DROP TRIGGER IF EXISTS trg_project_groups_auth_div ON project_groups",
    "CREATE TRIGGER trg_project_groups_auth_div
     AFTER UPDATE OF division_id ON project_groups
     FOR EACH ROW EXECUTE FUNCTION labflow_trg_project_groups_auth_div()",
    "CREATE OR REPLACE FUNCTION labflow_trg_rd_records_perf_before()
     RETURNS TRIGGER LANGUAGE plpgsql AS $$
     BEGIN
         IF TG_OP = 'INSERT' OR NEW.recorded_at IS DISTINCT FROM OLD.recorded_at THEN
             NEW.recorded_at_ts := labflow_rd_timestamp_or_null(NEW.recorded_at);
             NEW.recorded_at_tz := labflow_try_timestamptz(NEW.recorded_at);
         END IF;
         IF TG_OP = 'INSERT' OR NEW.extra_fields IS DISTINCT FROM OLD.extra_fields THEN
             NEW.extra_fields_jsonb := labflow_try_jsonb(NEW.extra_fields);
         END IF;
         RETURN NEW;
     END;
     $$",
    "DROP TRIGGER IF EXISTS trg_rd_records_perf_before ON rd_work_records",
    "CREATE TRIGGER trg_rd_records_perf_before
     BEFORE INSERT OR UPDATE OF recorded_at, extra_fields ON rd_work_records
     FOR EACH ROW EXECUTE FUNCTION labflow_trg_rd_records_perf_before()",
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
             NEW.business_no, NEW.batch_no, NEW.user_name, NEW.lab_name, NEW.project_name,
             NEW.submitted_at, NEW.detection_date, NEW.sampled_by, NEW.detected_by,
             NEW.main_components, NEW.detection_type, NEW.type_key, NEW.notes,
             NEW.return_reason, NEW.extra_fields
         ));
         RETURN NEW;
     END;
     $$",
    "DROP TRIGGER IF EXISTS trg_sample_info_perf_before ON sample_info_records",
    "CREATE TRIGGER trg_sample_info_perf_before
     BEFORE INSERT OR UPDATE OF business_no, batch_no, user_name, lab_name, project_name, submitted_at, detection_date, sampled_by, detected_by, main_components, detection_type, type_key, notes, return_reason, extra_fields
     ON sample_info_records
     FOR EACH ROW EXECUTE FUNCTION labflow_trg_sample_info_perf_before()",
    // 6. Drop duplicate/redundant indexes before bulk backfill (reduces WAL/index maintenance cost)
    "DROP INDEX IF EXISTS idx_sessions_token",
    "DROP INDEX IF EXISTS idx_users_username",
    "DROP INDEX IF EXISTS idx_role_perms_role",
    "DROP INDEX IF EXISTS idx_project_method_links_project",
    "DROP INDEX IF EXISTS idx_projects_name_group",
    "DROP INDEX IF EXISTS idx_records_deleted",
    "DROP INDEX IF EXISTS idx_records_user",
    "DROP INDEX IF EXISTS idx_rd_records_deleted",
    "DROP INDEX IF EXISTS idx_rd_records_user",
    "DROP INDEX IF EXISTS idx_sir_type_key",
    "DROP INDEX IF EXISTS idx_sir_status",
    "DROP INDEX IF EXISTS idx_user_department_roles_user",
    // 7. Create step/source lookup indexes BEFORE backfilling step quantities so backfill uses them!
    "CREATE INDEX IF NOT EXISTS idx_step_detections_lookup ON step_detections (project_id, group_id, method_id, id DESC) WHERE source_type IS NULL AND NOT superseded",
    "CREATE INDEX IF NOT EXISTS idx_step_detections_source_active ON step_detections (source_type, source_record_id) WHERE NOT superseded AND source_type IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_step_work_entries_det_step_grp ON step_work_entries (detection_id, step_id, group_id) WHERE NOT rework",
    "CREATE INDEX IF NOT EXISTS idx_step_work_entries_det_sample_start ON step_work_entries (detection_id, sample_start) WHERE sample_start IS NOT NULL AND NOT rework",
    "CREATE INDEX IF NOT EXISTS idx_step_work_entries_work_record ON step_work_entries (work_record_id, detection_id)",
    "CREATE INDEX IF NOT EXISTS idx_method_work_steps_method_sort ON method_work_steps (method_id, sort_order, id) WHERE enabled",
    "CREATE INDEX IF NOT EXISTS idx_step_det_charges_rework ON step_detection_charges (rework_record_id, id DESC) WHERE rework_record_id IS NOT NULL",
    // 8. One-time exact backfill (temporarily disable work_records step_after trigger during backfill)
    "ALTER TABLE work_records DISABLE TRIGGER trg_work_records_step_after",
    "ALTER TABLE work_records DISABLE TRIGGER trg_work_records_perf_before",
    "UPDATE work_records w
     SET recorded_at_ts = labflow_rd_timestamp_or_null(w.recorded_at),
         recorded_at_tz = labflow_try_timestamptz(w.recorded_at),
         auth_division_id = COALESCE(
             w.detection_division_id,
             w.execution_division_id,
             w.division_id,
             (SELECT pg.division_id FROM project_groups pg WHERE pg.id = w.group_id)
         ),
         detection_quantity_cached = COALESCE(w.quantity, 0)::BIGINT",
    "UPDATE work_records w
     SET detection_quantity_cached = labflow_detection_quantity(w.id)
     WHERE EXISTS (SELECT 1 FROM step_work_entries e WHERE e.work_record_id = w.id)",
    "UPDATE step_detections d
     SET completed_quantity_cached = COALESCE(
         (SELECT SUM(c.quantity) FROM labflow_step_group_completed c WHERE c.detection_id = d.id),
         0
     )::BIGINT",
    "ALTER TABLE work_records ENABLE TRIGGER trg_work_records_perf_before",
    "ALTER TABLE work_records ENABLE TRIGGER trg_work_records_step_after",
    "ALTER TABLE rd_work_records DISABLE TRIGGER trg_rd_records_perf_before",
    "UPDATE rd_work_records
     SET recorded_at_ts = labflow_rd_timestamp_or_null(recorded_at),
         recorded_at_tz = labflow_try_timestamptz(recorded_at),
         extra_fields_jsonb = labflow_try_jsonb(extra_fields)",
    "ALTER TABLE rd_work_records ENABLE TRIGGER trg_rd_records_perf_before",
    "ALTER TABLE sample_info_records DISABLE TRIGGER trg_sample_info_perf_before",
    "UPDATE sample_info_records
     SET submitted_at_ts = labflow_rd_timestamp_or_null(submitted_at),
         extra_fields_jsonb = labflow_try_jsonb(extra_fields),
         search_text = lower(CONCAT_WS(' ',
             business_no, batch_no, user_name, lab_name, project_name,
             submitted_at, detection_date, sampled_by, detected_by,
             main_components, detection_type, type_key, notes,
             return_reason, extra_fields
         ))",
    "ALTER TABLE sample_info_records ENABLE TRIGGER trg_sample_info_perf_before",
    // 9. High-impact partial descending, composite, reverse-lookup, JSONB GIN, and pg_trgm indexes
    "CREATE INDEX IF NOT EXISTS idx_work_records_recorded_ts_desc ON work_records (recorded_at_ts DESC NULLS LAST, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_work_records_subject_recorded_ts ON work_records (subject_user_id, recorded_at_ts DESC NULLS LAST, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_work_records_group_recorded_ts ON work_records (group_id, recorded_at_ts DESC NULLS LAST, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_work_records_auth_div_recorded_ts ON work_records (auth_division_id, recorded_at_ts DESC NULLS LAST, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_work_records_recorded_tz ON work_records (recorded_at_tz, id) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_work_records_proj_rec_batch ON work_records (project_id, recorded_at, batch_no) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_work_records_source_lookup ON work_records (source_type, source_record_id) INCLUDE (quantity) WHERE deleted_at IS NULL AND source_type IS NOT NULL AND source_record_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_rd_work_records_recorded_ts_desc ON rd_work_records (recorded_at_ts DESC NULLS LAST, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_rd_work_records_group_recorded_ts ON rd_work_records (group_id, recorded_at_ts DESC NULLS LAST, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_rd_work_records_recorded_asc ON rd_work_records (recorded_at ASC, id ASC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_rd_work_records_extra_gin ON rd_work_records USING GIN (extra_fields_jsonb jsonb_path_ops)",
    "CREATE INDEX IF NOT EXISTS idx_sample_info_submitted_ts_desc ON sample_info_records (submitted_at_ts DESC NULLS LAST, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_sample_info_created_by_ts ON sample_info_records (created_by_user_id, submitted_at_ts DESC, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_sample_info_business_user_ts ON sample_info_records (business_user_id, submitted_at_ts DESC, id DESC) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_sample_info_submitted_div ON sample_info_records (submitted_division_id) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_sample_info_division ON sample_info_records (division_id) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_sample_info_extra_gin ON sample_info_records USING GIN (extra_fields_jsonb jsonb_path_ops)",
    "CREATE INDEX IF NOT EXISTS idx_sample_info_search_trgm ON sample_info_records USING GIN (search_text public.gin_trgm_ops)",
    "CREATE INDEX IF NOT EXISTS idx_pml_method_project ON project_method_links (method_id, project_id)",
    "CREATE INDEX IF NOT EXISTS idx_mtl_type_method ON method_type_links (method_type_id, method_id)",
    "CREATE INDEX IF NOT EXISTS idx_user_roles_role_user ON user_roles (role_id, user_id)",
    "CREATE INDEX IF NOT EXISTS idx_users_role_id ON users (role_id) WHERE role_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_users_group_id ON users (group_id) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_users_division_id ON users (division_id) WHERE deleted_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_audit_log_created_id_desc ON audit_log (created_at DESC, id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_audit_log_action_created_desc ON audit_log (action, created_at DESC, id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_audit_log_user_created_desc ON audit_log (user_name, created_at DESC, id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_audit_log_business_no_trgm ON audit_log USING GIN (business_no public.gin_trgm_ops)",
    "CREATE INDEX IF NOT EXISTS idx_in_app_notif_user_id_desc ON in_app_notifications (user_id, id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_in_app_notif_user_unread ON in_app_notifications (user_id, id DESC) WHERE is_read = 0",
    "CREATE INDEX IF NOT EXISTS idx_in_app_notif_title_body_trgm ON in_app_notifications USING GIN ((title || ' ' || body) public.gin_trgm_ops)",
    "CREATE INDEX IF NOT EXISTS idx_notif_events_processing ON notification_events (status, updated_at) WHERE status = 'processing'",
    "CREATE INDEX IF NOT EXISTS idx_notif_events_status_id_desc ON notification_events (status, id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_notif_events_payload_trgm ON notification_events USING GIN (payload_json public.gin_trgm_ops)",
    "CREATE INDEX IF NOT EXISTS idx_notif_events_notice_no ON notification_events ((labflow_try_jsonb(payload_json)->>'notice_no')) WHERE event_type LIKE 'personnel_change_feedback%'",
    "CREATE INDEX IF NOT EXISTS idx_notif_deliveries_created_desc ON notification_deliveries (created_at DESC, id DESC)",
    "INSERT INTO schema_migrations(version) VALUES ('2.5.48-performance-architecture') ON CONFLICT DO NOTHING",
];

pub(crate) fn run(tx: &Transaction<'_>) -> Result<()> {
    for stmt in STATEMENTS {
        tx.execute(stmt, [])?;
    }
    Ok(())
}
