import type {NextFunction, Request, Response} from 'express';
import {queryDb} from '../config/db.ts';
import {getNeonReadiness} from '../config/env.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {calculateHaversineKm, isValidCoordinates} from '../services/geoService.ts';
import {expireOverdueReservations} from '../services/reservationLifecycle.ts';
import {isValidUuid, optionalTrimmedString, parsePositiveInt} from '../utils/validation.ts';

function isUndefinedTableError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as {code?: unknown}).code === '42P01'
  );
}

const BROWSE_FILTERS_TTL_MS = 30_000;
const browseFiltersCache = new Map<
  boolean,
  {expiresAt: number; rows: Array<{category: string; neighborhood: string; city: string}>}
>();

export function invalidateBrowseFiltersCache(): void {
  browseFiltersCache.clear();
}

async function getBrowseFiltersCached(
  demoOnly: boolean,
): Promise<Array<{category: string; neighborhood: string; city: string}>> {
  const cached = browseFiltersCache.get(demoOnly);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.rows;
  }
  const res = await queryDb<{category: string; neighborhood: string; city: string}>(
    `SELECT DISTINCT fl.category, COALESCE(b.area, b.neighborhood) AS neighborhood, b.city
     FROM food_listings fl
     JOIN businesses b ON b.id = fl.business_id
     JOIN users u ON u.id = b.owner_user_id
     WHERE fl.status = 'ACTIVE'
       AND fl.remaining_quantity > 0
       AND fl.pickup_end_at > NOW()
       AND b.approval_status = 'APPROVED'
       AND b.is_suspended = FALSE
       AND COALESCE(b.is_demo, FALSE) = $1
       AND COALESCE(fl.is_demo, FALSE) = $1
       AND u.is_active = TRUE`,
    [demoOnly],
  );
  browseFiltersCache.set(demoOnly, {
    expiresAt: Date.now() + BROWSE_FILTERS_TTL_MS,
    rows: res.rows,
  });
  return res.rows;
}

export async function getPublicImpactStats(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({
      schemaReady: false,
      stats: {
        approvedBusinesses: 0,
        activeListings: 0,
        completedPickups: 0,
        portionsRescued: 0,
        totalCustomerSavingsCents: 0,
      },
    });
    return;
  }

  try {
    await expireOverdueReservations();

    const statsRes = await queryDb<{
      approved_businesses: string;
      active_listings: string;
      completed_pickups: string;
      portions_rescued: string;
      total_savings_cents: string;
    }>(`
      SELECT
        (SELECT COUNT(*) FROM businesses b
          JOIN users u ON u.id = b.owner_user_id
          WHERE b.approval_status = 'APPROVED'
            AND b.is_suspended = FALSE
            AND COALESCE(b.is_demo, FALSE) = FALSE
            AND u.is_active = TRUE
        ) AS approved_businesses,
        (SELECT COUNT(*) FROM food_listings fl
          JOIN businesses b ON b.id = fl.business_id
          JOIN users u ON u.id = b.owner_user_id
          WHERE fl.status = 'ACTIVE'
            AND fl.remaining_quantity > 0
            AND fl.pickup_end_at > NOW()
            AND b.approval_status = 'APPROVED'
            AND b.is_suspended = FALSE
            AND COALESCE(b.is_demo, FALSE) = FALSE
            AND COALESCE(fl.is_demo, FALSE) = FALSE
            AND u.is_active = TRUE
        ) AS active_listings,
        (
          (SELECT COUNT(*) FROM orders WHERE status = 'COMPLETED' AND COALESCE(is_demo, FALSE) = FALSE)
        ) AS completed_pickups,
        (
          COALESCE((SELECT SUM(oi.quantity) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status = 'COMPLETED' AND COALESCE(o.is_demo, FALSE) = FALSE), 0)
        ) AS portions_rescued,
        (
          COALESCE((SELECT SUM(savings_cents) FROM orders WHERE status = 'COMPLETED' AND COALESCE(is_demo, FALSE) = FALSE), 0)
        ) AS total_savings_cents
    `);

    const row = statsRes.rows[0];
    res.status(200).json({
      schemaReady: true,
      stats: {
        approvedBusinesses: Number(row?.approved_businesses || 0),
        activeListings: Number(row?.active_listings || 0),
        completedPickups: Number(row?.completed_pickups || 0),
        portionsRescued: Number(row?.portions_rescued || 0),
        totalCustomerSavingsCents: Number(row?.total_savings_cents || 0),
      },
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({
        schemaReady: false,
        stats: {
          approvedBusinesses: 0,
          activeListings: 0,
          completedPickups: 0,
          portionsRescued: 0,
          totalCustomerSavingsCents: 0,
        },
      });
      return;
    }
    next(err);
  }
}

import {resolveCityCoverage} from '../services/cityCoverageService.ts';

export async function listPublicFood(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(503).json({
      error: 'Database is not configured yet.',
      code: 'DATABASE_NOT_CONFIGURED',
      items: [],
    });
    return;
  }

  try {
    await expireOverdueReservations();

    const search = optionalTrimmedString(req.query.q, 120);
    const category = optionalTrimmedString(req.query.category, 80);
    const categoryId = optionalTrimmedString(req.query.categoryId, 60);
    const subcategoryId = optionalTrimmedString(req.query.subcategoryId, 60);
    const businessId = optionalTrimmedString(req.query.businessId, 60);
    const country = optionalTrimmedString(req.query.country, 80);
    const state = optionalTrimmedString(req.query.state, 80);
    const city = optionalTrimmedString(req.query.city, 120);
    const neighborhood = optionalTrimmedString(req.query.neighborhood || req.query.area, 120);
    const dietary = optionalTrimmedString(req.query.dietary, 40);
    const minPriceRaw = Number(req.query.minPriceCents);
    const minPriceCents = Number.isFinite(minPriceRaw) && minPriceRaw > 0 ? Math.round(minPriceRaw) : null;
    const maxPriceRaw = Number(req.query.maxPriceCents);
    const maxPriceCents = Number.isFinite(maxPriceRaw) && maxPriceRaw > 0 ? Math.round(maxPriceRaw) : null;
    const pickupWindow = typeof req.query.pickupWindow === 'string' ? req.query.pickupWindow.toUpperCase() : 'ALL';
    const excludeAllergen = optionalTrimmedString(req.query.excludeAllergen, 80);
    const sortParam = typeof req.query.sort === 'string' ? req.query.sort : 'pickup_asc';
    const featuredOnly = req.query.featured === 'true';
    const includeFilters = req.query.includeFilters !== 'false';

    const latRaw = req.query.lat !== undefined ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== undefined ? Number(req.query.lng) : NaN;
    const hasCoords = isValidCoordinates(latRaw, lngRaw);
    const radiusKmRaw = Number(req.query.radiusKm);
    const radiusKm =
      Number.isFinite(radiusKmRaw) && radiusKmRaw > 0 ? Math.min(radiusKmRaw, 100) : null;

    const swLat = req.query.swLat !== undefined ? Number(req.query.swLat) : NaN;
    const swLng = req.query.swLng !== undefined ? Number(req.query.swLng) : NaN;
    const neLat = req.query.neLat !== undefined ? Number(req.query.neLat) : NaN;
    const neLng = req.query.neLng !== undefined ? Number(req.query.neLng) : NaN;
    const hasBounds =
      isValidCoordinates(swLat, swLng) &&
      isValidCoordinates(neLat, neLng) &&
      neLat >= swLat &&
      neLng >= swLng;

    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 12, 48);
    const offset = (page - 1) * limit;

    // Enforce operational city coverage if a specific city is requested
    const coverage = await resolveCityCoverage({
      city,
      lat: !city && hasCoords && radiusKm !== null ? latRaw : null,
      lng: !city && hasCoords && radiusKm !== null ? lngRaw : null,
    });

    if (city && city !== 'All' && !coverage.supported) {
      res.status(200).json({
        schemaReady: true,
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: [],
        filters: {categories: [], neighborhoods: [], cities: []},
        pagination: {page: 1, limit, total: 0, totalPages: 1},
      });
      return;
    }

    if (!city && hasCoords && radiusKm !== null && !coverage.supported) {
      res.status(200).json({
        schemaReady: true,
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: [],
        filters: {categories: [], neighborhoods: [], cities: []},
        pagination: {page: 1, limit, total: 0, totalPages: 1},
      });
      return;
    }

    const demoOnly = false;

    const conditions: string[] = [
      "fl.status = 'ACTIVE'",
      'fl.remaining_quantity > 0',
      'fl.pickup_end_at > NOW()',
      "b.approval_status = 'APPROVED'",
      'b.is_suspended = FALSE',
      'u.is_active = TRUE',
    ];
    const params: unknown[] = [demoOnly];
    conditions.push(`COALESCE(b.is_demo, FALSE) = $1 AND COALESCE(fl.is_demo, FALSE) = $1`);

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(fl.title ILIKE $${idx} OR fl.description ILIKE $${idx} OR fl.category ILIKE $${idx} OR b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.neighborhood ILIKE $${idx} OR COALESCE(b.area, '') ILIKE $${idx} OR b.city ILIKE $${idx} OR COALESCE(fl.ingredients, '') ILIKE $${idx})`,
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

    if (coverage.matchNamesLower.length > 0) {
      params.push(coverage.matchNamesLower);
      conditions.push(`LOWER(b.city) = ANY($${params.length}::text[])`);
    } else if (city && city !== 'All') {
      params.push(city);
      conditions.push(`LOWER(b.city) = LOWER($${params.length})`);
    }

    if (neighborhood && neighborhood !== 'All') {
      params.push(neighborhood);
      conditions.push(`(LOWER(b.neighborhood) = LOWER($${params.length}) OR LOWER(COALESCE(b.area, '')) = LOWER($${params.length}))`);
    }

    if (dietary && dietary !== 'All') {
      params.push(dietary);
      conditions.push(`EXISTS (SELECT 1 FROM unnest(fl.dietary_labels) dl WHERE LOWER(dl) = LOWER($${params.length}))`);
    }

    if (featuredOnly) {
      conditions.push('fl.is_featured = TRUE');
    }

    if (minPriceCents !== null) {
      params.push(minPriceCents);
      conditions.push(`fl.surplus_price_cents >= $${params.length}`);
    }

    if (maxPriceCents !== null) {
      params.push(maxPriceCents);
      conditions.push(`fl.surplus_price_cents <= $${params.length}`);
    }

    if (pickupWindow === 'NEXT_2H') {
      conditions.push("fl.pickup_end_at <= NOW() + INTERVAL '2 hours'");
    } else if (pickupWindow === 'TODAY') {
      conditions.push("fl.pickup_end_at <= date_trunc('day', NOW() + INTERVAL '1 day')");
    }

    if (excludeAllergen) {
      const terms = excludeAllergen
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
        .slice(0, 5);
      for (const term of terms) {
        params.push(`%${term}%`);
        conditions.push(`fl.allergens NOT ILIKE $${params.length}`);
      }
    }

    if (hasBounds) {
      params.push(swLat, neLat, swLng, neLng);
      const bStart = params.length - 3;
      conditions.push(
        `COALESCE(bb.latitude, b.pickup_latitude, b.latitude) BETWEEN $${bStart} AND $${bStart + 1} AND COALESCE(bb.longitude, b.pickup_longitude, b.longitude) BETWEEN $${bStart + 2} AND $${bStart + 3}`,
      );
    }

    const whereClause = conditions.join(' AND ');

    let orderBy = 'fl.is_featured DESC, fl.pickup_end_at ASC, fl.created_at DESC';
    if (sortParam === 'price_asc') {
      orderBy = 'fl.surplus_price_cents ASC, fl.pickup_end_at ASC';
    } else if (sortParam === 'newest') {
      orderBy = 'fl.created_at DESC';
    } else if (sortParam === 'discount_desc') {
      orderBy =
        '((fl.original_price_cents - fl.surplus_price_cents)::numeric / fl.original_price_cents) DESC, fl.pickup_end_at ASC';
    }

    const needsInMemoryDistanceFilter = hasCoords && (radiusKm !== null || sortParam === 'nearby' || sortParam === 'distance');
    const sqlParams = needsInMemoryDistanceFilter ? params : [...params, limit, offset];
    const limitSql = needsInMemoryDistanceFilter
      ? ''
      : `LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

    const listPromise = queryDb<{
      id: string;
      business_id: string;
      business_name: string;
      display_name: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      state: string | null;
      country: string;
      biz_lat: number | null;
      biz_lng: number | null;
      branch_id: string | null;
      branch_name: string | null;
      branch_lat: number | null;
      branch_lng: number | null;
      branch_area: string | null;
      branch_city: string | null;
      title: string;
      category: string;
      category_id: string | null;
      subcategory_id: string | null;
      subcategory_name: string | null;
      unit_of_measure: string;
      unit_size: string | null;
      dietary_labels: string[] | null;
      storage_instructions: string | null;
      is_featured: boolean;
      is_demo: boolean;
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
      total_count: string;
    }>(
      `SELECT
         fl.id,
         fl.business_id,
         b.business_name,
         b.display_name,
         b.neighborhood,
         b.area,
         b.city,
         b.state,
         b.country,
         COALESCE(b.pickup_latitude, b.latitude) AS biz_lat,
         COALESCE(b.pickup_longitude, b.longitude) AS biz_lng,
         fl.branch_id,
         bb.branch_name,
         bb.latitude AS branch_lat,
         bb.longitude AS branch_lng,
         bb.area AS branch_area,
         bb.city AS branch_city,
         fl.title,
         fl.category,
         fl.category_id,
         fl.subcategory_id,
         sc.name AS subcategory_name,
         fl.unit_of_measure,
         fl.unit_size,
         fl.dietary_labels,
         fl.storage_instructions,
         fl.is_featured,
         COALESCE(fl.is_demo, FALSE) AS is_demo,
         fl.description,
         fl.ingredients,
         fl.allergens,
         fl.handling_notes,
         fl.prepared_at,
         fl.use_by_at,
         fl.image_url,
         fl.original_price_cents,
         fl.surplus_price_cents,
         fl.total_quantity,
         fl.remaining_quantity,
         fl.pickup_start_at,
         fl.pickup_end_at,
         fl.status,
         COUNT(*) OVER() AS total_count
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       LEFT JOIN subcategories sc ON sc.id = fl.subcategory_id
       WHERE ${whereClause}
       ORDER BY ${orderBy}
       ${limitSql}`,
      sqlParams,
    );

    const filtersPromise = includeFilters
      ? getBrowseFiltersCached(demoOnly)
      : Promise.resolve([] as Array<{category: string; neighborhood: string; city: string}>);

    const [listRes, filterRows] = await Promise.all([listPromise, filtersPromise]);

    const listingIds = listRes.rows.map((r) => r.id);
    const variantsByListing = new Map<
      string,
      Array<{
        id: string;
        variantLabel: string;
        unitSize: string | null;
        originalPriceCents: number;
        surplusPriceCents: number;
        remainingQuantity: number;
        totalQuantity: number;
        isDefault: boolean;
      }>
    >();

    const variantsPromise =
      listingIds.length > 0
        ? queryDb<{
            id: string;
            listing_id: string;
            variant_label: string;
            unit_size: string | null;
            original_price_cents: string;
            surplus_price_cents: string;
            remaining_quantity: number;
            total_quantity: number;
            is_default: boolean;
          }>(
            `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                    remaining_quantity, total_quantity, is_default
             FROM product_variants
             WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
             ORDER BY is_default DESC, surplus_price_cents ASC`,
            [listingIds],
          )
        : Promise.resolve({rows: []});

    const savedPromise =
      req.user && listingIds.length > 0
        ? queryDb<{listing_id: string}>(
            `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = ANY($2::uuid[])`,
            [req.user.id, listingIds],
          )
        : Promise.resolve({rows: []});

    const [variantsRes, savedRes] = await Promise.all([variantsPromise, savedPromise]);

    for (const v of variantsRes.rows) {
      const arr = variantsByListing.get(v.listing_id) || [];
      arr.push({
        id: v.id,
        variantLabel: v.variant_label,
        unitSize: v.unit_size,
        originalPriceCents: Number(v.original_price_cents),
        surplusPriceCents: Number(v.surplus_price_cents),
        remainingQuantity: v.remaining_quantity,
        totalQuantity: v.total_quantity,
        isDefault: v.is_default,
      });
      variantsByListing.set(v.listing_id, arr);
    }

    const savedSet = new Set<string>(savedRes.rows.map((s) => s.listing_id));

    let mapped = listRes.rows.map((row) => {
      const effectiveLat = row.branch_lat ?? row.biz_lat;
      const effectiveLng = row.branch_lng ?? row.biz_lng;
      const distanceKm =
        hasCoords && effectiveLat !== null && effectiveLng !== null
          ? calculateHaversineKm(latRaw, lngRaw, effectiveLat, effectiveLng)
          : null;

      return {
        id: row.id,
        businessId: row.business_id,
        businessName: row.display_name || row.business_name,
        neighborhood: row.branch_area || row.area || row.neighborhood,
        city: coverage.matchedCity?.cityName || row.branch_city || row.city,
        state: row.state,
        country: row.country,
        branchId: row.branch_id,
        branchName: row.branch_name,
        latitude: effectiveLat,
        longitude: effectiveLng,
        distanceKm,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        subcategoryName: row.subcategory_name,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        isFeatured: row.is_featured,
        isDemo: Boolean(row.is_demo),
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        variants: variantsByListing.get(row.id) || [],
        isSaved: savedSet.has(row.id),
      };
    });

    let total = Number(listRes.rows[0]?.total_count || 0);
    let pagedItems = mapped;

    if (needsInMemoryDistanceFilter) {
      if (hasCoords && radiusKm !== null) {
        mapped = mapped.filter((item) => item.distanceKm === null || item.distanceKm <= radiusKm);
      }
      if (hasCoords && (sortParam === 'nearby' || sortParam === 'distance')) {
        mapped.sort((a, b) => {
          if (a.distanceKm !== null && b.distanceKm !== null) {
            return a.distanceKm - b.distanceKm;
          }
          if (a.distanceKm !== null) return -1;
          if (b.distanceKm !== null) return 1;
          return new Date(a.pickupEndAt).getTime() - new Date(b.pickupEndAt).getTime();
        });
      }
      total = mapped.length;
      pagedItems = mapped.slice(offset, offset + limit);
    }

    const categories = Array.from(new Set(filterRows.map((r) => r.category))).sort();
    const neighborhoods = Array.from(new Set(filterRows.map((r) => r.neighborhood))).sort();
    const cities = coverage.operationalCities.map((c) => c.cityName);

    res.status(200).json({
      schemaReady: true,
      supported: true,
      message: null,
      matchedCity: coverage.matchedCity,
      items: pagedItems,
      filters: {
        categories,
        neighborhoods,
        cities: cities.length > 0 ? cities : Array.from(new Set(filterRows.map((r) => r.city))).sort(),
      },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({
        schemaReady: false,
        supported: true,
        message: null,
        items: [],
        filters: {categories: [], neighborhoods: [], cities: []},
        pagination: {page: 1, limit: 12, total: 0, totalPages: 1},
      });
      return;
    }
    next(err);
  }
}

export async function getPublicFoodDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid food listing ID.', 'INVALID_ID');
    }

    await expireOverdueReservations();

    const result = await queryDb<{
      id: string;
      business_id: string;
      business_name: string;
      display_name: string | null;
      business_category: string;
      street_address: string;
      pickup_street_address: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      state: string | null;
      country: string;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
      pickup_instructions: string | null;
      fssai_license_number: string | null;
      branch_id: string | null;
      branch_name: string | null;
      branch_address: string | null;
      branch_area: string | null;
      branch_city: string | null;
      branch_lat: number | null;
      branch_lng: number | null;
      title: string;
      category: string;
      category_id: string | null;
      subcategory_id: string | null;
      subcategory_name: string | null;
      unit_of_measure: string;
      unit_size: string | null;
      dietary_labels: string[] | null;
      storage_instructions: string | null;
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
      is_featured?: boolean;
      is_demo: boolean;
      status: string;
    }>(
      `SELECT
         fl.id,
         fl.business_id,
         b.business_name,
         b.display_name,
         b.category AS business_category,
         b.street_address,
         b.pickup_street_address,
         b.neighborhood,
         b.area,
         b.city,
         b.state,
         b.country,
         b.postal_code,
         COALESCE(b.pickup_latitude, b.latitude) AS latitude,
         COALESCE(b.pickup_longitude, b.longitude) AS longitude,
         b.pickup_instructions,
         b.fssai_license_number,
         fl.branch_id,
         bb.branch_name,
         bb.street_address AS branch_address,
         bb.area AS branch_area,
         bb.city AS branch_city,
         bb.latitude AS branch_lat,
         bb.longitude AS branch_lng,
         fl.title,
         fl.category,
         fl.category_id,
         fl.subcategory_id,
         sc.name AS subcategory_name,
         fl.unit_of_measure,
         fl.unit_size,
         fl.dietary_labels,
         fl.storage_instructions,
         fl.description,
         fl.ingredients,
         fl.allergens,
         fl.handling_notes,
         fl.prepared_at,
         fl.use_by_at,
         fl.image_url,
         fl.original_price_cents,
         fl.surplus_price_cents,
         fl.total_quantity,
         fl.remaining_quantity,
         fl.pickup_start_at,
         fl.pickup_end_at,
         COALESCE(fl.is_demo, FALSE) AS is_demo,
         fl.status
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       LEFT JOIN subcategories sc ON sc.id = fl.subcategory_id
       WHERE fl.id = $1
         AND fl.status IN ('ACTIVE', 'SOLD_OUT', 'PAUSED')
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = FALSE
         AND COALESCE(fl.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [id],
    );

    if (result.rows.length === 0) {
      throw new ApiError(404, 'Food listing not found or no longer available.', 'LISTING_NOT_FOUND');
    }

    const row = result.rows[0];

    const variantsRes = await queryDb<{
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

    let isSaved = false;
    let isFollowing = false;
    const followerCountRes = await queryDb<{cnt: string}>(
      `SELECT COUNT(*) AS cnt FROM followed_businesses WHERE business_id = $1`,
      [row.business_id],
    );
    const followerCount = Number(followerCountRes.rows[0]?.cnt || 0);

    if (req.user) {
      const [savedRes, followRes] = await Promise.all([
        queryDb<{listing_id: string}>(
          `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = $2 LIMIT 1`,
          [req.user.id, row.id],
        ),
        queryDb<{business_id: string}>(
          `SELECT business_id FROM followed_businesses WHERE user_id = $1 AND business_id = $2 LIMIT 1`,
          [req.user.id, row.business_id],
        ),
      ]);
      isSaved = savedRes.rows.length > 0;
      isFollowing = followRes.rows.length > 0;
    }

    res.status(200).json({
      item: {
        id: row.id,
        businessId: row.business_id,
        businessName: row.display_name || row.business_name,
        businessCategory: row.business_category,
        streetAddress: row.branch_address || row.pickup_street_address || row.street_address,
        neighborhood: row.branch_area || row.area || row.neighborhood,
        city: row.branch_city || row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: row.branch_lat ?? row.latitude,
        longitude: row.branch_lng ?? row.longitude,
        pickupInstructions: row.pickup_instructions,
        branchId: row.branch_id,
        branchName: row.branch_name,
        fssaiLicenseNumber: row.fssai_license_number,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        subcategoryName: row.subcategory_name,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        isDemo: Boolean(row.is_demo),
        variants: variantsRes.rows.map((v) => ({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default,
        })),
        isSaved,
        isFollowing,
        followerCount,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getPublicSearchSuggestions(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({items: [], stores: [], categories: []});
    return;
  }

  try {
    const q = optionalTrimmedString(req.query.q, 80);
    const city = optionalTrimmedString(req.query.city, 80);
    const demoOnly = false;

    if (!q || q.length < 2) {
      res.status(200).json({items: [], stores: [], categories: []});
      return;
    }

    const pattern = `%${q}%`;
    const cityFilter = city && city !== 'All' ? city : null;

    const [itemsRes, storesRes, categoriesRes] = await Promise.all([
      queryDb<{
        id: string;
        title: string;
        category: string;
        business_name: string;
        display_name: string | null;
        surplus_price_cents: string;
        area: string | null;
        neighborhood: string;
      }>(
        `SELECT fl.id, fl.title, fl.category, b.business_name, b.display_name,
                fl.surplus_price_cents, b.area, b.neighborhood
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.status = 'ACTIVE'
           AND fl.remaining_quantity > 0
           AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED'
           AND b.is_suspended = FALSE
           AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = $1
           AND COALESCE(fl.is_demo, FALSE) = $1
           AND ($2::text IS NULL OR LOWER(b.city) = LOWER($2))
           AND (fl.title ILIKE $3 OR fl.category ILIKE $3 OR COALESCE(fl.ingredients, '') ILIKE $3)
         ORDER BY fl.is_featured DESC, fl.pickup_end_at ASC
         LIMIT 6`,
        [demoOnly, cityFilter, pattern],
      ),
      queryDb<{
        id: string;
        business_name: string;
        display_name: string | null;
        category: string;
        area: string | null;
        neighborhood: string;
        city: string;
      }>(
        `SELECT b.id, b.business_name, b.display_name, b.category, b.area, b.neighborhood, b.city
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'APPROVED'
           AND b.is_suspended = FALSE
           AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = $1
           AND ($2::text IS NULL OR LOWER(b.city) = LOWER($2))
           AND (b.business_name ILIKE $3 OR COALESCE(b.display_name, '') ILIKE $3 OR COALESCE(b.area, b.neighborhood) ILIKE $3)
         ORDER BY b.business_name ASC
         LIMIT 4`,
        [demoOnly, cityFilter, pattern],
      ),
      queryDb<{name: string}>(
        `SELECT name FROM categories WHERE is_active = TRUE AND name ILIKE $1 ORDER BY sort_order ASC LIMIT 4`,
        [pattern],
      ),
    ]);

    res.status(200).json({
      items: itemsRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        businessName: r.display_name || r.business_name,
        area: r.area || r.neighborhood,
        surplusPriceCents: Number(r.surplus_price_cents),
      })),
      stores: storesRes.rows.map((s) => ({
        id: s.id,
        businessName: s.display_name || s.business_name,
        category: s.category,
        area: s.area || s.neighborhood,
        city: s.city,
      })),
      categories: categoriesRes.rows.map((c) => c.name),
    });
  } catch (err) {
    next(err);
  }
}
