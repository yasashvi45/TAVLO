import fs from 'fs';
import type {NextFunction, Response} from 'express';
import {queryDb, withTransaction} from '../config/db.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {
  resolvePrivateDocumentPath,
  sanitizeOriginalFilename,
  storePrivateVerificationDocument,
} from '../services/documentStorage.ts';
import {isValidCoordinates} from '../services/geoService.ts';
import {dispatchAdminNotifications, dispatchNotification} from '../services/notificationService.ts';
import {
  expireOverdueReservations,
  restoreListingAndVariantInventory,
} from '../services/reservationLifecycle.ts';
import {
  isNonEmptyString,
  isValidDocType,
  isValidIsoDate,
  isValidUuid,
  optionalTrimmedString,
  parsePositiveCents,
  parsePositiveInt,
  sanitizeDietaryLabels,
} from '../utils/validation.ts';

async function getOwnedBiz(userId: string) {
  const res = await queryDb<{
    id: string;
    owner_user_id: string;
    business_name: string;
    display_name: string | null;
    approval_status: string;
    is_suspended: boolean;
  }>(
    `SELECT id, owner_user_id, business_name, display_name, approval_status, is_suspended
     FROM businesses WHERE owner_user_id = $1 LIMIT 1`,
    [userId],
  );
  if (res.rows.length === 0) {
    throw new ApiError(404, 'Business profile not found for this account.', 'BUSINESS_NOT_FOUND');
  }
  return res.rows[0];
}

function assertCanOperate(biz: {approval_status: string; is_suspended: boolean}) {
  if (biz.approval_status !== 'APPROVED') {
    throw new ApiError(
      403,
      `Your business account is currently ${biz.approval_status}. Admin approval is required.`,
      'BUSINESS_NOT_APPROVED',
    );
  }
  if (biz.is_suspended) {
    throw new ApiError(403, 'Your business account is currently suspended.', 'BUSINESS_SUSPENDED');
  }
}

// ---------------------------------------------------------------------------
// BUSINESS BRANCHES CRUD
// ---------------------------------------------------------------------------
export async function listBusinessBranches(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const resRows = await queryDb<{
      id: string;
      branch_name: string;
      contact_phone: string | null;
      street_address: string;
      area: string;
      city: string;
      district: string | null;
      state: string | null;
      country: string;
      postal_code: string | null;
      landmark: string | null;
      latitude: number | null;
      longitude: number | null;
      operating_hours: string | null;
      pickup_instructions: string | null;
      google_place_id: string | null;
      is_primary: boolean;
      is_active: boolean;
      created_at: string;
    }>(
      `SELECT * FROM business_branches WHERE business_id = $1 ORDER BY is_primary DESC, created_at ASC`,
      [biz.id],
    );

    res.status(200).json({
      items: resRows.rows.map((r) => ({
        id: r.id,
        branchName: r.branch_name,
        contactPhone: r.contact_phone,
        streetAddress: r.street_address,
        area: r.area,
        city: r.city,
        district: r.district,
        state: r.state,
        country: r.country,
        postalCode: r.postal_code,
        landmark: r.landmark,
        latitude: r.latitude,
        longitude: r.longitude,
        operatingHours: r.operating_hours,
        pickupInstructions: r.pickup_instructions,
        googlePlaceId: r.google_place_id,
        isPrimary: r.is_primary,
        isActive: r.is_active,
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function createBusinessBranch(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const b = req.body || {};

    const branchName = optionalTrimmedString(b.branchName, 140);
    const contactPhone = optionalTrimmedString(b.contactPhone, 32);
    const streetAddress = optionalTrimmedString(b.streetAddress, 240);
    const area = optionalTrimmedString(b.area, 120);
    const city = optionalTrimmedString(b.city, 120);
    const district = optionalTrimmedString(b.district, 120);
    const state = optionalTrimmedString(b.state, 120);
    const country = optionalTrimmedString(b.country, 80) || 'India';
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    const landmark = optionalTrimmedString(b.landmark, 160);
    const operatingHours = optionalTrimmedString(b.operatingHours, 160);
    const pickupInstructions = optionalTrimmedString(b.pickupInstructions, 300);
    const googlePlaceId = optionalTrimmedString(b.googlePlaceId, 120);
    const isPrimary = Boolean(b.isPrimary);

    if (!branchName || !streetAddress || !area || !city) {
      throw new ApiError(400, 'Branch name, street address, area, and city are required.', 'INVALID_BRANCH');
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

    const branch = await withTransaction(async (client) => {
      if (isPrimary) {
        await client.query(`UPDATE business_branches SET is_primary = FALSE WHERE business_id = $1`, [
          biz.id,
        ]);
      }
      const inserted = await client.query<{id: string}>(
        `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city,
           district, state, country, postal_code, landmark, latitude, longitude,
           operating_hours, pickup_instructions, google_place_id, is_primary
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING id`,
        [
          biz.id,
          branchName,
          contactPhone,
          streetAddress,
          area,
          city,
          district,
          state,
          country,
          postalCode,
          landmark,
          latitude,
          longitude,
          operatingHours,
          pickupInstructions,
          googlePlaceId,
          isPrimary,
        ],
      );
      return {id: inserted.rows[0].id, branchName};
    });

    res.status(201).json({branch});
  } catch (err) {
    next(err);
  }
}

export async function updateBusinessBranch(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const branchId = req.params.id;
    if (!isValidUuid(branchId)) {
      throw new ApiError(400, 'Invalid branch ID.', 'INVALID_ID');
    }
    const b = req.body || {};

    const branchName = optionalTrimmedString(b.branchName, 140);
    const contactPhone = optionalTrimmedString(b.contactPhone, 32);
    const streetAddress = optionalTrimmedString(b.streetAddress, 240);
    const area = optionalTrimmedString(b.area, 120);
    const city = optionalTrimmedString(b.city, 120);
    const district = optionalTrimmedString(b.district, 120);
    const state = optionalTrimmedString(b.state, 120);
    const country = optionalTrimmedString(b.country, 80) || 'India';
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    const landmark = optionalTrimmedString(b.landmark, 160);
    const operatingHours = optionalTrimmedString(b.operatingHours, 160);
    const pickupInstructions = optionalTrimmedString(b.pickupInstructions, 300);
    const googlePlaceId = optionalTrimmedString(b.googlePlaceId, 120);
    const isPrimary = Boolean(b.isPrimary);
    const isActive = b.isActive !== false;

    if (!branchName || !streetAddress || !area || !city) {
      throw new ApiError(400, 'Branch name, street address, area, and city are required.', 'INVALID_BRANCH');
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

    await withTransaction(async (client) => {
      if (isPrimary) {
        await client.query(`UPDATE business_branches SET is_primary = FALSE WHERE business_id = $1`, [
          biz.id,
        ]);
      }
      const updated = await client.query(
        `UPDATE business_branches
         SET branch_name = $1, contact_phone = $2, street_address = $3, area = $4, city = $5,
             district = $6, state = $7, country = $8, postal_code = $9, landmark = $10,
             latitude = $11, longitude = $12, operating_hours = $13, pickup_instructions = $14,
             google_place_id = $15, is_primary = $16, is_active = $17
         WHERE id = $18 AND business_id = $19`,
        [
          branchName,
          contactPhone,
          streetAddress,
          area,
          city,
          district,
          state,
          country,
          postalCode,
          landmark,
          latitude,
          longitude,
          operatingHours,
          pickupInstructions,
          googlePlaceId,
          isPrimary,
          isActive,
          branchId,
          biz.id,
        ],
      );
      if ((updated.rowCount || 0) === 0) {
        throw new ApiError(404, 'Branch not found.', 'BRANCH_NOT_FOUND');
      }
    });

    res.status(200).json({updated: true, id: branchId});
  } catch (err) {
    next(err);
  }
}

export async function deleteBusinessBranch(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const branchId = req.params.id;
    if (!isValidUuid(branchId)) {
      throw new ApiError(400, 'Invalid branch ID.', 'INVALID_ID');
    }
    const del = await queryDb(`DELETE FROM business_branches WHERE id = $1 AND business_id = $2`, [
      branchId,
      biz.id,
    ]);
    if ((del.rowCount || 0) === 0) {
      throw new ApiError(404, 'Branch not found.', 'BRANCH_NOT_FOUND');
    }
    res.status(200).json({deleted: true, id: branchId});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// PRIVATE VERIFICATION DOCUMENTS
// ---------------------------------------------------------------------------
export async function listBusinessVerificationDocs(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const docsRes = await queryDb<{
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
      [biz.id],
    );

    res.status(200).json({
      items: docsRes.rows.map((d) => ({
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

export async function uploadBusinessVerificationDoc(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const body = req.body || {};

    const docType = typeof body.documentType === 'string' ? body.documentType.trim().toUpperCase() : '';
    const documentNumber = optionalTrimmedString(body.documentNumber, 120);
    const originalFilename = optionalTrimmedString(body.originalFilename, 140) || 'document';
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const expiresAt = body.expiresAt ? String(body.expiresAt) : null;

    if (!isValidDocType(docType)) {
      throw new ApiError(400, 'Please choose a valid verification document type.', 'INVALID_DOC_TYPE');
    }
    if (expiresAt && !isValidIsoDate(expiresAt)) {
      throw new ApiError(400, 'Invalid document expiry date.', 'INVALID_EXPIRY_DATE');
    }
    if (!dataUrl) {
      throw new ApiError(400, 'Please attach a PDF, JPEG, PNG, or WebP document file.', 'MISSING_FILE');
    }

    const stored = storePrivateVerificationDocument({
      businessId: biz.id,
      dataUrl,
      originalFilename,
    });

    const inserted = await withTransaction(async (client) => {
      const resInsert = await client.query<{id: string; status: string; created_at: string}>(
        `INSERT INTO business_verification_documents (
           business_id, document_type, document_number, storage_key,
           original_filename, mime_type, file_size_bytes, status, expires_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'UPLOADED', $8)
         RETURNING id, status, created_at`,
        [
          biz.id,
          docType,
          documentNumber,
          stored.storageKey,
          stored.originalFilename,
          stored.mimeType,
          stored.fileSizeBytes,
          expiresAt ? new Date(expiresAt).toISOString() : null,
        ],
      );

      await client.query(
        `UPDATE businesses
         SET verification_status = CASE
           WHEN verification_status = 'VERIFIED' THEN 'VERIFIED'
           ELSE 'DOCUMENTS_SUBMITTED'
         END
         WHERE id = $1`,
        [biz.id],
      );

      return resInsert.rows[0];
    });

    await dispatchAdminNotifications({
      eventType: 'DOC_UPLOADED',
      title: `Verification doc submitted by ${biz.display_name || biz.business_name}`,
      body: `${docType.replace(/_/g, ' ')} was uploaded for administrative verification.`,
      linkPath: '/admin/businesses',
      entityType: 'business',
      entityId: biz.id,
      dedupKey: `admin_doc_${inserted.id}`,
      preferenceCategory: 'approvalUpdates',
    });

    res.status(201).json({
      document: {
        id: inserted.id,
        documentType: docType,
        documentNumber,
        originalFilename: stored.originalFilename,
        mimeType: stored.mimeType,
        fileSizeBytes: stored.fileSizeBytes,
        status: inserted.status,
        createdAt: inserted.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function streamBusinessVerificationDoc(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const docId = req.params.id;
    if (!isValidUuid(docId)) {
      throw new ApiError(400, 'Invalid document ID.', 'INVALID_ID');
    }

    const docRes = await queryDb<{
      business_id: string;
      storage_key: string;
      original_filename: string;
      mime_type: string;
    }>(
      `SELECT business_id, storage_key, original_filename, mime_type
       FROM business_verification_documents
       WHERE id = $1
       LIMIT 1`,
      [docId],
    );

    if (docRes.rows.length === 0) {
      throw new ApiError(404, 'Verification document not found.', 'DOC_NOT_FOUND');
    }
    const doc = docRes.rows[0];
    if (doc.business_id !== biz.id) {
      throw new ApiError(403, 'You do not have permission to view this private document.', 'FORBIDDEN');
    }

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

export async function deleteBusinessVerificationDoc(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const docId = req.params.id;
    if (!isValidUuid(docId)) {
      throw new ApiError(400, 'Invalid document ID.', 'INVALID_ID');
    }

    const docRes = await queryDb<{id: string; storage_key: string; status: string}>(
      `SELECT id, storage_key, status
       FROM business_verification_documents
       WHERE id = $1 AND business_id = $2
       LIMIT 1`,
      [docId, biz.id],
    );
    if (docRes.rows.length === 0) {
      throw new ApiError(404, 'Verification document not found.', 'DOC_NOT_FOUND');
    }
    const doc = docRes.rows[0];
    if (doc.status === 'VERIFIED') {
      throw new ApiError(409, 'Verified documents cannot be deleted.', 'CANNOT_DELETE_VERIFIED_DOC');
    }

    await queryDb(`DELETE FROM business_verification_documents WHERE id = $1 AND business_id = $2`, [
      docId,
      biz.id,
    ]);
    try {
      const p = resolvePrivateDocumentPath(doc.storage_key);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore missing file cleanup
    }

    res.status(200).json({deleted: true, id: docId});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// CATALOG PRODUCT QUICK ACTIONS (PAUSE / UNPAUSE / DUPLICATE / INLINE STOCK)
// ---------------------------------------------------------------------------
export async function pauseBusinessListing(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    const upd = await queryDb<{id: string; status: string}>(
      `UPDATE food_listings
       SET status = 'PAUSED'
       WHERE id = $1 AND business_id = $2 AND status IN ('ACTIVE', 'SOLD_OUT')
       RETURNING id, status`,
      [listingId, biz.id],
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, 'Active listing not found or cannot be paused.', 'LISTING_NOT_FOUND');
    }
    res.status(200).json({listing: upd.rows[0]});
  } catch (err) {
    next(err);
  }
}

export async function unpauseBusinessListing(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    assertCanOperate(biz);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    const upd = await queryDb<{id: string; status: string; remaining_quantity: number}>(
      `UPDATE food_listings
       SET status = CASE WHEN remaining_quantity > 0 THEN 'ACTIVE' ELSE 'SOLD_OUT' END
       WHERE id = $1 AND business_id = $2 AND status = 'PAUSED'
       RETURNING id, status, remaining_quantity`,
      [listingId, biz.id],
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, 'Paused listing not found.', 'LISTING_NOT_FOUND');
    }
    res.status(200).json({
      listing: {
        id: upd.rows[0].id,
        status: upd.rows[0].status,
        remainingQuantity: upd.rows[0].remaining_quantity,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function adjustBusinessListingStock(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    const deltaRaw = req.body?.delta !== undefined ? Number(req.body.delta) : null;
    const explicitQtyRaw =
      req.body?.remainingQuantity !== undefined ? Number(req.body.remainingQuantity) : null;

    if (
      (deltaRaw === null || !Number.isInteger(deltaRaw)) &&
      (explicitQtyRaw === null || !Number.isInteger(explicitQtyRaw))
    ) {
      throw new ApiError(400, 'Provide an integer delta or remainingQuantity.', 'INVALID_QUANTITY');
    }

    const updated = await withTransaction(async (client) => {
      const existing = await client.query<{
        id: string;
        business_id: string;
        total_quantity: number;
        remaining_quantity: number;
        status: string;
        pickup_end_at: string;
      }>(
        `SELECT id, business_id, total_quantity, remaining_quantity, status, pickup_end_at
         FROM food_listings WHERE id = $1 FOR UPDATE`,
        [listingId],
      );
      if (existing.rows.length === 0) {
        throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
      }
      const cur = existing.rows[0];
      if (cur.business_id !== biz.id) {
        throw new ApiError(403, 'Forbidden.', 'FORBIDDEN');
      }
      if (cur.status === 'MODERATED' || cur.status === 'ARCHIVED') {
        throw new ApiError(409, `Cannot adjust stock on a ${cur.status.toLowerCase()} listing.`, 'INVALID_STATUS');
      }

      const nextRemaining = Math.max(
        0,
        Math.min(
          500,
          explicitQtyRaw !== null ? explicitQtyRaw : cur.remaining_quantity + (deltaRaw || 0),
        ),
      );
      const reservedSoFar = Math.max(0, cur.total_quantity - cur.remaining_quantity);
      const nextTotal = Math.max(cur.total_quantity, reservedSoFar + nextRemaining);

      let nextStatus = cur.status;
      if (cur.status !== 'PAUSED') {
        if (nextRemaining === 0) {
          nextStatus = 'SOLD_OUT';
        } else if (new Date(cur.pickup_end_at).getTime() > Date.now()) {
          assertCanOperate(biz);
          nextStatus = 'ACTIVE';
        }
      }

      await client.query(
        `UPDATE food_listings
         SET remaining_quantity = $1, total_quantity = $2, status = $3
         WHERE id = $4`,
        [nextRemaining, nextTotal, nextStatus, cur.id],
      );

      return {
        id: cur.id,
        remainingQuantity: nextRemaining,
        totalQuantity: nextTotal,
        status: nextStatus,
      };
    });

    res.status(200).json({listing: updated});
  } catch (err) {
    next(err);
  }
}

export async function duplicateBusinessListing(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    assertCanOperate(biz);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    const cloned = await withTransaction(async (client) => {
      const srcRes = await client.query<{
        title: string;
        category: string;
        category_id: string | null;
        subcategory_id: string | null;
        branch_id: string | null;
        sku: string | null;
        unit_of_measure: string;
        unit_size: string | null;
        dietary_labels: string[];
        storage_instructions: string | null;
        description: string;
        ingredients: string | null;
        allergens: string;
        handling_notes: string | null;
        image_url: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        total_quantity: number;
      }>(`SELECT * FROM food_listings WHERE id = $1 AND business_id = $2 LIMIT 1`, [
        listingId,
        biz.id,
      ]);

      if (srcRes.rows.length === 0) {
        throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
      }
      const s = srcRes.rows[0];
      const startAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const endAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();

      const ins = await client.query<{id: string; title: string; status: string}>(
        `INSERT INTO food_listings (
           business_id, title, category, category_id, subcategory_id, branch_id, sku,
           unit_of_measure, unit_size, dietary_labels, storage_instructions,
           description, ingredients, allergens, handling_notes, image_url,
           original_price_cents, surplus_price_cents, total_quantity, remaining_quantity,
           pickup_start_at, pickup_end_at, status
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11,
           $12, $13, $14, $15, $16,
           $17::bigint, $18::bigint, $19, $19,
           $20, $21, 'ACTIVE'
         )
         RETURNING id, title, status`,
        [
          biz.id,
          `${s.title} (Copy)`.slice(0, 160),
          s.category,
          s.category_id,
          s.subcategory_id,
          s.branch_id,
          s.sku ? `${s.sku}-COPY`.slice(0, 60) : null,
          s.unit_of_measure,
          s.unit_size,
          s.dietary_labels || [],
          s.storage_instructions,
          s.description,
          s.ingredients,
          s.allergens,
          s.handling_notes,
          s.image_url,
          s.original_price_cents,
          s.surplus_price_cents,
          s.total_quantity,
          startAt,
          endAt,
        ],
      );

      const newListingId = ins.rows[0].id;
      const vars = await client.query<{
        variant_label: string;
        unit_size: string | null;
        sku: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        total_quantity: number;
        is_default: boolean;
      }>(`SELECT * FROM product_variants WHERE listing_id = $1 AND is_active = TRUE`, [listingId]);

      for (const v of vars.rows) {
        await client.query(
          `INSERT INTO product_variants (
             listing_id, variant_label, unit_size, sku,
             original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default
           )
           VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, $7, $7, $8)`,
          [
            newListingId,
            v.variant_label,
            v.unit_size,
            v.sku,
            v.original_price_cents,
            v.surplus_price_cents,
            v.total_quantity,
            v.is_default,
          ],
        );
      }

      return ins.rows[0];
    });

    res.status(201).json({listing: cloned});
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// CSV EXPORT & BULK IMPORT (DRY-RUN VALIDATE + TRANSACTIONAL COMMIT)
// ---------------------------------------------------------------------------
function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function parseCsvText(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

export async function exportBusinessListingsCsv(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const rowsRes = await queryDb<{
      title: string;
      category: string;
      sku: string | null;
      unit_of_measure: string;
      unit_size: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      total_quantity: number;
      remaining_quantity: number;
      status: string;
      dietary_labels: string[];
      allergens: string;
      pickup_start_at: string;
      pickup_end_at: string;
      description: string;
    }>(
      `SELECT title, category, sku, unit_of_measure, unit_size,
              original_price_cents, surplus_price_cents, total_quantity, remaining_quantity,
              status, dietary_labels, allergens, pickup_start_at, pickup_end_at, description
       FROM food_listings
       WHERE business_id = $1
       ORDER BY created_at DESC`,
      [biz.id],
    );

    const header = [
      'title',
      'category',
      'sku',
      'unitOfMeasure',
      'unitSize',
      'originalPrice',
      'surplusPrice',
      'totalQuantity',
      'remainingQuantity',
      'status',
      'dietaryLabels',
      'allergens',
      'pickupStartAt',
      'pickupEndAt',
      'description',
    ];

    const lines = [header.join(',')];
    for (const r of rowsRes.rows) {
      lines.push(
        [
          r.title,
          r.category,
          r.sku || '',
          r.unit_of_measure,
          r.unit_size || '',
          (Number(r.original_price_cents) / 100).toFixed(2),
          (Number(r.surplus_price_cents) / 100).toFixed(2),
          r.total_quantity,
          r.remaining_quantity,
          r.status,
          (r.dietary_labels || []).join('|'),
          r.allergens,
          r.pickup_start_at,
          r.pickup_end_at,
          r.description,
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tavlo-catalog.csv"');
    res.status(200).send(lines.join('\n'));
  } catch (err) {
    next(err);
  }
}

interface ParsedCsvImportRow {
  rowNumber: number;
  title: string | null;
  category: string | null;
  categoryId: string | null;
  sku: string | null;
  unitOfMeasure: string;
  unitSize: string | null;
  originalPriceCents: number | null;
  surplusPriceCents: number | null;
  totalQuantity: number;
  dietaryLabels: string[];
  allergens: string;
  description: string | null;
  pickupStartAt: string;
  pickupEndAt: string;
  errors: string[];
}

async function validateCsvRows(csvText: string) {
  const matrix = parseCsvText(csvText);
  if (matrix.length < 2) {
    throw new ApiError(400, 'CSV must include a header row and at least one product row.', 'EMPTY_CSV');
  }
  if (matrix.length > 101) {
    throw new ApiError(400, 'Bulk import supports up to 100 products per batch.', 'CSV_TOO_LARGE');
  }

  const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  const catRes = await queryDb<{id: string; name: string; slug: string}>(
    `SELECT id, name, slug FROM categories WHERE is_active = TRUE`,
  );
  const catLookup = new Map<string, {id: string; name: string}>();
  for (const c of catRes.rows) {
    catLookup.set(c.name.toLowerCase(), {id: c.id, name: c.name});
    catLookup.set(c.slug.toLowerCase(), {id: c.id, name: c.name});
  }

  const pickCell = (cells: string[], aliases: string[]): string => {
    for (const alias of aliases) {
      const idx = headers.indexOf(alias);
      if (idx !== -1 && cells[idx] !== undefined) {
        return cells[idx].trim();
      }
    }
    return '';
  };

  const defaultStart = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const defaultEnd = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();

  const parsedRows: ParsedCsvImportRow[] = [];
  for (let rIdx = 1; rIdx < matrix.length; rIdx += 1) {
    const cells = matrix[rIdx];
    const rowNum = rIdx + 1;
    const errors: string[] = [];

    const title = optionalTrimmedString(pickCell(cells, ['title', 'name', 'productname']), 160);
    const rawCat = optionalTrimmedString(pickCell(cells, ['category', 'categoryname']), 80);
    const matchedCat = rawCat ? catLookup.get(rawCat.toLowerCase()) || null : null;
    const category = matchedCat?.name || rawCat;
    const sku = optionalTrimmedString(pickCell(cells, ['sku', 'productcode']), 60);
    const unitOfMeasure =
      optionalTrimmedString(pickCell(cells, ['unitofmeasure', 'unit']), 30) || 'parcel';
    const unitSize = optionalTrimmedString(pickCell(cells, ['unitsize', 'packsize', 'weight']), 40);
    const originalPriceCents = parsePositiveCents(
      pickCell(cells, ['originalprice', 'mrp', 'retailprice']),
    );
    const surplusPriceCents = parsePositiveCents(
      pickCell(cells, ['surplusprice', 'price', 'sellingprice']),
    );
    const qtyRaw = Number(pickCell(cells, ['quantity', 'totalquantity', 'stock']));
    const totalQuantity = Number.isInteger(qtyRaw) ? qtyRaw : 0;
    const rawDietary = pickCell(cells, ['dietarylabels', 'dietary']);
    const dietaryLabels = sanitizeDietaryLabels(
      rawDietary ? rawDietary.split(/[|,]/).map((x) => x.trim()) : [],
    );
    const allergens =
      optionalTrimmedString(pickCell(cells, ['allergens']), 300) || 'None declared';
    const description =
      optionalTrimmedString(pickCell(cells, ['description', 'details']), 1000) ||
      (title ? `Fresh surplus ${title} packed for neighborhood pickup.` : null);

    const rawStart = pickCell(cells, ['pickupstartat', 'pickupstart']);
    const rawEnd = pickCell(cells, ['pickupendat', 'pickupend']);
    const pickupStartAt = rawStart && isValidIsoDate(rawStart) ? new Date(rawStart).toISOString() : defaultStart;
    const pickupEndAt = rawEnd && isValidIsoDate(rawEnd) ? new Date(rawEnd).toISOString() : defaultEnd;

    if (!title || title.length < 2) errors.push('Title must be at least 2 characters.');
    if (!category) errors.push('Category is required.');
    if (!originalPriceCents) errors.push('Original price must be > 0.');
    if (!surplusPriceCents) errors.push('Surplus price must be > 0.');
    if (originalPriceCents && surplusPriceCents && surplusPriceCents > originalPriceCents) {
      errors.push('Surplus price cannot exceed original price.');
    }
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 500) {
      errors.push('Quantity must be an integer between 1 and 500.');
    }
    if (Date.parse(pickupEndAt) <= Date.parse(pickupStartAt) || Date.parse(pickupEndAt) <= Date.now()) {
      errors.push('Pickup end timestamp must be in the future and after pickup start.');
    }

    parsedRows.push({
      rowNumber: rowNum,
      title,
      category,
      categoryId: matchedCat?.id || null,
      sku,
      unitOfMeasure,
      unitSize,
      originalPriceCents,
      surplusPriceCents,
      totalQuantity,
      dietaryLabels,
      allergens,
      description,
      pickupStartAt,
      pickupEndAt,
      errors,
    });
  }

  return parsedRows;
}

export async function validateBusinessListingsImport(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await getOwnedBiz(req.user!.id);
    const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
    if (!isNonEmptyString(csvText, 500000)) {
      throw new ApiError(400, 'Please paste or upload CSV data to validate.', 'MISSING_CSV');
    }

    const rows = await validateCsvRows(csvText);
    const validCount = rows.filter((r) => r.errors.length === 0).length;
    const invalidCount = rows.length - validCount;

    res.status(200).json({
      totalRows: rows.length,
      validCount,
      invalidCount,
      rows,
    });
  } catch (err) {
    next(err);
  }
}

export async function commitBusinessListingsImport(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    assertCanOperate(biz);

    const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
    if (!isNonEmptyString(csvText, 500000)) {
      throw new ApiError(400, 'CSV data is required for import.', 'MISSING_CSV');
    }

    const rows = await validateCsvRows(csvText);
    const validRows = rows.filter((r) => r.errors.length === 0);
    if (validRows.length === 0) {
      throw new ApiError(400, 'No valid product rows found in CSV.', 'NO_VALID_ROWS');
    }

    const createdIds = await withTransaction(async (client) => {
      const ids: string[] = [];
      for (const r of validRows) {
        const ins = await client.query<{id: string}>(
          `INSERT INTO food_listings (
             business_id, title, category, category_id, sku, unit_of_measure, unit_size,
             dietary_labels, description, allergens, original_price_cents, surplus_price_cents,
             total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, status
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11::bigint, $12::bigint,
             $13, $13, $14, $15, 'ACTIVE'
           )
           RETURNING id`,
          [
            biz.id,
            r.title!,
            r.category!,
            r.categoryId,
            r.sku,
            r.unitOfMeasure,
            r.unitSize,
            r.dietaryLabels,
            r.description!,
            r.allergens,
            r.originalPriceCents!.toString(),
            r.surplusPriceCents!.toString(),
            r.totalQuantity,
            r.pickupStartAt,
            r.pickupEndAt,
          ],
        );
        ids.push(ins.rows[0].id);
      }
      return ids;
    });

    res.status(201).json({
      importedCount: createdIds.length,
      skippedInvalidCount: rows.length - validRows.length,
      listingIds: createdIds,
    });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------
// BUSINESS ORDER LIFECYCLE (LIST / DETAIL / CONFIRM / READY / REJECT)
// ---------------------------------------------------------------------------
export async function listBusinessOrders(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    await expireOverdueReservations();

    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ['o.business_id = $1'];
    const params: unknown[] = [biz.id];

    if (
      ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(
        statusParam,
      )
    ) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    } else if (statusParam === 'ACTIVE') {
      conditions.push(`o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')`);
    }

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(o.order_number ILIKE $${idx} OR cu.full_name ILIKE $${idx} OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.title_snapshot ILIKE $${idx}))`,
      );
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
      id: string;
      order_number: string;
      customer_name: string;
      status: string;
      payment_method: string;
      payment_status: string;
      subtotal_cents: string;
      pickup_start_at: string;
      pickup_end_at: string;
      branch_name: string | null;
      customer_notes: string | null;
      rejection_reason: string | null;
      created_at: string;
      completed_at: string | null;
    }>(
      `SELECT
         o.id, o.order_number, cu.full_name AS customer_name,
         o.status, o.payment_method, o.payment_status, o.subtotal_cents,
         o.pickup_start_at, o.pickup_end_at, bb.branch_name,
         o.customer_notes, o.rejection_reason, o.created_at, o.completed_at
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE ${whereClause}
       ORDER BY
         CASE WHEN o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') THEN 0 ELSE 1 END,
         o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    const orderIds = rowsRes.rows.map((r) => r.id);
    const itemsMap = new Map<
      string,
      Array<{title: string; variantLabel: string | null; quantity: number; lineTotalCents: number}>
    >();

    if (orderIds.length > 0) {
      const itemsRes = await queryDb<{
        order_id: string;
        title_snapshot: string;
        variant_label_snapshot: string | null;
        quantity: number;
        line_total_cents: string;
      }>(
        `SELECT order_id, title_snapshot, variant_label_snapshot, quantity, line_total_cents
         FROM order_items
         WHERE order_id = ANY($1::uuid[])`,
        [orderIds],
      );
      for (const item of itemsRes.rows) {
        const arr = itemsMap.get(item.order_id) || [];
        arr.push({
          title: item.title_snapshot,
          variantLabel: item.variant_label_snapshot,
          quantity: item.quantity,
          lineTotalCents: Number(item.line_total_cents),
        });
        itemsMap.set(item.order_id, arr);
      }
    }

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        customerName: row.customer_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        branchName: row.branch_name,
        customerNotes: row.customer_notes,
        rejectionReason: row.rejection_reason,
        createdAt: row.created_at,
        completedAt: row.completed_at,
        items: itemsMap.get(row.id) || [],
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

export async function getBusinessOrderDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    }

    await expireOverdueReservations();

    const ordRes = await queryDb<{
      id: string;
      order_number: string;
      customer_name: string;
      status: string;
      payment_method: string;
      payment_status: string;
      subtotal_cents: string;
      original_total_cents: string;
      savings_cents: string;
      pickup_start_at: string;
      pickup_end_at: string;
      branch_name: string | null;
      customer_notes: string | null;
      rejection_reason: string | null;
      confirmed_at: string | null;
      ready_at: string | null;
      completed_at: string | null;
      cancelled_at: string | null;
      rejected_at: string | null;
      created_at: string;
    }>(
      `SELECT
         o.id, o.order_number, cu.full_name AS customer_name,
         o.status, o.payment_method, o.payment_status,
         o.subtotal_cents, o.original_total_cents, o.savings_cents,
         o.pickup_start_at, o.pickup_end_at, bb.branch_name,
         o.customer_notes, o.rejection_reason,
         o.confirmed_at, o.ready_at, o.completed_at, o.cancelled_at, o.rejected_at, o.created_at
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE o.id = $1 AND o.business_id = $2
       LIMIT 1`,
      [orderId, biz.id],
    );

    if (ordRes.rows.length === 0) {
      throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
    }

    const row = ordRes.rows[0];
    const [itemsRes, historyRes] = await Promise.all([
      queryDb<{
        id: string;
        listing_id: string;
        title_snapshot: string;
        variant_label_snapshot: string | null;
        unit_snapshot: string | null;
        quantity: number;
        unit_price_cents: string;
        line_total_cents: string;
      }>(
        `SELECT id, listing_id, title_snapshot, variant_label_snapshot, unit_snapshot,
                quantity, unit_price_cents, line_total_cents
         FROM order_items WHERE order_id = $1 ORDER BY created_at ASC`,
        [orderId],
      ),
      queryDb<{
        id: string;
        from_status: string | null;
        to_status: string;
        actor_role: string | null;
        note: string | null;
        created_at: string;
      }>(
        `SELECT id, from_status, to_status, actor_role, note, created_at
         FROM order_status_history WHERE order_id = $1 ORDER BY created_at ASC`,
        [orderId],
      ),
    ]);

    res.status(200).json({
      order: {
        id: row.id,
        orderNumber: row.order_number,
        customerName: row.customer_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        originalTotalCents: Number(row.original_total_cents),
        savingsCents: Number(row.savings_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        branchName: row.branch_name,
        customerNotes: row.customer_notes,
        rejectionReason: row.rejection_reason,
        confirmedAt: row.confirmed_at,
        readyAt: row.ready_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        rejectedAt: row.rejected_at,
        createdAt: row.created_at,
        items: itemsRes.rows.map((i) => ({
          id: i.id,
          listingId: i.listing_id,
          title: i.title_snapshot,
          variantLabel: i.variant_label_snapshot,
          unit: i.unit_snapshot,
          quantity: i.quantity,
          unitPriceCents: Number(i.unit_price_cents),
          lineTotalCents: Number(i.line_total_cents),
        })),
        statusHistory: historyRes.rows.map((h) => ({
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

export async function confirmBusinessOrder(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    }

    const result = await withTransaction(async (client) => {
      const upd = await client.query<{
        id: string;
        order_number: string;
        customer_user_id: string;
        status: string;
      }>(
        `UPDATE orders
         SET status = 'CONFIRMED', confirmed_at = NOW()
         WHERE id = $1 AND business_id = $2 AND status = 'PLACED'
         RETURNING id, order_number, customer_user_id, status`,
        [orderId, biz.id],
      );
      if (upd.rows.length === 0) {
        throw new ApiError(409, 'Only newly placed orders can be confirmed.', 'INVALID_ORDER_STATE');
      }
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, 'PLACED', 'CONFIRMED', $2, 'BUSINESS', 'Order accepted by store')`,
        [orderId, req.user!.id],
      );
      return upd.rows[0];
    });

    await dispatchNotification({
      userId: result.customer_user_id,
      role: 'CUSTOMER',
      eventType: 'ORDER_CONFIRMED',
      title: `Order ${result.order_number} confirmed`,
      body: `${biz.display_name || biz.business_name} accepted your surplus order and is preparing it.`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: 'order',
      entityId: result.id,
      dedupKey: `order_confirmed_${result.id}`,
      preferenceCategory: 'orderUpdates',
    });

    res.status(200).json({order: {id: result.id, status: result.status}});
  } catch (err) {
    next(err);
  }
}

export async function readyBusinessOrder(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    }

    const result = await withTransaction(async (client) => {
      const prevRes = await client.query<{status: string}>(
        `SELECT status FROM orders WHERE id = $1 AND business_id = $2 FOR UPDATE`,
        [orderId, biz.id],
      );
      if (prevRes.rows.length === 0) {
        throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
      }
      const prevStatus = prevRes.rows[0].status;
      if (!['PLACED', 'CONFIRMED'].includes(prevStatus)) {
        throw new ApiError(409, `Order in status ${prevStatus} cannot be marked ready.`, 'INVALID_ORDER_STATE');
      }

      const upd = await client.query<{
        id: string;
        order_number: string;
        customer_user_id: string;
        status: string;
      }>(
        `UPDATE orders
         SET status = 'READY_FOR_PICKUP',
             confirmed_at = COALESCE(confirmed_at, NOW()),
             ready_at = NOW()
         WHERE id = $1 AND business_id = $2
         RETURNING id, order_number, customer_user_id, status`,
        [orderId, biz.id],
      );

      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'READY_FOR_PICKUP', $3, 'BUSINESS', 'Parcel packed and ready at pickup counter')`,
        [orderId, prevStatus, req.user!.id],
      );
      return upd.rows[0];
    });

    await dispatchNotification({
      userId: result.customer_user_id,
      role: 'CUSTOMER',
      eventType: 'ORDER_READY',
      title: `Order ${result.order_number} ready for pickup`,
      body: `Head to ${biz.display_name || biz.business_name} and present your pickup code at the counter.`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: 'order',
      entityId: result.id,
      dedupKey: `order_ready_${result.id}`,
      preferenceCategory: 'pickupReminders',
    });

    res.status(200).json({order: {id: result.id, status: result.status}});
  } catch (err) {
    next(err);
  }
}

export async function rejectBusinessOrder(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const biz = await getOwnedBiz(req.user!.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    }

    const reason =
      optionalTrimmedString(req.body?.reason, 300) ||
      'Unable to fulfill surplus parcel at this pickup window.';

    const result = await withTransaction(async (client) => {
      const lockRes = await client.query<{
        id: string;
        order_number: string;
        customer_user_id: string;
        status: string;
        inventory_released_at: string | null;
      }>(
        `SELECT id, order_number, customer_user_id, status, inventory_released_at
         FROM orders WHERE id = $1 AND business_id = $2 FOR UPDATE`,
        [orderId, biz.id],
      );

      if (lockRes.rows.length === 0) {
        throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
      }
      const ord = lockRes.rows[0];
      if (!['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(ord.status)) {
        throw new ApiError(409, `Order in status ${ord.status} cannot be rejected.`, 'INVALID_ORDER_STATE');
      }
      if (ord.inventory_released_at !== null) {
        throw new ApiError(409, 'Order inventory was already released.', 'INVENTORY_ALREADY_RELEASED');
      }

      await client.query(
        `UPDATE orders
         SET status = 'REJECTED',
             rejected_at = NOW(),
             rejection_reason = $1,
             pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
             inventory_released_at = NOW()
         WHERE id = $2`,
        [reason, ord.id],
      );

      // Sync linked legacy reservation if any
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

      const itemsRes = await client.query<{
        listing_id: string;
        variant_id: string | null;
        quantity: number;
      }>(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);

      for (const item of itemsRes.rows) {
        await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }

      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'REJECTED', $3, 'BUSINESS', $4)`,
        [ord.id, ord.status, req.user!.id, reason],
      );

      return ord;
    });

    await dispatchNotification({
      userId: result.customer_user_id,
      role: 'CUSTOMER',
      eventType: 'ORDER_REJECTED',
      title: `Order ${result.order_number} could not be fulfilled`,
      body: `${biz.display_name || biz.business_name} rejected this order: ${reason}`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: 'order',
      entityId: result.id,
      dedupKey: `order_rejected_${result.id}`,
      preferenceCategory: 'orderUpdates',
    });

    res.status(200).json({order: {id: result.id, status: 'REJECTED', reason}});
  } catch (err) {
    next(err);
  }
}
