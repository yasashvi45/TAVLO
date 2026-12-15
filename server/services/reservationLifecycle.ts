import type {PoolClient} from 'pg';
import {withTransaction} from '../config/db.ts';
import {dispatchNotification} from './notificationService.ts';

/**
 * Restores stock for a listing (and optional variant) after cancellation, rejection, or expiry.
 * Never auto-unpauses a listing explicitly paused by the business (`PAUSED`).
 */
export async function restoreListingAndVariantInventory(
  client: PoolClient,
  listingId: string,
  quantity: number,
  variantId?: string | null,
): Promise<void> {
  if (variantId) {
    await client.query(
      `UPDATE product_variants
       SET remaining_quantity = LEAST(total_quantity, remaining_quantity + $1)
       WHERE id = $2 AND listing_id = $3`,
      [quantity, variantId, listingId],
    );
  }

  await client.query(
    `UPDATE food_listings fl
     SET remaining_quantity = LEAST(fl.total_quantity, fl.remaining_quantity + $1),
         status = CASE
           WHEN fl.status = 'SOLD_OUT'
             AND fl.pickup_end_at > NOW()
             AND EXISTS (
               SELECT 1
               FROM businesses b
               JOIN users u ON u.id = b.owner_user_id
               WHERE b.id = fl.business_id
                 AND b.approval_status = 'APPROVED'
                 AND b.is_suspended = FALSE
                 AND u.is_active = TRUE
             )
             THEN 'ACTIVE'
           WHEN fl.status = 'SOLD_OUT' THEN 'ARCHIVED'
           ELSE fl.status
         END
     WHERE fl.id = $2`,
    [quantity, listingId],
  );
}

let lastExpirySweepAt = 0;
let inFlightExpirySweep: Promise<number> | null = null;
const EXPIRY_COOLDOWN_MS = 45_000;

interface ExpiredNotificationTarget {
  orderId: string;
  orderNumber: string;
  customerUserId: string;
  ownerUserId: string;
  businessName: string;
  isDemo: boolean;
}

/**
 * Atomically expires overdue reservations AND overdue unified orders whose pickup window passed,
 * releasing inventory exactly once per reservation/order and avoiding double-release on linked rows.
 * Skips redundant sweeps within EXPIRY_COOLDOWN_MS and runs a fast EXISTS precheck before opening a write transaction.
 */
export async function expireOverdueReservations(
  existingClient?: PoolClient,
  options?: {force?: boolean},
): Promise<number> {
  const pendingNotifications: ExpiredNotificationTarget[] = [];

  const run = async (client: PoolClient): Promise<number> => {
    let totalExpired = 0;

    // 1. Expire legacy reservations where pickup window ended
    const expiredRes = await client.query<{
      id: string;
      listing_id: string;
      variant_id: string | null;
      order_id: string | null;
      quantity: number;
    }>(
      `UPDATE reservations r
       SET status = 'EXPIRED',
           inventory_released_at = NOW()
       FROM food_listings fl
       WHERE r.listing_id = fl.id
         AND r.status = 'RESERVED'
         AND r.inventory_released_at IS NULL
         AND fl.pickup_end_at <= NOW()
       RETURNING r.id, r.listing_id, r.variant_id, r.order_id, r.quantity`,
    );

    if (expiredRes.rows.length > 0) {
      totalExpired += expiredRes.rows.length;
      const reservationIds = expiredRes.rows.map((row) => row.id);
      await client.query(
        `UPDATE pickup_codes
         SET invalidated_at = NOW()
         WHERE reservation_id = ANY($1::uuid[])
           AND consumed_at IS NULL
           AND invalidated_at IS NULL`,
        [reservationIds],
      );

      const linkedOrderIds = expiredRes.rows
        .map((row) => row.order_id)
        .filter((id): id is string => Boolean(id));

      if (linkedOrderIds.length > 0) {
        const syncedOrders = await client.query<{id: string; status: string}>(
          `UPDATE orders
           SET status = 'EXPIRED',
               pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
               inventory_released_at = COALESCE(inventory_released_at, NOW())
           WHERE id = ANY($1::uuid[])
             AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           RETURNING id, status`,
          [linkedOrderIds],
        );
        for (const ord of syncedOrders.rows) {
          await client.query(
            `INSERT INTO order_status_history (order_id, from_status, to_status, actor_role, note)
             VALUES ($1, 'PLACED', 'EXPIRED', 'SYSTEM', 'Pickup window expired automatically')`,
            [ord.id],
          );
        }
        if (syncedOrders.rows.length > 0) {
          const metaRes = await client.query<{
            id: string;
            order_number: string;
            customer_user_id: string;
            owner_user_id: string;
            business_name: string;
            is_demo: boolean;
          }>(
            `SELECT o.id, o.order_number, o.customer_user_id, b.owner_user_id,
                    COALESCE(b.display_name, b.business_name) AS business_name,
                    COALESCE(o.is_demo, FALSE) AS is_demo
             FROM orders o
             JOIN businesses b ON b.id = o.business_id
             WHERE o.id = ANY($1::uuid[])`,
            [syncedOrders.rows.map((o) => o.id)],
          );
          for (const row of metaRes.rows) {
            pendingNotifications.push({
              orderId: row.id,
              orderNumber: row.order_number,
              customerUserId: row.customer_user_id,
              ownerUserId: row.owner_user_id,
              businessName: row.business_name,
              isDemo: row.is_demo,
            });
          }
        }
      }

      for (const row of expiredRes.rows) {
        await restoreListingAndVariantInventory(client, row.listing_id, row.quantity, row.variant_id);
      }
    }

    // 2. Expire unified orders (cart checkout orders without a legacy reservation releasing them)
    const expiredOrders = await client.query<{
      id: string;
      status: string;
    }>(
      `UPDATE orders o
       SET status = 'EXPIRED',
           pickup_code_invalidated_at = COALESCE(o.pickup_code_invalidated_at, NOW()),
           inventory_released_at = NOW()
       WHERE o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
         AND o.inventory_released_at IS NULL
         AND o.pickup_end_at <= NOW()
       RETURNING o.id, o.status`,
    );

    if (expiredOrders.rows.length > 0) {
      totalExpired += expiredOrders.rows.length;
      const orderIds = expiredOrders.rows.map((row) => row.id);

      const itemsRes = await client.query<{
        listing_id: string;
        variant_id: string | null;
        quantity: number;
      }>(
        `SELECT oi.listing_id, oi.variant_id, oi.quantity
         FROM order_items oi
         WHERE oi.order_id = ANY($1::uuid[])`,
        [orderIds],
      );

      for (const item of itemsRes.rows) {
        await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }

      for (const ord of expiredOrders.rows) {
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_role, note)
           VALUES ($1, $2, 'EXPIRED', 'SYSTEM', 'Pickup window expired automatically')`,
          [ord.id, 'PLACED'],
        );
      }

      const metaRes = await client.query<{
        id: string;
        order_number: string;
        customer_user_id: string;
        owner_user_id: string;
        business_name: string;
        is_demo: boolean;
      }>(
        `SELECT o.id, o.order_number, o.customer_user_id, b.owner_user_id,
                COALESCE(b.display_name, b.business_name) AS business_name,
                COALESCE(o.is_demo, FALSE) AS is_demo
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = ANY($1::uuid[])`,
        [orderIds],
      );
      for (const row of metaRes.rows) {
        pendingNotifications.push({
          orderId: row.id,
          orderNumber: row.order_number,
          customerUserId: row.customer_user_id,
          ownerUserId: row.owner_user_id,
          businessName: row.business_name,
          isDemo: row.is_demo,
        });
      }
    }

    lastExpirySweepAt = Date.now();
    return totalExpired;
  };

  const emitExpiryNotifications = async (): Promise<void> => {
    if (pendingNotifications.length === 0) return;
    await Promise.all(
      pendingNotifications.flatMap((t) => [
        dispatchNotification({
          userId: t.customerUserId,
          role: 'CUSTOMER',
          eventType: 'ORDER_EXPIRED',
          title: `Order ${t.orderNumber} expired`,
          body: `The pickup window at ${t.businessName} has closed and any reserved inventory was released.`,
          linkPath: `/customer/orders/${t.orderId}`,
          entityType: 'order',
          entityId: t.orderId,
          dedupKey: `order_expired_cust_${t.orderId}`,
          preferenceCategory: 'orderUpdates',
          isDemo: t.isDemo,
        }),
        dispatchNotification({
          userId: t.ownerUserId,
          role: 'BUSINESS',
          eventType: 'ORDER_EXPIRED',
          title: `Order ${t.orderNumber} expired`,
          body: `Uncollected order ${t.orderNumber} expired after the pickup window ended.`,
          linkPath: `/business/orders/${t.orderId}`,
          entityType: 'order',
          entityId: t.orderId,
          dedupKey: `order_expired_biz_${t.orderId}`,
          preferenceCategory: 'orderUpdates',
          isDemo: t.isDemo,
        }),
      ]),
    );
  };

  if (existingClient) {
    const count = await run(existingClient);
    setImmediate(() => {
      void emitExpiryNotifications();
    });
    return count;
  }

  const now = Date.now();
  if (!options?.force && now - lastExpirySweepAt < EXPIRY_COOLDOWN_MS) {
    return 0;
  }

  if (inFlightExpirySweep) {
    return inFlightExpirySweep;
  }

  inFlightExpirySweep = (async () => {
    const {queryDb} = await import('../config/db.ts');
    const precheck = await queryDb<{has_overdue: boolean}>(
      `SELECT (
         EXISTS (
           SELECT 1
           FROM reservations r
           JOIN food_listings fl ON fl.id = r.listing_id
           WHERE r.status = 'RESERVED'
             AND r.inventory_released_at IS NULL
             AND fl.pickup_end_at <= NOW()
         )
         OR EXISTS (
           SELECT 1
           FROM orders o
           WHERE o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
             AND o.inventory_released_at IS NULL
             AND o.pickup_end_at <= NOW()
         )
       ) AS has_overdue`,
    );

    if (!precheck.rows[0]?.has_overdue) {
      lastExpirySweepAt = Date.now();
      return 0;
    }

    const expiredCount = await withTransaction(run);
    await emitExpiryNotifications();
    return expiredCount;
  })().finally(() => {
    inFlightExpirySweep = null;
  });

  return inFlightExpirySweep;
}
