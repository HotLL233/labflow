ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_no TEXT;
UPDATE users SET employee_no = NULL WHERE employee_no IS NOT NULL AND btrim(employee_no) = '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_employee_no_present
    ON users (lower(employee_no COLLATE "C"))
    WHERE employee_no IS NOT NULL AND btrim(employee_no) <> '';

CREATE TABLE IF NOT EXISTS user_employee_no_reservations (
    employee_no TEXT COLLATE "C" PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id)
);
INSERT INTO user_employee_no_reservations(employee_no, user_id)
    SELECT lower(employee_no COLLATE "C"), id FROM users WHERE employee_no IS NOT NULL
    ON CONFLICT (employee_no) DO NOTHING;
INSERT INTO schema_migrations(version) VALUES ('2.5.20-employee-no') ON CONFLICT DO NOTHING;
