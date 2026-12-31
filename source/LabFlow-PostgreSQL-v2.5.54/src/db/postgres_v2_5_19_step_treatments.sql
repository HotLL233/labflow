ALTER TABLE method_step_settings ADD COLUMN IF NOT EXISTS treatments JSONB NOT NULL DEFAULT '[]';
ALTER TABLE step_detections ADD COLUMN IF NOT EXISTS treatments JSONB;
ALTER TABLE detection_quantity_groups ADD COLUMN IF NOT EXISTS sample_start INTEGER CHECK (sample_start >= 0);
ALTER TABLE detection_quantity_groups ADD COLUMN IF NOT EXISTS treatment_index INTEGER CHECK (treatment_index >= 0);
ALTER TABLE step_work_entries ADD COLUMN IF NOT EXISTS sample_start INTEGER CHECK (sample_start >= 0);
ALTER TABLE step_work_entries ADD COLUMN IF NOT EXISTS sample_limit INTEGER CHECK (sample_limit > sample_start);
CREATE UNIQUE INDEX IF NOT EXISTS idx_detection_group_sample_start
    ON detection_quantity_groups(detection_id,sample_start) WHERE sample_start IS NOT NULL;
ALTER TABLE sample_submission_receipts DROP CONSTRAINT IF EXISTS sample_submission_receipts_module_check;
ALTER TABLE sample_submission_receipts ADD CONSTRAINT sample_submission_receipts_module_check
    CHECK (module IN ('rd','sample_info','step_work'));

CREATE OR REPLACE VIEW labflow_required_group_steps AS
SELECT g.detection_id, g.id AS group_id, s.id AS step_id, s.template_id, s.sort_order
FROM detection_quantity_groups g
JOIN step_detections d ON d.id=g.detection_id
JOIN detection_steps s ON s.detection_id=g.detection_id
WHERE g.treatment_index IS NULL
   OR (d.treatments->g.treatment_index->'step_ids') @> jsonb_build_array(s.template_id);

CREATE OR REPLACE VIEW labflow_step_group_entries AS
SELECT e.detection_id, g.id AS group_id, e.step_id, e.work_record_id, e.rework,
       CASE WHEN e.sample_start IS NULL THEN w.quantity ELSE g.quantity END::BIGINT AS quantity,
       w.recorded_at, w.deleted_at
FROM step_work_entries e
JOIN work_records w ON w.id=e.work_record_id
JOIN detection_quantity_groups g ON g.detection_id=e.detection_id
  AND ((e.sample_start IS NULL AND g.id=e.group_id)
    OR (g.sample_start >= e.sample_start AND g.sample_start::BIGINT+g.quantity <= e.sample_start::BIGINT+w.quantity));

CREATE OR REPLACE VIEW labflow_step_group_progress AS
SELECT s.detection_id, s.group_id, s.step_id, s.template_id, s.sort_order,
       COALESCE(SUM(e.quantity),0)::BIGINT AS quantity
FROM labflow_required_group_steps s
LEFT JOIN labflow_step_group_entries e ON e.group_id=s.group_id AND e.step_id=s.step_id
    AND NOT e.rework AND e.deleted_at IS NULL
GROUP BY s.detection_id,s.group_id,s.step_id,s.template_id,s.sort_order;

CREATE OR REPLACE VIEW labflow_step_group_completed AS
SELECT detection_id,group_id,MIN(quantity) AS quantity
FROM labflow_step_group_progress GROUP BY detection_id,group_id;

CREATE OR REPLACE FUNCTION step_source_completed_quantity(source_kind TEXT, source_id BIGINT)
RETURNS BIGINT LANGUAGE SQL STABLE AS $$
    SELECT COALESCE((SELECT SUM(c.quantity) FROM labflow_step_group_completed c WHERE c.detection_id=d.id),0)::BIGINT
    FROM step_detections d WHERE d.source_type=source_kind AND d.source_record_id=source_id AND NOT d.superseded
$$;

CREATE OR REPLACE FUNCTION labflow_detection_quantity(record_id BIGINT)
RETURNS BIGINT LANGUAGE SQL STABLE AS $$
    SELECT CASE WHEN entry.work_record_id IS NULL THEN current_record.quantity::BIGINT
                WHEN entry.rework THEN 0
                ELSE COALESCE((SELECT SUM(progress.after_quantity-progress.before_quantity)
                    FROM labflow_step_group_entries touched
                    CROSS JOIN LATERAL (
                        SELECT MIN(step_progress.after_quantity) AS after_quantity,
                               MIN(step_progress.before_quantity) AS before_quantity
                        FROM labflow_required_group_steps step
                        CROSS JOIN LATERAL (
                            SELECT COALESCE(SUM(e.quantity) FILTER (WHERE
                                (labflow_try_timestamptz(e.recorded_at),e.work_record_id) <=
                                (labflow_try_timestamptz(current_record.recorded_at),current_record.id)),0) AS after_quantity,
                                   COALESCE(SUM(e.quantity) FILTER (WHERE
                                (labflow_try_timestamptz(e.recorded_at),e.work_record_id) <
                                (labflow_try_timestamptz(current_record.recorded_at),current_record.id)),0) AS before_quantity
                            FROM labflow_step_group_entries e
                            WHERE e.group_id=touched.group_id AND e.step_id=step.step_id
                                AND NOT e.rework AND e.deleted_at IS NULL
                        ) step_progress
                        WHERE step.group_id=touched.group_id
                    ) progress
                    WHERE touched.work_record_id=current_record.id),0)::BIGINT END
    FROM work_records current_record
    LEFT JOIN step_work_entries entry ON entry.work_record_id=current_record.id
    WHERE current_record.id=record_id
$$;

CREATE OR REPLACE FUNCTION labflow_billing_groups(target_group BIGINT)
RETURNS TABLE(group_id BIGINT) LANGUAGE SQL STABLE AS $$
    WITH RECURSIVE related(id) AS (
        SELECT target_group
        UNION
        SELECT sibling.group_id FROM related
        JOIN labflow_step_group_entries own ON own.group_id=related.id AND NOT own.rework AND own.deleted_at IS NULL
        JOIN labflow_step_group_entries sibling ON sibling.work_record_id=own.work_record_id
    ) SELECT id FROM related
$$;

INSERT INTO schema_migrations(version) VALUES ('2.5.19-step-treatments') ON CONFLICT DO NOTHING;
