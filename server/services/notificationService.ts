import {EventEmitter} from 'events';
import {queryDb} from '../config/db.ts';

export type NotificationPreferenceCategory =
  | 'orderUpdates'
  | 'pickupReminders'
  | 'approvalUpdates'
  | 'stockAlerts'
  | 'announcements';

export type NotificationCategory =
  | 'ORDERS'
  | 'PICKUPS'
  | 'VERIFICATION'
  | 'STOCK'
  | 'SUPPORT'
  | 'POINTS'
  | 'SYSTEM';

const CATEGORY_COLUMN_MAP: Record<NotificationPreferenceCategory, string> = {
  orderUpdates: 'order_updates',
  pickupReminders: 'pickup_reminders',
  approvalUpdates: 'approval_updates',
  stockAlerts: 'stock_alerts',
  announcements: 'announcements',
};

export function mapNotificationCategory(eventType: string): NotificationCategory {
  const evt = String(eventType || '').toUpperCase();
  if (evt.includes('SUPPORT')) return 'SUPPORT';
  if (evt.includes('POINT') || evt.includes('REFERRAL')) return 'POINTS';
  if (
    evt.includes('DOC_') ||
    evt.includes('BUSINESS_') ||
    evt.includes('APPLICATION') ||
    evt.includes('VERIF')
  ) {
    return 'VERIFICATION';
  }
  if (
    evt.includes('STOCK') ||
    evt.includes('LISTING') ||
    evt.includes('FOLLOWED_STORE') ||
    evt.includes('EXPIRING')
  ) {
    return 'STOCK';
  }
  if (evt.includes('PICKUP')) return 'PICKUPS';
  if (evt.includes('ORDER') || evt.includes('RESERVATION')) return 'ORDERS';
  return 'SYSTEM';
}

export function getEventTypesForCategorySqlClause(category: string, column = 'event_type'): string | null {
  const cat = String(category || '').toUpperCase();
  if (!cat || cat === 'ALL') return null;
  if (cat === 'SUPPORT') return `UPPER(${column}) LIKE '%SUPPORT%'`;
  if (cat === 'POINTS') return `(UPPER(${column}) LIKE '%POINT%' OR UPPER(${column}) LIKE '%REFERRAL%')`;
  if (cat === 'VERIFICATION') {
    return `(UPPER(${column}) LIKE '%DOC_%' OR UPPER(${column}) LIKE '%BUSINESS_%' OR UPPER(${column}) LIKE '%APPLICATION%' OR UPPER(${column}) LIKE '%VERIF%')`;
  }
  if (cat === 'STOCK') {
    return `(UPPER(${column}) LIKE '%STOCK%' OR UPPER(${column}) LIKE '%LISTING%' OR UPPER(${column}) LIKE '%FOLLOWED_STORE%' OR UPPER(${column}) LIKE '%EXPIRING%')`;
  }
  if (cat === 'PICKUPS') {
    return `(UPPER(${column}) LIKE '%PICKUP%' AND UPPER(${column}) NOT LIKE '%ORDER%' OR UPPER(${column}) LIKE '%PICKUP_REMINDER%' OR UPPER(${column}) LIKE '%UPCOMING_PICKUP%' OR UPPER(${column}) = 'PICKUP_COMPLETED')`;
  }
  if (cat === 'ORDERS') {
    return `((UPPER(${column}) LIKE '%ORDER%' OR UPPER(${column}) LIKE '%RESERVATION%') AND UPPER(${column}) NOT LIKE '%SUPPORT%')`;
  }
  if (cat === 'SYSTEM') {
    return `(UPPER(${column}) NOT LIKE '%SUPPORT%' AND UPPER(${column}) NOT LIKE '%POINT%' AND UPPER(${column}) NOT LIKE '%REFERRAL%' AND UPPER(${column}) NOT LIKE '%DOC_%' AND UPPER(${column}) NOT LIKE '%BUSINESS_%' AND UPPER(${column}) NOT LIKE '%APPLICATION%' AND UPPER(${column}) NOT LIKE '%VERIF%' AND UPPER(${column}) NOT LIKE '%STOCK%' AND UPPER(${column}) NOT LIKE '%LISTING%' AND UPPER(${column}) NOT LIKE '%FOLLOWED_STORE%' AND UPPER(${column}) NOT LIKE '%EXPIRING%' AND UPPER(${column}) NOT LIKE '%PICKUP%' AND UPPER(${column}) NOT LIKE '%ORDER%' AND UPPER(${column}) NOT LIKE '%RESERVATION%')`;
  }
  return null;
}

export interface CreateNotificationInput {
  userId: string;
  role: 'CUSTOMER' | 'BUSINESS' | 'ADMIN';
  eventType: string;
  title: string;
  body: string;
  linkPath?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  dedupKey?: string | null;
  preferenceCategory?: NotificationPreferenceCategory;
  isDemo?: boolean;
}

export interface StreamedNotificationPayload {
  id: string;
  eventType: string;
  category: NotificationCategory;
  title: string;
  body: string;
  linkPath: string | null;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  readAt: string | null;
  isArchived: boolean;
  createdAt: string;
}

const notificationBus = new EventEmitter();
notificationBus.setMaxListeners(500);

export function subscribeUserNotificationEvents(
  userId: string,
  listener: (payload: StreamedNotificationPayload) => void,
): () => void {
  const channel = `user:${userId}`;
  notificationBus.on(channel, listener);
  return () => {
    notificationBus.off(channel, listener);
  };
}

/**
 * Persists an in-app notification AFTER the triggering transaction has committed
 * and emits an instant SSE notification event for connected clients.
 */
export async function dispatchNotification(input: CreateNotificationInput): Promise<void> {
  const isDemo = Boolean(input.isDemo);
  try {
    if (input.preferenceCategory) {
      const col = CATEGORY_COLUMN_MAP[input.preferenceCategory];
      const prefRes = await queryDb<{enabled: boolean}>(
        `SELECT ${col} AS enabled FROM notification_preferences WHERE user_id = $1 LIMIT 1`,
        [input.userId],
      );
      if (prefRes.rows.length > 0 && prefRes.rows[0].enabled === false) {
        return;
      }
    }

    const ins = await queryDb<{
      id: string;
      event_type: string;
      title: string;
      body: string;
      link_path: string | null;
      entity_type: string | null;
      entity_id: string | null;
      is_read: boolean;
      read_at: string | null;
      is_archived: boolean;
      created_at: string;
    }>(
      `INSERT INTO notifications (
         user_id, role, event_type, title, body, link_path, entity_type, entity_id, dedup_key, is_demo
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (user_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
       RETURNING id, event_type, title, body, link_path, entity_type, entity_id,
                 is_read, read_at, is_archived, created_at`,
      [
        input.userId,
        input.role,
        input.eventType,
        input.title.slice(0, 200),
        input.body.slice(0, 800),
        input.linkPath ?? null,
        input.entityType ?? null,
        input.entityId ?? null,
        input.dedupKey ?? null,
        isDemo,
      ],
    );

    const row = ins.rows[0];
    if (row && !isDemo) {
      notificationBus.emit(`user:${input.userId}`, {
        id: row.id,
        eventType: row.event_type,
        category: mapNotificationCategory(row.event_type),
        title: row.title,
        body: row.body,
        linkPath: row.link_path,
        entityType: row.entity_type,
        entityId: row.entity_id,
        isRead: row.is_read,
        readAt: row.read_at,
        isArchived: row.is_archived,
        createdAt: row.created_at,
      } satisfies StreamedNotificationPayload);
    }
  } catch (err) {
    console.warn(
      '[TAVLO Notification Warning]',
      err instanceof Error ? err.message : 'Unable to persist notification',
    );
  }
}

export async function dispatchAdminNotifications(
  input: Omit<CreateNotificationInput, 'userId' | 'role'>,
): Promise<void> {
  const isDemo = Boolean(input.isDemo);
  try {
    const admins = await queryDb<{id: string}>(
      `SELECT id
       FROM users
       WHERE role = 'ADMIN'
         AND is_active = TRUE
         AND COALESCE(is_demo, FALSE) = $1`,
      [isDemo],
    );
    await Promise.all(
      admins.rows.map((admin) =>
        dispatchNotification({
          ...input,
          userId: admin.id,
          role: 'ADMIN',
          isDemo,
        }),
      ),
    );
  } catch (err) {
    console.warn(
      '[TAVLO Admin Notification Warning]',
      err instanceof Error ? err.message : 'Unable to persist admin notifications',
    );
  }
}

export async function notifyFollowersOfNewListing(input: {
  businessId: string;
  businessName: string;
  listingId: string;
  listingTitle: string;
  surplusPriceCents: number;
  isDemo?: boolean;
}): Promise<void> {
  const isDemo = Boolean(input.isDemo);
  try {
    const followers = await queryDb<{user_id: string}>(
      `SELECT fb.user_id
       FROM followed_businesses fb
       JOIN users u ON u.id = fb.user_id
       WHERE fb.business_id = $1
         AND u.role = 'CUSTOMER'
         AND u.is_active = TRUE
         AND COALESCE(u.is_demo, FALSE) = $2
       LIMIT 300`,
      [input.businessId, isDemo],
    );

    if (followers.rows.length === 0) return;

    const priceInr = Math.round(input.surplusPriceCents / 100);
    await Promise.all(
      followers.rows.map((f) =>
        dispatchNotification({
          userId: f.user_id,
          role: 'CUSTOMER',
          eventType: 'FOLLOWED_STORE_DEAL',
          title: `New surplus pack at ${input.businessName}`,
          body: `${input.listingTitle} is now available for Rs.${priceInr}. Reserve before pickup closes.`,
          linkPath: `/food/${input.listingId}`,
          entityType: 'listing',
          entityId: input.listingId,
          dedupKey: `followed_deal_${input.listingId}`,
          preferenceCategory: 'stockAlerts',
          isDemo,
        }),
      ),
    );
  } catch (err) {
    console.warn(
      '[TAVLO Follower Notification Warning]',
      err instanceof Error ? err.message : 'Unable to notify store followers',
    );
  }
}

const reminderSyncTimestamps = new Map<string, number>();
const REMINDER_SYNC_COOLDOWN_MS = 30_000;

/**
 * Generates deduplicated operational alerts (pickup reminders, upcoming business pickups,
 * expiring surplus listings, low stock alerts) based on real database windows.
 */
export async function syncOperationalNotificationReminders(input: {
  userId: string;
  role: 'CUSTOMER' | 'BUSINESS' | 'ADMIN';
  isDemo?: boolean;
}): Promise<void> {
  const isDemo = Boolean(input.isDemo);
  const cacheKey = `${input.userId}:${isDemo ? '1' : '0'}`;
  const now = Date.now();
  const prev = reminderSyncTimestamps.get(cacheKey) || 0;
  if (now - prev < REMINDER_SYNC_COOLDOWN_MS) {
    return;
  }
  reminderSyncTimestamps.set(cacheKey, now);

  try {
    if (input.role === 'CUSTOMER') {
      const closingOrders = await queryDb<{
        id: string;
        order_number: string;
        business_name: string;
        display_name: string | null;
        pickup_end_at: string;
      }>(
        `SELECT o.id, o.order_number, b.business_name, b.display_name, o.pickup_end_at
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.customer_user_id = $1
           AND COALESCE(o.is_demo, FALSE) = $2
           AND COALESCE(b.is_demo, FALSE) = $2
           AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           AND o.pickup_end_at > NOW()
           AND o.pickup_end_at <= NOW() + INTERVAL '90 minutes'
         ORDER BY o.pickup_end_at ASC
         LIMIT 5`,
        [input.userId, isDemo],
      );

      for (const ord of closingOrders.rows) {
        const storeName = ord.display_name || ord.business_name;
        const mins = Math.max(1, Math.round((new Date(ord.pickup_end_at).getTime() - now) / 60000));
        await dispatchNotification({
          userId: input.userId,
          role: 'CUSTOMER',
          eventType: 'PICKUP_REMINDER',
          title: `Pickup window closing soon (${ord.order_number})`,
          body: `Collect your surplus order from ${storeName} within ${mins} minute${mins === 1 ? '' : 's'}.`,
          linkPath: `/customer/orders/${ord.id}`,
          entityType: 'order',
          entityId: ord.id,
          dedupKey: `pickup_rem_cust_${ord.id}`,
          preferenceCategory: 'pickupReminders',
          isDemo,
        });
      }
      return;
    }

    if (input.role === 'BUSINESS') {
      const [upcomingOrders, expiringListings] = await Promise.all([
        queryDb<{
          id: string;
          order_number: string;
          customer_name: string;
          pickup_start_at: string;
        }>(
          `SELECT o.id, o.order_number, u.full_name AS customer_name, o.pickup_start_at
           FROM orders o
           JOIN businesses b ON b.id = o.business_id
           JOIN users u ON u.id = o.customer_user_id
           WHERE b.owner_user_id = $1
             AND COALESCE(b.is_demo, FALSE) = $2
             AND COALESCE(o.is_demo, FALSE) = $2
             AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
             AND o.pickup_end_at > NOW()
             AND o.pickup_start_at <= NOW() + INTERVAL '60 minutes'
           ORDER BY o.pickup_start_at ASC
           LIMIT 5`,
          [input.userId, isDemo],
        ),
        queryDb<{
          id: string;
          title: string;
          remaining_quantity: number;
          pickup_end_at: string;
        }>(
          `SELECT fl.id, fl.title, fl.remaining_quantity, fl.pickup_end_at
           FROM food_listings fl
           JOIN businesses b ON b.id = fl.business_id
           WHERE b.owner_user_id = $1
             AND COALESCE(b.is_demo, FALSE) = $2
             AND COALESCE(fl.is_demo, FALSE) = $2
             AND fl.status = 'ACTIVE'
             AND fl.remaining_quantity > 0
             AND fl.pickup_end_at > NOW()
             AND (fl.pickup_end_at <= NOW() + INTERVAL '90 minutes' OR fl.remaining_quantity <= 2)
           ORDER BY fl.pickup_end_at ASC
           LIMIT 6`,
          [input.userId, isDemo],
        ),
      ]);

      for (const ord of upcomingOrders.rows) {
        await dispatchNotification({
          userId: input.userId,
          role: 'BUSINESS',
          eventType: 'UPCOMING_PICKUP',
          title: `Upcoming pickup: ${ord.order_number}`,
          body: `${ord.customer_name} has an upcoming surplus pickup window. Prepare the pack and verify their 6-digit code at handover.`,
          linkPath: `/business/pickups`,
          entityType: 'order',
          entityId: ord.id,
          dedupKey: `upcoming_pickup_biz_${ord.id}`,
          preferenceCategory: 'pickupReminders',
          isDemo,
        });
      }

      for (const lst of expiringListings.rows) {
        const minsLeft = Math.round((new Date(lst.pickup_end_at).getTime() - now) / 60000);
        if (minsLeft > 0 && minsLeft <= 90) {
          await dispatchNotification({
            userId: input.userId,
            role: 'BUSINESS',
            eventType: 'LISTING_EXPIRING',
            title: `Listing pickup window ending soon`,
            body: `${lst.title} (${lst.remaining_quantity} left) closes in ${minsLeft} min.`,
            linkPath: `/business/listings/${lst.id}/edit`,
            entityType: 'listing',
            entityId: lst.id,
            dedupKey: `listing_expiring_${lst.id}`,
            preferenceCategory: 'stockAlerts',
            isDemo,
          });
        } else if (lst.remaining_quantity <= 2) {
          await dispatchNotification({
            userId: input.userId,
            role: 'BUSINESS',
            eventType: 'LOW_STOCK',
            title: `Low stock alert: ${lst.title}`,
            body: `Only ${lst.remaining_quantity} pack${lst.remaining_quantity === 1 ? '' : 's'} remaining before sell-out.`,
            linkPath: `/business/inventory`,
            entityType: 'listing',
            entityId: lst.id,
            dedupKey: `low_stock_sync_${lst.id}_${lst.remaining_quantity}`,
            preferenceCategory: 'stockAlerts',
            isDemo,
          });
        }
      }
    }
  } catch (err) {
    console.warn(
      '[TAVLO Reminder Sync Warning]',
      err instanceof Error ? err.message : 'Unable to synchronize reminder notifications',
    );
  }
}

