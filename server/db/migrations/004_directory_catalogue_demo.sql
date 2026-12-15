-- ============================================================================
-- TAVLO Migration 004: Business Directory, Verified Product Catalogue,
-- Location Verification Pin Workflow, Unified 10 Categories & Demo Isolation
-- ============================================================================

-- 1. BUSINESS DIRECTORY ENTRIES (Discovered / Unclaimed candidate stores & partner linking)
CREATE TABLE IF NOT EXISTS business_directory_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  canonical_key TEXT NOT NULL UNIQUE,
  business_name TEXT NOT NULL CHECK (char_length(trim(business_name)) >= 2),
  display_name TEXT,
  primary_category TEXT NOT NULL,
  directory_status TEXT NOT NULL DEFAULT 'UNCLAIMED'
    CHECK (directory_status IN (
      'DISCOVERED',
      'UNCLAIMED',
      'INVITED',
      'CLAIMED',
      'VERIFICATION_PENDING',
      'VERIFIED_PARTNER',
      'REJECTED',
      'SUSPENDED'
    )),
  claimed_business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
  street_address TEXT NOT NULL,
  landmark TEXT,
  area TEXT NOT NULL,
  city TEXT NOT NULL,
  district TEXT NOT NULL,
  state TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'India',
  postal_code TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  formatted_address TEXT,
  place_id TEXT,
  geocode_source TEXT,
  location_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (location_verification_status IN (
      'UNVERIFIED',
      'ADDRESS_GEOCODED',
      'OWNER_PIN_CONFIRMED',
      'ADMIN_VERIFIED',
      'NEEDS_REVIEW'
    )),
  display_phone_public TEXT,
  hours_text TEXT,
  source_url TEXT,
  source_evidence_note TEXT,
  source_checked_at TIMESTAMPTZ,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_business_directory_entries_updated_at ON business_directory_entries;
CREATE TRIGGER trg_business_directory_entries_updated_at
  BEFORE UPDATE ON business_directory_entries
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_biz_dir_city_status
  ON business_directory_entries (is_demo, directory_status, LOWER(city));
CREATE INDEX IF NOT EXISTS idx_biz_dir_area
  ON business_directory_entries (LOWER(area));
CREATE INDEX IF NOT EXISTS idx_biz_dir_loc_status
  ON business_directory_entries (location_verification_status);

-- 2. VERIFIED PRODUCT CATALOGUE ITEMS (Strictly separate from live surplus food_listings)
CREATE TABLE IF NOT EXISTS product_catalogue_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  canonical_key TEXT NOT NULL UNIQUE,
  directory_entry_id UUID REFERENCES business_directory_entries(id) ON DELETE CASCADE,
  business_id UUID REFERENCES businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(trim(title)) >= 2),
  category TEXT NOT NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  description TEXT,
  unit_size TEXT,
  price_cents BIGINT CHECK (price_cents IS NULL OR price_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  variant_notes TEXT,
  source_url TEXT,
  source_provenance TEXT,
  image_url TEXT,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_product_catalogue_items_updated_at ON product_catalogue_items;
CREATE TRIGGER trg_product_catalogue_items_updated_at
  BEFORE UPDATE ON product_catalogue_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_catalogue_dir_entry
  ON product_catalogue_items (directory_entry_id, is_demo);
CREATE INDEX IF NOT EXISTS idx_catalogue_business
  ON product_catalogue_items (business_id, is_demo);
CREATE INDEX IF NOT EXISTS idx_catalogue_category
  ON product_catalogue_items (LOWER(category));

-- 3. NON-DESTRUCTIVE DEMO & LOCATION VERIFICATION EXTENSIONS ON CORE TABLES
ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS directory_entry_id UUID REFERENCES business_directory_entries(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS location_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN IF NOT EXISTS geocode_source TEXT,
  ADD COLUMN IF NOT EXISTS formatted_address TEXT;

ALTER TABLE food_listings
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_businesses_demo_filter
  ON businesses (is_demo, approval_status, is_suspended);
CREATE INDEX IF NOT EXISTS idx_food_listings_demo_filter
  ON food_listings (is_demo, status, pickup_end_at);

-- 4. ENSURE RAJAHMUNDRY COVERAGE ALIASES & HUKUMPETA/NEARBY LOCALITIES EXIST
UPDATE city_service_coverage
SET aliases = ARRAY['Rajahmundry', 'Rajamahendravaram', 'Rajamahedravaram', 'East Godavari'],
    is_operational = TRUE,
    launched_at = COALESCE(launched_at, NOW())
WHERE canonical_slug = 'rajahmundry';

DO $$
DECLARE
  v_india UUID;
  v_ap UUID;
  v_eg UUID;
  v_rjy UUID;
BEGIN
  SELECT id INTO v_india FROM geo_locations WHERE level = 'COUNTRY' AND slug = 'india' LIMIT 1;
  IF v_india IS NULL THEN
    INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
    VALUES (NULL, 'COUNTRY', 'India', 'india', 20.5937, 78.9629)
    RETURNING id INTO v_india;
  END IF;

  SELECT id INTO v_ap FROM geo_locations WHERE level = 'STATE' AND parent_id = v_india AND slug = 'andhra-pradesh' LIMIT 1;
  IF v_ap IS NULL THEN
    INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
    VALUES (v_india, 'STATE', 'Andhra Pradesh', 'andhra-pradesh', 15.9129, 79.7400)
    RETURNING id INTO v_ap;
  END IF;

  SELECT id INTO v_eg FROM geo_locations WHERE level = 'DISTRICT' AND parent_id = v_ap AND slug = 'east-godavari' LIMIT 1;
  IF v_eg IS NULL THEN
    INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
    VALUES (v_ap, 'DISTRICT', 'East Godavari', 'east-godavari', 17.0005, 81.8040)
    RETURNING id INTO v_eg;
  END IF;

  SELECT id INTO v_rjy FROM geo_locations WHERE level = 'CITY' AND parent_id = v_eg AND slug = 'rajahmundry' LIMIT 1;
  IF v_rjy IS NULL THEN
    INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
    VALUES (v_eg, 'CITY', 'Rajahmundry', 'rajahmundry', '533101', 17.0005, 81.8040)
    RETURNING id INTO v_rjy;
  END IF;

  INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
  VALUES
    (v_rjy, 'AREA', 'Hukumpeta', 'hukumpeta', '533107', 17.0018, 81.8124),
    (v_rjy, 'AREA', 'Aditya Nagar', 'aditya-nagar', '533107', 16.9985, 81.8082),
    (v_rjy, 'AREA', 'Navabharat Nagar', 'navabharat-nagar', '533101', 17.0030, 81.8020),
    (v_rjy, 'AREA', 'Adharsh Nagar', 'adharsh-nagar', '533101', 17.0012, 81.7985),
    (v_rjy, 'AREA', 'Morampudi', 'morampudi', '533107', 16.9936, 81.8065)
  ON CONFLICT DO NOTHING;
END $$;

-- 5. UNIFY PLATFORM CATEGORIES TO THE 10 STANDARD MARKETPLACE CATEGORIES
-- Preserve existing rows cleanly; deactivate deprecated slugs without breaking FKs.
INSERT INTO categories (name, slug, description, icon_name, sort_order, is_active)
VALUES
  ('Meals & Ready to Eat', 'meals-ready-to-eat', 'Andhra meals, biryani, curries, rice bowls, and tiffins', 'utensils', 10, TRUE),
  ('Bakery & Desserts', 'bakery-desserts', 'Fresh puffs, breads, pastries, cakes, and biscuits', 'croissant', 20, TRUE),
  ('Fruits', 'fruits', 'Seasonal orchard fruits, bananas, mangoes, and cut packs', 'apple', 30, TRUE),
  ('Vegetables', 'vegetables', 'Market greens, gourds, drumsticks, and cooking vegetables', 'carrot', 40, TRUE),
  ('Dairy & Eggs', 'dairy-eggs', 'Fresh milk, curd, paneer, ghee, butter, and farm eggs', 'milk', 50, TRUE),
  ('Snacks & Savouries', 'snacks-savouries', 'Samosas, punugulu, murukku, janthikalu, chekodi, and mixture', 'cookie', 60, TRUE),
  ('Beverages', 'beverages', 'Filter coffee, tea, lassi, juices, and cold refreshments', 'coffee', 70, TRUE),
  ('Groceries & Essentials', 'groceries-essentials', 'Staple grains, pulses, flours, spices, and pantry essentials', 'shopping-basket', 80, TRUE),
  ('Sweets & Confectionery', 'sweets-confectionery', 'Traditional laddus, putharekulu, kaja, halwa, and festive sweets', 'candy', 90, TRUE),
  ('Surplus Combos & Food Boxes', 'surplus-combos-food-boxes', 'Curated takeaway food boxes and value surplus bundles', 'package', 100, TRUE)
ON CONFLICT (slug) DO UPDATE
  SET name = EXCLUDED.name,
      description = EXCLUDED.description,
      icon_name = EXCLUDED.icon_name,
      sort_order = EXCLUDED.sort_order,
      is_active = TRUE;

UPDATE categories
SET is_active = FALSE
WHERE slug NOT IN (
  'meals-ready-to-eat',
  'bakery-desserts',
  'fruits',
  'vegetables',
  'dairy-eggs',
  'snacks-savouries',
  'beverages',
  'groceries-essentials',
  'sweets-confectionery',
  'surplus-combos-food-boxes'
);

-- Non-destructive category name alignment on any existing listings
UPDATE food_listings
SET category = CASE LOWER(TRIM(category))
  WHEN 'fresh meals' THEN 'Meals & Ready to Eat'
  WHEN 'prepared kitchen' THEN 'Meals & Ready to Eat'
  WHEN 'bakery' THEN 'Bakery & Desserts'
  WHEN 'bakery & pastry' THEN 'Bakery & Desserts'
  WHEN 'dairy' THEN 'Dairy & Eggs'
  WHEN 'snacks' THEN 'Snacks & Savouries'
  WHEN 'sweets' THEN 'Sweets & Confectionery'
  WHEN 'groceries' THEN 'Groceries & Essentials'
  WHEN 'neighborhood grocer' THEN 'Groceries & Essentials'
  WHEN 'produce market' THEN 'Vegetables'
  WHEN 'cafe & deli' THEN 'Beverages'
  WHEN 'combo boxes' THEN 'Surplus Combos & Food Boxes'
  ELSE category
END
WHERE LOWER(TRIM(category)) IN (
  'fresh meals',
  'prepared kitchen',
  'bakery',
  'bakery & pastry',
  'dairy',
  'snacks',
  'sweets',
  'groceries',
  'neighborhood grocer',
  'produce market',
  'cafe & deli',
  'combo boxes'
);

UPDATE food_listings fl
SET category_id = c.id
FROM categories c
WHERE LOWER(fl.category) = LOWER(c.name)
  AND fl.category_id IS DISTINCT FROM c.id;

INSERT INTO schema_migrations (version, name)
VALUES ('004', '004_directory_catalogue_demo.sql')
ON CONFLICT (version) DO NOTHING;
