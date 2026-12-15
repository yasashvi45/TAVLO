import type {NextFunction, Response} from 'express';
import {queryDb} from '../config/db.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {dispatchNotification} from '../services/notificationService.ts';
import {expireOverdueReservations} from '../services/reservationLifecycle.ts';
import {isValidUuid, optionalTrimmedString, parsePositiveInt} from '../utils/validation.ts';

function buildRegionFilter(
  query: Record<string, unknown>,
  alias = 'b',
  startIndex = 1,
): {clause: string; params: unknown[]} {
  const country = optionalTrimmedString(query.country, 80);
  const state = optionalTrimmedString(query.state, 80);
  const city = optionalTrimmedString(query.city, 120);
  const area = optionalTrimmedString(query.area, 120);

  const conds: string[] = [];
  const params: unknown[] = [];

  if (country && country !== 'All') {
    params.push(country);
    conds.push(`LOWER(${alias}.country) = LOWER($${startIndex + params.length - 1})`);
  }
  if (state && state !== 'All') {
    params.push(state);
    conds.push(`LOWER(COALESCE(${alias}.state, '')) = LOWER($${startIndex + params.length - 1})`);
  }
  if (city && city !== 'All') {
    params.push(city);
    conds.push(`LOWER(${alias}.city) = LOWER($${startIndex + params.length - 1})`);
  }
  if (area && area !== 'All') {
    params.push(area);
    conds.push(
      `LOWER(COALESCE(${alias}.area, ${alias}.neighborhood)) = LOWER($${startIndex + params.length - 1})`,
    );
  }

  const baseDemoClause = 'COALESCE(' + alias + '.is_demo, FALSE) = FALSE';
  const allConds = [baseDemoClause, ...conds];

  return {
    clause: allConds.join(' AND '),
    params,
  };
}

export async function getAdminOverview(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await expireOverdueReservations();
    const reg = buildRegionFilter(req.query as Record<string, unknown>, 'b', 1);

    const statsRes = await queryDb<{
      total_customers: string;
      total_businesses: string;
      pending_approvals: string;
      approved_businesses: string;
      suspended_businesses: string;
      total_listings: string;
      active_listings: string;
      total_orders: string;
      completed_pickups: string;
      cancelled_orders: string;
      portions_rescued: string;
      total_savings_cents: string;
      completed_revenue_cents: string;
      pending_docs_count: string;
      open_support_tickets: string;
      active_cities_count: string;
      active_areas_count: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = FALSE) AS total_customers,
         (SELECT COUNT(*) FROM businesses b WHERE ${reg.clause}) AS total_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'PENDING' AND ${reg.clause}) AS pending_approvals,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND ${reg.clause}) AS approved_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.is_suspended = TRUE AND ${reg.clause}) AS suspended_businesses,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE ${reg.clause}) AS total_listings,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE fl.status = 'ACTIVE' AND fl.pickup_end_at > NOW() AND ${reg.clause}) AS active_listings,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE ${reg.clause}) AS total_orders,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'COMPLETED' AND ${reg.clause}) AS completed_pickups,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status IN ('CANCELLED', 'REJECTED') AND ${reg.clause}) AS cancelled_orders,
         (SELECT COALESCE(SUM(oi.quantity), 0)
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS portions_rescued,
         (SELECT COALESCE(SUM(o.savings_cents), 0)
          FROM orders o JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS total_savings_cents,
         (SELECT COALESCE(SUM(o.subtotal_cents), 0)
          FROM orders o JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS completed_revenue_cents,
         (SELECT COUNT(*)
          FROM business_verification_documents d
          JOIN businesses b ON b.id = d.business_id
          WHERE d.status = 'UPLOADED' AND ${reg.clause}
         ) AS pending_docs_count,
         (SELECT COUNT(*)
          FROM support_tickets st
          WHERE COALESCE(st.is_demo, FALSE) = FALSE
            AND st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_USER')
         ) AS open_support_tickets,
         (SELECT COUNT(*) FROM geo_locations WHERE level = 'CITY' AND is_active = TRUE) AS active_cities_count,
         (SELECT COUNT(*) FROM geo_locations WHERE level = 'AREA' AND is_active = TRUE) AS active_areas_count`,
      reg.params,
    );

    const [pendingQueueRes, recentOrdersRes, auditLogsRes] = await Promise.all([
      queryDb<{
        id: string;
        business_name: string;
        category: string;
        neighborhood: string;
        area: string | null;
        city: string;
        verification_status: string;
        owner_name: string;
        created_at: string;
      }>(
        `SELECT b.id, b.business_name, b.category, b.neighborhood, b.area, b.city,
                b.verification_status, u.full_name AS owner_name, b.created_at
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'PENDING' AND ${reg.clause}
         ORDER BY b.created_at ASC
         LIMIT 6`,
        reg.params,
      ),
      queryDb<{
        id: string;
        order_number: string;
        business_name: string;
        customer_name: string;
        subtotal_cents: string;
        status: string;
        created_at: string;
        item_summary: string | null;
        total_units: string;
      }>(
        `SELECT
           o.id,
           o.order_number,
           b.business_name,
           u.full_name AS customer_name,
           o.subtotal_cents,
           o.status,
           o.created_at,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
           COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         JOIN users u ON u.id = o.customer_user_id
         WHERE ${reg.clause}
         ORDER BY o.created_at DESC
         LIMIT 6`,
        reg.params,
      ),
      queryDb<{
        id: string;
        action: string;
        target_type: string;
        target_id: string | null;
        admin_name: string;
        created_at: string;
      }>(
        `SELECT al.id, al.action, al.target_type, al.target_id, u.full_name AS admin_name, al.created_at
         FROM admin_audit_logs al
         JOIN users u ON u.id = al.admin_user_id
         WHERE COALESCE(u.is_demo, FALSE) = FALSE
         ORDER BY al.created_at DESC
         LIMIT 6`,
      ),
    ]);

    const s = statsRes.rows[0];
    res.status(200).json({
      stats: {
        totalCustomers: Number(s?.total_customers || 0),
        totalBusinesses: Number(s?.total_businesses || 0),
        pendingApprovals: Number(s?.pending_approvals || 0),
        approvedBusinesses: Number(s?.approved_businesses || 0),
        suspendedBusinesses: Number(s?.suspended_businesses || 0),
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        totalReservations: Number(s?.total_orders || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        cancelledReservations: Number(s?.cancelled_orders || 0),
        portionsRescued: Number(s?.portions_rescued || 0),
        totalSavingsCents: Number(s?.total_savings_cents || 0),
        completedRevenueCents: Number(s?.completed_revenue_cents || 0),
        pendingDocsCount: Number(s?.pending_docs_count || 0),
        openSupportTickets: Number(s?.open_support_tickets || 0),
        activeCitiesCount: Number(s?.active_cities_count || 0),
        activeAreasCount: Number(s?.active_areas_count || 0),
      },
      pendingQueue: pendingQueueRes.rows.map((row) => ({
        id: row.id,
        businessName: row.business_name,
        category: row.category,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        verificationStatus: row.verification_status,
        ownerName: row.owner_name,
        createdAt: row.created_at,
      })),
      recentReservations: recentOrdersRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        listingTitle: row.item_summary || 'Surplus Order',
        businessName: row.business_name,
        customerName: row.customer_name,
        quantity: Number(row.total_units || 1),
        totalPriceCents: Number(row.subtotal_cents),
        status: row.status,
        reservedAt: row.created_at,
      })),
      recentAuditActivity: auditLogsRes.rows.map((a) => ({
        id: a.id,
        action: a.action,
        targetType: a.target_type,
        targetId: a.target_id,
        adminName: a.admin_name,
        createdAt: a.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function listAdminBusinesses(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const reg = buildRegionFilter(req.query as Record<string, unknown>, 'b', 1);
    const conditions: string[] = reg.clause === '1=1' ? [] : [reg.clause];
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
      conditions.push(
        `(b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.category ILIKE $${idx} OR b.neighborhood ILIKE $${idx} OR b.city ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      owner_user_id: string;
      owner_name: string;
      owner_email: string;
      owner_active: boolean;
      business_name: string;
      display_name: string | null;
      category: string;
      contact_phone: string | null;
      fssai_license_number: string | null;
      street_address: string;
      neighborhood: string;
      area: string | null;
      city: string;
      state: string | null;
      country: string;
      verification_status: string;
      approval_status: string;
      rejection_reason: string | null;
      reviewed_at: string | null;
      is_suspended: boolean;
      suspension_reason: string | null;
      suspended_at: string | null;
      created_at: string;
      listing_count: string;
      docs_count: string;
    }>(
      `SELECT
         b.*,
         u.full_name AS owner_name,
         u.email AS owner_email,
         u.is_active AS owner_active,
         (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id) AS listing_count,
         (SELECT COUNT(*) FROM business_verification_documents d WHERE d.business_id = b.id) AS docs_count
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       ${whereClause}
       ORDER BY
         CASE WHEN b.approval_status = 'PENDING' THEN 0 ELSE 1 END,
         b.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        ownerUserId: row.owner_user_id,
        ownerName: row.owner_name,
        ownerEmail: row.owner_email,
        ownerActive: row.owner_active,
        businessName: row.business_name,
        displayName: row.display_name,
        category: row.category,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        state: row.state,
        country: row.country,
        verificationStatus: row.verification_status,
        approvalStatus: row.approval_status,
        rejectionReason: row.rejection_reason,
        reviewedAt: row.reviewed_at,
        isSuspended: row.is_suspended,
        suspensionReason: row.suspension_reason,
        suspendedAt: row.suspended_at,
        listingCount: Number(row.listing_count || 0),
        docsCount: Number(row.docs_count || 0),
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

export async function getAdminBusinessDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    }

    const bizRes = await queryDb<{
      id: string;
      owner_user_id: string;
      owner_name: string;
      owner_email: string;
      owner_active: boolean;
      business_name: string;
      display_name: string | null;
      category: string;
      description: string | null;
      contact_phone: string | null;
      fssai_license_number: string | null;
      street_address: string;
      neighborhood: string;
      area: string | null;
      city: string;
      state: string | null;
      country: string;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
      verification_status: string;
      approval_status: string;
      rejection_reason: string | null;
      reviewed_at: string | null;
      is_suspended: boolean;
      suspension_reason: string | null;
      suspended_at: string | null;
      created_at: string;
    }>(
      `SELECT
         b.*,
         u.full_name AS owner_name,
         u.email AS owner_email,
         u.is_active AS owner_active
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       WHERE b.id = $1
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [businessId],
    );

    if (bizRes.rows.length === 0) {
      throw new ApiError(404, 'Business not found.', 'BUSINESS_NOT_FOUND');
    }

    const row = bizRes.rows[0];

    const [statsRes, listingsRes, docsRes] = await Promise.all([
      queryDb<{
        total_listings: string;
        active_listings: string;
        total_reservations: string;
        completed_pickups: string;
        completed_revenue_cents: string;
      }>(
        `SELECT
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1) AS total_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1) AS total_reservations,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_pickups,
           (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_revenue_cents`,
        [businessId],
      ),
      queryDb<{
        id: string;
        title: string;
        category: string;
        surplus_price_cents: string;
        remaining_quantity: number;
        total_quantity: number;
        status: string;
        pickup_end_at: string;
      }>(
        `SELECT id, title, category, surplus_price_cents, remaining_quantity, total_quantity, status, pickup_end_at
         FROM food_listings
         WHERE business_id = $1
         ORDER BY created_at DESC
         LIMIT 10`,
        [businessId],
      ),
      queryDb<{
        id: string;
        document_type: string;
        document_number: string | null;
        original_filename: string;
        mime_type: string;
        file_size_bytes: number;
        status: string;
        review_notes: string | null;
        created_at: string;
      }>(
        `SELECT id, document_type, document_number, original_filename, mime_type,
                file_size_bytes, status, review_notes, created_at
         FROM business_verification_documents
         WHERE business_id = $1
         ORDER BY created_at DESC`,
        [businessId],
      ),
    ]);

    const s = statsRes.rows[0];
    const mappedListings = listingsRes.rows.map((l) => ({
      id: l.id,
      title: l.title,
      category: l.category,
      surplusPriceCents: Number(l.surplus_price_cents),
      remainingQuantity: l.remaining_quantity,
      totalQuantity: l.total_quantity,
      status: l.status,
      pickupEndAt: l.pickup_end_at,
    }));

    res.status(200).json({
      business: {
        id: row.id,
        ownerUserId: row.owner_user_id,
        ownerName: row.owner_name,
        ownerEmail: row.owner_email,
        ownerActive: row.owner_active,
        businessName: row.business_name,
        displayName: row.display_name,
        category: row.category,
        description: row.description,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
        verificationStatus: row.verification_status,
        approvalStatus: row.approval_status,
        rejectionReason: row.rejection_reason,
        reviewedAt: row.reviewed_at,
        isSuspended: row.is_suspended,
        suspensionReason: row.suspension_reason,
        suspendedAt: row.suspended_at,
        createdAt: row.created_at,
      },
      stats: {
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        totalReservations: Number(s?.total_reservations || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        completedRevenueCents: Number(s?.completed_revenue_cents || 0),
      },
      listings: mappedListings,
      recentListings: mappedListings,
      verificationDocuments: docsRes.rows.map((d) => ({
        id: d.id,
        documentType: d.document_type,
        documentNumber: d.document_number,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        status: d.status,
        reviewNotes: d.review_notes,
        createdAt: d.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function approveBusiness(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    }

    const updated = await queryDb<{
      id: string;
      owner_user_id: string;
      business_name: string;
      approval_status: string;
      reviewed_at: string;
    }>(
      `UPDATE businesses
       SET approval_status = 'APPROVED',
           reviewed_by_admin_id = $1,
           reviewed_at = NOW(),
           rejection_reason = NULL
       WHERE id = $2
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, owner_user_id, business_name, approval_status, reviewed_at`,
      [req.user!.id, businessId],
    );

    if (updated.rows.length === 0) {
      throw new ApiError(404, 'Business not found.', 'BUSINESS_NOT_FOUND');
    }

    const row = updated.rows[0];
    await dispatchNotification({
      userId: row.owner_user_id,
      role: 'BUSINESS',
      eventType: 'BUSINESS_APPROVED',
      title: `${row.business_name} is now approved!`,
      body: 'Your store has been approved by TAVLO administration. You can now publish surplus listings.',
      linkPath: '/business/dashboard',
      entityType: 'business',
      entityId: row.id,
      dedupKey: `biz_approved_${row.id}_${row.reviewed_at}`,
      preferenceCategory: 'approvalUpdates',
    });

    res.status(200).json({business: row});
  } catch (err) {
    next(err);
  }
}

export async function rejectBusiness(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    }

    const rejectionReason = optionalTrimmedString(req.body?.reason, 400);
    if (!rejectionReason) {
      throw new ApiError(400, 'A rejection reason is required.', 'INVALID_REASON');
    }

    const updated = await queryDb<{
      id: string;
      owner_user_id: string;
      business_name: string;
      approval_status: string;
      rejection_reason: string;
    }>(
      `UPDATE businesses
       SET approval_status = 'REJECTED',
           reviewed_by_admin_id = $1,
           reviewed_at = NOW(),
           rejection_reason = $2
       WHERE id = $3
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, owner_user_id, business_name, approval_status, rejection_reason`,
      [req.user!.id, rejectionReason, businessId],
    );

    if (updated.rows.length === 0) {
      throw new ApiError(404, 'Business not found.', 'BUSINESS_NOT_FOUND');
    }

    const row = updated.rows[0];
    await dispatchNotification({
      userId: row.owner_user_id,
      role: 'BUSINESS',
      eventType: 'BUSINESS_REJECTED',
      title: `Application update for ${row.business_name}`,
      body: `Your business approval request was not approved: ${rejectionReason}`,
      linkPath: '/business/verification',
      entityType: 'business',
      entityId: row.id,
      preferenceCategory: 'approvalUpdates',
    });

    res.status(200).json({business: row});
  } catch (err) {
    next(err);
  }
}

export async function suspendBusiness(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    }

    const reason = optionalTrimmedString(req.body?.reason, 400) || 'Suspended by marketplace administration.';

    const updated = await queryDb<{
      id: string;
      owner_user_id: string;
      business_name: string;
      is_suspended: boolean;
      suspension_reason: string;
    }>(
      `UPDATE businesses
       SET is_suspended = TRUE,
           suspended_by_admin_id = $1,
           suspended_at = NOW(),
           suspension_reason = $2
       WHERE id = $3
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, owner_user_id, business_name, is_suspended, suspension_reason`,
      [req.user!.id, reason, businessId],
    );

    if (updated.rows.length === 0) {
      throw new ApiError(404, 'Business not found.', 'BUSINESS_NOT_FOUND');
    }

    const row = updated.rows[0];
    await dispatchNotification({
      userId: row.owner_user_id,
      role: 'BUSINESS',
      eventType: 'BUSINESS_SUSPENDED',
      title: `${row.business_name} suspended`,
      body: reason,
      linkPath: '/business/profile',
      entityType: 'business',
      entityId: row.id,
      preferenceCategory: 'approvalUpdates',
    });

    res.status(200).json({business: row});
  } catch (err) {
    next(err);
  }
}

export async function reinstateBusiness(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    }

    const updated = await queryDb<{
      id: string;
      owner_user_id: string;
      business_name: string;
      is_suspended: boolean;
      approval_status: string;
    }>(
      `UPDATE businesses
       SET is_suspended = FALSE,
           suspended_by_admin_id = NULL,
           suspended_at = NULL,
           suspension_reason = NULL
       WHERE id = $1
         AND approval_status = 'APPROVED'
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, owner_user_id, business_name, is_suspended, approval_status`,
      [businessId],
    );

    if (updated.rows.length === 0) {
      throw new ApiError(
        400,
        'Only previously approved businesses can be reinstated from suspension.',
        'CANNOT_REINSTATE',
      );
    }

    const row = updated.rows[0];
    await dispatchNotification({
      userId: row.owner_user_id,
      role: 'BUSINESS',
      eventType: 'BUSINESS_REINSTATED',
      title: `${row.business_name} reinstated`,
      body: 'Your store suspension has been lifted. Active listings may now resume.',
      linkPath: '/business/dashboard',
      entityType: 'business',
      entityId: row.id,
      preferenceCategory: 'approvalUpdates',
    });

    res.status(200).json({business: row});
  } catch (err) {
    next(err);
  }
}

export async function listAdminCustomers(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ["u.role = 'CUSTOMER'", 'COALESCE(u.is_demo, FALSE) = FALSE'];
    const params: unknown[] = [];

    if (statusParam === 'ACTIVE') {
      conditions.push('u.is_active = TRUE');
    } else if (statusParam === 'INACTIVE') {
      conditions.push('u.is_active = FALSE');
    }

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(u.full_name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(cp.preferred_neighborhood, '') ILIKE $${idx} OR COALESCE(cp.city, '') ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      full_name: string;
      email: string;
      is_active: boolean;
      phone: string | null;
      preferred_neighborhood: string | null;
      city: string | null;
      area: string | null;
      created_at: string;
      order_count: string;
    }>(
      `SELECT
         u.id,
         u.full_name,
         u.email,
         u.is_active,
         cp.phone,
         cp.preferred_neighborhood,
         cp.city,
         cp.area,
         u.created_at,
         (SELECT COUNT(*) FROM orders o WHERE o.customer_user_id = u.id) AS order_count
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE ${whereClause}
       ORDER BY u.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        isActive: row.is_active,
        phone: row.phone,
        preferredNeighborhood: row.area || row.preferred_neighborhood,
        city: row.city,
        reservationCount: Number(row.order_count || 0),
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

export async function getAdminCustomerDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerId = req.params.id;
    if (!isValidUuid(customerId)) {
      throw new ApiError(400, 'Invalid customer ID.', 'INVALID_ID');
    }

    const userRes = await queryDb<{
      id: string;
      full_name: string;
      email: string;
      is_active: boolean;
      phone: string | null;
      preferred_neighborhood: string | null;
      city: string | null;
      area: string | null;
      country: string | null;
      created_at: string;
    }>(
      `SELECT u.id, u.full_name, u.email, u.is_active, cp.phone, cp.preferred_neighborhood,
              cp.city, cp.area, cp.country, u.created_at
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [customerId],
    );

    if (userRes.rows.length === 0) {
      throw new ApiError(404, 'Customer account not found.', 'CUSTOMER_NOT_FOUND');
    }

    const row = userRes.rows[0];
    const ordersRes = await queryDb<{
      id: string;
      order_number: string;
      business_name: string;
      subtotal_cents: string;
      status: string;
      created_at: string;
      item_summary: string | null;
      total_units: string;
    }>(
      `SELECT
         o.id, o.order_number, b.business_name, o.subtotal_cents, o.status, o.created_at,
         (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_user_id = $1
         AND COALESCE(o.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY o.created_at DESC
       LIMIT 15`,
      [customerId],
    );

    const mappedOrders = ordersRes.rows.map((r) => ({
      id: r.id,
      orderNumber: r.order_number,
      listingTitle: r.item_summary || 'Surplus Order',
      businessName: r.business_name,
      quantity: Number(r.total_units || 1),
      totalPriceCents: Number(r.subtotal_cents),
      status: r.status,
      reservedAt: r.created_at,
    }));

    res.status(200).json({
      customer: {
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        isActive: row.is_active,
        phone: row.phone,
        preferredNeighborhood: row.area || row.preferred_neighborhood,
        city: row.city,
        country: row.country,
        createdAt: row.created_at,
      },
      reservations: mappedOrders,
      recentReservations: mappedOrders,
    });
  } catch (err) {
    next(err);
  }
}

export async function setUserActiveStatus(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const targetUserId = req.params.id;
    if (!isValidUuid(targetUserId)) {
      throw new ApiError(400, 'Invalid user ID.', 'INVALID_ID');
    }
    if (targetUserId === req.user!.id) {
      throw new ApiError(400, 'Administrators cannot deactivate their own account.', 'SELF_DEACTIVATION_BLOCKED');
    }

    const isActive = Boolean(req.body?.isActive);
    const updated = await queryDb<{id: string; is_active: boolean; role: string}>(
      `UPDATE users
       SET is_active = $1
       WHERE id = $2
         AND role <> 'ADMIN'
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, is_active, role`,
      [isActive, targetUserId],
    );

    if (updated.rows.length === 0) {
      throw new ApiError(404, 'Customer or business account not found.', 'USER_NOT_FOUND');
    }

    if (!isActive) {
      await queryDb(
        'UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
        [targetUserId],
      );
    }

    res.status(200).json({user: updated.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function listAdminListings(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const reg = buildRegionFilter(req.query as Record<string, unknown>, 'b', 1);
    const conditions: string[] = reg.clause === '1=1' ? [] : [reg.clause];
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

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      title: string;
      category: string;
      description: string;
      ingredients: string | null;
      allergens: string;
      handling_notes: string | null;
      prepared_at: string | null;
      use_by_at: string | null;
      business_id: string;
      business_name: string;
      city: string;
      area: string | null;
      neighborhood: string;
      original_price_cents: string;
      surplus_price_cents: string;
      remaining_quantity: number;
      total_quantity: number;
      status: string;
      moderation_note: string | null;
      pickup_start_at: string;
      pickup_end_at: string;
      created_at: string;
    }>(
      `SELECT
         fl.id, fl.title, fl.category, fl.description, fl.ingredients, fl.allergens,
         fl.handling_notes, fl.prepared_at, fl.use_by_at, fl.business_id,
         b.business_name, b.city, b.area, b.neighborhood,
         fl.original_price_cents, fl.surplus_price_cents, fl.remaining_quantity,
         fl.total_quantity, fl.status, fl.moderation_note, fl.pickup_start_at,
         fl.pickup_end_at, fl.created_at
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       ${whereClause}
       ORDER BY fl.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        title: row.title,
        category: row.category,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        businessId: row.business_id,
        businessName: row.business_name,
        city: row.city,
        area: row.area || row.neighborhood,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        remainingQuantity: row.remaining_quantity,
        totalQuantity: row.total_quantity,
        status: row.status,
        moderationNote: row.moderation_note,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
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

export async function moderateListing(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    const note = optionalTrimmedString(req.body?.note, 400) || 'Removed by platform moderation.';

    const updated = await queryDb<{
      id: string;
      business_id: string;
      title: string;
      status: string;
      moderation_note: string;
    }>(
      `UPDATE food_listings
       SET status = 'MODERATED',
           moderated_by_admin_id = $1,
           moderated_at = NOW(),
           moderation_note = $2
       WHERE id = $3
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, business_id, title, status, moderation_note`,
      [req.user!.id, note, listingId],
    );

    if (updated.rows.length === 0) {
      throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
    }

    const row = updated.rows[0];
    const ownerRes = await queryDb<{owner_user_id: string}>(
      'SELECT owner_user_id FROM businesses WHERE id = $1 LIMIT 1',
      [row.business_id],
    );
    if (ownerRes.rows[0]?.owner_user_id) {
      await dispatchNotification({
        userId: ownerRes.rows[0].owner_user_id,
        role: 'BUSINESS',
        eventType: 'LISTING_MODERATED',
        title: `Listing moderated: ${row.title}`,
        body: note,
        linkPath: '/business/food',
        entityType: 'listing',
        entityId: row.id,
        dedupKey: `listing_mod_${row.id}`,
      });
    }

    res.status(200).json({listing: row});
  } catch (err) {
    next(err);
  }
}

export async function listAdminReservations(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ['COALESCE(r.is_demo, FALSE) = FALSE', 'COALESCE(b.is_demo, FALSE) = FALSE'];
    const params: unknown[] = [];

    if (['RESERVED', 'COMPLETED', 'CANCELLED', 'EXPIRED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR b.business_name ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       JOIN users u ON u.id = r.customer_user_id
       ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      listing_title: string;
      business_name: string;
      customer_name: string;
      customer_email: string;
      quantity: number;
      total_price_cents: string;
      status: string;
      reserved_at: string;
      completed_at: string | null;
    }>(
      `SELECT
         r.id,
         fl.title AS listing_title,
         b.business_name,
         u.full_name AS customer_name,
         u.email AS customer_email,
         r.quantity,
         r.total_price_cents,
         r.status,
         r.reserved_at,
         r.completed_at
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       JOIN users u ON u.id = r.customer_user_id
       ${whereClause}
       ORDER BY r.reserved_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        listingTitle: row.listing_title,
        businessName: row.business_name,
        customerName: row.customer_name,
        customerEmail: row.customer_email,
        quantity: row.quantity,
        totalPriceCents: Number(row.total_price_cents),
        status: row.status,
        reservedAt: row.reserved_at,
        completedAt: row.completed_at,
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

export async function listAdminPickupLogs(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const outcomeParam = typeof req.query.outcome === 'string' ? req.query.outcome.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ['COALESCE(b.is_demo, FALSE) = FALSE'];
    const params: unknown[] = [];

    if (['VERIFIED', 'INVALID_CODE', 'ALREADY_USED', 'EXPIRED', 'CANCELLED'].includes(outcomeParam)) {
      params.push(outcomeParam);
      conditions.push(`pvl.outcome = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(b.business_name ILIKE $${idx} OR au.email ILIKE $${idx} OR COALESCE(fl.title, '') ILIKE $${idx} OR COALESCE(o.order_number, pvl.reservation_id::text, '') ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM pickup_verification_logs pvl
       JOIN businesses b ON b.id = pvl.business_id
       JOIN users au ON au.id = pvl.attempted_by_user_id
       LEFT JOIN reservations r ON r.id = pvl.reservation_id
       LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN orders o ON o.id = pvl.order_id
       ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      business_name: string;
      actor_email: string;
      reservation_id: string | null;
      order_id: string | null;
      order_number: string | null;
      listing_title: string | null;
      outcome: string;
      created_at: string;
    }>(
      `SELECT
         pvl.id,
         b.business_name,
         au.email AS actor_email,
         pvl.reservation_id,
         pvl.order_id,
         o.order_number,
         COALESCE(
           fl.title,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = pvl.order_id)
         ) AS listing_title,
         pvl.outcome,
         pvl.created_at
       FROM pickup_verification_logs pvl
       JOIN businesses b ON b.id = pvl.business_id
       JOIN users au ON au.id = pvl.attempted_by_user_id
       LEFT JOIN reservations r ON r.id = pvl.reservation_id
       LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN orders o ON o.id = pvl.order_id
       ${whereClause}
       ORDER BY pvl.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        businessName: row.business_name,
        actorEmail: row.actor_email,
        reservationId: row.reservation_id,
        orderId: row.order_id,
        orderNumber: row.order_number,
        listingTitle: row.listing_title,
        outcome: row.outcome,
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

export async function getAdminAnalytics(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await expireOverdueReservations();
    const reg = buildRegionFilter(req.query as Record<string, unknown>, 'b', 1);

    const summaryRes = await queryDb<{
      total_customers: string;
      active_customers: string;
      total_businesses: string;
      pending_approvals: string;
      approved_businesses: string;
      rejected_businesses: string;
      suspended_businesses: string;
      total_listings: string;
      active_listings: string;
      moderated_listings: string;
      total_orders: string;
      open_count: string;
      completed_count: string;
      cancelled_count: string;
      expired_count: string;
      portions_rescued: string;
      total_savings_cents: string;
      completed_revenue_cents: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = FALSE) AS total_customers,
         (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = FALSE AND is_active = TRUE) AS active_customers,
         (SELECT COUNT(*) FROM businesses b WHERE ${reg.clause}) AS total_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'PENDING' AND ${reg.clause}) AS pending_approvals,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND ${reg.clause}) AS approved_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'REJECTED' AND ${reg.clause}) AS rejected_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.is_suspended = TRUE AND ${reg.clause}) AS suspended_businesses,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE ${reg.clause}) AS total_listings,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE fl.status = 'ACTIVE' AND fl.pickup_end_at > NOW() AND ${reg.clause}) AS active_listings,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE fl.status = 'MODERATED' AND ${reg.clause}) AS moderated_listings,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE ${reg.clause}) AS total_orders,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND ${reg.clause}) AS open_count,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'COMPLETED' AND ${reg.clause}) AS completed_count,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status IN ('CANCELLED', 'REJECTED') AND ${reg.clause}) AS cancelled_count,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'EXPIRED' AND ${reg.clause}) AS expired_count,
         (SELECT COALESCE(SUM(oi.quantity), 0)
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS portions_rescued,
         (SELECT COALESCE(SUM(o.savings_cents), 0)
          FROM orders o JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS total_savings_cents,
         (SELECT COALESCE(SUM(o.subtotal_cents), 0)
          FROM orders o JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS completed_revenue_cents`,
      reg.params,
    );

    const dailyRes = await queryDb<{
      day: string;
      new_customers: string;
      new_businesses: string;
      reservations_count: string;
      completed_count: string;
      revenue_cents: string;
    }>(
      `SELECT
         d::date::text AS day,
         (SELECT COUNT(*) FROM users u WHERE u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = FALSE AND u.created_at >= d AND u.created_at < d + INTERVAL '1 day') AS new_customers,
         (SELECT COUNT(*) FROM businesses b WHERE b.created_at >= d AND b.created_at < d + INTERVAL '1 day' AND ${reg.clause}) AS new_businesses,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.created_at >= d AND o.created_at < d + INTERVAL '1 day' AND ${reg.clause}) AS reservations_count,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'COMPLETED' AND o.completed_at >= d AND o.completed_at < d + INTERVAL '1 day' AND ${reg.clause}) AS completed_count,
         (SELECT COALESCE(SUM(o.subtotal_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'COMPLETED' AND o.completed_at >= d AND o.completed_at < d + INTERVAL '1 day' AND ${reg.clause}) AS revenue_cents
       FROM generate_series((CURRENT_DATE - INTERVAL '13 days')::date, CURRENT_DATE, INTERVAL '1 day') AS d
       ORDER BY d ASC`,
      reg.params,
    );

    const categoriesRes = await queryDb<{
      category: string;
      listing_count: string;
      portions_total: string;
      completed_portions: string;
      revenue_cents: string;
    }>(
      `SELECT
         fl.category,
         COUNT(DISTINCT fl.id) AS listing_count,
         COALESCE(SUM(fl.total_quantity), 0) AS portions_total,
         COALESCE((
           SELECT SUM(oi.quantity)
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           JOIN food_listings fl2 ON fl2.id = oi.listing_id
           JOIN businesses b2 ON b2.id = fl2.business_id
           WHERE fl2.category = fl.category AND o.status = 'COMPLETED'
         ), 0) AS completed_portions,
         COALESCE((
           SELECT SUM(oi.line_total_cents)
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           JOIN food_listings fl2 ON fl2.id = oi.listing_id
           WHERE fl2.category = fl.category AND o.status = 'COMPLETED'
         ), 0) AS revenue_cents
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       WHERE ${reg.clause}
       GROUP BY fl.category
       ORDER BY listing_count DESC, fl.category ASC`,
      reg.params,
    );

    const s = summaryRes.rows[0];
    res.status(200).json({
      summary: {
        totalCustomers: Number(s?.total_customers || 0),
        activeCustomers: Number(s?.active_customers || 0),
        totalBusinesses: Number(s?.total_businesses || 0),
        pendingApprovals: Number(s?.pending_approvals || 0),
        approvedBusinesses: Number(s?.approved_businesses || 0),
        rejectedBusinesses: Number(s?.rejected_businesses || 0),
        suspendedBusinesses: Number(s?.suspended_businesses || 0),
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        moderatedListings: Number(s?.moderated_listings || 0),
        totalReservations: Number(s?.total_orders || 0),
        reservedCount: Number(s?.open_count || 0),
        completedCount: Number(s?.completed_count || 0),
        cancelledCount: Number(s?.cancelled_count || 0),
        expiredCount: Number(s?.expired_count || 0),
        portionsRescued: Number(s?.portions_rescued || 0),
        totalSavingsCents: Number(s?.total_savings_cents || 0),
        completedRevenueCents: Number(s?.completed_revenue_cents || 0),
      },
      dailySeries: dailyRes.rows.map((row) => ({
        day: row.day,
        newCustomers: Number(row.new_customers || 0),
        newBusinesses: Number(row.new_businesses || 0),
        reservationsCount: Number(row.reservations_count || 0),
        completedCount: Number(row.completed_count || 0),
        revenueCents: Number(row.revenue_cents || 0),
      })),
      categories: categoriesRes.rows.map((row) => ({
        category: row.category,
        listingCount: Number(row.listing_count || 0),
        portionsTotal: Number(row.portions_total || 0),
        completedPortions: Number(row.completed_portions || 0),
        revenueCents: Number(row.revenue_cents || 0),
      })),
    });
  } catch (err) {
    next(err);
  }
}
