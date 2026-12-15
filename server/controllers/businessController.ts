import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type {NextFunction, Response} from 'express';
import {queryDb, withTransaction} from '../config/db.ts';
import {hasPersistentPickupCodeSecret} from '../config/env.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {isValidCoordinates} from '../services/geoService.ts';
import {dispatchNotification, notifyFollowersOfNewListing} from '../services/notificationService.ts';
import {creditPointsForCompletedOrder} from '../services/pointsService.ts';
import {expireOverdueReservations} from '../services/reservationLifecycle.ts';
import {invalidateBrowseFiltersCache} from './listingsController.ts';
import {hashPickupCode, normalizePickupCode} from '../utils/crypto.ts';
import {
  isNonEmptyString,
  isValidFssaiNumber,
  isValidImageUrl,
  isValidIsoDate,
  isValidUuid,
  optionalTrimmedString,
  parsePositiveCents,
  parsePositiveInt,
  sanitizeDietaryLabels,
} from '../utils/validation.ts';

async function getOwnedBusiness(userId: string) {
  const res = await queryDb<{
    id: string;
    owner_user_id: string;
    business_name: string;
    display_name: string | null;
    category: string;
    description: string | null;
    contact_phone: string | null;
    fssai_license_number: string | null;
    street_address: string;
    pickup_street_address: string | null;
    neighborhood: string;
    area: string | null;
    city: string;
    district: string | null;
    state: string | null;
    country: string;
    landmark: string | null;
    postal_code: string | null;
    latitude: number | null;
    longitude: number | null;
    pickup_latitude: number | null;
    pickup_longitude: number | null;
    pickup_instructions: string | null;
    google_place_id: string | null;
    verification_status: string;
    approval_status: string;
    rejection_reason: string | null;
    is_suspended: boolean;
    suspension_reason: string | null;
    is_demo: boolean;
    location_verification_status: string | null;
    geocode_source: string | null;
    formatted_address: string | null;
    created_at: string;
  }>('SELECT * FROM businesses WHERE owner_user_id = $1 LIMIT 1', [userId]);

  if (res.rows.length === 0) {
    throw new ApiError(404, 'Business profile not found for this account.', 'BUSINESS_NOT_FOUND');
  }
  return res.rows[0];
}

function assertBusinessCanOperate(biz: {approval_status: string; is_suspended: boolean}): void {
  if (biz.approval_status !== 'APPROVED') {
    throw new ApiError(
      403,
      `Your business account is currently ${biz.approval_status}. Admin approval is required before publishing listings.`,
      'BUSINESS_NOT_APPROVED',
    );
  }
  if (biz.is_suspended) {
    throw new ApiError(
      403,
      'Your business account is currently suspended and cannot publish or reactivate listings.',
      'BUSINESS_SUSPENDED',
    );
  }
}

interface VariantInput {
  id?: string;
  variantLabel: string;
  unitSize: string | null;
  sku: string | null;
  originalPriceCents: number;
  surplusPriceCents: number;
  totalQuantity: number;
  remainingQuantity: number;
  isDefault: boolean;
}

function parseVariantsInput(rawVariants: unknown): VariantInput[] | null {
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) return null;
  const parsed: VariantInput[] = [];
  for (let i = 0; i < Math.min(rawVariants.length, 10); i += 1) {
    const v = rawVariants[i] || {};
    const label = optionalTrimmedString(v.variantLabel, 80);
    const orig = parsePositiveCents(v.originalPrice);
    const surp = parsePositiveCents(v.surplusPrice);
    const qty = Number(v.totalQuantity ?? v.quantity ?? 1);
    const rem =
      v.remainingQuantity !== undefined ? Number(v.remainingQuantity) : qty;

    if (!label || !orig || !surp || surp > orig || !Number.isInteger(qty) || qty < 1 || qty > 500) {
      throw new ApiError(
        400,
        `Variant #${i + 1} requires label, valid prices (surplus <= original), and quantity 1–500.`,
        'INVALID_VARIANT',
      );
    }
    if (!Number.isInteger(rem) || rem < 0 || rem > qty) {
      throw new ApiError(
        400,
        `Variant "${label}" remaining quantity must be between 0 and ${qty}.`,
        'INVALID_VARIANT',
      );
    }

    parsed.push({
      id: isValidUuid(v.id) ? v.id : undefined,
      variantLabel: label,
      unitSize: optionalTrimmedString(v.unitSize, 40),
      sku: optionalTrimmedString(v.sku, 60),
      originalPriceCents: orig,
      surplusPriceCents: surp,
      totalQuantity: qty,
      remainingQuantity: rem,
      isDefault: Boolean(v.isDefault) || i === 0,
    });
  }
  return parsed;
}

export async function getBusinessOverview(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    await expireOverdueReservations();

    const statsRes = await queryDb<{
      total_listings: string;
      active_listings: string;
      paused_listings: string;
      sold_out_listings: string;
      archived_listings: string;
      remaining_stock: string;
      total_orders: string;
      open_orders: string;
      completed_pickups: string;
      cancelled_orders: string;
      portions_sold: string;
      completed_revenue_cents: string;
      branches_count: string;
      verified_docs_count: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1) AS total_listings,
         (SELECT COUNT(*) FROM food_listings
          WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()
         ) AS active_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'PAUSED') AS paused_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'SOLD_OUT') AS sold_out_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ARCHIVED') AS archived_listings,
         (SELECT COALESCE(SUM(remaining_quantity), 0) FROM food_listings
          WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()
         ) AS remaining_stock,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_pickups,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_orders,
         (SELECT COALESCE(SUM(oi.quantity), 0)
          FROM order_items oi JOIN orders o ON o.id = oi.order_id
          WHERE o.business_id = $1 AND o.status = 'COMPLETED'
         ) AS portions_sold,
         (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders
          WHERE business_id = $1 AND status = 'COMPLETED'
         ) AS completed_revenue_cents,
         (SELECT COUNT(*) FROM business_branches WHERE business_id = $1 AND is_active = TRUE) AS branches_count,
         (SELECT COUNT(*) FROM business_verification_documents WHERE business_id = $1 AND status = 'VERIFIED') AS verified_docs_count`,
      [biz.id],
    );

    const [upcomingRes, recentRes, alertsRes, topListingsRes] = await Promise.all([
      queryDb<{
        id: string;
        order_number: string;
        customer_name: string;
        status: string;
        subtotal_cents: string;
        pickup_start_at: string;
        pickup_end_at: string;
        item_summary: string | null;
        total_units: string;
      }>(
        `SELECT
           o.id,
           o.order_number,
           u.full_name AS customer_name,
           o.status,
           o.subtotal_cents,
           o.pickup_start_at,
           o.pickup_end_at,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
           COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN users u ON u.id = o.customer_user_id
         WHERE o.business_id = $1
           AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           AND o.pickup_end_at > NOW()
         ORDER BY o.pickup_end_at ASC
         LIMIT 6`,
        [biz.id],
      ),
      queryDb<{
        id: string;
        order_number: string;
        customer_name: string;
        status: string;
        subtotal_cents: string;
        created_at: string;
        item_summary: string | null;
        total_units: string;
      }>(
        `SELECT
           o.id,
           o.order_number,
           u.full_name AS customer_name,
           o.status,
           o.subtotal_cents,
           o.created_at,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
           COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN users u ON u.id = o.customer_user_id
         WHERE o.business_id = $1
         ORDER BY o.created_at DESC
         LIMIT 6`,
        [biz.id],
      ),
      queryDb<{
        id: string;
        title: string;
        remaining_quantity: number;
        total_quantity: number;
        pickup_end_at: string;
        surplus_price_cents: string;
      }>(
        `SELECT id, title, remaining_quantity, total_quantity, pickup_end_at, surplus_price_cents
         FROM food_listings
         WHERE business_id = $1
           AND status = 'ACTIVE'
           AND remaining_quantity > 0
           AND pickup_end_at > NOW()
           AND (pickup_end_at <= NOW() + INTERVAL '2 hours' OR remaining_quantity <= 3)
         ORDER BY pickup_end_at ASC, remaining_quantity ASC
         LIMIT 8`,
        [biz.id],
      ),
      queryDb<{
        id: string;
        title: string;
        category: string;
        status: string;
        remaining_quantity: number;
        total_quantity: number;
        surplus_price_cents: string;
        units_sold: string;
        revenue_cents: string;
      }>(
        `SELECT fl.id, fl.title, fl.category, fl.status, fl.remaining_quantity, fl.total_quantity,
                fl.surplus_price_cents,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.quantity ELSE 0 END), 0) AS units_sold,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.line_total_cents ELSE 0 END), 0) AS revenue_cents
         FROM food_listings fl
         LEFT JOIN order_items oi ON oi.listing_id = fl.id
         LEFT JOIN orders o ON o.id = oi.order_id
         WHERE fl.business_id = $1
         GROUP BY fl.id
         ORDER BY units_sold DESC, fl.created_at DESC
         LIMIT 5`,
        [biz.id],
      ),
    ]);

    const s = statsRes.rows[0];
    const nowMs = Date.now();
    const expiringListings = alertsRes.rows
      .filter((r) => new Date(r.pickup_end_at).getTime() - nowMs <= 2 * 60 * 60 * 1000)
      .map((r) => ({
        id: r.id,
        title: r.title,
        remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity,
        pickupEndAt: r.pickup_end_at,
        surplusPriceCents: Number(r.surplus_price_cents),
      }));
    const lowStockListings = alertsRes.rows
      .filter((r) => r.remaining_quantity <= 3)
      .map((r) => ({
        id: r.id,
        title: r.title,
        remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity,
        pickupEndAt: r.pickup_end_at,
        surplusPriceCents: Number(r.surplus_price_cents),
      }));

    res.status(200).json({
      business: {
        id: biz.id,
        businessName: biz.display_name || biz.business_name,
        legalName: biz.business_name,
        category: biz.category,
        approvalStatus: biz.approval_status,
        verificationStatus: biz.verification_status,
        rejectionReason: biz.rejection_reason,
        isSuspended: biz.is_suspended,
        suspensionReason: biz.suspension_reason,
        neighborhood: biz.area || biz.neighborhood,
        city: biz.city,
        state: biz.state,
        country: biz.country,
        latitude: biz.pickup_latitude ?? biz.latitude,
        longitude: biz.pickup_longitude ?? biz.longitude,
      },
      stats: {
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        pausedListings: Number(s?.paused_listings || 0),
        soldOutListings: Number(s?.sold_out_listings || 0),
        archivedListings: Number(s?.archived_listings || 0),
        remainingStock: Number(s?.remaining_stock || 0),
        totalReservations: Number(s?.total_orders || 0),
        openReservations: Number(s?.open_orders || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        cancelledReservations: Number(s?.cancelled_orders || 0),
        portionsSold: Number(s?.portions_sold || 0),
        completedRevenueCents: Number(s?.completed_revenue_cents || 0),
        branchesCount: Number(s?.branches_count || 0),
        verifiedDocsCount: Number(s?.verified_docs_count || 0),
        expiringSoonCount: expiringListings.length,
        lowStockCount: lowStockListings.length,
      },
      alerts: {
        expiringListings,
        lowStockListings,
      },
      topListings: topListingsRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        status: r.status,
        remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity,
        surplusPriceCents: Number(r.surplus_price_cents),
        unitsSold: Number(r.units_sold || 0),
        revenueCents: Number(r.revenue_cents || 0),
      })),
      upcomingPickups: upcomingRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        listingTitle: row.item_summary || 'Surplus Order',
        customerName: row.customer_name,
        status: row.status,
        quantity: Number(row.total_units || 1),
        totalPriceCents: Number(row.subtotal_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
      })),
      recentActivity: recentRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        listingTitle: row.item_summary || 'Surplus Order',
        customerName: row.customer_name,
        quantity: Number(row.total_units || 1),
        totalPriceCents: Number(row.subtotal_cents),
        status: row.status,
        reservedAt: row.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function getBusinessProfile(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    res.status(200).json({
      business: {
        id: biz.id,
        businessName: biz.business_name,
        displayName: biz.display_name,
        category: biz.category,
        description: biz.description,
        contactPhone: biz.contact_phone,
        fssaiLicenseNumber: biz.fssai_license_number,
        streetAddress: biz.street_address,
        pickupStreetAddress: biz.pickup_street_address || biz.street_address,
        neighborhood: biz.neighborhood,
        area: biz.area || biz.neighborhood,
        city: biz.city,
        district: biz.district,
        state: biz.state,
        country: biz.country,
        landmark: biz.landmark,
        postalCode: biz.postal_code,
        latitude: biz.pickup_latitude ?? biz.latitude,
        longitude: biz.pickup_longitude ?? biz.longitude,
        pickupInstructions: biz.pickup_instructions,
        googlePlaceId: biz.google_place_id,
        verificationStatus: biz.verification_status,
        approvalStatus: biz.approval_status,
        rejectionReason: biz.rejection_reason,
        isSuspended: biz.is_suspended,
        suspensionReason: biz.suspension_reason,
        isDemo: Boolean(biz.is_demo),
        locationVerificationStatus: biz.location_verification_status || 'UNVERIFIED',
        geocodeSource: biz.geocode_source || null,
        formattedAddress: biz.formatted_address || null,
        createdAt: biz.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateBusinessProfile(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    const body = req.body || {};

    const businessName = optionalTrimmedString(body.businessName, 160);
    const displayName = optionalTrimmedString(body.displayName, 160);
    const category = optionalTrimmedString(body.category, 80);
    const description = optionalTrimmedString(body.description, 600);
    const contactPhone = optionalTrimmedString(body.contactPhone, 32);
    const fssaiLicenseNumber = optionalTrimmedString(body.fssaiLicenseNumber, 14);
    const streetAddress = optionalTrimmedString(body.streetAddress, 240);
    const pickupStreetAddress =
      optionalTrimmedString(body.pickupStreetAddress, 240) || streetAddress;
    const area = optionalTrimmedString(body.area || body.neighborhood, 120);
    const neighborhood = area;
    const city = optionalTrimmedString(body.city, 120);
    const district = optionalTrimmedString(body.district, 120);
    const state = optionalTrimmedString(body.state, 120);
    const country = optionalTrimmedString(body.country, 80) || biz.country || 'India';
    const landmark = optionalTrimmedString(body.landmark, 160);
    const postalCode = optionalTrimmedString(body.postalCode, 24);
    const pickupInstructions = optionalTrimmedString(body.pickupInstructions, 320);
    const googlePlaceId = optionalTrimmedString(body.googlePlaceId, 120);

    let latitude = biz.latitude;
    let longitude = biz.longitude;
    if (body.latitude !== undefined && body.latitude !== null && body.latitude !== '') {
      if (!isValidCoordinates(body.latitude, body.longitude)) {
        throw new ApiError(400, 'Invalid latitude or longitude coordinates.', 'INVALID_COORDINATES');
      }
      latitude = Number(body.latitude);
      longitude = Number(body.longitude);
    }

    if (!businessName || businessName.length < 2) {
      throw new ApiError(400, 'Business name must be at least 2 characters.', 'INVALID_BUSINESS_NAME');
    }
    if (!category || !streetAddress || !neighborhood || !city) {
      throw new ApiError(
        400,
        'Category, street address, area/neighbourhood, and city are required.',
        'INVALID_INPUT',
      );
    }
    if (!isValidFssaiNumber(fssaiLicenseNumber)) {
      throw new ApiError(400, 'FSSAI number must be 14 digits when provided.', 'INVALID_FSSAI');
    }

    if (fssaiLicenseNumber) {
      const fssaiDup = await queryDb<{id: string}>(
        'SELECT id FROM businesses WHERE fssai_license_number = $1 AND id <> $2 LIMIT 1',
        [fssaiLicenseNumber, biz.id],
      );
      if (fssaiDup.rows.length > 0) {
        throw new ApiError(409, 'This FSSAI registration number is already in use.', 'FSSAI_EXISTS');
      }
    }

    const updated = await queryDb<{
      id: string;
      business_name: string;
      display_name: string | null;
      category: string;
      description: string | null;
      contact_phone: string | null;
      fssai_license_number: string | null;
      street_address: string;
      pickup_street_address: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      district: string | null;
      state: string | null;
      country: string;
      landmark: string | null;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
      pickup_instructions: string | null;
      google_place_id: string | null;
      approval_status: string;
      is_suspended: boolean;
    }>(
      `UPDATE businesses
       SET business_name = $1,
           display_name = $2,
           category = $3,
           description = $4,
           contact_phone = $5,
           fssai_license_number = $6,
           street_address = $7,
           pickup_street_address = $8,
           neighborhood = $9,
           area = $10,
           city = $11,
           district = $12,
           state = $13,
           country = $14,
           landmark = $15,
           postal_code = $16,
           latitude = $17,
           longitude = $18,
           pickup_latitude = $17,
           pickup_longitude = $18,
           pickup_instructions = $19,
           google_place_id = $20
       WHERE id = $21
       RETURNING id, business_name, display_name, category, description, contact_phone,
                 fssai_license_number, street_address, pickup_street_address, neighborhood, area,
                 city, district, state, country, landmark, postal_code, latitude, longitude,
                 pickup_instructions, google_place_id, approval_status, is_suspended`,
      [
        businessName,
        displayName,
        category,
        description,
        contactPhone,
        fssaiLicenseNumber,
        streetAddress,
        pickupStreetAddress,
        neighborhood,
        area,
        city,
        district,
        state,
        country,
        landmark,
        postalCode,
        latitude,
        longitude,
        pickupInstructions,
        googlePlaceId,
        biz.id,
      ],
    );

    const row = updated.rows[0];
    res.status(200).json({
      business: {
        id: row.id,
        businessName: row.business_name,
        displayName: row.display_name,
        category: row.category,
        description: row.description,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address,
        pickupStreetAddress: row.pickup_street_address,
        neighborhood: row.neighborhood,
        area: row.area,
        city: row.city,
        district: row.district,
        state: row.state,
        country: row.country,
        landmark: row.landmark,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
        pickupInstructions: row.pickup_instructions,
        googlePlaceId: row.google_place_id,
        approvalStatus: row.approval_status,
        isSuspended: row.is_suspended,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function confirmBusinessPickupPin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    const body = req.body || {};
    if (!isValidCoordinates(body.latitude, body.longitude)) {
      throw new ApiError(400, 'Valid latitude and longitude coordinates are required to confirm pin.', 'INVALID_COORDINATES');
    }

    const lat = Number(Number(body.latitude).toFixed(6));
    const lng = Number(Number(body.longitude).toFixed(6));
    const pickupStreetAddress =
      optionalTrimmedString(body.pickupStreetAddress, 240) || biz.pickup_street_address || biz.street_address;
    const formattedAddress = optionalTrimmedString(body.formattedAddress, 280) || pickupStreetAddress;
    const landmark = optionalTrimmedString(body.landmark, 160) ?? biz.landmark;
    const googlePlaceId = optionalTrimmedString(body.googlePlaceId, 120) ?? biz.google_place_id;

    const updated = await withTransaction(async (client) => {
      const updBiz = await client.query<{
        id: string;
        latitude: number;
        longitude: number;
        pickup_latitude: number;
        pickup_longitude: number;
        pickup_street_address: string | null;
        formatted_address: string | null;
        landmark: string | null;
        google_place_id: string | null;
        location_verification_status: string;
        geocode_source: string;
      }>(
        `UPDATE businesses
         SET latitude = $1,
             longitude = $2,
             pickup_latitude = $1,
             pickup_longitude = $2,
             pickup_street_address = $3,
             formatted_address = $4,
             landmark = $5,
             google_place_id = $6,
             location_verification_status = 'OWNER_PIN_CONFIRMED',
             geocode_source = 'OWNER_CONFIRMED_PIN'
         WHERE id = $7
         RETURNING id, latitude, longitude, pickup_latitude, pickup_longitude,
                   pickup_street_address, formatted_address, landmark, google_place_id,
                   location_verification_status, geocode_source`,
        [lat, lng, pickupStreetAddress, formattedAddress, landmark, googlePlaceId, biz.id],
      );

      await client.query(
        `UPDATE business_directory_entries
         SET latitude = $1,
             longitude = $2,
             formatted_address = COALESCE($3, formatted_address),
             place_id = COALESCE($4, place_id),
             location_verification_status = 'OWNER_PIN_CONFIRMED',
             geocode_source = 'OWNER_CONFIRMED_PIN'
         WHERE claimed_business_id = $5`,
        [lat, lng, formattedAddress, googlePlaceId, biz.id],
      );

      return updBiz.rows[0];
    });

    res.status(200).json({
      business: {
        id: updated.id,
        latitude: Number(updated.pickup_latitude ?? updated.latitude),
        longitude: Number(updated.pickup_longitude ?? updated.longitude),
        pickupStreetAddress: updated.pickup_street_address,
        formattedAddress: updated.formatted_address,
        landmark: updated.landmark,
        googlePlaceId: updated.google_place_id,
        locationVerificationStatus: updated.location_verification_status,
        geocodeSource: updated.geocode_source,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function listBusinessListings(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    await expireOverdueReservations();

    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ['fl.business_id = $1'];
    const params: unknown[] = [biz.id];

    if (['ACTIVE', 'DRAFT', 'PAUSED', 'SOLD_OUT', 'ARCHIVED', 'MODERATED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`fl.status = $${params.length}`);
    }

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(fl.title ILIKE $${idx} OR fl.category ILIKE $${idx} OR COALESCE(fl.sku, '') ILIKE $${idx} OR fl.description ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total FROM food_listings fl WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const listParams = [...params, limit, offset];
    const rowsRes = await queryDb<{
      id: string;
      title: string;
      category: string;
      category_id: string | null;
      subcategory_id: string | null;
      branch_id: string | null;
      sku: string | null;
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
      moderation_note: string | null;
      created_at: string;
      open_order_count: string;
      branch_name: string | null;
    }>(
      `SELECT
         fl.*,
         bb.branch_name,
         (SELECT COUNT(DISTINCT o.id)
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          WHERE oi.listing_id = fl.id
            AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
         ) AS open_order_count
       FROM food_listings fl
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE ${whereClause}
       ORDER BY fl.created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams,
    );

    const listingIds = rowsRes.rows.map((r) => r.id);
    const variantsMap = new Map<
      string,
      Array<{
        id: string;
        variantLabel: string;
        unitSize: string | null;
        sku: string | null;
        originalPriceCents: number;
        surplusPriceCents: number;
        totalQuantity: number;
        remainingQuantity: number;
        isDefault: boolean;
      }>
    >();
    if (listingIds.length > 0) {
      const varRes = await queryDb<{
        id: string;
        listing_id: string;
        variant_label: string;
        unit_size: string | null;
        sku: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        total_quantity: number;
        remaining_quantity: number;
        is_default: boolean;
      }>(
        `SELECT id, listing_id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents,
                total_quantity, remaining_quantity, is_default
         FROM product_variants
         WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
         ORDER BY is_default DESC, created_at ASC`,
        [listingIds],
      );
      for (const v of varRes.rows) {
        const arr = variantsMap.get(v.listing_id) || [];
        arr.push({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          sku: v.sku,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default,
        });
        variantsMap.set(v.listing_id, arr);
      }
    }

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        branchId: row.branch_id,
        branchName: row.branch_name,
        sku: row.sku,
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
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        moderationNote: row.moderation_note,
        activeReservations: Number(row.open_order_count || 0),
        variants: variantsMap.get(row.id) || [],
        createdAt: row.created_at,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getBusinessListingDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    await expireOverdueReservations();

    const rowRes = await queryDb<{
      id: string;
      title: string;
      category: string;
      category_id: string | null;
      subcategory_id: string | null;
      branch_id: string | null;
      sku: string | null;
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
      moderation_note: string | null;
      created_at: string;
    }>(`SELECT * FROM food_listings WHERE id = $1 AND business_id = $2 LIMIT 1`, [
      listingId,
      biz.id,
    ]);

    if (rowRes.rows.length === 0) {
      throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
    }

    const row = rowRes.rows[0];
    const [varRes, recentRes] = await Promise.all([
      queryDb<{
        id: string;
        variant_label: string;
        unit_size: string | null;
        sku: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        total_quantity: number;
        remaining_quantity: number;
        is_default: boolean;
      }>(
        `SELECT id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents,
                total_quantity, remaining_quantity, is_default
         FROM product_variants
         WHERE listing_id = $1 AND is_active = TRUE
         ORDER BY is_default DESC, created_at ASC`,
        [row.id],
      ),
      queryDb<{
        id: string;
        order_number: string;
        customer_name: string;
        quantity: number;
        total_price_cents: string;
        status: string;
        reserved_at: string;
      }>(
        `SELECT o.id, o.order_number, u.full_name AS customer_name,
                oi.quantity, oi.line_total_cents AS total_price_cents,
                o.status, o.created_at AS reserved_at
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN users u ON u.id = o.customer_user_id
         WHERE oi.listing_id = $1 AND o.business_id = $2
         ORDER BY o.created_at DESC
         LIMIT 15`,
        [listingId, biz.id],
      ),
    ]);

    res.status(200).json({
      listing: {
        id: row.id,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        branchId: row.branch_id,
        sku: row.sku,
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
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        moderationNote: row.moderation_note,
        variants: varRes.rows.map((v) => ({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          sku: v.sku,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default,
        })),
        createdAt: row.created_at,
      },
      reservations: recentRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        customerName: r.customer_name,
        quantity: r.quantity,
        totalPriceCents: Number(r.total_price_cents),
        status: r.status,
        reservedAt: r.reserved_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function createBusinessListing(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    const body = req.body || {};
    const requestedStatus = typeof body.status === 'string' && body.status.toUpperCase() === 'DRAFT' ? 'DRAFT' : 'ACTIVE';
    if (requestedStatus === 'ACTIVE') {
      assertBusinessCanOperate(biz);
    }
    const title = optionalTrimmedString(body.title, 160);
    let category = optionalTrimmedString(body.category, 80);
    const categoryId = isValidUuid(body.categoryId) ? body.categoryId : null;
    const subcategoryId = isValidUuid(body.subcategoryId) ? body.subcategoryId : null;
    const branchId = isValidUuid(body.branchId) ? body.branchId : null;
    const sku = optionalTrimmedString(body.sku, 60);
    const unitOfMeasure = optionalTrimmedString(body.unitOfMeasure, 30) || 'parcel';
    const unitSize = optionalTrimmedString(body.unitSize, 40);
    const dietaryLabels = sanitizeDietaryLabels(body.dietaryLabels);
    const storageInstructions = optionalTrimmedString(body.storageInstructions, 300);
    const isFeatured = Boolean(body.isFeatured);
    const description = optionalTrimmedString(body.description, 1000);
    const ingredients = optionalTrimmedString(body.ingredients, 600);
    const allergens = optionalTrimmedString(body.allergens, 300) || 'None declared';
    const handlingNotes = optionalTrimmedString(body.handlingNotes, 400);
    const imageUrl = optionalTrimmedString(body.imageUrl, 500);

    const variants = parseVariantsInput(body.variants);
    let originalPriceCents = parsePositiveCents(body.originalPrice);
    let surplusPriceCents = parsePositiveCents(body.surplusPrice);
    let totalQuantity = Number(body.totalQuantity);

    if (variants) {
      const defVar = variants.find((v) => v.isDefault) || variants[0];
      originalPriceCents = defVar.originalPriceCents;
      surplusPriceCents = defVar.surplusPriceCents;
      totalQuantity = variants.reduce((sum, v) => sum + v.totalQuantity, 0);
    }

    const pickupStartAt = body.pickupStartAt;
    const pickupEndAt = body.pickupEndAt;
    const preparedAt = body.preparedAt || null;
    const useByAt = body.useByAt || null;

    if (!title || title.length < 2) {
      throw new ApiError(400, 'Food title must be at least 2 characters.', 'INVALID_TITLE');
    }

    if (categoryId && !category) {
      const cRes = await queryDb<{name: string}>('SELECT name FROM categories WHERE id = $1 LIMIT 1', [
        categoryId,
      ]);
      if (cRes.rows[0]) category = cRes.rows[0].name;
    }

    if (!category || !description) {
      throw new ApiError(400, 'Category and description are required.', 'INVALID_INPUT');
    }
    if (!originalPriceCents || !surplusPriceCents || surplusPriceCents > originalPriceCents) {
      throw new ApiError(
        400,
        'Surplus price must be greater than zero and not exceed the original price.',
        'INVALID_PRICE',
      );
    }
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 500) {
      throw new ApiError(400, 'Total quantity must be between 1 and 500.', 'INVALID_QUANTITY');
    }
    if (!isValidIsoDate(pickupStartAt) || !isValidIsoDate(pickupEndAt)) {
      throw new ApiError(400, 'Valid pickup start and end times are required.', 'INVALID_PICKUP_WINDOW');
    }

    const startMs = Date.parse(pickupStartAt);
    const endMs = Date.parse(pickupEndAt);
    if (endMs <= startMs || endMs <= Date.now()) {
      throw new ApiError(
        400,
        'Pickup end time must be after pickup start time and in the future.',
        'INVALID_PICKUP_WINDOW',
      );
    }

    if (preparedAt !== null && !isValidIsoDate(preparedAt)) {
      throw new ApiError(400, 'Prepared time must be a valid timestamp.', 'INVALID_PREPARED_TIME');
    }
    if (useByAt !== null && !isValidIsoDate(useByAt)) {
      throw new ApiError(400, 'Use-by time must be a valid timestamp.', 'INVALID_USE_BY_TIME');
    }
    if (preparedAt && Date.parse(preparedAt) > endMs) {
      throw new ApiError(400, 'Prepared time cannot be after pickup end time.', 'INVALID_PREPARED_TIME');
    }
    if (useByAt && Date.parse(useByAt) < startMs) {
      throw new ApiError(400, 'Use-by time cannot be before pickup start time.', 'INVALID_USE_BY_TIME');
    }
    if (preparedAt && useByAt && Date.parse(useByAt) < Date.parse(preparedAt)) {
      throw new ApiError(400, 'Use-by time cannot be earlier than prepared time.', 'INVALID_USE_BY_TIME');
    }
    if (!isValidImageUrl(imageUrl)) {
      throw new ApiError(400, 'Image URL must use http(s), /src/assets/, or /uploads/.', 'INVALID_IMAGE_URL');
    }

    if (branchId) {
      const brCheck = await queryDb<{id: string}>(
        `SELECT id FROM business_branches WHERE id = $1 AND business_id = $2 LIMIT 1`,
        [branchId, biz.id],
      );
      if (brCheck.rows.length === 0) {
        throw new ApiError(400, 'Selected branch does not belong to your business.', 'INVALID_BRANCH');
      }
    }

    const created = await withTransaction(async (client) => {
      let resolvedCategoryId = categoryId;
      if (!resolvedCategoryId) {
        const catMatch = await client.query<{id: string}>(
          `SELECT id FROM categories WHERE LOWER(name) = LOWER($1) LIMIT 1`,
          [category],
        );
        resolvedCategoryId = catMatch.rows[0]?.id || null;
      }

      const insertRes = await client.query<{id: string; status: string; created_at: string}>(
        `INSERT INTO food_listings (
           business_id, title, category, category_id, subcategory_id, branch_id, sku,
           unit_of_measure, unit_size, dietary_labels, storage_instructions, is_featured,
           description, ingredients, allergens, handling_notes,
           prepared_at, use_by_at, image_url, original_price_cents, surplus_price_cents,
           total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, status
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13, $14, $15, $16,
           $17, $18, $19, $20::bigint, $21::bigint,
           $22, $22, $23, $24, $25
         )
         RETURNING id, status, created_at`,
        [
          biz.id,
          title,
          category,
          resolvedCategoryId,
          subcategoryId,
          branchId,
          sku,
          unitOfMeasure,
          unitSize,
          dietaryLabels,
          storageInstructions,
          isFeatured,
          description,
          ingredients,
          allergens,
          handlingNotes,
          preparedAt ? new Date(preparedAt).toISOString() : null,
          useByAt ? new Date(useByAt).toISOString() : null,
          imageUrl,
          originalPriceCents!.toString(),
          surplusPriceCents!.toString(),
          totalQuantity,
          new Date(startMs).toISOString(),
          new Date(endMs).toISOString(),
          requestedStatus,
        ],
      );

      const newId = insertRes.rows[0].id;
      if (variants) {
        for (const v of variants) {
          await client.query(
            `INSERT INTO product_variants (
               listing_id, variant_label, unit_size, sku,
               original_price_cents, surplus_price_cents,
               total_quantity, remaining_quantity, is_default
             )
             VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, $7, $8, $9)`,
            [
              newId,
              v.variantLabel,
              v.unitSize,
              v.sku,
              v.originalPriceCents.toString(),
              v.surplusPriceCents.toString(),
              v.totalQuantity,
              v.remainingQuantity,
              v.isDefault,
            ],
          );
        }
      }

      return insertRes.rows[0];
    });

    if (created.status === 'ACTIVE') {
      invalidateBrowseFiltersCache();
      void notifyFollowersOfNewListing({
        businessId: biz.id,
        businessName: biz.display_name || biz.business_name,
        listingId: created.id,
        listingTitle: title,
        surplusPriceCents: surplusPriceCents!,
        isDemo: Boolean(biz.is_demo),
      });
    }

    res.status(201).json({
      listing: {
        id: created.id,
        title,
        status: created.status,
        createdAt: created.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateBusinessListing(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    const body = req.body || {};

    const updated = await withTransaction(async (client) => {
      const existingRes = await client.query<{
        id: string;
        business_id: string;
        total_quantity: number;
        remaining_quantity: number;
        status: string;
        pickup_start_at: string;
        pickup_end_at: string;
        prepared_at: string | null;
        use_by_at: string | null;
        category_id: string | null;
        subcategory_id: string | null;
        branch_id: string | null;
      }>(
        `SELECT id, business_id, total_quantity, remaining_quantity, status, pickup_start_at,
                pickup_end_at, prepared_at, use_by_at, category_id, subcategory_id, branch_id
         FROM food_listings WHERE id = $1 FOR UPDATE`,
        [listingId],
      );

      if (existingRes.rows.length === 0) {
        throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
      }

      const current = existingRes.rows[0];
      if (current.business_id !== biz.id) {
        throw new ApiError(403, 'You can only update your own listings.', 'FORBIDDEN');
      }

      if (current.status === 'MODERATED') {
        throw new ApiError(403, 'Moderated listings cannot be edited or reactivated.', 'LISTING_MODERATED');
      }

      const title = optionalTrimmedString(body.title, 160);
      const category = optionalTrimmedString(body.category, 80);
      const categoryId =
        body.categoryId !== undefined
          ? isValidUuid(body.categoryId)
            ? body.categoryId
            : null
          : current.category_id;
      const subcategoryId =
        body.subcategoryId !== undefined
          ? isValidUuid(body.subcategoryId)
            ? body.subcategoryId
            : null
          : current.subcategory_id;
      const branchId =
        body.branchId !== undefined
          ? isValidUuid(body.branchId)
            ? body.branchId
            : null
          : current.branch_id;
      const sku = optionalTrimmedString(body.sku, 60);
      const unitOfMeasure = optionalTrimmedString(body.unitOfMeasure, 30) || 'parcel';
      const unitSize = optionalTrimmedString(body.unitSize, 40);
      const dietaryLabels = sanitizeDietaryLabels(body.dietaryLabels);
      const storageInstructions = optionalTrimmedString(body.storageInstructions, 300);
      const isFeatured = Boolean(body.isFeatured);
      const description = optionalTrimmedString(body.description, 1000);
      const ingredients = optionalTrimmedString(body.ingredients, 600);
      const allergens = optionalTrimmedString(body.allergens, 300) || 'None declared';
      const handlingNotes = optionalTrimmedString(body.handlingNotes, 400);
      const imageUrl = optionalTrimmedString(body.imageUrl, 500);

      const variants = parseVariantsInput(body.variants);
      let originalPriceCents = parsePositiveCents(body.originalPrice);
      let surplusPriceCents = parsePositiveCents(body.surplusPrice);
      let nextRemaining = Number(body.remainingQuantity);

      if (variants) {
        const defVar = variants.find((v) => v.isDefault) || variants[0];
        originalPriceCents = defVar.originalPriceCents;
        surplusPriceCents = defVar.surplusPriceCents;
        nextRemaining = variants.reduce((sum, v) => sum + v.remainingQuantity, 0);
      }

      const pickupStartAt = body.pickupStartAt || current.pickup_start_at;
      const pickupEndAt = body.pickupEndAt || current.pickup_end_at;
      const preparedAt = body.preparedAt !== undefined ? body.preparedAt || null : current.prepared_at;
      const useByAt = body.useByAt !== undefined ? body.useByAt || null : current.use_by_at;
      const republish = Boolean(body.republish);

      if (!title || !category || !description) {
        throw new ApiError(400, 'Title, category, and description are required.', 'INVALID_INPUT');
      }
      if (!originalPriceCents || !surplusPriceCents || surplusPriceCents > originalPriceCents) {
        throw new ApiError(400, 'Invalid original or surplus price.', 'INVALID_PRICE');
      }
      if (!Number.isInteger(nextRemaining) || nextRemaining < 0 || nextRemaining > 500) {
        throw new ApiError(400, 'Remaining quantity must be between 0 and 500.', 'INVALID_QUANTITY');
      }
      if (!isValidIsoDate(pickupStartAt) || !isValidIsoDate(pickupEndAt)) {
        throw new ApiError(400, 'Invalid pickup window.', 'INVALID_PICKUP_WINDOW');
      }

      const startMs = Date.parse(pickupStartAt);
      const endMs = Date.parse(pickupEndAt);
      if (endMs <= startMs) {
        throw new ApiError(400, 'Pickup end must be after pickup start.', 'INVALID_PICKUP_WINDOW');
      }
      if (preparedAt !== null && !isValidIsoDate(preparedAt)) {
        throw new ApiError(400, 'Prepared time must be a valid timestamp.', 'INVALID_PREPARED_TIME');
      }
      if (useByAt !== null && !isValidIsoDate(useByAt)) {
        throw new ApiError(400, 'Use-by time must be a valid timestamp.', 'INVALID_USE_BY_TIME');
      }
      if (preparedAt && Date.parse(preparedAt) > endMs) {
        throw new ApiError(400, 'Prepared time cannot be after pickup end time.', 'INVALID_PREPARED_TIME');
      }
      if (useByAt && Date.parse(useByAt) < startMs) {
        throw new ApiError(400, 'Use-by time cannot be before pickup start time.', 'INVALID_USE_BY_TIME');
      }
      if (preparedAt && useByAt && Date.parse(useByAt) < Date.parse(preparedAt)) {
        throw new ApiError(400, 'Use-by time cannot be earlier than prepared time.', 'INVALID_USE_BY_TIME');
      }
      if (!isValidImageUrl(imageUrl)) {
        throw new ApiError(400, 'Invalid image URL.', 'INVALID_IMAGE_URL');
      }

      const reservedSoFar = Math.max(0, current.total_quantity - current.remaining_quantity);
      const nextTotal = Math.max(current.total_quantity, reservedSoFar + nextRemaining);

      const saveAsDraft = typeof body.status === 'string' && body.status.toUpperCase() === 'DRAFT';

      let nextStatus = current.status;
      if (saveAsDraft && current.status === 'DRAFT') {
        nextStatus = 'DRAFT';
      } else if ((current.status !== 'ARCHIVED' && current.status !== 'PAUSED' && current.status !== 'DRAFT') || republish) {
        if (republish && endMs <= Date.now()) {
          throw new ApiError(
            400,
            'Pickup end time must be in the future before republishing this listing.',
            'INVALID_PICKUP_WINDOW',
          );
        }
        if (nextRemaining === 0) {
          nextStatus = 'SOLD_OUT';
        } else {
          assertBusinessCanOperate(biz);
          nextStatus = 'ACTIVE';
        }
      }

      await client.query(
        `UPDATE food_listings
         SET title = $1,
             category = $2,
             category_id = $3,
             subcategory_id = $4,
             branch_id = $5,
             sku = $6,
             unit_of_measure = $7,
             unit_size = $8,
             dietary_labels = $9,
             storage_instructions = $10,
             is_featured = $11,
             description = $12,
             ingredients = $13,
             allergens = $14,
             handling_notes = $15,
             prepared_at = $16,
             use_by_at = $17,
             image_url = $18,
             original_price_cents = $19::bigint,
             surplus_price_cents = $20::bigint,
             total_quantity = $21,
             remaining_quantity = $22,
             pickup_start_at = $23,
             pickup_end_at = $24,
             status = $25
         WHERE id = $26`,
        [
          title,
          category,
          categoryId,
          subcategoryId,
          branchId,
          sku,
          unitOfMeasure,
          unitSize,
          dietaryLabels,
          storageInstructions,
          isFeatured,
          description,
          ingredients,
          allergens,
          handlingNotes,
          preparedAt ? new Date(preparedAt).toISOString() : null,
          useByAt ? new Date(useByAt).toISOString() : null,
          imageUrl,
          originalPriceCents!.toString(),
          surplusPriceCents!.toString(),
          nextTotal,
          nextRemaining,
          new Date(startMs).toISOString(),
          new Date(endMs).toISOString(),
          nextStatus,
          listingId,
        ],
      );

      if (body.variants !== undefined) {
        await client.query(`UPDATE product_variants SET is_active = FALSE WHERE listing_id = $1`, [
          listingId,
        ]);
        if (variants) {
          for (const v of variants) {
            if (v.id) {
              await client.query(
                `UPDATE product_variants
                 SET variant_label = $1, unit_size = $2, sku = $3,
                     original_price_cents = $4::bigint, surplus_price_cents = $5::bigint,
                     total_quantity = $6, remaining_quantity = $7, is_default = $8, is_active = TRUE
                 WHERE id = $9 AND listing_id = $10`,
                [
                  v.variantLabel,
                  v.unitSize,
                  v.sku,
                  v.originalPriceCents.toString(),
                  v.surplusPriceCents.toString(),
                  v.totalQuantity,
                  v.remainingQuantity,
                  v.isDefault,
                  v.id,
                  listingId,
                ],
              );
            } else {
              await client.query(
                `INSERT INTO product_variants (
                   listing_id, variant_label, unit_size, sku,
                   original_price_cents, surplus_price_cents,
                   total_quantity, remaining_quantity, is_default, is_active
                 )
                 VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, $7, $8, $9, TRUE)`,
                [
                  listingId,
                  v.variantLabel,
                  v.unitSize,
                  v.sku,
                  v.originalPriceCents.toString(),
                  v.surplusPriceCents.toString(),
                  v.totalQuantity,
                  v.remainingQuantity,
                  v.isDefault,
                ],
              );
            }
          }
        }
      }

      return {
        id: listingId,
        status: nextStatus,
        remainingQuantity: nextRemaining,
        publishedNow: current.status === 'DRAFT' && nextStatus === 'ACTIVE',
        title,
        surplusPriceCents: surplusPriceCents!,
      };
    });

    invalidateBrowseFiltersCache();

    if (updated.publishedNow) {
      void notifyFollowersOfNewListing({
        businessId: biz.id,
        businessName: biz.display_name || biz.business_name,
        listingId: updated.id,
        listingTitle: updated.title,
        surplusPriceCents: updated.surplusPriceCents,
        isDemo: Boolean(biz.is_demo),
      });
    }

    res.status(200).json({
      listing: {
        id: updated.id,
        status: updated.status,
        remainingQuantity: updated.remainingQuantity,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function archiveBusinessListing(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    const resUpdate = await queryDb<{id: string; status: string}>(
      `UPDATE food_listings
       SET status = 'ARCHIVED'
       WHERE id = $1
         AND business_id = $2
         AND status <> 'MODERATED'
       RETURNING id, status`,
      [listingId, biz.id],
    );

    if (resUpdate.rows.length === 0) {
      throw new ApiError(404, 'Listing not found, unauthorized, or already moderated.', 'LISTING_NOT_FOUND');
    }

    res.status(200).json({listing: resUpdate.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function uploadBusinessFoodImage(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await getOwnedBusiness(req.user!.id);

    const body = req.body || {};
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      throw new ApiError(400, 'Upload must be a valid JPEG, PNG, or WebP image.', 'INVALID_IMAGE_FILE');
    }

    const mimeType = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > 2 * 1024 * 1024) {
      throw new ApiError(400, 'Image size must be under 2 MB.', 'IMAGE_TOO_LARGE');
    }

    const isJpeg = mimeType === 'image/jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8;
    const isPng =
      mimeType === 'image/png' &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47;
    const isWebp =
      mimeType === 'image/webp' &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP';

    if (!isJpeg && !isPng && !isWebp) {
      throw new ApiError(400, 'Image content does not match declared file format.', 'INVALID_IMAGE_BYTES');
    }

    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    fs.mkdirSync(uploadsDir, {recursive: true});

    const filename = `${crypto.randomUUID()}.${ext}`;
    const targetPath = path.resolve(uploadsDir, filename);
    if (!targetPath.startsWith(uploadsDir + path.sep)) {
      throw new ApiError(400, 'Invalid upload path.', 'INVALID_PATH');
    }

    fs.writeFileSync(targetPath, buffer);
    res.status(201).json({imageUrl: `/uploads/${filename}`});
  } catch (err) {
    next(err);
  }
}

export async function listBusinessReservations(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    await expireOverdueReservations();

    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ['r.business_id = $1'];
    const params: unknown[] = [biz.id];
    if (['RESERVED', 'COMPLETED', 'CANCELLED', 'EXPIRED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR u.full_name ILIKE $${idx})`);
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN users u ON u.id = r.customer_user_id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const listRes = await queryDb<{
      id: string;
      order_id: string | null;
      listing_id: string;
      listing_title: string;
      customer_name: string;
      quantity: number;
      total_price_cents: string;
      status: string;
      reserved_at: string;
      completed_at: string | null;
      pickup_start_at: string;
      pickup_end_at: string;
    }>(
      `SELECT
         r.id,
         r.order_id,
         r.listing_id,
         fl.title AS listing_title,
         u.full_name AS customer_name,
         r.quantity,
         r.total_price_cents,
         r.status,
         r.reserved_at,
         r.completed_at,
         fl.pickup_start_at,
         fl.pickup_end_at
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN users u ON u.id = r.customer_user_id
       WHERE ${whereClause}
       ORDER BY r.reserved_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: listRes.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        listingId: row.listing_id,
        listingTitle: row.listing_title,
        customerName: row.customer_name,
        quantity: row.quantity,
        totalPriceCents: Number(row.total_price_cents),
        status: row.status,
        reservedAt: row.reserved_at,
        completedAt: row.completed_at,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function verifyPickupCode(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.user!.id;
    const biz = await getOwnedBusiness(userId);
    const rawCode = typeof req.body?.pickupCode === 'string' ? req.body.pickupCode : '';
    const normalizedCode = normalizePickupCode(rawCode);

    if (!isNonEmptyString(normalizedCode, 32)) {
      throw new ApiError(400, 'Please enter a valid pickup code.', 'INVALID_CODE_INPUT');
    }

    if (!hasPersistentPickupCodeSecret()) {
      throw new ApiError(
        503,
        'PICKUP_CODE_SECRET must be configured in server environment secrets before pickup codes can be verified.',
        'PICKUP_SECRET_NOT_CONFIGURED',
      );
    }

    const codeHash = hashPickupCode(biz.id, normalizedCode);
    let customerNotify: {
      customerUserId: string;
      orderId: string;
      orderNumber: string;
      pointsAwarded: number;
      referralBonusAwarded: number;
      referrerUserId: string | null;
      referralBonusAmount: number;
    } | null = null;

    const verification = await withTransaction(async (client) => {
      await expireOverdueReservations(client);

      // 1. Check unified cart orders (`orders.pickup_code_hash`)
      const orderRes = await client.query<{
        id: string;
        order_number: string;
        customer_user_id: string;
        customer_name: string;
        status: string;
        subtotal_cents: string;
        pickup_end_at: string;
        pickup_code_consumed_at: string | null;
        pickup_code_invalidated_at: string | null;
        item_summary: string | null;
        total_units: string;
      }>(
        `SELECT
           o.id, o.order_number, o.customer_user_id, cu.full_name AS customer_name,
           o.status, o.subtotal_cents, o.pickup_end_at,
           o.pickup_code_consumed_at, o.pickup_code_invalidated_at,
           (SELECT string_agg(oi.title_snapshot || ' x' || oi.quantity::text, ', ' ORDER BY oi.created_at)
            FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
           COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN users cu ON cu.id = o.customer_user_id
         WHERE o.business_id = $1 AND o.pickup_code_hash = $2
         FOR UPDATE OF o`,
        [biz.id, codeHash],
      );

      if (orderRes.rows.length > 0) {
        const ord = orderRes.rows[0];
        if (ord.pickup_code_consumed_at !== null || ord.status === 'COMPLETED') {
          await client.query(
            `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome)
             VALUES ($1, $2, $3, 'ALREADY_USED')`,
            [biz.id, ord.id, userId],
          );
          return {
            verified: false,
            statusCode: 409,
            outcome: 'ALREADY_USED',
            message: `Pickup code for ${ord.order_number} has already been redeemed.`,
          };
        }

        if (
          ord.pickup_code_invalidated_at !== null ||
          ord.status === 'CANCELLED' ||
          ord.status === 'REJECTED'
        ) {
          await client.query(
            `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome)
             VALUES ($1, $2, $3, 'CANCELLED')`,
            [biz.id, ord.id, userId],
          );
          return {
            verified: false,
            statusCode: 409,
            outcome: 'CANCELLED',
            message: `Order ${ord.order_number} was cancelled or rejected.`,
          };
        }

        if (ord.status === 'EXPIRED' || new Date(ord.pickup_end_at).getTime() <= Date.now()) {
          await client.query(
            `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome)
             VALUES ($1, $2, $3, 'EXPIRED')`,
            [biz.id, ord.id, userId],
          );
          return {
            verified: false,
            statusCode: 410,
            outcome: 'EXPIRED',
            message: `Pickup window for ${ord.order_number} has expired.`,
          };
        }

        const nowRes = await client.query<{completed_at: string}>(
          `UPDATE orders
           SET status = 'COMPLETED',
               payment_status = 'COLLECTED',
               completed_at = NOW(),
               confirmed_at = COALESCE(confirmed_at, NOW()),
               ready_at = COALESCE(ready_at, NOW()),
               pickup_code_consumed_at = NOW(),
               pickup_verified_by_user_id = $1
           WHERE id = $2 AND business_id = $3
             AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           RETURNING completed_at`,
          [userId, ord.id, biz.id],
        );

        if (nowRes.rows.length === 0) {
          throw new ApiError(409, 'Order state changed concurrently.', 'VERIFICATION_CONFLICT');
        }

        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
           VALUES ($1, $2, 'COMPLETED', $3, 'BUSINESS', 'Verified counter pickup code and collected Pay at Pickup')`,
          [ord.id, ord.status, userId],
        );

        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome)
           VALUES ($1, $2, $3, 'VERIFIED')`,
          [biz.id, ord.id, userId],
        );

        const ptsResult = await creditPointsForCompletedOrder(client, {
          orderId: ord.id,
          orderNumber: ord.order_number,
          customerUserId: ord.customer_user_id,
          subtotalCents: Number(ord.subtotal_cents),
          isDemo: Boolean(biz.is_demo),
        });

        customerNotify = {
          customerUserId: ord.customer_user_id,
          orderId: ord.id,
          orderNumber: ord.order_number,
          pointsAwarded: ptsResult.pointsAwarded,
          referralBonusAwarded: ptsResult.referralBonusAwarded,
          referrerUserId: ptsResult.referrerUserId,
          referralBonusAmount: ptsResult.referralBonusAwarded,
        };

        return {
          verified: true,
          statusCode: 200,
          outcome: 'VERIFIED',
          pointsAwarded: ptsResult.pointsAwarded + ptsResult.referralBonusAwarded,
          message: `Pickup verified for order ${ord.order_number} and marked complete.`,
          reservation: {
            id: ord.id,
            orderId: ord.id,
            orderNumber: ord.order_number,
            listingTitle: ord.item_summary || 'Surplus Order',
            customerName: ord.customer_name,
            quantity: Number(ord.total_units || 1),
            totalPriceCents: Number(ord.subtotal_cents),
            completedAt: nowRes.rows[0].completed_at,
          },
        };
      }

      // 2. Fallback: Check legacy `pickup_codes` linked to reservations (+ linked order)
      const codeRes = await client.query<{
        code_id: string;
        reservation_id: string;
        order_id: string | null;
        customer_user_id: string;
        expires_at: string;
        consumed_at: string | null;
        invalidated_at: string | null;
        reservation_status: string;
        quantity: number;
        total_price_cents: string;
        listing_title: string;
        customer_name: string;
      }>(
        `SELECT
           pc.id AS code_id,
           pc.reservation_id,
           r.order_id,
           r.customer_user_id,
           pc.expires_at,
           pc.consumed_at,
           pc.invalidated_at,
           r.status AS reservation_status,
           r.quantity,
           r.total_price_cents,
           fl.title AS listing_title,
           u.full_name AS customer_name
         FROM pickup_codes pc
         JOIN reservations r ON r.id = pc.reservation_id AND r.business_id = pc.business_id
         JOIN food_listings fl ON fl.id = r.listing_id
         JOIN users u ON u.id = r.customer_user_id
         WHERE pc.business_id = $1
           AND pc.code_hash = $2
         FOR UPDATE OF pc, r`,
        [biz.id, codeHash],
      );

      if (codeRes.rows.length === 0) {
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, reservation_id, attempted_by_user_id, outcome)
           VALUES ($1, NULL, $2, 'INVALID_CODE')`,
          [biz.id, userId],
        );
        return {
          verified: false,
          statusCode: 404,
          outcome: 'INVALID_CODE',
          message: 'No matching order or reservation found for this pickup code at your business.',
        };
      }

      const match = codeRes.rows[0];

      if (match.consumed_at !== null || match.reservation_status === 'COMPLETED') {
        await client.query(
          'UPDATE pickup_codes SET failed_attempts = failed_attempts + 1 WHERE id = $1',
          [match.code_id],
        );
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, reservation_id, order_id, attempted_by_user_id, outcome)
           VALUES ($1, $2, $3, $4, 'ALREADY_USED')`,
          [biz.id, match.reservation_id, match.order_id, userId],
        );
        return {
          verified: false,
          statusCode: 409,
          outcome: 'ALREADY_USED',
          message: 'This pickup code has already been redeemed.',
        };
      }

      if (match.invalidated_at !== null || match.reservation_status === 'CANCELLED') {
        await client.query(
          'UPDATE pickup_codes SET failed_attempts = failed_attempts + 1 WHERE id = $1',
          [match.code_id],
        );
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, reservation_id, order_id, attempted_by_user_id, outcome)
           VALUES ($1, $2, $3, $4, 'CANCELLED')`,
          [biz.id, match.reservation_id, match.order_id, userId],
        );
        return {
          verified: false,
          statusCode: 409,
          outcome: 'CANCELLED',
          message: 'This order was cancelled and its pickup code is no longer valid.',
        };
      }

      if (
        match.reservation_status === 'EXPIRED' ||
        new Date(match.expires_at).getTime() <= Date.now()
      ) {
        await client.query(
          'UPDATE pickup_codes SET failed_attempts = failed_attempts + 1 WHERE id = $1',
          [match.code_id],
        );
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, reservation_id, order_id, attempted_by_user_id, outcome)
           VALUES ($1, $2, $3, $4, 'EXPIRED')`,
          [biz.id, match.reservation_id, match.order_id, userId],
        );
        return {
          verified: false,
          statusCode: 410,
          outcome: 'EXPIRED',
          message: 'This pickup window has expired.',
        };
      }

      const nowRes = await client.query<{completed_at: string}>(
        `UPDATE reservations
         SET status = 'COMPLETED',
             completed_at = NOW()
         WHERE id = $1
           AND business_id = $2
           AND status = 'RESERVED'
         RETURNING completed_at`,
        [match.reservation_id, biz.id],
      );

      if (nowRes.rows.length === 0) {
        throw new ApiError(409, 'Reservation state changed concurrently.', 'VERIFICATION_CONFLICT');
      }

      await client.query(
        `UPDATE pickup_codes
         SET consumed_at = NOW(),
             verified_by_user_id = $1
         WHERE id = $2
           AND consumed_at IS NULL
           AND invalidated_at IS NULL`,
        [userId, match.code_id],
      );

      let orderNumber = '';
      let ptsAwardedFallback = 0;
      let refBonusFallback = 0;
      let referrerFallback: string | null = null;
      if (match.order_id) {
        const ordUpd = await client.query<{order_number: string}>(
          `UPDATE orders
           SET status = 'COMPLETED',
               payment_status = 'COLLECTED',
               completed_at = NOW(),
               confirmed_at = COALESCE(confirmed_at, NOW()),
               ready_at = COALESCE(ready_at, NOW()),
               pickup_code_consumed_at = NOW(),
               pickup_verified_by_user_id = $1
           WHERE id = $2 AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           RETURNING order_number`,
          [userId, match.order_id],
        );
        orderNumber = ordUpd.rows[0]?.order_number || '';
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
           VALUES ($1, 'PLACED', 'COMPLETED', $2, 'BUSINESS', 'Verified counter pickup code')`,
          [match.order_id, userId],
        );

        if (ordUpd.rows.length > 0) {
          const ptsResult = await creditPointsForCompletedOrder(client, {
            orderId: match.order_id,
            orderNumber: orderNumber || match.reservation_id.slice(0, 8),
            customerUserId: match.customer_user_id,
            subtotalCents: Number(match.total_price_cents),
            isDemo: Boolean(biz.is_demo),
          });
          ptsAwardedFallback = ptsResult.pointsAwarded;
          refBonusFallback = ptsResult.referralBonusAwarded;
          referrerFallback = ptsResult.referrerUserId;
        }

        customerNotify = {
          customerUserId: match.customer_user_id,
          orderId: match.order_id,
          orderNumber: orderNumber || match.reservation_id.slice(0, 8),
          pointsAwarded: ptsAwardedFallback,
          referralBonusAwarded: refBonusFallback,
          referrerUserId: referrerFallback,
          referralBonusAmount: refBonusFallback,
        };
      }

      await client.query(
        `INSERT INTO pickup_verification_logs (business_id, reservation_id, order_id, attempted_by_user_id, outcome)
         VALUES ($1, $2, $3, $4, 'VERIFIED')`,
        [biz.id, match.reservation_id, match.order_id, userId],
      );

      return {
        verified: true,
        statusCode: 200,
        outcome: 'VERIFIED',
        pointsAwarded: ptsAwardedFallback + refBonusFallback,
        message: 'Pickup verified and reservation marked complete.',
        reservation: {
          id: match.reservation_id,
          orderId: match.order_id,
          orderNumber,
          listingTitle: match.listing_title,
          customerName: match.customer_name,
          quantity: match.quantity,
          totalPriceCents: Number(match.total_price_cents),
          completedAt: nowRes.rows[0].completed_at,
        },
      };
    });

    if (customerNotify) {
      const n = customerNotify as {
        customerUserId: string;
        orderId: string;
        orderNumber: string;
        pointsAwarded: number;
        referralBonusAwarded: number;
        referrerUserId: string | null;
        referralBonusAmount: number;
      };
      const notifCalls: Array<Promise<void>> = [
        dispatchNotification({
          userId: n.customerUserId,
          role: 'CUSTOMER',
          eventType: 'PICKUP_COMPLETED',
          title: `Pickup completed (${n.orderNumber})`,
          body: `Thank you for picking up your order at ${biz.display_name || biz.business_name} and rescuing surplus food!`,
          linkPath: `/customer/orders/${n.orderId}`,
          entityType: 'order',
          entityId: n.orderId,
          dedupKey: `pickup_done_${n.orderId}`,
          preferenceCategory: 'orderUpdates',
        }),
      ];

      if (n.pointsAwarded > 0) {
        notifCalls.push(
          dispatchNotification({
            userId: n.customerUserId,
            role: 'CUSTOMER',
            eventType: 'POINTS_EARNED',
            title: `+${n.pointsAwarded + n.referralBonusAwarded} TAVLO Points earned`,
            body: `You earned ${n.pointsAwarded} points from order ${n.orderNumber}${n.referralBonusAwarded > 0 ? ` plus +${n.referralBonusAwarded} referral welcome bonus` : ''}.`,
            linkPath: '/customer/points',
            entityType: 'order',
            entityId: n.orderId,
            dedupKey: `points_order_${n.orderId}`,
            preferenceCategory: 'orderUpdates',
          }),
        );
      }

      if (n.referrerUserId && n.referralBonusAmount > 0) {
        notifCalls.push(
          dispatchNotification({
            userId: n.referrerUserId,
            role: 'CUSTOMER',
            eventType: 'REFERRAL_BONUS_EARNED',
            title: `+${n.referralBonusAmount} TAVLO Referral Bonus`,
            body: `A friend you invited completed their first pickup! Your referral points have been credited.`,
            linkPath: '/customer/points',
            entityType: 'order',
            entityId: n.orderId,
            dedupKey: `points_ref_${n.referrerUserId}_${n.orderId}`,
            preferenceCategory: 'orderUpdates',
          }),
        );
      }

      await Promise.all(notifCalls);
    }

    res.status(verification.statusCode).json(verification);
  } catch (err) {
    next(err);
  }
}

export async function listBusinessPickupLogs(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    const outcomeParam = typeof req.query.outcome === 'string' ? req.query.outcome.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ['pvl.business_id = $1'];
    const params: unknown[] = [biz.id];
    if (['VERIFIED', 'INVALID_CODE', 'ALREADY_USED', 'EXPIRED', 'CANCELLED'].includes(outcomeParam)) {
      params.push(outcomeParam);
      conditions.push(`pvl.outcome = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(COALESCE(fl.title, '') ILIKE $${idx} OR COALESCE(cu.full_name, ocu.full_name, '') ILIKE $${idx} OR COALESCE(o.order_number, pvl.reservation_id::text, '') ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM pickup_verification_logs pvl
       LEFT JOIN reservations r ON r.id = pvl.reservation_id
       LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN users cu ON cu.id = r.customer_user_id
       LEFT JOIN orders o ON o.id = pvl.order_id
       LEFT JOIN users ocu ON ocu.id = o.customer_user_id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      reservation_id: string | null;
      order_id: string | null;
      order_number: string | null;
      outcome: string;
      created_at: string;
      listing_title: string | null;
      customer_name: string | null;
      quantity: number | null;
    }>(
      `SELECT
         pvl.id,
         pvl.reservation_id,
         pvl.order_id,
         o.order_number,
         pvl.outcome,
         pvl.created_at,
         COALESCE(
           fl.title,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = pvl.order_id)
         ) AS listing_title,
         COALESCE(cu.full_name, ocu.full_name) AS customer_name,
         COALESCE(
           r.quantity,
           (SELECT SUM(oi.quantity)::int FROM order_items oi WHERE oi.order_id = pvl.order_id)
         ) AS quantity
       FROM pickup_verification_logs pvl
       LEFT JOIN reservations r ON r.id = pvl.reservation_id
       LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN users cu ON cu.id = r.customer_user_id
       LEFT JOIN orders o ON o.id = pvl.order_id
       LEFT JOIN users ocu ON ocu.id = o.customer_user_id
       WHERE ${whereClause}
       ORDER BY pvl.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        reservationId: row.reservation_id,
        orderId: row.order_id,
        orderNumber: row.order_number,
        outcome: row.outcome,
        createdAt: row.created_at,
        listingTitle: row.listing_title,
        customerName: row.customer_name,
        quantity: row.quantity,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getBusinessAnalytics(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBusiness(req.user!.id);
    await expireOverdueReservations();

    const summaryRes = await queryDb<{
      total_listings: string;
      active_listings: string;
      paused_listings: string;
      sold_out_listings: string;
      archived_listings: string;
      moderated_listings: string;
      published_portions: string;
      remaining_portions: string;
      total_orders: string;
      open_count: string;
      completed_count: string;
      cancelled_count: string;
      expired_count: string;
      completed_portions: string;
      completed_revenue_cents: string;
      customer_savings_cents: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1) AS total_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'PAUSED') AS paused_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'SOLD_OUT') AS sold_out_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ARCHIVED') AS archived_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'MODERATED') AS moderated_listings,
         (SELECT COALESCE(SUM(total_quantity), 0) FROM food_listings WHERE business_id = $1) AS published_portions,
         (SELECT COALESCE(SUM(remaining_quantity), 0) FROM food_listings WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS remaining_portions,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_count,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_count,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_count,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'EXPIRED') AS expired_count,
         (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.business_id = $1 AND o.status = 'COMPLETED') AS completed_portions,
         (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_revenue_cents,
         (SELECT COALESCE(SUM(savings_cents), 0) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS customer_savings_cents`,
      [biz.id],
    );

    const dailyRes = await queryDb<{
      day: string;
      reservations_count: string;
      completed_count: string;
      revenue_cents: string;
    }>(
      `SELECT
         d::date::text AS day,
         COUNT(o.id) AS reservations_count,
         COUNT(o.id) FILTER (WHERE o.status = 'COMPLETED') AS completed_count,
         COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN o.subtotal_cents ELSE 0 END), 0) AS revenue_cents
       FROM generate_series((CURRENT_DATE - INTERVAL '13 days')::date, CURRENT_DATE, INTERVAL '1 day') AS d
       LEFT JOIN orders o
         ON o.business_id = $1
        AND o.created_at >= d
        AND o.created_at < d + INTERVAL '1 day'
       GROUP BY d
       ORDER BY d ASC`,
      [biz.id],
    );

    const topListingsRes = await queryDb<{
      id: string;
      title: string;
      category: string;
      status: string;
      total_quantity: number;
      remaining_quantity: number;
      reservation_count: string;
      completed_portions: string;
      revenue_cents: string;
    }>(
      `SELECT
         fl.id,
         fl.title,
         fl.category,
         fl.status,
         fl.total_quantity,
         fl.remaining_quantity,
         COUNT(DISTINCT oi.order_id) AS reservation_count,
         COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.quantity ELSE 0 END), 0) AS completed_portions,
         COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.line_total_cents ELSE 0 END), 0) AS revenue_cents
       FROM food_listings fl
       LEFT JOIN order_items oi ON oi.listing_id = fl.id
       LEFT JOIN orders o ON o.id = oi.order_id
       WHERE fl.business_id = $1
       GROUP BY fl.id
       ORDER BY revenue_cents DESC, reservation_count DESC, fl.created_at DESC
       LIMIT 6`,
      [biz.id],
    );

    const s = summaryRes.rows[0];
    const publishedPortions = Number(s?.published_portions || 0);
    const completedPortions = Number(s?.completed_portions || 0);
    const totalReservations = Number(s?.total_orders || 0);
    const cancelledCount = Number(s?.cancelled_count || 0);

    res.status(200).json({
      summary: {
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        pausedListings: Number(s?.paused_listings || 0),
        soldOutListings: Number(s?.sold_out_listings || 0),
        archivedListings: Number(s?.archived_listings || 0),
        moderatedListings: Number(s?.moderated_listings || 0),
        publishedPortions,
        remainingPortions: Number(s?.remaining_portions || 0),
        completedPortions,
        sellThroughPct: publishedPortions > 0 ? Math.round((completedPortions / publishedPortions) * 100) : 0,
        totalReservations,
        reservedCount: Number(s?.open_count || 0),
        completedCount: Number(s?.completed_count || 0),
        cancelledCount,
        expiredCount: Number(s?.expired_count || 0),
        cancellationRatePct: totalReservations > 0 ? Math.round((cancelledCount / totalReservations) * 100) : 0,
        completedRevenueCents: Number(s?.completed_revenue_cents || 0),
        customerSavingsCents: Number(s?.customer_savings_cents || 0),
      },
      dailySeries: dailyRes.rows.map((row) => ({
        day: row.day,
        reservationsCount: Number(row.reservations_count || 0),
        completedCount: Number(row.completed_count || 0),
        revenueCents: Number(row.revenue_cents || 0),
      })),
      topListings: topListingsRes.rows.map((row) => ({
        id: row.id,
        title: row.title,
        category: row.category,
        status: row.status,
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        reservationCount: Number(row.reservation_count || 0),
        completedPortions: Number(row.completed_portions || 0),
        revenueCents: Number(row.revenue_cents || 0),
      })),
    });
  } catch (err) {
    next(err);
  }
}
