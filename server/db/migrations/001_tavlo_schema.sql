-- ============================================================================
-- TAVLO PostgreSQL Schema Migration (001_tavlo_schema.sql)
-- Eight normalized tables for Customer, Business, Admin, Listings,
-- Reservations, Secure Pickup Codes, and Verification Audit Logs.
-- ============================================================================

-- Shared updated_at trigger function
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. USERS (Shared authentication & RBAC root for CUSTOMER, BUSINESS, ADMIN)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL CHECK (char_length(password_hash) > 0),
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'BUSINESS', 'ADMIN')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_users_email_valid CHECK (
    email = LOWER(BTRIM(email)) AND
    char_length(email) BETWEEN 3 AND 254 AND
    email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
  )
);

CREATE INDEX IF NOT EXISTS idx_users_role_active ON users (role, is_active);

-- 2. USER SESSIONS (Express token-based session store; only hashed tokens stored)
CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  user_agent TEXT,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_user_sessions_expiry CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_active_user
  ON user_sessions (user_id, expires_at)
  WHERE revoked_at IS NULL;

-- 3. CUSTOMER PROFILES (1:1 optional details for CUSTOMER accounts)
CREATE TABLE IF NOT EXISTS customer_profiles (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone TEXT,
  preferred_neighborhood TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. BUSINESSES (Merchant profile, optional FSSAI reference, Admin approval & suspension)
CREATE TABLE IF NOT EXISTS businesses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  business_name TEXT NOT NULL CHECK (char_length(trim(business_name)) >= 2),
  category TEXT NOT NULL,
  description TEXT,
  contact_phone TEXT,
  fssai_license_number TEXT,
  street_address TEXT NOT NULL,
  neighborhood TEXT NOT NULL,
  city TEXT NOT NULL,
  postal_code TEXT,
  approval_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by_admin_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  suspended_by_admin_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  suspended_at TIMESTAMPTZ,
  suspension_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_businesses_fssai_format
    CHECK (fssai_license_number IS NULL OR fssai_license_number ~ '^[0-9]{14}$'),
  CONSTRAINT chk_businesses_review_consistency CHECK (
    (approval_status = 'PENDING'
      AND reviewed_by_admin_id IS NULL
      AND reviewed_at IS NULL
      AND rejection_reason IS NULL) OR
    (approval_status IN ('APPROVED', 'REJECTED')
      AND reviewed_by_admin_id IS NOT NULL
      AND reviewed_at IS NOT NULL)
  ),
  CONSTRAINT chk_businesses_suspension_consistency CHECK (
    (is_suspended = FALSE
      AND suspended_by_admin_id IS NULL
      AND suspended_at IS NULL
      AND suspension_reason IS NULL) OR
    (is_suspended = TRUE
      AND suspended_by_admin_id IS NOT NULL
      AND suspended_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_businesses_fssai_license
  ON businesses (fssai_license_number)
  WHERE fssai_license_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_businesses_approval_status
  ON businesses (approval_status, is_suspended, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_businesses_neighborhood
  ON businesses (neighborhood);

-- 5. FOOD LISTINGS (BIGINT prices, food safety metadata, strict stock/status invariants)
CREATE TABLE IF NOT EXISTS food_listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (char_length(trim(title)) >= 2),
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  ingredients TEXT,
  allergens TEXT NOT NULL DEFAULT 'None declared',
  handling_notes TEXT,
  prepared_at TIMESTAMPTZ,
  use_by_at TIMESTAMPTZ,
  image_url TEXT,
  original_price_cents BIGINT NOT NULL CHECK (original_price_cents > 0),
  surplus_price_cents BIGINT NOT NULL
    CHECK (surplus_price_cents > 0 AND surplus_price_cents <= original_price_cents),
  total_quantity INTEGER NOT NULL CHECK (total_quantity > 0),
  remaining_quantity INTEGER NOT NULL
    CHECK (remaining_quantity >= 0 AND remaining_quantity <= total_quantity),
  pickup_start_at TIMESTAMPTZ NOT NULL,
  pickup_end_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'SOLD_OUT', 'ARCHIVED', 'MODERATED')),
  moderated_by_admin_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  moderated_at TIMESTAMPTZ,
  moderation_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_food_listings_id_business UNIQUE (id, business_id),
  CONSTRAINT chk_food_listings_pickup_window CHECK (pickup_end_at > pickup_start_at),
  CONSTRAINT chk_food_listings_prepared_time
    CHECK (prepared_at IS NULL OR prepared_at <= pickup_end_at),
  CONSTRAINT chk_food_listings_use_by_time CHECK (
    (use_by_at IS NULL OR use_by_at >= pickup_start_at) AND
    (prepared_at IS NULL OR use_by_at IS NULL OR use_by_at >= prepared_at)
  ),
  CONSTRAINT chk_food_listings_status_stock_sync CHECK (
    (status <> 'ACTIVE' OR remaining_quantity > 0) AND
    (status <> 'SOLD_OUT' OR remaining_quantity = 0)
  ),
  CONSTRAINT chk_food_listings_moderation_consistency CHECK (
    status <> 'MODERATED' OR (moderated_by_admin_id IS NOT NULL AND moderated_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_food_listings_public_feed
  ON food_listings (pickup_end_at, category)
  WHERE status = 'ACTIVE' AND remaining_quantity > 0;
CREATE INDEX IF NOT EXISTS idx_food_listings_business_id
  ON food_listings (business_id, created_at DESC);

-- 6. RESERVATIONS (BIGINT safe total-price arithmetic; composite FK & single restoration)
CREATE TABLE IF NOT EXISTS reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL,
  customer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  business_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents BIGINT NOT NULL CHECK (unit_price_cents > 0),
  total_price_cents BIGINT NOT NULL
    CHECK (total_price_cents > 0 AND total_price_cents = quantity::BIGINT * unit_price_cents),
  status TEXT NOT NULL DEFAULT 'RESERVED'
    CHECK (status IN ('RESERVED', 'COMPLETED', 'CANCELLED', 'EXPIRED')),
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  inventory_released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_reservations_id_business UNIQUE (id, business_id),
  CONSTRAINT fk_reservations_listing_business
    FOREIGN KEY (listing_id, business_id)
    REFERENCES food_listings(id, business_id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_reservations_lifecycle CHECK (
    (status = 'RESERVED'  AND completed_at IS NULL     AND cancelled_at IS NULL     AND inventory_released_at IS NULL) OR
    (status = 'COMPLETED' AND completed_at IS NOT NULL AND cancelled_at IS NULL     AND inventory_released_at IS NULL) OR
    (status = 'CANCELLED' AND completed_at IS NULL     AND cancelled_at IS NOT NULL AND inventory_released_at IS NOT NULL) OR
    (status = 'EXPIRED'   AND completed_at IS NULL     AND cancelled_at IS NULL     AND inventory_released_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_reservations_customer
  ON reservations (customer_user_id, reserved_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_business_status
  ON reservations (business_id, status, reserved_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_listing_reserved
  ON reservations (listing_id)
  WHERE status = 'RESERVED';

-- 7. PICKUP CODES (Composite FK guarantees business matches reservation; single-use or invalidated)
CREATE TABLE IF NOT EXISTS pickup_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL UNIQUE,
  business_id UUID NOT NULL,
  code_hash CHAR(64) NOT NULL,
  code_ciphertext TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  verified_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_pickup_codes_reservation_business
    FOREIGN KEY (reservation_id, business_id)
    REFERENCES reservations(id, business_id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_pickup_codes_terminal_state
    CHECK (NOT (consumed_at IS NOT NULL AND invalidated_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pickup_codes_business_hash
  ON pickup_codes (business_id, code_hash);
CREATE INDEX IF NOT EXISTS idx_pickup_codes_active
  ON pickup_codes (business_id, expires_at)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;

-- 8. PICKUP VERIFICATION LOGS (Bidirectional outcome/reservation consistency + single VERIFIED log)
CREATE TABLE IF NOT EXISTS pickup_verification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  reservation_id UUID,
  attempted_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  outcome TEXT NOT NULL
    CHECK (outcome IN ('VERIFIED', 'INVALID_CODE', 'ALREADY_USED', 'EXPIRED', 'CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_pickup_logs_reservation_business
    FOREIGN KEY (reservation_id, business_id)
    REFERENCES reservations(id, business_id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_pickup_logs_outcome_reservation CHECK (
    (outcome = 'INVALID_CODE' AND reservation_id IS NULL) OR
    (outcome IN ('VERIFIED', 'ALREADY_USED', 'EXPIRED', 'CANCELLED') AND reservation_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pickup_logs_verified_once
  ON pickup_verification_logs (reservation_id)
  WHERE outcome = 'VERIFIED';
CREATE INDEX IF NOT EXISTS idx_pickup_logs_business_time
  ON pickup_verification_logs (business_id, created_at DESC);

-- ============================================================================
-- TRIGGERS: TIMESTAMPS, ROLE INTEGRITY, APPROVALS, SUSPENSION & AUDIT LOGS
-- ============================================================================

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_customer_profiles_updated_at ON customer_profiles;
CREATE TRIGGER trg_customer_profiles_updated_at BEFORE UPDATE ON customer_profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_businesses_updated_at ON businesses;
CREATE TRIGGER trg_businesses_updated_at BEFORE UPDATE ON businesses
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_food_listings_updated_at ON food_listings;
CREATE TRIGGER trg_food_listings_updated_at BEFORE UPDATE ON food_listings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_reservations_updated_at ON reservations;
CREATE TRIGGER trg_reservations_updated_at BEFORE UPDATE ON reservations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Prevent role mutation on existing users
CREATE OR REPLACE FUNCTION enforce_user_integrity_and_suspension()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'User role cannot be modified after account creation.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_immutable_role ON users;
CREATE TRIGGER trg_users_immutable_role
  BEFORE UPDATE OF role ON users
  FOR EACH ROW EXECUTE FUNCTION enforce_user_integrity_and_suspension();

-- Archive ACTIVE listings when a BUSINESS user is deactivated
CREATE OR REPLACE FUNCTION cascade_business_user_deactivation()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.role = 'BUSINESS' AND OLD.is_active = TRUE AND NEW.is_active = FALSE THEN
    UPDATE food_listings
    SET status = 'ARCHIVED'
    WHERE status = 'ACTIVE'
      AND business_id IN (
        SELECT id FROM businesses WHERE owner_user_id = NEW.id
      );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_deactivate_business_listings ON users;
CREATE TRIGGER trg_users_deactivate_business_listings
  AFTER UPDATE OF is_active ON users
  FOR EACH ROW EXECUTE FUNCTION cascade_business_user_deactivation();

-- Ensure customer_profiles only reference CUSTOMER users
CREATE OR REPLACE FUNCTION enforce_customer_profile_role()
RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.user_id AND role = 'CUSTOMER'
  ) THEN
    RAISE EXCEPTION 'Customer profile must belong to a user with role CUSTOMER.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_customer_profiles_require_customer ON customer_profiles;
CREATE TRIGGER trg_customer_profiles_require_customer
  BEFORE INSERT OR UPDATE OF user_id ON customer_profiles
  FOR EACH ROW EXECUTE FUNCTION enforce_customer_profile_role();

-- Enforce business owner role, immutable ownership, and admin checks for approval/suspension
CREATE OR REPLACE FUNCTION enforce_business_integrity()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    RAISE EXCEPTION 'Business owner_user_id cannot be reassigned.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_user_id AND role = 'BUSINESS'
  ) THEN
    RAISE EXCEPTION 'Business owner must have role BUSINESS.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' OR
     NEW.approval_status IS DISTINCT FROM OLD.approval_status OR
     NEW.reviewed_by_admin_id IS DISTINCT FROM OLD.reviewed_by_admin_id OR
     NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at THEN
    IF TG_OP = 'UPDATE'
       AND OLD.reviewed_at IS NOT NULL
       AND NEW.approval_status IS DISTINCT FROM OLD.approval_status
       AND NEW.approval_status <> 'PENDING'
       AND NEW.reviewed_at IS NOT DISTINCT FROM OLD.reviewed_at THEN
      RAISE EXCEPTION 'Changing approval_status requires updating reviewed_at and reviewed_by_admin_id.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.reviewed_by_admin_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM users WHERE id = NEW.reviewed_by_admin_id AND role = 'ADMIN' AND is_active = TRUE
    ) THEN
      RAISE EXCEPTION 'Business approval or rejection requires an active ADMIN user.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR
     NEW.is_suspended IS DISTINCT FROM OLD.is_suspended OR
     NEW.suspended_by_admin_id IS DISTINCT FROM OLD.suspended_by_admin_id OR
     NEW.suspended_at IS DISTINCT FROM OLD.suspended_at THEN
    IF NEW.suspended_by_admin_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM users WHERE id = NEW.suspended_by_admin_id AND role = 'ADMIN' AND is_active = TRUE
    ) THEN
      RAISE EXCEPTION 'Business suspension requires an active ADMIN user.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_businesses_enforce_integrity ON businesses;
CREATE TRIGGER trg_businesses_enforce_integrity
  BEFORE INSERT OR UPDATE ON businesses
  FOR EACH ROW EXECUTE FUNCTION enforce_business_integrity();

-- Automatically archive ACTIVE listings if a business is suspended or loses APPROVED status
CREATE OR REPLACE FUNCTION cascade_business_restriction_to_listings()
RETURNS TRIGGER AS $$
BEGIN
  IF (OLD.approval_status = 'APPROVED' AND NEW.approval_status <> 'APPROVED')
     OR (OLD.is_suspended = FALSE AND NEW.is_suspended = TRUE) THEN
    UPDATE food_listings
    SET status = 'ARCHIVED'
    WHERE business_id = NEW.id
      AND status = 'ACTIVE';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_businesses_cascade_restriction ON businesses;
CREATE TRIGGER trg_businesses_cascade_restriction
  AFTER UPDATE OF approval_status, is_suspended ON businesses
  FOR EACH ROW EXECUTE FUNCTION cascade_business_restriction_to_listings();

-- Enforce listing ownership immutability, approved/active business publication, and admin moderation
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

  IF TG_OP = 'INSERT' OR (NEW.status = 'ACTIVE' AND OLD.status IS DISTINCT FROM 'ACTIVE') THEN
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

DROP TRIGGER IF EXISTS trg_food_listings_enforce_integrity ON food_listings;
CREATE TRIGGER trg_food_listings_enforce_integrity
  BEFORE INSERT OR UPDATE ON food_listings
  FOR EACH ROW EXECUTE FUNCTION enforce_food_listing_integrity();

-- Ensure reservations belong to active CUSTOMER users
CREATE OR REPLACE FUNCTION enforce_reservation_customer_role()
RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.customer_user_id AND role = 'CUSTOMER' AND is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'Reservations can only be created for active CUSTOMER accounts.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_reservations_require_active_customer ON reservations;
CREATE TRIGGER trg_reservations_require_active_customer
  BEFORE INSERT ON reservations
  FOR EACH ROW EXECUTE FUNCTION enforce_reservation_customer_role();

-- Ensure verification attempts are logged by the active owner of that business
CREATE OR REPLACE FUNCTION enforce_verification_log_actor()
RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM businesses b
    JOIN users u ON u.id = b.owner_user_id
    WHERE b.id = NEW.business_id
      AND b.owner_user_id = NEW.attempted_by_user_id
      AND u.role = 'BUSINESS'
      AND u.is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'Verification attempts must be performed by the active owner of the business.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pickup_logs_require_business_owner ON pickup_verification_logs;
CREATE TRIGGER trg_pickup_logs_require_business_owner
  BEFORE INSERT ON pickup_verification_logs
  FOR EACH ROW EXECUTE FUNCTION enforce_verification_log_actor();
