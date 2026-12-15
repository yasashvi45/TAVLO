-- ============================================================================
-- TAVLO Incremental Expansion Migration (002_marketplace_expansion.sql)
-- Preserves all existing 001 tables/data while adding:
--   - Versioned migrations tracking
--   - Geographic hierarchy (Country -> State -> District -> City -> Area)
--   - Multi-category & subcategory catalog + product variants
--   - Multi-branch business profiles & coordinates
--   - Private verification document metadata
--   - Persistent shopping cart & saved surplus parcels
--   - Unified multi-item / multi-business orders & status history
--   - Persistent event-driven notifications, preferences & announcements
-- ============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. GEO LOCATIONS (Multi-level administrative hierarchy managed by Admin)
CREATE TABLE IF NOT EXISTS geo_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID REFERENCES geo_locations(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('COUNTRY', 'STATE', 'DISTRICT', 'CITY', 'AREA')),
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 1),
  slug TEXT NOT NULL,
  postal_code TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_locations_level_parent_slug
  ON geo_locations (level, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), slug);
CREATE INDEX IF NOT EXISTS idx_geo_locations_parent
  ON geo_locations (parent_id, level, is_active);

-- 2. CATEGORIES & SUBCATEGORIES
CREATE TABLE IF NOT EXISTS categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  icon_name TEXT NOT NULL DEFAULT 'parcel',
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subcategories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_subcategories_cat_slug UNIQUE (category_id, slug)
);

-- 3. CUSTOMER PROFILE GEOLOCATION EXTENSIONS
ALTER TABLE customer_profiles
  ADD COLUMN IF NOT EXISTS country TEXT,
  ADD COLUMN IF NOT EXISTS state TEXT,
  ADD COLUMN IF NOT EXISTS district TEXT,
  ADD COLUMN IF NOT EXISTS city TEXT,
  ADD COLUMN IF NOT EXISTS area TEXT,
  ADD COLUMN IF NOT EXISTS postal_code TEXT,
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS search_radius_km INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS location_consent_at TIMESTAMPTZ;

-- 4. BUSINESSES GEO & VERIFICATION EXTENSIONS
ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT 'India',
  ADD COLUMN IF NOT EXISTS state TEXT,
  ADD COLUMN IF NOT EXISTS district TEXT,
  ADD COLUMN IF NOT EXISTS city_id UUID REFERENCES geo_locations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS area TEXT,
  ADD COLUMN IF NOT EXISTS area_id UUID REFERENCES geo_locations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS landmark TEXT,
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_street_address TEXT,
  ADD COLUMN IF NOT EXISTS pickup_latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_longitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_instructions TEXT,
  ADD COLUMN IF NOT EXISTS google_place_id TEXT,
  ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'PENDING';

CREATE INDEX IF NOT EXISTS idx_businesses_geo_coords
  ON businesses (latitude, longitude)
  WHERE approval_status = 'APPROVED' AND is_suspended = FALSE;
CREATE INDEX IF NOT EXISTS idx_businesses_city_area
  ON businesses (country, state, city, area);

-- 5. BUSINESS BRANCHES (Optional multi-branch locations per merchant)
CREATE TABLE IF NOT EXISTS business_branches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_name TEXT NOT NULL CHECK (char_length(trim(branch_name)) >= 2),
  contact_phone TEXT,
  street_address TEXT NOT NULL,
  area TEXT NOT NULL,
  city TEXT NOT NULL,
  district TEXT,
  state TEXT,
  country TEXT NOT NULL DEFAULT 'India',
  postal_code TEXT,
  landmark TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  operating_hours TEXT,
  pickup_instructions TEXT,
  google_place_id TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_business_branches_business
  ON business_branches (business_id, is_active);

-- 6. PRIVATE BUSINESS VERIFICATION DOCUMENTS
CREATE TABLE IF NOT EXISTS business_verification_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (
    document_type IN (
      'FSSAI_CERTIFICATE',
      'GSTIN_CERTIFICATE',
      'SHOP_ESTABLISHMENT_LICENSE',
      'TRADE_LICENSE',
      'HYGIENE_INSPECTION',
      'OWNER_ID_PROOF',
      'STOREFRONT_PHOTO'
    )
  ),
  document_number TEXT,
  storage_key TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
  status TEXT NOT NULL DEFAULT 'UPLOADED'
    CHECK (status IN ('UPLOADED', 'VERIFIED', 'REJECTED', 'EXPIRED')),
  review_notes TEXT,
  reviewed_by_admin_id UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_biz_docs_business_status
  ON business_verification_documents (business_id, status, created_at DESC);

-- 7. EXTEND FOOD LISTINGS FOR MULTI-PRODUCT CATALOG & PAUSED STATE
DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'food_listings'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%status IN%'
  LOOP
    EXECUTE format('ALTER TABLE food_listings DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE food_listings
  DROP CONSTRAINT IF EXISTS chk_food_listings_status_enum,
  ADD CONSTRAINT chk_food_listings_status_enum
    CHECK (status IN ('ACTIVE', 'PAUSED', 'SOLD_OUT', 'ARCHIVED', 'MODERATED'));

ALTER TABLE food_listings
  ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS subcategory_id UUID REFERENCES subcategories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES business_branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sku TEXT,
  ADD COLUMN IF NOT EXISTS unit_of_measure TEXT NOT NULL DEFAULT 'parcel',
  ADD COLUMN IF NOT EXISTS unit_size TEXT,
  ADD COLUMN IF NOT EXISTS dietary_labels TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS storage_instructions TEXT,
  ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_food_listings_category_id
  ON food_listings (category_id, subcategory_id);
CREATE INDEX IF NOT EXISTS idx_food_listings_branch_id
  ON food_listings (branch_id);

-- 8. PRODUCT VARIANTS (Pack sizes / portions per listing)
CREATE TABLE IF NOT EXISTS product_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES food_listings(id) ON DELETE CASCADE,
  variant_label TEXT NOT NULL CHECK (char_length(trim(variant_label)) >= 1),
  unit_size TEXT,
  sku TEXT,
  original_price_cents BIGINT NOT NULL CHECK (original_price_cents > 0),
  surplus_price_cents BIGINT NOT NULL
    CHECK (surplus_price_cents > 0 AND surplus_price_cents <= original_price_cents),
  total_quantity INTEGER NOT NULL CHECK (total_quantity > 0),
  remaining_quantity INTEGER NOT NULL
    CHECK (remaining_quantity >= 0 AND remaining_quantity <= total_quantity),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_variants_listing
  ON product_variants (listing_id, is_active);

-- 9. SAVED LISTINGS (Customer wishlist / favorites)
CREATE TABLE IF NOT EXISTS saved_listings (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES food_listings(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, listing_id)
);

-- 10. PERSISTENT SHOPPING CART
CREATE TABLE IF NOT EXISTS cart_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES food_listings(id) ON DELETE CASCADE,
  variant_id UUID REFERENCES product_variants(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 50),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cart_items_user_listing_variant
  ON cart_items (
    customer_user_id,
    listing_id,
    COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );
CREATE INDEX IF NOT EXISTS idx_cart_items_customer
  ON cart_items (customer_user_id, updated_at DESC);

-- 11. UNIFIED ORDERS, ORDER ITEMS & ORDER STATUS HISTORY
CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number TEXT NOT NULL UNIQUE,
  customer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  branch_id UUID REFERENCES business_branches(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'PLACED'
    CHECK (status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED')),
  payment_method TEXT NOT NULL DEFAULT 'PAY_AT_PICKUP',
  payment_status TEXT NOT NULL DEFAULT 'DUE_AT_PICKUP'
    CHECK (payment_status IN ('DUE_AT_PICKUP', 'COLLECTED', 'WAIVED')),
  subtotal_cents BIGINT NOT NULL CHECK (subtotal_cents > 0),
  original_total_cents BIGINT NOT NULL CHECK (original_total_cents >= subtotal_cents),
  savings_cents BIGINT NOT NULL CHECK (savings_cents >= 0),
  pickup_start_at TIMESTAMPTZ NOT NULL,
  pickup_end_at TIMESTAMPTZ NOT NULL,
  pickup_code_hash CHAR(64),
  pickup_code_ciphertext TEXT,
  pickup_code_consumed_at TIMESTAMPTZ,
  pickup_code_invalidated_at TIMESTAMPTZ,
  pickup_verified_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  customer_notes TEXT,
  rejection_reason TEXT,
  confirmed_at TIMESTAMPTZ,
  ready_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  rejected_at TIMESTAMPTZ,
  inventory_released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_business_pickup_hash
  ON orders (business_id, pickup_code_hash)
  WHERE pickup_code_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_customer_time
  ON orders (customer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_business_status
  ON orders (business_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_open_window
  ON orders (pickup_end_at)
  WHERE status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND inventory_released_at IS NULL;

CREATE TABLE IF NOT EXISTS order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES food_listings(id) ON DELETE RESTRICT,
  variant_id UUID REFERENCES product_variants(id) ON DELETE SET NULL,
  title_snapshot TEXT NOT NULL,
  variant_label_snapshot TEXT,
  unit_snapshot TEXT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents BIGINT NOT NULL CHECK (unit_price_cents > 0),
  original_price_cents BIGINT NOT NULL CHECK (original_price_cents >= unit_price_cents),
  line_total_cents BIGINT NOT NULL CHECK (line_total_cents = quantity::BIGINT * unit_price_cents),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_items_order
  ON order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_listing
  ON order_items (listing_id);

CREATE TABLE IF NOT EXISTS order_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_role TEXT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_status_history_order
  ON order_status_history (order_id, created_at ASC);

-- Link legacy reservations & verification logs cleanly to orders
ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS variant_id UUID REFERENCES product_variants(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS variant_label TEXT;

ALTER TABLE pickup_verification_logs
  ADD COLUMN IF NOT EXISTS order_id UUID REFERENCES orders(id) ON DELETE RESTRICT;

ALTER TABLE pickup_verification_logs
  DROP CONSTRAINT IF EXISTS chk_pickup_logs_outcome_reservation,
  DROP CONSTRAINT IF EXISTS chk_pickup_logs_outcome_ref,
  ADD CONSTRAINT chk_pickup_logs_outcome_ref CHECK (
    (outcome = 'INVALID_CODE' AND reservation_id IS NULL AND order_id IS NULL) OR
    (outcome IN ('VERIFIED', 'ALREADY_USED', 'EXPIRED', 'CANCELLED') AND (reservation_id IS NOT NULL OR order_id IS NOT NULL))
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_pickup_logs_order_verified_once
  ON pickup_verification_logs (order_id)
  WHERE outcome = 'VERIFIED' AND order_id IS NOT NULL;

-- 12. PERSISTENT NOTIFICATIONS, PREFERENCES & ANNOUNCEMENTS
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'BUSINESS', 'ADMIN')),
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link_path TEXT,
  entity_type TEXT,
  entity_id UUID,
  dedup_key TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_dedup
  ON notifications (user_id, dedup_key)
  WHERE dedup_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications (user_id, is_archived, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  order_updates BOOLEAN NOT NULL DEFAULT TRUE,
  pickup_reminders BOOLEAN NOT NULL DEFAULT TRUE,
  approval_updates BOOLEAN NOT NULL DEFAULT TRUE,
  stock_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  announcements BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by_admin_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (char_length(trim(title)) >= 2),
  body TEXT NOT NULL CHECK (char_length(trim(body)) >= 2),
  target_role TEXT NOT NULL DEFAULT 'ALL' CHECK (target_role IN ('ALL', 'CUSTOMER', 'BUSINESS')),
  target_country TEXT,
  target_state TEXT,
  target_city TEXT,
  target_area TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. UPDATED_AT TRIGGERS FOR NEW TABLES
DROP TRIGGER IF EXISTS trg_geo_locations_updated_at ON geo_locations;
CREATE TRIGGER trg_geo_locations_updated_at BEFORE UPDATE ON geo_locations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_categories_updated_at ON categories;
CREATE TRIGGER trg_categories_updated_at BEFORE UPDATE ON categories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_subcategories_updated_at ON subcategories;
CREATE TRIGGER trg_subcategories_updated_at BEFORE UPDATE ON subcategories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_business_branches_updated_at ON business_branches;
CREATE TRIGGER trg_business_branches_updated_at BEFORE UPDATE ON business_branches
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_business_docs_updated_at ON business_verification_documents;
CREATE TRIGGER trg_business_docs_updated_at BEFORE UPDATE ON business_verification_documents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_product_variants_updated_at ON product_variants;
CREATE TRIGGER trg_product_variants_updated_at BEFORE UPDATE ON product_variants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_cart_items_updated_at ON cart_items;
CREATE TRIGGER trg_cart_items_updated_at BEFORE UPDATE ON cart_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_orders_updated_at ON orders;
CREATE TRIGGER trg_orders_updated_at BEFORE UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_notification_preferences_updated_at ON notification_preferences;
CREATE TRIGGER trg_notification_preferences_updated_at BEFORE UPDATE ON notification_preferences
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 14. BACKFILL LEGACY RESERVATIONS INTO UNIFIED ORDERS (Idempotent)
DO $$
DECLARE
  rec RECORD;
  v_order_id UUID;
  v_order_num TEXT;
  v_order_status TEXT;
BEGIN
  FOR rec IN
    SELECT
      r.id AS reservation_id,
      r.listing_id,
      r.customer_user_id,
      r.business_id,
      r.quantity,
      r.unit_price_cents,
      r.total_price_cents,
      r.status,
      r.reserved_at,
      r.completed_at,
      r.cancelled_at,
      r.inventory_released_at,
      fl.title AS listing_title,
      fl.original_price_cents,
      fl.pickup_start_at,
      fl.pickup_end_at,
      pc.code_hash,
      pc.code_ciphertext,
      pc.consumed_at,
      pc.invalidated_at,
      pc.verified_by_user_id
    FROM reservations r
    JOIN food_listings fl ON fl.id = r.listing_id
    LEFT JOIN pickup_codes pc ON pc.reservation_id = r.id
    WHERE r.order_id IS NULL
  LOOP
    v_order_status := CASE rec.status
      WHEN 'RESERVED' THEN 'PLACED'
      WHEN 'COMPLETED' THEN 'COMPLETED'
      WHEN 'CANCELLED' THEN 'CANCELLED'
      WHEN 'EXPIRED' THEN 'EXPIRED'
      ELSE 'PLACED'
    END;

    v_order_num := 'TVL-LEG-' || UPPER(SUBSTRING(REPLACE(rec.reservation_id::text, '-', '') FROM 1 FOR 8));

    INSERT INTO orders (
      order_number,
      customer_user_id,
      business_id,
      status,
      payment_method,
      payment_status,
      subtotal_cents,
      original_total_cents,
      savings_cents,
      pickup_start_at,
      pickup_end_at,
      pickup_code_hash,
      pickup_code_ciphertext,
      pickup_code_consumed_at,
      pickup_code_invalidated_at,
      pickup_verified_by_user_id,
      completed_at,
      cancelled_at,
      inventory_released_at,
      created_at
    )
    VALUES (
      v_order_num,
      rec.customer_user_id,
      rec.business_id,
      v_order_status,
      'PAY_AT_PICKUP',
      CASE WHEN v_order_status = 'COMPLETED' THEN 'COLLECTED' ELSE 'DUE_AT_PICKUP' END,
      rec.total_price_cents,
      GREATEST(rec.total_price_cents, rec.quantity::BIGINT * rec.original_price_cents),
      GREATEST(0, (rec.quantity::BIGINT * rec.original_price_cents) - rec.total_price_cents),
      rec.pickup_start_at,
      rec.pickup_end_at,
      NULL,
      rec.code_ciphertext,
      rec.consumed_at,
      rec.invalidated_at,
      rec.verified_by_user_id,
      rec.completed_at,
      rec.cancelled_at,
      rec.inventory_released_at,
      rec.reserved_at
    )
    ON CONFLICT (order_number) DO UPDATE SET order_number = EXCLUDED.order_number
    RETURNING id INTO v_order_id;

    INSERT INTO order_items (
      order_id, listing_id, title_snapshot, unit_snapshot,
      quantity, unit_price_cents, original_price_cents, line_total_cents
    )
    SELECT
      v_order_id,
      rec.listing_id,
      rec.listing_title,
      'parcel',
      rec.quantity,
      rec.unit_price_cents,
      GREATEST(rec.unit_price_cents, rec.original_price_cents),
      rec.total_price_cents
    WHERE NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = v_order_id);

    INSERT INTO order_status_history (order_id, from_status, to_status, note, created_at)
    SELECT v_order_id, NULL, v_order_status, 'Migrated from reservation ledger', rec.reserved_at
    WHERE NOT EXISTS (SELECT 1 FROM order_status_history WHERE order_id = v_order_id);

    UPDATE reservations SET order_id = v_order_id WHERE id = rec.reservation_id;
    UPDATE pickup_verification_logs SET order_id = v_order_id WHERE reservation_id = rec.reservation_id AND order_id IS NULL;
  END LOOP;
END $$;

-- 15. SEED 14 CORE SURPLUS CATEGORIES + STARTER SUBCATEGORIES (Idempotent)
INSERT INTO categories (name, slug, description, icon_name, sort_order)
VALUES
  ('Fresh Meals', 'fresh-meals', 'Prepared chef bowls, plates, and warm daily kitchen dishes.', 'meal', 10),
  ('Bakery', 'bakery', 'Artisan breads, croissants, pastries, and baked goods.', 'bakery', 20),
  ('Fruits', 'fruits', 'Fresh orchard fruit crates, berries, and seasonal produce.', 'fruit', 30),
  ('Vegetables', 'vegetables', 'Market greens, root vegetables, and farm surplus bundles.', 'veg', 40),
  ('Dairy', 'dairy', 'Milk, yogurt, paneer, butter, and cultured dairy near best-by.', 'dairy', 50),
  ('Snacks', 'snacks', 'Savory bites, chaat packs, sandwiches, and café treats.', 'snacks', 60),
  ('Beverages', 'beverages', 'Cold-pressed juices, artisanal coffees, and bottled drinks.', 'drinks', 70),
  ('Packaged Foods', 'packaged-foods', 'Sealed pantry staples, sauces, grains, and dry mixes.', 'packaged', 80),
  ('Grocery Essentials', 'grocery-essentials', 'Everyday pantry packs, pulses, flours, and fresh staples.', 'grocery', 90),
  ('Ready-to-Cook', 'ready-to-cook', 'Marinated proteins, fresh batters, doughs, and meal kits.', 'cook', 100),
  ('Restaurant Surplus', 'restaurant-surplus', 'End-of-service chef portions from neighborhood restaurants.', 'restaurant', 110),
  ('Catering Surplus', 'catering-surplus', 'Event-grade tray portions sealed safely after service.', 'catering', 120),
  ('Bakery Surplus', 'bakery-surplus', 'Closing-hour mystery boxes and mixed bread assortments.', 'bakery-box', 130),
  ('Seasonal Offers', 'seasonal-offers', 'Festive specials and limited-run harvest surplus.', 'seasonal', 140)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO subcategories (category_id, name, slug, sort_order)
SELECT c.id, s.sub_name, s.sub_slug, s.sort_order
FROM categories c
JOIN (
  VALUES
    ('fresh-meals', 'Grain & Rice Bowls', 'grain-rice-bowls', 10),
    ('fresh-meals', 'Home-Style Thalis & Combos', 'thalis-combos', 20),
    ('bakery', 'Sourdough & Loaves', 'sourdough-loaves', 10),
    ('bakery', 'Pastries & Croissants', 'pastries-croissants', 20),
    ('fruits', 'Mixed Seasonal Fruit Box', 'mixed-fruit-box', 10),
    ('vegetables', 'Leafy Greens & Herbs', 'leafy-greens', 10),
    ('dairy', 'Artisan Cheese & Yogurt', 'cheese-yogurt', 10),
    ('snacks', 'Savory Bakery & Bites', 'savory-bites', 10),
    ('beverages', 'Cold-Pressed Juices', 'cold-pressed-juices', 10),
    ('packaged-foods', 'Sealed Pantry Packs', 'sealed-pantry-packs', 10),
    ('grocery-essentials', 'Daily Staples Crate', 'daily-staples-crate', 10),
    ('ready-to-cook', 'Fresh Batters & Meal Kits', 'fresh-batters-kits', 10),
    ('restaurant-surplus', 'Closing Chef Mystery Bag', 'chef-mystery-bag', 10),
    ('catering-surplus', 'Family Tray Portion', 'family-tray-portion', 10),
    ('bakery-surplus', 'End-of-Day Bakery Box', 'end-of-day-bakery-box', 10),
    ('seasonal-offers', 'Festive Surplus Box', 'festive-surplus-box', 10)
) AS s(cat_slug, sub_name, sub_slug, sort_order)
  ON c.slug = s.cat_slug
ON CONFLICT (category_id, slug) DO NOTHING;

-- 16. SEED STARTER GEO HIERARCHY (India & US; Admin can expand anytime)
DO $$
DECLARE
  v_india UUID;
  v_us UUID;
  v_mh UUID;
  v_ka UUID;
  v_dl UUID;
  v_ny UUID;
  v_ca UUID;
  v_mumbai_dist UUID;
  v_blr_dist UUID;
  v_nyc_dist UUID;
  v_sf_dist UUID;
  v_mumbai UUID;
  v_blr UUID;
  v_delhi UUID;
  v_nyc UUID;
  v_sf UUID;
BEGIN
  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (NULL, 'COUNTRY', 'India', 'india', 20.5937, 78.9629)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_india FROM geo_locations WHERE level = 'COUNTRY' AND slug = 'india' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (NULL, 'COUNTRY', 'United States', 'united-states', 39.8283, -98.5795)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_us FROM geo_locations WHERE level = 'COUNTRY' AND slug = 'united-states' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_india, 'STATE', 'Maharashtra', 'maharashtra', 19.7515, 75.7139)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_mh FROM geo_locations WHERE level = 'STATE' AND parent_id = v_india AND slug = 'maharashtra' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_india, 'STATE', 'Karnataka', 'karnataka', 15.3173, 75.7139)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_ka FROM geo_locations WHERE level = 'STATE' AND parent_id = v_india AND slug = 'karnataka' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_india, 'STATE', 'Delhi NCR', 'delhi-ncr', 28.7041, 77.1025)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_dl FROM geo_locations WHERE level = 'STATE' AND parent_id = v_india AND slug = 'delhi-ncr' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_us, 'STATE', 'New York', 'new-york', 40.7128, -74.0060)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_ny FROM geo_locations WHERE level = 'STATE' AND parent_id = v_us AND slug = 'new-york' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_us, 'STATE', 'California', 'california', 37.7749, -122.4194)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_ca FROM geo_locations WHERE level = 'STATE' AND parent_id = v_us AND slug = 'california' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_mh, 'DISTRICT', 'Mumbai Suburban', 'mumbai-suburban', 19.0760, 72.8777)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_mumbai_dist FROM geo_locations WHERE level = 'DISTRICT' AND parent_id = v_mh AND slug = 'mumbai-suburban' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_ka, 'DISTRICT', 'Bengaluru Urban', 'bengaluru-urban', 12.9716, 77.5946)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_blr_dist FROM geo_locations WHERE level = 'DISTRICT' AND parent_id = v_ka AND slug = 'bengaluru-urban' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_ny, 'DISTRICT', 'New York County', 'new-york-county', 40.7128, -74.0060)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_nyc_dist FROM geo_locations WHERE level = 'DISTRICT' AND parent_id = v_ny AND slug = 'new-york-county' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_ca, 'DISTRICT', 'San Francisco County', 'san-francisco-county', 37.7749, -122.4194)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_sf_dist FROM geo_locations WHERE level = 'DISTRICT' AND parent_id = v_ca AND slug = 'san-francisco-county' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_mumbai_dist, 'CITY', 'Mumbai', 'mumbai', 19.0760, 72.8777)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_mumbai FROM geo_locations WHERE level = 'CITY' AND parent_id = v_mumbai_dist AND slug = 'mumbai' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_blr_dist, 'CITY', 'Bengaluru', 'bengaluru', 12.9716, 77.5946)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_blr FROM geo_locations WHERE level = 'CITY' AND parent_id = v_blr_dist AND slug = 'bengaluru' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_dl, 'CITY', 'New Delhi', 'new-delhi', 28.6139, 77.2090)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_delhi FROM geo_locations WHERE level = 'CITY' AND parent_id = v_dl AND slug = 'new-delhi' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_nyc_dist, 'CITY', 'New York City', 'new-york-city', 40.7128, -74.0060)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_nyc FROM geo_locations WHERE level = 'CITY' AND parent_id = v_nyc_dist AND slug = 'new-york-city' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_sf_dist, 'CITY', 'San Francisco', 'san-francisco', 37.7749, -122.4194)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_sf FROM geo_locations WHERE level = 'CITY' AND parent_id = v_sf_dist AND slug = 'san-francisco' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
  VALUES
    (v_mumbai, 'AREA', 'Bandra West', 'bandra-west', '400050', 19.0596, 72.8295),
    (v_mumbai, 'AREA', 'Andheri West', 'andheri-west', '400053', 19.1363, 72.8277),
    (v_blr, 'AREA', 'Indiranagar', 'indiranagar', '560038', 12.9784, 77.6408),
    (v_blr, 'AREA', 'Koramangala', 'koramangala', '560034', 12.9352, 77.6245),
    (v_delhi, 'AREA', 'Connaught Place', 'connaught-place', '110001', 28.6315, 77.2167),
    (v_nyc, 'AREA', 'Brooklyn Heights', 'brooklyn-heights', '11201', 40.6960, -73.9933),
    (v_nyc, 'AREA', 'Greenwich Village', 'greenwich-village', '10012', 40.7336, -74.0027),
    (v_sf, 'AREA', 'Mission District', 'mission-district', '94110', 37.7599, -122.4148)
  ON CONFLICT DO NOTHING;
END $$;

-- Sync businesses geo coords defaults onto existing approved rows that don't have coordinates yet (by matching city/neighborhood name if present)
UPDATE businesses b
SET pickup_street_address = COALESCE(b.pickup_street_address, b.street_address),
    area = COALESCE(b.area, b.neighborhood),
    verification_status = CASE
      WHEN b.approval_status = 'APPROVED' THEN 'VERIFIED'
      WHEN b.approval_status = 'REJECTED' THEN 'REJECTED'
      ELSE 'PENDING'
    END
WHERE b.pickup_street_address IS NULL OR b.area IS NULL;

INSERT INTO schema_migrations (version, name)
VALUES ('002', '002_marketplace_expansion.sql')
ON CONFLICT (version) DO NOTHING;
