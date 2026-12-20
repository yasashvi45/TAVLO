import crypto from 'crypto';
import type {PoolClient} from 'pg';
import {queryDb, withTransaction} from '../config/db.ts';
import {isPersistentStorageConfigured} from '../config/env.ts';
import {storePrivateVerificationDocument} from './documentStorage.ts';
import {forwardGeocodeAddress} from './geoService.ts';
import {
  encryptDemoPickupCode,
  generatePickupCode,
  hashDemoPickupCode,
  hashPassword,
} from '../utils/crypto.ts';

interface DirectorySeedInput {
  canonicalKey: string;
  businessName: string;
  displayName?: string;
  primaryCategory: string;
  directoryStatus?: string;
  streetAddress: string;
  landmark?: string | null;
  area: string;
  city: string;
  district: string;
  state: string;
  country: string;
  postalCode?: string | null;
  fallbackLat?: number;
  fallbackLng?: number;
  locationVerificationStatus?: 'UNVERIFIED' | 'ADDRESS_GEOCODED' | 'OWNER_PIN_CONFIRMED' | 'ADMIN_VERIFIED' | 'NEEDS_REVIEW';
  displayPhonePublic?: string | null;
  hoursText?: string | null;
  sourceUrl?: string | null;
  sourceEvidenceNote: string;
  geocodeQuery: string;
}

const RAJAHMUNDRY_DIRECTORY_SEEDS: DirectorySeedInput[] = [
  {
    canonicalKey: 'dmart-hukumpeta-nh16',
    businessName: 'DMart',
    displayName: 'DMart (NH-16 / Hukumpeta)',
    primaryCategory: 'Groceries & Essentials',
    streetAddress: 'NH-16, Aditya Nagar, Hukumpeta, Rajamahendravaram',
    landmark: 'NH-16 Corridor, Hukumpeta',
    area: 'Hukumpeta',
    city: 'Rajahmundry',
    district: 'East Godavari',
    state: 'Andhra Pradesh',
    country: 'India',
    postalCode: '533107',
    fallbackLat: 17.0028,
    fallbackLng: 81.8135,
    sourceUrl: 'https://www.dmart.in/',
    sourceEvidenceNote:
      'Verified DMart retail hypermarket on NH-16 / Aditya Nagar / Hukumpeta (PIN 533107). Unclaimed directory store — not yet a TAVLO partner.',
    geocodeQuery: 'DMart, NH 16, Aditya Nagar, Hukumpeta, Rajamahendravaram, Andhra Pradesh 533107, India',
  },
  {
    canonicalKey: 'jyothis-sks-bakery-hukumpeta',
    businessName: "Jyothi's SKS Bakery & Food Court",
    displayName: "Jyothi's SKS Bakery & Food Court",
    primaryCategory: 'Bakery & Desserts',
    streetAddress: 'East Railway Station Rd, Adharsh Nagar, Navabharat Nagar, Hukumpeta',
    landmark: 'East Railway Station Road, Adharsh Nagar',
    area: 'Hukumpeta',
    city: 'Rajahmundry',
    district: 'East Godavari',
    state: 'Andhra Pradesh',
    country: 'India',
    postalCode: '533101',
    fallbackLat: 17.0019,
    fallbackLng: 81.8054,
    sourceEvidenceNote:
      'Neighborhood bakery & food court on E Railway Station Rd serving Adharsh Nagar, Navabharat Nagar, and Hukumpeta. Not yet a TAVLO partner.',
    geocodeQuery: 'Adharsh Nagar, East Railway Station Road, Hukumpeta, Rajamahendravaram, Andhra Pradesh 533101, India',
  },
  {
    canonicalKey: 'kumbakonam-degree-coffee-morampudi',
    businessName: 'Kumbakonam Degree Coffee',
    displayName: 'Kumbakonam Degree Coffee (Morampudi Junction)',
    primaryCategory: 'Beverages',
    streetAddress: 'NH 216A, Aditya Nagar, Morampudi Junction, Rajamahendravaram',
    landmark: 'Morampudi Junction, NH 216A',
    area: 'Morampudi',
    city: 'Rajahmundry',
    district: 'East Godavari',
    state: 'Andhra Pradesh',
    country: 'India',
    postalCode: '533103',
    fallbackLat: 16.9949,
    fallbackLng: 81.8075,
    sourceEvidenceNote:
      'South Indian degree filter coffee outlet at Morampudi Junction / NH 216A (533103). Not yet a TAVLO partner.',
    geocodeQuery: 'Morampudi Junction, NH 216A, Aditya Nagar, Rajamahendravaram, Andhra Pradesh 533103, India',
  },
  {
    canonicalKey: 'ram-sais-tea-time-navabharat',
    businessName: "Ram Sai's Tea Time",
    displayName: "Ram Sai's Tea Time",
    primaryCategory: 'Beverages',
    streetAddress: 'East Railway Station Rd, Navabharat Nagar, Rajamahendravaram',
    landmark: 'East Railway Station Road',
    area: 'Navabharat Nagar',
    city: 'Rajahmundry',
    district: 'East Godavari',
    state: 'Andhra Pradesh',
    country: 'India',
    postalCode: '533101',
    fallbackLat: 17.0029,
    fallbackLng: 81.8012,
    sourceEvidenceNote:
      'Tea & evening snacks outlet on East Railway Station Rd, Navabharat Nagar (533101). Not yet a TAVLO partner.',
    geocodeQuery: 'East Railway Station Road, Navabharat Nagar, Rajamahendravaram, Andhra Pradesh 533101, India',
  },
  {
    canonicalKey: 'lakshmi-narayana-kirana-hukumpeta',
    businessName: 'LAKSHMI NARAYANA KIRANA',
    displayName: 'Lakshmi Narayana Kirana',
    primaryCategory: 'Groceries & Essentials',
    streetAddress: 'Shop No. 1, Hukumpeta, Aditya Nagar / Navabharat Nagar, Rajamahendravaram',
    landmark: 'Hukumpeta / Aditya Nagar Main Road',
    area: 'Hukumpeta',
    city: 'Rajahmundry',
    district: 'East Godavari',
    state: 'Andhra Pradesh',
    country: 'India',
    postalCode: '533107',
    fallbackLat: 17.0015,
    fallbackLng: 81.8108,
    sourceEvidenceNote:
      'Neighborhood kirana and household staples counter at Shop No. 1, Hukumpeta / Aditya Nagar. Not yet a TAVLO partner.',
    geocodeQuery: 'Hukumpeta, Aditya Nagar, Rajamahendravaram, Andhra Pradesh 533107, India',
  },
  {
    canonicalKey: 'teamart-hukumpeta-candidate',
    businessName: 'TeaMart',
    displayName: 'TeaMart (Unconfirmed Candidate)',
    primaryCategory: 'Beverages',
    streetAddress: 'Mutyala Rajjapa Complex, Beside DMart, NH-16, Hukumpeta',
    landmark: 'Mutyala Rajjapa Complex, beside DMart NH-16',
    area: 'Hukumpeta',
    city: 'Rajahmundry',
    district: 'East Godavari',
    state: 'Andhra Pradesh',
    country: 'India',
    postalCode: '533107',
    fallbackLat: 17.0026,
    fallbackLng: 81.8132,
    locationVerificationStatus: 'NEEDS_REVIEW',
    sourceEvidenceNote:
      'Ambiguous storefront note: candidate data references "TeaMart" at Mutyala Rajjapa Complex beside DMart NH-16, but independent brand confirmation is unverified. Flagged for admin review.',
    geocodeQuery: 'Mutyala Rajjapa Complex, Hukumpeta, Rajamahendravaram, Andhra Pradesh 533107, India',
  },
  {
    canonicalKey: 'js-bakery-morampudi-candidate',
    businessName: 'JS BAKERY',
    displayName: 'JS Bakery (Branch Conflict Review)',
    primaryCategory: 'Bakery & Desserts',
    streetAddress: 'Bommuru Road, Morampudi, Rajamahendravaram',
    landmark: 'Bommuru Rd, Morampudi',
    area: 'Morampudi',
    city: 'Rajahmundry',
    district: 'East Godavari',
    state: 'Andhra Pradesh',
    country: 'India',
    postalCode: '533103',
    fallbackLat: 16.9905,
    fallbackLng: 81.8072,
    locationVerificationStatus: 'NEEDS_REVIEW',
    sourceEvidenceNote:
      'Conflicting branch evidence: local note places JS Bakery in Hukumpeta, whereas public directories list Bommuru Road, Morampudi (533103). Exact branch requires owner/admin confirmation.',
    geocodeQuery: 'Bommuru Road, Morampudi, Rajamahendravaram, Andhra Pradesh 533103, India',
  },
  {
    canonicalKey: 'bhaktanjaneya-tapeswaram-sweets-morampudi',
    businessName: "Sri Sai Bhaktanjaneya's Tapeswaram Sweets",
    displayName: "Sri Sai Bhaktanjaneya's Tapeswaram Sweets (Morampudi Center)",
    primaryCategory: 'Sweets & Confectionery',
    streetAddress: 'Morampudi Center, Rajamahendravaram',
    landmark: 'Morampudi Center',
    area: 'Morampudi',
    city: 'Rajahmundry',
    district: 'East Godavari',
    state: 'Andhra Pradesh',
    country: 'India',
    postalCode: '533107',
    fallbackLat: 16.9936,
    fallbackLng: 81.8065,
    displayPhonePublic: '+91 90302 74345',
    sourceUrl: 'https://www.bhaktanjaneyasweets.in/contact',
    sourceEvidenceNote:
      'Official verified location: Morampudi Center, Rajamahendravaram, Andhra Pradesh 533107 (+91 90302 74345). Any separate Hukumpeta branch remains unconfirmed.',
    geocodeQuery: 'Morampudi Center, Rajamahendravaram, Andhra Pradesh 533107, India',
  },
];

interface CatalogueSeedInput {
  canonicalKey: string;
  title: string;
  category: string;
  unitSize: string;
  priceRupees: number;
  description: string;
  variantNotes?: string;
}

const BHAKTANJANEYA_CATALOGUE_ITEMS: CatalogueSeedInput[] = [
  {canonicalKey: 'bkt-bobbatlu', title: 'Bobbatlu', category: 'Sweets & Confectionery', unitSize: '250 g (5 pcs)', priceRupees: 90, description: 'Traditional Andhra sweet flatbread stuffed with chana dal and jaggery.'},
  {canonicalKey: 'bkt-boondi-achhu', title: 'Boondi Achhu', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 85, description: 'Crunchy jaggery-glazed sweet boondi square slab.'},
  {canonicalKey: 'bkt-chitti-kaja', title: 'Chitti Kaja', category: 'Sweets & Confectionery', unitSize: '500 g', priceRupees: 180, description: 'Mini layered crispy pastries soaked in pure sugar syrup.'},
  {canonicalKey: 'bkt-gottam-kaja', title: 'Gottam Kaja', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 85, description: 'Hollow cylindrical East Godavari pastry filled with rich sugar syrup.'},
  {canonicalKey: 'bkt-madugula-halwa', title: 'Madugula Halwa', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 180, description: 'Slow-cooked wheat milk halwa generously garnished with roasted dry fruits.'},
  {canonicalKey: 'bkt-mamidi-tandra', title: 'Mamidi Tandra (Mango Jelly)', category: 'Sweets & Confectionery', unitSize: '350 g box (8 pcs)', priceRupees: 70, description: 'Sun-dried Godavari mango fruit leather cuts.'},
  {canonicalKey: 'bkt-tapeswaram-kaja', title: 'Tapeswaram Kaja', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 80, description: 'Signature Tapeswaram-style multi-layered golden kaja.'},
  {canonicalKey: 'bkt-boondi-laddu', title: 'Boondi Laddu', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 85, description: 'Classic ghee boondi laddu studded with cashews and raisins.'},
  {canonicalKey: 'bkt-df-putharekulu-bellam', title: 'Dry Fruit Putharekulu (Bellam)', category: 'Sweets & Confectionery', unitSize: 'Box of 10', priceRupees: 200, description: 'Paper-thin rice starch wafers rolled with jaggery, ghee, and crushed dry fruits.'},
  {canonicalKey: 'bkt-df-putharekulu-sugar', title: 'Dry Fruit Putharekulu (Sugar)', category: 'Sweets & Confectionery', unitSize: 'Box of 10', priceRupees: 200, description: 'Crisp Atreyapuram-style putharekulu folded with powdered sugar, ghee, and dry fruits.'},
  {canonicalKey: 'bkt-kalakad-roast', title: 'Kalakad (Roast)', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 160, description: 'Caramelized milk cake roasted slowly for a deep toasted richness.'},
  {canonicalKey: 'bkt-bellam-halwa', title: 'Bellam Halwa', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 95, description: 'Rich jaggery-sweetened Godavari specialty halwa.'},
  {canonicalKey: 'bkt-bellam-sunnundalu', title: 'Bellam Sunnundalu (Dry Fruit Mix)', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 145, description: 'Roasted urad dal laddus blended with pure jaggery, ghee, and dry fruits.'},
  {canonicalKey: 'bkt-special-putharekulu', title: 'Bhaktanjaneya Special Putharekulu', category: 'Sweets & Confectionery', unitSize: 'Box of 10', priceRupees: 360, description: 'Premium extra-nut festive dry fruit putharekulu pack.'},
  {canonicalKey: 'bkt-dry-fruit-laddu', title: 'Dry Fruit Laddu', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 160, description: 'Nutrient-dense date, fig, almond, and cashew laddus.'},
  {canonicalKey: 'bkt-kobbari-karjikai', title: 'Kobbari Karjikai (Bellam)', category: 'Sweets & Confectionery', unitSize: '250 g', priceRupees: 90, description: 'Crisp crescent pastries filled with grated coconut and jaggery.'},
  {canonicalKey: 'bkt-paneer-jalebi', title: 'Paneer Jalebi', category: 'Sweets & Confectionery', unitSize: '500 g', priceRupees: 280, description: 'Soft khoya and fresh paneer coils dipped in aromatic cardamom syrup.'},
  {canonicalKey: 'bkt-verusenaga-vundalu', title: 'Verusenaga Vundalu', category: 'Sweets & Confectionery', unitSize: '200 g box', priceRupees: 90, description: 'Crunchy roasted peanut and jaggery chikki balls.'},
  {canonicalKey: 'bkt-garuku-janthikalu', title: 'Garuku Janthikalu', category: 'Snacks & Savouries', unitSize: '200 g packet', priceRupees: 90, description: 'Crisp traditional Andhra rice-flour and ajwain murukku spirals.'},
  {canonicalKey: 'bkt-pesarapappu-chekodi', title: 'Pesarapappu Chekodi', category: 'Snacks & Savouries', unitSize: '200 g', priceRupees: 90, description: 'Crunchy moong-dal studded spiced ring savoury snack.'},
  {canonicalKey: 'bkt-agra-mixture', title: 'Agra Mixture', category: 'Snacks & Savouries', unitSize: '250 g', priceRupees: 90, description: 'Sweet-and-spicy dry fruit, sev, and boondi festive mixture.'},
  {canonicalKey: 'bkt-diwali-499', title: 'Diwali 499 Combo', category: 'Surplus Combos & Food Boxes', unitSize: 'Gift Box', priceRupees: 499, description: 'Assorted festive Tapeswaram sweets and savoury snack box.'},
  {canonicalKey: 'bkt-diwali-799', title: 'Diwali 799 Combo', category: 'Surplus Combos & Food Boxes', unitSize: 'Large Gift Box', priceRupees: 799, description: 'Grand festive assorted sweets, putharekulu, and dry fruit gift box.'},
];

let launchSeedPromise: Promise<void> | null = null;

async function geocodeDirectorySeedsIfNeeded(): Promise<void> {
  const pendingGeo = await queryDb<{
    id: string;
    canonical_key: string;
    street_address: string;
    area: string;
    city: string;
    state: string;
    postal_code: string | null;
    location_verification_status: string;
  }>(
    `SELECT id, canonical_key, street_address, area, city, state, postal_code, location_verification_status
     FROM business_directory_entries
     WHERE is_demo = FALSE
       AND (place_id IS NULL OR latitude IS NULL OR longitude IS NULL)`,
  );

  for (const row of pendingGeo.rows) {
    const seed = RAJAHMUNDRY_DIRECTORY_SEEDS.find((s) => s.canonicalKey === row.canonical_key);
    const query =
      seed?.geocodeQuery ||
      `${row.street_address}, ${row.area}, ${row.city}, ${row.state} ${row.postal_code || ''}, India`;
    try {
      const results = await forwardGeocodeAddress(query, 'IN');
      const top = results[0];
      if (top && Number.isFinite(top.latitude) && Number.isFinite(top.longitude)) {
        const nextLocStatus =
          row.location_verification_status === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : 'ADDRESS_GEOCODED';
        await queryDb(
          `UPDATE business_directory_entries
           SET latitude = $1,
               longitude = $2,
               formatted_address = COALESCE($3, formatted_address),
               place_id = COALESCE($4, place_id),
               geocode_source = 'GOOGLE_GEOCODING_V4',
               location_verification_status = $5
           WHERE id = $6`,
          [
            top.latitude,
            top.longitude,
            top.formattedAddress || null,
            top.placeId || null,
            nextLocStatus,
            row.id,
          ],
        );
      }
    } catch (err) {
      console.warn(
        `[TAVLO Geocode Seed] Skipped live geocode for ${row.canonical_key}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

export async function ensureLaunchDataSeeded(): Promise<void> {
  if (launchSeedPromise) return launchSeedPromise;
  launchSeedPromise = (async () => {
    try {
      const hasDirTable = await queryDb<{ok: string | null}>(
        `SELECT to_regclass('public.business_directory_entries') AS ok`,
      );
      if (!hasDirTable.rows[0]?.ok) return;

      // 1. Idempotently upsert the 8 Rajahmundry directory entries
      for (const s of RAJAHMUNDRY_DIRECTORY_SEEDS) {
        await queryDb(
          `INSERT INTO business_directory_entries (
             canonical_key, business_name, display_name, primary_category, directory_status,
             street_address, landmark, area, city, district, state, country, postal_code,
             latitude, longitude, geocode_source, location_verification_status,
             display_phone_public, hours_text, source_url, source_evidence_note, source_checked_at, is_demo
           )
           VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9, $10, $11, $12, $13,
             $14, $15, 'SEEDED_BASELINE', $16,
             $17, $18, $19, $20, NOW(), FALSE
           )
           ON CONFLICT (canonical_key) DO UPDATE SET
             display_name = EXCLUDED.display_name,
             primary_category = EXCLUDED.primary_category,
             street_address = EXCLUDED.street_address,
             landmark = EXCLUDED.landmark,
             area = EXCLUDED.area,
             postal_code = EXCLUDED.postal_code,
             display_phone_public = COALESCE(EXCLUDED.display_phone_public, business_directory_entries.display_phone_public),
             source_url = COALESCE(EXCLUDED.source_url, business_directory_entries.source_url),
             source_evidence_note = EXCLUDED.source_evidence_note,
             source_checked_at = NOW()`,
          [
            s.canonicalKey,
            s.businessName,
            s.displayName || s.businessName,
            s.primaryCategory,
            s.directoryStatus || 'UNCLAIMED',
            s.streetAddress,
            s.landmark ?? null,
            s.area,
            s.city,
            s.district,
            s.state,
            s.country,
            s.postalCode ?? null,
            s.fallbackLat ?? null,
            s.fallbackLng ?? null,
            s.locationVerificationStatus || 'UNVERIFIED',
            s.displayPhonePublic ?? null,
            s.hoursText ?? null,
            s.sourceUrl ?? null,
            s.sourceEvidenceNote,
          ],
        );
      }

      // 2. Geocode any entry without a Google Place ID using Geocoding v4
      await geocodeDirectorySeedsIfNeeded();

      // 3. Seed Bhaktanjaneya's 23 verified official products into product_catalogue_items
      const bktDir = await queryDb<{id: string}>(
        `SELECT id FROM business_directory_entries WHERE canonical_key = 'bhaktanjaneya-tapeswaram-sweets-morampudi' LIMIT 1`,
      );
      const bktDirId = bktDir.rows[0]?.id;
      if (bktDirId) {
        const catsRes = await queryDb<{id: string; name: string}>(
          `SELECT id, name FROM categories WHERE is_active = TRUE`,
        );
        const catIdByName = new Map(catsRes.rows.map((c) => [c.name.toLowerCase(), c.id]));

        for (const item of BHAKTANJANEYA_CATALOGUE_ITEMS) {
          const catId = catIdByName.get(item.category.toLowerCase()) || null;
          const img =
            item.category === 'Snacks & Savouries'
              ? '/assets/images/cat_andhra_snacks_sweets-960.jpg'
              : item.category === 'Surplus Combos & Food Boxes'
                ? '/assets/images/partner_indian_takeaway-960.jpg'
                : '/assets/images/cat_andhra_snacks_sweets-960.jpg';
          await queryDb(
            `INSERT INTO product_catalogue_items (
               canonical_key, directory_entry_id, title, category, category_id,
               description, unit_size, price_cents, currency, variant_notes,
               source_url, source_provenance, image_url, is_demo, is_available
             )
             VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8::bigint, 'INR', $9,
               'https://www.bhaktanjaneyasweets.in/shop',
               'Official Bhaktanjaneya Sweets shop catalogue (not live surplus inventory)',
               $10, FALSE, TRUE
             )
             ON CONFLICT (canonical_key) DO UPDATE SET
               title = EXCLUDED.title,
               category = EXCLUDED.category,
               category_id = EXCLUDED.category_id,
               description = EXCLUDED.description,
               unit_size = EXCLUDED.unit_size,
               price_cents = EXCLUDED.price_cents,
               source_url = EXCLUDED.source_url,
               source_provenance = EXCLUDED.source_provenance,
               image_url = EXCLUDED.image_url`,
            [
              item.canonicalKey,
              bktDirId,
              item.title,
              item.category,
              catId,
              item.description,
              item.unitSize,
              Math.round(item.priceRupees * 100),
              item.variantNotes || item.unitSize,
              img,
            ],
          );
        }
      }

      // 4. Ensure isolated Demo Mode store & listings exist (strictly flagged is_demo = TRUE)
      await ensureDemoEnvironmentInternal(false);
    } catch (err) {
      console.warn('[TAVLO Seed Warning]', err instanceof Error ? err.message : err);
    }
  })().finally(() => {
    launchSeedPromise = null;
  });

  return launchSeedPromise;
}

const DEMO_TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const DEMO_TINY_PDF_DATA_URL =
  'data:application/pdf;base64,' +
  Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n',
    'utf8',
  ).toString('base64');

async function ensureServiceUser(
  client: PoolClient,
  email: string,
  fullName: string,
  role: 'BUSINESS' | 'CUSTOMER' | 'ADMIN',
  isDemo = false,
): Promise<string> {
  const existing = await client.query<{id: string}>(
    `SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
    [email],
  );
  if (existing.rows[0]?.id) {
    await client.query(
      `UPDATE users SET full_name = $1, is_active = TRUE, is_demo = $2 WHERE id = $3`,
      [fullName, isDemo, existing.rows[0].id],
    );
    return existing.rows[0].id;
  }

  const randomPwd = crypto.randomBytes(32).toString('hex');
  const hash = await hashPassword(randomPwd);
  const ins = await client.query<{id: string}>(
    `INSERT INTO users (email, password_hash, full_name, role, is_active, is_demo)
     VALUES ($1, $2, $3, $4, TRUE, $5)
     RETURNING id`,
    [email, hash, fullName, role, isDemo],
  );
  return ins.rows[0].id;
}

async function ensureDemoEnvironmentInternal(resetExisting: boolean): Promise<{
  demoBusinessId: string;
  demoListingsCount: number;
  demoCatalogueCount: number;
}> {
  let seedStep = 'start';
  try {
    return await withTransaction(async (client) => {
      // 1. Ensure 6 strictly isolated demo user accounts
      seedStep = 'ensure_users';
    const [
      demoCustomerId,
      demoCustomer2Id,
      demoOwner1Id,
      demoOwner2Id,
      demoOwnerPendingId,
      demoAdminId,
    ] = await Promise.all([
      ensureServiceUser(client, 'demo-customer@tavlo.local', '[DEMO] Aarav Sharma', 'CUSTOMER', true),
      ensureServiceUser(client, 'demo-customer-2@tavlo.local', '[DEMO] Priya Reddy', 'CUSTOMER', true),
      ensureServiceUser(client, 'demo-partner@tavlo.local', 'Hukumpeta Demo Kitchen Operator', 'BUSINESS', true),
      ensureServiceUser(client, 'demo-partner-2@tavlo.local', 'Godavari Demo Tiffin Operator', 'BUSINESS', true),
      ensureServiceUser(client, 'demo-partner-pending@tavlo.local', 'Danavaipeta Demo Sweets Owner', 'BUSINESS', true),
      ensureServiceUser(client, 'demo-admin@tavlo.local', '[DEMO] Platform Ops Admin', 'ADMIN', true),
    ]);

    // Check if migration 007 demo_sandbox_state table exists yet
    const hasSandboxTableRes = await client.query<{ok: string | null}>(
      `SELECT to_regclass('public.demo_sandbox_state') AS ok`,
    );
    const hasSandboxTable = Boolean(hasSandboxTableRes.rows[0]?.ok);

    // Ensure customer profiles & referral codes exist
    seedStep = 'customer_profiles';
    await client.query(
      `INSERT INTO customer_profiles (
         user_id, phone, preferred_neighborhood, country, state, district, city, area,
         postal_code, latitude, longitude, search_radius_km, dietary_preferences
       )
       VALUES ($1, '+91 98480 11223', 'Hukumpeta', 'India', 'Andhra Pradesh', 'East Godavari', 'Rajahmundry', 'Hukumpeta', '533107', 17.0020, 81.8110, 10, ARRAY['Vegetarian'])
       ON CONFLICT (user_id) DO UPDATE SET
         preferred_neighborhood = EXCLUDED.preferred_neighborhood,
         city = EXCLUDED.city,
         area = EXCLUDED.area,
         latitude = EXCLUDED.latitude,
         longitude = EXCLUDED.longitude`,
      [demoCustomerId],
    );
    await client.query(
      `INSERT INTO customer_profiles (
         user_id, phone, preferred_neighborhood, country, state, district, city, area,
         postal_code, latitude, longitude, search_radius_km, dietary_preferences
       )
       VALUES ($1, '+91 98480 44556', 'Morampudi', 'India', 'Andhra Pradesh', 'East Godavari', 'Rajahmundry', 'Morampudi', '533103', 16.9955, 81.8070, 10, ARRAY['Vegetarian'])
       ON CONFLICT (user_id) DO UPDATE SET
         preferred_neighborhood = EXCLUDED.preferred_neighborhood,
         city = EXCLUDED.city,
         area = EXCLUDED.area`,
      [demoCustomer2Id],
    );

    await client.query(
      `INSERT INTO user_referral_codes (user_id, code) VALUES ($1, 'TVL-DEMO-RJM')
       ON CONFLICT (user_id) DO UPDATE SET code = EXCLUDED.code`,
      [demoCustomerId],
    );
    await client.query(
      `INSERT INTO user_referral_codes (user_id, code) VALUES ($1, 'TVL-DEMO-PRIYA')
       ON CONFLICT (user_id) DO UPDATE SET code = EXCLUDED.code`,
      [demoCustomer2Id],
    );

    // Helper to upsert a demo business cleanly
    async function upsertDemoBiz(cfg: {
      ownerUserId: string;
      businessName: string;
      displayName: string;
      category: string;
      description: string;
      phone: string;
      fssai: string;
      streetAddress: string;
      area: string;
      city: string;
      postalCode: string;
      landmark: string;
      lat: number;
      lng: number;
      approvalStatus: 'APPROVED' | 'PENDING';
      verificationStatus: 'VERIFIED' | 'DOCUMENTS_SUBMITTED';
      pickupInstructions: string;
    }): Promise<string> {
      const existing = await client.query<{id: string}>(
        `SELECT id FROM businesses WHERE owner_user_id = $1 LIMIT 1`,
        [cfg.ownerUserId],
      );
      if (existing.rows[0]?.id) {
        await client.query(
          `UPDATE businesses
           SET business_name = $1,
               display_name = $2,
               category = $3,
               description = $4,
               contact_phone = $5,
               fssai_license_number = $6,
               street_address = $7,
               pickup_street_address = $7,
               neighborhood = $8,
               area = $8,
               city = $9,
               district = 'East Godavari',
               state = 'Andhra Pradesh',
               country = 'India',
               postal_code = $10,
               landmark = $11,
               latitude = $12,
               longitude = $13,
               pickup_latitude = $12,
               pickup_longitude = $13,
               pickup_instructions = $14,
               approval_status = $15,
               reviewed_by_admin_id = CASE WHEN $15 = 'APPROVED' THEN $18::uuid ELSE NULL END,
               reviewed_at = CASE WHEN $15 = 'APPROVED' THEN NOW() ELSE NULL END,
               verification_status = $16,
               is_suspended = FALSE,
               suspended_by_admin_id = NULL,
               suspended_at = NULL,
               suspension_reason = NULL,
               rejection_reason = NULL,
               is_demo = TRUE,
               location_verification_status = 'ADMIN_VERIFIED',
               geocode_source = 'DEMO_SIMULATED'
           WHERE id = $17`,
          [
            cfg.businessName,
            cfg.displayName,
            cfg.category,
            cfg.description,
            cfg.phone,
            cfg.fssai,
            cfg.streetAddress,
            cfg.area,
            cfg.city,
            cfg.postalCode,
            cfg.landmark,
            cfg.lat,
            cfg.lng,
            cfg.pickupInstructions,
            cfg.approvalStatus,
            cfg.verificationStatus,
            existing.rows[0].id,
            demoAdminId,
          ],
        );
        return existing.rows[0].id;
      }

      const ins = await client.query<{id: string}>(
        `INSERT INTO businesses (
           owner_user_id, business_name, display_name, category, description,
           contact_phone, fssai_license_number, street_address, pickup_street_address,
           neighborhood, area, city, district, state, country, postal_code, landmark,
           latitude, longitude, pickup_latitude, pickup_longitude,
           pickup_instructions, approval_status, reviewed_by_admin_id, reviewed_at,
           verification_status, is_demo, location_verification_status, geocode_source
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $8,
           $9, $9, $10, 'East Godavari', 'Andhra Pradesh', 'India', $11, $12,
           $13, $14, $13, $14,
           $15, $16, $17::uuid, CASE WHEN $16 = 'APPROVED' THEN NOW() ELSE NULL END,
           $18, TRUE, 'ADMIN_VERIFIED', 'DEMO_SIMULATED'
         )
         RETURNING id`,
        [
          cfg.ownerUserId,
          cfg.businessName,
          cfg.displayName,
          cfg.category,
          cfg.description,
          cfg.phone,
          cfg.fssai,
          cfg.streetAddress,
          cfg.area,
          cfg.city,
          cfg.postalCode,
          cfg.landmark,
          cfg.lat,
          cfg.lng,
          cfg.pickupInstructions,
          cfg.approvalStatus,
          cfg.approvalStatus === 'APPROVED' ? demoAdminId : null,
          cfg.verificationStatus,
        ],
      );
      return ins.rows[0].id;
    }

    seedStep = 'upsert_demo_biz_1';
    const demoBusinessId = await upsertDemoBiz({
      ownerUserId: demoOwner1Id,
      businessName: 'Hukumpeta Demo Kitchen & Bakery (Simulated)',
      displayName: 'Hukumpeta Demo Kitchen & Bakery',
      category: 'Bakery & Desserts',
      description:
        'Simulated flagship TAVLO demo partner in Hukumpeta, Rajahmundry showcasing bakery boxes, snacks, dairy packs, and pickup code workflows.',
      phone: '+91 883 240 0101',
      fssai: '99900011122201',
      streetAddress: 'Simulated Demo Counter, Near NH-16, Hukumpeta',
      area: 'Hukumpeta',
      city: 'Rajahmundry',
      postalCode: '533107',
      landmark: 'Near Aditya Nagar / NH-16 Demo Marker',
      lat: 17.0021,
      lng: 81.8122,
      approvalStatus: 'APPROVED',
      verificationStatus: 'VERIFIED',
      pickupInstructions: 'DEMO ONLY — Present your simulated TVL pickup code at the main bakery counter.',
    });

    const demoBusiness2Id = await upsertDemoBiz({
      ownerUserId: demoOwner2Id,
      businessName: 'Godavari Demo Tiffin House (Simulated)',
      displayName: 'Godavari Demo Tiffin House',
      category: 'Meals & Ready to Eat',
      description:
        'Simulated Andhra meals, biryani parcels, and festive Godavari sweet boxes in Morampudi, Rajahmundry.',
      phone: '+91 883 240 0202',
      fssai: '99900011122202',
      streetAddress: '14-22 Morampudi Junction Road, Morampudi',
      area: 'Morampudi',
      city: 'Rajahmundry',
      postalCode: '533103',
      landmark: 'Opposite Morampudi Demo Bus Stop',
      lat: 16.9968,
      lng: 81.8082,
      approvalStatus: 'APPROVED',
      verificationStatus: 'VERIFIED',
      pickupInstructions: 'DEMO ONLY — Collect meal parcels at the dedicated TAVLO pickup window.',
    });

    const demoBusinessPendingId = await upsertDemoBiz({
      ownerUserId: demoOwnerPendingId,
      businessName: 'Danavaipeta Demo Sweets (Pending Review)',
      displayName: 'Danavaipeta Demo Sweets',
      category: 'Sweets & Confectionery',
      description:
        'Simulated pending partner onboarding application awaiting Admin Demo compliance document verification and store approval.',
      phone: '+91 883 240 0303',
      fssai: '99900011122203',
      streetAddress: '45-8 Main Market Lane, Danavaipeta',
      area: 'Danavaipeta',
      city: 'Rajahmundry',
      postalCode: '533103',
      landmark: 'Danavaipeta Park Road',
      lat: 17.0045,
      lng: 81.7932,
      approvalStatus: 'PENDING',
      verificationStatus: 'DOCUMENTS_SUBMITTED',
      pickupInstructions: 'Counter pickup inside Danavaipeta Demo Sweets.',
    });

    // Check whether baseline demo sandbox already exists and is populated
    const checkCounts = await client.query<{
      active_listings: string;
      orders_cnt: string;
      sandbox_cnt: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE is_demo = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
         (SELECT COUNT(*) FROM orders WHERE is_demo = TRUE) AS orders_cnt,
         ${hasSandboxTable ? `(SELECT COUNT(*) FROM demo_sandbox_state)` : '0'} AS sandbox_cnt`,
    );

    const needsFullSeed =
      resetExisting ||
      Number(checkCounts.rows[0]?.active_listings || 0) < 3 ||
      Number(checkCounts.rows[0]?.orders_cnt || 0) === 0 ||
      (hasSandboxTable && Number(checkCounts.rows[0]?.sandbox_cnt || 0) === 0);

    // Ensure simulated product catalogue items always exist
    const catsRes = await client.query<{id: string; name: string}>(
      `SELECT id, name FROM categories WHERE is_active = TRUE`,
    );
    const catIdMap = new Map(catsRes.rows.map((c) => [c.name.toLowerCase(), c.id]));

    const demoCatalogue = [
      {
        key: 'demo-cat-andhra-thali',
        bizId: demoBusiness2Id,
        title: 'Demo Andhra Veg Thali (Regular Catalogue)',
        category: 'Meals & Ready to Eat',
        unitSize: 'Full Meal Box',
        priceCents: 18000,
        desc: 'Simulated regular menu reference item (not live surplus).',
        img: '/assets/images/cat_andhra_meals-960.jpg',
      },
      {
        key: 'demo-cat-aloo-puffs',
        bizId: demoBusinessId,
        title: 'Demo Masala Aloo Puffs (Regular Catalogue)',
        category: 'Bakery & Desserts',
        unitSize: 'Pack of 4',
        priceCents: 12000,
        desc: 'Simulated regular bakery reference item (not live surplus).',
        img: '/assets/images/cat_indian_bakery-960.jpg',
      },
      {
        key: 'demo-cat-sweets-box',
        bizId: demoBusiness2Id,
        title: 'Demo Festive Laddu & Kaja Assortment (Regular Catalogue)',
        category: 'Sweets & Confectionery',
        unitSize: '500 g box',
        priceCents: 32000,
        desc: 'Simulated regular sweet box reference item (not live surplus).',
        img: '/assets/images/cat_andhra_snacks_sweets-960.jpg',
      },
    ];

    seedStep = 'catalogue_items';
    for (const c of demoCatalogue) {
      await client.query(
        `INSERT INTO product_catalogue_items (
           canonical_key, business_id, title, category, category_id,
           description, unit_size, price_cents, currency,
           source_provenance, image_url, is_demo, is_available
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, 'INR', 'DEMO_SIMULATED', $9, TRUE, TRUE)
         ON CONFLICT (canonical_key) DO UPDATE SET
           business_id = EXCLUDED.business_id,
           category_id = EXCLUDED.category_id,
           is_demo = TRUE`,
        [
          c.key,
          c.bizId,
          c.title,
          c.category,
          catIdMap.get(c.category.toLowerCase()) || null,
          c.desc,
          c.unitSize,
          c.priceCents,
          c.img,
        ],
      );
    }

    if (needsFullSeed) {
      seedStep = 'cleanup_demo';
      // Safe FK-ordered cleanup of ONLY is_demo = TRUE / demo-business / demo-user sandbox data
      await client.query(
        `DELETE FROM pickup_verification_logs
         WHERE is_demo = TRUE
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)
            OR order_id IN (SELECT id FROM orders WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))
            OR reservation_id IN (SELECT id FROM reservations WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM points_ledger
         WHERE is_demo = TRUE
            OR user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR order_id IN (SELECT id FROM orders WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM support_ticket_attachments
         WHERE ticket_id IN (SELECT id FROM support_tickets WHERE is_demo = TRUE OR creator_user_id IN (SELECT id FROM users WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM support_ticket_messages
         WHERE ticket_id IN (SELECT id FROM support_tickets WHERE is_demo = TRUE OR creator_user_id IN (SELECT id FROM users WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM support_tickets
         WHERE is_demo = TRUE OR creator_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)`,
      );
      await client.query(
        `DELETE FROM notifications
         WHERE is_demo = TRUE OR user_id IN (SELECT id FROM users WHERE is_demo = TRUE)`,
      );
      await client.query(`DELETE FROM platform_announcements WHERE is_demo = TRUE`);
      await client.query(
        `DELETE FROM cart_items
         WHERE customer_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM saved_listings
         WHERE user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM followed_businesses
         WHERE user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`,
      );
      await client.query(
        `DELETE FROM recently_viewed_listings
         WHERE user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM pickup_codes
         WHERE reservation_id IN (SELECT id FROM reservations WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`,
      );
      await client.query(
        `DELETE FROM order_status_history
         WHERE order_id IN (SELECT id FROM orders WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM order_items
         WHERE order_id IN (SELECT id FROM orders WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM reservations
         WHERE is_demo = TRUE
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM orders
         WHERE is_demo = TRUE
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)
            OR customer_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)`,
      );
      await client.query(
        `DELETE FROM product_variants
         WHERE listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`,
      );
      await client.query(
        `DELETE FROM food_listings
         WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`,
      );
      await client.query(
        `DELETE FROM business_verification_documents
         WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`,
      );
      await client.query(
        `DELETE FROM business_branches
         WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`,
      );
      await client.query(
        `DELETE FROM referral_redemptions
         WHERE referrer_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR referred_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)`,
      );
      await client.query(`DELETE FROM admin_audit_logs WHERE is_demo = TRUE`);
      await client.query(`DELETE FROM city_waitlist_requests WHERE is_demo = TRUE`);

      // Seed 3 demo branches
      seedStep = 'branches';
      const branch1Res = await client.query<{id: string}>(
        `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city,
           district, state, country, postal_code, landmark, latitude, longitude,
           operating_hours, pickup_instructions, is_primary, is_active, is_demo
         )
         VALUES (
           $1, 'Hukumpeta Main Bakery Counter', '+91 883 240 0101',
           'Simulated Demo Counter, Near NH-16, Hukumpeta', 'Hukumpeta', 'Rajahmundry',
           'East Godavari', 'Andhra Pradesh', 'India', '533107', 'NH-16 Service Road',
           17.0021, 81.8122, '08:00 AM - 10:00 PM', 'Ask for the TAVLO Demo pickup shelf.', TRUE, TRUE, TRUE
         )
         RETURNING id`,
        [demoBusinessId],
      );
      const branch1Id = branch1Res.rows[0].id;

      await client.query(
        `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city,
           district, state, country, postal_code, landmark, latitude, longitude,
           operating_hours, pickup_instructions, is_primary, is_active, is_demo
         )
         VALUES (
           $1, 'NH-16 Evening Express Kiosk', '+91 883 240 0102',
           'Plot 9, Aditya Nagar Corner, Hukumpeta', 'Hukumpeta', 'Rajahmundry',
           'East Godavari', 'Andhra Pradesh', 'India', '533107', 'Aditya Nagar Arch',
           17.0031, 81.8134, '04:00 PM - 09:30 PM', 'Express counter beside billing desk.', FALSE, TRUE, TRUE
         )`,
        [demoBusinessId],
      );

      const branch2Res = await client.query<{id: string}>(
        `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city,
           district, state, country, postal_code, landmark, latitude, longitude,
           operating_hours, pickup_instructions, is_primary, is_active, is_demo
         )
         VALUES (
           $1, 'Morampudi Main Kitchen', '+91 883 240 0202',
           '14-22 Morampudi Junction Road, Morampudi', 'Morampudi', 'Rajahmundry',
           'East Godavari', 'Andhra Pradesh', 'India', '533103', 'Morampudi Junction',
           16.9968, 81.8082, '11:00 AM - 10:00 PM', 'Pickup counter on ground floor.', TRUE, TRUE, TRUE
         )
         RETURNING id`,
        [demoBusiness2Id],
      );
      const branch2Id = branch2Res.rows[0].id;

      // Seed sample verification files only when persistent storage is configured (local disk or Vercel Blob)
      seedStep = 'verification_docs';
      if (isPersistentStorageConfigured()) {
        const doc1 = await storePrivateVerificationDocument({
          businessId: demoBusinessId,
          dataUrl: DEMO_TINY_PDF_DATA_URL,
          originalFilename: 'demo-hukumpeta-fssai-license.pdf',
        });
        await client.query(
          `INSERT INTO business_verification_documents (
             business_id, document_type, document_number, storage_key, original_filename,
             mime_type, file_size_bytes, status, review_notes, reviewed_by_admin_id, reviewed_at, is_demo
           )
           VALUES ($1, 'FSSAI_CERTIFICATE', '99900011122201', $2, $3, $4, $5, 'VERIFIED', 'Verified in demo sandbox baseline.', $6, NOW(), TRUE)`,
          [demoBusinessId, doc1.storageKey, doc1.originalFilename, doc1.mimeType, doc1.fileSizeBytes, demoAdminId],
        );

        const docPendingFssai = await storePrivateVerificationDocument({
          businessId: demoBusinessPendingId,
          dataUrl: DEMO_TINY_PDF_DATA_URL,
          originalFilename: 'danavaipeta-sweets-fssai.pdf',
        });
        await client.query(
          `INSERT INTO business_verification_documents (
             business_id, document_type, document_number, storage_key, original_filename,
             mime_type, file_size_bytes, status, is_demo
           )
           VALUES ($1, 'FSSAI_CERTIFICATE', '99900011122203', $2, $3, $4, $5, 'UPLOADED', TRUE)`,
          [
            demoBusinessPendingId,
            docPendingFssai.storageKey,
            docPendingFssai.originalFilename,
            docPendingFssai.mimeType,
            docPendingFssai.fileSizeBytes,
          ],
        );

        const docPendingPhoto = await storePrivateVerificationDocument({
          businessId: demoBusinessPendingId,
          dataUrl: DEMO_TINY_PNG_DATA_URL,
          originalFilename: 'danavaipeta-storefront.png',
        });
        await client.query(
          `INSERT INTO business_verification_documents (
             business_id, document_type, document_number, storage_key, original_filename,
             mime_type, file_size_bytes, status, is_demo
           )
           VALUES ($1, 'STOREFRONT_PHOTO', 'STORE-DNV-01', $2, $3, $4, $5, 'UPLOADED', TRUE)`,
          [
            demoBusinessPendingId,
            docPendingPhoto.storageKey,
            docPendingPhoto.originalFilename,
            docPendingPhoto.mimeType,
            docPendingPhoto.fileSizeBytes,
          ],
        );
      }

      // Seed 7 demo listings across ACTIVE, PAUSED, and DRAFT states
      const now = Date.now();
      const pickupStart = new Date(now + 15 * 60 * 1000).toISOString();
      const pickupEnd = new Date(now + 6 * 60 * 60 * 1000).toISOString();
      const useBy = new Date(now + 10 * 60 * 60 * 1000).toISOString();

      const seedListings = [
        {
          bizId: demoBusinessId,
          branchId: branch1Id,
          sku: 'DEMO-BKR-001',
          title: '[DEMO] Hukumpeta Evening Bakery Surplus Box',
          category: 'Bakery & Desserts',
          unit: 'box',
          unitSize: '600 g',
          orig: 24000,
          surp: 9900,
          qty: 6,
          status: 'ACTIVE',
          featured: true,
          img: '/assets/images/cat_indian_bakery-960.jpg',
          allergens: 'Wheat, Dairy',
          dietary: ['Vegetarian'],
          desc: 'DEMO ONLY: Fresh end-of-day masala aloo puffs, milk bread, and butter biscuits from Hukumpeta Demo Kitchen.',
          hasVariants: true,
        },
        {
          bizId: demoBusinessId,
          branchId: branch1Id,
          sku: 'DEMO-SNK-002',
          title: '[DEMO] Evening Punugulu, Samosa & Sweets Saver Pack',
          category: 'Surplus Combos & Food Boxes',
          unit: 'box',
          unitSize: '500 g',
          orig: 20000,
          surp: 8500,
          qty: 8,
          status: 'ACTIVE',
          featured: true,
          img: '/assets/images/cat_andhra_snacks_sweets-960.jpg',
          allergens: 'Wheat, Cashews',
          dietary: ['Vegetarian'],
          desc: 'DEMO ONLY: Festive snack and sweet saver bundle for testing multi-item cart checkout.',
          hasVariants: false,
        },
        {
          bizId: demoBusinessId,
          branchId: branch1Id,
          sku: 'DEMO-DRY-003',
          title: '[DEMO] Artisanal Paneer & Curd Dairy Pack',
          category: 'Dairy & Eggs',
          unit: 'pack',
          unitSize: '400 g',
          orig: 16000,
          surp: 7500,
          qty: 4,
          status: 'ACTIVE',
          featured: false,
          img: '/assets/images/cat_dairy_market-960.jpg',
          allergens: 'Dairy',
          dietary: ['Vegetarian'],
          desc: 'DEMO ONLY: Same-day fresh paneer block and set curd pack chilled for pickup.',
          hasVariants: false,
        },
        {
          bizId: demoBusinessId,
          branchId: branch1Id,
          sku: 'DEMO-BEV-004',
          title: '[DEMO] Filter Coffee & Rusk Morning Combo',
          category: 'Beverages',
          unit: 'combo',
          unitSize: '2 Cups + 6 Rusks',
          orig: 14000,
          surp: 6000,
          qty: 5,
          status: 'PAUSED',
          featured: false,
          img: '/assets/images/cat_indian_bakery-960.jpg',
          allergens: 'Wheat, Dairy',
          dietary: ['Vegetarian'],
          desc: 'DEMO ONLY: Paused listing ready to test Unpause / Stock Adjustment inside Business Demo.',
          hasVariants: false,
        },
        {
          bizId: demoBusinessId,
          branchId: branch1Id,
          sku: 'DEMO-DRF-005',
          title: '[DEMO] Weekend Plum Cake Draft Bundle',
          category: 'Bakery & Desserts',
          unit: 'box',
          unitSize: '500 g',
          orig: 28000,
          surp: 12000,
          qty: 3,
          status: 'DRAFT',
          featured: false,
          img: '/assets/images/cat_indian_bakery-960.jpg',
          allergens: 'Wheat, Nuts, Dairy',
          dietary: ['Vegetarian'],
          desc: 'DEMO ONLY: Draft surplus bundle ready to publish or duplicate.',
          hasVariants: false,
        },
        {
          bizId: demoBusiness2Id,
          branchId: branch2Id,
          sku: 'DEMO-MEL-006',
          title: '[DEMO] Andhra Meals & Biryani Surplus Parcel',
          category: 'Meals & Ready to Eat',
          unit: 'parcel',
          unitSize: '1 Meal Box',
          orig: 22000,
          surp: 10500,
          qty: 5,
          status: 'ACTIVE',
          featured: true,
          img: '/assets/images/cat_andhra_meals-960.jpg',
          allergens: 'Dairy',
          dietary: ['Halal'],
          desc: 'DEMO ONLY: Freshly packed Andhra curry, pappu, pulihora, and dum biryani parcel.',
          hasVariants: false,
        },
        {
          bizId: demoBusiness2Id,
          branchId: branch2Id,
          sku: 'DEMO-SWT-007',
          title: '[DEMO] Godavari Pootharekulu & Dry Fruit Sweet Box',
          category: 'Sweets & Confectionery',
          unit: 'box',
          unitSize: '400 g',
          orig: 30000,
          surp: 14000,
          qty: 7,
          status: 'ACTIVE',
          featured: true,
          img: '/assets/images/cat_andhra_snacks_sweets-960.jpg',
          allergens: 'Ghee, Cashews, Almonds',
          dietary: ['Vegetarian'],
          desc: 'DEMO ONLY: Atreyapuram-style bellam pootharekulu and kaju barfi assortment.',
          hasVariants: false,
        },
      ];

      const insertedListingIds: string[] = [];
      let defaultVariantId: string | null = null;

      seedStep = 'listings';
      for (const l of seedListings) {
        const catId = catIdMap.get(l.category.toLowerCase()) || null;
        const lRes = await client.query<{id: string}>(
          `INSERT INTO food_listings (
             business_id, branch_id, sku, title, category, category_id, unit_of_measure, unit_size,
             dietary_labels, description, allergens, handling_notes,
             use_by_at, image_url, original_price_cents, surplus_price_cents,
             total_quantity, remaining_quantity, pickup_start_at, pickup_end_at,
             status, is_featured, is_demo
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8,
             $9, $10, $11, 'Simulated demo parcel — test checkout and pickup verification.',
             $12, $13, $14::bigint, $15::bigint,
             $16, $16, $17, $18,
             $19, $20, TRUE
           )
           RETURNING id`,
          [
            l.bizId,
            l.branchId,
            l.sku,
            l.title,
            l.category,
            catId,
            l.unit,
            l.unitSize,
            l.dietary,
            l.desc,
            l.allergens,
            useBy,
            l.img,
            l.orig,
            l.surp,
            l.qty,
            pickupStart,
            pickupEnd,
            l.status,
            l.featured,
          ],
        );
        const newLid = lRes.rows[0].id;
        insertedListingIds.push(newLid);

        if (l.hasVariants) {
          const v1 = await client.query<{id: string}>(
            `INSERT INTO product_variants (
               listing_id, variant_label, unit_size, sku,
               original_price_cents, surplus_price_cents,
               total_quantity, remaining_quantity, is_default, is_active
             )
             VALUES ($1, 'Standard Box', '600 g', 'DEMO-BKR-001-STD', 24000, 9900, 4, 4, TRUE, TRUE)
             RETURNING id`,
            [newLid],
          );
          defaultVariantId = v1.rows[0].id;
          await client.query(
            `INSERT INTO product_variants (
               listing_id, variant_label, unit_size, sku,
               original_price_cents, surplus_price_cents,
               total_quantity, remaining_quantity, is_default, is_active
             )
             VALUES ($1, 'Family Box', '1 kg', 'DEMO-BKR-001-FAM', 38000, 15900, 2, 2, FALSE, TRUE)`,
            [newLid],
          );
        }
      }

      const [listing1Id, listing2Id, listing3Id, , , listing6Id] = insertedListingIds;

      // Seed 3 baseline orders for full end-to-end demo parity
      // Order 1: READY_FOR_PICKUP (code: TVL-DMRD01)
      seedStep = 'orders';
      const readyCode = 'TVL-DMRD01';
      const readyOrderRes = await client.query<{id: string}>(
        `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id,
           status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents,
           pickup_start_at, pickup_end_at, pickup_code_hash, pickup_code_ciphertext,
           confirmed_at, ready_at, is_demo
         )
         VALUES (
           'TVL-DEMO-READY1', $1, $2, $3,
           'READY_FOR_PICKUP', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP',
           9900, 24000, 14100,
           $4, $5, $6, $7,
           NOW() - INTERVAL '20 minutes', NOW() - INTERVAL '10 minutes', TRUE
         )
         RETURNING id`,
        [
          demoCustomerId,
          demoBusinessId,
          branch1Id,
          pickupStart,
          pickupEnd,
          hashDemoPickupCode(demoBusinessId, readyCode),
          encryptDemoPickupCode(readyCode),
        ],
      );
      const readyOrderId = readyOrderRes.rows[0].id;
      await client.query(
        `INSERT INTO order_items (
           order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot,
           quantity, unit_price_cents, original_price_cents, line_total_cents
         )
         VALUES ($1, $2, $3, '[DEMO] Hukumpeta Evening Bakery Surplus Box', 'Standard Box', '600 g', 1, 9900, 24000, 9900)`,
        [readyOrderId, listing1Id, defaultVariantId],
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES
           ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Simulated demo order placed'),
           ($1, 'PLACED', 'READY_FOR_PICKUP', $3, 'BUSINESS', 'Packed and ready for counter verification with TVL-DMRD01')`,
        [readyOrderId, demoCustomerId, demoOwner1Id],
      );

      // Order 2: PLACED (code: TVL-DMNW02)
      const placedCode = 'TVL-DMNW02';
      const placedOrderRes = await client.query<{id: string}>(
        `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id,
           status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents,
           pickup_start_at, pickup_end_at, pickup_code_hash, pickup_code_ciphertext, is_demo
         )
         VALUES (
           'TVL-DEMO-NEW02', $1, $2, $3,
           'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP',
           8500, 20000, 11500,
           $4, $5, $6, $7, TRUE
         )
         RETURNING id`,
        [
          demoCustomerId,
          demoBusinessId,
          branch1Id,
          pickupStart,
          pickupEnd,
          hashDemoPickupCode(demoBusinessId, placedCode),
          encryptDemoPickupCode(placedCode),
        ],
      );
      const placedOrderId = placedOrderRes.rows[0].id;
      await client.query(
        `INSERT INTO order_items (
           order_id, listing_id, title_snapshot, unit_snapshot,
           quantity, unit_price_cents, original_price_cents, line_total_cents
         )
         VALUES ($1, $2, '[DEMO] Evening Punugulu, Samosa & Sweets Saver Pack', '500 g', 1, 8500, 20000, 8500)`,
        [placedOrderId, listing2Id],
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Simulated demo order placed')`,
        [placedOrderId, demoCustomerId],
      );

      // Order 3: COMPLETED (code: TVL-DMDN03) + verification log + +25 points ledger entry
      const doneCode = 'TVL-DMDN03';
      const doneOrderRes = await client.query<{id: string}>(
        `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id,
           status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents,
           pickup_start_at, pickup_end_at, pickup_code_hash, pickup_code_ciphertext,
           confirmed_at, ready_at, completed_at, pickup_code_consumed_at, pickup_verified_by_user_id, is_demo
         )
         VALUES (
           'TVL-DEMO-DONE3', $1, $2, $3,
           'COMPLETED', 'PAY_AT_PICKUP', 'COLLECTED',
           7500, 16000, 8500,
           NOW() - INTERVAL '3 hours', NOW() - INTERVAL '1 hour', $4, $5,
           NOW() - INTERVAL '2 hours 50 minutes', NOW() - INTERVAL '2 hours 30 minutes',
           NOW() - INTERVAL '2 hours', NOW() - INTERVAL '2 hours', $6, TRUE
         )
         RETURNING id`,
        [
          demoCustomerId,
          demoBusinessId,
          branch1Id,
          hashDemoPickupCode(demoBusinessId, doneCode),
          encryptDemoPickupCode(doneCode),
          demoOwner1Id,
        ],
      );
      const doneOrderId = doneOrderRes.rows[0].id;
      await client.query(
        `INSERT INTO order_items (
           order_id, listing_id, title_snapshot, unit_snapshot,
           quantity, unit_price_cents, original_price_cents, line_total_cents
         )
         VALUES ($1, $2, '[DEMO] Artisanal Paneer & Curd Dairy Pack', '400 g', 1, 7500, 16000, 7500)`,
        [doneOrderId, listing3Id],
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES
           ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Simulated demo order placed'),
           ($1, 'PLACED', 'COMPLETED', $3, 'BUSINESS', 'Verified counter pickup code and collected Pay at Pickup')`,
        [doneOrderId, demoCustomerId, demoOwner1Id],
      );
      await client.query(
        `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo)
         VALUES ($1, $2, $3, 'VERIFIED', TRUE)`,
        [demoBusinessId, doneOrderId, demoOwner1Id],
      );
      await client.query(
        `INSERT INTO points_ledger (user_id, delta, event_type, order_id, note, is_demo)
         VALUES ($1, 25, 'ORDER_COMPLETED', $2, 'Verified pickup completed for demo order TVL-DEMO-DONE3', TRUE)`,
        [demoCustomerId, doneOrderId],
      );

      // Saved listings & followed businesses for demo customer
      await client.query(
        `INSERT INTO saved_listings (user_id, listing_id) VALUES ($1, $2), ($1, $3)
         ON CONFLICT (user_id, listing_id) DO NOTHING`,
        [demoCustomerId, listing1Id, listing6Id],
      );
      await client.query(
        `INSERT INTO followed_businesses (user_id, business_id) VALUES ($1, $2)
         ON CONFLICT (user_id, business_id) DO NOTHING`,
        [demoCustomerId, demoBusinessId],
      );

      // Notifications (strictly is_demo = TRUE)
      seedStep = 'notifications';
      await client.query(
        `INSERT INTO notifications (
           user_id, role, event_type, title, body, link_path, entity_type, entity_id, is_read, is_demo
         )
         VALUES
           ($1, 'CUSTOMER', 'ORDER_READY', 'Demo order TVL-DEMO-READY1 ready for pickup', 'Present pickup code TVL-DMRD01 at Hukumpeta Demo Kitchen & Bakery.', $2, 'order', $3, FALSE, TRUE),
           ($1, 'CUSTOMER', 'POINTS_EARNED', '+25 TAVLO Points earned', 'Completed demo pickup TVL-DEMO-DONE3 credited 25 loyalty points.', '/customer/points', 'order', $4, FALSE, TRUE),
           ($5, 'BUSINESS', 'NEW_ORDER', 'New demo order TVL-DEMO-NEW02', 'Aarav Sharma reserved Evening Punugulu, Samosa & Sweets Saver Pack.', $6, 'order', $7, FALSE, TRUE),
           ($5, 'BUSINESS', 'LOW_STOCK', 'Low stock alert: Artisanal Paneer & Curd Dairy Pack', '4 packs remaining in active evening pickup window.', '/business/food', 'listing', $8, FALSE, TRUE),
           ($9, 'ADMIN', 'DOC_UPLOADED', 'Pending demo partner: Danavaipeta Demo Sweets', '2 compliance verification documents awaiting Admin Demo review.', '/admin/businesses', 'business', $10, FALSE, TRUE)`,
        [
          demoCustomerId,
          `/customer/orders/${readyOrderId}`,
          readyOrderId,
          doneOrderId,
          demoOwner1Id,
          `/business/orders/${placedOrderId}`,
          placedOrderId,
          listing3Id,
          demoAdminId,
          demoBusinessPendingId,
        ],
      );

      await client.query(
        `INSERT INTO platform_announcements (
           created_by_admin_id, title, body, target_role, target_country, target_state, target_city, is_demo
         )
         VALUES (
           $1,
           '[DEMO] Rajahmundry Evening Rescue Hour Active',
           'Welcome to the isolated TAVLO sandbox! Try reserving parcels, verifying TVL-DMRD01 in Business Demo, or approving Danavaipeta Demo Sweets in Admin Demo.',
           'ALL', 'India', 'Andhra Pradesh', 'Rajahmundry', TRUE
         )`,
        [demoAdminId],
      );

      // Seed 2 support tickets (strictly is_demo = TRUE)
      seedStep = 'support_tickets';
      const custTicketRes = await client.query<{id: string}>(
        `INSERT INTO support_tickets (
           ticket_number, creator_user_id, creator_role, business_id, order_id,
           city, category, priority, subject, status, is_demo
         )
         VALUES (
           'SUP-DEMO01', $1, 'CUSTOMER', $2, $3,
           'Rajahmundry', 'PICKUP_VERIFICATION', 'MEDIUM',
           '[DEMO] Can I send a family member to collect TVL-DEMO-READY1?', 'OPEN', TRUE
         )
         RETURNING id`,
        [demoCustomerId, demoBusinessId, readyOrderId],
      );
      await client.query(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, 'CUSTOMER', 'Hi team, checking if my brother can show my TVL-DMRD01 pickup code at the Hukumpeta counter.', FALSE)`,
        [custTicketRes.rows[0].id, demoCustomerId],
      );

      const bizTicketRes = await client.query<{id: string}>(
        `INSERT INTO support_tickets (
           ticket_number, creator_user_id, creator_role, business_id,
           city, category, priority, subject, status, is_demo
         )
         VALUES (
           'SUP-DEMO02', $1, 'BUSINESS', $2,
           'Rajahmundry', 'BUSINESS_VERIFICATION', 'HIGH',
           '[DEMO] Confirming NH-16 Express Kiosk pickup pin', 'IN_PROGRESS', TRUE
         )
         RETURNING id`,
        [demoOwner1Id, demoBusinessId],
      );
      await client.query(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES
           ($1, $2, 'BUSINESS', 'Please confirm our second kiosk pin appears accurately for Rajahmundry shoppers.', FALSE),
           ($1, $3, 'ADMIN', 'Confirmed in sandbox! Both Hukumpeta branches are active on the Nearby Stores map.', FALSE)`,
        [bizTicketRes.rows[0].id, demoOwner1Id, demoAdminId],
      );

      // Seed demo_sandbox_state JSONB snapshots from live baseline tables
      seedStep = 'sandbox_state';
      if (hasSandboxTable) {
        const [catsSnap, subsSnap, citiesSnap, locsSnap, ptsCfgSnap, dirSnap] = await Promise.all([
          client.query<{
            id: string;
            name: string;
            slug: string;
            description: string | null;
            icon_name: string;
            sort_order: number;
            is_active: boolean;
            created_at: string;
          }>(`SELECT id, name, slug, description, icon_name, sort_order, is_active, created_at FROM categories ORDER BY sort_order ASC, name ASC`),
          client.query<{
            id: string;
            category_id: string;
            name: string;
            slug: string;
            sort_order: number;
            is_active: boolean;
          }>(`SELECT id, category_id, name, slug, sort_order, is_active FROM subcategories ORDER BY sort_order ASC, name ASC`),
          client.query<{
            id: string;
            country: string;
            state: string;
            district: string | null;
            city_name: string;
            canonical_slug: string;
            aliases: string[];
            latitude: number;
            longitude: number;
            default_radius_km: number;
            currency_code: string;
            is_operational: boolean;
            launched_at: string | null;
            notes: string | null;
          }>(`SELECT id, country, state, district, city_name, canonical_slug, aliases, latitude, longitude, default_radius_km, currency_code, is_operational, launched_at, notes FROM city_service_coverage ORDER BY is_operational DESC, city_name ASC`),
          client.query<{
            id: string;
            parent_id: string | null;
            level: string;
            name: string;
            slug: string;
            postal_code: string | null;
            latitude: number | null;
            longitude: number | null;
            is_active: boolean;
            created_at: string;
          }>(`SELECT id, parent_id, level, name, slug, postal_code, latitude, longitude, is_active, created_at FROM geo_locations ORDER BY level ASC, name ASC`),
          client.query<{
            id: string;
            points_per_completed_order: number;
            points_per_100_inr: number;
            referral_bonus_points: number;
            min_order_cents_for_points: number;
            updated_at: string;
          }>(`SELECT id, points_per_completed_order, points_per_100_inr, referral_bonus_points, min_order_cents_for_points, updated_at FROM points_config WHERE is_active = TRUE ORDER BY updated_at DESC LIMIT 1`),
          client.query<{
            id: string;
            canonical_key: string;
            business_name: string;
            display_name: string | null;
            primary_category: string;
            street_address: string;
            formatted_address: string | null;
            area: string;
            city: string;
            state: string;
            country: string;
            postal_code: string | null;
            latitude: number | null;
            longitude: number | null;
            place_id: string | null;
            geocode_source: string | null;
            location_verification_status: string;
            directory_status: string;
            display_phone_public: string | null;
            source_url: string | null;
            source_evidence_note: string | null;
            claimed_business_id: string | null;
            updated_at: string;
          }>(`SELECT id, canonical_key, business_name, display_name, primary_category, street_address, formatted_address, area, city, state, country, postal_code, latitude, longitude, place_id, geocode_source, location_verification_status, directory_status, display_phone_public, source_url, source_evidence_note, claimed_business_id, updated_at FROM business_directory_entries WHERE COALESCE(is_demo, FALSE) = FALSE ORDER BY business_name ASC`),
        ]);

        const categoriesSnapshot = {
          categories: catsSnap.rows.map((c) => ({
            id: c.id,
            name: c.name,
            slug: c.slug,
            description: c.description,
            iconName: c.icon_name,
            sortOrder: Number(c.sort_order),
            isActive: Boolean(c.is_active),
            createdAt: c.created_at,
          })),
          subcategories: subsSnap.rows.map((s) => ({
            id: s.id,
            categoryId: s.category_id,
            name: s.name,
            slug: s.slug,
            sortOrder: Number(s.sort_order),
            isActive: Boolean(s.is_active),
          })),
        };

        const locationsSnapshot = locsSnap.rows.map((l) => ({
          id: l.id,
          parentId: l.parent_id,
          level: l.level,
          name: l.name,
          slug: l.slug,
          postalCode: l.postal_code,
          latitude: l.latitude !== null ? Number(l.latitude) : null,
          longitude: l.longitude !== null ? Number(l.longitude) : null,
          isActive: Boolean(l.is_active),
          createdAt: l.created_at,
        }));

        const citiesSnapshot = citiesSnap.rows.map((c) => ({
          id: c.id,
          country: c.country,
          state: c.state,
          district: c.district,
          cityName: c.city_name,
          canonicalSlug: c.canonical_slug,
          aliases: Array.isArray(c.aliases) ? c.aliases : [],
          latitude: Number(c.latitude),
          longitude: Number(c.longitude),
          defaultRadiusKm: Number(c.default_radius_km),
          currencyCode: c.currency_code || 'INR',
          isOperational: Boolean(c.is_operational),
          launchedAt: c.launched_at,
          notes: c.notes,
        }));

        const cfgRow = ptsCfgSnap.rows[0];
        const pointsConfigSnapshot = cfgRow
          ? {
              id: cfgRow.id,
              pointsPerCompletedOrder: Number(cfgRow.points_per_completed_order),
              pointsPer100Inr: Number(cfgRow.points_per_100_inr),
              referralBonusPoints: Number(cfgRow.referral_bonus_points),
              minOrderCentsForPoints: Number(cfgRow.min_order_cents_for_points),
              updatedAt: cfgRow.updated_at,
            }
          : {
              id: 'demo-points-cfg',
              pointsPerCompletedOrder: 15,
              pointsPer100Inr: 10,
              referralBonusPoints: 50,
              minOrderCentsForPoints: 5000,
              updatedAt: new Date().toISOString(),
            };

        const waitlistSnapshot = [
          {
            id: crypto.randomUUID(),
            cityName: 'Kakinada',
            stateName: 'Andhra Pradesh',
            locality: 'Bhanugudi Junction',
            area: 'Bhanugudi Junction',
            email: 'kakinada-demo@tavlo.local',
            createdAt: new Date(now - 3600 * 1000 * 6).toISOString(),
          },
          {
            id: crypto.randomUUID(),
            cityName: 'Visakhapatnam',
            stateName: 'Andhra Pradesh',
            locality: 'MVP Colony',
            area: 'MVP Colony',
            email: 'vizag-demo@tavlo.local',
            createdAt: new Date(now - 3600 * 1000 * 2).toISOString(),
          },
        ];

        const directorySnapshot = dirSnap.rows.map((d) => ({
          id: d.id,
          canonicalKey: d.canonical_key,
          businessName: d.display_name || d.business_name,
          legalName: d.business_name,
          category: d.primary_category,
          streetAddress: d.street_address,
          formattedAddress: d.formatted_address,
          area: d.area,
          city: d.city,
          state: d.state,
          country: d.country,
          postalCode: d.postal_code,
          latitude: d.latitude !== null ? Number(d.latitude) : null,
          longitude: d.longitude !== null ? Number(d.longitude) : null,
          placeId: d.place_id,
          geocodeSource: d.geocode_source,
          locationVerificationStatus: d.location_verification_status,
          directoryStatus: d.directory_status,
          displayPhonePublic: d.display_phone_public,
          sourceUrl: d.source_url,
          sourceEvidenceNote: d.source_evidence_note,
          claimedBusinessId: d.claimed_business_id,
          catalogueCount: d.canonical_key === 'bhaktanjaneya-tapeswaram-sweets-morampudi' ? 23 : 0,
          updatedAt: d.updated_at,
        }));

        const auditLogsSnapshot = [
          {
            id: crypto.randomUUID(),
            adminName: '[DEMO] Platform Ops Admin',
            action: 'DEMO_SANDBOX_INITIALIZED',
            targetType: 'sandbox',
            targetId: demoBusinessId,
            details: {environment: 'isolated_demo_v2', city: 'Rajahmundry'},
            createdAt: new Date().toISOString(),
          },
        ];

        const snapshots: Array<[string, unknown]> = [
          ['categories', categoriesSnapshot],
          ['locations', locationsSnapshot],
          ['cities', citiesSnapshot],
          ['points_config', pointsConfigSnapshot],
          ['waitlist', waitlistSnapshot],
          ['directory', directorySnapshot],
          ['audit_logs', auditLogsSnapshot],
        ];

        for (const [key, payload] of snapshots) {
          await client.query(
            `INSERT INTO demo_sandbox_state (sandbox_key, payload)
             VALUES ($1, $2::jsonb)
             ON CONFLICT (sandbox_key) DO UPDATE SET payload = EXCLUDED.payload`,
            [key, JSON.stringify(payload)],
          );
        }
      }
    }

    const counts = await client.query<{listings: string; catalogue: string}>(
      `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE is_demo = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS listings,
         (SELECT COUNT(*) FROM product_catalogue_items WHERE is_demo = TRUE) AS catalogue`,
    );

    return {
      demoBusinessId,
      demoListingsCount: Number(counts.rows[0]?.listings || 0),
      demoCatalogueCount: Number(counts.rows[0]?.catalogue || 0),
    };
  });
  } catch (err: unknown) {
    const pg = err as {code?: string; constraint?: string; table?: string; message?: string};
    console.error('[TAVLO Demo Seed Error]', {step: seedStep, code: pg?.code, constraint: pg?.constraint, table: pg?.table, message: pg?.message});
    throw err;
  }
}

export async function ensureDemoEnvironmentIfMissing(): Promise<void> {
  const check = await queryDb<{u_cnt: string; s_cnt: string}>(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE COALESCE(is_demo, FALSE) = TRUE) AS u_cnt,
       CASE WHEN to_regclass('public.demo_sandbox_state') IS NOT NULL
            THEN (SELECT COUNT(*) FROM demo_sandbox_state)
            ELSE 0
       END AS s_cnt`,
  );
  if (Number(check.rows[0]?.u_cnt || 0) < 3 || Number(check.rows[0]?.s_cnt || 0) < 5) {
    await ensureDemoEnvironmentInternal(false);
  }
}

export async function resetDemoEnvironment() {
  return ensureDemoEnvironmentInternal(true);
}

export async function getDemoStatusSummary() {
  const counts = await queryDb<{
    demo_businesses: string;
    demo_listings: string;
    demo_orders: string;
  }>(`
    SELECT
      (SELECT COUNT(*) FROM businesses WHERE is_demo = TRUE) AS demo_businesses,
      (SELECT COUNT(*) FROM food_listings WHERE is_demo = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS demo_listings,
      (SELECT COUNT(*) FROM orders WHERE is_demo = TRUE) AS demo_orders
  `);
  const row = counts.rows[0];
  return {
    demoBusinesses: Number(row?.demo_businesses || 0),
    demoActiveListings: Number(row?.demo_listings || 0),
    demoOrders: Number(row?.demo_orders || 0),
  };
}
