CREATE TABLE IF NOT EXISTS user_tour_states (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    state_json JSONB NOT NULL DEFAULT '{"version":1,"dismissed":false,"completed_chapters":[]}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tour_chapters (
    chapter_id TEXT PRIMARY KEY,
    is_builtin BOOLEAN NOT NULL DEFAULT FALSE,
    title TEXT NOT NULL,
    tag TEXT NOT NULL DEFAULT '操作向导',
    description TEXT NOT NULL DEFAULT '',
    require_perms JSONB NOT NULL DEFAULT '[]'::jsonb,
    steps_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    include_in_auto_flow BOOLEAN NOT NULL DEFAULT FALSE,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INTEGER NOT NULL DEFAULT 100,
    revision_no INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tour_chapter_revisions (
    id BIGSERIAL PRIMARY KEY,
    chapter_id TEXT NOT NULL,
    revision_no INTEGER NOT NULL,
    is_builtin BOOLEAN NOT NULL DEFAULT FALSE,
    snapshot_json JSONB NOT NULL,
    change_note TEXT NOT NULL DEFAULT '',
    saved_by TEXT NOT NULL DEFAULT '',
    saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tour_chapter_revisions_lookup
    ON tour_chapter_revisions (chapter_id, revision_no DESC, id DESC);

INSERT INTO schema_migrations(version)
VALUES ('2.5.50-tour-system')
ON CONFLICT DO NOTHING;
