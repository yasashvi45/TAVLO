import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type {NextFunction, Request, Response} from 'express';
import {queryDb, withTransaction} from '../../config/db.ts';
import {ApiError} from '../../middleware/errorHandler.ts';
import {
  matchesMagicBytes,
  resolvePrivateDocumentPath,
  sanitizeOriginalFilename,
  storePrivateVerificationDocument,
} from '../../services/documentStorage.ts';
import {isValidCoordinates} from '../../services/geoService.ts';
import {
  dispatchAdminNotifications,
  dispatchNotification,
  notifyFollowersOfNewListing,
} from '../../services/notificationService.ts';
import {creditPointsForCompletedOrder} from '../../services/pointsService.ts';
import {
  expireOverdueReservations,
  restoreListingAndVariantInventory,
} from '../../services/reservationLifecycle.ts';
import {hashDemoPickupCode, normalizePickupCode} from '../../utils/crypto.ts';
import {
  isNonEmptyString,
  isValidDocType,
  isValidFssaiNumber,
  isValidImageUrl,
  isValidIsoDate,
  isValidUuid,
  optionalTrimmedString,
  parsePositiveCents,
  parsePositiveInt,
  sanitizeDietaryLabels,
} from '../../utils/validation.ts';
import {
  getOwnedDemoBusiness,
  getSandboxState,
  resolveDemoRequestUser,
  type SandboxCategoriesState,
  type SandboxPointsConfig,
} from './demoSandboxHelpers.ts';

function assertCanOperate(biz: {approval_status: string; is_suspended: boolean}) {
  if (biz.approval_status !== 'APPROVED') {
    throw new ApiError(403, `Your demo business is currently ${biz.approval_status}. Admin approval is required.`, 'BUSINESS_NOT_APPROVED');
  }
  if (biz.is_suspended) {
    throw new ApiError(403, 'Your demo business is currently suspended.', 'BUSINESS_SUSPENDED');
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
    const rem = v.remainingQuantity !== undefined ? Number(v.remainingQuantity) : qty;
    if (!label || !orig || !surp || surp > orig || !Number.isInteger(qty) || qty < 1 || qty > 500) {
      throw new ApiError(400, `Variant #${i + 1} requires label, valid prices, and quantity 1-500.`, 'INVALID_VARIANT');
    }
    if (!Number.isInteger(rem) || rem < 0 || rem > qty) {
      throw new ApiError(400, `Variant "${label}" remaining quantity must be between 0 and ${qty}.`, 'INVALID_VARIANT');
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

export async function demoBusinessOverview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();

    const statsRes = await queryDb<Record<string, string>>(
      `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'PAUSED') AS paused_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'SOLD_OUT') AS sold_out_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ARCHIVED') AS archived_listings,
         (SELECT COALESCE(SUM(remaining_quantity), 0) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS remaining_stock,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_pickups,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_orders,
         (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED') AS portions_sold,
         (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_revenue_cents,
         (SELECT COUNT(*) FROM business_branches WHERE business_id = $1 AND is_active = TRUE) AS branches_count,
         (SELECT COUNT(*) FROM business_verification_documents WHERE business_id = $1 AND status = 'VERIFIED') AS verified_docs_count`,
      [biz.id],
    );

    const [upcomingRes, recentRes, alertsRes, topListingsRes] = await Promise.all([
      queryDb<{
        id: string; order_number: string; customer_name: string; status: string;
        subtotal_cents: string; pickup_start_at: string; pickup_end_at: string;
        item_summary: string | null; total_units: string;
      }>(
        `SELECT o.id, o.order_number, u.full_name AS customer_name, o.status, o.subtotal_cents,
                o.pickup_start_at, o.pickup_end_at,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o JOIN users u ON u.id = o.customer_user_id
         WHERE o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE
           AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND o.pickup_end_at > NOW()
         ORDER BY o.pickup_end_at ASC LIMIT 6`,
        [biz.id],
      ),
      queryDb<{
        id: string; order_number: string; customer_name: string; status: string;
        subtotal_cents: string; created_at: string; item_summary: string | null; total_units: string;
      }>(
        `SELECT o.id, o.order_number, u.full_name AS customer_name, o.status, o.subtotal_cents, o.created_at,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o JOIN users u ON u.id = o.customer_user_id
         WHERE o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE
         ORDER BY o.created_at DESC LIMIT 6`,
        [biz.id],
      ),
      queryDb<{
        id: string; title: string; remaining_quantity: number; total_quantity: number;
        pickup_end_at: string; surplus_price_cents: string;
      }>(
        `SELECT id, title, remaining_quantity, total_quantity, pickup_end_at, surplus_price_cents
         FROM food_listings
         WHERE business_id = $1
           AND COALESCE(is_demo, FALSE) = TRUE
           AND status = 'ACTIVE'
           AND remaining_quantity > 0
           AND pickup_end_at > NOW()
           AND (pickup_end_at <= NOW() + INTERVAL '2 hours' OR remaining_quantity <= 3)
         ORDER BY pickup_end_at ASC, remaining_quantity ASC
         LIMIT 8`,
        [biz.id],
      ),
      queryDb<{
        id: string; title: string; category: string; status: string;
        remaining_quantity: number; total_quantity: number; surplus_price_cents: string;
        units_sold: string; revenue_cents: string;
      }>(
        `SELECT fl.id, fl.title, fl.category, fl.status, fl.remaining_quantity, fl.total_quantity,
                fl.surplus_price_cents,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.quantity ELSE 0 END), 0) AS units_sold,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.line_total_cents ELSE 0 END), 0) AS revenue_cents
         FROM food_listings fl
         LEFT JOIN order_items oi ON oi.listing_id = fl.id
         LEFT JOIN orders o ON o.id = oi.order_id AND COALESCE(o.is_demo, FALSE) = TRUE
         WHERE fl.business_id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE
         GROUP BY fl.id
         ORDER BY units_sold DESC, fl.created_at DESC
         LIMIT 5`,
        [biz.id],
      ),
    ]);

    const s = statsRes.rows[0] || {};
    const nowMs = Date.now();
    const expiringListings = alertsRes.rows
      .filter((r) => new Date(r.pickup_end_at).getTime() - nowMs <= 2 * 60 * 60 * 1000)
      .map((r) => ({
        id: r.id, title: r.title, remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity, pickupEndAt: r.pickup_end_at, surplusPriceCents: Number(r.surplus_price_cents),
      }));
    const lowStockListings = alertsRes.rows
      .filter((r) => r.remaining_quantity <= 3)
      .map((r) => ({
        id: r.id, title: r.title, remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity, pickupEndAt: r.pickup_end_at, surplusPriceCents: Number(r.surplus_price_cents),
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
        totalListings: Number(s.total_listings || 0),
        activeListings: Number(s.active_listings || 0),
        pausedListings: Number(s.paused_listings || 0),
        soldOutListings: Number(s.sold_out_listings || 0),
        archivedListings: Number(s.archived_listings || 0),
        remainingStock: Number(s.remaining_stock || 0),
        totalReservations: Number(s.total_orders || 0),
        openReservations: Number(s.open_orders || 0),
        completedPickups: Number(s.completed_pickups || 0),
        cancelledReservations: Number(s.cancelled_orders || 0),
        portionsSold: Number(s.portions_sold || 0),
        completedRevenueCents: Number(s.completed_revenue_cents || 0),
        branchesCount: Number(s.branches_count || 0),
        verifiedDocsCount: Number(s.verified_docs_count || 0),
        expiringSoonCount: expiringListings.length,
        lowStockCount: lowStockListings.length,
      },
      alerts: {
        expiringListings,
        lowStockListings,
      },
      topListings: topListingsRes.rows.map((r) => ({
        id: r.id, title: r.title, category: r.category, status: r.status,
        remainingQuantity: r.remaining_quantity, totalQuantity: r.total_quantity,
        surplusPriceCents: Number(r.surplus_price_cents),
        unitsSold: Number(r.units_sold || 0), revenueCents: Number(r.revenue_cents || 0),
      })),
      upcomingPickups: upcomingRes.rows.map((r) => ({
        id: r.id, orderNumber: r.order_number, listingTitle: r.item_summary || 'Surplus Order',
        customerName: r.customer_name, status: r.status, quantity: Number(r.total_units || 1),
        totalPriceCents: Number(r.subtotal_cents), pickupStartAt: r.pickup_start_at, pickupEndAt: r.pickup_end_at,
      })),
      recentActivity: recentRes.rows.map((r) => ({
        id: r.id, orderNumber: r.order_number, listingTitle: r.item_summary || 'Surplus Order',
        customerName: r.customer_name, quantity: Number(r.total_units || 1),
        totalPriceCents: Number(r.subtotal_cents), status: r.status, reservedAt: r.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetBusinessProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    res.status(200).json({
      business: {
        id: biz.id, businessName: biz.business_name, displayName: biz.display_name, category: biz.category,
        description: biz.description, contactPhone: biz.contact_phone, fssaiLicenseNumber: biz.fssai_license_number,
        streetAddress: biz.street_address, pickupStreetAddress: biz.pickup_street_address || biz.street_address,
        neighborhood: biz.neighborhood, area: biz.area || biz.neighborhood, city: biz.city, district: biz.district,
        state: biz.state, country: biz.country, landmark: biz.landmark, postalCode: biz.postal_code,
        latitude: biz.pickup_latitude ?? biz.latitude, longitude: biz.pickup_longitude ?? biz.longitude,
        pickupInstructions: biz.pickup_instructions, googlePlaceId: biz.google_place_id,
        verificationStatus: biz.verification_status, approvalStatus: biz.approval_status,
        rejectionReason: biz.rejection_reason, isSuspended: biz.is_suspended, suspensionReason: biz.suspension_reason,
        isDemo: true, locationVerificationStatus: biz.location_verification_status || 'UNVERIFIED',
        geocodeSource: biz.geocode_source || null, formattedAddress: biz.formatted_address || null,
        createdAt: biz.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateBusinessProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const body = req.body || {};
    const businessName = optionalTrimmedString(body.businessName, 160);
    const displayName = optionalTrimmedString(body.displayName, 160);
    const category = optionalTrimmedString(body.category, 80);
    const description = optionalTrimmedString(body.description, 600);
    const contactPhone = optionalTrimmedString(body.contactPhone, 32);
    const fssaiLicenseNumber = optionalTrimmedString(body.fssaiLicenseNumber, 14);
    const streetAddress = optionalTrimmedString(body.streetAddress, 240);
    const pickupStreetAddress = optionalTrimmedString(body.pickupStreetAddress, 240) || streetAddress;
    const area = optionalTrimmedString(body.area || body.neighborhood, 120);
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

    if (!businessName || businessName.length < 2) throw new ApiError(400, 'Business name must be at least 2 characters.', 'INVALID_BUSINESS_NAME');
    if (!category || !streetAddress || !area || !city) throw new ApiError(400, 'Category, street address, area/neighbourhood, and city are required.', 'INVALID_INPUT');
    if (!isValidFssaiNumber(fssaiLicenseNumber)) throw new ApiError(400, 'FSSAI number must be 14 digits when provided.', 'INVALID_FSSAI');

    const upd = await queryDb<Record<string, unknown>>(
      `UPDATE businesses
       SET business_name = $1, display_name = $2, category = $3, description = $4, contact_phone = $5,
           fssai_license_number = $6, street_address = $7, pickup_street_address = $8, neighborhood = $9,
           area = $10, city = $11, district = $12, state = $13, country = $14, landmark = $15,
           postal_code = $16, latitude = $17, longitude = $18, pickup_latitude = $17, pickup_longitude = $18,
           pickup_instructions = $19, google_place_id = $20
       WHERE id = $21 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, business_name, display_name, category, description, contact_phone, fssai_license_number,
                 street_address, pickup_street_address, neighborhood, area, city, district, state, country,
                 landmark, postal_code, latitude, longitude, pickup_instructions, google_place_id, approval_status, is_suspended`,
      [businessName, displayName, category, description, contactPhone, fssaiLicenseNumber, streetAddress,
       pickupStreetAddress, area, area, city, district, state, country, landmark, postalCode, latitude, longitude,
       pickupInstructions, googlePlaceId, biz.id],
    );
    const row = upd.rows[0] as Record<string, unknown>;
    res.status(200).json({
      business: {
        id: row.id, businessName: row.business_name, displayName: row.display_name, category: row.category,
        description: row.description, contactPhone: row.contact_phone, fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address, pickupStreetAddress: row.pickup_street_address,
        neighborhood: row.neighborhood, area: row.area, city: row.city, district: row.district,
        state: row.state, country: row.country, landmark: row.landmark, postalCode: row.postal_code,
        latitude: row.latitude, longitude: row.longitude, pickupInstructions: row.pickup_instructions,
        googlePlaceId: row.google_place_id, approvalStatus: row.approval_status, isSuspended: row.is_suspended,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoConfirmBusinessPickupPin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const body = req.body || {};
    if (!isValidCoordinates(body.latitude, body.longitude)) {
      throw new ApiError(400, 'Valid latitude and longitude coordinates are required to confirm pin.', 'INVALID_COORDINATES');
    }
    const lat = Number(Number(body.latitude).toFixed(6));
    const lng = Number(Number(body.longitude).toFixed(6));
    const pickupStreetAddress = optionalTrimmedString(body.pickupStreetAddress, 240) || biz.pickup_street_address || biz.street_address;
    const formattedAddress = optionalTrimmedString(body.formattedAddress, 280) || pickupStreetAddress;
    const landmark = optionalTrimmedString(body.landmark, 160) ?? biz.landmark;
    const googlePlaceId = optionalTrimmedString(body.googlePlaceId, 120) ?? biz.google_place_id;

    const upd = await queryDb<Record<string, unknown>>(
      `UPDATE businesses
       SET latitude = $1, longitude = $2, pickup_latitude = $1, pickup_longitude = $2,
           pickup_street_address = $3, formatted_address = $4, landmark = $5, google_place_id = $6,
           location_verification_status = 'OWNER_PIN_CONFIRMED', geocode_source = 'OWNER_CONFIRMED_PIN'
       WHERE id = $7 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, latitude, longitude, pickup_latitude, pickup_longitude, pickup_street_address,
                 formatted_address, landmark, google_place_id, location_verification_status, geocode_source`,
      [lat, lng, pickupStreetAddress, formattedAddress, landmark, googlePlaceId, biz.id],
    );
    const u = upd.rows[0];
    res.status(200).json({
      business: {
        id: u.id, latitude: Number(u.pickup_latitude ?? u.latitude), longitude: Number(u.pickup_longitude ?? u.longitude),
        pickupStreetAddress: u.pickup_street_address, formattedAddress: u.formatted_address, landmark: u.landmark,
        googlePlaceId: u.google_place_id, locationVerificationStatus: u.location_verification_status, geocodeSource: u.geocode_source,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoListBusinessBranches(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const rows = await queryDb<Record<string, unknown>>(
      `SELECT * FROM business_branches WHERE business_id = $1 ORDER BY is_primary DESC, created_at ASC`,
      [biz.id],
    );
    res.status(200).json({
      items: rows.rows.map((r) => ({
        id: r.id, branchName: r.branch_name, contactPhone: r.contact_phone, streetAddress: r.street_address,
        area: r.area, city: r.city, district: r.district, state: r.state, country: r.country,
        postalCode: r.postal_code, landmark: r.landmark, latitude: r.latitude, longitude: r.longitude,
        operatingHours: r.operating_hours, pickupInstructions: r.pickup_instructions,
        googlePlaceId: r.google_place_id, isPrimary: r.is_primary, isActive: r.is_active, createdAt: r.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoCreateBusinessBranch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const b = req.body || {};
    const branchName = optionalTrimmedString(b.branchName, 140);
    const streetAddress = optionalTrimmedString(b.streetAddress, 240);
    const area = optionalTrimmedString(b.area, 120);
    const city = optionalTrimmedString(b.city, 120);
    if (!branchName || !streetAddress || !area || !city) {
      throw new ApiError(400, 'Branch name, street address, area, and city are required.', 'INVALID_BRANCH');
    }
    let latitude: number | null = null;
    let longitude: number | null = null;
    if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') {
      if (!isValidCoordinates(b.latitude, b.longitude)) throw new ApiError(400, 'Invalid coordinates.', 'INVALID_COORDINATES');
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const isPrimary = Boolean(b.isPrimary);
    const branch = await withTransaction(async (client) => {
      if (isPrimary) await client.query(`UPDATE business_branches SET is_primary = FALSE WHERE business_id = $1`, [biz.id]);
      const ins = await client.query<{id: string}>(
        `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city, district, state,
           country, postal_code, landmark, latitude, longitude, operating_hours, pickup_instructions, google_place_id, is_primary
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [
          biz.id, branchName, optionalTrimmedString(b.contactPhone, 32), streetAddress, area, city,
          optionalTrimmedString(b.district, 120), optionalTrimmedString(b.state, 120),
          optionalTrimmedString(b.country, 80) || 'India', optionalTrimmedString(b.postalCode, 24),
          optionalTrimmedString(b.landmark, 160), latitude, longitude,
          optionalTrimmedString(b.operatingHours, 160), optionalTrimmedString(b.pickupInstructions, 300),
          optionalTrimmedString(b.googlePlaceId, 120), isPrimary,
        ],
      );
      return {id: ins.rows[0].id, branchName};
    });
    res.status(201).json({branch});
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateBusinessBranch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const branchId = req.params.id;
    if (!isValidUuid(branchId)) throw new ApiError(400, 'Invalid branch ID.', 'INVALID_ID');
    const b = req.body || {};
    const branchName = optionalTrimmedString(b.branchName, 140);
    const streetAddress = optionalTrimmedString(b.streetAddress, 240);
    const area = optionalTrimmedString(b.area, 120);
    const city = optionalTrimmedString(b.city, 120);
    if (!branchName || !streetAddress || !area || !city) {
      throw new ApiError(400, 'Branch name, street address, area, and city are required.', 'INVALID_BRANCH');
    }
    let latitude: number | null = null;
    let longitude: number | null = null;
    if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') {
      if (!isValidCoordinates(b.latitude, b.longitude)) throw new ApiError(400, 'Invalid coordinates.', 'INVALID_COORDINATES');
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const isPrimary = Boolean(b.isPrimary);
    await withTransaction(async (client) => {
      if (isPrimary) await client.query(`UPDATE business_branches SET is_primary = FALSE WHERE business_id = $1`, [biz.id]);
      const upd = await client.query(
        `UPDATE business_branches
         SET branch_name=$1, contact_phone=$2, street_address=$3, area=$4, city=$5, district=$6, state=$7,
             country=$8, postal_code=$9, landmark=$10, latitude=$11, longitude=$12, operating_hours=$13,
             pickup_instructions=$14, google_place_id=$15, is_primary=$16, is_active=$17
         WHERE id = $18 AND business_id = $19`,
        [
          branchName, optionalTrimmedString(b.contactPhone, 32), streetAddress, area, city,
          optionalTrimmedString(b.district, 120), optionalTrimmedString(b.state, 120),
          optionalTrimmedString(b.country, 80) || 'India', optionalTrimmedString(b.postalCode, 24),
          optionalTrimmedString(b.landmark, 160), latitude, longitude,
          optionalTrimmedString(b.operatingHours, 160), optionalTrimmedString(b.pickupInstructions, 300),
          optionalTrimmedString(b.googlePlaceId, 120), isPrimary, b.isActive !== false, branchId, biz.id,
        ],
      );
      if ((upd.rowCount || 0) === 0) throw new ApiError(404, 'Branch not found.', 'BRANCH_NOT_FOUND');
    });
    res.status(200).json({updated: true, id: branchId});
  } catch (err) {
    next(err);
  }
}

export async function demoDeleteBusinessBranch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const branchId = req.params.id;
    if (!isValidUuid(branchId)) throw new ApiError(400, 'Invalid branch ID.', 'INVALID_ID');
    const del = await queryDb(`DELETE FROM business_branches WHERE id = $1 AND business_id = $2`, [branchId, biz.id]);
    if ((del.rowCount || 0) === 0) throw new ApiError(404, 'Branch not found.', 'BRANCH_NOT_FOUND');
    res.status(200).json({deleted: true, id: branchId});
  } catch (err) {
    next(err);
  }
}

export async function demoListBusinessVerificationDocs(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const docs = await queryDb<Record<string, unknown>>(
      `SELECT id, document_type, document_number, original_filename, mime_type, file_size_bytes, status, review_notes, reviewed_at, expires_at, created_at
       FROM business_verification_documents WHERE business_id = $1 ORDER BY created_at DESC`,
      [biz.id],
    );
    res.status(200).json({
      items: docs.rows.map((d) => ({
        id: d.id, documentType: d.document_type, documentNumber: d.document_number,
        originalFilename: d.original_filename, mimeType: d.mime_type, fileSizeBytes: d.file_size_bytes,
        status: d.status, reviewNotes: d.review_notes, reviewedAt: d.reviewed_at,
        expiresAt: d.expires_at, createdAt: d.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoUploadBusinessVerificationDoc(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const body = req.body || {};
    const docType = typeof body.documentType === 'string' ? body.documentType.trim().toUpperCase() : '';
    const documentNumber = optionalTrimmedString(body.documentNumber, 120);
    const originalFilename = optionalTrimmedString(body.originalFilename, 140) || 'document';
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const expiresAt = body.expiresAt ? String(body.expiresAt) : null;

    if (!isValidDocType(docType)) throw new ApiError(400, 'Please choose a valid verification document type.', 'INVALID_DOC_TYPE');
    if (expiresAt && !isValidIsoDate(expiresAt)) throw new ApiError(400, 'Invalid document expiry date.', 'INVALID_EXPIRY_DATE');
    if (!dataUrl) throw new ApiError(400, 'Please attach a PDF, JPEG, PNG, or WebP document file.', 'MISSING_FILE');

    const stored = storePrivateVerificationDocument({businessId: biz.id, dataUrl, originalFilename});
    const inserted = await withTransaction(async (client) => {
      const ins = await client.query<{id: string; status: string; created_at: string}>(
        `INSERT INTO business_verification_documents (
           business_id, document_type, document_number, storage_key, original_filename, mime_type, file_size_bytes, status, expires_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'UPLOADED',$8) RETURNING id, status, created_at`,
        [biz.id, docType, documentNumber, stored.storageKey, stored.originalFilename, stored.mimeType, stored.fileSizeBytes, expiresAt ? new Date(expiresAt).toISOString() : null],
      );
      await client.query(
        `UPDATE businesses SET verification_status = CASE WHEN verification_status = 'VERIFIED' THEN 'VERIFIED' ELSE 'DOCUMENTS_SUBMITTED' END WHERE id = $1`,
        [biz.id],
      );
      return ins.rows[0];
    });

    await dispatchAdminNotifications({
      eventType: 'DOC_UPLOADED',
      title: `Demo verification doc uploaded by ${biz.display_name || biz.business_name}`,
      body: `${docType.replace(/_/g, ' ')} was uploaded in the demo sandbox.`,
      linkPath: '/admin/businesses',
      entityType: 'business',
      entityId: biz.id,
      dedupKey: `demo_admin_doc_${inserted.id}`,
      preferenceCategory: 'approvalUpdates',
      isDemo: true,
    });

    res.status(201).json({
      document: {
        id: inserted.id, documentType: docType, documentNumber,
        originalFilename: stored.originalFilename, mimeType: stored.mimeType,
        fileSizeBytes: stored.fileSizeBytes, status: inserted.status, createdAt: inserted.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoStreamBusinessVerificationDoc(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const docId = req.params.id;
    if (!isValidUuid(docId)) throw new ApiError(400, 'Invalid document ID.', 'INVALID_ID');
    const docRes = await queryDb<{business_id: string; storage_key: string; original_filename: string; mime_type: string}>(
      `SELECT business_id, storage_key, original_filename, mime_type FROM business_verification_documents WHERE id = $1 LIMIT 1`,
      [docId],
    );
    if (docRes.rows.length === 0) throw new ApiError(404, 'Verification document not found.', 'DOC_NOT_FOUND');
    const doc = docRes.rows[0];
    if (doc.business_id !== biz.id) throw new ApiError(403, 'Forbidden.', 'FORBIDDEN');
    const filePath = resolvePrivateDocumentPath(doc.storage_key);
    res.setHeader('Content-Type', doc.mime_type);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${sanitizeOriginalFilename(doc.original_filename)}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath);
  } catch (err) {
    next(err);
  }
}

export async function demoDeleteBusinessVerificationDoc(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const docId = req.params.id;
    if (!isValidUuid(docId)) throw new ApiError(400, 'Invalid document ID.', 'INVALID_ID');
    const docRes = await queryDb<{id: string; storage_key: string; status: string}>(
      `SELECT id, storage_key, status FROM business_verification_documents WHERE id = $1 AND business_id = $2 LIMIT 1`,
      [docId, biz.id],
    );
    if (docRes.rows.length === 0) throw new ApiError(404, 'Verification document not found.', 'DOC_NOT_FOUND');
    if (docRes.rows[0].status === 'VERIFIED') throw new ApiError(409, 'Verified documents cannot be deleted.', 'CANNOT_DELETE_VERIFIED_DOC');
    await queryDb(`DELETE FROM business_verification_documents WHERE id = $1 AND business_id = $2`, [docId, biz.id]);
    try {
      const p = resolvePrivateDocumentPath(docRes.rows[0].storage_key);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch { /* ignore */ }
    res.status(200).json({deleted: true, id: docId});
  } catch (err) {
    next(err);
  }
}

export async function demoListBusinessListings(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;

    const conditions = ['fl.business_id = $1', 'COALESCE(fl.is_demo, FALSE) = TRUE'];
    const params: unknown[] = [biz.id];
    if (['ACTIVE', 'DRAFT', 'PAUSED', 'SOLD_OUT', 'ARCHIVED', 'MODERATED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`fl.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(fl.title ILIKE $${idx} OR fl.category ILIKE $${idx} OR COALESCE(fl.sku, '') ILIKE $${idx} OR fl.description ILIKE $${idx})`);
    }
    const whereClause = conditions.join(' AND ');
    const countRes = await queryDb<{total: string}>(`SELECT COUNT(*) AS total FROM food_listings fl WHERE ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT fl.*, bb.branch_name,
              (SELECT COUNT(DISTINCT o.id) FROM order_items oi JOIN orders o ON o.id = oi.order_id
               WHERE oi.listing_id = fl.id AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_order_count
       FROM food_listings fl
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE ${whereClause}
       ORDER BY fl.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    const listingIds = rowsRes.rows.map((r) => String(r.id));
    const variantsMap = new Map<string, unknown[]>();
    if (listingIds.length > 0) {
      const varRes = await queryDb<Record<string, unknown>>(
        `SELECT id, listing_id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default
         FROM product_variants WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE ORDER BY is_default DESC, created_at ASC`,
        [listingIds],
      );
      for (const v of varRes.rows) {
        const lid = String(v.listing_id);
        const arr = variantsMap.get(lid) || [];
        arr.push({
          id: v.id, variantLabel: v.variant_label, unitSize: v.unit_size, sku: v.sku,
          originalPriceCents: Number(v.original_price_cents), surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity, remainingQuantity: v.remaining_quantity, isDefault: v.is_default,
        });
        variantsMap.set(lid, arr);
      }
    }

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id, title: row.title, category: row.category, categoryId: row.category_id, subcategoryId: row.subcategory_id,
        branchId: row.branch_id, branchName: row.branch_name, sku: row.sku, unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size, dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions, isFeatured: row.is_featured, description: row.description,
        ingredients: row.ingredients, allergens: row.allergens, handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at, useByAt: row.use_by_at, imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents), surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity, remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at, pickupEndAt: row.pickup_end_at, status: row.status,
        moderationNote: row.moderation_note, activeReservations: Number(row.open_order_count || 0),
        variants: variantsMap.get(String(row.id)) || [], createdAt: row.created_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetBusinessListingDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    await expireOverdueReservations();
    const rowRes = await queryDb<Record<string, unknown>>(
      `SELECT * FROM food_listings WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`,
      [listingId, biz.id],
    );
    if (rowRes.rows.length === 0) throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
    const row = rowRes.rows[0];
    const [varRes, recentRes] = await Promise.all([
      queryDb<Record<string, unknown>>(
        `SELECT id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default
         FROM product_variants WHERE listing_id = $1 AND is_active = TRUE ORDER BY is_default DESC, created_at ASC`,
        [listingId],
      ),
      queryDb<Record<string, unknown>>(
        `SELECT o.id, o.order_number, u.full_name AS customer_name, oi.quantity, oi.line_total_cents AS total_price_cents, o.status, o.created_at AS reserved_at
         FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN users u ON u.id = o.customer_user_id
         WHERE oi.listing_id = $1 AND o.business_id = $2 AND COALESCE(o.is_demo, FALSE) = TRUE
         ORDER BY o.created_at DESC LIMIT 15`,
        [listingId, biz.id],
      ),
    ]);
    res.status(200).json({
      listing: {
        id: row.id, title: row.title, category: row.category, categoryId: row.category_id, subcategoryId: row.subcategory_id,
        branchId: row.branch_id, sku: row.sku, unitOfMeasure: row.unit_of_measure, unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions, isFeatured: row.is_featured, description: row.description,
        ingredients: row.ingredients, allergens: row.allergens, handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at, useByAt: row.use_by_at, imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents), surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity, remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at, pickupEndAt: row.pickup_end_at, status: row.status,
        moderationNote: row.moderation_note, createdAt: row.created_at,
        variants: varRes.rows.map((v) => ({
          id: v.id, variantLabel: v.variant_label, unitSize: v.unit_size, sku: v.sku,
          originalPriceCents: Number(v.original_price_cents), surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity, remainingQuantity: v.remaining_quantity, isDefault: v.is_default,
        })),
      },
      reservations: recentRes.rows.map((r) => ({
        id: r.id, orderNumber: r.order_number, customerName: r.customer_name,
        quantity: r.quantity, totalPriceCents: Number(r.total_price_cents), status: r.status, reservedAt: r.reserved_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoCreateBusinessListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const body = req.body || {};
    const requestedStatus = typeof body.status === 'string' && body.status.toUpperCase() === 'DRAFT' ? 'DRAFT' : 'ACTIVE';
    if (requestedStatus === 'ACTIVE') assertCanOperate(biz);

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

    if (!title || title.length < 2) throw new ApiError(400, 'Food title must be at least 2 characters.', 'INVALID_TITLE');
    if (categoryId && !category) {
      const catsState = await getSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []});
      const matched = catsState.categories.find((c) => c.id === categoryId);
      if (matched) category = matched.name;
    }
    if (!category || !description) throw new ApiError(400, 'Category and description are required.', 'INVALID_INPUT');
    if (!originalPriceCents || !surplusPriceCents || surplusPriceCents > originalPriceCents) {
      throw new ApiError(400, 'Surplus price must be greater than zero and not exceed the original price.', 'INVALID_PRICE');
    }
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 500) {
      throw new ApiError(400, 'Total quantity must be between 1 and 500.', 'INVALID_QUANTITY');
    }
    if (!isValidIsoDate(body.pickupStartAt) || !isValidIsoDate(body.pickupEndAt)) {
      throw new ApiError(400, 'Valid pickup start and end times are required.', 'INVALID_PICKUP_WINDOW');
    }
    const startMs = Date.parse(body.pickupStartAt);
    const endMs = Date.parse(body.pickupEndAt);
    if (endMs <= startMs || endMs <= Date.now()) {
      throw new ApiError(400, 'Pickup end time must be after pickup start time and in the future.', 'INVALID_PICKUP_WINDOW');
    }
    const preparedAt = body.preparedAt || null;
    const useByAt = body.useByAt || null;
    if (preparedAt !== null && !isValidIsoDate(preparedAt)) throw new ApiError(400, 'Invalid preparedAt.', 'INVALID_PREPARED_TIME');
    if (useByAt !== null && !isValidIsoDate(useByAt)) throw new ApiError(400, 'Invalid useByAt.', 'INVALID_USE_BY_TIME');
    if (!isValidImageUrl(imageUrl)) throw new ApiError(400, 'Image URL must use http(s), /src/assets/, or /uploads/.', 'INVALID_IMAGE_URL');

    const created = await withTransaction(async (client) => {
      const ins = await client.query<{id: string; status: string; created_at: string}>(
        `INSERT INTO food_listings (
           business_id, title, category, category_id, subcategory_id, branch_id, sku,
           unit_of_measure, unit_size, dietary_labels, storage_instructions, is_featured,
           description, ingredients, allergens, handling_notes, prepared_at, use_by_at,
           image_url, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity,
           pickup_start_at, pickup_end_at, status, is_demo
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::bigint,$21::bigint,$22,$22,$23,$24,$25,TRUE
         ) RETURNING id, status, created_at`,
        [
          biz.id, title, category, categoryId, subcategoryId, branchId, sku, unitOfMeasure, unitSize,
          dietaryLabels, storageInstructions, isFeatured, description, ingredients, allergens, handlingNotes,
          preparedAt ? new Date(preparedAt).toISOString() : null, useByAt ? new Date(useByAt).toISOString() : null,
          imageUrl, originalPriceCents!.toString(), surplusPriceCents!.toString(), totalQuantity,
          new Date(startMs).toISOString(), new Date(endMs).toISOString(), requestedStatus,
        ],
      );
      if (variants) {
        for (const v of variants) {
          await client.query(
            `INSERT INTO product_variants (listing_id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default)
             VALUES ($1,$2,$3,$4,$5::bigint,$6::bigint,$7,$8,$9)`,
            [ins.rows[0].id, v.variantLabel, v.unitSize, v.sku, v.originalPriceCents.toString(), v.surplusPriceCents.toString(), v.totalQuantity, v.remainingQuantity, v.isDefault],
          );
        }
      }
      return ins.rows[0];
    });

    if (created.status === 'ACTIVE') {
      void notifyFollowersOfNewListing({
        businessId: biz.id,
        businessName: biz.display_name || biz.business_name,
        listingId: created.id,
        listingTitle: title,
        surplusPriceCents: surplusPriceCents!,
        isDemo: true,
      });
    }

    res.status(201).json({listing: {id: created.id, title, status: created.status, createdAt: created.created_at}});
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateBusinessListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    const body = req.body || {};

    const updated = await withTransaction(async (client) => {
      const existingRes = await client.query<{
        id: string; business_id: string; total_quantity: number; remaining_quantity: number; status: string;
        pickup_start_at: string; pickup_end_at: string; prepared_at: string | null; use_by_at: string | null;
        category_id: string | null; subcategory_id: string | null; branch_id: string | null;
      }>(
        `SELECT id, business_id, total_quantity, remaining_quantity, status, pickup_start_at, pickup_end_at,
                prepared_at, use_by_at, category_id, subcategory_id, branch_id
         FROM food_listings WHERE id = $1 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [listingId],
      );
      if (existingRes.rows.length === 0) throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
      const current = existingRes.rows[0];
      if (current.business_id !== biz.id) throw new ApiError(403, 'Forbidden.', 'FORBIDDEN');
      if (current.status === 'MODERATED') throw new ApiError(403, 'Moderated listings cannot be edited.', 'LISTING_MODERATED');

      const title = optionalTrimmedString(body.title, 160);
      const category = optionalTrimmedString(body.category, 80);
      const description = optionalTrimmedString(body.description, 1000);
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
      if (!title || !category || !description) throw new ApiError(400, 'Title, category, and description are required.', 'INVALID_INPUT');
      if (!originalPriceCents || !surplusPriceCents || surplusPriceCents > originalPriceCents) throw new ApiError(400, 'Invalid prices.', 'INVALID_PRICE');
      if (!Number.isInteger(nextRemaining) || nextRemaining < 0 || nextRemaining > 500) throw new ApiError(400, 'Invalid quantity.', 'INVALID_QUANTITY');

      const pickupStartAt = body.pickupStartAt || current.pickup_start_at;
      const pickupEndAt = body.pickupEndAt || current.pickup_end_at;
      const startMs = Date.parse(pickupStartAt);
      const endMs = Date.parse(pickupEndAt);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new ApiError(400, 'Invalid pickup window.', 'INVALID_PICKUP_WINDOW');

      const imageUrl = optionalTrimmedString(body.imageUrl, 500);
      if (!isValidImageUrl(imageUrl)) throw new ApiError(400, 'Invalid image URL.', 'INVALID_IMAGE_URL');

      const reservedSoFar = Math.max(0, current.total_quantity - current.remaining_quantity);
      const nextTotal = Math.max(current.total_quantity, reservedSoFar + nextRemaining);
      const republish = Boolean(body.republish);
      const saveAsDraft = typeof body.status === 'string' && body.status.toUpperCase() === 'DRAFT';

      let nextStatus = current.status;
      if (saveAsDraft && current.status === 'DRAFT') {
        nextStatus = 'DRAFT';
      } else if ((current.status !== 'ARCHIVED' && current.status !== 'PAUSED' && current.status !== 'DRAFT') || republish) {
        if (republish && endMs <= Date.now()) throw new ApiError(400, 'Pickup end must be in the future.', 'INVALID_PICKUP_WINDOW');
        if (nextRemaining === 0) nextStatus = 'SOLD_OUT';
        else {
          assertCanOperate(biz);
          nextStatus = 'ACTIVE';
        }
      }

      const preparedAt = body.preparedAt !== undefined ? body.preparedAt || null : current.prepared_at;
      const useByAt = body.useByAt !== undefined ? body.useByAt || null : current.use_by_at;
      await client.query(
        `UPDATE food_listings
         SET title=$1, category=$2, category_id=$3, subcategory_id=$4, branch_id=$5, sku=$6,
             unit_of_measure=$7, unit_size=$8, dietary_labels=$9, storage_instructions=$10, is_featured=$11,
             description=$12, ingredients=$13, allergens=$14, handling_notes=$15, prepared_at=$16, use_by_at=$17,
             image_url=$18, original_price_cents=$19::bigint, surplus_price_cents=$20::bigint,
             total_quantity=$21, remaining_quantity=$22, pickup_start_at=$23, pickup_end_at=$24, status=$25
         WHERE id=$26`,
        [
          title, category,
          body.categoryId !== undefined ? (isValidUuid(body.categoryId) ? body.categoryId : null) : current.category_id,
          body.subcategoryId !== undefined ? (isValidUuid(body.subcategoryId) ? body.subcategoryId : null) : current.subcategory_id,
          body.branchId !== undefined ? (isValidUuid(body.branchId) ? body.branchId : null) : current.branch_id,
          optionalTrimmedString(body.sku, 60), optionalTrimmedString(body.unitOfMeasure, 30) || 'parcel',
          optionalTrimmedString(body.unitSize, 40), sanitizeDietaryLabels(body.dietaryLabels),
          optionalTrimmedString(body.storageInstructions, 300), Boolean(body.isFeatured), description,
          optionalTrimmedString(body.ingredients, 600), optionalTrimmedString(body.allergens, 300) || 'None declared',
          optionalTrimmedString(body.handlingNotes, 400),
          preparedAt ? new Date(preparedAt).toISOString() : null, useByAt ? new Date(useByAt).toISOString() : null,
          imageUrl, originalPriceCents!.toString(), surplusPriceCents!.toString(), nextTotal, nextRemaining,
          new Date(startMs).toISOString(), new Date(endMs).toISOString(), nextStatus, listingId,
        ],
      );

      if (body.variants !== undefined) {
        await client.query(`UPDATE product_variants SET is_active = FALSE WHERE listing_id = $1`, [listingId]);
        if (variants) {
          for (const v of variants) {
            if (v.id) {
              await client.query(
                `UPDATE product_variants SET variant_label=$1, unit_size=$2, sku=$3, original_price_cents=$4::bigint, surplus_price_cents=$5::bigint, total_quantity=$6, remaining_quantity=$7, is_default=$8, is_active=TRUE WHERE id=$9 AND listing_id=$10`,
                [v.variantLabel, v.unitSize, v.sku, v.originalPriceCents.toString(), v.surplusPriceCents.toString(), v.totalQuantity, v.remainingQuantity, v.isDefault, v.id, listingId],
              );
            } else {
              await client.query(
                `INSERT INTO product_variants (listing_id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default, is_active) VALUES ($1,$2,$3,$4,$5::bigint,$6::bigint,$7,$8,$9,TRUE)`,
                [listingId, v.variantLabel, v.unitSize, v.sku, v.originalPriceCents.toString(), v.surplusPriceCents.toString(), v.totalQuantity, v.remainingQuantity, v.isDefault],
              );
            }
          }
        }
      }
      return {id: listingId, status: nextStatus, remainingQuantity: nextRemaining};
    });

    res.status(200).json({listing: updated});
  } catch (err) {
    next(err);
  }
}

export async function demoArchiveBusinessListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    const upd = await queryDb<{id: string; status: string}>(
      `UPDATE food_listings SET status = 'ARCHIVED' WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE AND status <> 'MODERATED' RETURNING id, status`,
      [listingId, biz.id],
    );
    if (upd.rows.length === 0) throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
    res.status(200).json({listing: upd.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function demoPauseBusinessListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    const upd = await queryDb<{id: string; status: string}>(
      `UPDATE food_listings SET status = 'PAUSED' WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('ACTIVE', 'SOLD_OUT') RETURNING id, status`,
      [listingId, biz.id],
    );
    if (upd.rows.length === 0) throw new ApiError(404, 'Active listing not found.', 'LISTING_NOT_FOUND');
    res.status(200).json({listing: upd.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function demoUnpauseBusinessListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    assertCanOperate(biz);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    const upd = await queryDb<{id: string; status: string; remaining_quantity: number}>(
      `UPDATE food_listings SET status = CASE WHEN remaining_quantity > 0 THEN 'ACTIVE' ELSE 'SOLD_OUT' END
       WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'PAUSED' RETURNING id, status, remaining_quantity`,
      [listingId, biz.id],
    );
    if (upd.rows.length === 0) throw new ApiError(404, 'Paused listing not found.', 'LISTING_NOT_FOUND');
    res.status(200).json({listing: {id: upd.rows[0].id, status: upd.rows[0].status, remainingQuantity: upd.rows[0].remaining_quantity}});
  } catch (err) {
    next(err);
  }
}

export async function demoAdjustBusinessListingStock(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    const deltaRaw = req.body?.delta !== undefined ? Number(req.body.delta) : null;
    const explicitQtyRaw = req.body?.remainingQuantity !== undefined ? Number(req.body.remainingQuantity) : null;
    if ((deltaRaw === null || !Number.isInteger(deltaRaw)) && (explicitQtyRaw === null || !Number.isInteger(explicitQtyRaw))) {
      throw new ApiError(400, 'Provide an integer delta or remainingQuantity.', 'INVALID_QUANTITY');
    }

    const updated = await withTransaction(async (client) => {
      const existing = await client.query<{id: string; business_id: string; total_quantity: number; remaining_quantity: number; status: string; pickup_end_at: string}>(
        `SELECT id, business_id, total_quantity, remaining_quantity, status, pickup_end_at FROM food_listings WHERE id = $1 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [listingId],
      );
      if (existing.rows.length === 0) throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
      const cur = existing.rows[0];
      if (cur.business_id !== biz.id) throw new ApiError(403, 'Forbidden.', 'FORBIDDEN');
      if (cur.status === 'MODERATED' || cur.status === 'ARCHIVED') throw new ApiError(409, 'Cannot adjust stock on this listing.', 'INVALID_STATUS');

      const nextRemaining = Math.max(0, Math.min(500, explicitQtyRaw !== null ? explicitQtyRaw : cur.remaining_quantity + (deltaRaw || 0)));
      const reservedSoFar = Math.max(0, cur.total_quantity - cur.remaining_quantity);
      const nextTotal = Math.max(cur.total_quantity, reservedSoFar + nextRemaining);
      let nextStatus = cur.status;
      if (cur.status !== 'PAUSED') {
        if (nextRemaining === 0) nextStatus = 'SOLD_OUT';
        else if (new Date(cur.pickup_end_at).getTime() > Date.now()) {
          assertCanOperate(biz);
          nextStatus = 'ACTIVE';
        }
      }
      await client.query(`UPDATE food_listings SET remaining_quantity = $1, total_quantity = $2, status = $3 WHERE id = $4`, [nextRemaining, nextTotal, nextStatus, cur.id]);
      return {id: cur.id, remainingQuantity: nextRemaining, totalQuantity: nextTotal, status: nextStatus};
    });
    res.status(200).json({listing: updated});
  } catch (err) {
    next(err);
  }
}

export async function demoDuplicateBusinessListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    assertCanOperate(biz);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');

    const cloned = await withTransaction(async (client) => {
      const srcRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM food_listings WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`,
        [listingId, biz.id],
      );
      if (srcRes.rows.length === 0) throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
      const s = srcRes.rows[0];
      const startAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const endAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
      const ins = await client.query<{id: string; title: string; status: string}>(
        `INSERT INTO food_listings (
           business_id, title, category, category_id, subcategory_id, branch_id, sku, unit_of_measure, unit_size,
           dietary_labels, storage_instructions, description, ingredients, allergens, handling_notes, image_url,
           original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, status, is_demo
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::bigint,$18::bigint,$19,$19,$20,$21,'ACTIVE',TRUE) RETURNING id, title, status`,
        [
          biz.id, `${String(s.title)} (Copy)`.slice(0, 160), s.category, s.category_id, s.subcategory_id, s.branch_id,
          s.sku ? `${String(s.sku)}-COPY`.slice(0, 60) : null, s.unit_of_measure, s.unit_size, s.dietary_labels || [],
          s.storage_instructions, s.description, s.ingredients, s.allergens, s.handling_notes, s.image_url,
          s.original_price_cents, s.surplus_price_cents, s.total_quantity, startAt, endAt,
        ],
      );
      return ins.rows[0];
    });
    res.status(201).json({listing: cloned});
  } catch (err) {
    next(err);
  }
}

export async function demoExportBusinessListingsCsv(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT title, category, sku, unit_of_measure, unit_size, original_price_cents, surplus_price_cents,
              total_quantity, remaining_quantity, status, dietary_labels, allergens, pickup_start_at, pickup_end_at, description
       FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE ORDER BY created_at DESC`,
      [biz.id],
    );
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['title','category','sku','unitOfMeasure','unitSize','originalPrice','surplusPrice','totalQuantity','remainingQuantity','status','dietaryLabels','allergens','pickupStartAt','pickupEndAt','description'];
    const lines = [header.join(',')];
    for (const r of rowsRes.rows) {
      lines.push([
        r.title, r.category, r.sku || '', r.unit_of_measure, r.unit_size || '',
        (Number(r.original_price_cents) / 100).toFixed(2), (Number(r.surplus_price_cents) / 100).toFixed(2),
        r.total_quantity, r.remaining_quantity, r.status,
        (Array.isArray(r.dietary_labels) ? r.dietary_labels : []).join('|'),
        r.allergens, r.pickup_start_at, r.pickup_end_at, r.description,
      ].map(esc).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tavlo-demo-catalog.csv"');
    res.status(200).send(lines.join('\n'));
  } catch (err) {
    next(err);
  }
}

async function parseDemoCsvRows(csvText: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    const nxt = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && nxt === '"') { cell += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' && nxt === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i += 1; }
    else if (ch === '\n' || ch === '\r') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  const matrix = rows.filter((r) => r.some((c) => c.trim().length > 0));
  if (matrix.length < 2) throw new ApiError(400, 'CSV must include a header row and at least one product row.', 'EMPTY_CSV');
  if (matrix.length > 101) throw new ApiError(400, 'Bulk import supports up to 100 products per batch.', 'CSV_TOO_LARGE');

  const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  const catsState = await getSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []});
  const catLookup = new Map<string, {id: string; name: string}>();
  for (const c of catsState.categories) {
    if (!c.isActive) continue;
    catLookup.set(c.name.toLowerCase(), {id: c.id, name: c.name});
    catLookup.set(c.slug.toLowerCase(), {id: c.id, name: c.name});
  }
  const pick = (cells: string[], aliases: string[]) => {
    for (const a of aliases) {
      const idx = headers.indexOf(a);
      if (idx !== -1 && cells[idx] !== undefined) return cells[idx].trim();
    }
    return '';
  };
  const defStart = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const defEnd = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();

  return matrix.slice(1).map((cells, i) => {
    const errors: string[] = [];
    const title = optionalTrimmedString(pick(cells, ['title', 'name', 'productname']), 160);
    const rawCat = optionalTrimmedString(pick(cells, ['category', 'categoryname']), 80);
    const matched = rawCat ? catLookup.get(rawCat.toLowerCase()) || null : null;
    const category = matched?.name || rawCat;
    const originalPriceCents = parsePositiveCents(pick(cells, ['originalprice', 'mrp', 'retailprice']));
    const surplusPriceCents = parsePositiveCents(pick(cells, ['surplusprice', 'price', 'sellingprice']));
    const qtyRaw = Number(pick(cells, ['quantity', 'totalquantity', 'stock']));
    const totalQuantity = Number.isInteger(qtyRaw) ? qtyRaw : 0;
    const rawStart = pick(cells, ['pickupstartat', 'pickupstart']);
    const rawEnd = pick(cells, ['pickupendat', 'pickupend']);
    const pickupStartAt = rawStart && isValidIsoDate(rawStart) ? new Date(rawStart).toISOString() : defStart;
    const pickupEndAt = rawEnd && isValidIsoDate(rawEnd) ? new Date(rawEnd).toISOString() : defEnd;

    if (!title || title.length < 2) errors.push('Title must be at least 2 characters.');
    if (!category) errors.push('Category is required.');
    if (!originalPriceCents) errors.push('Original price must be > 0.');
    if (!surplusPriceCents) errors.push('Surplus price must be > 0.');
    if (originalPriceCents && surplusPriceCents && surplusPriceCents > originalPriceCents) errors.push('Surplus price cannot exceed original price.');
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 500) errors.push('Quantity must be 1-500.');
    if (Date.parse(pickupEndAt) <= Date.parse(pickupStartAt) || Date.parse(pickupEndAt) <= Date.now()) errors.push('Invalid pickup window.');

    return {
      rowNumber: i + 2,
      title,
      category,
      categoryId: matched?.id || null,
      sku: optionalTrimmedString(pick(cells, ['sku', 'productcode']), 60),
      unitOfMeasure: optionalTrimmedString(pick(cells, ['unitofmeasure', 'unit']), 30) || 'parcel',
      unitSize: optionalTrimmedString(pick(cells, ['unitsize', 'packsize', 'weight']), 40),
      originalPriceCents,
      surplusPriceCents,
      totalQuantity,
      dietaryLabels: sanitizeDietaryLabels(pick(cells, ['dietarylabels', 'dietary']).split(/[|,]/).map((x) => x.trim())),
      allergens: optionalTrimmedString(pick(cells, ['allergens']), 300) || 'None declared',
      description: optionalTrimmedString(pick(cells, ['description', 'details']), 1000) || (title ? `Fresh surplus ${title} packed for pickup.` : null),
      pickupStartAt,
      pickupEndAt,
      errors,
    };
  });
}

export async function demoValidateBusinessListingsImport(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
    if (!isNonEmptyString(csvText, 500000)) throw new ApiError(400, 'Please paste or upload CSV data to validate.', 'MISSING_CSV');
    const rows = await parseDemoCsvRows(csvText);
    const validCount = rows.filter((r) => r.errors.length === 0).length;
    res.status(200).json({totalRows: rows.length, validCount, invalidCount: rows.length - validCount, rows});
  } catch (err) {
    next(err);
  }
}

export async function demoCommitBusinessListingsImport(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    assertCanOperate(biz);
    const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
    if (!isNonEmptyString(csvText, 500000)) throw new ApiError(400, 'CSV data is required for import.', 'MISSING_CSV');
    const rows = await parseDemoCsvRows(csvText);
    const validRows = rows.filter((r) => r.errors.length === 0);
    if (validRows.length === 0) throw new ApiError(400, 'No valid product rows found in CSV.', 'NO_VALID_ROWS');

    const createdIds = await withTransaction(async (client) => {
      const ids: string[] = [];
      for (const r of validRows) {
        const ins = await client.query<{id: string}>(
          `INSERT INTO food_listings (
             business_id, title, category, category_id, sku, unit_of_measure, unit_size,
             dietary_labels, description, allergens, original_price_cents, surplus_price_cents,
             total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, status, is_demo
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::bigint,$12::bigint,$13,$13,$14,$15,'ACTIVE',TRUE) RETURNING id`,
          [biz.id, r.title!, r.category!, r.categoryId, r.sku, r.unitOfMeasure, r.unitSize, r.dietaryLabels,
           r.description!, r.allergens, r.originalPriceCents!.toString(), r.surplusPriceCents!.toString(),
           r.totalQuantity, r.pickupStartAt, r.pickupEndAt],
        );
        ids.push(ins.rows[0].id);
      }
      return ids;
    });
    res.status(201).json({importedCount: createdIds.length, skippedInvalidCount: rows.length - validRows.length, listingIds: createdIds});
  } catch (err) {
    next(err);
  }
}

export async function demoUploadBusinessFoodImage(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new ApiError(400, 'Upload must be a valid JPEG, PNG, or WebP image.', 'INVALID_IMAGE_FILE');
    const mimeType = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > 2 * 1024 * 1024) throw new ApiError(400, 'Image size must be under 2 MB.', 'IMAGE_TOO_LARGE');
    if (!matchesMagicBytes(mimeType, buffer)) {
      throw new ApiError(400, 'Uploaded image file signature does not match JPEG, PNG, or WebP.', 'INVALID_IMAGE_FILE');
    }

    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    fs.mkdirSync(uploadsDir, {recursive: true});
    const filename = `demo-${crypto.randomUUID()}.${ext}`;
    fs.writeFileSync(path.resolve(uploadsDir, filename), buffer);
    res.status(201).json({imageUrl: `/uploads/${filename}`});
  } catch (err) {
    next(err);
  }
}

export async function demoListBusinessOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions = ['o.business_id = $1', 'COALESCE(o.is_demo, FALSE) = TRUE'];
    const params: unknown[] = [biz.id];
    if (['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    } else if (statusParam === 'ACTIVE') {
      conditions.push(`o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(o.order_number ILIKE $${idx} OR cu.full_name ILIKE $${idx} OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.title_snapshot ILIKE $${idx}))`);
    }
    const whereClause = conditions.join(' AND ');
    const countRes = await queryDb<{total: string}>(`SELECT COUNT(*) AS total FROM orders o JOIN users cu ON cu.id = o.customer_user_id WHERE ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT o.id, o.order_number, cu.full_name AS customer_name, o.status, o.payment_method, o.payment_status,
              o.subtotal_cents, o.pickup_start_at, o.pickup_end_at, bb.branch_name, o.customer_notes,
              o.rejection_reason, o.created_at, o.completed_at
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE ${whereClause}
       ORDER BY CASE WHEN o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') THEN 0 ELSE 1 END, o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    const orderIds = rowsRes.rows.map((r) => String(r.id));
    const itemsMap = new Map<string, unknown[]>();
    if (orderIds.length > 0) {
      const itemsRes = await queryDb<Record<string, unknown>>(
        `SELECT order_id, title_snapshot, variant_label_snapshot, quantity, line_total_cents FROM order_items WHERE order_id = ANY($1::uuid[])`,
        [orderIds],
      );
      for (const item of itemsRes.rows) {
        const oid = String(item.order_id);
        const arr = itemsMap.get(oid) || [];
        arr.push({title: item.title_snapshot, variantLabel: item.variant_label_snapshot, quantity: item.quantity, lineTotalCents: Number(item.line_total_cents)});
        itemsMap.set(oid, arr);
      }
    }

    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id, orderNumber: r.order_number, customerName: r.customer_name, status: r.status,
        paymentMethod: r.payment_method, paymentStatus: r.payment_status, subtotalCents: Number(r.subtotal_cents),
        pickupStartAt: r.pickup_start_at, pickupEndAt: r.pickup_end_at, branchName: r.branch_name,
        customerNotes: r.customer_notes, rejectionReason: r.rejection_reason, createdAt: r.created_at,
        completedAt: r.completed_at, items: itemsMap.get(String(r.id)) || [],
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetBusinessOrderDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    await expireOverdueReservations();

    const ordRes = await queryDb<Record<string, unknown>>(
      `SELECT o.id, o.order_number, cu.full_name AS customer_name, o.status, o.payment_method, o.payment_status,
              o.subtotal_cents, o.original_total_cents, o.savings_cents, o.pickup_start_at, o.pickup_end_at,
              bb.branch_name, o.customer_notes, o.rejection_reason, o.confirmed_at, o.ready_at,
              o.completed_at, o.cancelled_at, o.rejected_at, o.created_at
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE o.id = $1 AND o.business_id = $2 AND COALESCE(o.is_demo, FALSE) = TRUE LIMIT 1`,
      [orderId, biz.id],
    );
    if (ordRes.rows.length === 0) throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
    const row = ordRes.rows[0];
    const [itemsRes, historyRes] = await Promise.all([
      queryDb<Record<string, unknown>>(`SELECT id, listing_id, title_snapshot, variant_label_snapshot, unit_snapshot, quantity, unit_price_cents, line_total_cents FROM order_items WHERE order_id = $1 ORDER BY created_at ASC`, [orderId]),
      queryDb<Record<string, unknown>>(`SELECT id, from_status, to_status, actor_role, note, created_at FROM order_status_history WHERE order_id = $1 ORDER BY created_at ASC`, [orderId]),
    ]);
    res.status(200).json({
      order: {
        id: row.id, orderNumber: row.order_number, customerName: row.customer_name, status: row.status,
        paymentMethod: row.payment_method, paymentStatus: row.payment_status, subtotalCents: Number(row.subtotal_cents),
        originalTotalCents: Number(row.original_total_cents), savingsCents: Number(row.savings_cents),
        pickupStartAt: row.pickup_start_at, pickupEndAt: row.pickup_end_at, branchName: row.branch_name,
        customerNotes: row.customer_notes, rejectionReason: row.rejection_reason, confirmedAt: row.confirmed_at,
        readyAt: row.ready_at, completedAt: row.completed_at, cancelledAt: row.cancelled_at,
        rejectedAt: row.rejected_at, createdAt: row.created_at,
        items: itemsRes.rows.map((i) => ({
          id: i.id, listingId: i.listing_id, title: i.title_snapshot, variantLabel: i.variant_label_snapshot,
          unit: i.unit_snapshot, quantity: i.quantity, unitPriceCents: Number(i.unit_price_cents), lineTotalCents: Number(i.line_total_cents),
        })),
        statusHistory: historyRes.rows.map((h) => ({
          id: h.id, fromStatus: h.from_status, toStatus: h.to_status, actorRole: h.actor_role, note: h.note, createdAt: h.created_at,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoConfirmBusinessOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const biz = await getOwnedDemoBusiness(actor.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');

    const result = await withTransaction(async (client) => {
      const upd = await client.query<{id: string; order_number: string; customer_user_id: string; status: string}>(
        `UPDATE orders SET status = 'CONFIRMED', confirmed_at = NOW()
         WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'PLACED'
         RETURNING id, order_number, customer_user_id, status`,
        [orderId, biz.id],
      );
      if (upd.rows.length === 0) throw new ApiError(409, 'Only newly placed orders can be confirmed.', 'INVALID_ORDER_STATE');
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, 'PLACED', 'CONFIRMED', $2, 'BUSINESS', 'Demo order accepted by store')`,
        [orderId, actor.id],
      );
      return upd.rows[0];
    });

    await dispatchNotification({
      userId: result.customer_user_id, role: 'CUSTOMER', eventType: 'ORDER_CONFIRMED',
      title: `Demo order ${result.order_number} confirmed`,
      body: `${biz.display_name || biz.business_name} accepted your demo order.`,
      linkPath: `/customer/orders/${result.id}`, entityType: 'order', entityId: result.id,
      dedupKey: `demo_order_confirmed_${result.id}`, preferenceCategory: 'orderUpdates', isDemo: true,
    });
    res.status(200).json({order: {id: result.id, status: result.status}});
  } catch (err) {
    next(err);
  }
}

export async function demoReadyBusinessOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const biz = await getOwnedDemoBusiness(actor.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');

    const result = await withTransaction(async (client) => {
      const prevRes = await client.query<{status: string}>(
        `SELECT status FROM orders WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [orderId, biz.id],
      );
      if (prevRes.rows.length === 0) throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
      const prevStatus = prevRes.rows[0].status;
      if (!['PLACED', 'CONFIRMED'].includes(prevStatus)) throw new ApiError(409, `Order in status ${prevStatus} cannot be marked ready.`, 'INVALID_ORDER_STATE');

      const upd = await client.query<{id: string; order_number: string; customer_user_id: string; status: string}>(
        `UPDATE orders SET status = 'READY_FOR_PICKUP', confirmed_at = COALESCE(confirmed_at, NOW()), ready_at = NOW()
         WHERE id = $1 AND business_id = $2 RETURNING id, order_number, customer_user_id, status`,
        [orderId, biz.id],
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'READY_FOR_PICKUP', $3, 'BUSINESS', 'Parcel packed and ready at demo pickup counter')`,
        [orderId, prevStatus, actor.id],
      );
      return upd.rows[0];
    });

    await dispatchNotification({
      userId: result.customer_user_id, role: 'CUSTOMER', eventType: 'ORDER_READY',
      title: `Demo order ${result.order_number} ready for pickup`,
      body: `Head to ${biz.display_name || biz.business_name} with your demo pickup code.`,
      linkPath: `/customer/orders/${result.id}`, entityType: 'order', entityId: result.id,
      dedupKey: `demo_order_ready_${result.id}`, preferenceCategory: 'pickupReminders', isDemo: true,
    });
    res.status(200).json({order: {id: result.id, status: result.status}});
  } catch (err) {
    next(err);
  }
}

export async function demoRejectBusinessOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const biz = await getOwnedDemoBusiness(actor.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    const reason = optionalTrimmedString(req.body?.reason, 300) || 'Unable to fulfill demo parcel at this window.';

    const result = await withTransaction(async (client) => {
      const lockRes = await client.query<{id: string; order_number: string; customer_user_id: string; status: string; inventory_released_at: string | null}>(
        `SELECT id, order_number, customer_user_id, status, inventory_released_at FROM orders WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [orderId, biz.id],
      );
      if (lockRes.rows.length === 0) throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
      const ord = lockRes.rows[0];
      if (!['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(ord.status)) throw new ApiError(409, 'Order cannot be rejected.', 'INVALID_ORDER_STATE');
      if (ord.inventory_released_at !== null) throw new ApiError(409, 'Inventory already released.', 'INVENTORY_ALREADY_RELEASED');

      await client.query(
        `UPDATE orders SET status='REJECTED', rejected_at=NOW(), rejection_reason=$1, pickup_code_invalidated_at=COALESCE(pickup_code_invalidated_at, NOW()), inventory_released_at=NOW() WHERE id=$2`,
        [reason, ord.id],
      );
      const linkedRes = await client.query<{id: string}>(
        `UPDATE reservations SET status='CANCELLED', cancelled_at=COALESCE(cancelled_at, NOW()), inventory_released_at=COALESCE(inventory_released_at, NOW()) WHERE order_id=$1 AND status='RESERVED' RETURNING id`,
        [ord.id],
      );
      if (linkedRes.rows.length > 0) {
        await client.query(`UPDATE pickup_codes SET invalidated_at=COALESCE(invalidated_at, NOW()) WHERE reservation_id = ANY($1::uuid[]) AND consumed_at IS NULL`, [linkedRes.rows.map((r) => r.id)]);
      }
      const itemsRes = await client.query<{listing_id: string; variant_id: string | null; quantity: number}>(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);
      for (const item of itemsRes.rows) await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note) VALUES ($1, $2, 'REJECTED', $3, 'BUSINESS', $4)`,
        [ord.id, ord.status, actor.id, reason],
      );
      return ord;
    });

    await dispatchNotification({
      userId: result.customer_user_id, role: 'CUSTOMER', eventType: 'ORDER_REJECTED',
      title: `Demo order ${result.order_number} rejected`,
      body: `${biz.display_name || biz.business_name}: ${reason}`,
      linkPath: `/customer/orders/${result.id}`, entityType: 'order', entityId: result.id,
      dedupKey: `demo_order_rejected_${result.id}`, preferenceCategory: 'orderUpdates', isDemo: true,
    });
    res.status(200).json({order: {id: result.id, status: 'REJECTED', reason}});
  } catch (err) {
    next(err);
  }
}

export async function demoListBusinessReservations(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions = ['r.business_id = $1', 'COALESCE(r.is_demo, FALSE) = TRUE'];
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
      `SELECT COUNT(*) AS total FROM reservations r JOIN food_listings fl ON fl.id = r.listing_id JOIN users u ON u.id = r.customer_user_id WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const listRes = await queryDb<Record<string, unknown>>(
      `SELECT r.id, r.order_id, r.listing_id, fl.title AS listing_title, u.full_name AS customer_name,
              r.quantity, r.total_price_cents, r.status, r.reserved_at, r.completed_at, fl.pickup_start_at, fl.pickup_end_at
       FROM reservations r JOIN food_listings fl ON fl.id = r.listing_id JOIN users u ON u.id = r.customer_user_id
       WHERE ${whereClause} ORDER BY r.reserved_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.status(200).json({
      items: listRes.rows.map((r) => ({
        id: r.id, orderId: r.order_id, listingId: r.listing_id, listingTitle: r.listing_title,
        customerName: r.customer_name, quantity: r.quantity, totalPriceCents: Number(r.total_price_cents),
        status: r.status, reservedAt: r.reserved_at, completedAt: r.completed_at,
        pickupStartAt: r.pickup_start_at, pickupEndAt: r.pickup_end_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoVerifyPickupCode(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const biz = await getOwnedDemoBusiness(actor.id);
    const normalizedCode = normalizePickupCode(typeof req.body?.pickupCode === 'string' ? req.body.pickupCode : '');
    if (!isNonEmptyString(normalizedCode, 32)) throw new ApiError(400, 'Please enter a valid pickup code.', 'INVALID_CODE_INPUT');

    const codeHash = hashDemoPickupCode(biz.id, normalizedCode);
    const sandboxPointsCfg = await getSandboxState<SandboxPointsConfig>('points_config', {
      id: 'demo-points-cfg', pointsPerCompletedOrder: 15, pointsPer100Inr: 10, referralBonusPoints: 50,
      minOrderCentsForPoints: 5000, updatedAt: new Date().toISOString(),
    });

    type DemoPickupNotify = {
      customerUserId: string;
      orderId: string;
      orderNumber: string;
      pointsAwarded: number;
      referralBonusAwarded: number;
      referrerUserId: string | null;
    };
    let customerNotify: DemoPickupNotify | null = null;

    const verification = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const orderRes = await client.query<{
        id: string; order_number: string; customer_user_id: string; customer_name: string;
        status: string; subtotal_cents: string; pickup_end_at: string;
        pickup_code_consumed_at: string | null; pickup_code_invalidated_at: string | null;
        item_summary: string | null; total_units: string;
      }>(
        `SELECT o.id, o.order_number, o.customer_user_id, cu.full_name AS customer_name, o.status, o.subtotal_cents,
                o.pickup_end_at, o.pickup_code_consumed_at, o.pickup_code_invalidated_at,
                (SELECT string_agg(oi.title_snapshot || ' x' || oi.quantity::text, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o JOIN users cu ON cu.id = o.customer_user_id
         WHERE o.business_id = $1 AND o.pickup_code_hash = $2 AND COALESCE(o.is_demo, FALSE) = TRUE FOR UPDATE OF o`,
        [biz.id, codeHash],
      );

      if (orderRes.rows.length > 0) {
        const ord = orderRes.rows[0];
        if (ord.pickup_code_consumed_at !== null || ord.status === 'COMPLETED') {
          await client.query(`INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,$2,$3,'ALREADY_USED',TRUE)`, [biz.id, ord.id, actor.id]);
          return {verified: false, statusCode: 409, outcome: 'ALREADY_USED', message: `Pickup code for ${ord.order_number} has already been redeemed.`};
        }
        if (ord.pickup_code_invalidated_at !== null || ord.status === 'CANCELLED' || ord.status === 'REJECTED') {
          await client.query(`INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,$2,$3,'CANCELLED',TRUE)`, [biz.id, ord.id, actor.id]);
          return {verified: false, statusCode: 409, outcome: 'CANCELLED', message: `Order ${ord.order_number} was cancelled or rejected.`};
        }
        if (ord.status === 'EXPIRED' || new Date(ord.pickup_end_at).getTime() <= Date.now()) {
          await client.query(`INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,$2,$3,'EXPIRED',TRUE)`, [biz.id, ord.id, actor.id]);
          return {verified: false, statusCode: 410, outcome: 'EXPIRED', message: `Pickup window for ${ord.order_number} has expired.`};
        }

        const nowRes = await client.query<{completed_at: string}>(
          `UPDATE orders SET status='COMPLETED', payment_status='COLLECTED', completed_at=NOW(), confirmed_at=COALESCE(confirmed_at, NOW()), ready_at=COALESCE(ready_at, NOW()), pickup_code_consumed_at=NOW(), pickup_verified_by_user_id=$1
           WHERE id=$2 AND business_id=$3 AND status IN ('PLACED','CONFIRMED','READY_FOR_PICKUP') RETURNING completed_at`,
          [actor.id, ord.id, biz.id],
        );
        if (nowRes.rows.length === 0) throw new ApiError(409, 'Order state changed concurrently.', 'VERIFICATION_CONFLICT');
        await client.query(`INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note) VALUES ($1,$2,'COMPLETED',$3,'BUSINESS','Verified demo counter pickup code')`, [ord.id, ord.status, actor.id]);
        await client.query(`INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,$2,$3,'VERIFIED',TRUE)`, [biz.id, ord.id, actor.id]);
        const pts = await creditPointsForCompletedOrder(client, {
          orderId: ord.id, orderNumber: ord.order_number, customerUserId: ord.customer_user_id,
          subtotalCents: Number(ord.subtotal_cents), isDemo: true, configOverride: sandboxPointsCfg,
        });
        customerNotify = {customerUserId: ord.customer_user_id, orderId: ord.id, orderNumber: ord.order_number, pointsAwarded: pts.pointsAwarded, referralBonusAwarded: pts.referralBonusAwarded, referrerUserId: pts.referrerUserId};
        return {
          verified: true, statusCode: 200, outcome: 'VERIFIED', pointsAwarded: pts.pointsAwarded + pts.referralBonusAwarded,
          message: `Pickup verified for demo order ${ord.order_number} and marked complete.`,
          reservation: {id: ord.id, orderId: ord.id, orderNumber: ord.order_number, listingTitle: ord.item_summary || 'Surplus Order', customerName: ord.customer_name, quantity: Number(ord.total_units || 1), totalPriceCents: Number(ord.subtotal_cents), completedAt: nowRes.rows[0].completed_at},
        };
      }

      await client.query(`INSERT INTO pickup_verification_logs (business_id, reservation_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,NULL,$2,'INVALID_CODE',TRUE)`, [biz.id, actor.id]);
      return {verified: false, statusCode: 404, outcome: 'INVALID_CODE', message: 'No matching demo order found for this pickup code.'};
    });

    const verifiedNotice = customerNotify as DemoPickupNotify | null;
    if (verifiedNotice) {
      await dispatchNotification({
        userId: verifiedNotice.customerUserId, role: 'CUSTOMER', eventType: 'PICKUP_COMPLETED',
        title: `Demo pickup completed (${verifiedNotice.orderNumber})`,
        body: `Thank you for picking up your demo order at ${biz.display_name || biz.business_name}!`,
        linkPath: `/customer/orders/${verifiedNotice.orderId}`, entityType: 'order', entityId: verifiedNotice.orderId,
        dedupKey: `demo_pickup_done_${verifiedNotice.orderId}`, preferenceCategory: 'orderUpdates', isDemo: true,
      });
    }
    res.status(verification.statusCode).json(verification);
  } catch (err) {
    next(err);
  }
}

export async function demoListBusinessPickupLogs(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const outcomeParam = typeof req.query.outcome === 'string' ? req.query.outcome.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions = ['pvl.business_id = $1', 'COALESCE(pvl.is_demo, FALSE) = TRUE'];
    const params: unknown[] = [biz.id];
    if (['VERIFIED', 'INVALID_CODE', 'ALREADY_USED', 'EXPIRED', 'CANCELLED'].includes(outcomeParam)) {
      params.push(outcomeParam);
      conditions.push(`pvl.outcome = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(COALESCE(fl.title, '') ILIKE $${idx} OR COALESCE(cu.full_name, ocu.full_name, '') ILIKE $${idx} OR COALESCE(o.order_number, pvl.reservation_id::text, '') ILIKE $${idx})`);
    }
    const whereClause = conditions.join(' AND ');
    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total FROM pickup_verification_logs pvl
       LEFT JOIN reservations r ON r.id = pvl.reservation_id LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN users cu ON cu.id = r.customer_user_id LEFT JOIN orders o ON o.id = pvl.order_id LEFT JOIN users ocu ON ocu.id = o.customer_user_id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT pvl.id, pvl.reservation_id, pvl.order_id, o.order_number, pvl.outcome, pvl.created_at,
              COALESCE(fl.title, (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = pvl.order_id)) AS listing_title,
              COALESCE(cu.full_name, ocu.full_name) AS customer_name,
              COALESCE(r.quantity, (SELECT SUM(oi.quantity)::int FROM order_items oi WHERE oi.order_id = pvl.order_id)) AS quantity
       FROM pickup_verification_logs pvl
       LEFT JOIN reservations r ON r.id = pvl.reservation_id LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN users cu ON cu.id = r.customer_user_id LEFT JOIN orders o ON o.id = pvl.order_id LEFT JOIN users ocu ON ocu.id = o.customer_user_id
       WHERE ${whereClause} ORDER BY pvl.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id, reservationId: r.reservation_id, orderId: r.order_id, orderNumber: r.order_number,
        outcome: r.outcome, createdAt: r.created_at, listingTitle: r.listing_title, customerName: r.customer_name, quantity: r.quantity,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoBusinessAnalytics(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const [summaryRes, dailyRes, topListingsRes] = await Promise.all([
      queryDb<Record<string, string>>(
        `SELECT
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'PAUSED') AS paused_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'SOLD_OUT') AS sold_out_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ARCHIVED') AS archived_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'MODERATED') AS moderated_listings,
           (SELECT COALESCE(SUM(total_quantity), 0) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS published_portions,
           (SELECT COALESCE(SUM(remaining_quantity), 0) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS remaining_portions,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_orders,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_count,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_count,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_count,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'EXPIRED') AS expired_count,
           (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED') AS completed_portions,
           (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_revenue_cents,
           (SELECT COALESCE(SUM(savings_cents), 0) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS customer_savings_cents`,
        [biz.id],
      ),
      queryDb<{day: string; reservations_count: string; completed_count: string; revenue_cents: string}>(
        `SELECT d::date::text AS day, COUNT(o.id) AS reservations_count,
                COUNT(o.id) FILTER (WHERE o.status = 'COMPLETED') AS completed_count,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN o.subtotal_cents ELSE 0 END), 0) AS revenue_cents
         FROM generate_series((CURRENT_DATE - INTERVAL '13 days')::date, CURRENT_DATE, INTERVAL '1 day') AS d
         LEFT JOIN orders o ON o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND o.created_at >= d AND o.created_at < d + INTERVAL '1 day'
         GROUP BY d ORDER BY d ASC`,
        [biz.id],
      ),
      queryDb<Record<string, unknown>>(
        `SELECT fl.id, fl.title, fl.category, fl.status, fl.total_quantity, fl.remaining_quantity,
                COUNT(DISTINCT oi.order_id) AS reservation_count,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.quantity ELSE 0 END), 0) AS completed_portions,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.line_total_cents ELSE 0 END), 0) AS revenue_cents
         FROM food_listings fl
         LEFT JOIN order_items oi ON oi.listing_id = fl.id
         LEFT JOIN orders o ON o.id = oi.order_id AND COALESCE(o.is_demo, FALSE) = TRUE
         WHERE fl.business_id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE
         GROUP BY fl.id ORDER BY revenue_cents DESC, reservation_count DESC, fl.created_at DESC LIMIT 6`,
        [biz.id],
      ),
    ]);

    const s = summaryRes.rows[0] || {};
    const publishedPortions = Number(s.published_portions || 0);
    const completedPortions = Number(s.completed_portions || 0);
    const totalReservations = Number(s.total_orders || 0);
    const cancelledCount = Number(s.cancelled_count || 0);

    res.status(200).json({
      summary: {
        totalListings: Number(s.total_listings || 0), activeListings: Number(s.active_listings || 0),
        pausedListings: Number(s.paused_listings || 0), soldOutListings: Number(s.sold_out_listings || 0),
        archivedListings: Number(s.archived_listings || 0), moderatedListings: Number(s.moderated_listings || 0),
        publishedPortions, remainingPortions: Number(s.remaining_portions || 0), completedPortions,
        sellThroughPct: publishedPortions > 0 ? Math.round((completedPortions / publishedPortions) * 100) : 0,
        totalReservations, reservedCount: Number(s.open_count || 0), completedCount: Number(s.completed_count || 0),
        cancelledCount, expiredCount: Number(s.expired_count || 0),
        cancellationRatePct: totalReservations > 0 ? Math.round((cancelledCount / totalReservations) * 100) : 0,
        completedRevenueCents: Number(s.completed_revenue_cents || 0),
        customerSavingsCents: Number(s.customer_savings_cents || 0),
      },
      dailySeries: dailyRes.rows.map((r) => ({
        day: r.day, reservationsCount: Number(r.reservations_count || 0),
        completedCount: Number(r.completed_count || 0), revenueCents: Number(r.revenue_cents || 0),
      })),
      topListings: topListingsRes.rows.map((r) => ({
        id: r.id, title: r.title, category: r.category, status: r.status,
        totalQuantity: r.total_quantity, remainingQuantity: r.remaining_quantity,
        reservationCount: Number(r.reservation_count || 0), completedPortions: Number(r.completed_portions || 0),
        revenueCents: Number(r.revenue_cents || 0),
      })),
    });
  } catch (err) {
    next(err);
  }
}
