-- Migration 005: TAVLO Points Ledger, Personalization, City Waitlist, Draft Listings, Audit Logs & Performance Indexes
-- Strictly additive & idempotent. Preserves all existing tables and data.

-- 1. Support DRAFT listings in food_listings status constraint + update trigger so drafts don't require ACTIVE checks
ALTER TABLE food_listings
  DROP CONSTRAINT IF EXISTS chk_food_listings_status_enum,
  ADD CONSTRAINT chk_food_listings_status_enum
    CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'SOLD_OUT', 'ARCHIVED', 'MODERATED'));

CREATE OR REPLACE FUNCTION enforce_food_listing_integrity()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.business_id IS DISTINCT FROM OLD.business_id THEN
    RAISE EXCEPTION 'Food listing business_id cannot be reassigned.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'MODERATED' AND NEW.status IN ('ACTIVE', 'SOLD_OUT') THEN
    RAISE EXCEPTION 'Moderated listings cannot be reactivated.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'ACTIVE' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'ACTIVE') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM businesses b
      JOIN users u ON u.id = b.owner_user_id
      WHERE b.id = NEW.business_id
        AND b.approval_status = 'APPROVED'
        AND b.is_suspended = FALSE
        AND u.role = 'BUSINESS'
        AND u.is_active = TRUE
    ) THEN
      RAISE EXCEPTION 'Only approved, active, non-suspended businesses may publish active listings.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.status = 'MODERATED' AND (
     TG_OP = 'INSERT' OR
     OLD.status IS DISTINCT FROM 'MODERATED' OR
     NEW.moderated_by_admin_id IS DISTINCT FROM OLD.moderated_by_admin_id OR
     NEW.moderated_at IS DISTINCT FROM OLD.moderated_at
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM users WHERE id = NEW.moderated_by_admin_id AND role = 'ADMIN' AND is_active = TRUE
    ) THEN
      RAISE EXCEPTION 'Listing moderation requires an active ADMIN user.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 2. Allow PAN_CARD in business_verification_documents alongside FSSAI, GSTIN, Shop License
DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'business_verification_documents'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%document_type IN%'
  LOOP
    EXECUTE format('ALTER TABLE business_verification_documents DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE business_verification_documents
  DROP CONSTRAINT IF EXISTS chk_biz_docs_type_enum,
  ADD CONSTRAINT chk_biz_docs_type_enum CHECK (
    document_type IN (
      'FSSAI_CERTIFICATE',
      'GSTIN_CERTIFICATE',
      'PAN_CARD',
      'SHOP_ESTABLISHMENT_LICENSE',
      'TRADE_LICENSE',
      'HYGIENE_INSPECTION',
      'OWNER_ID_PROOF',
      'STOREFRONT_PHOTO'
    )
  );

-- 3. Ensure Rice, Biryani & Combos category exists cleanly
INSERT INTO categories (name, slug, description, icon_name, sort_order, is_active)
VALUES (
  'Rice, Biryani & Combos',
  'rice-biryani-combos',
  'Dum biryani, Andhra pulao, curd rice & surplus meal combos',
  'utensils',
  15,
  TRUE
)
ON CONFLICT (slug) DO NOTHING;

-- 4. TAVLO Points configuration, ledger & referrals
CREATE TABLE IF NOT EXISTS points_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  points_per_completed_order INTEGER NOT NULL DEFAULT 15 CHECK (points_per_completed_order >= 0 AND points_per_completed_order <= 1000),
  points_per_100_inr INTEGER NOT NULL DEFAULT 10 CHECK (points_per_100_inr >= 0 AND points_per_100_inr <= 500),
  referral_bonus_points INTEGER NOT NULL DEFAULT 50 CHECK (referral_bonus_points >= 0 AND referral_bonus_points <= 2000),
  min_order_cents_for_points INTEGER NOT NULL DEFAULT 5000 CHECK (min_order_cents_for_points >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_admin_id UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_points_config_active
  ON points_config (is_active)
  WHERE is_active = TRUE;

INSERT INTO points_config (
  points_per_completed_order,
  points_per_100_inr,
  referral_bonus_points,
  min_order_cents_for_points,
  is_active
)
SELECT 15, 10, 50, 5000, TRUE
WHERE NOT EXISTS (SELECT 1 FROM points_config WHERE is_active = TRUE);

CREATE TABLE IF NOT EXISTS user_referral_codes (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referral_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  referral_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'QUALIFIED', 'REVOKED')),
  qualified_order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  qualified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (referrer_user_id <> referred_user_id)
);

CREATE TABLE IF NOT EXISTS points_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL CHECK (delta <> 0),
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'ORDER_COMPLETED',
      'REFERRAL_REFERRER_BONUS',
      'REFERRAL_WELCOME_BONUS',
      'REWARD_REDEEMED',
      'ADMIN_ADJUSTMENT'
    )
  ),
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  referral_id UUID REFERENCES referral_redemptions(id) ON DELETE SET NULL,
  note TEXT,
  created_by_admin_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_points_ledger_order_event
  ON points_ledger (event_type, order_id)
  WHERE order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_points_ledger_referral_user_event
  ON points_ledger (user_id, event_type, referral_id)
  WHERE referral_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_points_ledger_user_created
  ON points_ledger (user_id, created_at DESC);

-- 5. Customer personalization: followed stores, recently viewed & dietary/allergen prefs
CREATE TABLE IF NOT EXISTS followed_businesses (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, business_id)
);

CREATE INDEX IF NOT EXISTS idx_followed_businesses_biz
  ON followed_businesses (business_id, user_id);

CREATE TABLE IF NOT EXISTS recently_viewed_listings (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES food_listings(id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, listing_id)
);

CREATE INDEX IF NOT EXISTS idx_recently_viewed_user_time
  ON recently_viewed_listings (user_id, viewed_at DESC);

ALTER TABLE customer_profiles
  ADD COLUMN IF NOT EXISTS dietary_preferences TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS excluded_allergens TEXT[] NOT NULL DEFAULT '{}';

-- 6. City launch waitlist requests
CREATE TABLE IF NOT EXISTS city_waitlist_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city_name TEXT NOT NULL CHECK (char_length(trim(city_name)) >= 2),
  area TEXT,
  email TEXT NOT NULL CHECK (char_length(trim(email)) >= 3),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_city_waitlist_city_email
  ON city_waitlist_requests (LOWER(city_name), LOWER(email));

CREATE INDEX IF NOT EXISTS idx_city_waitlist_created
  ON city_waitlist_requests (LOWER(city_name), created_at DESC);

-- 7. Admin audit logs
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
  ON admin_audit_logs (created_at DESC);

-- 8. Performance indexes for high-traffic queries
CREATE INDEX IF NOT EXISTS idx_food_listings_active_browse
  ON food_listings (pickup_end_at ASC, surplus_price_cents ASC)
  WHERE status = 'ACTIVE' AND remaining_quantity > 0;

CREATE INDEX IF NOT EXISTS idx_food_listings_biz_status_end
  ON food_listings (business_id, status, pickup_end_at);

CREATE INDEX IF NOT EXISTS idx_orders_customer_created
  ON orders (customer_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_business_status_created
  ON orders (business_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread_active
  ON notifications (user_id, created_at DESC)
  WHERE is_read = FALSE AND is_archived = FALSE;

INSERT INTO schema_migrations (version, name)
VALUES ('005', '005_tavlo_points_personalization_perf.sql')
ON CONFLICT (version) DO NOTHING;
