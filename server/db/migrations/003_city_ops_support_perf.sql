-- ============================================================================
-- TAVLO Migration 003: City-Based Operations, Support Tickets & Performance
-- Non-destructive incremental upgrade preserving all existing data and users.
-- ============================================================================

-- 1. CITY SERVICE COVERAGE (Controls operational launch & expansion cities)
CREATE TABLE IF NOT EXISTS city_service_coverage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country TEXT NOT NULL DEFAULT 'India',
  state TEXT NOT NULL,
  district TEXT,
  city_name TEXT NOT NULL CHECK (char_length(trim(city_name)) >= 2),
  canonical_slug TEXT NOT NULL UNIQUE,
  aliases TEXT[] NOT NULL DEFAULT '{}',
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  default_radius_km INTEGER NOT NULL DEFAULT 15 CHECK (default_radius_km >= 1 AND default_radius_km <= 100),
  currency_code TEXT NOT NULL DEFAULT 'INR',
  is_operational BOOLEAN NOT NULL DEFAULT FALSE,
  launched_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_city_service_coverage_updated_at ON city_service_coverage;
CREATE TRIGGER trg_city_service_coverage_updated_at
  BEFORE UPDATE ON city_service_coverage
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_city_service_coverage_operational
  ON city_service_coverage (is_operational, city_name);

-- Seed Rajahmundry as the initial active launch city + inactive expansion pipeline cities
INSERT INTO city_service_coverage (
  country, state, district, city_name, canonical_slug, aliases,
  latitude, longitude, default_radius_km, currency_code, is_operational, launched_at, notes
)
VALUES
  (
    'India', 'Andhra Pradesh', 'East Godavari', 'Rajahmundry', 'rajahmundry',
    ARRAY['Rajahmundry', 'Rajamahendravaram', 'Rajamahedravaram', 'East Godavari'],
    17.0005, 81.8040, 18, 'INR', TRUE, NOW(),
    'Primary TAVLO launch city along the Godavari corridor.'
  ),
  (
    'India', 'Andhra Pradesh', 'Visakhapatnam', 'Visakhapatnam', 'visakhapatnam',
    ARRAY['Visakhapatnam', 'Vizag'],
    17.6868, 83.2185, 18, 'INR', FALSE, NULL,
    'Coastal Andhra Phase 2 expansion city.'
  ),
  (
    'India', 'Andhra Pradesh', 'NTR', 'Vijayawada', 'vijayawada',
    ARRAY['Vijayawada', 'Bezawada'],
    16.5062, 80.6480, 15, 'INR', FALSE, NULL,
    'Krishna corridor Phase 2 expansion city.'
  ),
  (
    'India', 'Telangana', 'Hyderabad', 'Hyderabad', 'hyderabad',
    ARRAY['Hyderabad', 'Secunderabad'],
    17.3850, 78.4867, 20, 'INR', FALSE, NULL,
    'Upcoming Telangana metro launch.'
  ),
  (
    'India', 'Karnataka', 'Bengaluru Urban', 'Bengaluru', 'bengaluru',
    ARRAY['Bengaluru', 'Bangalore'],
    12.9716, 77.5946, 20, 'INR', FALSE, NULL,
    'Upcoming Karnataka expansion.'
  ),
  (
    'India', 'Maharashtra', 'Mumbai Suburban', 'Mumbai', 'mumbai',
    ARRAY['Mumbai', 'Bombay'],
    19.0760, 72.8777, 20, 'INR', FALSE, NULL,
    'Upcoming Maharashtra expansion.'
  ),
  (
    'India', 'Delhi NCR', 'New Delhi', 'New Delhi', 'new-delhi',
    ARRAY['New Delhi', 'Delhi'],
    28.6139, 77.2090, 20, 'INR', FALSE, NULL,
    'Upcoming NCR expansion.'
  )
ON CONFLICT (canonical_slug) DO NOTHING;

-- 2. SEED RAJAHMUNDRY GEO_LOCATIONS HIERARCHY & LOCALITIES (Idempotent)
DO $$
DECLARE
  v_india UUID;
  v_ap UUID;
  v_eg UUID;
  v_rjy UUID;
BEGIN
  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (NULL, 'COUNTRY', 'India', 'india', 20.5937, 78.9629)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_india FROM geo_locations WHERE level = 'COUNTRY' AND slug = 'india' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_india, 'STATE', 'Andhra Pradesh', 'andhra-pradesh', 15.9129, 79.7400)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_ap FROM geo_locations WHERE level = 'STATE' AND parent_id = v_india AND slug = 'andhra-pradesh' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
  VALUES (v_ap, 'DISTRICT', 'East Godavari', 'east-godavari', 17.0005, 81.8040)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_eg FROM geo_locations WHERE level = 'DISTRICT' AND parent_id = v_ap AND slug = 'east-godavari' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
  VALUES (v_eg, 'CITY', 'Rajahmundry', 'rajahmundry', '533101', 17.0005, 81.8040)
  ON CONFLICT DO NOTHING;
  SELECT id INTO v_rjy FROM geo_locations WHERE level = 'CITY' AND parent_id = v_eg AND slug = 'rajahmundry' LIMIT 1;

  INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
  VALUES
    (v_rjy, 'AREA', 'Danavaipeta', 'danavaipeta', '533103', 17.0085, 81.7924),
    (v_rjy, 'AREA', 'Tilak Road', 'tilak-road', '533101', 17.0021, 81.7896),
    (v_rjy, 'AREA', 'Morampudi', 'morampudi', '533107', 16.9936, 81.8065),
    (v_rjy, 'AREA', 'Quarry Market', 'quarry-market', '533101', 17.0044, 81.7848),
    (v_rjy, 'AREA', 'Prakash Nagar', 'prakash-nagar', '533103', 17.0124, 81.7950),
    (v_rjy, 'AREA', 'Kotipalli', 'kotipalli', '533101', 16.9994, 81.7782),
    (v_rjy, 'AREA', 'Lalacheruvu', 'lalacheruvu', '533106', 17.0185, 81.8025),
    (v_rjy, 'AREA', 'Balajipeta', 'balajipeta', '533107', 17.0052, 81.7876),
    (v_rjy, 'AREA', 'Bommuru', 'bommuru', '533124', 16.9765, 81.8091),
    (v_rjy, 'AREA', 'Diwancheruvu', 'diwancheruvu', '533102', 17.0394, 81.8321),
    (v_rjy, 'AREA', 'Sivalayam', 'sivalayam', '533107', 17.0050, 81.7868)
  ON CONFLICT DO NOTHING;
END $$;

-- 3. NON-DESTRUCTIVE GEO BACKFILL FOR EXISTING RAJAHMUNDRY / EAST GODAVARI MERCHANTS
-- Only fills NULL state, district, or coordinate fields; preserves all merchant names, cities, and user data.
UPDATE businesses
SET state = COALESCE(state, 'Andhra Pradesh'),
    district = COALESCE(district, 'East Godavari'),
    latitude = COALESCE(latitude, 17.0052),
    longitude = COALESCE(longitude, 81.7876),
    pickup_latitude = COALESCE(pickup_latitude, latitude, 17.0052),
    pickup_longitude = COALESCE(pickup_longitude, longitude, 81.7876)
WHERE (
    city ILIKE '%rajahmund%'
    OR city ILIKE '%rajamahe%'
    OR city ILIKE '%east godavari%'
    OR street_address ILIKE '%rajamahe%'
    OR street_address ILIKE '%rajahmund%'
    OR postal_code LIKE '53310%'
  )
  AND (latitude IS NULL OR longitude IS NULL OR pickup_latitude IS NULL OR pickup_longitude IS NULL OR state IS NULL OR district IS NULL);

-- 4. SUPPORT TICKETS SYSTEM (Customer & Business inquiries + Admin resolution queue)
CREATE TABLE IF NOT EXISTS support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number TEXT NOT NULL UNIQUE,
  creator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  creator_role TEXT NOT NULL CHECK (creator_role IN ('CUSTOMER', 'BUSINESS')),
  business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  city TEXT,
  category TEXT NOT NULL CHECK (category IN (
    'ORDER_ISSUE',
    'PICKUP_VERIFICATION',
    'PRODUCT_QUALITY',
    'ACCOUNT_ACCESS',
    'BUSINESS_VERIFICATION',
    'CITY_EXPANSION',
    'GENERAL'
  )),
  priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
  subject TEXT NOT NULL CHECK (char_length(trim(subject)) >= 3 AND char_length(subject) <= 180),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER', 'RESOLVED', 'CLOSED')),
  assigned_admin_id UUID REFERENCES users(id) ON DELETE SET NULL,
  last_reply_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_support_tickets_updated_at ON support_tickets;
CREATE TRIGGER trg_support_tickets_updated_at
  BEFORE UPDATE ON support_tickets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_support_tickets_creator
  ON support_tickets (creator_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_queue
  ON support_tickets (status, priority, last_reply_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_city
  ON support_tickets (city, status);

CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  sender_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('CUSTOMER', 'BUSINESS', 'ADMIN')),
  message TEXT NOT NULL CHECK (char_length(trim(message)) >= 1 AND char_length(message) <= 4000),
  is_internal_note BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_messages_ticket
  ON support_ticket_messages (ticket_id, created_at ASC);

CREATE TABLE IF NOT EXISTS support_ticket_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  message_id UUID REFERENCES support_ticket_messages(id) ON DELETE CASCADE,
  uploaded_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_attachments_ticket
  ON support_ticket_attachments (ticket_id, created_at ASC);

-- 5. PERFORMANCE INDEXES ON HIGH-TRAFFIC MARKETPLACE TABLES
CREATE INDEX IF NOT EXISTS idx_food_listings_active_browse
  ON food_listings (status, pickup_end_at, is_featured DESC, category)
  WHERE status = 'ACTIVE' AND remaining_quantity > 0;

CREATE INDEX IF NOT EXISTS idx_orders_customer_recent
  ON orders (customer_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_business_status
  ON orders (business_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_businesses_approved_city
  ON businesses (approval_status, is_suspended, LOWER(city))
  WHERE approval_status = 'APPROVED' AND is_suspended = FALSE;

CREATE INDEX IF NOT EXISTS idx_notifications_user_inbox
  ON notifications (user_id, is_archived, is_read, created_at DESC);

INSERT INTO schema_migrations (version, name)
VALUES ('003', '003_city_ops_support_perf.sql')
ON CONFLICT (version) DO NOTHING;
