-- Migration 006: Strict user-level demo isolation flag & index

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE users
SET is_demo = TRUE
WHERE LOWER(email) IN ('demo-customer@tavlo.local', 'demo-partner@tavlo.local')
   OR LOWER(email) LIKE 'demo-%@tavlo.local';

CREATE INDEX IF NOT EXISTS idx_users_demo_active
  ON users (is_demo, role, is_active);

INSERT INTO schema_migrations (version, name)
VALUES ('006', '006_demo_isolation_security.sql')
ON CONFLICT (version) DO NOTHING;
