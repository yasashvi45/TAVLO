import type {NextFunction, Request, Response} from 'express';
import {queryDb} from '../config/db.ts';
import {getNeonReadiness} from '../config/env.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {getAllCityCoverage, resolveCityCoverage} from '../services/cityCoverageService.ts';
import {
  calculateHaversineKm,
  forwardGeocodeAddress,
  isValidCoordinates,
  reverseGeocodeCoordinates,
} from '../services/geoService.ts';
import {isValidEmail, isValidUuid, normalizeEmail, optionalTrimmedString} from '../utils/validation.ts';

function isUndefinedTableError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as {code?: unknown}).code === '42P01'
  );
}

export async function getCityCoverageEndpoint(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({operationalCities: [], upcomingCities: [], defaultCity: null});
    return;
  }

  try {
    const cities = await getAllCityCoverage();
    const operationalCities = cities.filter((c) => c.isOperational);
    const upcomingCities = cities.filter((c) => !c.isOperational);
    res.status(200).json({
      operationalCities,
      upcomingCities,
      defaultCity: operationalCities[0] || null,
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({operationalCities: [], upcomingCities: [], defaultCity: null});
      return;
    }
    next(err);
  }
}

export async function checkCityCoverageEndpoint(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({
      supported: false,
      matchedCity: null,
      operationalCities: [],
      upcomingCities: [],
      message: null,
    });
    return;
  }

  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const latRaw = req.query.lat !== undefined ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== undefined ? Number(req.query.lng) : NaN;
    const resolution = await resolveCityCoverage({
      city,
      lat: Number.isFinite(latRaw) ? latRaw : null,
      lng: Number.isFinite(lngRaw) ? lngRaw : null,
    });

    res.status(200).json({
      supported: resolution.supported,
      matchedCity: resolution.matchedCity,
      operationalCities: resolution.operationalCities,
      upcomingCities: resolution.upcomingCities,
      message: resolution.message,
    });
  } catch (err) {
    next(err);
  }
}

export async function getGeoHierarchy(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({items: []});
    return;
  }

  try {
    const levelParam = typeof req.query.level === 'string' ? req.query.level.toUpperCase() : '';
    const parentId = optionalTrimmedString(req.query.parentId, 60);

    const conditions: string[] = ['is_active = TRUE'];
    const params: unknown[] = [];

    if (['COUNTRY', 'STATE', 'DISTRICT', 'CITY', 'AREA'].includes(levelParam)) {
      params.push(levelParam);
      conditions.push(`level = $${params.length}`);
    }

    if (parentId) {
      if (!isValidUuid(parentId)) {
        throw new ApiError(400, 'Invalid parent location ID.', 'INVALID_PARENT_ID');
      }
      params.push(parentId);
      conditions.push(`parent_id = $${params.length}`);
    }

    const result = await queryDb<{
      id: string;
      parent_id: string | null;
      level: string;
      name: string;
      slug: string;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
    }>(
      `SELECT id, parent_id, level, name, slug, postal_code, latitude, longitude
       FROM geo_locations
       WHERE ${conditions.join(' AND ')}
       ORDER BY level ASC, name ASC`,
      params,
    );

    res.status(200).json({
      items: result.rows.map((r) => ({
        id: r.id,
        parentId: r.parent_id,
        level: r.level,
        name: r.name,
        slug: r.slug,
        postalCode: r.postal_code,
        latitude: r.latitude,
        longitude: r.longitude,
      })),
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({items: []});
      return;
    }
    next(err);
  }
}

export async function getPublicCategories(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({items: []});
    return;
  }

  try {
    const [catsRes, subsRes, activeCountRes] = await Promise.all([
      queryDb<{
        id: string;
        name: string;
        slug: string;
        description: string | null;
        icon_name: string;
        sort_order: number;
      }>(
        `SELECT id, name, slug, description, icon_name, sort_order
         FROM categories
         WHERE is_active = TRUE
         ORDER BY sort_order ASC, name ASC`,
      ),
      queryDb<{
        id: string;
        category_id: string;
        name: string;
        slug: string;
        sort_order: number;
      }>(
        `SELECT id, category_id, name, slug, sort_order
         FROM subcategories
         WHERE is_active = TRUE
         ORDER BY sort_order ASC, name ASC`,
      ),
      queryDb<{category: string; active_count: string}>(
        `SELECT fl.category, COUNT(*) AS active_count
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
           AND u.is_active = TRUE
         GROUP BY fl.category`,
        [false],
      ),
    ]);

    const countByName = new Map<string, number>();
    for (const row of activeCountRes.rows) {
      countByName.set(row.category.toLowerCase(), Number(row.active_count || 0));
    }

    const subsByCat = new Map<
      string,
      Array<{id: string; categoryId: string; name: string; slug: string; sortOrder: number}>
    >();
    for (const sub of subsRes.rows) {
      const list = subsByCat.get(sub.category_id) || [];
      list.push({
        id: sub.id,
        categoryId: sub.category_id,
        name: sub.name,
        slug: sub.slug,
        sortOrder: sub.sort_order,
      });
      subsByCat.set(sub.category_id, list);
    }

    res.status(200).json({
      items: catsRes.rows.map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.slug,
        description: c.description,
        iconName: c.icon_name,
        sortOrder: c.sort_order,
        activeListingsCount: countByName.get(c.name.toLowerCase()) || 0,
        subcategories: subsByCat.get(c.id) || [],
      })),
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({items: []});
      return;
    }
    next(err);
  }
}

export async function geocodeAddressEndpoint(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const query = optionalTrimmedString(req.body?.query || req.body?.address, 300);
    const regionCode = optionalTrimmedString(req.body?.regionCode, 2) || undefined;
    if (!query) {
      throw new ApiError(400, 'Please enter an address or area to geocode.', 'INVALID_ADDRESS');
    }
    const results = await forwardGeocodeAddress(query, regionCode);
    res.status(200).json({results});
  } catch (err) {
    next(err);
  }
}

export async function reverseGeocodeEndpoint(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const lat = Number(req.body?.lat ?? req.body?.latitude);
    const lng = Number(req.body?.lng ?? req.body?.longitude);
    if (!isValidCoordinates(lat, lng)) {
      throw new ApiError(400, 'Valid latitude and longitude are required.', 'INVALID_COORDINATES');
    }
    const result = await reverseGeocodeCoordinates(lat, lng);
    res.status(200).json({result});
  } catch (err) {
    next(err);
  }
}

export async function listPublicNearbyStores(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({supported: true, message: null, matchedCity: null, items: []});
    return;
  }

  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const area = optionalTrimmedString(req.query.area, 120);
    const search = optionalTrimmedString(req.query.q, 120);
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

    // Enforce operational city coverage if a specific city is requested
    const coverage = await resolveCityCoverage({
      city,
      lat: !city && hasCoords ? latRaw : null,
      lng: !city && hasCoords ? lngRaw : null,
    });

    if (city && city !== 'All' && !coverage.supported) {
      res.status(200).json({
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: [],
      });
      return;
    }

    if (!city && hasCoords && !coverage.supported) {
      res.status(200).json({
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: [],
      });
      return;
    }

    const demoOnly = false;

    const conditions: string[] = [
      "b.approval_status = 'APPROVED'",
      'b.is_suspended = FALSE',
      'u.is_active = TRUE',
    ];
    const params: unknown[] = [demoOnly];
    conditions.push(`COALESCE(b.is_demo, FALSE) = $1`);

    if (coverage.matchNamesLower.length > 0) {
      params.push(coverage.matchNamesLower);
      conditions.push(`LOWER(b.city) = ANY($${params.length}::text[])`);
    } else if (city && city !== 'All') {
      params.push(city);
      conditions.push(`LOWER(b.city) = LOWER($${params.length})`);
    }

    if (area && area !== 'All') {
      params.push(area);
      conditions.push(`LOWER(COALESCE(b.area, b.neighborhood)) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.category ILIKE $${idx} OR b.neighborhood ILIKE $${idx} OR COALESCE(b.area, '') ILIKE $${idx} OR b.city ILIKE $${idx})`,
      );
    }

    if (hasBounds) {
      params.push(swLat, neLat, swLng, neLng);
      const bStart = params.length - 3;
      conditions.push(
        `COALESCE(b.pickup_latitude, b.latitude) BETWEEN $${bStart} AND $${bStart + 1} AND COALESCE(b.pickup_longitude, b.longitude) BETWEEN $${bStart + 2} AND $${bStart + 3}`,
      );
    }

    const result = await queryDb<{
      id: string;
      business_name: string;
      display_name: string | null;
      category: string;
      description: string | null;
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
      pickup_latitude: number | null;
      pickup_longitude: number | null;
      pickup_instructions: string | null;
      verification_status: string;
      active_listings_count: string;
      min_surplus_price_cents: string | null;
      next_pickup_end_at: string | null;
    }>(
      `SELECT
         b.id,
         b.business_name,
         b.display_name,
         b.category,
         b.description,
         b.street_address,
         b.pickup_street_address,
         b.neighborhood,
         b.area,
         b.city,
         b.state,
         b.country,
         b.postal_code,
         b.latitude,
         b.longitude,
         b.pickup_latitude,
         b.pickup_longitude,
         b.pickup_instructions,
         b.verification_status,
         COUNT(fl.id) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS active_listings_count,
         MIN(fl.surplus_price_cents) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS min_surplus_price_cents,
         MIN(fl.pickup_end_at) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS next_pickup_end_at
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN food_listings fl ON fl.business_id = b.id
       WHERE ${conditions.join(' AND ')}
       GROUP BY b.id
       ORDER BY active_listings_count DESC, b.business_name ASC`,
      params,
    );

    let stores = result.rows.map((row) => {
      const storeLat = row.pickup_latitude ?? row.latitude;
      const storeLng = row.pickup_longitude ?? row.longitude;
      const distanceKm =
        hasCoords && storeLat !== null && storeLng !== null
          ? calculateHaversineKm(latRaw, lngRaw, storeLat, storeLng)
          : null;

      return {
        id: row.id,
        businessName: row.display_name || row.business_name,
        legalName: row.business_name,
        category: row.category,
        description: row.description,
        streetAddress: row.pickup_street_address || row.street_address,
        neighborhood: row.area || row.neighborhood,
        area: row.area || row.neighborhood,
        city: coverage.matchedCity?.cityName || row.city,
        rawCity: row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: storeLat,
        longitude: storeLng,
        pickupInstructions: row.pickup_instructions,
        verificationStatus: row.verification_status,
        activeListingsCount: Number(row.active_listings_count || 0),
        minSurplusPriceCents: row.min_surplus_price_cents
          ? Number(row.min_surplus_price_cents)
          : null,
        nextPickupEndAt: row.next_pickup_end_at,
        distanceKm,
      };
    });

    if (hasCoords && radiusKm !== null) {
      stores = stores.filter((s) => s.distanceKm === null || s.distanceKm <= radiusKm);
    }

    if (hasCoords) {
      stores.sort((a, b) => {
        if (a.distanceKm !== null && b.distanceKm !== null) {
          return a.distanceKm - b.distanceKm;
        }
        if (a.distanceKm !== null) return -1;
        if (b.distanceKm !== null) return 1;
        return b.activeListingsCount - a.activeListingsCount;
      });
    }

    res.status(200).json({
      supported: true,
      message: null,
      matchedCity: coverage.matchedCity,
      items: stores,
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({supported: true, message: null, matchedCity: null, items: []});
      return;
    }
    next(err);
  }
}

export async function listPublicDirectory(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({supported: true, message: null, matchedCity: null, items: []});
    return;
  }

  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const area = optionalTrimmedString(req.query.area, 120);
    const category = optionalTrimmedString(req.query.category, 80);
    const search = optionalTrimmedString(req.query.q, 120);
    const demoOnly = false;
    const latRaw = req.query.lat !== undefined ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== undefined ? Number(req.query.lng) : NaN;
    const hasCoords = isValidCoordinates(latRaw, lngRaw);
    const radiusKmRaw = Number(req.query.radiusKm);
    const radiusKm =
      Number.isFinite(radiusKmRaw) && radiusKmRaw > 0 ? Math.min(radiusKmRaw, 100) : null;

    const coverage = await resolveCityCoverage({
      city,
      lat: !city && hasCoords ? latRaw : null,
      lng: !city && hasCoords ? lngRaw : null,
    });

    if ((city && city !== 'All' && !coverage.supported) || (!city && hasCoords && !coverage.supported)) {
      res.status(200).json({
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: [],
      });
      return;
    }

    // 1. Fetch approved live partners (filtered by demoOnly)
    const partnerConds: string[] = [
      "b.approval_status = 'APPROVED'",
      'b.is_suspended = FALSE',
      'u.is_active = TRUE',
      'COALESCE(b.is_demo, FALSE) = $1',
    ];
    const partnerParams: unknown[] = [demoOnly];

    if (coverage.matchNamesLower.length > 0) {
      partnerParams.push(coverage.matchNamesLower);
      partnerConds.push(`LOWER(b.city) = ANY($${partnerParams.length}::text[])`);
    } else if (city && city !== 'All') {
      partnerParams.push(city);
      partnerConds.push(`LOWER(b.city) = LOWER($${partnerParams.length})`);
    }
    if (area && area !== 'All') {
      partnerParams.push(area);
      partnerConds.push(`LOWER(COALESCE(b.area, b.neighborhood)) = LOWER($${partnerParams.length})`);
    }
    if (category && category !== 'All') {
      partnerParams.push(category);
      partnerConds.push(`LOWER(b.category) = LOWER($${partnerParams.length})`);
    }
    if (search) {
      partnerParams.push(`%${search}%`);
      const idx = partnerParams.length;
      partnerConds.push(
        `(b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.category ILIKE $${idx} OR COALESCE(b.area, b.neighborhood) ILIKE $${idx} OR b.street_address ILIKE $${idx})`,
      );
    }

    const partnersRes = await queryDb<{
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
      contact_phone: string | null;
      is_demo: boolean;
      directory_entry_id: string | null;
      active_listings_count: string;
      min_surplus_price_cents: string | null;
      catalogue_count: string;
    }>(
      `SELECT
         b.id, b.business_name, b.display_name, b.category, b.description,
         b.street_address, b.pickup_street_address, b.landmark, b.neighborhood, b.area,
         b.city, b.district, b.state, b.country, b.postal_code,
         b.latitude, b.longitude, b.pickup_latitude, b.pickup_longitude,
         b.formatted_address, b.google_place_id, b.geocode_source,
         COALESCE(b.location_verification_status, 'UNVERIFIED') AS location_verification_status,
         b.verification_status, b.contact_phone, COALESCE(b.is_demo, FALSE) AS is_demo,
         b.directory_entry_id,
         COUNT(fl.id) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS active_listings_count,
         MIN(fl.surplus_price_cents) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS min_surplus_price_cents,
         (SELECT COUNT(*) FROM product_catalogue_items pci WHERE pci.business_id = b.id AND pci.is_available = TRUE AND COALESCE(pci.is_demo, FALSE) = COALESCE(b.is_demo, FALSE)) AS catalogue_count
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN food_listings fl ON fl.business_id = b.id AND COALESCE(fl.is_demo, FALSE) = COALESCE(b.is_demo, FALSE)
       WHERE ${partnerConds.join(' AND ')}
       GROUP BY b.id`,
      partnerParams,
    );

    // 2. Fetch unclaimed / discovered directory entries (never return rejected/suspended; real entries only unless not demoOnly)
    const dirConds: string[] = [
      'd.is_demo = FALSE',
      "d.directory_status NOT IN ('REJECTED', 'SUSPENDED')",
      'd.claimed_business_id IS NULL',
    ];
    const dirParams: unknown[] = [];
    if (coverage.matchNamesLower.length > 0) {
      dirParams.push(coverage.matchNamesLower);
      dirConds.push(`LOWER(d.city) = ANY($${dirParams.length}::text[])`);
    } else if (city && city !== 'All') {
      dirParams.push(city);
      dirConds.push(`LOWER(d.city) = LOWER($${dirParams.length})`);
    }
    if (area && area !== 'All') {
      dirParams.push(area);
      dirConds.push(`LOWER(d.area) = LOWER($${dirParams.length})`);
    }
    if (category && category !== 'All') {
      dirParams.push(category);
      dirConds.push(`LOWER(d.primary_category) = LOWER($${dirParams.length})`);
    }
    if (search) {
      dirParams.push(`%${search}%`);
      const idx = dirParams.length;
      dirConds.push(
        `(d.business_name ILIKE $${idx} OR COALESCE(d.display_name, '') ILIKE $${idx} OR d.primary_category ILIKE $${idx} OR d.area ILIKE $${idx} OR d.street_address ILIKE $${idx})`,
      );
    }

    const dirRes = await queryDb<{
      id: string;
      canonical_key: string;
      business_name: string;
      display_name: string | null;
      primary_category: string;
      directory_status: string;
      street_address: string;
      landmark: string | null;
      area: string;
      city: string;
      district: string;
      state: string;
      country: string;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
      formatted_address: string | null;
      place_id: string | null;
      geocode_source: string | null;
      location_verification_status: string;
      display_phone_public: string | null;
      hours_text: string | null;
      source_url: string | null;
      source_evidence_note: string | null;
      catalogue_count: string;
    }>(
      `SELECT
         d.*,
         (SELECT COUNT(*) FROM product_catalogue_items pci WHERE pci.directory_entry_id = d.id AND pci.is_available = TRUE AND pci.is_demo = FALSE) AS catalogue_count
       FROM business_directory_entries d
       WHERE ${dirConds.join(' AND ')}
       ORDER BY d.business_name ASC`,
      dirParams,
    );

    const partnerIds = partnersRes.rows.map((r) => r.id);
    const previewByBiz = new Map<
      string,
      Array<{
        id: string;
        title: string;
        category: string;
        imageUrl: string | null;
        originalPriceCents: number;
        surplusPriceCents: number;
        remainingQuantity: number;
        pickupStartAt: string;
        pickupEndAt: string;
      }>
    >();

    if (partnerIds.length > 0) {
      const previewRes = await queryDb<{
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
        `SELECT id, business_id, title, category, image_url, original_price_cents,
                surplus_price_cents, remaining_quantity, pickup_start_at, pickup_end_at
         FROM (
           SELECT fl.*,
                  ROW_NUMBER() OVER (PARTITION BY fl.business_id ORDER BY fl.is_featured DESC, fl.pickup_end_at ASC) AS rn
           FROM food_listings fl
           WHERE fl.business_id = ANY($1::uuid[])
             AND fl.status = 'ACTIVE'
             AND fl.remaining_quantity > 0
             AND fl.pickup_end_at > NOW()
             AND COALESCE(fl.is_demo, FALSE) = $2
         ) ranked
         WHERE rn <= 4`,
        [partnerIds, demoOnly],
      );
      for (const p of previewRes.rows) {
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
      const lat = row.pickup_latitude ?? row.latitude;
      const lng = row.pickup_longitude ?? row.longitude;
      const distanceKm =
        hasCoords && lat !== null && lng !== null
          ? calculateHaversineKm(latRaw, lngRaw, lat, lng)
          : null;
      return {
        id: row.id,
        businessId: row.id,
        directoryEntryId: row.directory_entry_id,
        entryType: row.is_demo ? 'DEMO_PARTNER' : 'PARTNER',
        isPartner: true,
        isDemo: Boolean(row.is_demo),
        businessName: row.display_name || row.business_name,
        legalName: row.business_name,
        category: row.category,
        description: row.description,
        streetAddress: row.pickup_street_address || row.street_address,
        landmark: row.landmark,
        area: row.area || row.neighborhood,
        neighborhood: row.area || row.neighborhood,
        city: coverage.matchedCity?.cityName || row.city,
        district: row.district,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: lat,
        longitude: lng,
        formattedAddress: row.formatted_address,
        placeId: row.google_place_id,
        geocodeSource: row.geocode_source,
        locationVerificationStatus: row.location_verification_status || 'UNVERIFIED',
        directoryStatus: row.is_demo ? 'DEMO_PARTNER' : 'VERIFIED_PARTNER',
        partnerBadge: row.is_demo ? 'Simulated Demo Store' : 'Verified TAVLO Partner',
        verificationStatus: row.verification_status,
        displayPhonePublic: row.contact_phone,
        hoursText: null,
        sourceUrl: null,
        sourceEvidenceNote: row.is_demo
          ? 'Simulated Hukumpeta store visible only while Demo Mode is active.'
          : null,
        activeListingsCount: Number(row.active_listings_count || 0),
        minSurplusPriceCents: row.min_surplus_price_cents ? Number(row.min_surplus_price_cents) : null,
        catalogueCount: Number(row.catalogue_count || 0),
        previewProducts: previewByBiz.get(row.id) || [],
        distanceKm,
      };
    });

    const directoryItems = dirRes.rows.map((d) => {
      const distanceKm =
        hasCoords && d.latitude !== null && d.longitude !== null
          ? calculateHaversineKm(latRaw, lngRaw, d.latitude, d.longitude)
          : null;
      return {
        id: d.id,
        businessId: null,
        directoryEntryId: d.id,
        canonicalKey: d.canonical_key,
        entryType: 'DIRECTORY',
        isPartner: false,
        isDemo: false,
        businessName: d.display_name || d.business_name,
        legalName: d.business_name,
        category: d.primary_category,
        description: d.source_evidence_note,
        streetAddress: d.street_address,
        landmark: d.landmark,
        area: d.area,
        neighborhood: d.area,
        city: coverage.matchedCity?.cityName || d.city,
        district: d.district,
        state: d.state,
        country: d.country,
        postalCode: d.postal_code,
        latitude: d.latitude,
        longitude: d.longitude,
        formattedAddress: d.formatted_address,
        placeId: d.place_id,
        geocodeSource: d.geocode_source,
        locationVerificationStatus: d.location_verification_status,
        directoryStatus: d.directory_status,
        partnerBadge: 'Not yet a TAVLO partner',
        verificationStatus: d.location_verification_status,
        displayPhonePublic: d.display_phone_public,
        hoursText: d.hours_text,
        sourceUrl: d.source_url,
        sourceEvidenceNote: d.source_evidence_note,
        activeListingsCount: 0,
        minSurplusPriceCents: null,
        catalogueCount: Number(d.catalogue_count || 0),
        previewProducts: [],
        distanceKm,
      };
    });

    let combined = [...partnerItems, ...directoryItems];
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
    if (isUndefinedTableError(err)) {
      res.status(200).json({supported: true, message: null, matchedCity: null, items: []});
      return;
    }
    next(err);
  }
}

export async function listPublicProductCatalogue(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    res.status(200).json({items: []});
    return;
  }

  try {
    const directoryEntryId = optionalTrimmedString(req.query.directoryEntryId, 60);
    const businessId = optionalTrimmedString(req.query.businessId, 60);
    const category = optionalTrimmedString(req.query.category, 80);
    const search = optionalTrimmedString(req.query.q, 120);
    const demoOnly = false;

    const conds: string[] = [
      'pci.is_available = TRUE',
      'COALESCE(pci.is_demo, FALSE) = $1',
      "(pci.directory_entry_id IS NULL OR d.directory_status NOT IN ('REJECTED', 'SUSPENDED'))",
      "(pci.business_id IS NULL OR (b.approval_status = 'APPROVED' AND b.is_suspended = FALSE))",
    ];
    const params: unknown[] = [demoOnly];

    if (directoryEntryId && isValidUuid(directoryEntryId)) {
      params.push(directoryEntryId);
      conds.push(`pci.directory_entry_id = $${params.length}`);
    }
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
      const idx = params.length;
      conds.push(
        `(pci.title ILIKE $${idx} OR pci.category ILIKE $${idx} OR COALESCE(pci.description, '') ILIKE $${idx} OR COALESCE(d.business_name, b.business_name, '') ILIKE $${idx})`,
      );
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
      is_demo: boolean;
    }>(
      `SELECT
         pci.id, pci.canonical_key, pci.directory_entry_id, pci.business_id,
         COALESCE(d.display_name, d.business_name, b.display_name, b.business_name) AS store_name,
         COALESCE(d.area, b.area, b.neighborhood) AS store_area,
         COALESCE(d.city, b.city) AS store_city,
         pci.title, pci.category, pci.description, pci.unit_size, pci.price_cents,
         pci.currency, pci.variant_notes, pci.source_url, pci.source_provenance,
         pci.image_url, pci.is_demo
       FROM product_catalogue_items pci
       LEFT JOIN business_directory_entries d ON d.id = pci.directory_entry_id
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
        isDemo: Boolean(r.is_demo),
        isCatalogueOnly: true,
        reservable: false,
      })),
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({items: []});
      return;
    }
    next(err);
  }
}

export async function getPublicStoreDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    throw new ApiError(503, 'Database not configured.', 'DATABASE_NOT_CONFIGURED');
  }

  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid store ID.', 'INVALID_ID');
    }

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
      is_demo: boolean;
    }>(
      `SELECT b.id, b.business_name, b.display_name, b.category, b.description, b.contact_phone,
              b.street_address, b.pickup_street_address, b.landmark, b.neighborhood, b.area,
              b.city, b.district, b.state, b.country, b.postal_code,
              b.latitude, b.longitude, b.pickup_latitude, b.pickup_longitude,
              b.pickup_instructions, b.fssai_license_number, b.verification_status,
              b.location_verification_status, COALESCE(b.is_demo, FALSE) AS is_demo
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       WHERE b.id = $1
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = FALSE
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
           WHERE business_id = $1
             AND status = 'ACTIVE'
             AND remaining_quantity > 0
             AND pickup_end_at > NOW()
             AND COALESCE(is_demo, FALSE) = $2
           ORDER BY is_featured DESC, pickup_end_at ASC`,
          [b.id, Boolean(b.is_demo)],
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
           WHERE business_id = $1 AND is_available = TRUE AND COALESCE(is_demo, FALSE) = $2
           ORDER BY category ASC, title ASC`,
          [b.id, Boolean(b.is_demo)],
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
        req.user
          ? queryDb<{cnt: string; is_following: boolean}>(
              `SELECT
                 (SELECT COUNT(*) FROM followed_businesses WHERE business_id = $1) AS cnt,
                 EXISTS (SELECT 1 FROM followed_businesses WHERE user_id = $2 AND business_id = $1) AS is_following`,
              [b.id, req.user.id],
            )
          : queryDb<{cnt: string; is_following: boolean}>(
              `SELECT COUNT(*) AS cnt, FALSE AS is_following FROM followed_businesses WHERE business_id = $1`,
              [b.id],
            ),
      ]);

      const listingIds = listingsRes.rows.map((l) => l.id);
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
          req.user
            ? queryDb<{listing_id: string}>(
                `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = ANY($2::uuid[])`,
                [req.user.id, listingIds],
              )
            : Promise.resolve({rows: []}),
        ]);

        for (const v of varRes.rows) {
          const arr = variantsMap.get(v.listing_id) || [];
          arr.push({
            id: v.id,
            variantLabel: v.variant_label,
            unitSize: v.unit_size,
            originalPriceCents: Number(v.original_price_cents),
            surplusPriceCents: Number(v.surplus_price_cents),
            remainingQuantity: v.remaining_quantity,
            isDefault: v.is_default,
          });
          variantsMap.set(v.listing_id, arr);
        }
        for (const s of savedRes.rows) savedSet.add(s.listing_id);
      }

      const lat = b.pickup_latitude ?? b.latitude;
      const lng = b.pickup_longitude ?? b.longitude;

      res.status(200).json({
        entryType: b.is_demo ? 'DEMO_PARTNER' : 'PARTNER',
        isPartner: true,
        isDemo: Boolean(b.is_demo),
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
          locationVerificationStatus: b.location_verification_status || 'UNVERIFIED',
          partnerBadge: b.is_demo ? 'Simulated Demo Store' : 'Verified TAVLO Partner',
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
          isDemo: Boolean(b.is_demo),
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

    // Fallback: Check public directory entry (never mixes with partner reservable listings)
    const dirRes = await queryDb<{
      id: string;
      business_name: string;
      display_name: string | null;
      primary_category: string;
      directory_status: string;
      street_address: string;
      landmark: string | null;
      area: string;
      city: string;
      district: string;
      state: string;
      country: string;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
      location_verification_status: string;
      display_phone_public: string | null;
      hours_text: string | null;
      source_evidence_note: string | null;
    }>(
      `SELECT id, business_name, display_name, primary_category, directory_status,
              street_address, landmark, area, city, district, state, country, postal_code,
              latitude, longitude, location_verification_status, display_phone_public,
              hours_text, source_evidence_note
       FROM business_directory_entries
       WHERE id = $1
         AND is_demo = FALSE
         AND directory_status NOT IN ('REJECTED', 'SUSPENDED')
       LIMIT 1`,
      [id],
    );

    if (dirRes.rows.length === 0) {
      throw new ApiError(404, 'Store not found.', 'STORE_NOT_FOUND');
    }

    const d = dirRes.rows[0];
    const catRes = await queryDb<{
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
       WHERE directory_entry_id = $1 AND is_available = TRUE AND is_demo = FALSE
       ORDER BY category ASC, title ASC`,
      [d.id],
    );

    res.status(200).json({
      entryType: 'DIRECTORY',
      isPartner: false,
      isDemo: false,
      store: {
        id: d.id,
        businessId: null,
        businessName: d.display_name || d.business_name,
        category: d.primary_category,
        description: d.source_evidence_note,
        contactPhone: d.display_phone_public,
        streetAddress: d.street_address,
        landmark: d.landmark,
        area: d.area,
        neighborhood: d.area,
        city: d.city,
        district: d.district,
        state: d.state,
        country: d.country,
        postalCode: d.postal_code,
        latitude: d.latitude !== null ? Number(d.latitude) : null,
        longitude: d.longitude !== null ? Number(d.longitude) : null,
        hoursText: d.hours_text,
        verificationStatus: d.location_verification_status,
        locationVerificationStatus: d.location_verification_status,
        partnerBadge: 'Not yet a TAVLO partner',
        followersCount: 0,
        isFollowing: false,
        branches: [],
      },
      activeListings: [],
      catalogueItems: catRes.rows.map((c) => ({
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
  } catch (err) {
    next(err);
  }
}

export async function submitCityWaitlistRequest(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!getNeonReadiness().configured) {
    throw new ApiError(503, 'Database is not configured yet.', 'DATABASE_NOT_CONFIGURED');
  }

  try {
    const b = req.body || {};
    const cityName = optionalTrimmedString(b.cityName || b.city, 120);
    const area = optionalTrimmedString(b.area, 120);
    const emailInput = b.email || req.user?.email || '';
    const email = normalizeEmail(emailInput);
    const notes = optionalTrimmedString(b.notes, 300);

    if (!cityName || cityName.length < 2) {
      throw new ApiError(400, 'Please enter your city name.', 'INVALID_CITY');
    }
    if (!isValidEmail(email)) {
      throw new ApiError(400, 'Please enter a valid email address.', 'INVALID_EMAIL');
    }

    const inserted = await queryDb<{id: string; city_name: string; created_at: string}>(
      `INSERT INTO city_waitlist_requests (city_name, area, email, user_id, notes)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (LOWER(city_name), LOWER(email)) DO UPDATE
         SET area = COALESCE(EXCLUDED.area, city_waitlist_requests.area),
             user_id = COALESCE(EXCLUDED.user_id, city_waitlist_requests.user_id),
             notes = COALESCE(EXCLUDED.notes, city_waitlist_requests.notes)
       RETURNING id, city_name, created_at`,
      [cityName, area, email, req.user?.id || null, notes],
    );

    res.status(201).json({
      registered: true,
      waitlistRequest: {
        id: inserted.rows[0].id,
        cityName: inserted.rows[0].city_name,
        area,
        email,
        createdAt: inserted.rows[0].created_at,
      },
      message: `Thanks! We'll notify ${email} as soon as TAVLO launches surplus pickups in ${inserted.rows[0].city_name}.`,
    });
  } catch (err) {
    next(err);
  }
}
