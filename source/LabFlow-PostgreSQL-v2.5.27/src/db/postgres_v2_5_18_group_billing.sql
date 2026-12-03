ALTER TABLE detection_quantity_groups ADD COLUMN IF NOT EXISTS billing_multiplier DOUBLE PRECISION
    CHECK (billing_multiplier >= 0 AND billing_multiplier < 'Infinity'::float8);
ALTER TABLE step_work_entries ADD COLUMN IF NOT EXISTS billing_multiplier DOUBLE PRECISION
    CHECK (billing_multiplier >= 0 AND billing_multiplier < 'Infinity'::float8);
ALTER TABLE step_detections ADD COLUMN IF NOT EXISTS superseded BOOLEAN NOT NULL DEFAULT FALSE;
DROP INDEX IF EXISTS uq_step_detections_source;
CREATE UNIQUE INDEX IF NOT EXISTS uq_step_detections_active_source
    ON step_detections(source_type,source_record_id) WHERE source_type IS NOT NULL AND NOT superseded;

DROP INDEX IF EXISTS uq_step_detection_active_normal_charge;
CREATE UNIQUE INDEX IF NOT EXISTS uq_step_detection_active_normal_multiplier
    ON step_detection_charges(detection_id, multiplier)
    WHERE rework_record_id IS NULL AND voided_at IS NULL;

CREATE OR REPLACE FUNCTION step_source_completed_quantity(source_kind TEXT, source_id BIGINT)
RETURNS BIGINT LANGUAGE SQL STABLE AS $$
    SELECT COALESCE((SELECT SUM(per_group.completed) FROM (
        SELECT g.id, MIN(COALESCE((SELECT SUM(w.quantity)
            FROM step_work_entries e JOIN work_records w ON w.id=e.work_record_id
            WHERE e.group_id=g.id AND e.step_id=s.id AND NOT e.rework AND w.deleted_at IS NULL),0)) AS completed
        FROM detection_quantity_groups g CROSS JOIN detection_steps s
        WHERE g.detection_id=d.id AND s.detection_id=d.id GROUP BY g.id
    ) per_group),0)::BIGINT FROM step_detections d
    WHERE d.source_type=source_kind AND d.source_record_id=source_id AND NOT d.superseded
$$;

INSERT INTO schema_migrations(version) VALUES ('2.5.18-group-billing') ON CONFLICT DO NOTHING;
