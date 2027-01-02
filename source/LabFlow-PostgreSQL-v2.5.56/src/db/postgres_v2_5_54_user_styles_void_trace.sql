CREATE TABLE IF NOT EXISTS user_table_styles (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_key TEXT NOT NULL,
    style_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS'),
    PRIMARY KEY (user_id, module_key)
);

ALTER TABLE rd_work_records ADD COLUMN IF NOT EXISTS source_record_id BIGINT REFERENCES rd_work_records(id);
CREATE INDEX IF NOT EXISTS idx_rd_work_records_source_record_id
    ON rd_work_records (source_record_id) WHERE source_record_id IS NOT NULL;

ALTER TABLE sample_info_records ADD COLUMN IF NOT EXISTS voided_at TEXT;
ALTER TABLE sample_info_records ADD COLUMN IF NOT EXISTS voided_by TEXT NOT NULL DEFAULT '';
ALTER TABLE sample_info_records ADD COLUMN IF NOT EXISTS void_reason TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_sample_info_records_source_record_id
    ON sample_info_records (source_record_id) WHERE source_record_id IS NOT NULL;

INSERT INTO schema_migrations(version)
VALUES ('2.5.54-user-styles-void-trace')
ON CONFLICT DO NOTHING;
