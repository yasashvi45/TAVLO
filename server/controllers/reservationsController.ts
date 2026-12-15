import crypto from 'crypto';
import type {NextFunction, Response} from 'express';
import {queryDb, withTransaction} from '../config/db.ts';
import {hasPersistentPickupCodeSecret} from '../config/env.ts';
import {USER_ROLES} from '../../shared/constants.js';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {dispatchNotification} from '../services/notificationService.ts';
import {
  expireOverdueReservations,
  restoreListingAndVariantInventory,
} from '../services/reservationLifecycle.ts';
import {decryptPickupCode, encryptPickupCode, generatePickupCode, hashPickupCode} from '../utils/crypto.ts';
import {isValidUuid, optionalTrimmedString, parsePositiveInt} from '../utils/validation.ts';

export async function listCustomerReservations(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.user!.id;
    await expireOverdueReservations();

    const scope = typeof req.query.scope === 'string' ? req.query.scope.toUpperCase() : 'ALL';
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = [
      'r.customer_user_id = $1',
      'COALESCE(r.is_demo, FALSE) = FALSE',
      'COALESCE(b.is_demo, FALSE) = FALSE',
      'COALESCE(fl.is_demo, FALSE) = FALSE',
    ];
    const params: unknown[] = [userId];

    if (['RESERVED', 'COMPLETED', 'CANCELLED', 'EXPIRED'].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    } else if (scope === 'ACTIVE') {
      conditions.push("r.status = 'RESERVED'");
    } else if (scope === 'HISTORY') {
      conditions.push("r.status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')");
    }

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR b.business_name ILIKE $${idx} OR b.neighborhood ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const listParams = [...params, limit, offset];
    const rowsRes = await queryDb<{
      id: string;
      order_id: string | null;
      listing_id: string;
      variant_id: string | null;
      variant_label: string | null;
      listing_title: string;
      image_url: string | null;
      business_id: string;
      business_name: string;
      street_address: string;
      neighborhood: string;
      city: string;
      quantity: number;
      unit_price_cents: string;
      total_price_cents: string;
      original_price_cents: string;
      status: string;
      reserved_at: string;
      completed_at: string | null;
      cancelled_at: string | null;
      pickup_start_at: string;
      pickup_end_at: string;
      code_ciphertext: string | null;
      consumed_at: string | null;
    }>(
      `SELECT
         r.id,
         r.order_id,
         r.listing_id,
         r.variant_id,
         r.variant_label,
         fl.title AS listing_title,
         fl.image_url,
         r.business_id,
         b.business_name,
         b.street_address,
         b.neighborhood,
         b.city,
         r.quantity,
         r.unit_price_cents,
         r.total_price_cents,
         fl.original_price_cents,
         r.status,
         r.reserved_at,
         r.completed_at,
         r.cancelled_at,
         fl.pickup_start_at,
         fl.pickup_end_at,
         pc.code_ciphertext,
         pc.consumed_at
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       LEFT JOIN pickup_codes pc ON pc.reservation_id = r.id
       WHERE ${whereClause}
       ORDER BY r.reserved_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams,
    );

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        listingId: row.listing_id,
        variantId: row.variant_id,
        variantLabel: row.variant_label,
        listingTitle: row.listing_title,
        imageUrl: row.image_url,
        businessId: row.business_id,
        businessName: row.business_name,
        streetAddress: row.street_address,
        neighborhood: row.neighborhood,
        city: row.city,
        quantity: row.quantity,
        unitPriceCents: Number(row.unit_price_cents),
        totalPriceCents: Number(row.total_price_cents),
        originalPriceCents: Number(row.original_price_cents),
        status: row.status,
        reservedAt: row.reserved_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        pickupCode:
          row.status === 'RESERVED' && row.code_ciphertext
            ? decryptPickupCode(row.code_ciphertext)
            : null,
        consumedAt: row.consumed_at,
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

export async function createReservation(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerId = req.user!.id;
    const body = req.body || {};
    const listingId = body.listingId;
    const variantId = optionalTrimmedString(body.variantId, 60);
    const quantity = Number(body.quantity);

    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Valid listingId is required.', 'INVALID_LISTING_ID');
    }
    if (variantId && !isValidUuid(variantId)) {
      throw new ApiError(400, 'Invalid variantId.', 'INVALID_VARIANT_ID');
    }

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new ApiError(400, 'Quantity must be a whole number between 1 and 50.', 'INVALID_QUANTITY');
    }

    if (!hasPersistentPickupCodeSecret()) {
      throw new ApiError(
        503,
        'PICKUP_CODE_SECRET must be configured in server environment secrets before reservations can generate pickup codes.',
        'PICKUP_SECRET_NOT_CONFIGURED',
      );
    }

    interface PostCommitMeta {
      orderId: string;
      orderNumber: string;
      ownerUserId: string;
      businessName: string;
      listingTitle: string;
      nextRemaining: number;
      isDemo: boolean;
    }
    let postCommitMeta: PostCommitMeta | null = null;

    const created = await withTransaction(async (client) => {
      await expireOverdueReservations(client);

      const lockRes = await client.query<{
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
        is_demo: boolean;
      }>(
        `SELECT
           fl.id,
           fl.business_id,
           fl.branch_id,
           fl.title,
           fl.unit_of_measure,
           fl.unit_size,
           fl.original_price_cents,
           fl.surplus_price_cents,
           fl.remaining_quantity,
           fl.pickup_start_at,
           fl.pickup_end_at,
           fl.status,
           b.approval_status,
           b.is_suspended,
           u.is_active AS owner_active,
           b.owner_user_id,
           b.business_name,
           (COALESCE(b.is_demo, FALSE) OR COALESCE(fl.is_demo, FALSE)) AS is_demo
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = $1
         FOR UPDATE OF fl`,
        [listingId],
      );

      if (lockRes.rows.length === 0 || lockRes.rows[0].is_demo) {
        throw new ApiError(404, 'Food listing not found.', 'LISTING_NOT_FOUND');
      }

      const listing = lockRes.rows[0];
      if (
        listing.approval_status !== 'APPROVED' ||
        listing.is_suspended ||
        !listing.owner_active
      ) {
        throw new ApiError(400, 'This business is not currently accepting reservations.', 'BUSINESS_UNAVAILABLE');
      }

      if (listing.status !== 'ACTIVE') {
        throw new ApiError(409, 'This food listing is no longer available.', 'LISTING_UNAVAILABLE');
      }

      if (new Date(listing.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(409, 'The pickup window for this listing has ended.', 'PICKUP_WINDOW_ENDED');
      }

      if (listing.remaining_quantity < quantity) {
        throw new ApiError(
          409,
          `Only ${listing.remaining_quantity} portion(s) remaining.`,
          'INSUFFICIENT_INVENTORY',
        );
      }

      let selectedVariant: {
        id: string;
        variant_label: string;
        unit_size: string | null;
        original_price_cents: string;
        surplus_price_cents: string;
        remaining_quantity: number;
      } | null = null;

      if (variantId) {
        const varRes = await client.query<{
          id: string;
          variant_label: string;
          unit_size: string | null;
          original_price_cents: string;
          surplus_price_cents: string;
          remaining_quantity: number;
          is_active: boolean;
        }>(
          `SELECT id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                  remaining_quantity, is_active
           FROM product_variants
           WHERE id = $1 AND listing_id = $2
           FOR UPDATE`,
          [variantId, listing.id],
        );
        if (varRes.rows.length === 0 || !varRes.rows[0].is_active) {
          throw new ApiError(404, 'Selected pack option is not available.', 'VARIANT_UNAVAILABLE');
        }
        if (varRes.rows[0].remaining_quantity < quantity) {
          throw new ApiError(
            409,
            `Only ${varRes.rows[0].remaining_quantity} remaining for ${varRes.rows[0].variant_label}.`,
            'INSUFFICIENT_INVENTORY',
          );
        }
        selectedVariant = varRes.rows[0];
        await client.query(
          `UPDATE product_variants SET remaining_quantity = remaining_quantity - $1 WHERE id = $2`,
          [quantity, selectedVariant.id],
        );
      }

      const nextRemaining = listing.remaining_quantity - quantity;
      const nextStatus = nextRemaining === 0 ? 'SOLD_OUT' : 'ACTIVE';

      await client.query(
        `UPDATE food_listings
         SET remaining_quantity = $1,
             status = $2
         WHERE id = $3`,
        [nextRemaining, nextStatus, listing.id],
      );

      const unitPriceCents = BigInt(selectedVariant?.surplus_price_cents ?? listing.surplus_price_cents);
      const originalUnitCents = BigInt(selectedVariant?.original_price_cents ?? listing.original_price_cents);
      const totalPriceCents = unitPriceCents * BigInt(quantity);
      const originalTotalCents = originalUnitCents * BigInt(quantity);
      const savingsCents = originalTotalCents > totalPriceCents ? originalTotalCents - totalPriceCents : 0n;

      // Generate a unique pickup code per business (check both pickup_codes and orders)
      let rawPickupCode = '';
      let codeHash = '';
      let codeCiphertext = '';
      let codeAllocated = false;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        rawPickupCode = generatePickupCode();
        codeHash = hashPickupCode(listing.business_id, rawPickupCode);
        codeCiphertext = encryptPickupCode(rawPickupCode);

        const existingCode = await client.query<{exists_flag: boolean}>(
          `SELECT (
             EXISTS (SELECT 1 FROM pickup_codes WHERE business_id = $1 AND code_hash = $2)
             OR
             EXISTS (SELECT 1 FROM orders WHERE business_id = $1 AND pickup_code_hash = $2)
           ) AS exists_flag`,
          [listing.business_id, codeHash],
        );
        if (!existingCode.rows[0]?.exists_flag) {
          codeAllocated = true;
          break;
        }
      }

      if (!codeAllocated) {
        throw new ApiError(500, 'Could not allocate a unique pickup code. Please try again.', 'CODE_GENERATION_FAILED');
      }

      const orderNumber = `TVL-ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const orderInsert = await client.query<{id: string}>(
        `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id,
           status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents,
           pickup_start_at, pickup_end_at,
           pickup_code_hash, pickup_code_ciphertext, is_demo
         )
         VALUES (
           $1, $2, $3, $4,
           'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP',
           $5::bigint, $6::bigint, $7::bigint,
           $8, $9,
           NULL, $10, $11
         )
         RETURNING id`,
        [
          orderNumber,
          customerId,
          listing.business_id,
          listing.branch_id,
          totalPriceCents.toString(),
          originalTotalCents.toString(),
          savingsCents.toString(),
          listing.pickup_start_at,
          listing.pickup_end_at,
          codeCiphertext,
          Boolean(listing.is_demo),
        ],
      );
      const orderId = orderInsert.rows[0].id;

      await client.query(
        `INSERT INTO order_items (
           order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot,
           quantity, unit_price_cents, original_price_cents, line_total_cents
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint)`,
        [
          orderId,
          listing.id,
          selectedVariant?.id || null,
          listing.title,
          selectedVariant?.variant_label || null,
          selectedVariant?.unit_size || listing.unit_size || listing.unit_of_measure || 'parcel',
          quantity,
          unitPriceCents.toString(),
          originalUnitCents.toString(),
          totalPriceCents.toString(),
        ],
      );

      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Instant reservation placed (Pay at Pickup)')`,
        [orderId, customerId],
      );

      const resInsert = await client.query<{
        id: string;
        status: string;
        reserved_at: string;
      }>(
        `INSERT INTO reservations (
           listing_id, customer_user_id, business_id, quantity, unit_price_cents, total_price_cents, status,
           order_id, variant_id, variant_label, is_demo
         )
         VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, 'RESERVED', $7, $8, $9, $10)
         RETURNING id, status, reserved_at`,
        [
          listing.id,
          customerId,
          listing.business_id,
          quantity,
          unitPriceCents.toString(),
          totalPriceCents.toString(),
          orderId,
          selectedVariant?.id || null,
          selectedVariant?.variant_label || null,
          Boolean(listing.is_demo),
        ],
      );
      const reservation = resInsert.rows[0];

      await client.query(
        `INSERT INTO pickup_codes (
           reservation_id, business_id, code_hash, code_ciphertext, expires_at
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [
          reservation.id,
          listing.business_id,
          codeHash,
          codeCiphertext,
          listing.pickup_end_at,
        ],
      );

      postCommitMeta = {
        orderId,
        orderNumber,
        ownerUserId: listing.owner_user_id,
        businessName: listing.business_name,
        listingTitle: listing.title,
        nextRemaining,
        isDemo: Boolean(listing.is_demo),
      };

      return {
        id: reservation.id,
        orderId,
        orderNumber,
        listingId: listing.id,
        variantId: selectedVariant?.id || null,
        variantLabel: selectedVariant?.variant_label || null,
        listingTitle: listing.title,
        businessId: listing.business_id,
        businessName: listing.business_name,
        quantity,
        unitPriceCents: Number(unitPriceCents),
        totalPriceCents: Number(totalPriceCents),
        status: reservation.status,
        reservedAt: reservation.reserved_at,
        pickupStartAt: listing.pickup_start_at,
        pickupEndAt: listing.pickup_end_at,
        pickupCode: rawPickupCode,
        remainingQuantity: nextRemaining,
      };
    });

    const meta = postCommitMeta as PostCommitMeta | null;
    if (meta && !meta.isDemo) {
      await Promise.all([
        dispatchNotification({
          userId: customerId,
          role: 'CUSTOMER',
          eventType: 'ORDER_PLACED',
          title: `Reservation confirmed (${meta.orderNumber})`,
          body: `Your pickup at ${meta.businessName} for "${meta.listingTitle}" is reserved. Pay at pickup.`,
          linkPath: `/customer/orders/${meta.orderId}`,
          entityType: 'order',
          entityId: meta.orderId,
          dedupKey: `res_cust_${created.id}`,
          preferenceCategory: 'orderUpdates',
        }),
        dispatchNotification({
          userId: meta.ownerUserId,
          role: 'BUSINESS',
          eventType: 'NEW_ORDER',
          title: `New reservation ${meta.orderNumber}`,
          body: `${quantity}x "${meta.listingTitle}" reserved for pickup.`,
          linkPath: `/business/orders/${meta.orderId}`,
          entityType: 'order',
          entityId: meta.orderId,
          dedupKey: `res_biz_${created.id}`,
          preferenceCategory: 'orderUpdates',
        }),
        ...(meta.nextRemaining <= 2
          ? [
              dispatchNotification({
                userId: meta.ownerUserId,
                role: 'BUSINESS',
                eventType: meta.nextRemaining === 0 ? 'OUT_OF_STOCK' : 'LOW_STOCK',
                title:
                  meta.nextRemaining === 0
                    ? `Sold out: ${meta.listingTitle}`
                    : `Low stock: ${meta.listingTitle}`,
                body:
                  meta.nextRemaining === 0
                    ? `"${meta.listingTitle}" has 0 portions remaining.`
                    : `"${meta.listingTitle}" has only ${meta.nextRemaining} portion(s) remaining.`,
                linkPath: '/business/food',
                entityType: 'listing',
                entityId: listingId,
                dedupKey: `res_stock_${created.id}`,
                preferenceCategory: 'stockAlerts',
              }),
            ]
          : []),
      ]);
    }

    res.status(201).json({reservation: created});
  } catch (err) {
    next(err);
  }
}

export async function getReservationDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const reservationId = req.params.id;
    if (!isValidUuid(reservationId)) {
      throw new ApiError(400, 'Invalid reservation ID.', 'INVALID_ID');
    }

    await expireOverdueReservations();

    const result = await queryDb<{
      id: string;
      order_id: string | null;
      listing_id: string;
      variant_id: string | null;
      variant_label: string | null;
      listing_title: string;
      category: string;
      image_url: string | null;
      allergens: string;
      handling_notes: string | null;
      customer_user_id: string;
      customer_name: string;
      customer_email: string;
      business_id: string;
      business_name: string;
      owner_user_id: string;
      street_address: string;
      neighborhood: string;
      city: string;
      quantity: number;
      unit_price_cents: string;
      total_price_cents: string;
      original_price_cents: string;
      status: string;
      reserved_at: string;
      completed_at: string | null;
      cancelled_at: string | null;
      pickup_start_at: string;
      pickup_end_at: string;
      code_ciphertext: string | null;
      consumed_at: string | null;
    }>(
      `SELECT
         r.id,
         r.order_id,
         r.listing_id,
         r.variant_id,
         r.variant_label,
         fl.title AS listing_title,
         fl.category,
         fl.image_url,
         fl.allergens,
         fl.handling_notes,
         r.customer_user_id,
         cu.full_name AS customer_name,
         cu.email AS customer_email,
         r.business_id,
         b.business_name,
         b.owner_user_id,
         b.street_address,
         b.neighborhood,
         b.city,
         r.quantity,
         r.unit_price_cents,
         r.total_price_cents,
         fl.original_price_cents,
         r.status,
         r.reserved_at,
         r.completed_at,
         r.cancelled_at,
         fl.pickup_start_at,
         fl.pickup_end_at,
         pc.code_ciphertext,
         pc.consumed_at
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       JOIN users cu ON cu.id = r.customer_user_id
       LEFT JOIN pickup_codes pc ON pc.reservation_id = r.id
       WHERE r.id = $1
         AND COALESCE(r.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [reservationId],
    );

    if (result.rows.length === 0) {
      throw new ApiError(404, 'Reservation not found.', 'RESERVATION_NOT_FOUND');
    }

    const row = result.rows[0];
    const user = req.user!;
    const isOwningCustomer = user.role === USER_ROLES.CUSTOMER && row.customer_user_id === user.id;
    const isOwningBusiness = user.role === USER_ROLES.BUSINESS && row.owner_user_id === user.id;
    const isAdmin = user.role === USER_ROLES.ADMIN;

    if (!isOwningCustomer && !isOwningBusiness && !isAdmin) {
      throw new ApiError(403, 'You do not have permission to view this reservation.', 'FORBIDDEN');
    }

    res.status(200).json({
      reservation: {
        id: row.id,
        orderId: row.order_id,
        listingId: row.listing_id,
        variantId: row.variant_id,
        variantLabel: row.variant_label,
        listingTitle: row.listing_title,
        category: row.category,
        imageUrl: row.image_url,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        customerName: isOwningBusiness || isAdmin ? row.customer_name : undefined,
        customerEmail: isAdmin ? row.customer_email : undefined,
        businessId: row.business_id,
        businessName: row.business_name,
        streetAddress: row.street_address,
        neighborhood: row.neighborhood,
        city: row.city,
        quantity: row.quantity,
        unitPriceCents: Number(row.unit_price_cents),
        totalPriceCents: Number(row.total_price_cents),
        originalPriceCents: Number(row.original_price_cents),
        status: row.status,
        reservedAt: row.reserved_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        pickupCode:
          isOwningCustomer && row.status === 'RESERVED' && row.code_ciphertext
            ? decryptPickupCode(row.code_ciphertext)
            : null,
        consumedAt: row.consumed_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function cancelReservation(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const reservationId = req.params.id;
    if (!isValidUuid(reservationId)) {
      throw new ApiError(400, 'Invalid reservation ID.', 'INVALID_ID');
    }

    const userId = req.user!.id;

    let cancelAlert: {orderId: string | null; ownerUserId: string; businessName: string; isDemo: boolean} | null = null;

    const cancelled = await withTransaction(async (client) => {
      await expireOverdueReservations(client);

      const checkRes = await client.query<{
        id: string;
        customer_user_id: string;
        status: string;
        pickup_end_at: string;
        order_id: string | null;
        owner_user_id: string;
        business_name: string;
        is_demo: boolean;
      }>(
        `SELECT r.id, r.customer_user_id, r.status, fl.pickup_end_at, r.order_id,
                b.owner_user_id, b.business_name, COALESCE(b.is_demo, FALSE) AS is_demo
         FROM reservations r
         JOIN food_listings fl ON fl.id = r.listing_id
         JOIN businesses b ON b.id = r.business_id
         WHERE r.id = $1
         FOR UPDATE OF r`,
        [reservationId],
      );

      if (checkRes.rows.length === 0) {
        throw new ApiError(404, 'Reservation not found.', 'RESERVATION_NOT_FOUND');
      }

      const target = checkRes.rows[0];
      if (target.customer_user_id !== userId) {
        throw new ApiError(403, 'You can only cancel your own reservations.', 'FORBIDDEN');
      }

      if (target.status !== 'RESERVED') {
        throw new ApiError(
          409,
          `Cannot cancel a reservation with status ${target.status}.`,
          'CANNOT_CANCEL_RESERVATION',
        );
      }

      if (new Date(target.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(
          409,
          'Pickup window has already ended; this reservation cannot be cancelled.',
          'PICKUP_WINDOW_ENDED',
        );
      }

      const updateRes = await client.query<{
        id: string;
        listing_id: string;
        variant_id: string | null;
        quantity: number;
        cancelled_at: string;
      }>(
        `UPDATE reservations
         SET status = 'CANCELLED',
             cancelled_at = NOW(),
             inventory_released_at = NOW()
         WHERE id = $1
           AND customer_user_id = $2
           AND status = 'RESERVED'
           AND inventory_released_at IS NULL
         RETURNING id, listing_id, variant_id, quantity, cancelled_at`,
        [reservationId, userId],
      );

      if (updateRes.rows.length === 0) {
        throw new ApiError(409, 'Reservation could not be cancelled.', 'CANNOT_CANCEL_RESERVATION');
      }

      const row = updateRes.rows[0];

      await client.query(
        `UPDATE pickup_codes
         SET invalidated_at = NOW()
         WHERE reservation_id = $1
           AND consumed_at IS NULL
           AND invalidated_at IS NULL`,
        [row.id],
      );

      if (target.order_id) {
        const ordUpd = await client.query<{status: string}>(
          `UPDATE orders
           SET status = 'CANCELLED',
               cancelled_at = COALESCE(cancelled_at, NOW()),
               pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
               inventory_released_at = COALESCE(inventory_released_at, NOW())
           WHERE id = $1 AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           RETURNING status`,
          [target.order_id],
        );
        if (ordUpd.rows.length > 0) {
          await client.query(
            `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
             VALUES ($1, 'PLACED', 'CANCELLED', $2, 'CUSTOMER', 'Reservation cancelled by customer')`,
            [target.order_id, userId],
          );
        }
      }

      await restoreListingAndVariantInventory(client, row.listing_id, row.quantity, row.variant_id);

      cancelAlert = {
        orderId: target.order_id,
        ownerUserId: target.owner_user_id,
        businessName: target.business_name,
        isDemo: Boolean(target.is_demo),
      };

      return {
        id: row.id,
        status: 'CANCELLED',
        cancelledAt: row.cancelled_at,
        restoredQuantity: row.quantity,
      };
    });

    if (cancelAlert) {
      const alert: {orderId: string | null; ownerUserId: string; businessName: string; isDemo: boolean} = cancelAlert;
      await dispatchNotification({
        userId: alert.ownerUserId,
        role: 'BUSINESS',
        eventType: 'ORDER_CANCELLED',
        title: 'Customer cancelled reservation',
        body: `A customer cancelled their reservation at ${alert.businessName}. Stock has been returned.`,
        linkPath: alert.orderId ? `/business/orders/${alert.orderId}` : '/business/orders',
        entityType: 'order',
        entityId: alert.orderId || reservationId,
        dedupKey: `res_cancel_biz_${reservationId}`,
        preferenceCategory: 'orderUpdates',
        isDemo: alert.isDemo,
      });
    }

    res.status(200).json({reservation: cancelled});
  } catch (err) {
    next(err);
  }
}
