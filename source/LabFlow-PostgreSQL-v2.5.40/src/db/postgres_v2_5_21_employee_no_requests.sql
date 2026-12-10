ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_employee_no TEXT;

INSERT INTO schema_migrations(version) VALUES('2.5.21-employee-no-requests') ON CONFLICT DO NOTHING;
