import crypto from 'crypto';
import type {NextFunction, Response} from 'express';
import {queryDb, withTransaction} from '../config/db.ts';
import {hasPersistentPickupCodeSecret} from '../config/env.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {dispatchNotification} from '../services/notificationService.ts';
import {
  expireOverdueReservations,
  restoreListingAndVariantInventory,
} from '../services/reservationLifecycle.ts';
import {
  decryptPickupCode,
  encryptPickupCode,
  generatePickupCode,
  hashPickupCode,
} from '../utils/crypto.ts';
import {isValidUuid, optionalTrimmedString, parsePositiveInt} from '../utils/validation.ts';

const ACTIVE_ORDER_STATUSES = ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'];

function generateOrderNumber(): string {
  const hex = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `TVL-ORD-${hex}`;
}

async function buildCartResponse(customerUserId: string) {
  await expireOverdueReservations();

  const resRows = await queryDb<{
    cart_item_id: string;
    quantity: number;
    listing_id: string;
    variant_id: string | null;
    title: string;
    category: string;
    image_url: string | null;
    unit_of_measure: string;
    unit_size: string | null;
    listing_original_cents: string;
    listing_surplus_cents: string;
    listing_remaining: number;
    listing_status: string;
    pickup_start_at: string;
    pickup_end_at: string;
    variant_label: string | null;
    variant_unit_size: string | null;
    variant_original_cents: string | null;
    variant_surplus_cents: string | null;
    variant_remaining: number | null;
    variant_active: boolean | null;
    business_id: string;
    business_name: string;
    display_name: string | null;
    street_address: string;
    pickup_street_address: string | null;
    neighborhood: string;
    area: string | null;
    city: string;
    approval_status: string;
    is_suspended: boolean;
    owner_active: boolean;
    branch_id: string | null;
    branch_name: string | null;
    branch_address: string | null;
    branch_area: string | null;
    branch_city: string | null;
  }>(
    `SELECT
       ci.id AS cart_item_id,
       ci.quantity,
       ci.listing_id,
       ci.variant_id,
       fl.title,
       fl.category,
       fl.image_url,
       fl.unit_of_measure,
       fl.unit_size,
       fl.original_price_cents AS listing_original_cents,
       fl.surplus_price_cents AS listing_surplus_cents,
       fl.remaining_quantity AS listing_remaining,
       fl.status AS listing_status,
       fl.pickup_start_at,
       fl.pickup_end_at,
       pv.variant_label,
       pv.unit_size AS variant_unit_size,
       pv.original_price_cents AS variant_original_cents,
       pv.surplus_price_cents AS variant_surplus_cents,
       pv.remaining_quantity AS variant_remaining,
       pv.is_active AS variant_active,
       b.id AS business_id,
       b.business_name,
       b.display_name,
       b.street_address,
       b.pickup_street_address,
       b.neighborhood,
       b.area,
       b.city,
       b.approval_status,
       b.is_suspended,
       u.is_active AS owner_active,
       fl.branch_id,
       bb.branch_name,
       bb.street_address AS branch_address,
       bb.area AS branch_area,
       bb.city AS branch_city
     FROM cart_items ci
     JOIN food_listings fl ON fl.id = ci.listing_id
     JOIN businesses b ON b.id = fl.business_id
     JOIN users u ON u.id = b.owner_user_id
     LEFT JOIN product_variants pv ON pv.id = ci.variant_id
     LEFT JOIN business_branches bb ON bb.id = fl.branch_id
     WHERE ci.customer_user_id = $1
       AND COALESCE(b.is_demo, FALSE) = FALSE
       AND COALESCE(fl.is_demo, FALSE) = FALSE
     ORDER BY b.business_name ASC, ci.created_at ASC`,
    [customerUserId],
  );

  const items = resRows.rows.map((row) => {
    const unitOriginalCents = Number(row.variant_original_cents ?? row.listing_original_cents);
    const unitSurplusCents = Number(row.variant_surplus_cents ?? row.listing_surplus_cents);
    const availableStock =
      row.variant_id !== null
        ? Math.min(row.listing_remaining, row.variant_remaining ?? 0)
        : row.listing_remaining;
    const pickupExpired = new Date(row.pickup_end_at).getTime() <= Date.now();
    const businessOpen =
      row.approval_status === 'APPROVED' && !row.is_suspended && row.owner_active;
    const variantValid = row.variant_id === null || row.variant_active === true;

    let warning: string | null = null;
    if (!businessOpen) {
      warning = 'Store is currently unavailable.';
    } else if (pickupExpired) {
      warning = 'Pickup window has ended.';
    } else if (row.listing_status !== 'ACTIVE' || !variantValid) {
      warning = `Listing is currently ${row.listing_status.toLowerCase()}.`;
    } else if (availableStock <= 0) {
      warning = 'Out of stock.';
    } else if (row.quantity > availableStock) {
      warning = `Only ${availableStock} remaining.`;
    }

    return {
      id: row.cart_item_id,
      listingId: row.listing_id,
      variantId: row.variant_id,
      variantLabel: row.variant_label,
      unitSize: row.variant_unit_size || row.unit_size,
      unitOfMeasure: row.unit_of_measure,
      title: row.title,
      category: row.category,
      imageUrl: row.image_url,
      quantity: row.quantity,
      unitOriginalCents,
      unitSurplusCents,
      lineSubtotalCents: unitSurplusCents * row.quantity,
      lineOriginalCents: unitOriginalCents * row.quantity,
      lineSavingsCents: Math.max(0, (unitOriginalCents - unitSurplusCents) * row.quantity),
      availableStock,
      pickupStartAt: row.pickup_start_at,
      pickupEndAt: row.pickup_end_at,
      businessId: row.business_id,
      businessName: row.display_name || row.business_name,
      branchId: row.branch_id,
      branchName: row.branch_name,
      streetAddress: row.branch_address || row.pickup_street_address || row.street_address,
      neighborhood: row.branch_area || row.area || row.neighborhood,
      city: row.branch_city || row.city,
      canCheckout: warning === null,
      warning,
    };
  });

  const groupsMap = new Map<
    string,
    {
      groupKey: string;
      businessId: string;
      businessName: string;
      branchId: string | null;
      branchName: string | null;
      streetAddress: string;
      neighborhood: string;
      city: string;
      items: typeof items;
      subtotalCents: number;
      originalTotalCents: number;
      savingsCents: number;
      itemCount: number;
      hasWarnings: boolean;
    }
  >();

  for (const item of items) {
    const groupKey = `${item.businessId}:${item.branchId || 'main'}`;
    let group = groupsMap.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        businessId: item.businessId,
        businessName: item.businessName,
        branchId: item.branchId,
        branchName: item.branchName,
        streetAddress: item.streetAddress,
        neighborhood: item.neighborhood,
        city: item.city,
        items: [],
        subtotalCents: 0,
        originalTotalCents: 0,
        savingsCents: 0,
        itemCount: 0,
        hasWarnings: false,
      };
      groupsMap.set(groupKey, group);
    }
    group.items.push(item);
    group.subtotalCents += item.lineSubtotalCents;
    group.originalTotalCents += item.lineOriginalCents;
    group.savingsCents += item.lineSavingsCents;
    group.itemCount += item.quantity;
    if (!item.canCheckout) group.hasWarnings = true;
  }

  const groups = Array.from(groupsMap.values());
  const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
  const subtotalCents = items.reduce((sum, i) => sum + i.lineSubtotalCents, 0);
  const originalTotalCents = items.reduce((sum, i) => sum + i.lineOriginalCents, 0);
  const savingsCents = Math.max(0, originalTotalCents - subtotalCents);

  return {
    items,
    groups,
    summary: {
      lineCount: items.length,
      totalQuantity,
      businessCount: groups.length,
      subtotalCents,
      originalTotalCents,
      savingsCents,
      hasWarnings: items.some((i) => !i.canCheckout),
      paymentMethod: 'PAY_AT_PICKUP',
    },
  };
}

export async function getCart(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const cart = await buildCartResponse(req.user!.id);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}

export async function addCartItem(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerUserId = req.user!.id;
    const listingId = req.body?.listingId;
    const variantId = optionalTrimmedString(req.body?.variantId, 60);
    const quantity = Number(req.body?.quantity ?? 1);

    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Valid listingId is required.', 'INVALID_LISTING_ID');
    }
    if (variantId && !isValidUuid(variantId)) {
      throw new ApiError(400, 'Invalid variantId.', 'INVALID_VARIANT_ID');
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new ApiError(400, 'Quantity must be between 1 and 50.', 'INVALID_QUANTITY');
    }

    await withTransaction(async (client) => {
      await expireOverdueReservations(client);

      const listingRes = await client.query<{
        id: string;
        remaining_quantity: number;
        status: string;
        pickup_end_at: string;
        approval_status: string;
        is_suspended: boolean;
        owner_active: boolean;
        is_demo: boolean;
      }>(
        `SELECT fl.id, fl.remaining_quantity, fl.status, fl.pickup_end_at,
                b.approval_status, b.is_suspended, u.is_active AS owner_active,
                (COALESCE(b.is_demo, FALSE) OR COALESCE(fl.is_demo, FALSE)) AS is_demo
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = $1
         LIMIT 1`,
        [listingId],
      );

      if (listingRes.rows.length === 0 || listingRes.rows[0].is_demo) {
        throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
      }
      const listing = listingRes.rows[0];
      if (listing.approval_status !== 'APPROVED' || listing.is_suspended || !listing.owner_active) {
        throw new ApiError(400, 'This business is not accepting orders right now.', 'BUSINESS_UNAVAILABLE');
      }
      if (listing.status !== 'ACTIVE' || new Date(listing.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(409, 'This listing is not active for pickup.', 'LISTING_UNAVAILABLE');
      }

      let maxAvailable = listing.remaining_quantity;
      if (variantId) {
        const varRes = await client.query<{remaining_quantity: number; is_active: boolean}>(
          `SELECT remaining_quantity, is_active FROM product_variants WHERE id = $1 AND listing_id = $2 LIMIT 1`,
          [variantId, listingId],
        );
        if (varRes.rows.length === 0 || !varRes.rows[0].is_active) {
          throw new ApiError(404, 'Selected pack option is not available.', 'VARIANT_UNAVAILABLE');
        }
        maxAvailable = Math.min(maxAvailable, varRes.rows[0].remaining_quantity);
      }

      const existingRes = await client.query<{id: string; quantity: number}>(
        `SELECT id, quantity FROM cart_items
         WHERE customer_user_id = $1
           AND listing_id = $2
           AND COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) =
               COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
         LIMIT 1`,
        [customerUserId, listingId, variantId],
      );

      const nextQty = (existingRes.rows[0]?.quantity || 0) + quantity;
      if (nextQty > maxAvailable || nextQty > 50) {
        throw new ApiError(
          409,
          `Only ${Math.min(maxAvailable, 50)} portion(s) available for this item.`,
          'INSUFFICIENT_INVENTORY',
        );
      }

      if (existingRes.rows.length > 0) {
        await client.query(`UPDATE cart_items SET quantity = $1 WHERE id = $2`, [
          nextQty,
          existingRes.rows[0].id,
        ]);
      } else {
        await client.query(
          `INSERT INTO cart_items (customer_user_id, listing_id, variant_id, quantity)
           VALUES ($1, $2, $3, $4)`,
          [customerUserId, listingId, variantId, nextQty],
        );
      }
    });

    const cart = await buildCartResponse(customerUserId);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}

export async function updateCartItem(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerUserId = req.user!.id;
    const itemId = req.params.id;
    const quantity = Number(req.body?.quantity);

    if (!isValidUuid(itemId)) {
      throw new ApiError(400, 'Invalid cart item ID.', 'INVALID_ID');
    }
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
      throw new ApiError(400, 'Quantity must be between 0 and 50.', 'INVALID_QUANTITY');
    }

    if (quantity === 0) {
      await queryDb('DELETE FROM cart_items WHERE id = $1 AND customer_user_id = $2', [
        itemId,
        customerUserId,
      ]);
      const cart = await buildCartResponse(customerUserId);
      res.status(200).json(cart);
      return;
    }

    const rowRes = await queryDb<{
      id: string;
      listing_remaining: number;
      variant_id: string | null;
      variant_remaining: number | null;
      status: string;
    }>(
      `SELECT ci.id, fl.remaining_quantity AS listing_remaining,
              ci.variant_id, pv.remaining_quantity AS variant_remaining, fl.status
       FROM cart_items ci
       JOIN food_listings fl ON fl.id = ci.listing_id
       LEFT JOIN product_variants pv ON pv.id = ci.variant_id
       WHERE ci.id = $1 AND ci.customer_user_id = $2
       LIMIT 1`,
      [itemId, customerUserId],
    );

    if (rowRes.rows.length === 0) {
      throw new ApiError(404, 'Cart item not found.', 'CART_ITEM_NOT_FOUND');
    }

    const row = rowRes.rows[0];
    const maxStock =
      row.variant_id !== null
        ? Math.min(row.listing_remaining, row.variant_remaining ?? 0)
        : row.listing_remaining;

    if (row.status !== 'ACTIVE' || quantity > maxStock) {
      throw new ApiError(409, `Only ${maxStock} portion(s) currently remaining.`, 'INSUFFICIENT_INVENTORY');
    }

    await queryDb('UPDATE cart_items SET quantity = $1 WHERE id = $2 AND customer_user_id = $3', [
      quantity,
      itemId,
      customerUserId,
    ]);

    const cart = await buildCartResponse(customerUserId);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}

export async function removeCartItem(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerUserId = req.user!.id;
    const itemId = req.params.id;
    if (!isValidUuid(itemId)) {
      throw new ApiError(400, 'Invalid cart item ID.', 'INVALID_ID');
    }

    await queryDb('DELETE FROM cart_items WHERE id = $1 AND customer_user_id = $2', [
      itemId,
      customerUserId,
    ]);

    const cart = await buildCartResponse(customerUserId);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}

export async function clearCart(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await queryDb('DELETE FROM cart_items WHERE customer_user_id = $1', [req.user!.id]);
    const cart = await buildCartResponse(req.user!.id);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}

export async function checkoutCart(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerUserId = req.user!.id;
    const customerNotes = optionalTrimmedString(req.body?.customerNotes, 300);
    const filterBusinessId = optionalTrimmedString(req.body?.businessId, 60);

    if (filterBusinessId && !isValidUuid(filterBusinessId)) {
      throw new ApiError(400, 'Invalid businessId filter.', 'INVALID_BUSINESS_ID');
    }

    if (!hasPersistentPickupCodeSecret()) {
      throw new ApiError(
        503,
        'PICKUP_CODE_SECRET must be configured in server environment secrets before checkout can generate pickup codes.',
        'PICKUP_SECRET_NOT_CONFIGURED',
      );
    }

    const postCommitAlerts: Array<{
      orderId: string;
      orderNumber: string;
      businessId: string;
      businessName: string;
      ownerUserId: string;
      subtotalCents: number;
      totalUnits: number;
      isDemo: boolean;
      lowStockItems: Array<{listingId: string; title: string; remaining: number}>;
    }> = [];

    const createdOrders = await withTransaction(async (client) => {
      await expireOverdueReservations(client);

      const cartRows = await client.query<{
        cart_item_id: string;
        listing_id: string;
        variant_id: string | null;
        quantity: number;
        business_id: string;
      }>(
        `SELECT ci.id AS cart_item_id, ci.listing_id, ci.variant_id, ci.quantity, fl.business_id
         FROM cart_items ci
         JOIN food_listings fl ON fl.id = ci.listing_id
         JOIN businesses b ON b.id = fl.business_id
         WHERE ci.customer_user_id = $1
           AND COALESCE(b.is_demo, FALSE) = FALSE
           AND COALESCE(fl.is_demo, FALSE) = FALSE
           ${filterBusinessId ? 'AND fl.business_id = $2' : ''}
         ORDER BY ci.listing_id ASC, ci.variant_id ASC NULLS FIRST`,
        filterBusinessId ? [customerUserId, filterBusinessId] : [customerUserId],
      );

      if (cartRows.rows.length === 0) {
        throw new ApiError(400, 'Your cart is empty.', 'EMPTY_CART');
      }

      // Lock all involved food_listings deterministically to prevent deadlocks
      const listingIds = Array.from(new Set(cartRows.rows.map((r) => r.listing_id))).sort();
      const lockedListingsRes = await client.query<{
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
        business_name: string;
        display_name: string | null;
        owner_user_id: string;
        is_demo: boolean;
      }>(
        `SELECT
           fl.id, fl.business_id, fl.branch_id, fl.title, fl.unit_of_measure, fl.unit_size,
           fl.original_price_cents, fl.surplus_price_cents, fl.remaining_quantity,
           fl.pickup_start_at, fl.pickup_end_at, fl.status,
           b.approval_status, b.is_suspended, u.is_active AS owner_active,
           b.business_name, b.display_name, b.owner_user_id,
           (COALESCE(b.is_demo, FALSE) OR COALESCE(fl.is_demo, FALSE)) AS is_demo
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = ANY($1::uuid[])
         ORDER BY fl.id ASC
         FOR UPDATE OF fl`,
        [listingIds],
      );

      const listingMap = new Map(lockedListingsRes.rows.map((l) => [l.id, l]));

      const variantIds = Array.from(
        new Set(cartRows.rows.map((r) => r.variant_id).filter((id): id is string => Boolean(id))),
      ).sort();
      const variantMap = new Map<
        string,
        {
          id: string;
          listing_id: string;
          variant_label: string;
          unit_size: string | null;
          original_price_cents: string;
          surplus_price_cents: string;
          remaining_quantity: number;
          is_active: boolean;
        }
      >();

      if (variantIds.length > 0) {
        const lockedVariantsRes = await client.query<{
          id: string;
          listing_id: string;
          variant_label: string;
          unit_size: string | null;
          original_price_cents: string;
          surplus_price_cents: string;
          remaining_quantity: number;
          is_active: boolean;
        }>(
          `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                  remaining_quantity, is_active
           FROM product_variants
           WHERE id = ANY($1::uuid[])
           ORDER BY id ASC
           FOR UPDATE`,
          [variantIds],
        );
        for (const v of lockedVariantsRes.rows) variantMap.set(v.id, v);
      }

      // Validate and track remaining stock across multiple variants of the same listing
      const listingUsage = new Map<string, number>();
      const variantUsage = new Map<string, number>();

      interface ValidatedLine {
        cartItemId: string;
        listing: NonNullable<ReturnType<typeof listingMap.get>>;
        variant: ReturnType<typeof variantMap.get> | null;
        quantity: number;
        unitPriceCents: number;
        originalPriceCents: number;
        lineTotalCents: number;
      }

      const validatedLines: ValidatedLine[] = [];

      for (const cartRow of cartRows.rows) {
        const listing = listingMap.get(cartRow.listing_id);
        if (!listing || listing.is_demo) {
          throw new ApiError(
            404,
            'Simulated demo items cannot be purchased through standard checkout.',
            'LISTING_NOT_FOUND',
          );
        }
        if (listing.approval_status !== 'APPROVED' || listing.is_suspended || !listing.owner_active) {
          throw new ApiError(
            409,
            `${listing.display_name || listing.business_name} is currently unavailable.`,
            'BUSINESS_UNAVAILABLE',
          );
        }
        if (listing.status !== 'ACTIVE') {
          throw new ApiError(
            409,
            `"${listing.title}" is currently ${listing.status.toLowerCase()} and cannot be ordered.`,
            'LISTING_UNAVAILABLE',
          );
        }
        if (new Date(listing.pickup_end_at).getTime() <= Date.now()) {
          throw new ApiError(
            409,
            `The pickup window for "${listing.title}" has ended.`,
            'PICKUP_WINDOW_ENDED',
          );
        }

        const usedForListing = (listingUsage.get(listing.id) || 0) + cartRow.quantity;
        if (usedForListing > listing.remaining_quantity) {
          throw new ApiError(
            409,
            `Only ${listing.remaining_quantity} portion(s) of "${listing.title}" remain.`,
            'INSUFFICIENT_INVENTORY',
          );
        }
        listingUsage.set(listing.id, usedForListing);

        let variant: ReturnType<typeof variantMap.get> | null = null;
        if (cartRow.variant_id) {
          variant = variantMap.get(cartRow.variant_id) || null;
          if (!variant || variant.listing_id !== listing.id || !variant.is_active) {
            throw new ApiError(409, `Pack option for "${listing.title}" is no longer available.`, 'VARIANT_UNAVAILABLE');
          }
          const usedForVar = (variantUsage.get(variant.id) || 0) + cartRow.quantity;
          if (usedForVar > variant.remaining_quantity) {
            throw new ApiError(
              409,
              `Only ${variant.remaining_quantity} remaining for "${listing.title} (${variant.variant_label})".`,
              'INSUFFICIENT_INVENTORY',
            );
          }
          variantUsage.set(variant.id, usedForVar);
        }

        const unitPriceCents = Number(variant?.surplus_price_cents ?? listing.surplus_price_cents);
        const originalPriceCents = Number(variant?.original_price_cents ?? listing.original_price_cents);

        validatedLines.push({
          cartItemId: cartRow.cart_item_id,
          listing,
          variant,
          quantity: cartRow.quantity,
          unitPriceCents,
          originalPriceCents,
          lineTotalCents: unitPriceCents * cartRow.quantity,
        });
      }

      // Group validated lines into separate orders per business/branch
      const groups = new Map<string, ValidatedLine[]>();
      for (const line of validatedLines) {
        const key = `${line.listing.business_id}:${line.listing.branch_id || 'main'}`;
        const list = groups.get(key) || [];
        list.push(line);
        groups.set(key, list);
      }

      const ordersResult: Array<{
        id: string;
        orderNumber: string;
        businessId: string;
        businessName: string;
        branchId: string | null;
        status: string;
        paymentMethod: string;
        paymentStatus: string;
        subtotalCents: number;
        originalTotalCents: number;
        savingsCents: number;
        pickupStartAt: string;
        pickupEndAt: string;
        pickupCode: string;
        items: Array<{
          listingId: string;
          variantId: string | null;
          title: string;
          variantLabel: string | null;
          quantity: number;
          unitPriceCents: number;
          lineTotalCents: number;
        }>;
      }> = [];

      for (const lines of groups.values()) {
        const firstBiz = lines[0].listing;
        const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
        const originalTotalCents = lines.reduce(
          (sum, l) => sum + Math.max(l.unitPriceCents, l.originalPriceCents) * l.quantity,
          0,
        );
        const savingsCents = Math.max(0, originalTotalCents - subtotalCents);

        const startMs = Math.max(...lines.map((l) => Date.parse(l.listing.pickup_start_at)));
        const endMs = Math.min(...lines.map((l) => Date.parse(l.listing.pickup_end_at)));
        const pickupStartAt = new Date(Math.min(startMs, endMs - 60000)).toISOString();
        const pickupEndAt = new Date(endMs).toISOString();

        // Generate unique order number and per-business pickup code
        let rawPickupCode = '';
        let codeHash = '';
        let codeCiphertext = '';
        let allocated = false;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          rawPickupCode = generatePickupCode();
          codeHash = hashPickupCode(firstBiz.business_id, rawPickupCode);
          codeCiphertext = encryptPickupCode(rawPickupCode);

          const collisionCheck = await client.query<{exists_flag: boolean}>(
            `SELECT (
               EXISTS (SELECT 1 FROM pickup_codes WHERE business_id = $1 AND code_hash = $2)
               OR
               EXISTS (SELECT 1 FROM orders WHERE business_id = $1 AND pickup_code_hash = $2)
             ) AS exists_flag`,
            [firstBiz.business_id, codeHash],
          );
          if (!collisionCheck.rows[0]?.exists_flag) {
            allocated = true;
            break;
          }
        }
        if (!allocated) {
          throw new ApiError(500, 'Could not allocate unique pickup code. Please try again.', 'CODE_GENERATION_FAILED');
        }

        const orderNumber = generateOrderNumber();
        const orderInsert = await client.query<{id: string; status: string; created_at: string}>(
          `INSERT INTO orders (
             order_number, customer_user_id, business_id, branch_id,
             status, payment_method, payment_status,
             subtotal_cents, original_total_cents, savings_cents,
             pickup_start_at, pickup_end_at,
             pickup_code_hash, pickup_code_ciphertext, customer_notes, is_demo
           )
           VALUES (
             $1, $2, $3, $4,
             'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP',
             $5::bigint, $6::bigint, $7::bigint,
             $8, $9,
             $10, $11, $12, $13
           )
           RETURNING id, status, created_at`,
          [
            orderNumber,
            customerUserId,
            firstBiz.business_id,
            firstBiz.branch_id,
            subtotalCents.toString(),
            originalTotalCents.toString(),
            savingsCents.toString(),
            pickupStartAt,
            pickupEndAt,
            codeHash,
            codeCiphertext,
            customerNotes,
            Boolean(firstBiz.is_demo),
          ],
        );

        const orderRow = orderInsert.rows[0];

        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
           VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Order placed via Pay at Pickup checkout')`,
          [orderRow.id, customerUserId],
        );

        const itemOutputs = [];
        for (const line of lines) {
          await client.query(
            `INSERT INTO order_items (
               order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot,
               quantity, unit_price_cents, original_price_cents, line_total_cents
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint)`,
            [
              orderRow.id,
              line.listing.id,
              line.variant?.id || null,
              line.listing.title,
              line.variant?.variant_label || null,
              line.variant?.unit_size || line.listing.unit_size || line.listing.unit_of_measure || 'parcel',
              line.quantity,
              line.unitPriceCents.toString(),
              Math.max(line.unitPriceCents, line.originalPriceCents).toString(),
              line.lineTotalCents.toString(),
            ],
          );

          itemOutputs.push({
            listingId: line.listing.id,
            variantId: line.variant?.id || null,
            title: line.listing.title,
            variantLabel: line.variant?.variant_label || null,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            lineTotalCents: line.lineTotalCents,
          });
        }

        ordersResult.push({
          id: orderRow.id,
          orderNumber,
          businessId: firstBiz.business_id,
          businessName: firstBiz.display_name || firstBiz.business_name,
          branchId: firstBiz.branch_id,
          status: orderRow.status,
          paymentMethod: 'PAY_AT_PICKUP',
          paymentStatus: 'DUE_AT_PICKUP',
          subtotalCents,
          originalTotalCents,
          savingsCents,
          pickupStartAt,
          pickupEndAt,
          pickupCode: rawPickupCode,
          items: itemOutputs,
        });

        const totalUnits = lines.reduce((sum, l) => sum + l.quantity, 0);
        const lowStockItems: Array<{listingId: string; title: string; remaining: number}> = [];
        for (const l of lines) {
          const used = listingUsage.get(l.listing.id) || 0;
          const rem = Math.max(0, l.listing.remaining_quantity - used);
          if (rem <= 2 && !lowStockItems.some((x) => x.listingId === l.listing.id)) {
            lowStockItems.push({listingId: l.listing.id, title: l.listing.title, remaining: rem});
          }
        }

        postCommitAlerts.push({
          orderId: orderRow.id,
          orderNumber,
          businessId: firstBiz.business_id,
          businessName: firstBiz.display_name || firstBiz.business_name,
          ownerUserId: firstBiz.owner_user_id,
          subtotalCents,
          totalUnits,
          isDemo: Boolean(firstBiz.is_demo),
          lowStockItems,
        });
      }

      // Deduct inventory once per listing/variant
      for (const [listingId, qtyUsed] of listingUsage.entries()) {
        const listing = listingMap.get(listingId)!;
        const nextRem = listing.remaining_quantity - qtyUsed;
        const nextStatus = nextRem === 0 ? 'SOLD_OUT' : 'ACTIVE';
        await client.query(
          `UPDATE food_listings SET remaining_quantity = $1, status = $2 WHERE id = $3`,
          [nextRem, nextStatus, listingId],
        );
      }

      for (const [variantId, qtyUsed] of variantUsage.entries()) {
        const variant = variantMap.get(variantId)!;
        const nextRem = Math.max(0, variant.remaining_quantity - qtyUsed);
        await client.query(
          `UPDATE product_variants SET remaining_quantity = $1 WHERE id = $2`,
          [nextRem, variantId],
        );
      }

      const checkedOutCartIds = validatedLines.map((l) => l.cartItemId);
      await client.query(`DELETE FROM cart_items WHERE id = ANY($1::uuid[]) AND customer_user_id = $2`, [
        checkedOutCartIds,
        customerUserId,
      ]);

      return ordersResult;
    });

    // Dispatch persistent notifications post-commit (suppressed for demo orders)
    for (const alert of postCommitAlerts) {
      if (alert.isDemo) continue;
      await Promise.all([
        dispatchNotification({
          userId: customerUserId,
          role: 'CUSTOMER',
          eventType: 'ORDER_PLACED',
          title: `Order ${alert.orderNumber} placed`,
          body: `Your Pay at Pickup order from ${alert.businessName} (${alert.totalUnits} item${alert.totalUnits > 1 ? 's' : ''}) is confirmed for reservation. Show your pickup code at the counter.`,
          linkPath: `/customer/orders/${alert.orderId}`,
          entityType: 'order',
          entityId: alert.orderId,
          dedupKey: `order_placed_cust_${alert.orderId}`,
          preferenceCategory: 'orderUpdates',
        }),
        dispatchNotification({
          userId: alert.ownerUserId,
          role: 'BUSINESS',
          eventType: 'NEW_ORDER',
          title: `New order ${alert.orderNumber}`,
          body: `A customer placed a ${alert.totalUnits}-item Pay at Pickup order. Review and confirm when ready.`,
          linkPath: `/business/orders/${alert.orderId}`,
          entityType: 'order',
          entityId: alert.orderId,
          dedupKey: `order_placed_biz_${alert.orderId}`,
          preferenceCategory: 'orderUpdates',
        }),
        ...alert.lowStockItems.map((ls) =>
          dispatchNotification({
            userId: alert.ownerUserId,
            role: 'BUSINESS',
            eventType: ls.remaining === 0 ? 'OUT_OF_STOCK' : 'LOW_STOCK',
            title: ls.remaining === 0 ? `Sold out: ${ls.title}` : `Low stock: ${ls.title}`,
            body:
              ls.remaining === 0
                ? `"${ls.title}" just reached 0 portions remaining.`
                : `"${ls.title}" has only ${ls.remaining} portion(s) remaining.`,
            linkPath: '/business/food',
            entityType: 'listing',
            entityId: ls.listingId,
            dedupKey: `stock_${ls.remaining === 0 ? 'zero' : 'low'}_${ls.listingId}_${alert.orderId}`,
            preferenceCategory: 'stockAlerts',
          }),
        ),
      ]);
    }

    res.status(201).json({
      orders: createdOrders,
      orderCount: createdOrders.length,
    });
  } catch (err) {
    next(err);
  }
}

export async function listCustomerOrders(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerUserId = req.user!.id;
    await expireOverdueReservations();

    const scope = typeof req.query.scope === 'string' ? req.query.scope.toUpperCase() : 'ALL';
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = [
      'o.customer_user_id = $1',
      'COALESCE(o.is_demo, FALSE) = FALSE',
      'COALESCE(b.is_demo, FALSE) = FALSE',
    ];
    const params: unknown[] = [customerUserId];

    if (
      ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(
        statusParam,
      )
    ) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    } else if (scope === 'ACTIVE') {
      conditions.push(`o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')`);
    } else if (scope === 'HISTORY') {
      conditions.push(`o.status IN ('COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED')`);
    }

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(o.order_number ILIKE $${idx} OR b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.title_snapshot ILIKE $${idx}))`,
      );
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await queryDb<{total: string}>(
      `SELECT COUNT(*) AS total
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const rowsRes = await queryDb<{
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
      branch_id: string | null;
      branch_name: string | null;
      status: string;
      payment_method: string;
      payment_status: string;
      subtotal_cents: string;
      original_total_cents: string;
      savings_cents: string;
      pickup_start_at: string;
      pickup_end_at: string;
      pickup_code_ciphertext: string | null;
      created_at: string;
      completed_at: string | null;
      cancelled_at: string | null;
      rejected_at: string | null;
      rejection_reason: string | null;
    }>(
      `SELECT
         o.id, o.order_number, o.business_id, b.business_name, b.display_name,
         b.street_address, b.pickup_street_address, b.neighborhood, b.area, b.city,
         o.branch_id, bb.branch_name,
         o.status, o.payment_method, o.payment_status,
         o.subtotal_cents, o.original_total_cents, o.savings_cents,
         o.pickup_start_at, o.pickup_end_at, o.pickup_code_ciphertext,
         o.created_at, o.completed_at, o.cancelled_at, o.rejected_at, o.rejection_reason
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    const orderIds = rowsRes.rows.map((r) => r.id);
    const itemsMap = new Map<
      string,
      Array<{
        id: string;
        listingId: string;
        variantId: string | null;
        title: string;
        variantLabel: string | null;
        unit: string | null;
        quantity: number;
        unitPriceCents: number;
        lineTotalCents: number;
      }>
    >();

    if (orderIds.length > 0) {
      const itemsRes = await queryDb<{
        id: string;
        order_id: string;
        listing_id: string;
        variant_id: string | null;
        title_snapshot: string;
        variant_label_snapshot: string | null;
        unit_snapshot: string | null;
        quantity: number;
        unit_price_cents: string;
        line_total_cents: string;
      }>(
        `SELECT id, order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot,
                unit_snapshot, quantity, unit_price_cents, line_total_cents
         FROM order_items
         WHERE order_id = ANY($1::uuid[])
         ORDER BY created_at ASC`,
        [orderIds],
      );
      for (const item of itemsRes.rows) {
        const arr = itemsMap.get(item.order_id) || [];
        arr.push({
          id: item.id,
          listingId: item.listing_id,
          variantId: item.variant_id,
          title: item.title_snapshot,
          variantLabel: item.variant_label_snapshot,
          unit: item.unit_snapshot,
          quantity: item.quantity,
          unitPriceCents: Number(item.unit_price_cents),
          lineTotalCents: Number(item.line_total_cents),
        });
        itemsMap.set(item.order_id, arr);
      }
    }

    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        businessId: row.business_id,
        businessName: row.display_name || row.business_name,
        streetAddress: row.pickup_street_address || row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        branchId: row.branch_id,
        branchName: row.branch_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        originalTotalCents: Number(row.original_total_cents),
        savingsCents: Number(row.savings_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        pickupCode:
          ACTIVE_ORDER_STATUSES.includes(row.status) && row.pickup_code_ciphertext
            ? decryptPickupCode(row.pickup_code_ciphertext)
            : null,
        createdAt: row.created_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        rejectedAt: row.rejected_at,
        rejectionReason: row.rejection_reason,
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

export async function getCustomerOrderDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    }

    await expireOverdueReservations();

    const orderRes = await queryDb<{
      id: string;
      order_number: string;
      customer_user_id: string;
      business_id: string;
      business_name: string;
      display_name: string | null;
      contact_phone: string | null;
      street_address: string;
      pickup_street_address: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      pickup_instructions: string | null;
      latitude: number | null;
      longitude: number | null;
      branch_id: string | null;
      branch_name: string | null;
      branch_address: string | null;
      status: string;
      payment_method: string;
      payment_status: string;
      subtotal_cents: string;
      original_total_cents: string;
      savings_cents: string;
      pickup_start_at: string;
      pickup_end_at: string;
      pickup_code_ciphertext: string | null;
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
         o.*, b.business_name, b.display_name, b.contact_phone,
         b.street_address, b.pickup_street_address, b.neighborhood, b.area, b.city,
         b.pickup_instructions,
         COALESCE(bb.latitude, b.pickup_latitude, b.latitude) AS latitude,
         COALESCE(bb.longitude, b.pickup_longitude, b.longitude) AS longitude,
         bb.branch_name, bb.street_address AS branch_address
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE o.id = $1 AND o.customer_user_id = $2
         AND COALESCE(o.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [orderId, req.user!.id],
    );

    if (orderRes.rows.length === 0) {
      throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
    }
    const row = orderRes.rows[0];

    const [itemsRes, historyRes] = await Promise.all([
      queryDb<{
        id: string;
        listing_id: string;
        variant_id: string | null;
        title_snapshot: string;
        variant_label_snapshot: string | null;
        unit_snapshot: string | null;
        quantity: number;
        unit_price_cents: string;
        original_price_cents: string;
        line_total_cents: string;
        image_url: string | null;
      }>(
        `SELECT oi.id, oi.listing_id, oi.variant_id, oi.title_snapshot, oi.variant_label_snapshot,
                oi.unit_snapshot, oi.quantity, oi.unit_price_cents, oi.original_price_cents,
                oi.line_total_cents, fl.image_url
         FROM order_items oi
         LEFT JOIN food_listings fl ON fl.id = oi.listing_id
         WHERE oi.order_id = $1
         ORDER BY oi.created_at ASC`,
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
         FROM order_status_history
         WHERE order_id = $1
         ORDER BY created_at ASC`,
        [orderId],
      ),
    ]);

    res.status(200).json({
      order: {
        id: row.id,
        orderNumber: row.order_number,
        businessId: row.business_id,
        businessName: row.display_name || row.business_name,
        contactPhone: row.contact_phone,
        streetAddress: row.branch_address || row.pickup_street_address || row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        pickupInstructions: row.pickup_instructions,
        latitude: row.latitude,
        longitude: row.longitude,
        branchId: row.branch_id,
        branchName: row.branch_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        originalTotalCents: Number(row.original_total_cents),
        savingsCents: Number(row.savings_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        pickupCode:
          ACTIVE_ORDER_STATUSES.includes(row.status) && row.pickup_code_ciphertext
            ? decryptPickupCode(row.pickup_code_ciphertext)
            : null,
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
          variantId: i.variant_id,
          title: i.title_snapshot,
          variantLabel: i.variant_label_snapshot,
          unit: i.unit_snapshot,
          quantity: i.quantity,
          unitPriceCents: Number(i.unit_price_cents),
          originalPriceCents: Number(i.original_price_cents),
          lineTotalCents: Number(i.line_total_cents),
          imageUrl: i.image_url,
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

export async function cancelCustomerOrder(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerUserId = req.user!.id;
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    }

    const cancelInfo = await withTransaction(async (client) => {
      await expireOverdueReservations(client);

      const lockRes = await client.query<{
        id: string;
        order_number: string;
        customer_user_id: string;
        business_id: string;
        status: string;
        pickup_end_at: string;
        inventory_released_at: string | null;
        owner_user_id: string;
        business_name: string;
        is_demo: boolean;
      }>(
        `SELECT o.id, o.order_number, o.customer_user_id, o.business_id, o.status,
                o.pickup_end_at, o.inventory_released_at, b.owner_user_id, b.business_name,
                COALESCE(o.is_demo, FALSE) OR COALESCE(b.is_demo, FALSE) AS is_demo
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1
         FOR UPDATE OF o`,
        [orderId],
      );

      if (lockRes.rows.length === 0) {
        throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
      }

      const ord = lockRes.rows[0];
      if (ord.customer_user_id !== customerUserId) {
        throw new ApiError(403, 'You can only cancel your own orders.', 'FORBIDDEN');
      }
      if (!ACTIVE_ORDER_STATUSES.includes(ord.status)) {
        throw new ApiError(409, `Cannot cancel an order with status ${ord.status}.`, 'CANNOT_CANCEL_ORDER');
      }
      if (new Date(ord.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(409, 'Pickup window has ended; this order cannot be cancelled.', 'PICKUP_WINDOW_ENDED');
      }

      const updatedRes = await client.query<{id: string; cancelled_at: string}>(
        `UPDATE orders
         SET status = 'CANCELLED',
             cancelled_at = NOW(),
             pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
             inventory_released_at = NOW()
         WHERE id = $1
           AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           AND inventory_released_at IS NULL
         RETURNING id, cancelled_at`,
        [ord.id],
      );

      if (updatedRes.rows.length === 0) {
        throw new ApiError(409, 'Order was already updated or cancelled.', 'CANNOT_CANCEL_ORDER');
      }

      // Sync any legacy linked reservation so stock is never restored twice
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
          `UPDATE pickup_codes
           SET invalidated_at = COALESCE(invalidated_at, NOW())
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
         VALUES ($1, $2, 'CANCELLED', $3, 'CUSTOMER', 'Cancelled by customer before pickup')`,
        [ord.id, ord.status, customerUserId],
      );

      return {
        id: ord.id,
        orderNumber: ord.order_number,
        status: 'CANCELLED',
        cancelledAt: updatedRes.rows[0].cancelled_at,
        ownerUserId: ord.owner_user_id,
        businessName: ord.business_name,
        isDemo: Boolean(ord.is_demo),
      };
    });

    await Promise.all([
      dispatchNotification({
        userId: customerUserId,
        role: 'CUSTOMER',
        eventType: 'ORDER_CANCELLED',
        title: `Order ${cancelInfo.orderNumber} cancelled`,
        body: `Your order with ${cancelInfo.businessName} was cancelled and reserved portions were released.`,
        linkPath: `/customer/orders/${cancelInfo.id}`,
        entityType: 'order',
        entityId: cancelInfo.id,
        dedupKey: `order_cancel_cust_${cancelInfo.id}`,
        preferenceCategory: 'orderUpdates',
        isDemo: cancelInfo.isDemo,
      }),
      dispatchNotification({
        userId: cancelInfo.ownerUserId,
        role: 'BUSINESS',
        eventType: 'ORDER_CANCELLED',
        title: `Customer cancelled ${cancelInfo.orderNumber}`,
        body: `Customer cancelled order ${cancelInfo.orderNumber}. Stock has been returned to your listing.`,
        linkPath: `/business/orders/${cancelInfo.id}`,
        entityType: 'order',
        entityId: cancelInfo.id,
        dedupKey: `order_cancel_biz_${cancelInfo.id}`,
        preferenceCategory: 'orderUpdates',
        isDemo: cancelInfo.isDemo,
      }),
    ]);

    res.status(200).json({
      order: {
        id: cancelInfo.id,
        orderNumber: cancelInfo.orderNumber,
        status: cancelInfo.status,
        cancelledAt: cancelInfo.cancelledAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function listSavedListings(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await expireOverdueReservations();
    const resRows = await queryDb<{
      id: string;
      business_id: string;
      business_name: string;
      display_name: string | null;
      neighborhood: string;
      area: string | null;
      city: string;
      title: string;
      category: string;
      image_url: string | null;
      original_price_cents: string;
      surplus_price_cents: string;
      remaining_quantity: number;
      total_quantity: number;
      pickup_start_at: string;
      pickup_end_at: string;
      status: string;
      dietary_labels: string[] | null;
      saved_at: string;
    }>(
      `SELECT
         fl.id, fl.business_id, b.business_name, b.display_name,
         b.neighborhood, b.area, b.city, fl.title, fl.category, fl.image_url,
         fl.original_price_cents, fl.surplus_price_cents,
         fl.remaining_quantity, fl.total_quantity,
         fl.pickup_start_at, fl.pickup_end_at, fl.status, fl.dietary_labels,
         sl.created_at AS saved_at
       FROM saved_listings sl
       JOIN food_listings fl ON fl.id = sl.listing_id
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE sl.user_id = $1
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = FALSE
         AND COALESCE(fl.is_demo, FALSE) = FALSE
       ORDER BY sl.created_at DESC`,
      [req.user!.id],
    );

    res.status(200).json({
      items: resRows.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        title: r.title,
        category: r.category,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        status: r.status,
        dietaryLabels: Array.isArray(r.dietary_labels) ? r.dietary_labels : [],
        savedAt: r.saved_at,
        isSaved: true,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function saveListing(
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
       WHERE fl.id = $1
         AND COALESCE(fl.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [listingId],
    );
    if (exists.rows.length === 0) {
      throw new ApiError(404, 'Listing not found.', 'LISTING_NOT_FOUND');
    }

    await queryDb(
      `INSERT INTO saved_listings (user_id, listing_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, listing_id) DO NOTHING`,
      [req.user!.id, listingId],
    );
    res.status(200).json({saved: true, listingId});
  } catch (err) {
    next(err);
  }
}

export async function unsaveListing(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, 'Invalid listing ID.', 'INVALID_ID');
    }

    await queryDb(`DELETE FROM saved_listings WHERE user_id = $1 AND listing_id = $2`, [
      req.user!.id,
      listingId,
    ]);
    res.status(200).json({saved: false, listingId});
  } catch (err) {
    next(err);
  }
}

export async function reorderCustomerOrder(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customerUserId = req.user!.id;
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order ID.', 'INVALID_ID');
    }

    const orderCheck = await queryDb<{id: string; customer_user_id: string; is_demo: boolean}>(
      `SELECT id, customer_user_id, COALESCE(is_demo, FALSE) AS is_demo FROM orders WHERE id = $1 LIMIT 1`,
      [orderId],
    );
    if (orderCheck.rows.length === 0 || orderCheck.rows[0].is_demo) {
      throw new ApiError(404, 'Order not found.', 'ORDER_NOT_FOUND');
    }
    if (orderCheck.rows[0].customer_user_id !== customerUserId) {
      throw new ApiError(403, 'You can only reorder your own orders.', 'FORBIDDEN');
    }

    const itemsRes = await queryDb<{
      listing_id: string;
      variant_id: string | null;
      title_snapshot: string;
      quantity: number;
      listing_status: string | null;
      remaining_quantity: number | null;
      pickup_end_at: string | null;
      approval_status: string | null;
      is_suspended: boolean | null;
      owner_active: boolean | null;
      is_demo: boolean | null;
      variant_remaining: number | null;
      variant_active: boolean | null;
    }>(
      `SELECT
         oi.listing_id, oi.variant_id, oi.title_snapshot, oi.quantity,
         fl.status AS listing_status, fl.remaining_quantity, fl.pickup_end_at,
         b.approval_status, b.is_suspended, u.is_active AS owner_active,
         (COALESCE(fl.is_demo, FALSE) OR COALESCE(b.is_demo, FALSE)) AS is_demo,
         pv.remaining_quantity AS variant_remaining, pv.is_active AS variant_active
       FROM order_items oi
       LEFT JOIN food_listings fl ON fl.id = oi.listing_id
       LEFT JOIN businesses b ON b.id = fl.business_id
       LEFT JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN product_variants pv ON pv.id = oi.variant_id
       WHERE oi.order_id = $1
       ORDER BY oi.created_at ASC`,
      [orderId],
    );

    const addedItems: Array<{listingId: string; title: string; quantityAdded: number}> = [];
    const skippedItems: Array<{title: string; reason: string}> = [];

    await withTransaction(async (client) => {
      for (const row of itemsRes.rows) {
        const isEligible =
          !row.is_demo &&
          row.listing_status === 'ACTIVE' &&
          row.approval_status === 'APPROVED' &&
          !row.is_suspended &&
          Boolean(row.owner_active) &&
          row.pickup_end_at !== null &&
          new Date(row.pickup_end_at).getTime() > Date.now() &&
          (row.variant_id === null || row.variant_active === true);

        const maxStock =
          row.variant_id !== null
            ? Math.min(row.remaining_quantity ?? 0, row.variant_remaining ?? 0)
            : (row.remaining_quantity ?? 0);

        if (!isEligible || maxStock <= 0) {
          skippedItems.push({
            title: row.title_snapshot,
            reason: 'Currently out of stock or outside active pickup window',
          });
          continue;
        }

        const existingCart = await client.query<{id: string; quantity: number}>(
          `SELECT id, quantity FROM cart_items
           WHERE customer_user_id = $1
             AND listing_id = $2
             AND COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) =
                 COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
           LIMIT 1`,
          [customerUserId, row.listing_id, row.variant_id],
        );

        const currentInCart = existingCart.rows[0]?.quantity || 0;
        const targetQty = Math.min(50, maxStock, currentInCart + row.quantity);
        const deltaAdded = targetQty - currentInCart;

        if (deltaAdded <= 0) {
          skippedItems.push({
            title: row.title_snapshot,
            reason: 'Maximum currently available stock is already in your cart',
          });
          continue;
        }

        if (existingCart.rows[0]) {
          await client.query(`UPDATE cart_items SET quantity = $1 WHERE id = $2`, [
            targetQty,
            existingCart.rows[0].id,
          ]);
        } else {
          await client.query(
            `INSERT INTO cart_items (customer_user_id, listing_id, variant_id, quantity)
             VALUES ($1, $2, $3, $4)`,
            [customerUserId, row.listing_id, row.variant_id, targetQty],
          );
        }

        addedItems.push({
          listingId: row.listing_id,
          title: row.title_snapshot,
          quantityAdded: deltaAdded,
        });
      }
    });

    const cart = await buildCartResponse(customerUserId);
    res.status(200).json({
      addedCount: addedItems.reduce((sum, i) => sum + i.quantityAdded, 0),
      addedItems,
      skippedItems,
      cart,
    });
  } catch (err) {
    next(err);
  }
}
