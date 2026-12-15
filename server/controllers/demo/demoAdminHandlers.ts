import crypto from 'crypto';
import type {NextFunction, Request, Response} from 'express';
import {queryDb, withTransaction} from '../../config/db.ts';
import {ApiError} from '../../middleware/errorHandler.ts';
import {resolvePrivateDocumentPath, sanitizeOriginalFilename} from '../../services/documentStorage.ts';
import {forwardGeocodeAddress, isValidCoordinates} from '../../services/geoService.ts';
import {dispatchNotification} from '../../services/notificationService.ts';
import {resetDemoEnvironment} from '../../services/rajaLaunchSeedService.ts';
import {
  expireOverdueReservations,
  restoreListingAndVariantInventory,
} from '../../services/reservationLifecycle.ts';
import {
  isNonEmptyString,
  isValidUuid,
  optionalTrimmedString,
  parsePositiveInt,
  slugify,
} from '../../utils/validation.ts';
import {
  appendDemoAuditLog,
  buildDemoRegionFilter,
  getSandboxState,
  resolveDemoRequestUser,
  updateSandboxState,
  type SandboxAuditLog,
  type SandboxCategoriesState,
  type SandboxCity,
  type SandboxDirectoryEntry,
  type SandboxLocation,
  type SandboxPointsConfig,
  type SandboxWaitlistEntry,
} from './demoSandboxHelpers.ts';

const DEFAULT_POINTS_CFG: SandboxPointsConfig = {
  id: 'demo-points-cfg',
  pointsPerCompletedOrder: 15,
  pointsPer100Inr: 10,
  referralBonusPoints: 50,
  minOrderCentsForPoints: 5000,
  updatedAt: new Date().toISOString(),
};

export async function demoAdminOverview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await expireOverdueReservations();
    const reg = buildDemoRegionFilter(req.query as Record<string, unknown>, 'b', 1);

    const statsRes = await queryDb<Record<string, string>>(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = TRUE) AS total_customers,
         (SELECT COUNT(*) FROM businesses b WHERE ${reg.clause}) AS total_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'PENDING' AND ${reg.clause}) AS pending_approvals,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND ${reg.clause}) AS approved_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.is_suspended = TRUE AND ${reg.clause}) AS suspended_businesses,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND ${reg.clause}) AS total_listings,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND fl.status = 'ACTIVE' AND fl.pickup_end_at > NOW() AND ${reg.clause}) AS active_listings,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND ${reg.clause}) AS total_orders,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS completed_pickups,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status IN ('CANCELLED', 'REJECTED') AND ${reg.clause}) AS cancelled_orders,
         (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS portions_rescued,
         (SELECT COALESCE(SUM(o.savings_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS total_savings_cents,
         (SELECT COALESCE(SUM(o.subtotal_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS completed_revenue_cents,
         (SELECT COUNT(*) FROM business_verification_documents d JOIN businesses b ON b.id = d.business_id WHERE d.status = 'UPLOADED' AND ${reg.clause}) AS pending_docs_count,
         (SELECT COUNT(*) FROM support_tickets st WHERE COALESCE(st.is_demo, FALSE) = TRUE AND st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_USER')) AS open_support_tickets,
         (SELECT COUNT(*) FROM geo_locations WHERE level = 'CITY' AND is_active = TRUE) AS active_cities_count,
         (SELECT COUNT(*) FROM geo_locations WHERE level = 'AREA' AND is_active = TRUE) AS active_areas_count`,
      reg.params,
    );

    const [pendingQueueRes, recentOrdersRes, auditLogsRes] = await Promise.all([
      queryDb<Record<string, unknown>>(
        `SELECT b.id, b.business_name, b.category, b.neighborhood, b.area, b.city, b.verification_status, u.full_name AS owner_name, b.created_at
         FROM businesses b JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'PENDING' AND ${reg.clause}
         ORDER BY b.created_at ASC LIMIT 6`,
        reg.params,
      ),
      queryDb<Record<string, unknown>>(
        `SELECT o.id, o.order_number, b.business_name, u.full_name AS customer_name, o.subtotal_cents, o.status, o.created_at,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o JOIN businesses b ON b.id = o.business_id JOIN users u ON u.id = o.customer_user_id
         WHERE COALESCE(o.is_demo, FALSE) = TRUE AND ${reg.clause}
         ORDER BY o.created_at DESC LIMIT 6`,
        reg.params,
      ),
      queryDb<{id: string; action: string; target_type: string; target_id: string | null; admin_name: string; created_at: string}>(
        `SELECT al.id, al.action, al.target_type, al.target_id, u.full_name AS admin_name, al.created_at
         FROM admin_audit_logs al
         JOIN users u ON u.id = al.admin_user_id
         WHERE COALESCE(u.is_demo, FALSE) = TRUE
         ORDER BY al.created_at DESC LIMIT 6`,
      ),
    ]);

    const s = statsRes.rows[0] || {};
    res.status(200).json({
      stats: {
        totalCustomers: Number(s.total_customers || 0), totalBusinesses: Number(s.total_businesses || 0),
        pendingApprovals: Number(s.pending_approvals || 0), approvedBusinesses: Number(s.approved_businesses || 0),
        suspendedBusinesses: Number(s.suspended_businesses || 0), totalListings: Number(s.total_listings || 0),
        activeListings: Number(s.active_listings || 0), totalReservations: Number(s.total_orders || 0),
        completedPickups: Number(s.completed_pickups || 0), cancelledReservations: Number(s.cancelled_orders || 0),
        portionsRescued: Number(s.portions_rescued || 0), totalSavingsCents: Number(s.total_savings_cents || 0),
        completedRevenueCents: Number(s.completed_revenue_cents || 0), pendingDocsCount: Number(s.pending_docs_count || 0),
        openSupportTickets: Number(s.open_support_tickets || 0),
        activeCitiesCount: Number(s.active_cities_count || 0),
        activeAreasCount: Number(s.active_areas_count || 0),
      },
      pendingQueue: pendingQueueRes.rows.map((r) => ({
        id: r.id, businessName: r.business_name, category: r.category, neighborhood: r.area || r.neighborhood,
        city: r.city, verificationStatus: r.verification_status, ownerName: r.owner_name, createdAt: r.created_at,
      })),
      recentReservations: recentOrdersRes.rows.map((r) => ({
        id: r.id, orderNumber: r.order_number, listingTitle: r.item_summary || 'Surplus Order',
        businessName: r.business_name, customerName: r.customer_name, quantity: Number(r.total_units || 1),
        totalPriceCents: Number(r.subtotal_cents), status: r.status, reservedAt: r.created_at,
      })),
      recentAuditActivity: auditLogsRes.rows.map((a) => ({
        id: a.id, action: a.action, targetType: a.target_type, targetId: a.target_id,
        adminName: a.admin_name, createdAt: a.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoAdminAnalytics(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await expireOverdueReservations();
    const reg = buildDemoRegionFilter(req.query as Record<string, unknown>, 'b', 1);

    const [summaryRes, dailyRes, categoriesRes] = await Promise.all([
      queryDb<Record<string, string>>(
        `SELECT
           (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = TRUE) AS total_customers,
           (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = TRUE AND is_active = TRUE) AS active_customers,
           (SELECT COUNT(*) FROM businesses b WHERE ${reg.clause}) AS total_businesses,
           (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'PENDING' AND ${reg.clause}) AS pending_approvals,
           (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND ${reg.clause}) AS approved_businesses,
           (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'REJECTED' AND ${reg.clause}) AS rejected_businesses,
           (SELECT COUNT(*) FROM businesses b WHERE b.is_suspended = TRUE AND ${reg.clause}) AS suspended_businesses,
           (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND ${reg.clause}) AS total_listings,
           (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND fl.status = 'ACTIVE' AND fl.pickup_end_at > NOW() AND ${reg.clause}) AS active_listings,
           (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND fl.status = 'MODERATED' AND ${reg.clause}) AS moderated_listings,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND ${reg.clause}) AS total_orders,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND ${reg.clause}) AS open_count,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS completed_count,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status IN ('CANCELLED', 'REJECTED') AND ${reg.clause}) AS cancelled_count,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'EXPIRED' AND ${reg.clause}) AS expired_count,
           (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS portions_rescued,
           (SELECT COALESCE(SUM(o.savings_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS total_savings_cents,
           (SELECT COALESCE(SUM(o.subtotal_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS completed_revenue_cents`,
        reg.params,
      ),
      queryDb<Record<string, string>>(
        `SELECT d::date::text AS day,
                (SELECT COUNT(*) FROM users u WHERE u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = TRUE AND u.created_at >= d AND u.created_at < d + INTERVAL '1 day') AS new_customers,
                (SELECT COUNT(*) FROM businesses b WHERE b.created_at >= d AND b.created_at < d + INTERVAL '1 day' AND ${reg.clause}) AS new_businesses,
                (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.created_at >= d AND o.created_at < d + INTERVAL '1 day' AND ${reg.clause}) AS reservations_count,
                (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND o.completed_at >= d AND o.completed_at < d + INTERVAL '1 day' AND ${reg.clause}) AS completed_count,
                (SELECT COALESCE(SUM(o.subtotal_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND o.completed_at >= d AND o.completed_at < d + INTERVAL '1 day' AND ${reg.clause}) AS revenue_cents
         FROM generate_series((CURRENT_DATE - INTERVAL '13 days')::date, CURRENT_DATE, INTERVAL '1 day') AS d ORDER BY d ASC`,
        reg.params,
      ),
      queryDb<Record<string, string>>(
        `SELECT fl.category,
                COUNT(DISTINCT fl.id) AS listing_count,
                COALESCE(SUM(fl.total_quantity), 0) AS portions_total,
                COALESCE((
                  SELECT SUM(oi.quantity)
                  FROM order_items oi
                  JOIN orders o ON o.id = oi.order_id
                  JOIN food_listings fl2 ON fl2.id = oi.listing_id
                  JOIN businesses b2 ON b2.id = fl2.business_id
                  WHERE fl2.category = fl.category AND o.status = 'COMPLETED'
                    AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b2.is_demo, FALSE) = TRUE
                ), 0) AS completed_portions,
                COALESCE((
                  SELECT SUM(oi.line_total_cents)
                  FROM order_items oi
                  JOIN orders o ON o.id = oi.order_id
                  JOIN food_listings fl2 ON fl2.id = oi.listing_id
                  JOIN businesses b2 ON b2.id = fl2.business_id
                  WHERE fl2.category = fl.category AND o.status = 'COMPLETED'
                    AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b2.is_demo, FALSE) = TRUE
                ), 0) AS revenue_cents
         FROM food_listings fl JOIN businesses b ON b.id = fl.business_id
         WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND ${reg.clause}
         GROUP BY fl.category ORDER BY listing_count DESC, fl.category ASC`,
        reg.params,
      ),
    ]);

    const s = summaryRes.rows[0] || {};
    res.status(200).json({
      summary: {
        totalCustomers: Number(s.total_customers || 0), activeCustomers: Number(s.active_customers || 0),
        totalBusinesses: Number(s.total_businesses || 0), pendingApprovals: Number(s.pending_approvals || 0),
        approvedBusinesses: Number(s.approved_businesses || 0), rejectedBusinesses: Number(s.rejected_businesses || 0),
        suspendedBusinesses: Number(s.suspended_businesses || 0), totalListings: Number(s.total_listings || 0),
        activeListings: Number(s.active_listings || 0), moderatedListings: Number(s.moderated_listings || 0),
        totalReservations: Number(s.total_orders || 0), reservedCount: Number(s.open_count || 0),
        completedCount: Number(s.completed_count || 0), cancelledCount: Number(s.cancelled_count || 0),
        expiredCount: Number(s.expired_count || 0), portionsRescued: Number(s.portions_rescued || 0),
        totalSavingsCents: Number(s.total_savings_cents || 0), completedRevenueCents: Number(s.completed_revenue_cents || 0),
      },
      dailySeries: dailyRes.rows.map((r) => ({
        day: r.day, newCustomers: Number(r.new_customers || 0), newBusinesses: Number(r.new_businesses || 0),
        reservationsCount: Number(r.reservations_count || 0), completedCount: Number(r.completed_count || 0), revenueCents: Number(r.revenue_cents || 0),
      })),
      categories: categoriesRes.rows.map((r) => ({
        category: r.category, listingCount: Number(r.listing_count || 0), portionsTotal: Number(r.portions_total || 0),
        completedPortions: Number(r.completed_portions || 0), revenueCents: Number(r.revenue_cents || 0),
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminBusinesses(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const reg = buildDemoRegionFilter(req.query as Record<string, unknown>, 'b', 1);
    const conditions = [reg.clause];
    const params: unknown[] = [...reg.params];
    if (['PENDING', 'APPROVED', 'REJECTED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`b.approval_status = $${params.length}`);
    } else if (statusParam === 'SUSPENDED') {
      conditions.push('b.is_suspended = TRUE');
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.category ILIKE $${idx} OR b.neighborhood ILIKE $${idx} OR b.city ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const countRes = await queryDb<{total: string}>(`SELECT COUNT(*) AS total FROM businesses b JOIN users u ON u.id = b.owner_user_id ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT b.*, u.full_name AS owner_name, u.email AS owner_email, u.is_active AS owner_active,
              (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id) AS listing_count,
              (SELECT COUNT(*) FROM business_verification_documents d WHERE d.business_id = b.id) AS docs_count
       FROM businesses b JOIN users u ON u.id = b.owner_user_id ${whereClause}
       ORDER BY CASE WHEN b.approval_status = 'PENDING' THEN 0 ELSE 1 END, b.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id, ownerUserId: r.owner_user_id, ownerName: r.owner_name, ownerEmail: r.owner_email, ownerActive: r.owner_active,
        businessName: r.business_name, displayName: r.display_name, category: r.category, contactPhone: r.contact_phone,
        fssaiLicenseNumber: r.fssai_license_number, streetAddress: r.street_address, neighborhood: r.area || r.neighborhood,
        city: r.city, state: r.state, country: r.country, verificationStatus: r.verification_status,
        approvalStatus: r.approval_status, rejectionReason: r.rejection_reason, reviewedAt: r.reviewed_at,
        isSuspended: r.is_suspended, suspensionReason: r.suspension_reason, suspendedAt: r.suspended_at,
        listingCount: Number(r.listing_count || 0), docsCount: Number(r.docs_count || 0), createdAt: r.created_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetAdminBusinessDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    const bizRes = await queryDb<Record<string, unknown>>(
      `SELECT b.*, u.full_name AS owner_name, u.email AS owner_email, u.is_active AS owner_active
       FROM businesses b JOIN users u ON u.id = b.owner_user_id WHERE b.id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE LIMIT 1`,
      [businessId],
    );
    if (bizRes.rows.length === 0) throw new ApiError(404, 'Demo business not found.', 'BUSINESS_NOT_FOUND');
    const row = bizRes.rows[0];
    const [statsRes, listingsRes, docsRes] = await Promise.all([
      queryDb<Record<string, string>>(
        `SELECT
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1) AS total_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1) AS total_reservations,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_pickups,
           (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_revenue_cents`,
        [businessId],
      ),
      queryDb<Record<string, unknown>>(`SELECT id, title, category, surplus_price_cents, remaining_quantity, total_quantity, status, pickup_end_at FROM food_listings WHERE business_id = $1 ORDER BY created_at DESC LIMIT 10`, [businessId]),
      queryDb<Record<string, unknown>>(`SELECT id, document_type, document_number, original_filename, mime_type, file_size_bytes, status, review_notes, created_at FROM business_verification_documents WHERE business_id = $1 ORDER BY created_at DESC`, [businessId]),
    ]);
    const s = statsRes.rows[0] || {};
    const mappedListings = listingsRes.rows.map((l) => ({
      id: l.id, title: l.title, category: l.category, surplusPriceCents: Number(l.surplus_price_cents),
      remainingQuantity: l.remaining_quantity, totalQuantity: l.total_quantity, status: l.status, pickupEndAt: l.pickup_end_at,
    }));
    res.status(200).json({
      business: {
        id: row.id, ownerUserId: row.owner_user_id, ownerName: row.owner_name, ownerEmail: row.owner_email, ownerActive: row.owner_active,
        businessName: row.business_name, displayName: row.display_name, category: row.category, description: row.description,
        contactPhone: row.contact_phone, fssaiLicenseNumber: row.fssai_license_number, streetAddress: row.street_address,
        neighborhood: row.area || row.neighborhood, city: row.city, state: row.state, country: row.country,
        postalCode: row.postal_code, latitude: row.latitude, longitude: row.longitude,
        verificationStatus: row.verification_status, approvalStatus: row.approval_status, rejectionReason: row.rejection_reason,
        reviewedAt: row.reviewed_at, isSuspended: row.is_suspended, suspensionReason: row.suspension_reason, suspendedAt: row.suspended_at, createdAt: row.created_at,
      },
      stats: {
        totalListings: Number(s.total_listings || 0), activeListings: Number(s.active_listings || 0),
        totalReservations: Number(s.total_reservations || 0), completedPickups: Number(s.completed_pickups || 0),
        completedRevenueCents: Number(s.completed_revenue_cents || 0),
      },
      listings: mappedListings,
      recentListings: mappedListings,
      verificationDocuments: docsRes.rows.map((d) => ({
        id: d.id, documentType: d.document_type, documentNumber: d.document_number, originalFilename: d.original_filename,
        mimeType: d.mime_type, fileSizeBytes: d.file_size_bytes, status: d.status, reviewNotes: d.review_notes, createdAt: d.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminBusinessDocuments(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    const docs = await queryDb<Record<string, unknown>>(
      `SELECT d.id, d.document_type, d.document_number, d.original_filename, d.mime_type, d.file_size_bytes, d.status, d.review_notes, d.reviewed_at, d.expires_at, d.created_at
       FROM business_verification_documents d JOIN businesses b ON b.id = d.business_id
       WHERE d.business_id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE ORDER BY d.created_at DESC`,
      [businessId],
    );
    res.status(200).json({
      items: docs.rows.map((d) => ({
        id: d.id, documentType: d.document_type, documentNumber: d.document_number, originalFilename: d.original_filename,
        mimeType: d.mime_type, fileSizeBytes: d.file_size_bytes, status: d.status, reviewNotes: d.review_notes,
        reviewedAt: d.reviewed_at, expiresAt: d.expires_at, createdAt: d.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoApproveBusiness(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    const updated = await queryDb<{id: string; owner_user_id: string; business_name: string; approval_status: string; reviewed_at: string}>(
      `UPDATE businesses SET approval_status = 'APPROVED', reviewed_by_admin_id = $1, reviewed_at = NOW(), rejection_reason = NULL
       WHERE id = $2 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, owner_user_id, business_name, approval_status, reviewed_at`,
      [actor.id, businessId],
    );
    if (updated.rows.length === 0) throw new ApiError(404, 'Demo business not found.', 'BUSINESS_NOT_FOUND');
    const row = updated.rows[0];
    await appendDemoAuditLog({adminName: actor.fullName, action: 'APPROVE_BUSINESS', targetType: 'business', targetId: row.id, details: {businessName: row.business_name}});
    await dispatchNotification({
      userId: row.owner_user_id, role: 'BUSINESS', eventType: 'BUSINESS_APPROVED',
      title: `${row.business_name} approved in demo`, body: 'Store approved in demo sandbox.',
      linkPath: '/business/dashboard', entityType: 'business', entityId: row.id,
      dedupKey: `demo_biz_approved_${row.id}_${row.reviewed_at}`, preferenceCategory: 'approvalUpdates', isDemo: true,
    });
    res.status(200).json({business: row});
  } catch (err) {
    next(err);
  }
}

export async function demoRejectBusiness(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    const reason = optionalTrimmedString(req.body?.reason, 400);
    if (!reason) throw new ApiError(400, 'A rejection reason is required.', 'INVALID_REASON');
    const updated = await queryDb<{id: string; owner_user_id: string; business_name: string; approval_status: string; rejection_reason: string}>(
      `UPDATE businesses SET approval_status = 'REJECTED', reviewed_by_admin_id = $1, reviewed_at = NOW(), rejection_reason = $2
       WHERE id = $3 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, owner_user_id, business_name, approval_status, rejection_reason`,
      [actor.id, reason, businessId],
    );
    if (updated.rows.length === 0) throw new ApiError(404, 'Demo business not found.', 'BUSINESS_NOT_FOUND');
    const row = updated.rows[0];
    await appendDemoAuditLog({adminName: actor.fullName, action: 'REJECT_BUSINESS', targetType: 'business', targetId: row.id, details: {reason}});
    await dispatchNotification({
      userId: row.owner_user_id, role: 'BUSINESS', eventType: 'BUSINESS_REJECTED',
      title: `Demo application update for ${row.business_name}`, body: reason,
      linkPath: '/business/verification', entityType: 'business', entityId: row.id,
      preferenceCategory: 'approvalUpdates', isDemo: true,
    });
    res.status(200).json({business: row});
  } catch (err) {
    next(err);
  }
}

export async function demoSuspendBusiness(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    const reason = optionalTrimmedString(req.body?.reason, 400) || 'Suspended in demo sandbox.';
    const updated = await queryDb<{id: string; owner_user_id: string; business_name: string; is_suspended: boolean; suspension_reason: string}>(
      `UPDATE businesses SET is_suspended = TRUE, suspended_by_admin_id = $1, suspended_at = NOW(), suspension_reason = $2
       WHERE id = $3 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, owner_user_id, business_name, is_suspended, suspension_reason`,
      [actor.id, reason, businessId],
    );
    if (updated.rows.length === 0) throw new ApiError(404, 'Demo business not found.', 'BUSINESS_NOT_FOUND');
    const row = updated.rows[0];
    await appendDemoAuditLog({adminName: actor.fullName, action: 'SUSPEND_BUSINESS', targetType: 'business', targetId: row.id, details: {reason}});
    await dispatchNotification({
      userId: row.owner_user_id, role: 'BUSINESS', eventType: 'BUSINESS_SUSPENDED',
      title: `${row.business_name} suspended`, body: reason, linkPath: '/business/profile',
      entityType: 'business', entityId: row.id, preferenceCategory: 'approvalUpdates', isDemo: true,
    });
    res.status(200).json({business: row});
  } catch (err) {
    next(err);
  }
}

export async function demoReinstateBusiness(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    const updated = await queryDb<{id: string; owner_user_id: string; business_name: string; is_suspended: boolean; approval_status: string}>(
      `UPDATE businesses SET is_suspended = FALSE, suspended_by_admin_id = NULL, suspended_at = NULL, suspension_reason = NULL
       WHERE id = $1 AND approval_status = 'APPROVED' AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, owner_user_id, business_name, is_suspended, approval_status`,
      [businessId],
    );
    if (updated.rows.length === 0) throw new ApiError(400, 'Only approved demo businesses can be reinstated.', 'CANNOT_REINSTATE');
    const row = updated.rows[0];
    await appendDemoAuditLog({adminName: actor.fullName, action: 'REINSTATE_BUSINESS', targetType: 'business', targetId: row.id});
    await dispatchNotification({
      userId: row.owner_user_id, role: 'BUSINESS', eventType: 'BUSINESS_REINSTATED',
      title: `${row.business_name} reinstated`, body: 'Suspension lifted in demo sandbox.',
      linkPath: '/business/dashboard', entityType: 'business', entityId: row.id, preferenceCategory: 'approvalUpdates', isDemo: true,
    });
    res.status(200).json({business: row});
  } catch (err) {
    next(err);
  }
}

export async function demoStreamAdminVerificationDoc(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const docId = req.params.id;
    if (!isValidUuid(docId)) throw new ApiError(400, 'Invalid document ID.', 'INVALID_ID');
    const docRes = await queryDb<{storage_key: string; original_filename: string; mime_type: string}>(
      `SELECT d.storage_key, d.original_filename, d.mime_type
       FROM business_verification_documents d JOIN businesses b ON b.id = d.business_id
       WHERE d.id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE LIMIT 1`,
      [docId],
    );
    if (docRes.rows.length === 0) throw new ApiError(404, 'Verification document not found.', 'DOC_NOT_FOUND');
    const doc = docRes.rows[0];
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

export async function demoReviewAdminVerificationDoc(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const docId = req.params.id;
    if (!isValidUuid(docId)) throw new ApiError(400, 'Invalid document ID.', 'INVALID_ID');
    const status = typeof req.body?.status === 'string' ? req.body.status.trim().toUpperCase() : '';
    const notes = optionalTrimmedString(req.body?.notes || req.body?.reviewNotes, 400);
    if (!['VERIFIED', 'REJECTED'].includes(status)) throw new ApiError(400, 'Review status must be VERIFIED or REJECTED.', 'INVALID_STATUS');
    if (status === 'REJECTED' && !notes) throw new ApiError(400, 'A reason/note is required when rejecting.', 'MISSING_NOTES');

    const reviewInfo = await withTransaction(async (client) => {
      const upd = await client.query<{id: string; business_id: string; document_type: string; status: string}>(
        `UPDATE business_verification_documents d SET status = $1, review_notes = $2, reviewed_by_admin_id = $3, reviewed_at = NOW()
         FROM businesses b WHERE d.id = $4 AND b.id = d.business_id AND COALESCE(b.is_demo, FALSE) = TRUE
         RETURNING d.id, d.business_id, d.document_type, d.status`,
        [status, notes, actor.id, docId],
      );
      if (upd.rows.length === 0) throw new ApiError(404, 'Demo verification document not found.', 'DOC_NOT_FOUND');
      const doc = upd.rows[0];
      const counts = await client.query<{verified_cnt: string; rejected_cnt: string}>(
        `SELECT COUNT(*) FILTER (WHERE status = 'VERIFIED') AS verified_cnt, COUNT(*) FILTER (WHERE status = 'REJECTED') AS rejected_cnt
         FROM business_verification_documents WHERE business_id = $1`,
        [doc.business_id],
      );
      const nextBizVerif = Number(counts.rows[0]?.verified_cnt || 0) > 0 ? 'VERIFIED' : Number(counts.rows[0]?.rejected_cnt || 0) > 0 ? 'REJECTED' : 'DOCUMENTS_SUBMITTED';
      const bizRes = await client.query<{owner_user_id: string; business_name: string}>(
        `UPDATE businesses SET verification_status = $1 WHERE id = $2 RETURNING owner_user_id, business_name`,
        [nextBizVerif, doc.business_id],
      );
      return {doc, ownerUserId: bizRes.rows[0]?.owner_user_id, nextBizVerif};
    });

    await appendDemoAuditLog({adminName: actor.fullName, action: `DOC_${status}`, targetType: 'verification_document', targetId: docId});
    if (reviewInfo.ownerUserId) {
      await dispatchNotification({
        userId: reviewInfo.ownerUserId, role: 'BUSINESS', eventType: status === 'VERIFIED' ? 'DOC_VERIFIED' : 'DOC_REJECTED',
        title: status === 'VERIFIED' ? 'Demo verification document approved' : 'Demo verification document requires attention',
        body: status === 'VERIFIED' ? `${reviewInfo.doc.document_type.replace(/_/g, ' ')} verified.` : `${reviewInfo.doc.document_type.replace(/_/g, ' ')} rejected: ${notes}`,
        linkPath: '/business/verification', entityType: 'business_verification_document', entityId: docId,
        dedupKey: `demo_doc_review_${docId}_${status}`, preferenceCategory: 'approvalUpdates', isDemo: true,
      });
    }
    res.status(200).json({document: {id: reviewInfo.doc.id, status: reviewInfo.doc.status, reviewNotes: notes, businessVerificationStatus: reviewInfo.nextBizVerif}});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminCustomers(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions = ["u.role = 'CUSTOMER'", 'COALESCE(u.is_demo, FALSE) = TRUE'];
    const params: unknown[] = [];
    if (statusParam === 'ACTIVE') conditions.push('u.is_active = TRUE');
    else if (statusParam === 'INACTIVE') conditions.push('u.is_active = FALSE');
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(u.full_name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(cp.preferred_neighborhood, '') ILIKE $${idx} OR COALESCE(cp.city, '') ILIKE $${idx})`);
    }
    const whereClause = conditions.join(' AND ');
    const countRes = await queryDb<{total: string}>(`SELECT COUNT(*) AS total FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id WHERE ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT u.id, u.full_name, u.email, u.is_active, cp.phone, cp.preferred_neighborhood, cp.city, cp.area, u.created_at,
              (SELECT COUNT(*) FROM orders o WHERE o.customer_user_id = u.id AND COALESCE(o.is_demo, FALSE) = TRUE) AS order_count
       FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id WHERE ${whereClause}
       ORDER BY u.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id, fullName: r.full_name, email: r.email, isActive: r.is_active, phone: r.phone,
        preferredNeighborhood: r.area || r.preferred_neighborhood, city: r.city, reservationCount: Number(r.order_count || 0), createdAt: r.created_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoGetAdminCustomerDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const customerId = req.params.id;
    if (!isValidUuid(customerId)) throw new ApiError(400, 'Invalid customer ID.', 'INVALID_ID');
    const userRes = await queryDb<Record<string, unknown>>(
      `SELECT u.id, u.full_name, u.email, u.is_active, cp.phone, cp.preferred_neighborhood, cp.city, cp.area, cp.country, u.created_at
       FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = TRUE LIMIT 1`,
      [customerId],
    );
    if (userRes.rows.length === 0) throw new ApiError(404, 'Demo customer not found.', 'CUSTOMER_NOT_FOUND');
    const row = userRes.rows[0];
    const ordersRes = await queryDb<Record<string, unknown>>(
      `SELECT o.id, o.order_number, b.business_name, o.subtotal_cents, o.status, o.created_at,
              (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
              COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_user_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE ORDER BY o.created_at DESC LIMIT 15`,
      [customerId],
    );
    const mappedOrders = ordersRes.rows.map((r) => ({
      id: r.id, orderNumber: r.order_number, listingTitle: r.item_summary || 'Surplus Order',
      businessName: r.business_name, quantity: Number(r.total_units || 1), totalPriceCents: Number(r.subtotal_cents),
      status: r.status, reservedAt: r.created_at,
    }));
    res.status(200).json({
      customer: {
        id: row.id, fullName: row.full_name, email: row.email, isActive: row.is_active, phone: row.phone,
        preferredNeighborhood: row.area || row.preferred_neighborhood, city: row.city, country: row.country, createdAt: row.created_at,
      },
      reservations: mappedOrders,
      recentReservations: mappedOrders,
    });
  } catch (err) {
    next(err);
  }
}

export async function demoSetUserActiveStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const targetUserId = req.params.id;
    if (!isValidUuid(targetUserId)) throw new ApiError(400, 'Invalid user ID.', 'INVALID_ID');
    const isActive = Boolean(req.body?.isActive);
    const updated = await queryDb<{id: string; is_active: boolean; role: string}>(
      `UPDATE users SET is_active = $1 WHERE id = $2 AND role <> 'ADMIN' AND COALESCE(is_demo, FALSE) = TRUE RETURNING id, is_active, role`,
      [isActive, targetUserId],
    );
    if (updated.rows.length === 0) throw new ApiError(404, 'Demo user not found.', 'USER_NOT_FOUND');
    await appendDemoAuditLog({adminName: actor.fullName, action: isActive ? 'ACTIVATE_USER' : 'DEACTIVATE_USER', targetType: 'user', targetId: targetUserId});
    res.status(200).json({user: updated.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminListings(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const reg = buildDemoRegionFilter(req.query as Record<string, unknown>, 'b', 1);
    const conditions = ['COALESCE(fl.is_demo, FALSE) = TRUE', reg.clause];
    const params: unknown[] = [...reg.params];
    if (['ACTIVE', 'PAUSED', 'SOLD_OUT', 'ARCHIVED', 'MODERATED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`fl.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(fl.title ILIKE $${idx} OR fl.category ILIKE $${idx} OR b.business_name ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const countRes = await queryDb<{total: string}>(`SELECT COUNT(*) AS total FROM food_listings fl JOIN businesses b ON b.id = fl.business_id ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT fl.*, b.business_name, b.city, b.area, b.neighborhood
       FROM food_listings fl JOIN businesses b ON b.id = fl.business_id ${whereClause}
       ORDER BY fl.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id, title: r.title, category: r.category, description: r.description, ingredients: r.ingredients,
        allergens: r.allergens, handlingNotes: r.handling_notes, preparedAt: r.prepared_at, useByAt: r.use_by_at,
        businessId: r.business_id, businessName: r.business_name, city: r.city, area: r.area || r.neighborhood,
        originalPriceCents: Number(r.original_price_cents), surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity, totalQuantity: r.total_quantity, status: r.status,
        moderationNote: r.moderation_note, pickupStartAt: r.pickup_start_at, pickupEndAt: r.pickup_end_at, createdAt: r.created_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoModerateListing(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    const note = optionalTrimmedString(req.body?.note, 400) || 'Removed by demo platform moderation.';
    const updated = await queryDb<{id: string; business_id: string; title: string; status: string; moderation_note: string}>(
      `UPDATE food_listings SET status = 'MODERATED', moderated_by_admin_id = $1, moderated_at = NOW(), moderation_note = $2
       WHERE id = $3 AND COALESCE(is_demo, FALSE) = TRUE RETURNING id, business_id, title, status, moderation_note`,
      [actor.id, note, listingId],
    );
    if (updated.rows.length === 0) throw new ApiError(404, 'Demo listing not found.', 'LISTING_NOT_FOUND');
    const row = updated.rows[0];
    await appendDemoAuditLog({adminName: actor.fullName, action: 'MODERATE_LISTING', targetType: 'listing', targetId: row.id, details: {note}});
    const ownerRes = await queryDb<{owner_user_id: string}>(`SELECT owner_user_id FROM businesses WHERE id = $1 LIMIT 1`, [row.business_id]);
    if (ownerRes.rows[0]?.owner_user_id) {
      await dispatchNotification({
        userId: ownerRes.rows[0].owner_user_id, role: 'BUSINESS', eventType: 'LISTING_MODERATED',
        title: `Listing moderated: ${row.title}`, body: note, linkPath: '/business/food',
        entityType: 'listing', entityId: row.id, dedupKey: `demo_listing_mod_${row.id}`, isDemo: true,
      });
    }
    res.status(200).json({listing: row});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const reg = buildDemoRegionFilter(req.query as Record<string, unknown>, 'b', 1);
    const conditions = ['COALESCE(o.is_demo, FALSE) = TRUE', reg.clause];
    const params: unknown[] = [...reg.params];
    if (['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(o.order_number ILIKE $${idx} OR b.business_name ILIKE $${idx} OR cu.full_name ILIKE $${idx} OR cu.email ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const countRes = await queryDb<{total: string}>(`SELECT COUNT(*) AS total FROM orders o JOIN businesses b ON b.id = o.business_id JOIN users cu ON cu.id = o.customer_user_id ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT o.id, o.order_number, b.business_name, b.city, b.area, b.neighborhood, cu.full_name AS customer_name, cu.email AS customer_email,
              o.subtotal_cents, o.status, o.payment_status, o.created_at, o.completed_at,
              (SELECT string_agg(oi.title_snapshot || ' x' || oi.quantity::text, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
              COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o JOIN businesses b ON b.id = o.business_id JOIN users cu ON cu.id = o.customer_user_id ${whereClause}
       ORDER BY o.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id, orderNumber: r.order_number, businessName: r.business_name, city: r.city, area: r.area || r.neighborhood,
        customerName: r.customer_name, customerEmail: r.customer_email, listingTitle: r.item_summary || 'Surplus Order',
        quantity: Number(r.total_units || 1), subtotalCents: Number(r.subtotal_cents), status: r.status,
        paymentStatus: r.payment_status, createdAt: r.created_at, completedAt: r.completed_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoCancelAdminOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    const reason = optionalTrimmedString(req.body?.reason, 300) || 'Cancelled by demo administration.';

    const cancelInfo = await withTransaction(async (client) => {
      const lockRes = await client.query<{id: string; order_number: string; customer_user_id: string; status: string; inventory_released_at: string | null; owner_user_id: string}>(
        `SELECT o.id, o.order_number, o.customer_user_id, o.status, o.inventory_released_at, b.owner_user_id
         FROM orders o JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE FOR UPDATE OF o`,
        [orderId],
      );
      if (lockRes.rows.length === 0) throw new ApiError(404, 'Demo order not found.', 'ORDER_NOT_FOUND');
      const ord = lockRes.rows[0];
      if (!['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(ord.status)) throw new ApiError(409, `Cannot cancel order in status ${ord.status}.`, 'INVALID_ORDER_STATE');

      await client.query(`UPDATE orders SET status='CANCELLED', cancelled_at=NOW(), rejection_reason=$1, pickup_code_invalidated_at=COALESCE(pickup_code_invalidated_at, NOW()), inventory_released_at=COALESCE(inventory_released_at, NOW()) WHERE id=$2`, [reason, ord.id]);
      if (ord.inventory_released_at === null) {
        const items = await client.query<{listing_id: string; variant_id: string | null; quantity: number}>(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);
        for (const item of items.rows) await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }
      await client.query(`INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note) VALUES ($1,$2,'CANCELLED',$3,'ADMIN',$4)`, [ord.id, ord.status, actor.id, reason]);
      return ord;
    });

    await appendDemoAuditLog({adminName: actor.fullName, action: 'ADMIN_CANCEL_ORDER', targetType: 'order', targetId: cancelInfo.id, details: {reason}});
    await Promise.all([
      dispatchNotification({userId: cancelInfo.customer_user_id, role: 'CUSTOMER', eventType: 'ADMIN_ORDER_CANCELLED', title: `Order ${cancelInfo.order_number} cancelled`, body: reason, linkPath: `/customer/orders/${cancelInfo.id}`, entityType: 'order', entityId: cancelInfo.id, dedupKey: `demo_admin_cancel_cust_${cancelInfo.id}`, isDemo: true}),
      dispatchNotification({userId: cancelInfo.owner_user_id, role: 'BUSINESS', eventType: 'ADMIN_ORDER_CANCELLED', title: `Admin cancelled order ${cancelInfo.order_number}`, body: reason, linkPath: `/business/orders/${cancelInfo.id}`, entityType: 'order', entityId: cancelInfo.id, dedupKey: `demo_admin_cancel_biz_${cancelInfo.id}`, isDemo: true}),
    ]);
    res.status(200).json({order: {id: cancelInfo.id, status: 'CANCELLED'}});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminCategories(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const state = await getSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []});
    const subsMap = new Map<string, SandboxCategoriesState['subcategories']>();
    for (const s of state.subcategories) {
      const arr = subsMap.get(s.categoryId) || [];
      arr.push(s);
      subsMap.set(s.categoryId, arr);
    }
    res.status(200).json({
      items: [...state.categories]
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
        .map((c) => ({...c, subcategories: (subsMap.get(c.id) || []).sort((a, b) => a.sortOrder - b.sortOrder)})),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoCreateAdminCategory(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    if (!name || name.length < 2) throw new ApiError(400, 'Category name must be at least 2 characters.', 'INVALID_CATEGORY');
    const created = {
      id: crypto.randomUUID(), name, slug: slugify(b.slug ? String(b.slug) : name),
      description: optionalTrimmedString(b.description, 240), iconName: optionalTrimmedString(b.iconName, 40) || 'parcel',
      sortOrder: Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100, isActive: true, createdAt: new Date().toISOString(),
    };
    await updateSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []}, (cur) => ({
      categories: [...cur.categories, created], subcategories: cur.subcategories,
    }));
    res.status(201).json({category: {id: created.id, name: created.name, slug: created.slug}});
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateAdminCategory(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id;
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    if (!name || name.length < 2) throw new ApiError(400, 'Category name is required.', 'INVALID_CATEGORY');
    const nextActive = b.isActive !== false;
    let found = false;
    await updateSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []}, (cur) => ({
      categories: cur.categories.map((c) => {
        if (c.id !== id) return c;
        found = true;
        return {
          ...c, name, description: optionalTrimmedString(b.description, 240),
          iconName: optionalTrimmedString(b.iconName, 40) || 'parcel',
          sortOrder: Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : c.sortOrder,
          isActive: nextActive,
        };
      }),
      subcategories: cur.subcategories,
    }));
    if (!found) throw new ApiError(404, 'Category not found.', 'CATEGORY_NOT_FOUND');
    res.status(200).json({category: {id, name, is_active: nextActive}});
  } catch (err) {
    next(err);
  }
}

export async function demoCreateAdminSubcategory(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const b = req.body || {};
    const categoryId = typeof b.categoryId === 'string' ? b.categoryId : '';
    const name = optionalTrimmedString(b.name, 80);
    if (!categoryId || !name || name.length < 2) throw new ApiError(400, 'Valid categoryId and subcategory name are required.', 'INVALID_INPUT');
    const created = {
      id: crypto.randomUUID(), categoryId, name, slug: slugify(name),
      sortOrder: Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100, isActive: true,
    };
    await updateSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []}, (cur) => ({
      categories: cur.categories, subcategories: [...cur.subcategories, created],
    }));
    res.status(201).json({subcategory: {id: created.id, category_id: created.categoryId, name: created.name, slug: created.slug}});
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateAdminSubcategory(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id;
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    if (!name || name.length < 2) throw new ApiError(400, 'Subcategory name is required.', 'INVALID_INPUT');
    const nextActive = b.isActive !== false;
    let found = false;
    await updateSandboxState<SandboxCategoriesState>('categories', {categories: [], subcategories: []}, (cur) => ({
      categories: cur.categories,
      subcategories: cur.subcategories.map((s) => {
        if (s.id !== id) return s;
        found = true;
        return {...s, name, isActive: nextActive, sortOrder: Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : s.sortOrder};
      }),
    }));
    if (!found) throw new ApiError(404, 'Subcategory not found.', 'SUBCATEGORY_NOT_FOUND');
    res.status(200).json({subcategory: {id, name, is_active: nextActive}});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminLocations(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const locs = await getSandboxState<SandboxLocation[]>('locations', []);
    const levelParam = typeof req.query.level === 'string' ? req.query.level.toUpperCase() : '';
    const parentId = optionalTrimmedString(req.query.parentId, 60);
    const byId = new Map(locs.map((l) => [l.id, l.name]));
    const filtered = locs
      .filter((l) => (!['COUNTRY', 'STATE', 'DISTRICT', 'CITY', 'AREA'].includes(levelParam) || l.level === levelParam))
      .filter((l) => (!parentId || l.parentId === parentId))
      .map((l) => ({...l, parentName: l.parentId ? byId.get(l.parentId) || null : null}));
    res.status(200).json({items: filtered});
  } catch (err) {
    next(err);
  }
}

export async function demoCreateAdminLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const b = req.body || {};
    const level = typeof b.level === 'string' ? b.level.trim().toUpperCase() : '';
    const parentId = optionalTrimmedString(b.parentId, 60);
    const name = optionalTrimmedString(b.name, 120);
    if (!['COUNTRY', 'STATE', 'DISTRICT', 'CITY', 'AREA'].includes(level)) throw new ApiError(400, 'Valid location level is required.', 'INVALID_LEVEL');
    if (!name || name.length < 2) throw new ApiError(400, 'Location name must be at least 2 characters.', 'INVALID_NAME');
    if (level !== 'COUNTRY' && !parentId) throw new ApiError(400, 'Parent location is required.', 'INVALID_PARENT');
    let latitude: number | null = null;
    let longitude: number | null = null;
    if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') {
      if (!isValidCoordinates(b.latitude, b.longitude)) throw new ApiError(400, 'Invalid coordinates.', 'INVALID_COORDINATES');
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const created: SandboxLocation = {
      id: crypto.randomUUID(), parentId: parentId || null, level, name, slug: slugify(name),
      postalCode: optionalTrimmedString(b.postalCode, 24), latitude, longitude, isActive: true, createdAt: new Date().toISOString(),
    };
    await updateSandboxState<SandboxLocation[]>('locations', [], (cur) => [...cur, created]);
    res.status(201).json({location: {id: created.id, level: created.level, name: created.name}});
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateAdminLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id;
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 120);
    if (!name || name.length < 2) throw new ApiError(400, 'Location name is required.', 'INVALID_NAME');
    let latitude: number | null = null;
    let longitude: number | null = null;
    if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') {
      if (!isValidCoordinates(b.latitude, b.longitude)) throw new ApiError(400, 'Invalid coordinates.', 'INVALID_COORDINATES');
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const isActive = b.isActive !== false;
    let found = false;
    await updateSandboxState<SandboxLocation[]>('locations', [], (cur) =>
      cur.map((l) => {
        if (l.id !== id) return l;
        found = true;
        return {...l, name, slug: slugify(name), postalCode: optionalTrimmedString(b.postalCode, 24), latitude, longitude, isActive};
      }),
    );
    if (!found) throw new ApiError(404, 'Location not found.', 'LOCATION_NOT_FOUND');
    res.status(200).json({location: {id, name, is_active: isActive}});
  } catch (err) {
    next(err);
  }
}

export async function demoDeleteAdminLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id;
    let removed = false;
    await updateSandboxState<SandboxLocation[]>('locations', [], (cur) => {
      const nextList = cur.filter((l) => l.id !== id);
      removed = nextList.length !== cur.length;
      return nextList;
    });
    if (!removed) throw new ApiError(404, 'Location not found.', 'LOCATION_NOT_FOUND');
    res.status(200).json({deleted: true, id});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminCities(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const cities = await getSandboxState<SandboxCity[]>('cities', []);
    const [bizRes, lstRes, ordRes] = await Promise.all([
      queryDb<{city_lower: string; total_businesses: string; approved_businesses: string}>(
        `SELECT LOWER(city) AS city_lower, COUNT(*) AS total_businesses, COUNT(*) FILTER (WHERE approval_status = 'APPROVED' AND is_suspended = FALSE) AS approved_businesses
         FROM businesses WHERE COALESCE(is_demo, FALSE) = TRUE GROUP BY LOWER(city)`,
      ),
      queryDb<{city_lower: string; active_listings: string}>(
        `SELECT LOWER(b.city) AS city_lower, COUNT(*) AS active_listings FROM food_listings fl JOIN businesses b ON b.id = fl.business_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE GROUP BY LOWER(b.city)`,
      ),
      queryDb<{city_lower: string; total_orders: string}>(
        `SELECT LOWER(b.city) AS city_lower, COUNT(*) AS total_orders FROM orders o JOIN businesses b ON b.id = o.business_id
         WHERE COALESCE(o.is_demo, FALSE) = TRUE GROUP BY LOWER(b.city)`,
      ),
    ]);
    const bizMap = new Map(bizRes.rows.map((r) => [r.city_lower, r]));
    const lstMap = new Map(lstRes.rows.map((r) => [r.city_lower, Number(r.active_listings || 0)]));
    const ordMap = new Map(ordRes.rows.map((r) => [r.city_lower, Number(r.total_orders || 0)]));

    res.status(200).json({
      items: cities.map((c) => {
        const terms = Array.from(new Set([c.cityName.toLowerCase(), c.canonicalSlug.toLowerCase(), ...c.aliases.map((a) => a.toLowerCase())]));
        let totalBusinesses = 0, approvedBusinesses = 0, activeListings = 0, totalOrders = 0;
        for (const t of terms) {
          const b = bizMap.get(t);
          if (b) { totalBusinesses += Number(b.total_businesses || 0); approvedBusinesses += Number(b.approved_businesses || 0); }
          activeListings += lstMap.get(t) || 0;
          totalOrders += ordMap.get(t) || 0;
        }
        return {...c, metrics: {totalBusinesses, approvedBusinesses, activeListings, totalOrders}};
      }),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoCreateAdminCity(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const b = req.body || {};
    const state = optionalTrimmedString(b.state, 80);
    const cityName = optionalTrimmedString(b.cityName, 120);
    if (!state || !cityName || cityName.length < 2) throw new ApiError(400, 'State and city name are required.', 'INVALID_CITY');
    const lat = Number(b.latitude);
    const lng = Number(b.longitude);
    if (!isValidCoordinates(lat, lng)) throw new ApiError(400, 'Valid latitude and longitude are required.', 'INVALID_COORDINATES');
    const rawAliases = Array.isArray(b.aliases) ? b.aliases : typeof b.aliases === 'string' ? b.aliases.split(',') : [];
    const created: SandboxCity = {
      id: crypto.randomUUID(), country: optionalTrimmedString(b.country, 80) || 'India', state,
      district: optionalTrimmedString(b.district, 80), cityName, canonicalSlug: slugify(cityName),
      aliases: Array.from(new Set([cityName, ...rawAliases.map((a: unknown) => String(a || '').trim()).filter((a: string) => a.length >= 2)])).slice(0, 10),
      latitude: lat, longitude: lng, defaultRadiusKm: Number.isInteger(Number(b.defaultRadiusKm)) ? Math.max(1, Math.min(100, Number(b.defaultRadiusKm))) : 15,
      currencyCode: 'INR', isOperational: Boolean(b.isOperational), launchedAt: b.isOperational ? new Date().toISOString() : null,
      notes: optionalTrimmedString(b.notes, 300),
    };
    await updateSandboxState<SandboxCity[]>('cities', [], (cur) => [...cur, created]);
    res.status(201).json({city: {id: created.id, cityName: created.cityName, isOperational: created.isOperational}});
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateAdminCity(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id;
    const b = req.body || {};
    let updatedCity: SandboxCity | null = null;
    await updateSandboxState<SandboxCity[]>('cities', [], (cur) =>
      cur.map((c) => {
        if (c.id !== id) return c;
        const isOp = typeof b.isOperational === 'boolean' ? b.isOperational : c.isOperational;
        const nextCity: SandboxCity = {
          ...c, isOperational: isOp,
          defaultRadiusKm: b.defaultRadiusKm !== undefined && Number.isInteger(Number(b.defaultRadiusKm)) ? Math.max(1, Math.min(100, Number(b.defaultRadiusKm))) : c.defaultRadiusKm,
          notes: b.notes !== undefined ? optionalTrimmedString(b.notes, 300) : c.notes,
          launchedAt: isOp ? c.launchedAt || new Date().toISOString() : c.launchedAt,
        };
        updatedCity = nextCity;
        return nextCity;
      }),
    );
    if (!updatedCity) throw new ApiError(404, 'City coverage record not found.', 'CITY_NOT_FOUND');
    const c = updatedCity as SandboxCity;
    res.status(200).json({city: {id: c.id, cityName: c.cityName, isOperational: c.isOperational, defaultRadiusKm: c.defaultRadiusKm, launchedAt: c.launchedAt}});
  } catch (err) {
    next(err);
  }
}

export async function demoAddAdminCityArea(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const cityId = req.params.id;
    const b = req.body || {};
    const areaName = optionalTrimmedString(b.name, 120);
    if (!areaName || areaName.length < 2) throw new ApiError(400, 'Area name must be at least 2 characters.', 'INVALID_AREA_NAME');
    const cities = await getSandboxState<SandboxCity[]>('cities', []);
    const cityRow = cities.find((c) => c.id === cityId);
    if (!cityRow) throw new ApiError(404, 'City not found.', 'CITY_NOT_FOUND');

    let geoCityId: string | null = null;
    await updateSandboxState<SandboxLocation[]>('locations', [], (locs) => {
      const nextLocs = [...locs];
      let cityLoc = nextLocs.find((l) => l.level === 'CITY' && l.slug === cityRow.canonicalSlug);
      if (!cityLoc) {
        cityLoc = {id: crypto.randomUUID(), parentId: null, level: 'CITY', name: cityRow.cityName, slug: cityRow.canonicalSlug, postalCode: null, latitude: cityRow.latitude, longitude: cityRow.longitude, isActive: true, createdAt: new Date().toISOString()};
        nextLocs.push(cityLoc);
      }
      geoCityId = cityLoc.id;
      return nextLocs;
    });

    const newArea: SandboxLocation = {
      id: crypto.randomUUID(), parentId: geoCityId, level: 'AREA', name: areaName, slug: slugify(areaName),
      postalCode: optionalTrimmedString(b.postalCode, 24),
      latitude: isValidCoordinates(b.latitude, b.longitude) ? Number(b.latitude) : null,
      longitude: isValidCoordinates(b.latitude, b.longitude) ? Number(b.longitude) : null,
      isActive: true, createdAt: new Date().toISOString(),
    };
    await updateSandboxState<SandboxLocation[]>('locations', [], (locs) => [...locs, newArea]);
    res.status(201).json({area: {id: newArea.id, name: newArea.name, slug: newArea.slug, postal_code: newArea.postalCode}});
  } catch (err) {
    next(err);
  }
}

export async function demoDeleteAdminCityArea(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const areaId = req.params.id;
    let removed = false;
    await updateSandboxState<SandboxLocation[]>('locations', [], (locs) => {
      const next = locs.filter((l) => !(l.id === areaId && l.level === 'AREA'));
      removed = next.length !== locs.length;
      return next;
    });
    if (!removed) throw new ApiError(404, 'Area not found.', 'AREA_NOT_FOUND');
    res.status(200).json({deleted: true, id: areaId});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminDirectoryEntries(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const entries = await getSandboxState<SandboxDirectoryEntry[]>('directory', []);
    const city = optionalTrimmedString(req.query.city, 120);
    const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const locStatus = typeof req.query.locationStatus === 'string' ? req.query.locationStatus.toUpperCase() : 'ALL';
    const items = entries.filter((e) => {
      if (city && city !== 'All' && e.city.toLowerCase() !== city.toLowerCase()) return false;
      if (status && status !== 'ALL' && e.directoryStatus !== status) return false;
      if (locStatus && locStatus !== 'ALL' && e.locationVerificationStatus !== locStatus) return false;
      return true;
    });
    res.status(200).json({items});
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateAdminDirectoryEntry(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id;
    const b = req.body || {};
    let updated: SandboxDirectoryEntry | null = null;
    await updateSandboxState<SandboxDirectoryEntry[]>('directory', [], (entries) =>
      entries.map((e) => {
        if (e.id !== id) return e;
        const nextEntry: SandboxDirectoryEntry = {
          ...e,
          directoryStatus: typeof b.directoryStatus === 'string' ? b.directoryStatus : e.directoryStatus,
          locationVerificationStatus: typeof b.locationVerificationStatus === 'string' ? b.locationVerificationStatus : e.locationVerificationStatus,
          streetAddress: optionalTrimmedString(b.streetAddress || b.addressLine, 280) || e.streetAddress,
          area: optionalTrimmedString(b.area, 120) || e.area,
          sourceEvidenceNote: b.sourceEvidenceNote !== undefined ? optionalTrimmedString(b.sourceEvidenceNote, 1000) : e.sourceEvidenceNote,
          displayPhonePublic: b.displayPhonePublic !== undefined ? optionalTrimmedString(b.displayPhonePublic, 40) : e.displayPhonePublic,
          latitude: isValidCoordinates(b.latitude, b.longitude) ? Number(Number(b.latitude).toFixed(6)) : e.latitude,
          longitude: isValidCoordinates(b.latitude, b.longitude) ? Number(Number(b.longitude).toFixed(6)) : e.longitude,
          updatedAt: new Date().toISOString(),
        };
        updated = nextEntry;
        return nextEntry;
      }),
    );
    if (!updated) throw new ApiError(404, 'Directory entry not found.', 'NOT_FOUND');
    const r = updated as SandboxDirectoryEntry;
    res.status(200).json({
      entry: {
        id: r.id, businessName: r.businessName, directoryStatus: r.directoryStatus,
        locationVerificationStatus: r.locationVerificationStatus, latitude: r.latitude, longitude: r.longitude,
        placeId: r.placeId, formattedAddress: r.formattedAddress, sourceEvidenceNote: r.sourceEvidenceNote,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function demoRegeocodeAdminDirectoryEntry(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = req.params.id;
    const entries = await getSandboxState<SandboxDirectoryEntry[]>('directory', []);
    const row = entries.find((e) => e.id === id);
    if (!row) throw new ApiError(404, 'Directory entry not found.', 'NOT_FOUND');
    const queryStr = optionalTrimmedString(req.body?.addressQuery, 300) || `${row.businessName}, ${row.streetAddress}, ${row.area}, ${row.city}, ${row.state} ${row.postalCode || ''}, India`;
    const geoResults = await forwardGeocodeAddress(queryStr, 'IN');
    const geo = Array.isArray(geoResults) ? geoResults.find((g) => g.latitude !== null && g.longitude !== null) || geoResults[0] : null;
    if (!geo || geo.latitude === null || geo.longitude === null) throw new ApiError(422, 'No geocoding match found.', 'GEOCODE_NO_MATCH');
    const nextLocStatus = row.locationVerificationStatus === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : 'ADDRESS_GEOCODED';
    await updateSandboxState<SandboxDirectoryEntry[]>('directory', [], (cur) =>
      cur.map((e) => (e.id === id ? {...e, latitude: geo.latitude, longitude: geo.longitude, formattedAddress: geo.formattedAddress, placeId: geo.placeId, locationVerificationStatus: nextLocStatus, geocodeSource: 'GOOGLE_GEOCODING_V4'} : e)),
    );
    res.status(200).json({entry: {id, latitude: geo.latitude, longitude: geo.longitude, formattedAddress: geo.formattedAddress, placeId: geo.placeId, locationVerificationStatus: nextLocStatus, geocodeSource: 'GOOGLE_GEOCODING_V4'}});
  } catch (err) {
    next(err);
  }
}

export async function demoAdminResetDemoData(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await resetDemoEnvironment();
    res.status(200).json({reset: true, ...result});
  } catch (err) {
    next(err);
  }
}

export async function demoGetAdminPointsOverview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const q = optionalTrimmedString(req.query.q, 80);
    const [config, auditLogs, ledgerRes, customersRes] = await Promise.all([
      getSandboxState<SandboxPointsConfig>('points_config', DEFAULT_POINTS_CFG),
      getSandboxState<SandboxAuditLog[]>('audit_logs', []),
      queryDb<Record<string, unknown>>(
        `SELECT pl.id, pl.user_id, u.full_name AS user_name, u.email AS user_email, pl.delta, pl.event_type, pl.order_id, pl.note, pl.created_at
         FROM points_ledger pl JOIN users u ON u.id = pl.user_id
         WHERE COALESCE(u.is_demo, FALSE) = TRUE AND COALESCE(pl.is_demo, FALSE) = TRUE
         ORDER BY pl.created_at DESC LIMIT 30`,
      ),
      queryDb<Record<string, unknown>>(
        `SELECT u.id, u.full_name, u.email,
                COALESCE((SELECT SUM(pl.delta) FROM points_ledger pl WHERE pl.user_id = u.id AND COALESCE(pl.is_demo, FALSE) = TRUE), 0) AS balance,
                (SELECT COUNT(*) FROM orders o WHERE o.customer_user_id = u.id AND o.status = 'COMPLETED' AND COALESCE(o.is_demo, FALSE) = TRUE) AS completed_orders
         FROM users u
         WHERE u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = TRUE
           AND ($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%')
         ORDER BY balance DESC, u.created_at DESC LIMIT 15`,
        [q],
      ),
    ]);
    res.status(200).json({
      config,
      recentLedger: ledgerRes.rows.map((r) => ({
        id: r.id, userId: r.user_id, userName: r.user_name, userEmail: r.user_email, delta: Number(r.delta),
        eventType: r.event_type, orderId: r.order_id, note: r.note, createdAt: r.created_at,
      })),
      auditLogs,
      customers: customersRes.rows.map((c) => ({
        id: c.id, fullName: c.full_name, email: c.email, pointsBalance: Number(c.balance || 0), completedOrders: Number(c.completed_orders || 0),
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoUpdateAdminPointsConfig(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const b = req.body || {};
    const pointsPerCompletedOrder = Number(b.pointsPerCompletedOrder);
    const pointsPer100Inr = Number(b.pointsPer100Inr);
    const referralBonusPoints = Number(b.referralBonusPoints);
    const minOrderCentsForPoints = Number(b.minOrderCentsForPoints);
    if (!Number.isInteger(pointsPerCompletedOrder) || pointsPerCompletedOrder < 0 || pointsPerCompletedOrder > 500 ||
        !Number.isInteger(pointsPer100Inr) || pointsPer100Inr < 0 || pointsPer100Inr > 500 ||
        !Number.isInteger(referralBonusPoints) || referralBonusPoints < 0 || referralBonusPoints > 1000 ||
        !Number.isInteger(minOrderCentsForPoints) || minOrderCentsForPoints < 0 || minOrderCentsForPoints > 500000) {
      throw new ApiError(400, 'All points configuration parameters must be valid non-negative integers.', 'INVALID_POINTS_CONFIG');
    }
    const updated: SandboxPointsConfig = {
      id: 'demo-points-cfg', pointsPerCompletedOrder, pointsPer100Inr, referralBonusPoints,
      minOrderCentsForPoints, updatedAt: new Date().toISOString(),
    };
    await updateSandboxState<SandboxPointsConfig>('points_config', DEFAULT_POINTS_CFG, () => updated);
    await appendDemoAuditLog({adminName: actor.fullName, action: 'UPDATE_POINTS_CONFIG', targetType: 'points_config', targetId: updated.id, details: updated as unknown as Record<string, unknown>});
    res.status(200).json({config: updated});
  } catch (err) {
    next(err);
  }
}

export async function demoAdjustAdminCustomerPoints(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const targetUserId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    const delta = Number(req.body?.delta);
    const note = optionalTrimmedString(req.body?.note || req.body?.reason, 240);
    if (!isValidUuid(targetUserId)) throw new ApiError(400, 'Valid customer user ID is required.', 'INVALID_USER_ID');
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 50000) throw new ApiError(400, 'Points delta must be non-zero integer (-50000 to 50000).', 'INVALID_POINTS_DELTA');
    if (!note || note.length < 4) throw new ApiError(400, 'Audit note of at least 4 characters is required.', 'MISSING_AUDIT_NOTE');

    const adjustment = await withTransaction(async (client) => {
      const userRes = await client.query<{id: string; full_name: string}>(
        `SELECT id, full_name FROM users WHERE id = $1 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`,
        [targetUserId],
      );
      if (userRes.rows.length === 0) throw new ApiError(404, 'Demo user not found.', 'USER_NOT_FOUND');
      const balRes = await client.query<{balance: string}>(
        `SELECT COALESCE(SUM(delta), 0) AS balance FROM points_ledger WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE`,
        [targetUserId],
      );
      const currentBalance = Number(balRes.rows[0]?.balance || 0);
      if (currentBalance + delta < 0) throw new ApiError(409, `Adjustment would drop balance below zero (current: ${currentBalance} pts).`, 'NEGATIVE_BALANCE_DISALLOWED');

      const ledgerIns = await client.query<{id: string; created_at: string}>(
        `INSERT INTO points_ledger (user_id, delta, event_type, note, created_by_admin_id, is_demo) VALUES ($1,$2,'ADMIN_ADJUSTMENT',$3,$4,TRUE) RETURNING id, created_at`,
        [targetUserId, delta, note, actor.id],
      );
      return {
        ledgerEntryId: ledgerIns.rows[0].id, userId: targetUserId, userName: userRes.rows[0].full_name,
        delta, newBalance: currentBalance + delta, note, createdAt: ledgerIns.rows[0].created_at,
      };
    });

    await appendDemoAuditLog({adminName: actor.fullName, action: 'ADJUST_USER_POINTS', targetType: 'user', targetId: targetUserId, details: {delta, newBalance: adjustment.newBalance, note}});
    await dispatchNotification({
      userId: targetUserId, role: 'CUSTOMER', eventType: 'POINTS_ADJUSTED',
      title: delta > 0 ? `+${delta} TAVLO Points credited` : `${delta} TAVLO Points adjusted`,
      body: `${note} (Current demo balance: ${adjustment.newBalance} pts)`,
      linkPath: '/customer/points', entityType: 'points_ledger', entityId: adjustment.ledgerEntryId,
      dedupKey: `demo_pts_adj_${adjustment.ledgerEntryId}`, preferenceCategory: 'orderUpdates', isDemo: true,
    });
    res.status(201).json({adjustment});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminWaitlistRequests(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const entries = await getSandboxState<SandboxWaitlistEntry[]>('waitlist', []);
    const grouped = new Map<string, {cityName: string; stateName: string | null; requestCount: number; latestAt: string}>();
    for (const w of entries) {
      const k = w.cityName.toLowerCase();
      const prev = grouped.get(k);
      if (!prev) grouped.set(k, {cityName: w.cityName, stateName: w.stateName, requestCount: 1, latestAt: w.createdAt});
      else {
        prev.requestCount += 1;
        if (w.createdAt > prev.latestAt) prev.latestAt = w.createdAt;
      }
    }
    res.status(200).json({
      summary: Array.from(grouped.values()).sort((a, b) => b.requestCount - a.requestCount),
      requests: entries.slice(0, 40),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminAnnouncements(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT pa.*, u.full_name AS author_name FROM platform_announcements pa JOIN users u ON u.id = pa.created_by_admin_id
       WHERE COALESCE(pa.is_demo, FALSE) = TRUE ORDER BY pa.created_at DESC LIMIT 30`,
    );
    res.status(200).json({
      items: rowsRes.rows.map((a) => ({
        id: a.id, title: a.title, body: a.body, targetRole: a.target_role, targetCountry: a.target_country,
        targetState: a.target_state, targetCity: a.target_city, targetArea: a.target_area,
        expiresAt: a.expires_at, createdAt: a.created_at, authorName: a.author_name,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function demoCreateAdminAnnouncement(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actor = resolveDemoRequestUser(req);
    const b = req.body || {};
    const title = optionalTrimmedString(b.title, 160);
    const bodyText = optionalTrimmedString(b.body, 800);
    const targetRole = typeof b.targetRole === 'string' && ['ALL', 'CUSTOMER', 'BUSINESS'].includes(b.targetRole.toUpperCase()) ? b.targetRole.toUpperCase() : 'ALL';
    if (!isNonEmptyString(title, 160) || title.length < 2 || !isNonEmptyString(bodyText, 800)) {
      throw new ApiError(400, 'Announcement title and message are required.', 'INVALID_ANNOUNCEMENT');
    }
    const targetCountry = optionalTrimmedString(b.targetCountry, 80);
    const targetState = optionalTrimmedString(b.targetState, 80);
    const targetCity = optionalTrimmedString(b.targetCity, 120);
    const targetArea = optionalTrimmedString(b.targetArea, 120);

    const ins = await queryDb<{id: string; created_at: string}>(
      `INSERT INTO platform_announcements (created_by_admin_id, title, body, target_role, target_country, target_state, target_city, target_area, is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE) RETURNING id, created_at`,
      [actor.id, title, bodyText, targetRole, targetCountry, targetState, targetCity, targetArea],
    );
    const announcementId = ins.rows[0].id;
    const recipients = await queryDb<{id: string; role: 'CUSTOMER' | 'BUSINESS'}>(
      `SELECT DISTINCT u.id, u.role FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id LEFT JOIN businesses b ON b.owner_user_id = u.id
       WHERE u.is_active = TRUE AND COALESCE(u.is_demo, FALSE) = TRUE AND u.role IN ('CUSTOMER', 'BUSINESS')
         AND ($1 = 'ALL' OR u.role = $1)
         AND ($2::text IS NULL OR LOWER(COALESCE(cp.country, b.country, '')) = LOWER($2))
         AND ($3::text IS NULL OR LOWER(COALESCE(cp.state, b.state, '')) = LOWER($3))
         AND ($4::text IS NULL OR LOWER(COALESCE(cp.city, b.city, '')) = LOWER($4))
         AND ($5::text IS NULL OR LOWER(COALESCE(cp.area, cp.preferred_neighborhood, b.area, b.neighborhood, '')) = LOWER($5))
       LIMIT 100`,
      [targetRole, targetCountry, targetState, targetCity, targetArea],
    );
    await Promise.all(
      recipients.rows.map((u) =>
        dispatchNotification({
          userId: u.id, role: u.role, eventType: 'PLATFORM_ANNOUNCEMENT', title, body: bodyText,
          linkPath: u.role === 'BUSINESS' ? '/business/dashboard' : '/customer/dashboard',
          entityType: 'announcement', entityId: announcementId, dedupKey: `demo_announce_${announcementId}`,
          preferenceCategory: 'announcements', isDemo: true,
        }),
      ),
    );
    res.status(201).json({announcement: {id: announcementId, title, body: bodyText, targetRole, recipientCount: recipients.rows.length, createdAt: ins.rows[0].created_at}});
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminReservations(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions = ['COALESCE(r.is_demo, FALSE) = TRUE', 'COALESCE(b.is_demo, FALSE) = TRUE'];
    const params: unknown[] = [];
    if (['RESERVED', 'COMPLETED', 'CANCELLED', 'EXPIRED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR b.business_name ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const countRes = await queryDb<{total: string}>(`SELECT COUNT(*) AS total FROM reservations r JOIN food_listings fl ON fl.id = r.listing_id JOIN businesses b ON b.id = r.business_id JOIN users u ON u.id = r.customer_user_id ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT r.id, fl.title AS listing_title, b.business_name, u.full_name AS customer_name, u.email AS customer_email,
              r.quantity, r.total_price_cents, r.status, r.reserved_at, r.completed_at
       FROM reservations r JOIN food_listings fl ON fl.id = r.listing_id JOIN businesses b ON b.id = r.business_id JOIN users u ON u.id = r.customer_user_id
       ${whereClause} ORDER BY r.reserved_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id, listingTitle: r.listing_title, businessName: r.business_name, customerName: r.customer_name,
        customerEmail: r.customer_email, quantity: r.quantity, totalPriceCents: Number(r.total_price_cents),
        status: r.status, reservedAt: r.reserved_at, completedAt: r.completed_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}

export async function demoListAdminPickupLogs(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const outcomeParam = typeof req.query.outcome === 'string' ? req.query.outcome.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions = ['COALESCE(b.is_demo, FALSE) = TRUE', 'COALESCE(pvl.is_demo, FALSE) = TRUE'];
    const params: unknown[] = [];
    if (['VERIFIED', 'INVALID_CODE', 'ALREADY_USED', 'EXPIRED', 'CANCELLED'].includes(outcomeParam)) {
      params.push(outcomeParam);
      conditions.push(`pvl.outcome = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(b.business_name ILIKE $${idx} OR au.email ILIKE $${idx} OR COALESCE(fl.title, '') ILIKE $${idx} OR COALESCE(o.order_number, pvl.reservation_id::text, '') ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total FROM pickup_verification_logs pvl JOIN businesses b ON b.id = pvl.business_id JOIN users au ON au.id = pvl.attempted_by_user_id
       LEFT JOIN reservations r ON r.id = pvl.reservation_id LEFT JOIN food_listings fl ON fl.id = r.listing_id LEFT JOIN orders o ON o.id = pvl.order_id ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb<Record<string, unknown>>(
      `SELECT pvl.id, b.business_name, au.email AS actor_email, pvl.reservation_id, pvl.order_id, o.order_number,
              COALESCE(fl.title, (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = pvl.order_id)) AS listing_title,
              pvl.outcome, pvl.created_at
       FROM pickup_verification_logs pvl JOIN businesses b ON b.id = pvl.business_id JOIN users au ON au.id = pvl.attempted_by_user_id
       LEFT JOIN reservations r ON r.id = pvl.reservation_id LEFT JOIN food_listings fl ON fl.id = r.listing_id LEFT JOIN orders o ON o.id = pvl.order_id
       ${whereClause} ORDER BY pvl.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id, businessName: r.business_name, actorEmail: r.actor_email, reservationId: r.reservation_id,
        orderId: r.order_id, orderNumber: r.order_number, listingTitle: r.listing_title, outcome: r.outcome, createdAt: r.created_at,
      })),
      pagination: {page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))},
    });
  } catch (err) {
    next(err);
  }
}
