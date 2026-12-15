-- ============================================================================
-- Migration 007: Full Demo Feature Parity & Strict Sandbox Isolation
-- Non-destructive incremental upgrade adding is_demo isolation columns on
-- notifications, platform_announcements, support_tickets, points_ledger,
-- pickup_verification_logs, business_branches, business_verification_documents,
-- admin_audit_logs, city_waitlist_requests, and demo_sandbox_state JSONB table.
-- ============================================================================

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE platform_announcements
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE points_ledger
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE pickup_verification_logs
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE business_branches
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE business_verification_documents
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE admin_audit_logs
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE city_waitlist_requests
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

-- Isolate any pre-existing demo rows safely
UPDATE notifications n
SET is_demo = TRUE
FROM users u
WHERE n.user_id = u.id AND u.is_demo = TRUE;

UPDATE support_tickets st
SET is_demo = TRUE
FROM users u
WHERE st.creator_user_id = u.id AND u.is_demo = TRUE;

UPDATE points_ledger pl
SET is_demo = TRUE
FROM users u
WHERE pl.user_id = u.id AND u.is_demo = TRUE;

UPDATE business_branches bb
SET is_demo = TRUE
FROM businesses b
WHERE bb.business_id = b.id AND b.is_demo = TRUE;

UPDATE business_verification_documents bvd
SET is_demo = TRUE
FROM businesses b
WHERE bvd.business_id = b.id AND b.is_demo = TRUE;

UPDATE pickup_verification_logs pvl
SET is_demo = TRUE
FROM businesses b
WHERE pvl.business_id = b.id AND b.is_demo = TRUE;

-- Dedicated JSONB sandbox state for simulated admin previews (cities, categories, locations, points config, waitlist, audit logs)
-- so Admin Demo never modifies live production configuration tables.
CREATE TABLE IF NOT EXISTS demo_sandbox_state (
  sandbox_key TEXT PRIMARY KEY,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_demo_sandbox_state_updated_at ON demo_sandbox_state;
CREATE TRIGGER trg_demo_sandbox_state_updated_at
  BEFORE UPDATE ON demo_sandbox_state
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_notifications_demo_user
  ON notifications (is_demo, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_demo
  ON support_tickets (is_demo, status, priority, last_reply_at DESC);

CREATE INDEX IF NOT EXISTS idx_points_ledger_demo
  ON points_ledger (is_demo, user_id, created_at DESC);

INSERT INTO schema_migrations (version, name)
VALUES ('007', '007_demo_sandbox_parity.sql')
ON CONFLICT (version) DO NOTHING;
