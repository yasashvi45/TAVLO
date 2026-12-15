import crypto from 'crypto';
import type {NextFunction, Request, Response} from 'express';
import {queryDb, withTransaction} from '../../config/db.ts';
import {ApiError} from '../../middleware/errorHandler.ts';
import {
  resolvePrivateSupportAttachmentPath,
  sanitizeOriginalFilename,
  storePrivateSupportAttachment,
} from '../../services/documentStorage.ts';
import {
  calculateHaversineKm,
  forwardGeocodeAddress,
  isValidCoordinates,
  reverseGeocodeCoordinates,
} from '../../services/geoService.ts';
import {
  dispatchAdminNotifications,
  dispatchNotification,
  getEventTypesForCategorySqlClause,
  mapNotificationCategory,
  syncOperationalNotificationReminders,
} from '../../services/notificationService.ts';
import {
  applyReferralCodeForUser,
  ensureUserReferralCode,
  getActivePointsConfig,
} from '../../services/pointsService.ts';
import {
  expireOverdueReservations,
  restoreListingAndVariantInventory,
} from '../../services/reservationLifecycle.ts';
import {
  decryptDemoPickupCode,
  encryptDemoPickupCode,
  generatePickupCode,
  hashDemoPickupCode,
} from '../../utils/crypto.ts';
import {
  isNonEmptyString,
  isValidEmail,
  isValidUuid,
  normalizeEmail,
  optionalTrimmedString,
  parsePositiveInt,
} from '../../utils/validation.ts';
import {
  SUPPORT_CATEGORIES,
  SUPPORT_PRIORITIES,
  SUPPORT_STATUSES,
  USER_ROLES,
} from '../../../shared/constants.js';
import {
  getSandboxCityCoverage,
  getSandboxState,
  resolveDemoRequestUser,
  updateSandboxState,
  type SandboxCategoriesState,
  type SandboxDirectoryEntry,
  type SandboxLocation,
  type SandboxPointsConfig,
  type SandboxWaitlistEntry,
} from './demoSandboxHelpers.ts';

function sanitizeStringList(raw: unknown, maxItems = 12, maxLen = 40): string[] {
  if (!Array.isArray(raw)) return [];
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
    }
    if (clean.length >= maxItems) break;
  }
  return clean;
}

function generateOrderNumber(): string {
  return `TVL-DM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function generateTicketNumber(): string {
  const stamp = Date.now().toString(36).toUpperCase().slice(-4);
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `SUP-DM${stamp.slice(-2)}${rand}`;
}

// ---------------------------------------------------------------------------
// PUBLIC IMPACT & BROWSE LISTINGS / GEO
// ---------------------------------------------------------------------------
export async function demoPublicImpact(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const r = await queryDb<{
      rescued_meals: string;
      partner_stores: string;
      savings_cents: string;
      completed_orders: string;
    }>(
      `SELECT
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status = 'COMPLETED' AND COALESCE(o.is_demo, FALSE) = TRUE), 0) AS rescued_meals,
         (SELECT COUNT(*) FROM businesses WHERE approval_status = 'APPROVED' AND is_suspended = FALSE AND COALESCE(is_demo, FALSE) = TRUE) AS partner_stores,
         COALESCE((SELECT SUM(savings_cents) FROM orders WHERE status = 'COMPLETED' AND COALESCE(is_demo, FALSE) = TRUE), 0) AS savings_cents,
         (SELECT COUNT(*) FROM orders WHERE status = 'COMPLETED' AND COALESCE(is_demo, FALSE) = TRUE) AS completed_orders`,
    );
    const row = r.rows[0];
    res.status(200).json({
      stats: {
        rescuedMeals: Number(row?.rescued_meals || 0),
        partnerStores: Number(row?.partner_stores || 0),
        customerSavingsInr: Math.round(Number(row?.savings_cents || 0) / 100),
        completedOrders: Number(row?.completed_orders || 0),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoListFood(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await expireOverdueReservations();
    const user = resolveDemoRequestUser(req);

    const search = optionalTrimmedString(req.query.q, 120);
    const category = optionalTrimmedString(req.query.category, 80);
    const categoryId = optionalTrimmedString(req.query.categoryId, 60);
    const subcategoryId = optionalTrimmedString(req.query.subcategoryId, 60);
    const businessId = optionalTrimmedString(req.query.businessId, 60);
    const country = optionalTrimmedString(req.query.country, 80);
    const state = optionalTrimmedString(req.query.state, 80);
    const city = optionalTrimmedString(req.query.city, 120);
    const area = optionalTrimmedString(req.query.neighborhood || req.query.area, 120);
    const dietary = optionalTrimmedString(req.query.dietary, 60);
    const pickupWindow = optionalTrimmedString(req.query.pickupWindow, 30);
    const excludeAllergen = optionalTrimmedString(req.query.excludeAllergen, 60);
    const minPriceCents = req.query.minPriceCents !== undefined ? Number(req.query.minPriceCents) : null;
    const maxPriceCents = req.query.maxPriceCents !== undefined ? Number(req.query.maxPriceCents) : null;
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'pickup_asc';
    const featuredOnly = req.query.featured === 'true' || req.query.featured === '1';
    const includeFilters = req.query.includeFilters !== 'false';
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 18, 50);
    const offset = (page - 1) * limit;

    const latRaw = req.query.lat !== undefined && req.query.lat !== '' ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== undefined && req.query.lng !== '' ? Number(req.query.lng) : NaN;
    const radiusRaw = req.query.radiusKm !== undefined && req.query.radiusKm !== '' ? Number(req.query.radiusKm) : NaN;
    const hasCoords = Number.isFinite(latRaw) && Number.isFinite(lngRaw);
    const radiusKm = Number.isFinite(radiusRaw) && radiusRaw > 0 && radiusRaw <= 100 ? radiusRaw : null;

    const swLat = req.query.swLat !== undefined ? Number(req.query.swLat) : NaN;
    const swLng = req.query.swLng !== undefined ? Number(req.query.swLng) : NaN;
    const neLat = req.query.neLat !== undefined ? Number(req.query.neLat) : NaN;
    const neLng = req.query.neLng !== undefined ? Number(req.query.neLng) : NaN;
    const hasBounds = [swLat, swLng, neLat, neLng].every(Number.isFinite);

    const coverage = await getSandboxCityCoverage(city);
    if (city && city !== 'All' && !coverage.supported) {
      res.status(200).json({
        items: [],
        pagination: {page: 1, limit, total: 0, totalPages: 1},
        filters: includeFilters ? {categories: [], cities: [], areas: []} : undefined,
        locationCoverage: {
          supported: false,
          requestedCity: city,
          matchedCity: coverage.matchedCity,
          message: coverage.message,
          operationalCities: coverage.operationalCities,
          upcomingCities: coverage.upcomingCities,
        },
      });
      return;
    }

    const conditions: string[] = [
      "fl.status = 'ACTIVE'",
      'fl.remaining_quantity > 0',
      'fl.pickup_end_at > NOW()',
      "b.approval_status = 'APPROVED'",
      'b.is_suspended = FALSE',
      'u.is_active = TRUE',
      'COALESCE(b.is_demo, FALSE) = TRUE',
      'COALESCE(fl.is_demo, FALSE) = TRUE',
    ];
    const params: unknown[] = [];

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(fl.title ILIKE $${idx} OR fl.description ILIKE $${idx} OR fl.category ILIKE $${idx} OR b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR COALESCE(b.area, b.neighborhood) ILIKE $${idx})`,
      );
    }
    if (category && category !== 'All') {
      params.push(category);
      conditions.push(`LOWER(fl.category) = LOWER($${params.length})`);
    }
    if (categoryId && isValidUuid(categoryId)) {
      params.push(categoryId);
      conditions.push(`fl.category_id = $${params.length}`);
    }
    if (subcategoryId && isValidUuid(subcategoryId)) {
      params.push(subcategoryId);
      conditions.push(`fl.subcategory_id = $${params.length}`);
    }
    if (businessId && isValidUuid(businessId)) {
      params.push(businessId);
      conditions.push(`fl.business_id = $${params.length}`);
    }
    if (country && country !== 'All') {
      params.push(country);
      conditions.push(`LOWER(b.country) = LOWER($${params.length})`);
    }
    if (state && state !== 'All') {
      params.push(state);
      conditions.push(`LOWER(COALESCE(b.state, '')) = LOWER($${params.length})`);
    }
    if (city && city !== 'All' && coverage.matchedCity) {
      const cityAliases = Array.from(
        new Set([coverage.matchedCity.cityName, ...coverage.matchedCity.aliases].map((a) => a.toLowerCase())),
      );
      params.push(cityAliases);
      conditions.push(`LOWER(b.city) = ANY($${params.length}::text[])`);
    }
    if (area && area !== 'All') {
      params.push(area);
      conditions.push(`LOWER(COALESCE(bb.area, b.area, b.neighborhood)) = LOWER($${params.length})`);
    }
    if (dietary && dietary !== 'All') {
      params.push(dietary);
      conditions.push(`EXISTS (SELECT 1 FROM unnest(COALESCE(fl.dietary_labels, ARRAY[]::text[])) d WHERE LOWER(d) = LOWER($${params.length}))`);
    }
    if (excludeAllergen) {
      params.push(`%${excludeAllergen}%`);
      conditions.push(`fl.allergens NOT ILIKE $${params.length}`);
    }
    if (Number.isFinite(minPriceCents) && (minPriceCents as number) > 0) {
      params.push(Math.round(minPriceCents as number));
      conditions.push(`fl.surplus_price_cents >= $${params.length}`);
    }
    if (Number.isFinite(maxPriceCents) && (maxPriceCents as number) > 0) {
      params.push(Math.round(maxPriceCents as number));
      conditions.push(`fl.surplus_price_cents <= $${params.length}`);
    }
    if (pickupWindow === 'NEXT_2H') {
      conditions.push(`fl.pickup_end_at <= NOW() + INTERVAL '2 hours'`);
    } else if (pickupWindow === 'TODAY') {
      conditions.push(`fl.pickup_end_at <= (CURRENT_DATE + INTERVAL '1 day')`);
    }
    if (featuredOnly) {
      conditions.push('fl.is_featured = TRUE');
    }

    const latExpr = `COALESCE(bb.latitude, b.pickup_latitude, b.latitude)`;
    const lngExpr = `COALESCE(bb.longitude, b.pickup_longitude, b.longitude)`;

    if (hasBounds) {
      params.push(swLat, neLat, swLng, neLng);
      conditions.push(
        `${latExpr} IS NOT NULL AND ${lngExpr} IS NOT NULL AND ${latExpr} BETWEEN $${params.length - 3} AND $${params.length - 2} AND ${lngExpr} BETWEEN $${params.length - 1} AND $${params.length}`,
      );
    }

    let distanceSelect = 'NULL::double precision AS distance_km';
    let distanceOrder = '';
    if (hasCoords) {
      params.push(latRaw, lngRaw);
      const latIdx = params.length - 1;
      const lngIdx = params.length;
      distanceSelect = `CASE WHEN ${latExpr} IS NOT NULL AND ${lngExpr} IS NOT NULL THEN ROUND((6371 * acos(LEAST(1, GREATEST(-1, cos(radians($${latIdx})) * cos(radians(${latExpr})) * cos(radians(${lngExpr}) - radians($${lngIdx})) + sin(radians($${latIdx})) * sin(radians(${latExpr}))))))::numeric, 2)::double precision ELSE NULL END AS distance_km`;
      if (radiusKm !== null) {
        params.push(radiusKm);
        const radIdx = params.length;
        conditions.push(
          `(${latExpr} IS NULL OR ${lngExpr} IS NULL OR (6371 * acos(LEAST(1, GREATEST(-1, cos(radians($${latIdx})) * cos(radians(${latExpr})) * cos(radians(${lngExpr}) - radians($${lngIdx})) + sin(radians($${latIdx})) * sin(radians(${latExpr})))))) <= $${radIdx})`,
        );
      }
      distanceOrder = 'distance_km ASC NULLS LAST, fl.pickup_end_at ASC';
    }

    let orderBy = 'fl.is_featured DESC, fl.pickup_end_at ASC, fl.created_at DESC';
    if (sort === 'price_asc') {
      orderBy = 'fl.surplus_price_cents ASC, fl.pickup_end_at ASC';
    } else if (sort === 'newest') {
      orderBy = 'fl.created_at DESC';
    } else if (sort === 'discount_desc') {
      orderBy = '((fl.original_price_cents - fl.surplus_price_cents)::float / GREATEST(fl.original_price_cents, 1)) DESC, fl.pickup_end_at ASC';
    } else if ((sort === 'nearby' || sort === 'distance') && distanceOrder) {
      orderBy = distanceOrder;
    }

    const whereClause = conditions.join(' AND ');
    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      business_id: string;
      branch_id: string | null;
      branch_name: string | null;
      title: string;
      category: string;
      category_id: string | null;
      subcategory_id: string | null;
      unit_of_measure: string;
      unit_size: string | null;
      dietary_labels: string[] | null;
      is_featured: boolean;
      description: string;
      ingredients: string | null;
      allergens: string;
      image_url: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      total_quantity: number;
      remaining_quantity: number;
      pickup_start_at: string;
      pickup_end_at: string;
      created_at: string;
      business_name: string;
      display_name: string | null;
      street_address: string;
      neighborhood: string;
      city: string;
      state: string | null;
      country: string;
      latitude: number | null;
      longitude: number | null;
      location_verification_status: string | null;
      is_demo: boolean;
      distance_km: number | null;
    }>(
      `SELECT
         fl.id, fl.business_id, fl.branch_id, bb.branch_name, fl.title, fl.category, fl.category_id, fl.subcategory_id,
         fl.unit_of_measure, fl.unit_size, fl.dietary_labels, fl.is_featured, fl.description, fl.ingredients, fl.allergens,
         fl.image_url, fl.original_price_cents, fl.surplus_price_cents, fl.total_quantity, fl.remaining_quantity,
         fl.pickup_start_at, fl.pickup_end_at, fl.created_at,
         b.business_name, b.display_name,
         COALESCE(bb.street_address, b.pickup_street_address, b.street_address) AS street_address,
         COALESCE(bb.area, b.area, b.neighborhood) AS neighborhood,
         COALESCE(bb.city, b.city) AS city,
         b.state, b.country,
         ${latExpr} AS latitude,
         ${lngExpr} AS longitude,
         b.location_verification_status,
         TRUE AS is_demo,
         ${distanceSelect}
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE ${whereClause}
       ORDER BY ${orderBy}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    const listingIds = rowsRes.rows.map((r) => r.id);
    const savedSet = new Set<string>();
    const variantsMap = new Map<
      string,
      Array<{
        id: string;
        variantLabel: string;
        unitSize: string | null;
        originalPriceCents: number;
        surplusPriceCents: number;
        remainingQuantity: number;
        isDefault: boolean;
      }>
    >();

    if (listingIds.length > 0) {
      const [varRes, savedRes] = await Promise.all([
        queryDb<{
          id: string;
          listing_id: string;
          variant_label: string;
          unit_size: string | null;
          original_price_cents: string;
          surplus_price_cents: string;
          remaining_quantity: number;
          is_default: boolean;
        }>(
          `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                  remaining_quantity, is_default
           FROM product_variants
           WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
           ORDER BY is_default DESC, surplus_price_cents ASC`,
          [listingIds],
        ),
        user.role === USER_ROLES.CUSTOMER
          ? queryDb<{listing_id: string}>(
              `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = ANY($2::uuid[])`,
              [user.id, listingIds],
            )
          : Promise.resolve({rows: []}),
      ]);

      for (const v of varRes.rows) {
        const list = variantsMap.get(v.listing_id) || [];
        list.push({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default,
        });
        variantsMap.set(v.listing_id, list);
      }
      for (const s of savedRes.rows) savedSet.add(s.listing_id);
    }

    let filters: {categories: Array<{id: string; name: string; count: number}>; cities: string[]; areas: string[]} | undefined;
    if (includeFilters) {
      const catsState = await getSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []});
      const countsRes = await queryDb<{category: string; city: string; area: string}>(
        `SELECT fl.category, b.city, COALESCE(bb.area, b.area, b.neighborhood) AS area
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         LEFT JOIN business_branches bb ON bb.id = fl.branch_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE`,
      );
      const countByCat = new Map<string, number>();
      const citiesSet = new Set<string>();
      const areasSet = new Set<string>();
      for (const row of countsRes.rows) {
        const key = row.category.toLowerCase();
        countByCat.set(key, (countByCat.get(key) || 0) + 1);
        if (row.city) citiesSet.add(row.city);
        if (row.area) areasSet.add(row.area);
      }
      filters = {
        categories: catsState.categories
          .filter((c) => c.isActive)
          .map((c) => ({
            id: c.id,
            name: c.name,
            count: countByCat.get(c.name.toLowerCase()) || 0,
          })),
        cities: Array.from(citiesSet).sort(),
        areas: Array.from(areasSet).sort(),
      };
    }

    res.status(200).json({
      items: rowsRes.rows.map((row) => {
        const orig = Number(row.original_price_cents);
        const surp = Number(row.surplus_price_cents);
        return {
          id: row.id,
          businessId: row.business_id,
          branchId: row.branch_id,
          branchName: row.branch_name,
          businessName: row.display_name || row.business_name,
          title: row.title,
          category: row.category,
          categoryId: row.category_id,
          subcategoryId: row.subcategory_id,
          unitOfMeasure: row.unit_of_measure,
          unitSize: row.unit_size,
          dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
          isFeatured: row.is_featured,
          description: row.description,
          ingredients: row.ingredients,
          allergens: row.allergens,
          imageUrl: row.image_url,
          originalPriceCents: orig,
          surplusPriceCents: surp,
          discountPercentage: orig > 0 ? Math.max(0, Math.round(((orig - surp) / orig) * 100)) : 0,
          totalQuantity: row.total_quantity,
          remainingQuantity: row.remaining_quantity,
          pickupStartAt: row.pickup_start_at,
          pickupEndAt: row.pickup_end_at,
          streetAddress: row.street_address,
          neighborhood: row.neighborhood,
          area: row.neighborhood,
          city: row.city,
          state: row.state,
          country: row.country,
          latitude: row.latitude !== null ? Number(row.latitude) : null,
          longitude: row.longitude !== null ? Number(row.longitude) : null,
          locationVerificationStatus: row.location_verification_status,
          distanceKm: row.distance_km !== null ? Number(row.distance_km) : null,
          isDemo: true,
          isSaved: savedSet.has(row.id),
          variants: variantsMap.get(row.id) || [],
          createdAt: row.created_at,
        };
      }),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      filters,
      locationCoverage: {
        supported: true,
        requestedCity: city || null,
        matchedCity: coverage.matchedCity,
        message: null,
        operationalCities: coverage.operationalCities,
        upcomingCities: coverage.upcomingCities,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoSearchSuggestions(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const q = optionalTrimmedString(req.query.q, 80);
    if (!q || q.length < 2) {
      res.status(200).json({items: [], stores: [], categories: []});
      return;
    }

    const pattern = `%${q}%`;
    const [itemsRes, storesRes, catsState] = await Promise.all([
      queryDb<{id: string; title: string; category: string; surplus_price_cents: string}>(
        `SELECT fl.id, fl.title, fl.category, fl.surplus_price_cents
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
           AND (fl.title ILIKE $1 OR fl.category ILIKE $1)
         ORDER BY fl.is_featured DESC, fl.pickup_end_at ASC
         LIMIT 6`,
        [pattern],
      ),
      queryDb<{id: string; business_name: string; display_name: string | null; neighborhood: string; city: string}>(
        `SELECT b.id, b.business_name, b.display_name, COALESCE(b.area, b.neighborhood) AS neighborhood, b.city
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE
           AND (b.business_name ILIKE $1 OR COALESCE(b.display_name, '') ILIKE $1 OR COALESCE(b.area, b.neighborhood) ILIKE $1)
         ORDER BY b.business_name ASC
         LIMIT 4`,
        [pattern],
      ),
      getSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []}),
    ]);

    const lowerQ = q.toLowerCase();
    const matchedCats = catsState.categories
      .filter((c) => c.isActive && c.name.toLowerCase().includes(lowerQ))
      .slice(0, 4)
      .map((c) => c.name);

    res.status(200).json({
      items: itemsRes.rows.map((i) => ({
        id: i.id,
        title: i.title,
        category: i.category,
        surplusPriceCents: Number(i.surplus_price_cents),
      })),
      stores: storesRes.rows.map((s) => ({
        id: s.id,
        businessName: s.display_name || s.business_name,
        area: s.neighborhood,
        neighborhood: s.neighborhood,
        city: s.city,
      })),
      categories: matchedCats,
    });
  } catch (err) {
    next(err);
  }
}

export async function demoFoodDetail(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await expireOverdueReservations();
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid food listing ID.', 'INVALID_ID');
    }
    const user = resolveDemoRequestUser(req);

    const rowRes = await queryDb<{
      id: string;
      business_id: string;
      branch_id: string | null;
      branch_name: string | null;
      branch_hours: string | null;
      title: string;
      category: string;
      category_id: string | null;
      subcategory_id: string | null;
      unit_of_measure: string;
      unit_size: string | null;
      dietary_labels: string[] | null;
      storage_instructions: string | null;
      is_featured: boolean;
      description: string;
      ingredients: string | null;
      allergens: string;
      handling_notes: string | null;
      prepared_at: string | null;
      use_by_at: string | null;
      image_url: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      total_quantity: number;
      remaining_quantity: number;
      pickup_start_at: string;
      pickup_end_at: string;
      status: string;
      business_name: string;
      display_name: string | null;
      business_category: string;
      business_description: string | null;
      street_address: string;
      neighborhood: string;
      city: string;
      state: string | null;
      country: string;
      postal_code: string | null;
      landmark: string | null;
      pickup_instructions: string | null;
      contact_phone: string | null;
      fssai_license_number: string | null;
      latitude: number | null;
      longitude: number | null;
      approval_status: string;
      is_suspended: boolean;
      owner_active: boolean;
      follower_count: string;
      is_following: boolean;
      is_saved: boolean;
    }>(
      `SELECT
         fl.*,
         bb.branch_name,
         bb.operating_hours AS branch_hours,
         b.business_name,
         b.display_name,
         b.category AS business_category,
         b.description AS business_description,
         COALESCE(bb.street_address, b.pickup_street_address, b.street_address) AS street_address,
         COALESCE(bb.area, b.area, b.neighborhood) AS neighborhood,
         COALESCE(bb.city, b.city) AS city,
         b.state,
         b.country,
         COALESCE(bb.postal_code, b.postal_code) AS postal_code,
         COALESCE(bb.landmark, b.landmark) AS landmark,
         COALESCE(bb.pickup_instructions, b.pickup_instructions) AS pickup_instructions,
         COALESCE(bb.contact_phone, b.contact_phone) AS contact_phone,
         b.fssai_license_number,
         COALESCE(bb.latitude, b.pickup_latitude, b.latitude) AS latitude,
         COALESCE(bb.longitude, b.pickup_longitude, b.longitude) AS longitude,
         b.approval_status,
         b.is_suspended,
         u.is_active AS owner_active,
         (SELECT COUNT(*) FROM followed_businesses fb WHERE fb.business_id = b.id) AS follower_count,
         EXISTS (SELECT 1 FROM followed_businesses fb WHERE fb.business_id = b.id AND fb.user_id = $2) AS is_following,
         EXISTS (SELECT 1 FROM saved_listings sl WHERE sl.listing_id = fl.id AND sl.user_id = $2) AS is_saved
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE fl.id = $1
         AND COALESCE(b.is_demo, FALSE) = TRUE
         AND COALESCE(fl.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [listingId, user.id],
    );

    if (rowRes.rows.length === 0) {
      throw new ApiError(404, 'Food listing not found.', 'LISTING_NOT_FOUND');
    }

    const row = rowRes.rows[0];
    if (row.approval_status !== 'APPROVED' || row.is_suspended || !row.owner_active) {
      throw new ApiError(404, 'Food listing not found.', 'LISTING_NOT_FOUND');
    }

    const varRes = await queryDb<{
      id: string;
      variant_label: string;
      unit_size: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      total_quantity: number;
      remaining_quantity: number;
      is_default: boolean;
    }>(
      `SELECT id, variant_label, unit_size, original_price_cents, surplus_price_cents,
              total_quantity, remaining_quantity, is_default
       FROM product_variants
       WHERE listing_id = $1 AND is_active = TRUE
       ORDER BY is_default DESC, surplus_price_cents ASC`,
      [row.id],
    );

    const orig = Number(row.original_price_cents);
    const surp = Number(row.surplus_price_cents);

    res.status(200).json({
      item: {
        id: row.id,
        businessId: row.business_id,
        branchId: row.branch_id,
        branchName: row.branch_name,
        branchHours: row.branch_hours,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        isFeatured: row.is_featured,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: orig,
        surplusPriceCents: surp,
        discountPercentage: orig > 0 ? Math.max(0, Math.round(((orig - surp) / orig) * 100)) : 0,
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        businessName: row.display_name || row.business_name,
        businessCategory: row.business_category,
        businessDescription: row.business_description,
        streetAddress: row.street_address,
        neighborhood: row.neighborhood,
        area: row.neighborhood,
        city: row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        landmark: row.landmark,
        pickupInstructions: row.pickup_instructions,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        latitude: row.latitude !== null ? Number(row.latitude) : null,
        longitude: row.longitude !== null ? Number(row.longitude) : null,
        followerCount: Number(row.follower_count || 0),
        isFollowing: Boolean(row.is_following),
        isSaved: Boolean(row.is_saved),
        isDemo: true,
        variants: varRes.rows.map((v) => ({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGeoCoverage(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const coverage = await getSandboxCityCoverage(null);
    res.status(200).json({
      operationalCities: coverage.operationalCities,
      upcomingCities: coverage.upcomingCities,
      defaultCity: coverage.defaultCity,
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGeoCheckCity(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const coverage = await getSandboxCityCoverage(city);
    res.status(200).json({
      supported: coverage.supported,
      requestedCity: city,
      matchedCity: coverage.matchedCity,
      message: coverage.message,
      operationalCities: coverage.operationalCities,
      upcomingCities: coverage.upcomingCities,
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGeoWaitlist(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    const b = req.body || {};
    const cityName = optionalTrimmedString(b.cityName || b.city, 120);
    const stateName = optionalTrimmedString(b.stateName || b.state, 80);
    const locality = optionalTrimmedString(b.area || b.locality, 120);
    const email = normalizeEmail(b.email || user.email || '');

    if (!cityName || cityName.length < 2) {
      throw new ApiError(400, 'Please enter your city name.', 'INVALID_CITY');
    }
    if (!isValidEmail(email)) {
      throw new ApiError(400, 'Please enter a valid email address.', 'INVALID_EMAIL');
    }

    let createdEntry: SandboxWaitlistEntry | null = null;
    await updateSandboxState<SandboxWaitlistEntry[]>('waitlist', [], (items) => {
      const list = Array.isArray(items) ? [...items] : [];
      const existingIdx = list.findIndex(
        (x) => x.cityName.toLowerCase() === cityName.toLowerCase() && x.email.toLowerCase() === email.toLowerCase(),
      );
      if (existingIdx >= 0) {
        list[existingIdx] = {
          ...list[existingIdx],
          locality: locality || list[existingIdx].locality,
          area: locality || list[existingIdx].area,
          stateName: stateName || list[existingIdx].stateName,
        };
        createdEntry = list[existingIdx];
      } else {
        createdEntry = {
          id: crypto.randomUUID(),
          cityName,
          stateName: stateName || 'Andhra Pradesh',
          locality,
          area: locality,
          email,
          createdAt: new Date().toISOString(),
        };
        list.unshift(createdEntry);
      }
      return list;
    });

    res.status(201).json({
      registered: true,
      waitlistRequest: createdEntry,
      message: `Thanks! We added ${email} to the sandbox waitlist for ${cityName}.`,
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGeoHierarchy(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const levelParam = typeof req.query.level === 'string' ? req.query.level.toUpperCase() : '';
    const parentId = optionalTrimmedString(req.query.parentId, 60);
    const locations = await getSandboxState<SandboxLocation[]>('locations', []);
    let items = locations.filter((l) => l.isActive);
    if (['COUNTRY', 'STATE', 'DISTRICT', 'CITY', 'AREA'].includes(levelParam)) {
      items = items.filter((l) => l.level === levelParam);
    }
    if (parentId) {
      items = items.filter((l) => l.parentId === parentId);
    }
    res.status(200).json({items});
  } catch (err) {
    next(err);
  }
}

export async function demoGeoCategories(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const [catsState, countsRes] = await Promise.all([
      getSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []}),
      queryDb<{category: string; cnt: string}>(
        `SELECT fl.category, COUNT(*) AS cnt
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
         GROUP BY fl.category`,
      ),
    ]);

    const countMap = new Map(countsRes.rows.map((r) => [r.category.toLowerCase(), Number(r.cnt || 0)]));
    res.status(200).json({
      items: catsState.categories
        .filter((c) => c.isActive)
        .map((c) => ({
          id: c.id,
          name: c.name,
          slug: c.slug,
          description: c.description,
          iconName: c.iconName,
          sortOrder: c.sortOrder,
          activeListingsCount: countMap.get(c.name.toLowerCase()) || 0,
          subcategories: catsState.subcategories.filter((s) => s.isActive && s.categoryId === c.id),
        })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGeoDirectory(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const search = optionalTrimmedString(req.query.q, 120)?.toLowerCase() || '';
    const [partnersRes, dirState] = await Promise.all([
      queryDb<{
        id: string;
        business_name: string;
        display_name: string | null;
        category: string;
        description: string | null;
        street_address: string;
        pickup_street_address: string | null;
        landmark: string | null;
        neighborhood: string;
        area: string | null;
        city: string;
        state: string | null;
        country: string;
        postal_code: string | null;
        latitude: number | null;
        longitude: number | null;
        pickup_latitude: number | null;
        pickup_longitude: number | null;
        location_verification_status: string | null;
        verification_status: string;
        contact_phone: string | null;
        active_listings_count: string;
      }>(
        `SELECT b.*,
                (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE) AS active_listings_count
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE
         ORDER BY b.business_name ASC`,
      ),
      getSandboxState<SandboxDirectoryEntry[]>('directory', []),
    ]);

    const partnerItems = partnersRes.rows
      .map((row) => ({
        id: row.id,
        businessId: row.id,
        entryType: 'DEMO_PARTNER',
        isPartner: true,
        isDemo: true,
        businessName: row.display_name || row.business_name,
        category: row.category,
        description: row.description,
        streetAddress: row.pickup_street_address || row.street_address,
        landmark: row.landmark,
        area: row.area || row.neighborhood,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: Number(row.pickup_latitude ?? row.latitude),
        longitude: Number(row.pickup_longitude ?? row.longitude),
        locationVerificationStatus: row.location_verification_status || 'ADMIN_VERIFIED',
        partnerBadge: 'Simulated Demo Store',
        verificationStatus: row.verification_status,
        displayPhonePublic: row.contact_phone,
        activeListingsCount: Number(row.active_listings_count || 0),
        catalogueCount: 0,
      }))
      .filter(
        (x) =>
          !search ||
          x.businessName.toLowerCase().includes(search) ||
          x.area.toLowerCase().includes(search) ||
          x.category.toLowerCase().includes(search),
      );

    const directoryItems = dirState
      .filter((d) => !d.claimedBusinessId && !['REJECTED', 'SUSPENDED'].includes(d.directoryStatus))
      .map((d) => ({
        id: d.id,
        businessId: null,
        directoryEntryId: d.id,
        entryType: 'DIRECTORY',
        isPartner: false,
        isDemo: false,
        businessName: d.businessName,
        category: d.category,
        description: d.sourceEvidenceNote,
        streetAddress: d.streetAddress,
        area: d.area,
        neighborhood: d.area,
        city: d.city,
        state: d.state,
        country: d.country,
        postalCode: d.postalCode,
        latitude: d.latitude,
        longitude: d.longitude,
        locationVerificationStatus: d.locationVerificationStatus,
        directoryStatus: d.directoryStatus,
        partnerBadge: 'Not yet a TAVLO partner',
        displayPhonePublic: d.displayPhonePublic,
        activeListingsCount: 0,
        catalogueCount: d.catalogueCount || 0,
      }))
      .filter(
        (x) =>
          !search ||
          x.businessName.toLowerCase().includes(search) ||
          x.area.toLowerCase().includes(search) ||
          x.category.toLowerCase().includes(search),
      );

    res.status(200).json({items: [...partnerItems, ...directoryItems]});
  } catch (err) {
    next(err);
  }
}

export async function demoGeoCatalogue(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = optionalTrimmedString(req.query.businessId, 60);
    const category = optionalTrimmedString(req.query.category, 80);
    const search = optionalTrimmedString(req.query.q, 120);

    const conds: string[] = ['pci.is_available = TRUE', 'COALESCE(pci.is_demo, FALSE) = TRUE'];
    const params: unknown[] = [];

    if (businessId && isValidUuid(businessId)) {
      params.push(businessId);
      conds.push(`pci.business_id = $${params.length}`);
    }
    if (category && category !== 'All') {
      params.push(category);
      conds.push(`LOWER(pci.category) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      conds.push(`(pci.title ILIKE $${params.length} OR pci.category ILIKE $${params.length})`);
    }

    const rowsRes = await queryDb<{
      id: string;
      canonical_key: string;
      directory_entry_id: string | null;
      business_id: string | null;
      store_name: string | null;
      store_area: string | null;
      store_city: string | null;
      title: string;
      category: string;
      description: string | null;
      unit_size: string | null;
      price_cents: string | null;
      currency: string;
      variant_notes: string | null;
      source_url: string | null;
      source_provenance: string | null;
      image_url: string | null;
    }>(
      `SELECT pci.id, pci.canonical_key, pci.directory_entry_id, pci.business_id,
              COALESCE(b.display_name, b.business_name) AS store_name,
              COALESCE(b.area, b.neighborhood) AS store_area,
              b.city AS store_city,
              pci.title, pci.category, pci.description, pci.unit_size, pci.price_cents,
              pci.currency, pci.variant_notes, pci.source_url, pci.source_provenance, pci.image_url
       FROM product_catalogue_items pci
       LEFT JOIN businesses b ON b.id = pci.business_id
       WHERE ${conds.join(' AND ')}
       ORDER BY pci.category ASC, pci.title ASC
       LIMIT 100`,
      params,
    );

    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        canonicalKey: r.canonical_key,
        directoryEntryId: r.directory_entry_id,
        businessId: r.business_id,
        storeName: r.store_name,
        storeArea: r.store_area,
        storeCity: r.store_city,
        title: r.title,
        category: r.category,
        description: r.description,
        unitSize: r.unit_size,
        priceCents: r.price_cents !== null ? Number(r.price_cents) : null,
        currency: r.currency,
        variantNotes: r.variant_notes,
        sourceUrl: r.source_url,
        sourceProvenance: r.source_provenance,
        imageUrl: r.image_url,
        isDemo: true,
        isCatalogueOnly: true,
        reservable: false,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGeoNearbyStores(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const search = optionalTrimmedString(req.query.q, 120)?.toLowerCase() || '';
    const latRaw = req.query.lat !== undefined && req.query.lat !== '' ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== undefined && req.query.lng !== '' ? Number(req.query.lng) : NaN;
    const radiusRaw = req.query.radiusKm !== undefined && req.query.radiusKm !== '' ? Number(req.query.radiusKm) : NaN;
    const hasCoords = Number.isFinite(latRaw) && Number.isFinite(lngRaw);
    const radiusKm = Number.isFinite(radiusRaw) && radiusRaw > 0 ? radiusRaw : null;

    const coverage = await getSandboxCityCoverage(city);
    if (city && city !== 'All' && !coverage.supported) {
      res.status(200).json({
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: [],
      });
      return;
    }

    const [partnersRes, dirState] = await Promise.all([
      queryDb<{
        id: string;
        business_name: string;
        display_name: string | null;
        category: string;
        description: string | null;
        contact_phone: string | null;
        street_address: string;
        pickup_street_address: string | null;
        landmark: string | null;
        neighborhood: string;
        area: string | null;
        city: string;
        district: string | null;
        state: string | null;
        country: string;
        postal_code: string | null;
        latitude: number | null;
        longitude: number | null;
        pickup_latitude: number | null;
        pickup_longitude: number | null;
        formatted_address: string | null;
        google_place_id: string | null;
        geocode_source: string | null;
        location_verification_status: string | null;
        verification_status: string;
        active_listings_count: string;
        min_surplus_price_cents: string | null;
        catalogue_count: string;
      }>(
        `SELECT b.*,
                (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE) AS active_listings_count,
                (SELECT MIN(fl.surplus_price_cents) FROM food_listings fl WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE) AS min_surplus_price_cents,
                (SELECT COUNT(*) FROM product_catalogue_items pci WHERE pci.business_id = b.id AND pci.is_available = TRUE AND COALESCE(pci.is_demo, FALSE) = TRUE) AS catalogue_count
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE
         ORDER BY b.business_name ASC`,
      ),
      getSandboxState<SandboxDirectoryEntry[]>('directory', []),
    ]);

    const partnerIds = partnersRes.rows.map((p) => p.id);
    const previewByBiz = new Map<string, Array<Record<string, unknown>>>();
    if (partnerIds.length > 0) {
      const pRes = await queryDb<{
        id: string;
        business_id: string;
        title: string;
        category: string;
        image_url: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        remaining_quantity: number;
        pickup_start_at: string;
        pickup_end_at: string;
      }>(
        `SELECT id, business_id, title, category, image_url, original_price_cents, surplus_price_cents,
                remaining_quantity, pickup_start_at, pickup_end_at
         FROM food_listings
         WHERE business_id = ANY($1::uuid[])
           AND status = 'ACTIVE' AND remaining_quantity > 0 AND pickup_end_at > NOW()
           AND COALESCE(is_demo, FALSE) = TRUE
         ORDER BY is_featured DESC, pickup_end_at ASC`,
        [partnerIds],
      );
      for (const p of pRes.rows) {
        const list = previewByBiz.get(p.business_id) || [];
        list.push({
          id: p.id,
          title: p.title,
          category: p.category,
          imageUrl: p.image_url,
          originalPriceCents: Number(p.original_price_cents),
          surplusPriceCents: Number(p.surplus_price_cents),
          remainingQuantity: p.remaining_quantity,
          pickupStartAt: p.pickup_start_at,
          pickupEndAt: p.pickup_end_at,
        });
        previewByBiz.set(p.business_id, list);
      }
    }

    const partnerItems = partnersRes.rows.map((row) => {
      const lat = row.pickup_latitude !== null ? Number(row.pickup_latitude) : row.latitude !== null ? Number(row.latitude) : null;
      const lng = row.pickup_longitude !== null ? Number(row.pickup_longitude) : row.longitude !== null ? Number(row.longitude) : null;
      const distanceKm = hasCoords && lat !== null && lng !== null ? calculateHaversineKm(latRaw, lngRaw, lat, lng) : null;
      return {
        id: row.id,
        businessId: row.id,
        directoryEntryId: null,
        entryType: 'DEMO_PARTNER',
        isPartner: true,
        isDemo: true,
        businessName: row.display_name || row.business_name,
        legalName: row.business_name,
        category: row.category,
        description: row.description,
        streetAddress: row.pickup_street_address || row.street_address,
        landmark: row.landmark,
        area: row.area || row.neighborhood,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        district: row.district,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: lat,
        longitude: lng,
        formattedAddress: row.formatted_address,
        placeId: row.google_place_id,
        geocodeSource: row.geocode_source,
        locationVerificationStatus: row.location_verification_status || 'ADMIN_VERIFIED',
        directoryStatus: 'DEMO_PARTNER',
        partnerBadge: 'Simulated Demo Store',
        verificationStatus: row.verification_status,
        displayPhonePublic: row.contact_phone,
        hoursText: null,
        activeListingsCount: Number(row.active_listings_count || 0),
        minSurplusPriceCents: row.min_surplus_price_cents ? Number(row.min_surplus_price_cents) : null,
        catalogueCount: Number(row.catalogue_count || 0),
        previewProducts: previewByBiz.get(row.id) || [],
        distanceKm,
      };
    });

    const directoryItems = dirState
      .filter((d) => !d.claimedBusinessId && !['REJECTED', 'SUSPENDED'].includes(d.directoryStatus))
      .map((d) => {
        const distanceKm = hasCoords && d.latitude !== null && d.longitude !== null ? calculateHaversineKm(latRaw, lngRaw, d.latitude, d.longitude) : null;
        return {
          id: d.id,
          businessId: null,
          directoryEntryId: d.id,
          canonicalKey: d.canonicalKey,
          entryType: 'DIRECTORY',
          isPartner: false,
          isDemo: false,
          businessName: d.businessName,
          legalName: d.legalName,
          category: d.category,
          description: d.sourceEvidenceNote,
          streetAddress: d.streetAddress,
          landmark: null,
          area: d.area,
          neighborhood: d.area,
          city: d.city,
          district: 'East Godavari',
          state: d.state,
          country: d.country,
          postalCode: d.postalCode,
          latitude: d.latitude,
          longitude: d.longitude,
          formattedAddress: d.formattedAddress,
          placeId: d.placeId,
          geocodeSource: d.geocodeSource,
          locationVerificationStatus: d.locationVerificationStatus,
          directoryStatus: d.directoryStatus,
          partnerBadge: 'Not yet a TAVLO partner',
          verificationStatus: d.locationVerificationStatus,
          displayPhonePublic: d.displayPhonePublic,
          activeListingsCount: 0,
          minSurplusPriceCents: null,
          catalogueCount: d.catalogueCount || 0,
          previewProducts: [],
          distanceKm,
        };
      });

    let combined = [...partnerItems, ...directoryItems].filter((item) => {
      if (!search) return true;
      return (
        item.businessName.toLowerCase().includes(search) ||
        (item.area || '').toLowerCase().includes(search) ||
        (item.category || '').toLowerCase().includes(search)
      );
    });
    if (hasCoords && radiusKm !== null) {
      combined = combined.filter((s) => s.distanceKm === null || s.distanceKm <= radiusKm);
    }

    combined.sort((a, b) => {
      if (a.isPartner !== b.isPartner) return a.isPartner ? -1 : 1;
      if (a.activeListingsCount !== b.activeListingsCount) return b.activeListingsCount - a.activeListingsCount;
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      return a.businessName.localeCompare(b.businessName);
    });

    res.status(200).json({
      supported: true,
      message: null,
      matchedCity: coverage.matchedCity,
      items: combined,
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGeoStoreDetail(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid store ID.', 'INVALID_ID');
    }
    const user = resolveDemoRequestUser(req);

    const bizRes = await queryDb<{
      id: string;
      business_name: string;
      display_name: string | null;
      category: string;
      description: string | null;
      contact_phone: string | null;
      street_address: string;
      pickup_street_address: string | null;
      landmark: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      district: string | null;
      state: string | null;
      country: string;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
      pickup_latitude: number | null;
      pickup_longitude: number | null;
      pickup_instructions: string | null;
      fssai_license_number: string | null;
      verification_status: string;
      location_verification_status: string | null;
    }>(
      `SELECT b.*
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       WHERE b.id = $1
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [id],
    );

    if (bizRes.rows.length > 0) {
      const b = bizRes.rows[0];
      const [listingsRes, catalogueRes, branchesRes, followRes] = await Promise.all([
        queryDb<{
          id: string;
          title: string;
          category: string;
          unit_of_measure: string;
          unit_size: string | null;
          dietary_labels: string[] | null;
          description: string;
          ingredients: string | null;
          allergens: string;
          image_url: string | null;
          original_price_cents: string;
          surplus_price_cents: string;
          total_quantity: number;
          remaining_quantity: number;
          pickup_start_at: string;
          pickup_end_at: string;
          is_featured: boolean;
        }>(
          `SELECT id, title, category, unit_of_measure, unit_size, dietary_labels, description,
                  ingredients, allergens, image_url, original_price_cents, surplus_price_cents,
                  total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, is_featured
           FROM food_listings
           WHERE business_id = $1 AND status = 'ACTIVE' AND remaining_quantity > 0 AND pickup_end_at > NOW()
             AND COALESCE(is_demo, FALSE) = TRUE
           ORDER BY is_featured DESC, pickup_end_at ASC`,
          [b.id],
        ),
        queryDb<{
          id: string;
          title: string;
          category: string;
          description: string | null;
          unit_size: string | null;
          price_cents: string | null;
          currency: string;
          variant_notes: string | null;
          image_url: string | null;
          source_provenance: string | null;
        }>(
          `SELECT id, title, category, description, unit_size, price_cents, currency,
                  variant_notes, image_url, source_provenance
           FROM product_catalogue_items
           WHERE business_id = $1 AND is_available = TRUE AND COALESCE(is_demo, FALSE) = TRUE
           ORDER BY category ASC, title ASC`,
          [b.id],
        ),
        queryDb<{
          id: string;
          branch_name: string;
          street_address: string;
          area: string;
          city: string;
          operating_hours: string | null;
          latitude: number | null;
          longitude: number | null;
        }>(
          `SELECT id, branch_name, street_address, area, city, operating_hours, latitude, longitude
           FROM business_branches
           WHERE business_id = $1 AND is_active = TRUE
           ORDER BY is_primary DESC, created_at ASC`,
          [b.id],
        ),
        queryDb<{cnt: string; is_following: boolean}>(
          `SELECT
             (SELECT COUNT(*) FROM followed_businesses WHERE business_id = $1) AS cnt,
             EXISTS (SELECT 1 FROM followed_businesses WHERE user_id = $2 AND business_id = $1) AS is_following`,
          [b.id, user.id],
        ),
      ]);

      const listingIds = listingsRes.rows.map((l) => l.id);
      const savedSet = new Set<string>();
      const variantsMap = new Map<string, Array<Record<string, unknown>>>();
      if (listingIds.length > 0) {
        const [varRes, savedRes] = await Promise.all([
          queryDb<{
            id: string;
            listing_id: string;
            variant_label: string;
            unit_size: string | null;
            original_price_cents: string;
            surplus_price_cents: string;
            remaining_quantity: number;
            is_default: boolean;
          }>(
            `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                    remaining_quantity, is_default
             FROM product_variants
             WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
             ORDER BY is_default DESC, surplus_price_cents ASC`,
            [listingIds],
          ),
          queryDb<{listing_id: string}>(
            `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = ANY($2::uuid[])`,
            [user.id, listingIds],
          ),
        ]);
        for (const v of varRes.rows) {
          const list = variantsMap.get(v.listing_id) || [];
          list.push({
            id: v.id,
            variantLabel: v.variant_label,
            unitSize: v.unit_size,
            originalPriceCents: Number(v.original_price_cents),
            surplusPriceCents: Number(v.surplus_price_cents),
            remainingQuantity: v.remaining_quantity,
            isDefault: v.is_default,
          });
          variantsMap.set(v.listing_id, list);
        }
        for (const s of savedRes.rows) savedSet.add(s.listing_id);
      }

      const lat = b.pickup_latitude ?? b.latitude;
      const lng = b.pickup_longitude ?? b.longitude;

      res.status(200).json({
        entryType: 'DEMO_PARTNER',
        isPartner: true,
        isDemo: true,
        store: {
          id: b.id,
          businessId: b.id,
          businessName: b.display_name || b.business_name,
          category: b.category,
          description: b.description,
          contactPhone: b.contact_phone,
          streetAddress: b.pickup_street_address || b.street_address,
          landmark: b.landmark,
          area: b.area || b.neighborhood,
          neighborhood: b.area || b.neighborhood,
          city: b.city,
          district: b.district,
          state: b.state,
          country: b.country,
          postalCode: b.postal_code,
          latitude: lat !== null ? Number(lat) : null,
          longitude: lng !== null ? Number(lng) : null,
          pickupInstructions: b.pickup_instructions,
          fssaiLicenseNumber: b.fssai_license_number,
          verificationStatus: b.verification_status,
          locationVerificationStatus: b.location_verification_status || 'ADMIN_VERIFIED',
          partnerBadge: 'Simulated Demo Store',
          followersCount: Number(followRes.rows[0]?.cnt || 0),
          isFollowing: Boolean(followRes.rows[0]?.is_following),
          branches: branchesRes.rows.map((br) => ({
            id: br.id,
            branchName: br.branch_name,
            streetAddress: br.street_address,
            area: br.area,
            city: br.city,
            operatingHours: br.operating_hours,
            latitude: br.latitude !== null ? Number(br.latitude) : null,
            longitude: br.longitude !== null ? Number(br.longitude) : null,
          })),
        },
        activeListings: listingsRes.rows.map((l) => ({
          id: l.id,
          businessId: b.id,
          businessName: b.display_name || b.business_name,
          neighborhood: b.area || b.neighborhood,
          city: b.city,
          title: l.title,
          category: l.category,
          unitOfMeasure: l.unit_of_measure,
          unitSize: l.unit_size,
          dietaryLabels: Array.isArray(l.dietary_labels) ? l.dietary_labels : [],
          description: l.description,
          ingredients: l.ingredients,
          allergens: l.allergens,
          imageUrl: l.image_url,
          originalPriceCents: Number(l.original_price_cents),
          surplusPriceCents: Number(l.surplus_price_cents),
          totalQuantity: l.total_quantity,
          remainingQuantity: l.remaining_quantity,
          pickupStartAt: l.pickup_start_at,
          pickupEndAt: l.pickup_end_at,
          isFeatured: l.is_featured,
          isDemo: true,
          variants: variantsMap.get(l.id) || [],
          isSaved: savedSet.has(l.id),
        })),
        catalogueItems: catalogueRes.rows.map((c) => ({
          id: c.id,
          title: c.title,
          category: c.category,
          description: c.description,
          unitSize: c.unit_size,
          priceCents: c.price_cents !== null ? Number(c.price_cents) : null,
          currency: c.currency,
          variantNotes: c.variant_notes,
          imageUrl: c.image_url,
          sourceProvenance: c.source_provenance,
          isCatalogueOnly: true,
          reservable: false,
        })),
      });
      return;
    }

    const dirState = await getSandboxState<SandboxDirectoryEntry[]>('directory', []);
    const dir = dirState.find((d) => d.id === id && !['REJECTED', 'SUSPENDED'].includes(d.directoryStatus));
    if (!dir) {
      throw new ApiError(404, 'Store not found.', 'STORE_NOT_FOUND');
    }

    res.status(200).json({
      entryType: 'DIRECTORY',
      isPartner: false,
      isDemo: false,
      store: {
        id: dir.id,
        businessId: null,
        businessName: dir.businessName,
        category: dir.category,
        description: dir.sourceEvidenceNote,
        contactPhone: dir.displayPhonePublic,
        streetAddress: dir.streetAddress,
        landmark: null,
        area: dir.area,
        neighborhood: dir.area,
        city: dir.city,
        district: 'East Godavari',
        state: dir.state,
        country: dir.country,
        postalCode: dir.postalCode,
        latitude: dir.latitude,
        longitude: dir.longitude,
        verificationStatus: dir.locationVerificationStatus,
        locationVerificationStatus: dir.locationVerificationStatus,
        partnerBadge: 'Not yet a TAVLO partner',
        followersCount: 0,
        isFollowing: false,
        branches: [],
      },
      activeListings: [],
      catalogueItems: [],
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGeoGeocode(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const query = optionalTrimmedString(req.body?.address || req.body?.query, 300);
    const regionCode = optionalTrimmedString(req.body?.regionCode, 4) || 'IN';
    if (!query || query.length < 3) {
      throw new ApiError(400, 'Please enter an address or landmark to search.', 'INVALID_ADDRESS');
    }
    const candidates = await forwardGeocodeAddress(query, regionCode);
    res.status(200).json({candidates});
  } catch (err) {
    next(err);
  }
}

export async function demoGeoReverse(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const lat = Number(req.body?.lat ?? req.body?.latitude);
    const lng = Number(req.body?.lng ?? req.body?.longitude);
    if (!isValidCoordinates(lat, lng)) {
      throw new ApiError(400, 'Valid latitude and longitude coordinates are required.', 'INVALID_COORDINATES');
    }
    const result = await reverseGeocodeCoordinates(lat, lng);
    res.status(200).json({result});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// DEMO CUSTOMER ENDPOINTS (strictly demo_customer & is_demo = TRUE)
// ---------------------------------------------------------------------------
export async function demoCustomerDashboard(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    await expireOverdueReservations();

    const statsRes = await queryDb<{
      total_orders: string;
      active_orders: string;
      completed_pickups: string;
      cancelled_orders: string;
      expired_orders: string;
      total_saved_cents: string;
      cart_count: string;
      saved_count: string;
      points_balance: string;
      followed_count: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS active_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_pickups,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'EXPIRED') AS expired_orders,
         COALESCE((SELECT SUM(savings_cents) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED'), 0) AS total_saved_cents,
         COALESCE((SELECT SUM(ci.quantity) FROM cart_items ci JOIN food_listings fl ON fl.id = ci.listing_id JOIN businesses b ON b.id = fl.business_id WHERE ci.customer_user_id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE), 0) AS cart_count,
         (SELECT COUNT(*) FROM saved_listings sl JOIN food_listings fl ON fl.id = sl.listing_id JOIN businesses b ON b.id = fl.business_id WHERE sl.user_id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE) AS saved_count,
         COALESCE((SELECT SUM(delta) FROM points_ledger WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE), 0) AS points_balance,
         (SELECT COUNT(*) FROM followed_businesses fb JOIN businesses b ON b.id = fb.business_id WHERE fb.user_id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE) AS followed_count`,
      [userId],
    );

    const [nextPickupRes, recentOrdersRes] = await Promise.all([
      queryDb<{
        id: string;
        order_number: string;
        business_id: string;
        business_name: string;
        display_name: string | null;
        street_address: string;
        pickup_street_address: string | null;
        neighborhood: string;
        area: string | null;
        city: string;
        status: string;
        subtotal_cents: string;
        pickup_start_at: string;
        pickup_end_at: string;
        pickup_code_ciphertext: string | null;
        item_summary: string | null;
        total_units: string;
      }>(
        `SELECT o.id, o.order_number, o.business_id, b.business_name, b.display_name, b.street_address,
                b.pickup_street_address, b.neighborhood, b.area, b.city, o.status, o.subtotal_cents,
                o.pickup_start_at, o.pickup_end_at, o.pickup_code_ciphertext,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.customer_user_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE
           AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND o.pickup_end_at > NOW()
         ORDER BY o.pickup_end_at ASC
         LIMIT 1`,
        [userId],
      ),
      queryDb<{
        id: string;
        order_number: string;
        business_name: string;
        display_name: string | null;
        neighborhood: string;
        area: string | null;
        status: string;
        subtotal_cents: string;
        pickup_start_at: string;
        pickup_end_at: string;
        created_at: string;
        pickup_code_ciphertext: string | null;
        item_summary: string | null;
        total_units: string;
      }>(
        `SELECT o.id, o.order_number, b.business_name, b.display_name, b.neighborhood, b.area, o.status,
                o.subtotal_cents, o.pickup_start_at, o.pickup_end_at, o.created_at, o.pickup_code_ciphertext,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.customer_user_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE
         ORDER BY o.created_at DESC
         LIMIT 6`,
        [userId],
      ),
    ]);

    const s = statsRes.rows[0];
    const nextPickup = nextPickupRes.rows[0];
    const nextCode = nextPickup?.pickup_code_ciphertext ? decryptDemoPickupCode(nextPickup.pickup_code_ciphertext) : null;

    res.status(200).json({
      stats: {
        totalReservations: Number(s?.total_orders || 0),
        activeReservations: Number(s?.active_orders || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        cancelledReservations: Number(s?.cancelled_orders || 0),
        expiredReservations: Number(s?.expired_orders || 0),
        totalSavedCents: Number(s?.total_saved_cents || 0),
        cartCount: Number(s?.cart_count || 0),
        savedCount: Number(s?.saved_count || 0),
        pointsBalance: Number(s?.points_balance || 0),
        followedCount: Number(s?.followed_count || 0),
      },
      nextPickup: nextPickup
        ? {
            id: nextPickup.id,
            orderNumber: nextPickup.order_number,
            businessId: nextPickup.business_id,
            listingTitle: nextPickup.item_summary || 'Demo Surplus Order',
            businessName: nextPickup.display_name || nextPickup.business_name,
            streetAddress: nextPickup.pickup_street_address || nextPickup.street_address,
            neighborhood: nextPickup.area || nextPickup.neighborhood,
            city: nextPickup.city,
            quantity: Number(nextPickup.total_units || 1),
            totalPriceCents: Number(nextPickup.subtotal_cents),
            status: nextPickup.status,
            pickupStartAt: nextPickup.pickup_start_at,
            pickupEndAt: nextPickup.pickup_end_at,
            pickupCode: nextCode,
          }
        : null,
      recentReservations: recentOrdersRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        listingTitle: r.item_summary || 'Demo Surplus Order',
        businessName: r.display_name || r.business_name,
        neighborhood: r.area || r.neighborhood,
        quantity: Number(r.total_units || 1),
        totalPriceCents: Number(r.subtotal_cents),
        status: r.status,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        reservedAt: r.created_at,
        pickupCode:
          ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(r.status) && r.pickup_code_ciphertext
            ? decryptDemoPickupCode(r.pickup_code_ciphertext)
            : null,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetCustomerProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rowRes = await queryDb<{
      id: string;
      email: string;
      full_name: string;
      phone: string | null;
      preferred_neighborhood: string | null;
      country: string | null;
      state: string | null;
      district: string | null;
      city: string | null;
      area: string | null;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
      search_radius_km: number | null;
      dietary_preferences: string[] | null;
      saved_allergens: string[] | null;
      created_at: string;
    }>(
      `SELECT u.id, u.email, u.full_name, cp.phone, cp.preferred_neighborhood,
              cp.country, cp.state, cp.district, cp.city, cp.area, cp.postal_code,
              cp.latitude, cp.longitude, cp.search_radius_km,
              cp.dietary_preferences, cp.saved_allergens, u.created_at
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1 AND COALESCE(u.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [userId],
    );
    const r = rowRes.rows[0];
    if (!r) throw new ApiError(404, 'Customer profile not found.', 'NOT_FOUND');

    res.status(200).json({
      profile: {
        id: r.id,
        email: r.email,
        fullName: r.full_name,
        phone: r.phone || '',
        preferredNeighborhood: r.area || r.preferred_neighborhood || 'Hukumpeta',
        country: r.country || 'India',
        state: r.state || 'Andhra Pradesh',
        district: r.district || 'East Godavari',
        city: r.city || 'Rajahmundry',
        area: r.area || r.preferred_neighborhood || 'Hukumpeta',
        postalCode: r.postal_code || '',
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        searchRadiusKm: r.search_radius_km || 10,
        dietaryPreferences: Array.isArray(r.dietary_preferences) ? r.dietary_preferences : [],
        savedAllergens: Array.isArray(r.saved_allergens) ? r.saved_allergens : [],
        createdAt: r.created_at,
        isDemo: true,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateCustomerProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const body = req.body || {};
    const fullName = optionalTrimmedString(body.fullName, 120);
    const phone = optionalTrimmedString(body.phone, 40);
    const area = optionalTrimmedString(body.area || body.preferredNeighborhood, 120) || 'Hukumpeta';
    const country = optionalTrimmedString(body.country, 80) || 'India';
    const state = optionalTrimmedString(body.state, 80) || 'Andhra Pradesh';
    const district = optionalTrimmedString(body.district, 80);
    const city = optionalTrimmedString(body.city, 120) || 'Rajahmundry';
    const postalCode = optionalTrimmedString(body.postalCode, 24);
    const radiusKmRaw = Number(body.searchRadiusKm);
    const searchRadiusKm = Number.isInteger(radiusKmRaw) && radiusKmRaw >= 1 && radiusKmRaw <= 100 ? radiusKmRaw : 10;
    const dietaryPreferences = sanitizeStringList(body.dietaryPreferences, 10, 40);
    const savedAllergens = sanitizeStringList(body.savedAllergens, 12, 40);

    let latitude: number | null = null;
    let longitude: number | null = null;
    if (body.latitude !== undefined && body.latitude !== null && body.latitude !== '') {
      if (!isValidCoordinates(body.latitude, body.longitude)) {
        throw new ApiError(400, 'Latitude and longitude must be valid coordinates.', 'INVALID_COORDINATES');
      }
      latitude = Number(body.latitude);
      longitude = Number(body.longitude);
    }

    if (!isNonEmptyString(fullName, 120) || fullName.length < 2) {
      throw new ApiError(400, 'Full name must be at least 2 characters.', 'INVALID_NAME');
    }

    await queryDb(`UPDATE users SET full_name = $1 WHERE id = $2 AND COALESCE(is_demo, FALSE) = TRUE`, [fullName, userId]);
    await queryDb(
      `INSERT INTO customer_profiles (
         user_id, phone, preferred_neighborhood, country, state, district, city, area,
         postal_code, latitude, longitude, search_radius_km, dietary_preferences, saved_allergens
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (user_id) DO UPDATE SET
         phone = EXCLUDED.phone,
         preferred_neighborhood = EXCLUDED.preferred_neighborhood,
         country = EXCLUDED.country,
         state = EXCLUDED.state,
         district = EXCLUDED.district,
         city = EXCLUDED.city,
         area = EXCLUDED.area,
         postal_code = EXCLUDED.postal_code,
         latitude = COALESCE(EXCLUDED.latitude, customer_profiles.latitude),
         longitude = COALESCE(EXCLUDED.longitude, customer_profiles.longitude),
         search_radius_km = EXCLUDED.search_radius_km,
         dietary_preferences = EXCLUDED.dietary_preferences,
         saved_allergens = EXCLUDED.saved_allergens`,
      [
        userId,
        phone,
        area,
        country,
        state,
        district,
        city,
        area,
        postalCode,
        latitude,
        longitude,
        searchRadiusKm,
        dietaryPreferences,
        savedAllergens,
      ],
    );

    res.status(200).json({
      profile: {
        fullName,
        phone: phone || '',
        preferredNeighborhood: area,
        country,
        state,
        district: district || '',
        city,
        area,
        postalCode: postalCode || '',
        latitude,
        longitude,
        searchRadiusKm,
        dietaryPreferences,
        savedAllergens,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetCustomerPoints(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const defaultCfg = await getActivePointsConfig();
    const [config, referralCode, totalsRes, historyRes, referralsRes] = await Promise.all([
      getSandboxState<SandboxPointsConfig>('points_config', defaultCfg),
      ensureUserReferralCode(userId),
      queryDb<{balance: string; earned: string; redeemed: string}>(
        `SELECT
           COALESCE(SUM(delta), 0) AS balance,
           COALESCE(SUM(delta) FILTER (WHERE delta > 0), 0) AS earned,
           COALESCE(ABS(SUM(delta) FILTER (WHERE delta < 0)), 0) AS redeemed
         FROM points_ledger
         WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE`,
        [userId],
      ),
      queryDb<{
        id: string;
        delta: number;
        event_type: string;
        order_id: string | null;
        note: string | null;
        created_at: string;
      }>(
        `SELECT id, delta, event_type, order_id, note, created_at
         FROM points_ledger
         WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE
         ORDER BY created_at DESC
         LIMIT 40`,
        [userId],
      ),
      queryDb<{qualified_count: string; pending_count: string}>(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'QUALIFIED') AS qualified_count,
           COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_count
         FROM referral_redemptions
         WHERE referrer_user_id = $1`,
        [userId],
      ),
    ]);

    const totals = totalsRes.rows[0];
    const refs = referralsRes.rows[0];

    res.status(200).json({
      balance: Number(totals?.balance || 0),
      lifetimeEarned: Number(totals?.earned || 0),
      lifetimeRedeemed: Number(totals?.redeemed || 0),
      referralCode,
      referrals: {
        qualifiedCount: Number(refs?.qualified_count || 0),
        pendingCount: Number(refs?.pending_count || 0),
      },
      rules: {
        pointsPerCompletedOrder: config.pointsPerCompletedOrder,
        pointsPer100Inr: config.pointsPer100Inr,
        referralBonusPoints: config.referralBonusPoints,
        minOrderCentsForPoints: config.minOrderCentsForPoints,
      },
      history: historyRes.rows.map((h) => ({
        id: h.id,
        delta: Number(h.delta),
        eventType: h.event_type,
        orderId: h.order_id,
        note: h.note,
        createdAt: h.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoApplyCustomerReferral(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rawCode = typeof req.body?.code === 'string' ? req.body.code : '';
    const referral = await applyReferralCodeForUser(userId, rawCode, true);
    res.status(201).json({referral});
  } catch (err) {
    next(err);
  }
}

export async function demoListFollowedBusinesses(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rowsRes = await queryDb<{
      business_id: string;
      followed_at: string;
      business_name: string;
      display_name: string | null;
      category: string;
      neighborhood: string;
      area: string | null;
      city: string;
      active_listings_count: string;
    }>(
      `SELECT fb.business_id, fb.created_at AS followed_at,
              b.business_name, b.display_name, b.category, b.neighborhood, b.area, b.city,
              (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE) AS active_listings_count
       FROM followed_businesses fb
       JOIN businesses b ON b.id = fb.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE fb.user_id = $1 AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = TRUE
       ORDER BY fb.created_at DESC`,
      [userId],
    );

    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.business_id,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        category: r.category,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        activeListingsCount: Number(r.active_listings_count || 0),
        followedAt: r.followed_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoFollowBusiness(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const businessId = req.params.businessId;
    if (!isValidUuid(businessId)) throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');

    const bizCheck = await queryDb<{id: string}>(
      `SELECT b.id FROM businesses b JOIN users u ON u.id = b.owner_user_id
       WHERE b.id = $1 AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [businessId],
    );
    if (bizCheck.rows.length === 0) throw new ApiError(404, 'Store not found.', 'STORE_NOT_FOUND');

    await queryDb(
      `INSERT INTO followed_businesses (user_id, business_id) VALUES ($1, $2) ON CONFLICT (user_id, business_id) DO NOTHING`,
      [userId, businessId],
    );
    res.status(201).json({following: true, businessId});
  } catch (err) {
    next(err);
  }
}

export async function demoUnfollowBusiness(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const businessId = req.params.businessId;
    if (!isValidUuid(businessId)) throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');

    await queryDb(`DELETE FROM followed_businesses WHERE user_id = $1 AND business_id = $2`, [userId, businessId]);
    res.status(200).json({following: false, businessId});
  } catch (err) {
    next(err);
  }
}

export async function demoListRecentlyViewed(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rowsRes = await queryDb<{
      id: string;
      business_id: string;
      business_name: string;
      display_name: string | null;
      title: string;
      category: string;
      image_url: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      remaining_quantity: number;
      pickup_end_at: string;
      neighborhood: string;
      area: string | null;
      city: string;
      viewed_at: string;
    }>(
      `SELECT fl.id, fl.business_id, b.business_name, b.display_name, fl.title, fl.category,
              fl.image_url, fl.original_price_cents, fl.surplus_price_cents,
              fl.remaining_quantity, fl.pickup_end_at, b.neighborhood, b.area, b.city, rv.viewed_at
       FROM recently_viewed_listings rv
       JOIN food_listings fl ON fl.id = rv.listing_id
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE rv.user_id = $1 AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
       ORDER BY rv.viewed_at DESC
       LIMIT 10`,
      [userId],
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        title: r.title,
        category: r.category,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        pickupEndAt: r.pickup_end_at,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        viewedAt: r.viewed_at,
        isDemo: true,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoRecordRecentlyViewed(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');

    await queryDb(
      `INSERT INTO recently_viewed_listings (user_id, listing_id, viewed_at)
       SELECT $1, id, NOW() FROM food_listings WHERE id = $2 AND COALESCE(is_demo, FALSE) = TRUE
       ON CONFLICT (user_id, listing_id) DO UPDATE SET viewed_at = NOW()`,
      [userId, listingId],
    );
    res.status(200).json({recorded: true});
  } catch (err) {
    next(err);
  }
}

export async function demoListSavedListings(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rowsRes = await queryDb<{
      id: string;
      business_id: string;
      business_name: string;
      display_name: string | null;
      title: string;
      category: string;
      image_url: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      remaining_quantity: number;
      status: string;
      pickup_start_at: string;
      pickup_end_at: string;
      neighborhood: string;
      area: string | null;
      city: string;
      saved_at: string;
    }>(
      `SELECT fl.id, fl.business_id, b.business_name, b.display_name, fl.title, fl.category,
              fl.image_url, fl.original_price_cents, fl.surplus_price_cents, fl.remaining_quantity,
              fl.status, fl.pickup_start_at, fl.pickup_end_at, b.neighborhood, b.area, b.city, sl.created_at AS saved_at
       FROM saved_listings sl
       JOIN food_listings fl ON fl.id = sl.listing_id
       JOIN businesses b ON b.id = fl.business_id
       WHERE sl.user_id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
       ORDER BY sl.created_at DESC`,
      [userId],
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        title: r.title,
        category: r.category,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        status: r.status,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        savedAt: r.saved_at,
        isSaved: true,
        isDemo: true,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoSaveListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');

    const check = await queryDb<{id: string}>(
      `SELECT fl.id FROM food_listings fl JOIN businesses b ON b.id = fl.business_id
       WHERE fl.id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE LIMIT 1`,
      [listingId],
    );
    if (check.rows.length === 0) throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');

    await queryDb(
      `INSERT INTO saved_listings (user_id, listing_id) VALUES ($1, $2) ON CONFLICT (user_id, listing_id) DO NOTHING`,
      [userId, listingId],
    );
    res.status(201).json({saved: true, listingId});
  } catch (err) {
    next(err);
  }
}

export async function demoUnsaveListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');

    await queryDb(`DELETE FROM saved_listings WHERE user_id = $1 AND listing_id = $2`, [userId, listingId]);
    res.status(200).json({saved: false, listingId});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// DEMO CART, CHECKOUT, ORDERS & RESERVATIONS
// ---------------------------------------------------------------------------
async function buildDemoCartResponse(customerUserId: string) {
  await expireOverdueReservations();
  const resRows = await queryDb<{
    cart_item_id: string;
    quantity: number;
    listing_id: string;
    variant_id: string | null;
    title: string;
    category: string;
    image_url: string | null;
    unit_of_measure: string;
    unit_size: string | null;
    listing_original_cents: string;
    listing_surplus_cents: string;
    listing_remaining: number;
    listing_status: string;
    pickup_start_at: string;
    pickup_end_at: string;
    variant_label: string | null;
    variant_unit_size: string | null;
    variant_original_cents: string | null;
    variant_surplus_cents: string | null;
    variant_remaining: number | null;
    variant_active: boolean | null;
    business_id: string;
    business_name: string;
    display_name: string | null;
    street_address: string;
    pickup_street_address: string | null;
    neighborhood: string;
    area: string | null;
    city: string;
    approval_status: string;
    is_suspended: boolean;
    owner_active: boolean;
    branch_id: string | null;
    branch_name: string | null;
    branch_address: string | null;
    branch_area: string | null;
    branch_city: string | null;
  }>(
    `SELECT ci.id AS cart_item_id, ci.quantity, ci.listing_id, ci.variant_id,
            fl.title, fl.category, fl.image_url, fl.unit_of_measure, fl.unit_size,
            fl.original_price_cents AS listing_original_cents,
            fl.surplus_price_cents AS listing_surplus_cents,
            fl.remaining_quantity AS listing_remaining, fl.status AS listing_status,
            fl.pickup_start_at, fl.pickup_end_at,
            pv.variant_label, pv.unit_size AS variant_unit_size,
            pv.original_price_cents AS variant_original_cents,
            pv.surplus_price_cents AS variant_surplus_cents,
            pv.remaining_quantity AS variant_remaining, pv.is_active AS variant_active,
            b.id AS business_id, b.business_name, b.display_name, b.street_address, b.pickup_street_address,
            b.neighborhood, b.area, b.city, b.approval_status, b.is_suspended, u.is_active AS owner_active,
            fl.branch_id, bb.branch_name, bb.street_address AS branch_address, bb.area AS branch_area, bb.city AS branch_city
     FROM cart_items ci
     JOIN food_listings fl ON fl.id = ci.listing_id
     JOIN businesses b ON b.id = fl.business_id
     JOIN users u ON u.id = b.owner_user_id
     LEFT JOIN product_variants pv ON pv.id = ci.variant_id
     LEFT JOIN business_branches bb ON bb.id = fl.branch_id
     WHERE ci.customer_user_id = $1
       AND COALESCE(b.is_demo, FALSE) = TRUE
       AND COALESCE(fl.is_demo, FALSE) = TRUE
     ORDER BY b.business_name ASC, ci.created_at ASC`,
    [customerUserId],
  );

  const items = resRows.rows.map((row) => {
    const unitOriginalCents = Number(row.variant_original_cents ?? row.listing_original_cents);
    const unitSurplusCents = Number(row.variant_surplus_cents ?? row.listing_surplus_cents);
    const availableStock =
      row.variant_id !== null ? Math.min(row.listing_remaining, row.variant_remaining ?? 0) : row.listing_remaining;
    const pickupExpired = new Date(row.pickup_end_at).getTime() <= Date.now();
    const businessOpen = row.approval_status === 'APPROVED' && !row.is_suspended && row.owner_active;
    const variantValid = row.variant_id === null || row.variant_active === true;

    let warning: string | null = null;
    if (!businessOpen) warning = 'Store is currently unavailable.';
    else if (pickupExpired) warning = 'Pickup window has ended.';
    else if (row.listing_status !== 'ACTIVE' || !variantValid) warning = `Listing is currently ${row.listing_status.toLowerCase()}.`;
    else if (availableStock <= 0) warning = 'Out of stock.';
    else if (row.quantity > availableStock) warning = `Only ${availableStock} remaining.`;

    return {
      id: row.cart_item_id,
      listingId: row.listing_id,
      variantId: row.variant_id,
      variantLabel: row.variant_label,
      unitSize: row.variant_unit_size || row.unit_size,
      unitOfMeasure: row.unit_of_measure,
      title: row.title,
      category: row.category,
      imageUrl: row.image_url,
      quantity: row.quantity,
      unitOriginalCents,
      unitSurplusCents,
      lineSubtotalCents: unitSurplusCents * row.quantity,
      lineOriginalCents: unitOriginalCents * row.quantity,
      lineSavingsCents: Math.max(0, (unitOriginalCents - unitSurplusCents) * row.quantity),
      availableStock,
      pickupStartAt: row.pickup_start_at,
      pickupEndAt: row.pickup_end_at,
      businessId: row.business_id,
      businessName: row.display_name || row.business_name,
      branchId: row.branch_id,
      branchName: row.branch_name,
      streetAddress: row.branch_address || row.pickup_street_address || row.street_address,
      neighborhood: row.branch_area || row.area || row.neighborhood,
      city: row.branch_city || row.city,
      canCheckout: warning === null,
      warning,
    };
  });

  const groupsMap = new Map<
    string,
    {
      groupKey: string;
      businessId: string;
      businessName: string;
      branchId: string | null;
      branchName: string | null;
      streetAddress: string;
      neighborhood: string;
      city: string;
      items: typeof items;
      subtotalCents: number;
      originalTotalCents: number;
      savingsCents: number;
      itemCount: number;
      hasWarnings: boolean;
    }
  >();

  for (const item of items) {
    const groupKey = `${item.businessId}:${item.branchId || 'main'}`;
    let group = groupsMap.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        businessId: item.businessId,
        businessName: item.businessName,
        branchId: item.branchId,
        branchName: item.branchName,
        streetAddress: item.streetAddress,
        neighborhood: item.neighborhood,
        city: item.city,
        items: [],
        subtotalCents: 0,
        originalTotalCents: 0,
        savingsCents: 0,
        itemCount: 0,
        hasWarnings: false,
      };
      groupsMap.set(groupKey, group);
    }
    group.items.push(item);
    group.subtotalCents += item.lineSubtotalCents;
    group.originalTotalCents += item.lineOriginalCents;
    group.savingsCents += item.lineSavingsCents;
    group.itemCount += item.quantity;
    if (!item.canCheckout) group.hasWarnings = true;
  }

  const groups = Array.from(groupsMap.values());
  const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
  const subtotalCents = items.reduce((sum, i) => sum + i.lineSubtotalCents, 0);
  const originalTotalCents = items.reduce((sum, i) => sum + i.lineOriginalCents, 0);

  return {
    items,
    groups,
    summary: {
      lineCount: items.length,
      totalQuantity,
      businessCount: groups.length,
      subtotalCents,
      originalTotalCents,
      savingsCents: Math.max(0, originalTotalCents - subtotalCents),
      hasWarnings: items.some((i) => !i.canCheckout),
      paymentMethod: 'PAY_AT_PICKUP',
    },
  };
}

export async function demoGetCart(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.status(200).json(await buildDemoCartResponse(resolveDemoRequestUser(req).id));
  } catch (err) {
    next(err);
  }
}

export async function demoAddCartItem(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const listingId = req.body?.listingId;
    const variantId = optionalTrimmedString(req.body?.variantId, 60);
    const quantity = Number(req.body?.quantity ?? 1);

    if (!isValidUuid(listingId)) throw new ApiError(400, 'Valid listingId is required.', 'INVALID_LISTING_ID');
    if (variantId && !isValidUuid(variantId)) throw new ApiError(400, 'Invalid variantId.', 'INVALID_VARIANT_ID');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new ApiError(400, 'Quantity must be between 1 and 50.', 'INVALID_QUANTITY');
    }

    await expireOverdueReservations();

    const listingRes = await queryDb<{
      id: string;
      status: string;
      remaining_quantity: number;
      pickup_end_at: string;
      approval_status: string;
      is_suspended: boolean;
      owner_active: boolean;
    }>(
      `SELECT fl.id, fl.status, fl.remaining_quantity, fl.pickup_end_at,
              b.approval_status, b.is_suspended, u.is_active AS owner_active
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE fl.id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [listingId],
    );
    if (listingRes.rows.length === 0) throw new ApiError(404, 'Food listing not found.', 'LISTING_NOT_FOUND');

    const listing = listingRes.rows[0];
    if (listing.approval_status !== 'APPROVED' || listing.is_suspended || !listing.owner_active) {
      throw new ApiError(400, 'This store is not currently accepting orders.', 'BUSINESS_UNAVAILABLE');
    }
    if (listing.status !== 'ACTIVE' || new Date(listing.pickup_end_at).getTime() <= Date.now()) {
      throw new ApiError(409, 'This listing is no longer open for pickup.', 'LISTING_UNAVAILABLE');
    }

    let maxAvailable = listing.remaining_quantity;
    let resolvedVariantId: string | null = variantId || null;
    if (resolvedVariantId) {
      const vRes = await queryDb<{id: string; remaining_quantity: number; is_active: boolean}>(
        `SELECT id, remaining_quantity, is_active FROM product_variants WHERE id = $1 AND listing_id = $2 LIMIT 1`,
        [resolvedVariantId, listingId],
      );
      if (vRes.rows.length === 0 || !vRes.rows[0].is_active) throw new ApiError(404, 'Selected variant not found.', 'VARIANT_NOT_FOUND');
      maxAvailable = Math.min(maxAvailable, vRes.rows[0].remaining_quantity);
    } else {
      const defVar = await queryDb<{id: string; remaining_quantity: number}>(
        `SELECT id, remaining_quantity FROM product_variants WHERE listing_id = $1 AND is_active = TRUE ORDER BY is_default DESC, created_at ASC LIMIT 1`,
        [listingId],
      );
      if (defVar.rows[0]) {
        resolvedVariantId = defVar.rows[0].id;
        maxAvailable = Math.min(maxAvailable, defVar.rows[0].remaining_quantity);
      }
    }

    const existing = await queryDb<{id: string; quantity: number}>(
      `SELECT id, quantity FROM cart_items
       WHERE customer_user_id = $1 AND listing_id = $2
         AND ((variant_id IS NULL AND $3::uuid IS NULL) OR variant_id = $3::uuid)
       LIMIT 1`,
      [customerUserId, listingId, resolvedVariantId],
    );
    const nextQty = (existing.rows[0]?.quantity || 0) + quantity;
    if (nextQty > maxAvailable) {
      throw new ApiError(409, `Only ${maxAvailable} portion(s) remaining for this selection.`, 'INSUFFICIENT_INVENTORY');
    }

    if (existing.rows[0]) {
      await queryDb(`UPDATE cart_items SET quantity = $1, updated_at = NOW() WHERE id = $2`, [nextQty, existing.rows[0].id]);
    } else {
      await queryDb(
        `INSERT INTO cart_items (customer_user_id, listing_id, variant_id, quantity) VALUES ($1, $2, $3, $4)`,
        [customerUserId, listingId, resolvedVariantId, quantity],
      );
    }

    res.status(201).json(await buildDemoCartResponse(customerUserId));
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateCartItem(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const itemId = req.params.id;
    const quantity = Number(req.body?.quantity);
    if (!isValidUuid(itemId)) throw new ApiError(400, 'Invalid cart item ID.', 'INVALID_ID');
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
      throw new ApiError(400, 'Quantity must be between 0 and 50.', 'INVALID_QUANTITY');
    }

    if (quantity === 0) {
      await queryDb(`DELETE FROM cart_items WHERE id = $1 AND customer_user_id = $2`, [itemId, customerUserId]);
      res.status(200).json(await buildDemoCartResponse(customerUserId));
      return;
    }

    const rowRes = await queryDb<{id: string; listing_remaining: number; variant_remaining: number | null}>(
      `SELECT ci.id, fl.remaining_quantity AS listing_remaining, pv.remaining_quantity AS variant_remaining
       FROM cart_items ci
       JOIN food_listings fl ON fl.id = ci.listing_id
       LEFT JOIN product_variants pv ON pv.id = ci.variant_id
       WHERE ci.id = $1 AND ci.customer_user_id = $2
         AND COALESCE(fl.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [itemId, customerUserId],
    );
    if (rowRes.rows.length === 0) throw new ApiError(404, 'Cart item not found.', 'CART_ITEM_NOT_FOUND');

    const row = rowRes.rows[0];
    const maxAvail = row.variant_remaining !== null ? Math.min(row.listing_remaining, row.variant_remaining) : row.listing_remaining;
    if (quantity > maxAvail) throw new ApiError(409, `Only ${maxAvail} portion(s) currently available.`, 'INSUFFICIENT_INVENTORY');

    await queryDb(`UPDATE cart_items SET quantity = $1, updated_at = NOW() WHERE id = $2`, [quantity, itemId]);
    res.status(200).json(await buildDemoCartResponse(customerUserId));
  } catch (err) {
    next(err);
  }
}

export async function demoRemoveCartItem(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const itemId = req.params.id;
    if (!isValidUuid(itemId)) throw new ApiError(400, 'Invalid cart item ID.', 'INVALID_ID');
    await queryDb(`DELETE FROM cart_items WHERE id = $1 AND customer_user_id = $2`, [itemId, customerUserId]);
    res.status(200).json(await buildDemoCartResponse(customerUserId));
  } catch (err) {
    next(err);
  }
}

export async function demoClearCart(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    await queryDb(`DELETE FROM cart_items WHERE customer_user_id = $1`, [customerUserId]);
    res.status(200).json(await buildDemoCartResponse(customerUserId));
  } catch (err) {
    next(err);
  }
}

export async function demoCheckoutCart(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const customerNotes = optionalTrimmedString(req.body?.customerNotes, 300);
    const filterBusinessId = optionalTrimmedString(req.body?.businessId, 60);
    if (filterBusinessId && !isValidUuid(filterBusinessId)) {
      throw new ApiError(400, 'Invalid businessId filter.', 'INVALID_BUSINESS_ID');
    }

    const postCommitAlerts: Array<{
      orderId: string;
      orderNumber: string;
      businessId: string;
      businessName: string;
      ownerUserId: string;
      subtotalCents: number;
      totalUnits: number;
      lowStockItems: Array<{listingId: string; title: string; remaining: number}>;
    }> = [];

    const createdOrders = await withTransaction(async (client) => {
      await expireOverdueReservations(client);

      const cartRows = await client.query<{
        cart_item_id: string;
        listing_id: string;
        variant_id: string | null;
        quantity: number;
      }>(
        `SELECT ci.id AS cart_item_id, ci.listing_id, ci.variant_id, ci.quantity
         FROM cart_items ci
         JOIN food_listings fl ON fl.id = ci.listing_id
         JOIN businesses b ON b.id = fl.business_id
         WHERE ci.customer_user_id = $1
           AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
           ${filterBusinessId ? 'AND fl.business_id = $2' : ''}
         ORDER BY ci.listing_id ASC, ci.variant_id ASC NULLS FIRST`,
        filterBusinessId ? [customerUserId, filterBusinessId] : [customerUserId],
      );
      if (cartRows.rows.length === 0) throw new ApiError(400, 'Your cart is empty.', 'EMPTY_CART');

      const listingIds = Array.from(new Set(cartRows.rows.map((r) => r.listing_id))).sort();
      const lockedListingsRes = await client.query<{
        id: string;
        business_id: string;
        branch_id: string | null;
        title: string;
        unit_of_measure: string;
        unit_size: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        remaining_quantity: number;
        pickup_start_at: string;
        pickup_end_at: string;
        status: string;
        approval_status: string;
        is_suspended: boolean;
        owner_active: boolean;
        business_name: string;
        display_name: string | null;
        owner_user_id: string;
      }>(
        `SELECT fl.id, fl.business_id, fl.branch_id, fl.title, fl.unit_of_measure, fl.unit_size,
                fl.original_price_cents, fl.surplus_price_cents, fl.remaining_quantity,
                fl.pickup_start_at, fl.pickup_end_at, fl.status,
                b.approval_status, b.is_suspended, u.is_active AS owner_active,
                b.business_name, b.display_name, b.owner_user_id
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = ANY($1::uuid[]) AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
         ORDER BY fl.id ASC
         FOR UPDATE OF fl`,
        [listingIds],
      );
      const listingMap = new Map(lockedListingsRes.rows.map((l) => [l.id, l]));

      const variantIds = Array.from(new Set(cartRows.rows.map((r) => r.variant_id).filter((x): x is string => Boolean(x)))).sort();
      const variantMap = new Map<string, {
        id: string;
        listing_id: string;
        variant_label: string;
        unit_size: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        remaining_quantity: number;
        is_active: boolean;
      }>();
      if (variantIds.length > 0) {
        const vRes = await client.query<{
          id: string;
          listing_id: string;
          variant_label: string;
          unit_size: string | null;
          original_price_cents: string;
          surplus_price_cents: string;
          remaining_quantity: number;
          is_active: boolean;
        }>(
          `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents, remaining_quantity, is_active
           FROM product_variants WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
          [variantIds],
        );
        for (const v of vRes.rows) variantMap.set(v.id, v);
      }

      const listingUsage = new Map<string, number>();
      const variantUsage = new Map<string, number>();
      const grouped = new Map<string, Array<{listing: typeof lockedListingsRes.rows[0]; variant: typeof variantMap extends Map<string, infer V> ? V | null : null; quantity: number; unitOriginalCents: number; unitPriceCents: number; lineOriginalCents: number; lineTotalCents: number}>>();

      for (const ci of cartRows.rows) {
        const listing = listingMap.get(ci.listing_id);
        if (!listing) throw new ApiError(404, 'A cart item is no longer available.', 'LISTING_NOT_FOUND');
        if (listing.approval_status !== 'APPROVED' || listing.is_suspended || !listing.owner_active) {
          throw new ApiError(409, `${listing.title} is currently unavailable.`, 'BUSINESS_UNAVAILABLE');
        }
        if (listing.status !== 'ACTIVE' || new Date(listing.pickup_end_at).getTime() <= Date.now()) {
          throw new ApiError(409, `The pickup window for "${listing.title}" has closed.`, 'PICKUP_WINDOW_ENDED');
        }
        const nextLUsage = (listingUsage.get(listing.id) || 0) + ci.quantity;
        if (nextLUsage > listing.remaining_quantity) {
          throw new ApiError(409, `Only ${listing.remaining_quantity} remaining for "${listing.title}".`, 'INSUFFICIENT_INVENTORY');
        }
        listingUsage.set(listing.id, nextLUsage);

        const variant = ci.variant_id ? variantMap.get(ci.variant_id) || null : null;
        if (ci.variant_id) {
          if (!variant || !variant.is_active) throw new ApiError(409, `Selected variant for "${listing.title}" is unavailable.`, 'VARIANT_UNAVAILABLE');
          const nextVUsage = (variantUsage.get(variant.id) || 0) + ci.quantity;
          if (nextVUsage > variant.remaining_quantity) {
            throw new ApiError(409, `Only ${variant.remaining_quantity} remaining for ${variant.variant_label}.`, 'INSUFFICIENT_INVENTORY');
          }
          variantUsage.set(variant.id, nextVUsage);
        }

        const unitOriginalCents = Number(variant?.original_price_cents ?? listing.original_price_cents);
        const unitPriceCents = Number(variant?.surplus_price_cents ?? listing.surplus_price_cents);
        const key = `${listing.business_id}:${listing.branch_id || 'main'}`;
        const list = grouped.get(key) || [];
        list.push({
          listing,
          variant,
          quantity: ci.quantity,
          unitOriginalCents,
          unitPriceCents,
          lineOriginalCents: unitOriginalCents * ci.quantity,
          lineTotalCents: unitPriceCents * ci.quantity,
        });
        grouped.set(key, list);
      }

      const lowStockByBusiness = new Map<string, Array<{listingId: string; title: string; remaining: number}>>();
      for (const [listingId, used] of listingUsage.entries()) {
        const upd = await client.query<{id: string; business_id: string; title: string; remaining_quantity: number}>(
          `UPDATE food_listings
           SET remaining_quantity = remaining_quantity - $1,
               status = CASE WHEN remaining_quantity - $1 = 0 THEN 'SOLD_OUT' ELSE status END
           WHERE id = $2
           RETURNING id, business_id, title, remaining_quantity`,
          [used, listingId],
        );
        const row = upd.rows[0];
        if (row && row.remaining_quantity <= 2) {
          const arr = lowStockByBusiness.get(row.business_id) || [];
          arr.push({listingId: row.id, title: row.title, remaining: row.remaining_quantity});
          lowStockByBusiness.set(row.business_id, arr);
        }
      }
      for (const [variantId, used] of variantUsage.entries()) {
        await client.query(`UPDATE product_variants SET remaining_quantity = remaining_quantity - $1 WHERE id = $2`, [used, variantId]);
      }

      const ordersResult = [];
      for (const lines of grouped.values()) {
        const firstBiz = lines[0].listing;
        const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
        const originalTotalCents = lines.reduce((sum, l) => sum + l.lineOriginalCents, 0);
        const savingsCents = Math.max(0, originalTotalCents - subtotalCents);
        const startMs = Math.max(...lines.map((l) => Date.parse(l.listing.pickup_start_at)));
        const endMs = Math.min(...lines.map((l) => Date.parse(l.listing.pickup_end_at)));
        const effectiveEndMs = endMs > startMs ? endMs : Math.max(...lines.map((l) => Date.parse(l.listing.pickup_end_at)));

        let rawPickupCode = '';
        let codeHash = '';
        let codeCiphertext = '';
        for (let attempt = 0; attempt < 6; attempt += 1) {
          rawPickupCode = generatePickupCode();
          codeHash = hashDemoPickupCode(firstBiz.business_id, rawPickupCode);
          codeCiphertext = encryptDemoPickupCode(rawPickupCode);
          const col = await client.query<{exists_flag: boolean}>(
            `SELECT EXISTS (SELECT 1 FROM orders WHERE business_id = $1 AND pickup_code_hash = $2) AS exists_flag`,
            [firstBiz.business_id, codeHash],
          );
          if (!col.rows[0]?.exists_flag) break;
        }

        const orderNumber = generateOrderNumber();
        const orderInsert = await client.query<{id: string; status: string; created_at: string}>(
          `INSERT INTO orders (
             order_number, customer_user_id, business_id, branch_id,
             status, payment_method, payment_status,
             subtotal_cents, original_total_cents, savings_cents,
             pickup_start_at, pickup_end_at, pickup_code_hash, pickup_code_ciphertext,
             customer_notes, is_demo
           )
           VALUES ($1, $2, $3, $4, 'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP', $5::bigint, $6::bigint, $7::bigint, $8, $9, $10, $11, $12, TRUE)
           RETURNING id, status, created_at`,
          [
            orderNumber,
            customerUserId,
            firstBiz.business_id,
            firstBiz.branch_id,
            subtotalCents.toString(),
            originalTotalCents.toString(),
            savingsCents.toString(),
            new Date(Math.min(startMs, effectiveEndMs)).toISOString(),
            new Date(effectiveEndMs).toISOString(),
            codeHash,
            codeCiphertext,
            customerNotes,
          ],
        );

        const orderRow = orderInsert.rows[0];
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
           VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Demo checkout order placed via Pay at Pickup')`,
          [orderRow.id, customerUserId],
        );

        const itemOutputs = [];
        for (const line of lines) {
          await client.query(
            `INSERT INTO order_items (
               order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot,
               quantity, unit_price_cents, original_price_cents, line_total_cents
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint)`,
            [
              orderRow.id,
              line.listing.id,
              line.variant?.id || null,
              line.listing.title,
              line.variant?.variant_label || null,
              line.variant?.unit_size || line.listing.unit_size || line.listing.unit_of_measure || 'parcel',
              line.quantity,
              line.unitPriceCents.toString(),
              Math.max(line.unitPriceCents, line.unitOriginalCents).toString(),
              line.lineTotalCents.toString(),
            ],
          );
          itemOutputs.push({
            listingId: line.listing.id,
            variantId: line.variant?.id || null,
            title: line.listing.title,
            variantLabel: line.variant?.variant_label || null,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            lineTotalCents: line.lineTotalCents,
          });
        }

        ordersResult.push({
          id: orderRow.id,
          orderNumber,
          businessId: firstBiz.business_id,
          businessName: firstBiz.display_name || firstBiz.business_name,
          status: orderRow.status,
          paymentMethod: 'PAY_AT_PICKUP',
          paymentStatus: 'DUE_AT_PICKUP',
          subtotalCents,
          originalTotalCents,
          savingsCents,
          pickupStartAt: new Date(Math.min(startMs, effectiveEndMs)).toISOString(),
          pickupEndAt: new Date(effectiveEndMs).toISOString(),
          pickupCode: rawPickupCode,
          items: itemOutputs,
          createdAt: orderRow.created_at,
        });

        postCommitAlerts.push({
          orderId: orderRow.id,
          orderNumber,
          businessId: firstBiz.business_id,
          businessName: firstBiz.display_name || firstBiz.business_name,
          ownerUserId: firstBiz.owner_user_id,
          subtotalCents,
          totalUnits: lines.reduce((sum, l) => sum + l.quantity, 0),
          lowStockItems: lowStockByBusiness.get(firstBiz.business_id) || [],
        });
      }

      await client.query(`DELETE FROM cart_items WHERE id = ANY($1::uuid[])`, [cartRows.rows.map((r) => r.cart_item_id)]);
      return ordersResult;
    });

    await Promise.all(
      postCommitAlerts.flatMap((a) => {
        const calls = [
          dispatchNotification({
            userId: customerUserId,
            role: 'CUSTOMER',
            eventType: 'ORDER_PLACED',
            title: `Demo order ${a.orderNumber} placed`,
            body: `Pay at pickup at ${a.businessName}. Show your TVL pickup code at the counter.`,
            linkPath: `/customer/orders/${a.orderId}`,
            entityType: 'order',
            entityId: a.orderId,
            dedupKey: `order_placed_cust_${a.orderId}`,
            preferenceCategory: 'orderUpdates',
            isDemo: true,
          }),
          dispatchNotification({
            userId: a.ownerUserId,
            role: 'BUSINESS',
            eventType: 'ORDER_RECEIVED',
            title: `New demo order ${a.orderNumber}`,
            body: `Customer placed a Pay at Pickup order (${a.totalUnits} item${a.totalUnits > 1 ? 's' : ''}).`,
            linkPath: '/business/orders',
            entityType: 'order',
            entityId: a.orderId,
            dedupKey: `order_placed_biz_${a.orderId}`,
            preferenceCategory: 'orderUpdates',
            isDemo: true,
          }),
        ];
        for (const low of a.lowStockItems) {
          calls.push(
            dispatchNotification({
              userId: a.ownerUserId,
              role: 'BUSINESS',
              eventType: low.remaining === 0 ? 'LISTING_SOLD_OUT' : 'LOW_STOCK',
              title: low.remaining === 0 ? `${low.title} is now sold out` : `Low stock: ${low.title} (${low.remaining} left)`,
              body: `Demo customer orders updated your remaining counter inventory.`,
              linkPath: '/business/listings',
              entityType: 'listing',
              entityId: low.listingId,
              dedupKey: `stock_${low.listingId}_${low.remaining}`,
              preferenceCategory: 'stockAlerts',
              isDemo: true,
            }),
          );
        }
        return calls;
      }),
    );

    res.status(201).json({
      orders: createdOrders,
      order: createdOrders[0] || null,
      cart: await buildDemoCartResponse(customerUserId),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoListCustomerOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    await expireOverdueReservations();

    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;

    const conds: string[] = [
      'o.customer_user_id = $1',
      'COALESCE(o.is_demo, FALSE) = TRUE',
      'COALESCE(b.is_demo, FALSE) = TRUE',
    ];
    const params: unknown[] = [customerUserId];

    if (statusParam === 'ACTIVE') {
      conds.push(`o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')`);
    } else if (['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(statusParam)) {
      params.push(statusParam);
      conds.push(`o.status = $${params.length}`);
    }

    const whereClause = conds.join(' AND ');
    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total FROM orders o JOIN businesses b ON b.id = o.business_id WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      order_number: string;
      business_id: string;
      business_name: string;
      display_name: string | null;
      street_address: string;
      pickup_street_address: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      status: string;
      payment_method: string;
      payment_status: string;
      subtotal_cents: string;
      original_total_cents: string;
      savings_cents: string;
      pickup_start_at: string;
      pickup_end_at: string;
      pickup_code_ciphertext: string | null;
      created_at: string;
      completed_at: string | null;
      cancelled_at: string | null;
    }>(
      `SELECT o.*, b.business_name, b.display_name, b.street_address, b.pickup_street_address,
              b.neighborhood, b.area, b.city
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    const orderIds = rowsRes.rows.map((r) => r.id);
    const itemsMap = new Map<string, Array<Record<string, unknown>>>();
    if (orderIds.length > 0) {
      const oiRes = await queryDb<{
        id: string;
        order_id: string;
        listing_id: string;
        variant_id: string | null;
        title_snapshot: string;
        variant_label_snapshot: string | null;
        quantity: number;
        unit_price_cents: string;
        line_total_cents: string;
        image_url: string | null;
      }>(
        `SELECT oi.*, fl.image_url FROM order_items oi LEFT JOIN food_listings fl ON fl.id = oi.listing_id
         WHERE oi.order_id = ANY($1::uuid[]) ORDER BY oi.created_at ASC`,
        [orderIds],
      );
      for (const oi of oiRes.rows) {
        const list = itemsMap.get(oi.order_id) || [];
        list.push({
          id: oi.id,
          listingId: oi.listing_id,
          variantId: oi.variant_id,
          title: oi.title_snapshot,
          variantLabel: oi.variant_label_snapshot,
          quantity: oi.quantity,
          unitPriceCents: Number(oi.unit_price_cents),
          lineTotalCents: Number(oi.line_total_cents),
          imageUrl: oi.image_url,
        });
        itemsMap.set(oi.order_id, list);
      }
    }

    res.status(200).json({
      items: rowsRes.rows.map((r) => {
        const lineItems = itemsMap.get(r.id) || [];
        const totalUnits = lineItems.reduce((sum, l) => sum + Number(l.quantity || 1), 0);
        const firstTitle = (lineItems[0]?.title as string | undefined) || 'Demo Order';
        const summaryTitle = lineItems.length > 1 ? `${firstTitle} +${lineItems.length - 1} more` : firstTitle;
        return {
          id: r.id,
          orderNumber: r.order_number,
          businessId: r.business_id,
          businessName: r.display_name || r.business_name,
          streetAddress: r.pickup_street_address || r.street_address,
          neighborhood: r.area || r.neighborhood,
          city: r.city,
          status: r.status,
          paymentMethod: r.payment_method,
          paymentStatus: r.payment_status,
          subtotalCents: Number(r.subtotal_cents),
          totalPriceCents: Number(r.subtotal_cents),
          originalTotalCents: Number(r.original_total_cents),
          savingsCents: Number(r.savings_cents),
          quantity: totalUnits,
          listingTitle: summaryTitle,
          pickupStartAt: r.pickup_start_at,
          pickupEndAt: r.pickup_end_at,
          pickupCode:
            ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(r.status) && r.pickup_code_ciphertext
              ? decryptDemoPickupCode(r.pickup_code_ciphertext)
              : null,
          items: lineItems,
          createdAt: r.created_at,
          reservedAt: r.created_at,
          completedAt: r.completed_at,
          cancelledAt: r.cancelled_at,
        };
      }),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetCustomerOrderDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    await expireOverdueReservations();

    const ordRes = await queryDb<{
      id: string;
      order_number: string;
      business_id: string;
      business_name: string;
      display_name: string | null;
      street_address: string;
      pickup_street_address: string | null;
      landmark: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      pickup_instructions: string | null;
      contact_phone: string | null;
      latitude: number | null;
      longitude: number | null;
      status: string;
      payment_method: string;
      payment_status: string;
      subtotal_cents: string;
      original_total_cents: string;
      savings_cents: string;
      pickup_start_at: string;
      pickup_end_at: string;
      pickup_code_ciphertext: string | null;
      customer_notes: string | null;
      rejection_reason: string | null;
      created_at: string;
      confirmed_at: string | null;
      ready_at: string | null;
      completed_at: string | null;
      cancelled_at: string | null;
    }>(
      `SELECT o.*, b.business_name, b.display_name, b.street_address, b.pickup_street_address,
              b.landmark, b.neighborhood, b.area, b.city, b.pickup_instructions, b.contact_phone,
              COALESCE(b.pickup_latitude, b.latitude) AS latitude,
              COALESCE(b.pickup_longitude, b.longitude) AS longitude
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1 AND o.customer_user_id = $2
         AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [orderId, customerUserId],
    );
    if (ordRes.rows.length === 0) throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');

    const r = ordRes.rows[0];
    const [itemsRes, histRes] = await Promise.all([
      queryDb<{
        id: string;
        listing_id: string;
        variant_id: string | null;
        title_snapshot: string;
        variant_label_snapshot: string | null;
        unit_snapshot: string | null;
        quantity: number;
        unit_price_cents: string;
        original_price_cents: string;
        line_total_cents: string;
        image_url: string | null;
      }>(
        `SELECT oi.*, fl.image_url FROM order_items oi LEFT JOIN food_listings fl ON fl.id = oi.listing_id
         WHERE oi.order_id = $1 ORDER BY oi.created_at ASC`,
        [orderId],
      ),
      queryDb<{
        id: string;
        from_status: string | null;
        to_status: string;
        actor_role: string | null;
        note: string | null;
        created_at: string;
      }>(`SELECT id, from_status, to_status, actor_role, note, created_at FROM order_status_history WHERE order_id = $1 ORDER BY created_at ASC`, [orderId]),
    ]);

    res.status(200).json({
      order: {
        id: r.id,
        orderNumber: r.order_number,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        streetAddress: r.pickup_street_address || r.street_address,
        landmark: r.landmark,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        pickupInstructions: r.pickup_instructions,
        contactPhone: r.contact_phone,
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        status: r.status,
        paymentMethod: r.payment_method,
        paymentStatus: r.payment_status,
        subtotalCents: Number(r.subtotal_cents),
        originalTotalCents: Number(r.original_total_cents),
        savingsCents: Number(r.savings_cents),
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        pickupCode:
          ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(r.status) && r.pickup_code_ciphertext
            ? decryptDemoPickupCode(r.pickup_code_ciphertext)
            : null,
        customerNotes: r.customer_notes,
        cancellationReason: r.rejection_reason,
        rejectionReason: r.rejection_reason,
        createdAt: r.created_at,
        confirmedAt: r.confirmed_at,
        readyAt: r.ready_at,
        completedAt: r.completed_at,
        cancelledAt: r.cancelled_at,
        items: itemsRes.rows.map((i) => ({
          id: i.id,
          listingId: i.listing_id,
          variantId: i.variant_id,
          title: i.title_snapshot,
          variantLabel: i.variant_label_snapshot,
          unitSize: i.unit_snapshot,
          quantity: i.quantity,
          unitPriceCents: Number(i.unit_price_cents),
          originalPriceCents: Number(i.original_price_cents),
          lineTotalCents: Number(i.line_total_cents),
          imageUrl: i.image_url,
        })),
        history: histRes.rows.map((h) => ({
          id: h.id,
          fromStatus: h.from_status,
          toStatus: h.to_status,
          actorRole: h.actor_role,
          note: h.note,
          createdAt: h.created_at,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoCancelCustomerOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const orderId = req.params.id;
    const reason = optionalTrimmedString(req.body?.reason, 240) || 'Cancelled by customer in Demo Mode';
    if (!isValidUuid(orderId)) throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');

    const outcome = await withTransaction(async (client) => {
      const ordRes = await client.query<{id: string; order_number: string; business_id: string; status: string; owner_user_id: string}>(
        `SELECT o.id, o.order_number, o.business_id, o.status, b.owner_user_id
         FROM orders o JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1 AND o.customer_user_id = $2
           AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE
         FOR UPDATE OF o`,
        [orderId, customerUserId],
      );
      if (ordRes.rows.length === 0) throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
      const ord = ordRes.rows[0];
      if (!['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(ord.status)) {
        throw new ApiError(409, `Order cannot be cancelled while status is ${ord.status}.`, 'INVALID_STATUS');
      }

      await client.query(
        `UPDATE orders
         SET status = 'CANCELLED', cancelled_at = NOW(), rejection_reason = $1,
             pickup_code_invalidated_at = NOW(), inventory_released_at = NOW()
         WHERE id = $2`,
        [reason, orderId],
      );
      await client.query(
        `UPDATE reservations SET status = 'CANCELLED', cancelled_at = NOW(), inventory_released_at = NOW()
         WHERE order_id = $1 AND status = 'RESERVED'`,
        [orderId],
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'CANCELLED', $3, 'CUSTOMER', $4)`,
        [orderId, ord.status, customerUserId, reason],
      );

      const itemsRes = await client.query<{listing_id: string; variant_id: string | null; quantity: number}>(
        `SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`,
        [orderId],
      );
      for (const item of itemsRes.rows) {
        await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }

      return ord;
    });

    await dispatchNotification({
      userId: outcome.owner_user_id,
      role: 'BUSINESS',
      eventType: 'ORDER_CANCELLED',
      title: `Demo order ${outcome.order_number} cancelled`,
      body: `The customer cancelled this pickup order (${reason}). Stock has been restored.`,
      linkPath: '/business/orders',
      entityType: 'order',
      entityId: orderId,
      dedupKey: `order_cancel_cust_${orderId}`,
      preferenceCategory: 'orderUpdates',
      isDemo: true,
    });

    res.status(200).json({order: {id: orderId, status: 'CANCELLED'}});
  } catch (err) {
    next(err);
  }
}

export async function demoReorderCustomerOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');

    const itemsRes = await queryDb<{listing_id: string; variant_id: string | null; quantity: number; remaining_quantity: number; status: string}>(
      `SELECT oi.listing_id, oi.variant_id, oi.quantity, fl.remaining_quantity, fl.status
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN food_listings fl ON fl.id = oi.listing_id
       WHERE o.id = $1 AND o.customer_user_id = $2
         AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE`,
      [orderId, customerUserId],
    );
    if (itemsRes.rows.length === 0) throw new ApiError(404, 'Order items not found.', 'ORDER_NOT_FOUND');

    let added = 0;
    for (const item of itemsRes.rows) {
      if (item.status !== 'ACTIVE' || item.remaining_quantity <= 0) continue;
      const qty = Math.min(item.quantity, item.remaining_quantity);
      const ex = await queryDb<{id: string; quantity: number}>(
        `SELECT id, quantity FROM cart_items
         WHERE customer_user_id = $1 AND listing_id = $2
           AND ((variant_id IS NULL AND $3::uuid IS NULL) OR variant_id = $3::uuid)
         LIMIT 1`,
        [customerUserId, item.listing_id, item.variant_id],
      );
      if (ex.rows[0]) {
        await queryDb(`UPDATE cart_items SET quantity = LEAST($1, quantity + $2), updated_at = NOW() WHERE id = $3`, [
          item.remaining_quantity,
          qty,
          ex.rows[0].id,
        ]);
      } else {
        await queryDb(
          `INSERT INTO cart_items (customer_user_id, listing_id, variant_id, quantity) VALUES ($1, $2, $3, $4)`,
          [customerUserId, item.listing_id, item.variant_id, qty],
        );
      }
      added += 1;
    }

    res.status(200).json({addedCount: added, cart: await buildDemoCartResponse(customerUserId)});
  } catch (err) {
    next(err);
  }
}

export async function demoListReservations(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await demoListCustomerOrders(req, res, next);
  } catch (err) {
    next(err);
  }
}

export async function demoCreateReservation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerId = resolveDemoRequestUser(req).id;
    const listingId = req.body?.listingId;
    const variantId = optionalTrimmedString(req.body?.variantId, 60);
    const quantity = Number(req.body?.quantity ?? 1);
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Valid listingId is required.', 'INVALID_LISTING_ID');
    if (variantId && !isValidUuid(variantId)) throw new ApiError(400, 'Invalid variantId.', 'INVALID_VARIANT_ID');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new ApiError(400, 'Quantity must be between 1 and 50.', 'INVALID_QUANTITY');
    }

    type DemoOwnerAlert = {ownerUserId: string; orderId: string; orderNumber: string; businessName: string; title: string};
    let ownerAlert: DemoOwnerAlert | null = null;
    const created = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const lRes = await client.query<{
        id: string;
        business_id: string;
        branch_id: string | null;
        title: string;
        unit_of_measure: string;
        unit_size: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        remaining_quantity: number;
        pickup_start_at: string;
        pickup_end_at: string;
        status: string;
        approval_status: string;
        is_suspended: boolean;
        owner_active: boolean;
        owner_user_id: string;
        business_name: string;
      }>(
        `SELECT fl.*, b.approval_status, b.is_suspended, u.is_active AS owner_active, b.owner_user_id, b.business_name
         FROM food_listings fl JOIN businesses b ON b.id = fl.business_id JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
         FOR UPDATE OF fl`,
        [listingId],
      );
      if (lRes.rows.length === 0) throw new ApiError(404, 'Food listing not found.', 'LISTING_NOT_FOUND');
      const l = lRes.rows[0];
      if (l.approval_status !== 'APPROVED' || l.is_suspended || !l.owner_active || l.status !== 'ACTIVE') {
        throw new ApiError(409, 'This listing is not available for reservation.', 'LISTING_UNAVAILABLE');
      }
      if (new Date(l.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(409, 'Pickup window has ended.', 'PICKUP_WINDOW_ENDED');
      }
      if (l.remaining_quantity < quantity) {
        throw new ApiError(409, `Only ${l.remaining_quantity} portion(s) remaining.`, 'INSUFFICIENT_INVENTORY');
      }

      let unitOrig = Number(l.original_price_cents);
      let unitSurp = Number(l.surplus_price_cents);
      let varLabel: string | null = null;
      let varUnit = l.unit_size || l.unit_of_measure;
      if (variantId) {
        const vRes = await client.query<{id: string; variant_label: string; unit_size: string | null; original_price_cents: string; surplus_price_cents: string; remaining_quantity: number; is_active: boolean}>(
          `SELECT * FROM product_variants WHERE id = $1 AND listing_id = $2 FOR UPDATE`,
          [variantId, l.id],
        );
        if (vRes.rows.length === 0 || !vRes.rows[0].is_active) throw new ApiError(404, 'Variant not found.', 'VARIANT_NOT_FOUND');
        const v = vRes.rows[0];
        if (v.remaining_quantity < quantity) throw new ApiError(409, `Only ${v.remaining_quantity} remaining.`, 'INSUFFICIENT_INVENTORY');
        unitOrig = Number(v.original_price_cents);
        unitSurp = Number(v.surplus_price_cents);
        varLabel = v.variant_label;
        if (v.unit_size) varUnit = v.unit_size;
        await client.query(`UPDATE product_variants SET remaining_quantity = remaining_quantity - $1 WHERE id = $2`, [quantity, v.id]);
      }

      await client.query(
        `UPDATE food_listings SET remaining_quantity = remaining_quantity - $1,
           status = CASE WHEN remaining_quantity - $1 = 0 THEN 'SOLD_OUT' ELSE status END
         WHERE id = $2`,
        [quantity, l.id],
      );

      const rawCode = generatePickupCode();
      const codeHash = hashDemoPickupCode(l.business_id, rawCode);
      const codeCipher = encryptDemoPickupCode(rawCode);
      const orderNumber = generateOrderNumber();
      const subtotalCents = unitSurp * quantity;
      const origTotalCents = unitOrig * quantity;
      const savingsCents = Math.max(0, origTotalCents - subtotalCents);

      const ordRes = await client.query<{id: string; created_at: string}>(
        `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id, status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents, pickup_start_at, pickup_end_at,
           pickup_code_hash, pickup_code_ciphertext, is_demo
         )
         VALUES ($1, $2, $3, $4, 'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP', $5::bigint, $6::bigint, $7::bigint, $8, $9, $10, $11, TRUE)
         RETURNING id, created_at`,
        [orderNumber, customerId, l.business_id, l.branch_id, subtotalCents.toString(), origTotalCents.toString(), savingsCents.toString(), l.pickup_start_at, l.pickup_end_at, codeHash, codeCipher],
      );
      const ordId = ordRes.rows[0].id;
      await client.query(
        `INSERT INTO order_items (order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot, quantity, unit_price_cents, original_price_cents, line_total_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint)`,
        [ordId, l.id, variantId || null, l.title, varLabel, varUnit, quantity, unitSurp.toString(), unitOrig.toString(), subtotalCents.toString()],
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Direct demo reservation placed')`,
        [ordId, customerId],
      );

      ownerAlert = {ownerUserId: l.owner_user_id, orderId: ordId, orderNumber, businessName: l.business_name, title: l.title};
      return {
        id: ordId,
        orderId: ordId,
        orderNumber,
        listingId: l.id,
        title: l.title,
        businessId: l.business_id,
        businessName: l.business_name,
        quantity,
        totalPriceCents: subtotalCents,
        status: 'PLACED',
        pickupStartAt: l.pickup_start_at,
        pickupEndAt: l.pickup_end_at,
        pickupCode: rawCode,
        createdAt: ordRes.rows[0].created_at,
      };
    });

    const alertTarget = ownerAlert as DemoOwnerAlert | null;
    if (alertTarget) {
      const a = alertTarget;
      await Promise.all([
        dispatchNotification({
          userId: customerId,
          role: 'CUSTOMER',
          eventType: 'ORDER_PLACED',
          title: `Demo order ${a.orderNumber} placed`,
          body: `Your reservation for ${a.title} at ${a.businessName} is ready. Show pickup code ${created.pickupCode}.`,
          linkPath: `/customer/orders/${a.orderId}`,
          entityType: 'order',
          entityId: a.orderId,
          dedupKey: `res_cust_${a.orderId}`,
          isDemo: true,
        }),
        dispatchNotification({
          userId: a.ownerUserId,
          role: 'BUSINESS',
          eventType: 'ORDER_RECEIVED',
          title: `New demo order ${a.orderNumber}`,
          body: `${a.title} (${quantity} unit${quantity > 1 ? 's' : ''}) reserved.`,
          linkPath: '/business/orders',
          entityType: 'order',
          entityId: a.orderId,
          dedupKey: `res_biz_${a.orderId}`,
          isDemo: true,
        }),
      ]);
    }

    res.status(201).json({reservation: created, order: created});
  } catch (err) {
    next(err);
  }
}

export async function demoGetReservationDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  req.params.id = req.params.id;
  await demoGetCustomerOrderDetail(req, res, next);
}

export async function demoCancelReservation(req: Request, res: Response, next: NextFunction): Promise<void> {
  await demoCancelCustomerOrder(req, res, next);
}

// ---------------------------------------------------------------------------
// DEMO NOTIFICATIONS & SUPPORT
// ---------------------------------------------------------------------------
async function fetchDemoUnreadCount(userId: string): Promise<number> {
  const r = await queryDb<{unread: string}>(
    `SELECT COUNT(*) AS unread FROM notifications WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND is_archived = FALSE AND is_read = FALSE`,
    [userId],
  );
  return Number(r.rows[0]?.unread || 0);
}

export async function demoListNotifications(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    await syncOperationalNotificationReminders({userId: user.id, role: user.role, isDemo: true});

    const filter = typeof req.query.filter === 'string' ? req.query.filter.toUpperCase() : 'ALL';
    const category = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : 'ALL';
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conds: string[] = ['user_id = $1', 'COALESCE(is_demo, FALSE) = TRUE'];
    if (filter === 'UNREAD') conds.push('is_archived = FALSE AND is_read = FALSE');
    else if (filter === 'READ') conds.push('is_archived = FALSE AND is_read = TRUE');
    else if (filter === 'ARCHIVED') conds.push('is_archived = TRUE');
    else conds.push('is_archived = FALSE');

    const catSql = getEventTypesForCategorySqlClause(category);
    if (catSql) conds.push(catSql);

    const whereClause = conds.join(' AND ');
    const [countRes, unreadCount, listRes, annRes] = await Promise.all([
      queryDb<{total: string}>(`SELECT COUNT(*) AS total FROM notifications WHERE ${whereClause}`, [user.id]),
      fetchDemoUnreadCount(user.id),
      queryDb<{
        id: string;
        event_type: string;
        title: string;
        body: string;
        link_path: string | null;
        entity_type: string | null;
        entity_id: string | null;
        is_read: boolean;
        read_at: string | null;
        is_archived: boolean;
        created_at: string;
      }>(
        `SELECT id, event_type, title, body, link_path, entity_type, entity_id, is_read, read_at, is_archived, created_at
         FROM notifications WHERE ${whereClause} ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [user.id, limit, offset],
      ),
      queryDb<{id: string; title: string; body: string; target_role: string; target_city: string | null; target_area: string | null; created_at: string}>(
        `SELECT id, title, body, target_role, target_city, target_area, created_at
         FROM platform_announcements
         WHERE COALESCE(is_demo, FALSE) = TRUE
           AND (target_role = 'ALL' OR target_role = $1)
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY created_at DESC LIMIT 5`,
        [user.role],
      ),
    ]);

    const total = Number(countRes.rows[0]?.total || 0);
    res.status(200).json({
      items: listRes.rows.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        category: mapNotificationCategory(r.event_type),
        title: r.title,
        body: r.body,
        linkPath: r.link_path,
        entityType: r.entity_type,
        entityId: r.entity_id,
        isRead: r.is_read,
        readAt: r.read_at,
        isArchived: r.is_archived,
        createdAt: r.created_at,
      })),
      unreadCount,
      announcements: annRes.rows.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        targetRole: a.target_role,
        targetCity: a.target_city,
        targetArea: a.target_area,
        createdAt: a.created_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoUnreadNotificationCount(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    await syncOperationalNotificationReminders({userId: user.id, role: user.role, isDemo: true});
    const unreadCount = await fetchDemoUnreadCount(user.id);
    res.status(200).json({unreadCount});
  } catch (err) {
    next(err);
  }
}

export async function demoGetNotificationPrefs(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const r = await queryDb<{
      order_updates: boolean;
      pickup_reminders: boolean;
      approval_updates: boolean;
      stock_alerts: boolean;
      announcements: boolean;
    }>(`SELECT * FROM notification_preferences WHERE user_id = $1 LIMIT 1`, [userId]);
    const p = r.rows[0];
    res.status(200).json({
      preferences: {
        orderUpdates: p ? p.order_updates : true,
        pickupReminders: p ? p.pickup_reminders : true,
        approvalUpdates: p ? p.approval_updates : true,
        stockAlerts: p ? p.stock_alerts : true,
        announcements: p ? p.announcements : true,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateNotificationPrefs(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const b = req.body || {};
    const prefs = {
      orderUpdates: b.orderUpdates !== false,
      pickupReminders: b.pickupReminders !== false,
      approvalUpdates: b.approvalUpdates !== false,
      stockAlerts: b.stockAlerts !== false,
      announcements: b.announcements !== false,
    };
    await queryDb(
      `INSERT INTO notification_preferences (user_id, order_updates, pickup_reminders, approval_updates, stock_alerts, announcements, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         order_updates = EXCLUDED.order_updates,
         pickup_reminders = EXCLUDED.pickup_reminders,
         approval_updates = EXCLUDED.approval_updates,
         stock_alerts = EXCLUDED.stock_alerts,
         announcements = EXCLUDED.announcements,
         updated_at = NOW()`,
      [userId, prefs.orderUpdates, prefs.pickupReminders, prefs.approvalUpdates, prefs.stockAlerts, prefs.announcements],
    );
    res.status(200).json({preferences: prefs});
  } catch (err) {
    next(err);
  }
}

export async function demoMarkAllNotificationsRead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const updated = await queryDb(
      `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND is_read = FALSE`,
      [userId],
    );
    const unreadCount = await fetchDemoUnreadCount(userId);
    res.status(200).json({updated: true, updatedCount: updated.rowCount || 0, unreadCount});
  } catch (err) {
    next(err);
  }
}

export async function demoMarkNotificationRead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const id = req.params.id;
    if (!isValidUuid(id)) throw new ApiError(400, 'Invalid notification ID.', 'INVALID_ID');
    const upd = await queryDb<{id: string; read_at: string | null}>(
      `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = TRUE RETURNING id, read_at`,
      [id, userId],
    );
    if (upd.rows.length === 0) throw new ApiError(404, 'Notification not found.', 'NOT_FOUND');
    const unreadCount = await fetchDemoUnreadCount(userId);
    res.status(200).json({
      notification: {id: upd.rows[0].id, isRead: true, readAt: upd.rows[0].read_at},
      unreadCount,
    });
  } catch (err) {
    next(err);
  }
}

export async function demoArchiveNotification(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const id = req.params.id;
    if (!isValidUuid(id)) throw new ApiError(400, 'Invalid notification ID.', 'INVALID_ID');
    const upd = await queryDb<{id: string}>(
      `UPDATE notifications SET is_archived = TRUE, is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = TRUE RETURNING id`,
      [id, userId],
    );
    if (upd.rows.length === 0) throw new ApiError(404, 'Notification not found.', 'NOT_FOUND');
    const unreadCount = await fetchDemoUnreadCount(userId);
    res.status(200).json({notification: {id, isArchived: true}, unreadCount});
  } catch (err) {
    next(err);
  }
}

export async function demoDeleteNotification(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const id = req.params.id;
    if (!isValidUuid(id)) throw new ApiError(400, 'Invalid notification ID.', 'INVALID_ID');
    const deleted = await queryDb(
      `DELETE FROM notifications WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = TRUE`,
      [id, userId],
    );
    if ((deleted.rowCount || 0) === 0) throw new ApiError(404, 'Notification not found.', 'NOT_FOUND');
    const unreadCount = await fetchDemoUnreadCount(userId);
    res.status(200).json({deleted: true, id, unreadCount});
  } catch (err) {
    next(err);
  }
}

export async function demoListSupportTickets(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    const isAdmin = user.role === USER_ROLES.ADMIN;
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const priorityParam = typeof req.query.priority === 'string' ? req.query.priority.toUpperCase() : 'ALL';
    const roleParam = typeof req.query.role === 'string' ? req.query.role.toUpperCase() : 'ALL';
    const cityParam = optionalTrimmedString(req.query.city, 120);
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conds: string[] = ['COALESCE(st.is_demo, FALSE) = TRUE', 'COALESCE(u.is_demo, FALSE) = TRUE'];
    const params: unknown[] = [];

    if (!isAdmin) {
      params.push(user.id);
      conds.push(`st.creator_user_id = $${params.length}`);
    } else if (roleParam === 'CUSTOMER' || roleParam === 'BUSINESS') {
      params.push(roleParam);
      conds.push(`st.creator_role = $${params.length}`);
    }

    if (SUPPORT_STATUSES.includes(statusParam)) {
      params.push(statusParam);
      conds.push(`st.status = $${params.length}`);
    } else if (statusParam === 'ACTIVE_QUEUE') {
      conds.push(`st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER')`);
    }
    if (SUPPORT_PRIORITIES.includes(priorityParam)) {
      params.push(priorityParam);
      conds.push(`st.priority = $${params.length}`);
    }
    if (cityParam && cityParam !== 'All') {
      params.push(cityParam);
      conds.push(`LOWER(COALESCE(st.city, '')) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conds.push(`(st.ticket_number ILIKE $${idx} OR st.subject ILIKE $${idx} OR u.full_name ILIKE $${idx})`);
    }

    const whereClause = conds.join(' AND ');
    const [countRes, summaryRes, rowsRes] = await Promise.all([
      queryDb<{total: string}>(
        `SELECT COUNT(*) AS total FROM support_tickets st JOIN users u ON u.id = st.creator_user_id LEFT JOIN businesses b ON b.id = st.business_id WHERE ${whereClause}`,
        params,
      ),
      isAdmin
        ? queryDb<{open_count: string; in_progress_count: string; waiting_count: string; resolved_count: string; urgent_count: string}>(
            `SELECT COUNT(*) FILTER (WHERE status = 'OPEN') AS open_count,
                    COUNT(*) FILTER (WHERE status = 'IN_PROGRESS') AS in_progress_count,
                    COUNT(*) FILTER (WHERE status = 'WAITING_ON_USER') AS waiting_count,
                    COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) AS resolved_count,
                    COUNT(*) FILTER (WHERE priority IN ('HIGH', 'URGENT') AND status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER')) AS urgent_count
             FROM support_tickets WHERE COALESCE(is_demo, FALSE) = TRUE`,
          )
        : queryDb<{open_count: string; in_progress_count: string; waiting_count: string; resolved_count: string; urgent_count: string}>(
            `SELECT COUNT(*) FILTER (WHERE status = 'OPEN') AS open_count,
                    COUNT(*) FILTER (WHERE status = 'IN_PROGRESS') AS in_progress_count,
                    COUNT(*) FILTER (WHERE status = 'WAITING_ON_USER') AS waiting_count,
                    COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) AS resolved_count,
                    0 AS urgent_count
             FROM support_tickets WHERE creator_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE`,
            [user.id],
          ),
      queryDb<{
        id: string;
        ticket_number: string;
        creator_user_id: string;
        creator_role: string;
        creator_name: string;
        creator_email: string;
        business_id: string | null;
        business_name: string | null;
        order_id: string | null;
        order_number: string | null;
        city: string | null;
        category: string;
        priority: string;
        subject: string;
        status: string;
        assigned_admin_id: string | null;
        assigned_admin_name: string | null;
        last_reply_at: string;
        resolved_at: string | null;
        created_at: string;
        message_count: string;
        attachment_count: string;
      }>(
        `SELECT st.id, st.ticket_number, st.creator_user_id, st.creator_role, u.full_name AS creator_name,
                u.email AS creator_email, st.business_id, COALESCE(b.display_name, b.business_name) AS business_name,
                st.order_id, o.order_number, st.city, st.category, st.priority, st.subject, st.status,
                st.assigned_admin_id, adm.full_name AS assigned_admin_name, st.last_reply_at, st.resolved_at, st.created_at,
                (SELECT COUNT(*) FROM support_ticket_messages stm WHERE stm.ticket_id = st.id AND ($${params.length + 1}::boolean = TRUE OR stm.is_internal_note = FALSE)) AS message_count,
                (SELECT COUNT(*) FROM support_ticket_attachments sta WHERE sta.ticket_id = st.id) AS attachment_count
         FROM support_tickets st
         JOIN users u ON u.id = st.creator_user_id
         LEFT JOIN businesses b ON b.id = st.business_id
         LEFT JOIN orders o ON o.id = st.order_id
         LEFT JOIN users adm ON adm.id = st.assigned_admin_id
         WHERE ${whereClause}
         ORDER BY CASE WHEN st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER') THEN 0 ELSE 1 END, st.last_reply_at DESC
         LIMIT $${params.length + 2} OFFSET $${params.length + 3}`,
        [...params, isAdmin, limit, offset],
      ),
    ]);

    const total = Number(countRes.rows[0]?.total || 0);
    const sum = summaryRes.rows[0];
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        ticketNumber: r.ticket_number,
        creatorUserId: r.creator_user_id,
        creatorRole: r.creator_role,
        creatorName: r.creator_name,
        creatorEmail: r.creator_email,
        businessId: r.business_id,
        businessName: r.business_name,
        orderId: r.order_id,
        orderNumber: r.order_number,
        city: r.city,
        category: r.category,
        priority: r.priority,
        subject: r.subject,
        status: r.status,
        assignedAdminId: r.assigned_admin_id,
        assignedAdminName: r.assigned_admin_name,
        lastReplyAt: r.last_reply_at,
        resolvedAt: r.resolved_at,
        createdAt: r.created_at,
        messageCount: Number(r.message_count || 0),
        attachmentCount: Number(r.attachment_count || 0),
      })),
      summary: {
        open: Number(sum?.open_count || 0),
        inProgress: Number(sum?.in_progress_count || 0),
        waitingOnUser: Number(sum?.waiting_count || 0),
        resolved: Number(sum?.resolved_count || 0),
        urgentOpen: Number(sum?.urgent_count || 0),
      },
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoCreateSupportTicket(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    if (user.role !== USER_ROLES.CUSTOMER && user.role !== USER_ROLES.BUSINESS) {
      throw new ApiError(403, 'Only customer or business demo accounts can open support tickets.', 'FORBIDDEN');
    }
    const b = req.body || {};
    const subject = optionalTrimmedString(b.subject, 180);
    const message = optionalTrimmedString(b.message, 4000);
    const category = typeof b.category === 'string' && SUPPORT_CATEGORIES.includes(b.category.toUpperCase()) ? b.category.toUpperCase() : 'GENERAL';
    const priority = typeof b.priority === 'string' && SUPPORT_PRIORITIES.includes(b.priority.toUpperCase()) ? b.priority.toUpperCase() : 'MEDIUM';
    const orderId = optionalTrimmedString(b.orderId, 60);
    const city = optionalTrimmedString(b.city, 120) || 'Rajahmundry';
    const attachmentDataUrl = typeof b.attachmentDataUrl === 'string' ? b.attachmentDataUrl : null;
    const attachmentFilename = optionalTrimmedString(b.attachmentFilename, 120) || 'attachment';

    if (!isNonEmptyString(subject, 180) || subject.length < 3) throw new ApiError(400, 'Please enter a subject of at least 3 characters.', 'INVALID_SUBJECT');
    if (!isNonEmptyString(message, 4000) || message.length < 5) throw new ApiError(400, 'Please enter details of at least 5 characters.', 'INVALID_MESSAGE');
    if (orderId && !isValidUuid(orderId)) throw new ApiError(400, 'Invalid order reference ID.', 'INVALID_ORDER_ID');

    const created = await withTransaction(async (client) => {
      let businessId: string | null = null;
      if (user.role === USER_ROLES.BUSINESS) {
        const bizRes = await client.query<{id: string}>(`SELECT id FROM businesses WHERE owner_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`, [user.id]);
        businessId = bizRes.rows[0]?.id || null;
      }
      const ticketNumber = generateTicketNumber();
      const tRes = await client.query<{id: string; ticket_number: string; status: string; created_at: string}>(
        `INSERT INTO support_tickets (
           ticket_number, creator_user_id, creator_role, business_id, order_id, city, category, priority, subject, status, is_demo
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'OPEN', TRUE)
         RETURNING id, ticket_number, status, created_at`,
        [ticketNumber, user.id, user.role, businessId, orderId, city, category, priority, subject],
      );
      const t = tRes.rows[0];
      const msgRes = await client.query<{id: string}>(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, $3, $4, FALSE) RETURNING id`,
        [t.id, user.id, user.role, message],
      );
      if (attachmentDataUrl && attachmentDataUrl.startsWith('data:')) {
        const stored = storePrivateSupportAttachment({ticketId: t.id, dataUrl: attachmentDataUrl, originalFilename: attachmentFilename});
        await client.query(
          `INSERT INTO support_ticket_attachments (ticket_id, message_id, uploaded_by_user_id, storage_key, original_filename, mime_type, file_size_bytes)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [t.id, msgRes.rows[0].id, user.id, stored.storageKey, stored.originalFilename, stored.mimeType, stored.fileSizeBytes],
        );
      }
      return t;
    });

    await dispatchAdminNotifications({
      eventType: 'SUPPORT_TICKET_OPENED',
      title: `New demo support ticket ${created.ticket_number}`,
      body: `${user.fullName} opened: "${subject}"`,
      linkPath: `/admin/support`,
      entityType: 'support_ticket',
      entityId: created.id,
      dedupKey: `sup_new_${created.id}`,
      isDemo: true,
    });

    res.status(201).json({
      ticket: {
        id: created.id,
        ticketNumber: created.ticket_number,
        status: created.status,
        subject,
        category,
        priority,
        createdAt: created.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetSupportTicketDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) throw new ApiError(400, 'Invalid ticket ID.', 'INVALID_ID');

    const tRes = await queryDb<{
      id: string;
      ticket_number: string;
      creator_user_id: string;
      creator_role: string;
      creator_name: string;
      creator_email: string;
      business_id: string | null;
      business_name: string | null;
      order_id: string | null;
      order_number: string | null;
      city: string | null;
      category: string;
      priority: string;
      subject: string;
      status: string;
      assigned_admin_id: string | null;
      assigned_admin_name: string | null;
      last_reply_at: string;
      resolved_at: string | null;
      created_at: string;
    }>(
      `SELECT st.*, u.full_name AS creator_name, u.email AS creator_email,
              COALESCE(b.display_name, b.business_name) AS business_name,
              o.order_number, adm.full_name AS assigned_admin_name
       FROM support_tickets st
       JOIN users u ON u.id = st.creator_user_id
       LEFT JOIN businesses b ON b.id = st.business_id
       LEFT JOIN orders o ON o.id = st.order_id
       LEFT JOIN users adm ON adm.id = st.assigned_admin_id
       WHERE st.id = $1 AND COALESCE(st.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [ticketId],
    );
    if (tRes.rows.length === 0) throw new ApiError(404, 'Support ticket not found.', 'TICKET_NOT_FOUND');
    const t = tRes.rows[0];
    if (user.role !== USER_ROLES.ADMIN && t.creator_user_id !== user.id) {
      throw new ApiError(403, 'You can only view your own support tickets.', 'FORBIDDEN');
    }

    const [msgRes, attRes] = await Promise.all([
      queryDb<{id: string; sender_user_id: string; sender_role: string; sender_name: string; message: string; is_internal_note: boolean; created_at: string}>(
        `SELECT stm.*, u.full_name AS sender_name FROM support_ticket_messages stm JOIN users u ON u.id = stm.sender_user_id
         WHERE stm.ticket_id = $1 AND ($2::boolean = TRUE OR stm.is_internal_note = FALSE)
         ORDER BY stm.created_at ASC`,
        [ticketId, user.role === USER_ROLES.ADMIN],
      ),
      queryDb<{id: string; message_id: string | null; original_filename: string; mime_type: string; file_size_bytes: number; created_at: string}>(
        `SELECT id, message_id, original_filename, mime_type, file_size_bytes, created_at FROM support_ticket_attachments WHERE ticket_id = $1 ORDER BY created_at ASC`,
        [ticketId],
      ),
    ]);

    res.status(200).json({
      ticket: {
        id: t.id,
        ticketNumber: t.ticket_number,
        creatorUserId: t.creator_user_id,
        creatorRole: t.creator_role,
        creatorName: t.creator_name,
        creatorEmail: t.creator_email,
        businessId: t.business_id,
        businessName: t.business_name,
        orderId: t.order_id,
        orderNumber: t.order_number,
        city: t.city,
        category: t.category,
        priority: t.priority,
        subject: t.subject,
        status: t.status,
        assignedAdminId: t.assigned_admin_id,
        assignedAdminName: t.assigned_admin_name,
        lastReplyAt: t.last_reply_at,
        resolvedAt: t.resolved_at,
        createdAt: t.created_at,
      },
      messages: msgRes.rows.map((m) => ({
        id: m.id,
        senderUserId: m.sender_user_id,
        senderRole: m.sender_role,
        senderName: m.sender_name,
        message: m.message,
        isInternalNote: m.is_internal_note,
        createdAt: m.created_at,
      })),
      attachments: attRes.rows.map((a) => ({
        id: a.id,
        messageId: a.message_id,
        originalFilename: a.original_filename,
        mimeType: a.mime_type,
        fileSizeBytes: a.file_size_bytes,
        downloadUrl: `/api/support/attachments/${a.id}/file`,
        createdAt: a.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoReplySupportTicket(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) throw new ApiError(400, 'Invalid ticket ID.', 'INVALID_ID');

    const b = req.body || {};
    const message = optionalTrimmedString(b.message, 4000);
    const isInternalNote = user.role === USER_ROLES.ADMIN && Boolean(b.isInternalNote);
    const attachmentDataUrl = typeof b.attachmentDataUrl === 'string' ? b.attachmentDataUrl : null;
    const attachmentFilename = optionalTrimmedString(b.attachmentFilename, 120) || 'attachment';

    if (!isNonEmptyString(message, 4000) || message.length < 2) {
      throw new ApiError(400, 'Reply message cannot be empty.', 'INVALID_MESSAGE');
    }

    const replyOutcome = await withTransaction(async (client) => {
      const tRes = await client.query<{id: string; ticket_number: string; creator_user_id: string; creator_role: 'CUSTOMER' | 'BUSINESS'; status: string; subject: string}>(
        `SELECT id, ticket_number, creator_user_id, creator_role, status, subject FROM support_tickets WHERE id = $1 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [ticketId],
      );
      if (tRes.rows.length === 0) throw new ApiError(404, 'Support ticket not found.', 'TICKET_NOT_FOUND');
      const ticket = tRes.rows[0];
      if (user.role !== USER_ROLES.ADMIN && ticket.creator_user_id !== user.id) {
        throw new ApiError(403, 'You can only reply to your own support tickets.', 'FORBIDDEN');
      }

      const msgIns = await client.query<{id: string; created_at: string}>(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
        [ticket.id, user.id, user.role, message, isInternalNote],
      );

      if (attachmentDataUrl && attachmentDataUrl.startsWith('data:')) {
        const stored = storePrivateSupportAttachment({ticketId: ticket.id, dataUrl: attachmentDataUrl, originalFilename: attachmentFilename});
        await client.query(
          `INSERT INTO support_ticket_attachments (ticket_id, message_id, uploaded_by_user_id, storage_key, original_filename, mime_type, file_size_bytes)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [ticket.id, msgIns.rows[0].id, user.id, stored.storageKey, stored.originalFilename, stored.mimeType, stored.fileSizeBytes],
        );
      }

      const nextStatus =
        isInternalNote
          ? ticket.status
          : user.role === USER_ROLES.ADMIN
            ? 'WAITING_ON_USER'
            : ticket.status === 'RESOLVED' || ticket.status === 'CLOSED'
              ? 'OPEN'
              : 'IN_PROGRESS';

      await client.query(
        `UPDATE support_tickets SET status = $1, last_reply_at = NOW(), resolved_at = CASE WHEN $1 IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER') THEN NULL ELSE resolved_at END WHERE id = $2`,
        [nextStatus, ticket.id],
      );

      return {ticket, messageId: msgIns.rows[0].id, createdAt: msgIns.rows[0].created_at, nextStatus};
    });

    if (!isInternalNote) {
      if (user.role === USER_ROLES.ADMIN) {
        await dispatchNotification({
          userId: replyOutcome.ticket.creator_user_id,
          role: replyOutcome.ticket.creator_role,
          eventType: 'SUPPORT_TICKET_REPLY',
          title: `Reply on ${replyOutcome.ticket.ticket_number}`,
          body: message.slice(0, 140),
          linkPath: replyOutcome.ticket.creator_role === 'BUSINESS' ? '/business/support' : '/customer/support',
          entityType: 'support_ticket',
          entityId: replyOutcome.ticket.id,
          dedupKey: `sup_reply_${replyOutcome.messageId}`,
          isDemo: true,
        });
      } else {
        await dispatchAdminNotifications({
          eventType: 'SUPPORT_TICKET_REPLY',
          title: `Demo ticket ${replyOutcome.ticket.ticket_number} updated`,
          body: `${user.fullName}: ${message.slice(0, 120)}`,
          linkPath: '/admin/support',
          entityType: 'support_ticket',
          entityId: replyOutcome.ticket.id,
          dedupKey: `sup_ureply_${replyOutcome.messageId}`,
          isDemo: true,
        });
      }
    }

    res.status(201).json({
      message: {id: replyOutcome.messageId, createdAt: replyOutcome.createdAt, isInternalNote},
      ticketStatus: replyOutcome.nextStatus,
    });
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateSupportTicketStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) throw new ApiError(400, 'Invalid ticket ID.', 'INVALID_ID');

    const b = req.body || {};
    const status = typeof b.status === 'string' && SUPPORT_STATUSES.includes(b.status.toUpperCase()) ? b.status.toUpperCase() : null;
    const priority = typeof b.priority === 'string' && SUPPORT_PRIORITIES.includes(b.priority.toUpperCase()) ? b.priority.toUpperCase() : null;
    const assignToMe = Boolean(b.assignToMe);

    const upd = await queryDb<{id: string; ticket_number: string; creator_user_id: string; creator_role: 'CUSTOMER' | 'BUSINESS'; status: string; priority: string; assigned_admin_id: string | null; resolved_at: string | null}>(
      `UPDATE support_tickets
       SET status = COALESCE($1, status),
           priority = COALESCE($2, priority),
           assigned_admin_id = CASE WHEN $3 THEN $4 ELSE assigned_admin_id END,
           resolved_at = CASE WHEN COALESCE($1, status) IN ('RESOLVED', 'CLOSED') THEN COALESCE(resolved_at, NOW()) ELSE NULL END
       WHERE id = $5 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, ticket_number, creator_user_id, creator_role, status, priority, assigned_admin_id, resolved_at`,
      [status, priority, assignToMe, user.id, ticketId],
    );
    if (upd.rows.length === 0) throw new ApiError(404, 'Support ticket not found.', 'TICKET_NOT_FOUND');
    const row = upd.rows[0];

    if (status) {
      await dispatchNotification({
        userId: row.creator_user_id,
        role: row.creator_role,
        eventType: 'SUPPORT_TICKET_STATUS',
        title: `Ticket ${row.ticket_number} is now ${row.status.replace(/_/g, ' ')}`,
        body: `Your demo support request status was updated.`,
        linkPath: row.creator_role === 'BUSINESS' ? '/business/support' : '/customer/support',
        entityType: 'support_ticket',
        entityId: row.id,
        dedupKey: `sup_status_${row.id}_${row.status}_${Date.now()}`,
        isDemo: true,
      });
    }

    res.status(200).json({
      ticket: {
        id: row.id,
        status: row.status,
        priority: row.priority,
        assignedAdminId: row.assigned_admin_id,
        resolvedAt: row.resolved_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoStreamSupportAttachment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = resolveDemoRequestUser(req);
    const attId = req.params.id;
    if (!isValidUuid(attId)) throw new ApiError(400, 'Invalid attachment ID.', 'INVALID_ID');

    const attRes = await queryDb<{storage_key: string; original_filename: string; mime_type: string; creator_user_id: string}>(
      `SELECT sta.storage_key, sta.original_filename, sta.mime_type, st.creator_user_id
       FROM support_ticket_attachments sta JOIN support_tickets st ON st.id = sta.ticket_id
       WHERE sta.id = $1 AND COALESCE(st.is_demo, FALSE) = TRUE LIMIT 1`,
      [attId],
    );
    if (attRes.rows.length === 0) throw new ApiError(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
    const att = attRes.rows[0];
    if (user.role !== USER_ROLES.ADMIN && att.creator_user_id !== user.id) {
      throw new ApiError(403, 'Permission denied.', 'FORBIDDEN');
    }

    const filePath = resolvePrivateSupportAttachmentPath(att.storage_key);
    res.setHeader('Content-Type', att.mime_type);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${sanitizeOriginalFilename(att.original_filename)}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath);
  } catch (err) {
    next(err);
  }
}
