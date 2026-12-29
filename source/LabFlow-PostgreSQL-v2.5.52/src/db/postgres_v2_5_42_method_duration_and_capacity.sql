ALTER TABLE methods ADD COLUMN IF NOT EXISTS duration_minutes DOUBLE PRECISION;
ALTER TABLE work_records ADD COLUMN IF NOT EXISTS duration_minutes_snapshot DOUBLE PRECISION;
ALTER TABLE instruments ADD COLUMN IF NOT EXISTS daily_capacity_minutes DOUBLE PRECISION NOT NULL DEFAULT 480.0;

UPDATE instruments
SET daily_capacity_minutes = 1440.0
WHERE instrument_type IN ('液相', '气相', '气质', '液质')
  AND daily_capacity_minutes = 480.0;

UPDATE work_records wr
SET duration_minutes_snapshot = m.duration_minutes
FROM methods m
WHERE wr.method_id = m.id
  AND wr.duration_minutes_snapshot IS NULL
  AND m.duration_minutes IS NOT NULL;

INSERT INTO schema_migrations(version) VALUES ('2.5.42-method-duration-capacity') ON CONFLICT DO NOTHING;
