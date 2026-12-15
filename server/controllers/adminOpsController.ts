import type {NextFunction, Response} from 'express';
import {queryDb, withTransaction} from '../config/db.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {
  resolvePrivateDocumentPath,
  sanitizeOriginalFilename,
} from '../services/documentStorage.ts';
import {forwardGeocodeAddress, isValidCoordinates} from '../services/geoService.ts';
import {dispatchNotification} from '../services/notificationService.ts';
import {
  adjustUserPointsByAdmin,
  getActivePointsConfig,
  updatePointsConfigByAdmin,
} from '../services/pointsService.ts';
import {resetDemoEnvironment} from '../services/rajaLaunchSeedService.ts';
import {
  expireOverdueReservations,
  restoreListingAndVariantInventory,
} from '../services/reservationLifecycle.ts';
import {
  isNonEmptyString,
  isValidUuid,
  optionalTrimmedString,
  parsePositiveInt,
  slugify,
} from '../utils/validation.ts';

// ---------------------------------------------------------------------------
// CATEGORIES & SUBCATEGORIES MANAGEMENT
// ---------------------------------------------------------------------------
export async function listAdminCategories(
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const [catsRes, subsRes] = await Promise.all([
      queryDb<{
        id: string;
        name: string;
        slug: string;
        description: string | null;
        icon_name: string;
        sort_order: number;
        is_active: boolean;
        created_at: string;
      }>(`SELECT * FROM categories ORDER BY sort_order ASC, name ASC`),
      queryDb<{
        id: string;
        category_id: string;
        name: string;
        slug: string;
        sort_order: number;
        is_active: boolean;
      }>(`SELECT * FROM subcategories ORDER BY sort_order ASC, name ASC`),
    ]);

    const subsMap = new Map<
      string,
      Array<{
        id: string;
        categoryId: string;
        name: string;
        slug: string;
        sortOrder: number;
        isActive: boolean;
      }>
    >();

    for (const s of subsRes.rows) {
      const list = subsMap.get(s.category_id) || [];
      list.push({
        id: s.id,
        categoryId: s.category_id,
        name: s.name,
        slug: s.slug,
        sortOrder: s.sort_order,
        isActive: s.is_active,
      });
      subsMap.set(s.category_id, list);
    }

    res.status(200).json({
      items: catsRes.rows.map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.slug,
        description: c.description,
        iconName: c.icon_name,
        sortOrder: c.sort_order,
        isActive: c.is_active,
        createdAt: c.created_at,
        subcategories: subsMap.get(c.id) || [],
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function createAdminCategory(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    const description = optionalTrimmedString(b.description, 240);
    const iconName = optionalTrimmedString(b.iconName, 40) || 'parcel';
    const sortOrder = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100;

    if (!name || name.length < 2) {
      throw new ApiError(400, 'Category name must be at least 2 characters.', 'INVALID_CATEGORY');
    }

    const slug = slugify(b.slug ? String(b.slug) : name);
    const ins = await queryDb<{id: string; name: string; slug: string}>(
      `INSERT INTO categories (name, slug, description, icon_name, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, slug`,
      [name, slug, description, iconName, sortOrder],
    );

    res.status(201).json({category: ins.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function updateAdminCategory(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid category ID.', 'INVALID_ID');
    }
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    const description = optionalTrimmedString(b.description, 240);
    const iconName = optionalTrimmedString(b.iconName, 40) || 'parcel';
    const sortOrder = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100;
    const isActive = b.isActive !== false;

    if (!name || name.length < 2) {
      throw new ApiError(400, 'Category name is required.', 'INVALID_CATEGORY');
    }

    const upd = await queryDb<{id: string; name: string; is_active: boolean}>(
      `UPDATE categories
       SET name = $1, description = $2, icon_name = $3, sort_order = $4, is_active = $5
       WHERE id = $6
       RETURNING id, name, is_active`,
      [name, description, iconName, sortOrder, isActive, id],
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, 'Category not found.', 'CATEGORY_NOT_FOUND');
    }
    res.status(200).json({category: upd.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function createAdminSubcategory(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const b = req.body || {};
    const categoryId = b.categoryId;
    const name = optionalTrimmedString(b.name, 80);
    const sortOrder = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100;

    if (!isValidUuid(categoryId) || !name || name.length < 2) {
      throw new ApiError(400, 'Valid categoryId and subcategory name are required.', 'INVALID_INPUT');
    }

    const slug = slugify(name);
    const ins = await queryDb<{id: string; category_id: string; name: string; slug: string}>(
      `INSERT INTO subcategories (category_id, name, slug, sort_order)
       VALUES ($1, $2, $3, $4)
       RETURNING id, category_id, name, slug`,
      [categoryId, name, slug, sortOrder],
    );

    res.status(201).json({subcategory: ins.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function updateAdminSubcategory(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid subcategory ID.', 'INVALID_ID');
    }
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    const isActive = b.isActive !== false;
    const sortOrder = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100;

    if (!name || name.length < 2) {
      throw new ApiError(400, 'Subcategory name is required.', 'INVALID_INPUT');
    }

    const upd = await queryDb<{id: string; name: string; is_active: boolean}>(
      `UPDATE subcategories
       SET name = $1, is_active = $2, sort_order = $3
       WHERE id = $4
       RETURNING id, name, is_active`,
      [name, isActive, sortOrder, id],
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, 'Subcategory not found.', 'SUBCATEGORY_NOT_FOUND');
    }
    res.status(200).json({subcategory: upd.rows[0]});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// GEO LOCATIONS MANAGEMENT (COUNTRY -> STATE -> DISTRICT -> CITY -> AREA)
// ---------------------------------------------------------------------------
export async function listAdminLocations(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const levelParam = typeof req.query.level === 'string' ? req.query.level.toUpperCase() : '';
    const parentId = optionalTrimmedString(req.query.parentId, 60);

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (['COUNTRY', 'STATE', 'DISTRICT', 'CITY', 'AREA'].includes(levelParam)) {
      params.push(levelParam);
      conditions.push(`gl.level = $${params.length}`);
    }
    if (parentId && isValidUuid(parentId)) {
      params.push(parentId);
      conditions.push(`gl.parent_id = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const resRows = await queryDb<{
      id: string;
      parent_id: string | null;
      parent_name: string | null;
      level: string;
      name: string;
      slug: string;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
      is_active: boolean;
      created_at: string;
    }>(
      `SELECT gl.*, p.name AS parent_name
       FROM geo_locations gl
       LEFT JOIN geo_locations p ON p.id = gl.parent_id
       ${whereClause}
       ORDER BY gl.level ASC, gl.name ASC`,
      params,
    );

    res.status(200).json({
      items: resRows.rows.map((r) => ({
        id: r.id,
        parentId: r.parent_id,
        parentName: r.parent_name,
        level: r.level,
        name: r.name,
        slug: r.slug,
        postalCode: r.postal_code,
        latitude: r.latitude,
        longitude: r.longitude,
        isActive: r.is_active,
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function createAdminLocation(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const b = req.body || {};
    const level = typeof b.level === 'string' ? b.level.trim().toUpperCase() : '';
    const parentId = optionalTrimmedString(b.parentId, 60);
    const name = optionalTrimmedString(b.name, 120);
    const postalCode = optionalTrimmedString(b.postalCode, 24);

    if (!['COUNTRY', 'STATE', 'DISTRICT', 'CITY', 'AREA'].includes(level)) {
      throw new ApiError(400, 'Valid location level is required.', 'INVALID_LEVEL');
    }
    if (!name || name.length < 2) {
      throw new ApiError(400, 'Location name must be at least 2 characters.', 'INVALID_NAME');
    }
    if (level !== 'COUNTRY' && (!parentId || !isValidUuid(parentId))) {
      throw new ApiError(400, 'A parent location is required for non-country entries.', 'INVALID_PARENT');
    }

    let latitude: number | null = null;
    let longitude: number | null = null;
    if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, 'Invalid latitude or longitude coordinates.', 'INVALID_COORDINATES');
      }
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }

    const ins = await queryDb<{id: string; level: string; name: string}>(
      `INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, level, name`,
      [parentId || null, level, name, slugify(name), postalCode, latitude, longitude],
    );

    res.status(201).json({location: ins.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function updateAdminLocation(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid location ID.', 'INVALID_ID');
    }
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 120);
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    const isActive = b.isActive !== false;

    if (!name || name.length < 2) {
      throw new ApiError(400, 'Location name is required.', 'INVALID_NAME');
    }

    let latitude: number | null = null;
    let longitude: number | null = null;
    if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, 'Invalid coordinates.', 'INVALID_COORDINATES');
      }
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }

    const upd = await queryDb<{id: string; name: string; is_active: boolean}>(
      `UPDATE geo_locations
       SET name = $1, slug = $2, postal_code = $3, latitude = $4, longitude = $5, is_active = $6
       WHERE id = $7
       RETURNING id, name, is_active`,
      [name, slugify(name), postalCode, latitude, longitude, isActive, id],
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, 'Location not found.', 'LOCATION_NOT_FOUND');
    }
    res.status(200).json({location: upd.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function deleteAdminLocation(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid location ID.', 'INVALID_ID');
    }
    const del = await queryDb(`DELETE FROM geo_locations WHERE id = $1`, [id]);
    if ((del.rowCount || 0) === 0) {
      throw new ApiError(404, 'Location not found.', 'LOCATION_NOT_FOUND');
    }
    res.status(200).json({deleted: true, id});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// PRIVATE VERIFICATION DOCUMENT REVIEW & AUTHORIZED FILE ACCESS
// ---------------------------------------------------------------------------
export async function listAdminBusinessDocuments(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, 'Invalid business ID.', 'INVALID_ID');
    }

    const docs = await queryDb<{
      id: string;
      document_type: string;
      document_number: string | null;
      original_filename: string;
      mime_type: string;
      file_size_bytes: number;
      status: string;
      review_notes: string | null;
      reviewed_at: string | null;
      expires_at: string | null;
      created_at: string;
    }>(
      `SELECT id, document_type, document_number, original_filename, mime_type,
              file_size_bytes, status, review_notes, reviewed_at, expires_at, created_at
       FROM business_verification_documents
       WHERE business_id = $1
       ORDER BY created_at DESC`,
      [businessId],
    );

    res.status(200).json({
      items: docs.rows.map((d) => ({
        id: d.id,
        documentType: d.document_type,
        documentNumber: d.document_number,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        status: d.status,
        reviewNotes: d.review_notes,
        reviewedAt: d.reviewed_at,
        expiresAt: d.expires_at,
        createdAt: d.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function streamAdminVerificationDoc(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const docId = req.params.id;
    if (!isValidUuid(docId)) {
      throw new ApiError(400, 'Invalid document ID.', 'INVALID_ID');
    }

    const docRes = await queryDb<{
      storage_key: string;
      original_filename: string;
      mime_type: string;
    }>(
      `SELECT storage_key, original_filename, mime_type
       FROM business_verification_documents WHERE id = $1 LIMIT 1`,
      [docId],
    );

    if (docRes.rows.length === 0) {
      throw new ApiError(404, 'Verification document not found.', 'DOC_NOT_FOUND');
    }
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

export async function reviewAdminVerificationDoc(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const docId = req.params.id;
    if (!isValidUuid(docId)) {
      throw new ApiError(400, 'Invalid document ID.', 'INVALID_ID');
    }

    const status = typeof req.body?.status === 'string' ? req.body.status.trim().toUpperCase() : '';
    const notes = optionalTrimmedString(req.body?.notes || req.body?.reviewNotes, 400);

    if (!['VERIFIED', 'REJECTED'].includes(status)) {
      throw new ApiError(400, 'Review status must be VERIFIED or REJECTED.', 'INVALID_STATUS');
    }
    if (status === 'REJECTED' && !notes) {
      throw new ApiError(400, 'A reason/note is required when rejecting a document.', 'MISSING_NOTES');
    }

    const reviewInfo = await withTransaction(async (client) => {
      const upd = await client.query<{
        id: string;
        business_id: string;
        document_type: string;
        status: string;
      }>(
        `UPDATE business_verification_documents
         SET status = $1,
             review_notes = $2,
             reviewed_by_admin_id = $3,
             reviewed_at = NOW()
         WHERE id = $4
         RETURNING id, business_id, document_type, status`,
        [status, notes, req.user!.id, docId],
      );
      if (upd.rows.length === 0) {
        throw new ApiError(404, 'Verification document not found.', 'DOC_NOT_FOUND');
      }
      const doc = upd.rows[0];

      const countsRes = await client.query<{verified_cnt: string; rejected_cnt: string}>(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'VERIFIED') AS verified_cnt,
           COUNT(*) FILTER (WHERE status = 'REJECTED') AS rejected_cnt
         FROM business_verification_documents
         WHERE business_id = $1`,
        [doc.business_id],
      );
      const verifiedCnt = Number(countsRes.rows[0]?.verified_cnt || 0);
      const rejectedCnt = Number(countsRes.rows[0]?.rejected_cnt || 0);

      const nextBizVerifStatus =
        verifiedCnt > 0 ? 'VERIFIED' : rejectedCnt > 0 ? 'REJECTED' : 'DOCUMENTS_SUBMITTED';

      const bizRes = await client.query<{owner_user_id: string; business_name: string}>(
        `UPDATE businesses
         SET verification_status = $1
         WHERE id = $2
         RETURNING owner_user_id, business_name`,
        [nextBizVerifStatus, doc.business_id],
      );

      return {
        doc,
        ownerUserId: bizRes.rows[0]?.owner_user_id,
        businessName: bizRes.rows[0]?.business_name,
        nextBizVerifStatus,
      };
    });

    if (reviewInfo.ownerUserId) {
      await dispatchNotification({
        userId: reviewInfo.ownerUserId,
        role: 'BUSINESS',
        eventType: status === 'VERIFIED' ? 'DOC_VERIFIED' : 'DOC_REJECTED',
        title:
          status === 'VERIFIED'
            ? `Verification document approved`
            : `Verification document requires attention`,
        body:
          status === 'VERIFIED'
            ? `${reviewInfo.doc.document_type.replace(/_/g, ' ')} was verified by platform compliance.`
            : `${reviewInfo.doc.document_type.replace(/_/g, ' ')} was rejected: ${notes}`,
        linkPath: '/business/verification',
        entityType: 'business_verification_document',
        entityId: docId,
        dedupKey: `doc_review_${docId}_${status}`,
        preferenceCategory: 'approvalUpdates',
      });
    }

    res.status(200).json({
      document: {
        id: reviewInfo.doc.id,
        status: reviewInfo.doc.status,
        reviewNotes: notes,
        businessVerificationStatus: reviewInfo.nextBizVerifStatus,
      },
    });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// GLOBAL ORDERS MONITOR & EMERGENCY CANCEL
// ---------------------------------------------------------------------------
export async function listAdminOrders(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await expireOverdueReservations();

    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const country = optionalTrimmedString(req.query.country, 80);
    const state = optionalTrimmedString(req.query.state, 80);
    const city = optionalTrimmedString(req.query.city, 120);
    const area = optionalTrimmedString(req.query.area, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const includeDemo = false;
    const conditions: string[] = [`COALESCE(o.is_demo, FALSE) = $1`, `COALESCE(b.is_demo, FALSE) = $1`];
    const params: unknown[] = [includeDemo];

    if (
      ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(
        statusParam,
      )
    ) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    }
    if (country && country !== 'All') {
      params.push(country);
      conditions.push(`LOWER(b.country) = LOWER($${params.length})`);
    }
    if (state && state !== 'All') {
      params.push(state);
      conditions.push(`LOWER(COALESCE(b.state, '')) = LOWER($${params.length})`);
    }
    if (city && city !== 'All') {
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
        `(o.order_number ILIKE $${idx} OR b.business_name ILIKE $${idx} OR cu.full_name ILIKE $${idx} OR cu.email ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       JOIN users cu ON cu.id = o.customer_user_id
       ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      order_number: string;
      business_name: string;
      city: string;
      area: string | null;
      neighborhood: string;
      customer_name: string;
      customer_email: string;
      subtotal_cents: string;
      status: string;
      payment_status: string;
      created_at: string;
      completed_at: string | null;
      item_summary: string | null;
      total_units: string;
    }>(
      `SELECT
         o.id, o.order_number, b.business_name, b.city, b.area, b.neighborhood,
         cu.full_name AS customer_name, cu.email AS customer_email,
         o.subtotal_cents, o.status, o.payment_status, o.created_at, o.completed_at,
         (SELECT string_agg(oi.title_snapshot || ' x' || oi.quantity::text, ', ' ORDER BY oi.created_at)
          FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       JOIN users cu ON cu.id = o.customer_user_id
       ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        businessName: r.business_name,
        city: r.city,
        area: r.area || r.neighborhood,
        customerName: r.customer_name,
        customerEmail: r.customer_email,
        listingTitle: r.item_summary || 'Surplus Order',
        quantity: Number(r.total_units || 1),
        subtotalCents: Number(r.subtotal_cents),
        status: r.status,
        paymentStatus: r.payment_status,
        createdAt: r.created_at,
        completedAt: r.completed_at,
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

export async function cancelAdminOrder(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    }
    const reason =
      optionalTrimmedString(req.body?.reason, 300) || 'Cancelled by platform administration.';

    const cancelInfo = await withTransaction(async (client) => {
      const lockRes = await client.query<{
        id: string;
        order_number: string;
        customer_user_id: string;
        status: string;
        inventory_released_at: string | null;
        owner_user_id: string;
      }>(
        `SELECT o.id, o.order_number, o.customer_user_id, o.status, o.inventory_released_at, b.owner_user_id
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1
           AND COALESCE(o.is_demo, FALSE) = FALSE
           AND COALESCE(b.is_demo, FALSE) = FALSE
         FOR UPDATE OF o`,
        [orderId],
      );
      if (lockRes.rows.length === 0) {
        throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
      }
      const ord = lockRes.rows[0];
      if (!['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(ord.status)) {
        throw new ApiError(409, `Cannot cancel order in status ${ord.status}.`, 'INVALID_ORDER_STATE');
      }

      await client.query(
        `UPDATE orders
         SET status = 'CANCELLED',
             cancelled_at = NOW(),
             rejection_reason = $1,
             pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
             inventory_released_at = COALESCE(inventory_released_at, NOW())
         WHERE id = $2`,
        [reason, ord.id],
      );

      const linkedRes = await client.query<{id: string}>(
        `UPDATE reservations
         SET status = 'CANCELLED',
             cancelled_at = COALESCE(cancelled_at, NOW()),
             inventory_released_at = COALESCE(inventory_released_at, NOW())
         WHERE order_id = $1 AND status = 'RESERVED'
         RETURNING id`,
        [ord.id],
      );
      if (linkedRes.rows.length > 0) {
        await client.query(
          `UPDATE pickup_codes SET invalidated_at = COALESCE(invalidated_at, NOW())
           WHERE reservation_id = ANY($1::uuid[]) AND consumed_at IS NULL`,
          [linkedRes.rows.map((r) => r.id)],
        );
      }

      if (ord.inventory_released_at === null) {
        const itemsRes = await client.query<{
          listing_id: string;
          variant_id: string | null;
          quantity: number;
        }>(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);
        for (const item of itemsRes.rows) {
          await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
        }
      }

      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'CANCELLED', $3, 'ADMIN', $4)`,
        [ord.id, ord.status, req.user!.id, reason],
      );

      return ord;
    });

    await Promise.all([
      dispatchNotification({
        userId: cancelInfo.customer_user_id,
        role: 'CUSTOMER',
        eventType: 'ADMIN_ORDER_CANCELLED',
        title: `Order ${cancelInfo.order_number} cancelled by support`,
        body: reason,
        linkPath: `/customer/orders/${cancelInfo.id}`,
        entityType: 'order',
        entityId: cancelInfo.id,
        dedupKey: `admin_cancel_cust_${cancelInfo.id}`,
      }),
      dispatchNotification({
        userId: cancelInfo.owner_user_id,
        role: 'BUSINESS',
        eventType: 'ADMIN_ORDER_CANCELLED',
        title: `Admin cancelled order ${cancelInfo.order_number}`,
        body: reason,
        linkPath: `/business/orders/${cancelInfo.id}`,
        entityType: 'order',
        entityId: cancelInfo.id,
        dedupKey: `admin_cancel_biz_${cancelInfo.id}`,
      }),
    ]);

    res.status(200).json({order: {id: cancelInfo.id, status: 'CANCELLED'}});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// PLATFORM ANNOUNCEMENTS & BROADCAST NOTIFICATIONS
// ---------------------------------------------------------------------------
export async function listAdminAnnouncements(
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const resRows = await queryDb<{
      id: string;
      title: string;
      body: string;
      target_role: string;
      target_country: string | null;
      target_state: string | null;
      target_city: string | null;
      target_area: string | null;
      expires_at: string | null;
      created_at: string;
      author_name: string;
    }>(
      `SELECT pa.*, u.full_name AS author_name
       FROM platform_announcements pa
       JOIN users u ON u.id = pa.created_by_admin_id
       WHERE COALESCE(pa.is_demo, FALSE) = FALSE
       ORDER BY pa.created_at DESC
       LIMIT 30`,
    );

    res.status(200).json({
      items: resRows.rows.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        targetRole: a.target_role,
        targetCountry: a.target_country,
        targetState: a.target_state,
        targetCity: a.target_city,
        targetArea: a.target_area,
        expiresAt: a.expires_at,
        createdAt: a.created_at,
        authorName: a.author_name,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function createAdminAnnouncement(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const b = req.body || {};
    const title = optionalTrimmedString(b.title, 160);
    const bodyText = optionalTrimmedString(b.body, 800);
    const targetRole =
      typeof b.targetRole === 'string' && ['ALL', 'CUSTOMER', 'BUSINESS'].includes(b.targetRole.toUpperCase())
        ? b.targetRole.toUpperCase()
        : 'ALL';
    const targetCountry = optionalTrimmedString(b.targetCountry, 80);
    const targetState = optionalTrimmedString(b.targetState, 80);
    const targetCity = optionalTrimmedString(b.targetCity, 120);
    const targetArea = optionalTrimmedString(b.targetArea, 120);

    if (!isNonEmptyString(title, 160) || title.length < 2 || !isNonEmptyString(bodyText, 800)) {
      throw new ApiError(400, 'Announcement title and message are required.', 'INVALID_ANNOUNCEMENT');
    }

    const inserted = await queryDb<{id: string; created_at: string}>(
      `INSERT INTO platform_announcements (
         created_by_admin_id, title, body, target_role,
         target_country, target_state, target_city, target_area
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, created_at`,
      [
        req.user!.id,
        title,
        bodyText,
        targetRole,
        targetCountry,
        targetState,
        targetCity,
        targetArea,
      ],
    );

    const announcementId = inserted.rows[0].id;

    // Fan out persistent in-app notifications to matching active accounts
    const recipients = await queryDb<{id: string; role: 'CUSTOMER' | 'BUSINESS'}>(
      `SELECT DISTINCT u.id, u.role
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       LEFT JOIN businesses b ON b.owner_user_id = u.id
       WHERE u.is_active = TRUE
         AND COALESCE(u.is_demo, FALSE) = FALSE
         AND u.role IN ('CUSTOMER', 'BUSINESS')
         AND ($1 = 'ALL' OR u.role = $1)
         AND ($2::text IS NULL OR LOWER(COALESCE(cp.country, b.country, '')) = LOWER($2))
         AND ($3::text IS NULL OR LOWER(COALESCE(cp.state, b.state, '')) = LOWER($3))
         AND ($4::text IS NULL OR LOWER(COALESCE(cp.city, b.city, '')) = LOWER($4))
         AND ($5::text IS NULL OR LOWER(COALESCE(cp.area, cp.preferred_neighborhood, b.area, b.neighborhood, '')) = LOWER($5))
       LIMIT 500`,
      [targetRole, targetCountry, targetState, targetCity, targetArea],
    );

    await Promise.all(
      recipients.rows.map((u) =>
        dispatchNotification({
          userId: u.id,
          role: u.role,
          eventType: 'PLATFORM_ANNOUNCEMENT',
          title,
          body: bodyText,
          linkPath: u.role === 'BUSINESS' ? '/business/dashboard' : '/customer/dashboard',
          entityType: 'announcement',
          entityId: announcementId,
          dedupKey: `announce_${announcementId}`,
          preferenceCategory: 'announcements',
        }),
      ),
    );

    res.status(201).json({
      announcement: {
        id: announcementId,
        title,
        body: bodyText,
        targetRole,
        recipientCount: recipients.rows.length,
        createdAt: inserted.rows[0].created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// CITY OPERATIONS & LAUNCH COVERAGE MANAGEMENT
// ---------------------------------------------------------------------------
import {
  getAllCityCoverage,
  invalidateCityCoverageCache,
} from '../services/cityCoverageService.ts';

export async function listAdminCities(
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const cities = await getAllCityCoverage({bypassCache: true});

    const [bizStatsRes, listingStatsRes, orderStatsRes] = await Promise.all([
      queryDb<{
        city_lower: string;
        total_businesses: string;
        approved_businesses: string;
      }>(
        `SELECT LOWER(city) AS city_lower,
                COUNT(*) AS total_businesses,
                COUNT(*) FILTER (WHERE approval_status = 'APPROVED' AND is_suspended = FALSE) AS approved_businesses
         FROM businesses
         WHERE COALESCE(is_demo, FALSE) = FALSE
         GROUP BY LOWER(city)`,
      ),
      queryDb<{city_lower: string; active_listings: string}>(
        `SELECT LOWER(b.city) AS city_lower, COUNT(*) AS active_listings
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
           AND COALESCE(b.is_demo, FALSE) = FALSE
           AND COALESCE(fl.is_demo, FALSE) = FALSE
         GROUP BY LOWER(b.city)`,
      ),
      queryDb<{city_lower: string; total_orders: string}>(
        `SELECT LOWER(b.city) AS city_lower, COUNT(*) AS total_orders
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE COALESCE(o.is_demo, FALSE) = FALSE
           AND COALESCE(b.is_demo, FALSE) = FALSE
         GROUP BY LOWER(b.city)`,
      ),
    ]);

    const bizMap = new Map(bizStatsRes.rows.map((r) => [r.city_lower, r]));
    const lstMap = new Map(listingStatsRes.rows.map((r) => [r.city_lower, Number(r.active_listings || 0)]));
    const ordMap = new Map(orderStatsRes.rows.map((r) => [r.city_lower, Number(r.total_orders || 0)]));

    const enriched = cities.map((c) => {
      const terms = Array.from(
        new Set([c.cityName.toLowerCase(), c.canonicalSlug.toLowerCase(), ...c.aliases.map((a) => a.toLowerCase())]),
      );
      let totalBusinesses = 0;
      let approvedBusinesses = 0;
      let activeListings = 0;
      let totalOrders = 0;

      for (const term of terms) {
        const b = bizMap.get(term);
        if (b) {
          totalBusinesses += Number(b.total_businesses || 0);
          approvedBusinesses += Number(b.approved_businesses || 0);
        }
        activeListings += lstMap.get(term) || 0;
        totalOrders += ordMap.get(term) || 0;
      }

      return {
        ...c,
        metrics: {
          totalBusinesses,
          approvedBusinesses,
          activeListings,
          totalOrders,
        },
      };
    });

    res.status(200).json({items: enriched});
  } catch (err) {
    next(err);
  }
}

export async function createAdminCity(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const b = req.body || {};
    const country = optionalTrimmedString(b.country, 80) || 'India';
    const state = optionalTrimmedString(b.state, 80);
    const district = optionalTrimmedString(b.district, 80);
    const cityName = optionalTrimmedString(b.cityName, 120);
    const defaultRadiusKm = Number.isInteger(Number(b.defaultRadiusKm))
      ? Math.max(1, Math.min(100, Number(b.defaultRadiusKm)))
      : 15;
    const isOperational = Boolean(b.isOperational);
    const notes = optionalTrimmedString(b.notes, 300);

    if (!state || !cityName || cityName.length < 2) {
      throw new ApiError(400, 'State and city name are required.', 'INVALID_CITY');
    }

    const lat = Number(b.latitude);
    const lng = Number(b.longitude);
    if (!isValidCoordinates(lat, lng)) {
      throw new ApiError(400, 'Valid latitude and longitude coordinates are required.', 'INVALID_COORDINATES');
    }

    const rawAliases = Array.isArray(b.aliases)
      ? b.aliases
      : typeof b.aliases === 'string'
        ? b.aliases.split(',')
        : [];
    const aliases = Array.from(
      new Set([
        cityName,
        ...rawAliases.map((a: unknown) => String(a || '').trim()).filter((a: string) => a.length >= 2),
      ]),
    ).slice(0, 10);

    const canonicalSlug = slugify(cityName);

    const created = await withTransaction(async (client) => {
      const ins = await client.query<{id: string; city_name: string; is_operational: boolean}>(
        `INSERT INTO city_service_coverage (
           country, state, district, city_name, canonical_slug, aliases,
           latitude, longitude, default_radius_km, currency_code, is_operational, launched_at, notes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'INR', $10, CASE WHEN $10 THEN NOW() ELSE NULL END, $11)
         RETURNING id, city_name, is_operational`,
        [country, state, district, cityName, canonicalSlug, aliases, lat, lng, defaultRadiusKm, isOperational, notes],
      );

      // Keep geo_locations hierarchy synced idempotently
      let countryId = (
        await client.query<{id: string}>(
          `SELECT id FROM geo_locations WHERE level = 'COUNTRY' AND slug = $1 LIMIT 1`,
          [slugify(country)],
        )
      ).rows[0]?.id;
      if (!countryId) {
        countryId = (
          await client.query<{id: string}>(
            `INSERT INTO geo_locations (parent_id, level, name, slug) VALUES (NULL, 'COUNTRY', $1, $2) RETURNING id`,
            [country, slugify(country)],
          )
        ).rows[0].id;
      }

      let stateId = (
        await client.query<{id: string}>(
          `SELECT id FROM geo_locations WHERE level = 'STATE' AND parent_id = $1 AND slug = $2 LIMIT 1`,
          [countryId, slugify(state)],
        )
      ).rows[0]?.id;
      if (!stateId) {
        stateId = (
          await client.query<{id: string}>(
            `INSERT INTO geo_locations (parent_id, level, name, slug) VALUES ($1, 'STATE', $2, $3) RETURNING id`,
            [countryId, state, slugify(state)],
          )
        ).rows[0].id;
      }

      let parentForCityId = stateId;
      if (district) {
        let distId = (
          await client.query<{id: string}>(
            `SELECT id FROM geo_locations WHERE level = 'DISTRICT' AND parent_id = $1 AND slug = $2 LIMIT 1`,
            [stateId, slugify(district)],
          )
        ).rows[0]?.id;
        if (!distId) {
          distId = (
            await client.query<{id: string}>(
              `INSERT INTO geo_locations (parent_id, level, name, slug) VALUES ($1, 'DISTRICT', $2, $3) RETURNING id`,
              [stateId, district, slugify(district)],
            )
          ).rows[0].id;
        }
        parentForCityId = distId;
      }

      await client.query(
        `INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
         VALUES ($1, 'CITY', $2, $3, $4, $5)
         ON CONFLICT DO NOTHING`,
        [parentForCityId, cityName, canonicalSlug, lat, lng],
      );

      return ins.rows[0];
    });

    invalidateCityCoverageCache();
    res.status(201).json({
      city: {
        id: created.id,
        cityName: created.city_name,
        isOperational: created.is_operational,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateAdminCity(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid city ID.', 'INVALID_ID');
    }

    const b = req.body || {};
    const hasOperationalFlag = typeof b.isOperational === 'boolean';
    const isOperational = hasOperationalFlag ? b.isOperational : null;
    const defaultRadiusKm =
      b.defaultRadiusKm !== undefined && Number.isInteger(Number(b.defaultRadiusKm))
        ? Math.max(1, Math.min(100, Number(b.defaultRadiusKm)))
        : null;
    const notes = b.notes !== undefined ? optionalTrimmedString(b.notes, 300) : undefined;

    let aliases: string[] | null = null;
    if (b.aliases !== undefined) {
      const raw: unknown[] = Array.isArray(b.aliases) ? b.aliases : String(b.aliases || '').split(',');
      aliases = Array.from(
        new Set<string>(raw.map((a) => String(a || '').trim()).filter((a) => a.length >= 2)),
      ).slice(0, 12);
    }

    let latitude: number | null = null;
    let longitude: number | null = null;
    if (b.latitude !== undefined && b.longitude !== undefined) {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, 'Invalid latitude/longitude coordinates.', 'INVALID_COORDINATES');
      }
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }

    const upd = await queryDb<{
      id: string;
      city_name: string;
      is_operational: boolean;
      default_radius_km: number;
      launched_at: string | null;
    }>(
      `UPDATE city_service_coverage
       SET is_operational = COALESCE($1, is_operational),
           default_radius_km = COALESCE($2, default_radius_km),
           notes = CASE WHEN $3::boolean THEN $4 ELSE notes END,
           aliases = COALESCE($5, aliases),
           latitude = COALESCE($6, latitude),
           longitude = COALESCE($7, longitude),
           launched_at = CASE
             WHEN COALESCE($1, is_operational) = TRUE THEN COALESCE(launched_at, NOW())
             ELSE launched_at
           END
       WHERE id = $8
       RETURNING id, city_name, is_operational, default_radius_km, launched_at`,
      [
        isOperational,
        defaultRadiusKm,
        notes !== undefined,
        notes ?? null,
        aliases,
        latitude,
        longitude,
        id,
      ],
    );

    if (upd.rows.length === 0) {
      throw new ApiError(404, 'City coverage record not found.', 'CITY_NOT_FOUND');
    }

    invalidateCityCoverageCache();
    const row = upd.rows[0];
    res.status(200).json({
      city: {
        id: row.id,
        cityName: row.city_name,
        isOperational: row.is_operational,
        defaultRadiusKm: row.default_radius_km,
        launchedAt: row.launched_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function addAdminCityArea(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const cityId = req.params.id;
    if (!isValidUuid(cityId)) {
      throw new ApiError(400, 'Invalid city ID.', 'INVALID_ID');
    }

    const b = req.body || {};
    const areaName = optionalTrimmedString(b.name, 120);
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    if (!areaName || areaName.length < 2) {
      throw new ApiError(400, 'Area name must be at least 2 characters.', 'INVALID_AREA_NAME');
    }

    const cityRes = await queryDb<{
      city_name: string;
      canonical_slug: string;
      state: string;
      country: string;
      latitude: number;
      longitude: number;
    }>(
      `SELECT city_name, canonical_slug, state, country, latitude, longitude
       FROM city_service_coverage WHERE id = $1 LIMIT 1`,
      [cityId],
    );
    if (cityRes.rows.length === 0) {
      throw new ApiError(404, 'City not found.', 'CITY_NOT_FOUND');
    }
    const cityRow = cityRes.rows[0];

    let geoCityId = (
      await queryDb<{id: string}>(
        `SELECT id FROM geo_locations WHERE level = 'CITY' AND slug = $1 LIMIT 1`,
        [cityRow.canonical_slug],
      )
    ).rows[0]?.id;

    if (!geoCityId) {
      const geoIns = await queryDb<{id: string}>(
        `INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
         VALUES (NULL, 'CITY', $1, $2, $3, $4) RETURNING id`,
        [cityRow.city_name, cityRow.canonical_slug, cityRow.latitude, cityRow.longitude],
      );
      geoCityId = geoIns.rows[0].id;
    }

    let lat: number | null = null;
    let lng: number | null = null;
    if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, 'Invalid area coordinates.', 'INVALID_COORDINATES');
      }
      lat = Number(b.latitude);
      lng = Number(b.longitude);
    }

    const areaIns = await queryDb<{id: string; name: string; slug: string; postal_code: string | null}>(
      `INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
       VALUES ($1, 'AREA', $2, $3, $4, $5, $6)
       RETURNING id, name, slug, postal_code`,
      [geoCityId, areaName, slugify(areaName), postalCode, lat, lng],
    );

    invalidateCityCoverageCache();
    res.status(201).json({area: areaIns.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function deleteAdminCityArea(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const areaId = req.params.id;
    if (!isValidUuid(areaId)) {
      throw new ApiError(400, 'Invalid area ID.', 'INVALID_ID');
    }

    const del = await queryDb(
      `DELETE FROM geo_locations WHERE id = $1 AND level = 'AREA'`,
      [areaId],
    );
    if ((del.rowCount || 0) === 0) {
      throw new ApiError(404, 'Area not found.', 'AREA_NOT_FOUND');
    }
    invalidateCityCoverageCache();
    res.status(200).json({deleted: true, id: areaId});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// ADMIN DIRECTORY VERIFICATION QUEUE & DEMO ISOLATION CONTROLS
// ---------------------------------------------------------------------------
const VALID_DIRECTORY_STATUSES = [
  'DISCOVERED',
  'UNCLAIMED',
  'INVITED',
  'CLAIMED',
  'VERIFICATION_PENDING',
  'VERIFIED_PARTNER',
  'REJECTED',
  'SUSPENDED',
];

const VALID_LOCATION_VERIFICATION_STATUSES = [
  'UNVERIFIED',
  'ADDRESS_GEOCODED',
  'OWNER_PIN_CONFIRMED',
  'ADMIN_VERIFIED',
  'NEEDS_REVIEW',
];

export async function listAdminDirectoryEntries(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const locStatus =
      typeof req.query.locationStatus === 'string' ? req.query.locationStatus.toUpperCase() : 'ALL';

    const conditions: string[] = ['COALESCE(bde.is_demo, FALSE) = FALSE'];
    const params: unknown[] = [];

    if (city && city !== 'All') {
      params.push(city);
      conditions.push(`LOWER(bde.city) = LOWER($${params.length})`);
    }
    if (status && status !== 'ALL' && VALID_DIRECTORY_STATUSES.includes(status)) {
      params.push(status);
      conditions.push(`bde.directory_status = $${params.length}`);
    }
    if (locStatus && locStatus !== 'ALL' && VALID_LOCATION_VERIFICATION_STATUSES.includes(locStatus)) {
      params.push(locStatus);
      conditions.push(`bde.location_verification_status = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rowsRes = await queryDb<{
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
      catalogue_count: string;
      updated_at: string;
    }>(
      `SELECT bde.*,
              (SELECT COUNT(*) FROM product_catalogue_items pci WHERE pci.directory_entry_id = bde.id AND pci.is_demo = FALSE) AS catalogue_count
       FROM business_directory_entries bde
       ${whereClause}
       ORDER BY
         CASE bde.location_verification_status
           WHEN 'NEEDS_REVIEW' THEN 0
           WHEN 'UNVERIFIED' THEN 1
           WHEN 'ADDRESS_GEOCODED' THEN 2
           ELSE 3
         END,
         bde.business_name ASC`,
      params,
    );

    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        canonicalKey: r.canonical_key,
        businessName: r.display_name || r.business_name,
        legalName: r.business_name,
        category: r.primary_category,
        streetAddress: r.street_address,
        formattedAddress: r.formatted_address,
        area: r.area,
        city: r.city,
        state: r.state,
        country: r.country,
        postalCode: r.postal_code,
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        placeId: r.place_id,
        geocodeSource: r.geocode_source,
        locationVerificationStatus: r.location_verification_status,
        directoryStatus: r.directory_status,
        displayPhonePublic: r.display_phone_public,
        sourceUrl: r.source_url,
        sourceEvidenceNote: r.source_evidence_note,
        claimedBusinessId: r.claimed_business_id,
        catalogueCount: Number(r.catalogue_count || 0),
        updatedAt: r.updated_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function updateAdminDirectoryEntry(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid directory entry ID.', 'INVALID_ID');
    }

    const b = req.body || {};
    const directoryStatus =
      typeof b.directoryStatus === 'string' && VALID_DIRECTORY_STATUSES.includes(b.directoryStatus)
        ? b.directoryStatus
        : null;
    const locationVerificationStatus =
      typeof b.locationVerificationStatus === 'string' &&
      VALID_LOCATION_VERIFICATION_STATUSES.includes(b.locationVerificationStatus)
        ? b.locationVerificationStatus
        : null;
    const streetAddress = optionalTrimmedString(b.streetAddress || b.addressLine, 280);
    const area = optionalTrimmedString(b.area, 120);
    const sourceEvidenceNote =
      b.sourceEvidenceNote !== undefined ? optionalTrimmedString(b.sourceEvidenceNote, 1000) : undefined;
    const displayPhonePublic =
      b.displayPhonePublic !== undefined ? optionalTrimmedString(b.displayPhonePublic, 40) : undefined;
    const claimedBusinessId =
      b.claimedBusinessId !== undefined && b.claimedBusinessId !== ''
        ? isValidUuid(String(b.claimedBusinessId))
          ? String(b.claimedBusinessId)
          : (() => {
              throw new ApiError(400, 'Invalid claimed business ID.', 'INVALID_ID');
            })()
        : undefined;

    let lat: number | null = null;
    let lng: number | null = null;
    if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, 'Invalid coordinates.', 'INVALID_COORDINATES');
      }
      lat = Number(Number(b.latitude).toFixed(6));
      lng = Number(Number(b.longitude).toFixed(6));
    }

    const upd = await queryDb<{
      id: string;
      business_name: string;
      directory_status: string;
      location_verification_status: string;
      latitude: number | null;
      longitude: number | null;
      place_id: string | null;
      formatted_address: string | null;
      source_evidence_note: string | null;
    }>(
      `UPDATE business_directory_entries
       SET directory_status = COALESCE($1, directory_status),
           location_verification_status = COALESCE($2, location_verification_status),
           street_address = COALESCE($3, street_address),
           area = COALESCE($4, area),
           latitude = COALESCE($5, latitude),
           longitude = COALESCE($6, longitude),
           source_evidence_note = CASE WHEN $7::boolean THEN $8 ELSE source_evidence_note END,
           display_phone_public = CASE WHEN $9::boolean THEN $10 ELSE display_phone_public END,
           claimed_business_id = CASE WHEN $11::boolean THEN $12::uuid ELSE claimed_business_id END
       WHERE id = $13
       RETURNING id, business_name, directory_status, location_verification_status,
                 latitude, longitude, place_id, formatted_address, source_evidence_note`,
      [
        directoryStatus,
        locationVerificationStatus,
        streetAddress,
        area,
        lat,
        lng,
        sourceEvidenceNote !== undefined,
        sourceEvidenceNote ?? null,
        displayPhonePublic !== undefined,
        displayPhonePublic ?? null,
        claimedBusinessId !== undefined,
        claimedBusinessId ?? null,
        id,
      ],
    );

    if (upd.rows.length === 0) {
      throw new ApiError(404, 'Directory entry not found.', 'NOT_FOUND');
    }

    const r = upd.rows[0];
    res.status(200).json({
      entry: {
        id: r.id,
        businessName: r.business_name,
        directoryStatus: r.directory_status,
        locationVerificationStatus: r.location_verification_status,
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        placeId: r.place_id,
        formattedAddress: r.formatted_address,
        sourceEvidenceNote: r.source_evidence_note,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function regeocodeAdminDirectoryEntry(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid directory entry ID.', 'INVALID_ID');
    }

    const existing = await queryDb<{
      id: string;
      business_name: string;
      street_address: string;
      area: string;
      city: string;
      state: string;
      postal_code: string | null;
      location_verification_status: string;
    }>(
      `SELECT id, business_name, street_address, area, city, state, postal_code, location_verification_status
       FROM business_directory_entries WHERE id = $1 LIMIT 1`,
      [id],
    );
    if (existing.rows.length === 0) {
      throw new ApiError(404, 'Directory entry not found.', 'NOT_FOUND');
    }

    const row = existing.rows[0];
    const customQuery = optionalTrimmedString(req.body?.addressQuery, 300);
    const queryStr =
      customQuery ||
      `${row.business_name}, ${row.street_address}, ${row.area}, ${row.city}, ${row.state} ${row.postal_code || ''}, India`;

    const geoResults = await forwardGeocodeAddress(queryStr, 'IN');
    const geo = Array.isArray(geoResults)
      ? geoResults.find((g) => g.latitude !== null && g.longitude !== null) || geoResults[0]
      : null;
    if (!geo || geo.latitude === null || geo.longitude === null) {
      throw new ApiError(
        422,
        'Google Geocoding API returned no match for this address query.',
        'GEOCODE_NO_MATCH',
      );
    }

    const nextLocStatus =
      row.location_verification_status === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : 'ADDRESS_GEOCODED';

    const upd = await queryDb<{
      id: string;
      latitude: number;
      longitude: number;
      formatted_address: string | null;
      place_id: string | null;
      location_verification_status: string;
      geocode_source: string;
    }>(
      `UPDATE business_directory_entries
       SET latitude = $1,
           longitude = $2,
           formatted_address = $3,
           place_id = $4,
           geocode_source = 'GOOGLE_GEOCODING_V4',
           location_verification_status = $5
       WHERE id = $6
       RETURNING id, latitude, longitude, formatted_address, place_id, location_verification_status, geocode_source`,
      [geo.latitude, geo.longitude, geo.formattedAddress, geo.placeId, nextLocStatus, id],
    );

    const u = upd.rows[0];
    res.status(200).json({
      entry: {
        id: u.id,
        latitude: Number(u.latitude),
        longitude: Number(u.longitude),
        formattedAddress: u.formatted_address,
        placeId: u.place_id,
        locationVerificationStatus: u.location_verification_status,
        geocodeSource: u.geocode_source,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function adminResetDemoData(
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await resetDemoEnvironment();
    res.status(200).json({
      reset: true,
      ...result,
    });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// ADMIN TAVLO POINTS CONFIGURATION, LEDGER & AUDIT LOGS + CITY WAITLIST DEMAND
// ---------------------------------------------------------------------------
export async function getAdminPointsOverview(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const q = optionalTrimmedString(req.query.q, 80);
    const [config, ledgerRes, auditRes, customersRes] = await Promise.all([
      getActivePointsConfig(),
      queryDb<{
        id: string;
        user_id: string;
        user_name: string;
        user_email: string;
        delta: number;
        event_type: string;
        order_id: string | null;
        note: string | null;
        created_at: string;
      }>(
        `SELECT pl.id, pl.user_id, u.full_name AS user_name, u.email AS user_email,
                pl.delta, pl.event_type, pl.order_id, pl.note, pl.created_at
         FROM points_ledger pl
         JOIN users u ON u.id = pl.user_id
         WHERE COALESCE(u.is_demo, FALSE) = FALSE
           AND COALESCE(pl.is_demo, FALSE) = FALSE
         ORDER BY pl.created_at DESC
         LIMIT 30`,
      ),
      queryDb<{
        id: string;
        admin_name: string;
        action: string;
        target_type: string;
        target_id: string | null;
        details_json: Record<string, unknown>;
        created_at: string;
      }>(
        `SELECT aal.id, u.full_name AS admin_name, aal.action, aal.target_type,
                aal.target_id, aal.details_json, aal.created_at
         FROM admin_audit_logs aal
         JOIN users u ON u.id = aal.admin_user_id
         WHERE COALESCE(aal.is_demo, FALSE) = FALSE
           AND COALESCE(u.is_demo, FALSE) = FALSE
         ORDER BY aal.created_at DESC
         LIMIT 30`,
      ),
      queryDb<{
        id: string;
        full_name: string;
        email: string;
        balance: string;
        completed_orders: string;
      }>(
        `SELECT u.id, u.full_name, u.email,
                COALESCE((SELECT SUM(pl.delta) FROM points_ledger pl WHERE pl.user_id = u.id), 0) AS balance,
                (SELECT COUNT(*) FROM orders o WHERE o.customer_user_id = u.id AND o.status = 'COMPLETED') AS completed_orders
         FROM users u
         WHERE u.role = 'CUSTOMER'
           AND COALESCE(u.is_demo, FALSE) = FALSE
           AND ($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%')
         ORDER BY balance DESC, u.created_at DESC
         LIMIT 15`,
        [q],
      ),
    ]);

    res.status(200).json({
      config,
      recentLedger: ledgerRes.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userName: r.user_name,
        userEmail: r.user_email,
        delta: Number(r.delta),
        eventType: r.event_type,
        orderId: r.order_id,
        note: r.note,
        createdAt: r.created_at,
      })),
      auditLogs: auditRes.rows.map((a) => ({
        id: a.id,
        adminName: a.admin_name,
        action: a.action,
        targetType: a.target_type,
        targetId: a.target_id,
        details: a.details_json || {},
        createdAt: a.created_at,
      })),
      customers: customersRes.rows.map((c) => ({
        id: c.id,
        fullName: c.full_name,
        email: c.email,
        pointsBalance: Number(c.balance || 0),
        completedOrders: Number(c.completed_orders || 0),
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function updateAdminPointsConfig(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const b = req.body || {};
    const pointsPerCompletedOrder = Number(b.pointsPerCompletedOrder);
    const pointsPer100Inr = Number(b.pointsPer100Inr);
    const referralBonusPoints = Number(b.referralBonusPoints);
    const minOrderCentsForPoints = Number(b.minOrderCentsForPoints);

    if (
      !Number.isInteger(pointsPerCompletedOrder) ||
      pointsPerCompletedOrder < 0 ||
      pointsPerCompletedOrder > 500 ||
      !Number.isInteger(pointsPer100Inr) ||
      pointsPer100Inr < 0 ||
      pointsPer100Inr > 500 ||
      !Number.isInteger(referralBonusPoints) ||
      referralBonusPoints < 0 ||
      referralBonusPoints > 1000 ||
      !Number.isInteger(minOrderCentsForPoints) ||
      minOrderCentsForPoints < 0 ||
      minOrderCentsForPoints > 500000
    ) {
      throw new ApiError(400, 'All points configuration parameters must be valid non-negative integers.', 'INVALID_POINTS_CONFIG');
    }

    const updated = await updatePointsConfigByAdmin({
      adminUserId: req.user!.id,
      pointsPerCompletedOrder,
      pointsPer100Inr,
      referralBonusPoints,
      minOrderCentsForPoints,
    });

    res.status(200).json({config: updated});
  } catch (err) {
    next(err);
  }
}

export async function adjustAdminCustomerPoints(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const targetUserId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    const delta = Number(req.body?.delta);
    const note = optionalTrimmedString(req.body?.note || req.body?.reason, 240);

    if (!isValidUuid(targetUserId)) {
      throw new ApiError(400, 'Valid customer user ID is required.', 'INVALID_USER_ID');
    }
    if (!note || note.length < 4) {
      throw new ApiError(400, 'An audit note/reason of at least 4 characters is required.', 'MISSING_AUDIT_NOTE');
    }

    const adjustment = await adjustUserPointsByAdmin({
      adminUserId: req.user!.id,
      targetUserId,
      delta,
      note,
    });

    await dispatchNotification({
      userId: targetUserId,
      role: 'CUSTOMER',
      eventType: 'POINTS_ADJUSTED',
      title:
        delta > 0
          ? `+${delta} TAVLO Points credited`
          : `${delta} TAVLO Points adjusted`,
      body: `${note} (Current balance: ${adjustment.newBalance} pts)`,
      linkPath: '/customer/points',
      entityType: 'points_ledger',
      entityId: adjustment.ledgerEntryId,
      dedupKey: `pts_adj_${adjustment.ledgerEntryId}`,
      preferenceCategory: 'orderUpdates',
    });

    res.status(201).json({adjustment});
  } catch (err) {
    next(err);
  }
}

export async function listAdminWaitlistRequests(
  _req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const [summaryRes, recentRes] = await Promise.all([
      queryDb<{
        city_name: string;
        state_name: string | null;
        request_count: string;
        latest_at: string;
      }>(
        `SELECT MAX(city_name) AS city_name, MAX(state_name) AS state_name,
                COUNT(*) AS request_count, MAX(created_at) AS latest_at
         FROM city_waitlist_requests
         WHERE COALESCE(is_demo, FALSE) = FALSE
         GROUP BY LOWER(city_name)
         ORDER BY request_count DESC, latest_at DESC
         LIMIT 25`,
      ),
      queryDb<{
        id: string;
        city_name: string;
        state_name: string | null;
        locality: string | null;
        email: string;
        created_at: string;
      }>(
        `SELECT id, city_name, state_name, locality, email, created_at
         FROM city_waitlist_requests
         WHERE COALESCE(is_demo, FALSE) = FALSE
         ORDER BY created_at DESC
         LIMIT 40`,
      ),
    ]);

    res.status(200).json({
      summary: summaryRes.rows.map((s) => ({
        cityName: s.city_name,
        stateName: s.state_name,
        requestCount: Number(s.request_count || 0),
        latestAt: s.latest_at,
      })),
      requests: recentRes.rows.map((r) => ({
        id: r.id,
        cityName: r.city_name,
        stateName: r.state_name,
        locality: r.locality,
        email: r.email,
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}
