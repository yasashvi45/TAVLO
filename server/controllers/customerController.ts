import type {NextFunction, Response} from 'express';
import {queryDb} from '../config/db.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {calculateHaversineKm, isValidCoordinates} from '../services/geoService.ts';
import {
  applyReferralCodeForUser,
  getCustomerPointsSummary,
} from '../services/pointsService.ts';
import {expireOverdueReservations} from '../services/reservationLifecycle.ts';
import {decryptPickupCode} from '../utils/crypto.ts';
import {isNonEmptyString, isValidUuid, optionalTrimmedString} from '../utils/validation.ts';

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

export async function getCustomerDashboard(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.user!.id;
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
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS active_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status = 'COMPLETED') AS completed_pickups,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status = 'EXPIRED') AS expired_orders,
         COALESCE((SELECT SUM(savings_cents) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status = 'COMPLETED'), 0) AS total_saved_cents,
         COALESCE((SELECT SUM(ci.quantity) FROM cart_items ci JOIN food_listings fl ON fl.id = ci.listing_id JOIN businesses b ON b.id = fl.business_id WHERE ci.customer_user_id = $1 AND COALESCE(fl.is_demo, FALSE) = FALSE AND COALESCE(b.is_demo, FALSE) = FALSE), 0) AS cart_count,
         (SELECT COUNT(*) FROM saved_listings sl JOIN food_listings fl ON fl.id = sl.listing_id JOIN businesses b ON b.id = fl.business_id WHERE sl.user_id = $1 AND COALESCE(fl.is_demo, FALSE) = FALSE AND COALESCE(b.is_demo, FALSE) = FALSE) AS saved_count,
         COALESCE((SELECT SUM(delta) FROM points_ledger WHERE user_id = $1), 0) AS points_balance,
         (SELECT COUNT(*) FROM followed_businesses fb JOIN businesses b ON b.id = fb.business_id WHERE fb.user_id = $1 AND COALESCE(b.is_demo, FALSE) = FALSE) AS followed_count`,
      [userId],
    );

    const nextPickupRes = await queryDb<{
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
      legacy_code_ciphertext: string | null;
      item_summary: string | null;
      total_units: string;
    }>(
      `SELECT
         o.id,
         o.order_number,
         o.business_id,
         b.business_name,
         b.display_name,
         b.street_address,
         b.pickup_street_address,
         b.neighborhood,
         b.area,
         b.city,
         o.status,
         o.subtotal_cents,
         o.pickup_start_at,
         o.pickup_end_at,
         o.pickup_code_ciphertext,
         (SELECT pc.code_ciphertext
          FROM reservations r
          JOIN pickup_codes pc ON pc.reservation_id = r.id
          WHERE r.order_id = o.id
          LIMIT 1) AS legacy_code_ciphertext,
         (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_user_id = $1
         AND COALESCE(o.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
         AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
         AND o.pickup_end_at > NOW()
       ORDER BY o.pickup_end_at ASC
       LIMIT 1`,
      [userId],
    );

    const recentOrdersRes = await queryDb<{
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
      `SELECT
         o.id,
         o.order_number,
         b.business_name,
         b.display_name,
         b.neighborhood,
         b.area,
         o.status,
         o.subtotal_cents,
         o.pickup_start_at,
         o.pickup_end_at,
         o.created_at,
         o.pickup_code_ciphertext,
         (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_user_id = $1
         AND COALESCE(o.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY o.created_at DESC
       LIMIT 6`,
      [userId],
    );

    const recentRes = await queryDb<{
      id: string;
      order_id: string | null;
      listing_id: string;
      listing_title: string;
      business_name: string;
      neighborhood: string;
      quantity: number;
      total_price_cents: string;
      status: string;
      pickup_start_at: string;
      pickup_end_at: string;
      reserved_at: string;
      code_ciphertext: string | null;
    }>(
      `SELECT
         r.id,
         r.order_id,
         r.listing_id,
         fl.title AS listing_title,
         b.business_name,
         b.neighborhood,
         r.quantity,
         r.total_price_cents,
         r.status,
         fl.pickup_start_at,
         fl.pickup_end_at,
         r.reserved_at,
         pc.code_ciphertext
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       LEFT JOIN pickup_codes pc ON pc.reservation_id = r.id
       WHERE r.customer_user_id = $1
         AND COALESCE(r.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY r.reserved_at DESC
       LIMIT 6`,
      [userId],
    );

    const profileRes = await queryDb<{
      preferred_neighborhood: string | null;
      city: string | null;
      area: string | null;
      latitude: number | null;
      longitude: number | null;
      search_radius_km: number | null;
    }>(
      `SELECT preferred_neighborhood, city, area, latitude, longitude, search_radius_km
       FROM customer_profiles
       WHERE user_id = $1
       LIMIT 1`,
      [userId],
    );
    const prof = profileRes.rows[0];
    const preferredNeighborhood = prof?.area || prof?.preferred_neighborhood || prof?.city || null;
    const hasCoords = isValidCoordinates(prof?.latitude, prof?.longitude);

    const recommendedRes = await queryDb<{
      id: string;
      title: string;
      category: string;
      business_name: string;
      display_name: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      latitude: number | null;
      longitude: number | null;
      image_url: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      remaining_quantity: number;
      pickup_start_at: string;
      pickup_end_at: string;
    }>(
      `SELECT
         fl.id,
         fl.title,
         fl.category,
         b.business_name,
         b.display_name,
         b.neighborhood,
         b.area,
         b.city,
         COALESCE(bb.latitude, b.pickup_latitude, b.latitude) AS latitude,
         COALESCE(bb.longitude, b.pickup_longitude, b.longitude) AS longitude,
         fl.image_url,
         fl.original_price_cents,
         fl.surplus_price_cents,
         fl.remaining_quantity,
         fl.pickup_start_at,
         fl.pickup_end_at
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE fl.status = 'ACTIVE'
         AND fl.remaining_quantity > 0
         AND fl.pickup_end_at > NOW()
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(fl.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY
         CASE
           WHEN $1::text IS NOT NULL AND (LOWER(COALESCE(b.area, b.neighborhood)) = LOWER($1::text) OR LOWER(b.city) = LOWER($1::text)) THEN 0
           ELSE 1
         END,
         fl.pickup_end_at ASC
       LIMIT 18`,
      [preferredNeighborhood],
    );

    const recommendedMapped = recommendedRes.rows
      .map((row) => ({
        id: row.id,
        title: row.title,
        category: row.category,
        businessName: row.display_name || row.business_name,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        distanceKm:
          hasCoords && row.latitude !== null && row.longitude !== null
            ? calculateHaversineKm(prof!.latitude!, prof!.longitude!, row.latitude, row.longitude)
            : null,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
      }))
      .sort((a, b) => {
        if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
        return 0;
      })
      .slice(0, 4);

    const [followedRes, recentlyViewedRes] = await Promise.all([
      queryDb<{
        id: string;
        business_name: string;
        display_name: string | null;
        category: string;
        area: string | null;
        neighborhood: string;
        city: string;
        active_listings_count: string;
      }>(
        `SELECT b.id, b.business_name, b.display_name, b.category, b.area, b.neighborhood, b.city,
                (SELECT COUNT(*) FROM food_listings fl
                 WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = FALSE
                ) AS active_listings_count
         FROM followed_businesses fb
         JOIN businesses b ON b.id = fb.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fb.user_id = $1 AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE AND COALESCE(b.is_demo, FALSE) = FALSE
         ORDER BY active_listings_count DESC, fb.created_at DESC
         LIMIT 6`,
        [userId],
      ),
      queryDb<{
        id: string;
        business_id: string;
        title: string;
        category: string;
        business_name: string;
        display_name: string | null;
        area: string | null;
        neighborhood: string;
        image_url: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        remaining_quantity: number;
        pickup_end_at: string;
      }>(
        `SELECT fl.id, fl.business_id, fl.title, fl.category, b.business_name, b.display_name,
                b.area, b.neighborhood, fl.image_url, fl.original_price_cents,
                fl.surplus_price_cents, fl.remaining_quantity, fl.pickup_end_at
         FROM recently_viewed_listings rvl
         JOIN food_listings fl ON fl.id = rvl.listing_id
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE rvl.user_id = $1
           AND fl.status = 'ACTIVE'
           AND fl.remaining_quantity > 0
           AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED'
           AND b.is_suspended = FALSE
           AND u.is_active = TRUE
           AND COALESCE(fl.is_demo, FALSE) = FALSE
           AND COALESCE(b.is_demo, FALSE) = FALSE
         ORDER BY rvl.viewed_at DESC
         LIMIT 6`,
        [userId],
      ),
    ]);

    const s = statsRes.rows[0];
    const nextRow = nextPickupRes.rows[0];
    const nextCipher = nextRow?.pickup_code_ciphertext || nextRow?.legacy_code_ciphertext || null;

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
      preferredNeighborhood,
      location: prof
        ? {
            city: prof.city,
            area: prof.area,
            latitude: prof.latitude,
            longitude: prof.longitude,
            searchRadiusKm: prof.search_radius_km ?? 10,
          }
        : null,
      nextPickup: nextRow
        ? {
            id: nextRow.id,
            orderNumber: nextRow.order_number,
            listingTitle: nextRow.item_summary || 'Surplus Order',
            businessName: nextRow.display_name || nextRow.business_name,
            streetAddress: nextRow.pickup_street_address || nextRow.street_address,
            neighborhood: nextRow.area || nextRow.neighborhood,
            city: nextRow.city,
            status: nextRow.status,
            quantity: Number(nextRow.total_units || 1),
            totalPriceCents: Number(nextRow.subtotal_cents),
            pickupStartAt: nextRow.pickup_start_at,
            pickupEndAt: nextRow.pickup_end_at,
            pickupCode: nextCipher ? decryptPickupCode(nextCipher) : null,
          }
        : null,
      recentOrders: recentOrdersRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        listingTitle: row.item_summary || 'Surplus Order',
        businessName: row.display_name || row.business_name,
        neighborhood: row.area || row.neighborhood,
        status: row.status,
        quantity: Number(row.total_units || 1),
        totalPriceCents: Number(row.subtotal_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        createdAt: row.created_at,
        pickupCode:
          ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(row.status) &&
          row.pickup_code_ciphertext
            ? decryptPickupCode(row.pickup_code_ciphertext)
            : null,
      })),
      recentReservations: recentRes.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        listingId: row.listing_id,
        listingTitle: row.listing_title,
        businessName: row.business_name,
        neighborhood: row.neighborhood,
        quantity: row.quantity,
        totalPriceCents: Number(row.total_price_cents),
        status: row.status,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        reservedAt: row.reserved_at,
        pickupCode:
          row.status === 'RESERVED' && row.code_ciphertext
            ? decryptPickupCode(row.code_ciphertext)
            : null,
      })),
      recommendedListings: recommendedMapped,
      followedStores: followedRes.rows.map((f) => ({
        id: f.id,
        businessName: f.display_name || f.business_name,
        category: f.category,
        area: f.area || f.neighborhood,
        city: f.city,
        activeListingsCount: Number(f.active_listings_count || 0),
      })),
      recentlyViewed: recentlyViewedRes.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        title: r.title,
        category: r.category,
        businessName: r.display_name || r.business_name,
        neighborhood: r.area || r.neighborhood,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        pickupEndAt: r.pickup_end_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function getCustomerProfile(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.user!.id;
    const result = await queryDb<{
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
      location_consent_at: string | null;
      dietary_preferences: string[] | null;
      excluded_allergens: string[] | null;
      created_at: string;
    }>(
      `SELECT
         u.id,
         u.email,
         u.full_name,
         cp.phone,
         cp.preferred_neighborhood,
         cp.country,
         cp.state,
         cp.district,
         cp.city,
         cp.area,
         cp.postal_code,
         cp.latitude,
         cp.longitude,
         cp.search_radius_km,
         cp.location_consent_at,
         cp.dietary_preferences,
         cp.excluded_allergens,
         u.created_at
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1
       LIMIT 1`,
      [userId],
    );

    if (result.rows.length === 0) {
      throw new ApiError(404, 'Customer profile not found.', 'NOT_FOUND');
    }

    const row = result.rows[0];
    res.status(200).json({
      profile: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        phone: row.phone,
        preferredNeighborhood: row.preferred_neighborhood,
        country: row.country,
        state: row.state,
        district: row.district,
        city: row.city,
        area: row.area,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
        searchRadiusKm: row.search_radius_km ?? 10,
        locationConsentAt: row.location_consent_at,
        dietaryPreferences: Array.isArray(row.dietary_preferences) ? row.dietary_preferences : [],
        excludedAllergens: Array.isArray(row.excluded_allergens) ? row.excluded_allergens : [],
        createdAt: row.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateCustomerProfile(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.user!.id;
    const body = req.body || {};

    // Support partial location-only updates if fullName is omitted
    const existingUser = await queryDb<{full_name: string}>(
      'SELECT full_name FROM users WHERE id = $1 LIMIT 1',
      [userId],
    );
    const currentName = existingUser.rows[0]?.full_name || req.user!.fullName;
    const fullName =
      body.fullName !== undefined ? optionalTrimmedString(body.fullName, 120) : currentName;

    if (!isNonEmptyString(fullName, 120) || fullName.length < 2) {
      throw new ApiError(400, 'Full name must be at least 2 characters.', 'INVALID_NAME');
    }

    const phone = optionalTrimmedString(body.phone, 32);
    const country = optionalTrimmedString(body.country, 80);
    const state = optionalTrimmedString(body.state, 80);
    const district = optionalTrimmedString(body.district, 80);
    const city = optionalTrimmedString(body.city, 120);
    const area = optionalTrimmedString(body.area, 120);
    const preferredNeighborhood =
      optionalTrimmedString(body.preferredNeighborhood, 120) || area || city;
    const postalCode = optionalTrimmedString(body.postalCode, 24);

    const hasDietaryUpdate = body.dietaryPreferences !== undefined;
    const dietaryPreferences = hasDietaryUpdate
      ? sanitizeStringList(body.dietaryPreferences, 10, 40)
      : null;

    const hasAllergenUpdate = body.excludedAllergens !== undefined;
    const excludedAllergens = hasAllergenUpdate
      ? sanitizeStringList(body.excludedAllergens, 12, 40)
      : null;

    let latitude: number | null = null;
    let longitude: number | null = null;
    if (body.latitude !== undefined && body.latitude !== null && body.latitude !== '') {
      if (!isValidCoordinates(body.latitude, body.longitude)) {
        throw new ApiError(400, 'Invalid latitude or longitude coordinates.', 'INVALID_COORDINATES');
      }
      latitude = Number(body.latitude);
      longitude = Number(body.longitude);
    }

    const radiusRaw = Number(body.searchRadiusKm);
    const searchRadiusKm =
      Number.isInteger(radiusRaw) && radiusRaw >= 1 && radiusRaw <= 100 ? radiusRaw : 10;
    const grantedConsent = Boolean(body.locationConsent);

    if (body.fullName !== undefined) {
      await queryDb('UPDATE users SET full_name = $1 WHERE id = $2', [fullName, userId]);
    }

    const saved = await queryDb<{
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
      search_radius_km: number;
      location_consent_at: string | null;
      dietary_preferences: string[] | null;
      excluded_allergens: string[] | null;
    }>(
      `INSERT INTO customer_profiles (
         user_id, phone, preferred_neighborhood, country, state, district, city, area,
         postal_code, latitude, longitude, search_radius_km, location_consent_at,
         dietary_preferences, excluded_allergens
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
         CASE WHEN $13 THEN NOW() ELSE NULL END,
         COALESCE($14::text[], '{}'::text[]),
         COALESCE($15::text[], '{}'::text[])
       )
       ON CONFLICT (user_id) DO UPDATE
         SET phone = COALESCE($2, customer_profiles.phone),
             preferred_neighborhood = COALESCE($3, customer_profiles.preferred_neighborhood),
             country = COALESCE($4, customer_profiles.country),
             state = COALESCE($5, customer_profiles.state),
             district = COALESCE($6, customer_profiles.district),
             city = COALESCE($7, customer_profiles.city),
             area = COALESCE($8, customer_profiles.area),
             postal_code = COALESCE($9, customer_profiles.postal_code),
             latitude = COALESCE($10, customer_profiles.latitude),
             longitude = COALESCE($11, customer_profiles.longitude),
             search_radius_km = $12,
             location_consent_at = CASE WHEN $13 THEN NOW() ELSE customer_profiles.location_consent_at END,
             dietary_preferences = CASE WHEN $16::boolean THEN COALESCE($14::text[], '{}'::text[]) ELSE customer_profiles.dietary_preferences END,
             excluded_allergens = CASE WHEN $17::boolean THEN COALESCE($15::text[], '{}'::text[]) ELSE customer_profiles.excluded_allergens END
       RETURNING phone, preferred_neighborhood, country, state, district, city, area,
                 postal_code, latitude, longitude, search_radius_km, location_consent_at,
                 dietary_preferences, excluded_allergens`,
      [
        userId,
        phone,
        preferredNeighborhood,
        country,
        state,
        district,
        city,
        area,
        postalCode,
        latitude,
        longitude,
        searchRadiusKm,
        grantedConsent,
        dietaryPreferences,
        excludedAllergens,
        hasDietaryUpdate,
        hasAllergenUpdate,
      ],
    );

    const p = saved.rows[0];
    res.status(200).json({
      profile: {
        id: userId,
        email: req.user!.email,
        fullName,
        phone: p.phone,
        preferredNeighborhood: p.preferred_neighborhood,
        country: p.country,
        state: p.state,
        district: p.district,
        city: p.city,
        area: p.area,
        postalCode: p.postal_code,
        latitude: p.latitude,
        longitude: p.longitude,
        searchRadiusKm: p.search_radius_km,
        locationConsentAt: p.location_consent_at,
        dietaryPreferences: Array.isArray(p.dietary_preferences) ? p.dietary_preferences : [],
        excludedAllergens: Array.isArray(p.excluded_allergens) ? p.excluded_allergens : [],
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getCustomerPoints(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const summary = await getCustomerPointsSummary(req.user!.id);
    res.status(200).json(summary);
  } catch (err) {
    next(err);
  }
}

export async function applyCustomerReferral(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const result = await applyReferralCodeForUser(req.user!.id, code);
    res.status(201).json({referral: result});
  } catch (err) {
    next(err);
  }
}

export async function listFollowedBusinesses(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rows = await queryDb<{
      id: string;
      business_name: string;
      display_name: string | null;
      category: string;
      street_address: string;
      area: string | null;
      neighborhood: string;
      city: string;
      followed_at: string;
      active_listings_count: string;
    }>(
      `SELECT b.id, b.business_name, b.display_name, b.category, b.street_address,
              b.area, b.neighborhood, b.city, fb.created_at AS followed_at,
              (SELECT COUNT(*) FROM food_listings fl
               WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = FALSE
              ) AS active_listings_count
       FROM followed_businesses fb
       JOIN businesses b ON b.id = fb.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE fb.user_id = $1 AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY active_listings_count DESC, fb.created_at DESC`,
      [req.user!.id],
    );

    res.status(200).json({
      items: rows.rows.map((r) => ({
        id: r.id,
        businessName: r.display_name || r.business_name,
        category: r.category,
        streetAddress: r.street_address,
        area: r.area || r.neighborhood,
        city: r.city,
        followedAt: r.followed_at,
        activeListingsCount: Number(r.active_listings_count || 0),
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function followBusiness(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = req.params.businessId;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    }

    const exists = await queryDb<{id: string}>(
      `SELECT id FROM businesses WHERE id = $1 AND approval_status = 'APPROVED' AND is_suspended = FALSE AND COALESCE(is_demo, FALSE) = FALSE LIMIT 1`,
      [businessId],
    );
    if (exists.rows.length === 0) {
      throw new ApiError(404, 'Partner store not found.', 'BUSINESS_NOT_FOUND');
    }

    await queryDb(
      `INSERT INTO followed_businesses (user_id, business_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, business_id) DO NOTHING`,
      [req.user!.id, businessId],
    );

    res.status(200).json({following: true, businessId});
  } catch (err) {
    next(err);
  }
}

export async function unfollowBusiness(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = req.params.businessId;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    }

    await queryDb(`DELETE FROM followed_businesses WHERE user_id = $1 AND business_id = $2`, [
      req.user!.id,
      businessId,
    ]);

    res.status(200).json({following: false, businessId});
  } catch (err) {
    next(err);
  }
}

export async function listRecentlyViewed(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rows = await queryDb<{
      id: string;
      business_id: string;
      title: string;
      category: string;
      business_name: string;
      display_name: string | null;
      area: string | null;
      neighborhood: string;
      city: string;
      image_url: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      remaining_quantity: number;
      pickup_start_at: string;
      pickup_end_at: string;
      viewed_at: string;
    }>(
      `SELECT fl.id, fl.business_id, fl.title, fl.category, b.business_name, b.display_name,
              b.area, b.neighborhood, b.city, fl.image_url, fl.original_price_cents,
              fl.surplus_price_cents, fl.remaining_quantity, fl.pickup_start_at, fl.pickup_end_at,
              rvl.viewed_at
       FROM recently_viewed_listings rvl
       JOIN food_listings fl ON fl.id = rvl.listing_id
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE rvl.user_id = $1
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(fl.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY rvl.viewed_at DESC
       LIMIT 10`,
      [req.user!.id],
    );

    res.status(200).json({
      items: rows.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        title: r.title,
        category: r.category,
        businessName: r.display_name || r.business_name,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        viewedAt: r.viewed_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function recordRecentlyViewed(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    const exists = await queryDb<{id: string}>(
      `SELECT fl.id
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       WHERE fl.id = $1 AND COALESCE(fl.is_demo, FALSE) = FALSE AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [listingId],
    );
    if (exists.rows.length === 0) {
      res.status(200).json({recorded: false});
      return;
    }

    await queryDb(
      `INSERT INTO recently_viewed_listings (user_id, listing_id, viewed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (user_id, listing_id) DO UPDATE SET viewed_at = NOW()`,
      [req.user!.id, listingId],
    );

    res.status(200).json({recorded: true, listingId});
  } catch (err) {
    next(err);
  }
}
