-- ============================================================================
-- Migration 008: Drop legacy auto-named CHECK constraints on food_listings.status
-- and business_verification_documents.document_type that survived 002/005
-- (Postgres renders IN (...) as = ANY (ARRAY[...]) in pg_get_constraintdef).
-- ============================================================================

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
      AND (
        con.conname = 'food_listings_status_check'
        OR pg_get_constraintdef(con.oid) ~* '\mstatus\M.*(ANY|IN)'
      )
      AND con.conname <> 'chk_food_listings_status_enum'
      AND con.conname <> 'chk_food_listings_status_stock_sync'
      AND con.conname <> 'chk_food_listings_moderation_consistency'
  LOOP
    EXECUTE format('ALTER TABLE food_listings DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE food_listings
  DROP CONSTRAINT IF EXISTS chk_food_listings_status_enum,
  ADD CONSTRAINT chk_food_listings_status_enum
    CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'SOLD_OUT', 'ARCHIVED', 'MODERATED'));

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
      AND (
        con.conname = 'business_verification_documents_document_type_check'
        OR pg_get_constraintdef(con.oid) ~* '\mdocument_type\M.*(ANY|IN)'
      )
      AND con.conname <> 'chk_biz_docs_type_enum'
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

INSERT INTO schema_migrations (version, name)
VALUES ('008', '008_fix_enum_constraints.sql')
ON CONFLICT (version) DO NOTHING;
