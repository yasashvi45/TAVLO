import type {NextFunction, Response} from 'express';
import {queryDb} from '../config/db.ts';
import {envConfig} from '../config/env.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {
  getEventTypesForCategorySqlClause,
  mapNotificationCategory,
  subscribeUserNotificationEvents,
  syncOperationalNotificationReminders,
} from '../services/notificationService.ts';
import {isValidUuid, parsePositiveInt} from '../utils/validation.ts';

async function fetchLiveUnreadCount(userId: string): Promise<number> {
  const resCount = await queryDb<{unread: string}>(
    `SELECT COUNT(*) AS unread
     FROM notifications
     WHERE user_id = $1
       AND COALESCE(is_demo, FALSE) = FALSE
       AND is_archived = FALSE
       AND is_read = FALSE`,
    [userId],
  );
  return Number(resCount.rows[0]?.unread || 0);
}

export async function streamNotifications(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.user!.id;
    const isProbe = req.query.check === '1';

    if (envConfig.isServerless || isProbe) {
      const unreadCount = await fetchLiveUnreadCount(userId);
      res.status(200).json({
        streamingSupported: !envConfig.isServerless,
        mode: envConfig.isServerless ? 'polling' : 'sse',
        unreadCount,
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const unreadCount = await fetchLiveUnreadCount(userId);
    res.write(`event: ready\ndata: ${JSON.stringify({unreadCount})}\n\n`);

    const unsubscribe = subscribeUserNotificationEvents(userId, (notification) => {
      try {
        res.write(`event: notification\ndata: ${JSON.stringify({notification})}\n\n`);
      } catch {
        // Ignore broken pipe; close event cleans up listener
      }
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        clearInterval(heartbeat);
        unsubscribe();
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  } catch (err) {
    next(err);
  }
}

export async function listNotifications(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.user!.id;
    const role = req.user!.role;
    await syncOperationalNotificationReminders({userId, role, isDemo: false});

    const filter = typeof req.query.filter === 'string' ? req.query.filter.toUpperCase() : 'ALL';
    const category = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : 'ALL';
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ['user_id = $1', 'COALESCE(is_demo, FALSE) = FALSE'];
    const params: unknown[] = [userId];

    if (filter === 'UNREAD') {
      conditions.push('is_archived = FALSE AND is_read = FALSE');
    } else if (filter === 'READ') {
      conditions.push('is_archived = FALSE AND is_read = TRUE');
    } else if (filter === 'ARCHIVED') {
      conditions.push('is_archived = TRUE');
    } else {
      conditions.push('is_archived = FALSE');
    }

    const catSql = getEventTypesForCategorySqlClause(category);
    if (catSql) {
      conditions.push(catSql);
    }

    const whereClause = conditions.join(' AND ');

    const [countRes, unreadCount, listRes, announcementsRes] = await Promise.all([
      queryDb<{total: string}>(
        `SELECT COUNT(*) AS total FROM notifications WHERE ${whereClause}`,
        params,
      ),
      fetchLiveUnreadCount(userId),
      queryDb<{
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
        `SELECT id, event_type, title, body, link_path, entity_type, entity_id,
                is_read, read_at, is_archived, created_at
         FROM notifications
         WHERE ${whereClause}
         ORDER BY created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      ),
      queryDb<{
        id: string;
        title: string;
        body: string;
        target_role: string;
        target_city: string | null;
        target_area: string | null;
        created_at: string;
      }>(
        `SELECT id, title, body, target_role, target_city, target_area, created_at
         FROM platform_announcements
         WHERE COALESCE(is_demo, FALSE) = FALSE
           AND (target_role = 'ALL' OR target_role = $1)
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY created_at DESC
         LIMIT 5`,
        [role],
      ),
    ]);

    const total = Number(countRes.rows[0]?.total || 0);

    res.status(200).json({
      items: listRes.rows.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        category: mapNotificationCategory(r.event_type),
        title: r.title,
        body: r.body,
        linkPath: r.link_path,
        entityType: r.entity_type,
        entityId: r.entity_id,
        isRead: r.is_read,
        readAt: r.read_at,
        isArchived: r.is_archived,
        createdAt: r.created_at,
      })),
      unreadCount,
      announcements: announcementsRes.rows.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        targetRole: a.target_role,
        targetCity: a.target_city,
        targetArea: a.target_area,
        createdAt: a.created_at,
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

export async function getUnreadNotificationCount(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await syncOperationalNotificationReminders({
      userId: req.user!.id,
      role: req.user!.role,
      isDemo: false,
    });
    const unreadCount = await fetchLiveUnreadCount(req.user!.id);
    res.status(200).json({unreadCount});
  } catch (err) {
    next(err);
  }
}

export async function markNotificationRead(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid notification ID.', 'INVALID_ID');
    }

    const updated = await queryDb<{id: string; is_read: boolean; read_at: string | null}>(
      `UPDATE notifications
       SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, is_read, read_at`,
      [id, req.user!.id],
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, 'Notification not found.', 'NOTIFICATION_NOT_FOUND');
    }
    const unreadCount = await fetchLiveUnreadCount(req.user!.id);
    res.status(200).json({
      notification: {
        id: updated.rows[0].id,
        isRead: updated.rows[0].is_read,
        readAt: updated.rows[0].read_at,
      },
      unreadCount,
    });
  } catch (err) {
    next(err);
  }
}

export async function markAllNotificationsRead(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const updated = await queryDb(
      `UPDATE notifications
       SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND is_read = FALSE`,
      [req.user!.id],
    );
    const unreadCount = await fetchLiveUnreadCount(req.user!.id);
    res.status(200).json({updatedCount: updated.rowCount || 0, unreadCount});
  } catch (err) {
    next(err);
  }
}

export async function archiveNotification(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid notification ID.', 'INVALID_ID');
    }
    const updated = await queryDb<{id: string; is_archived: boolean}>(
      `UPDATE notifications
       SET is_archived = TRUE, is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, is_archived`,
      [id, req.user!.id],
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, 'Notification not found.', 'NOTIFICATION_NOT_FOUND');
    }
    const unreadCount = await fetchLiveUnreadCount(req.user!.id);
    res.status(200).json({
      notification: {id: updated.rows[0].id, isArchived: updated.rows[0].is_archived},
      unreadCount,
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteNotification(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, 'Invalid notification ID.', 'INVALID_ID');
    }
    const deleted = await queryDb(
      `DELETE FROM notifications WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = FALSE`,
      [id, req.user!.id],
    );
    if ((deleted.rowCount || 0) === 0) {
      throw new ApiError(404, 'Notification not found.', 'NOTIFICATION_NOT_FOUND');
    }
    const unreadCount = await fetchLiveUnreadCount(req.user!.id);
    res.status(200).json({deleted: true, id, unreadCount});
  } catch (err) {
    next(err);
  }
}

export async function getNotificationPreferences(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const prefRes = await queryDb<{
      order_updates: boolean;
      pickup_reminders: boolean;
      approval_updates: boolean;
      stock_alerts: boolean;
      announcements: boolean;
    }>(
      `SELECT order_updates, pickup_reminders, approval_updates, stock_alerts, announcements
       FROM notification_preferences
       WHERE user_id = $1
       LIMIT 1`,
      [req.user!.id],
    );

    const row = prefRes.rows[0];
    res.status(200).json({
      preferences: {
        orderUpdates: row?.order_updates ?? true,
        pickupReminders: row?.pickup_reminders ?? true,
        approvalUpdates: row?.approval_updates ?? true,
        stockAlerts: row?.stock_alerts ?? true,
        announcements: row?.announcements ?? true,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateNotificationPreferences(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const b = req.body || {};
    const orderUpdates = b.orderUpdates !== false;
    const pickupReminders = b.pickupReminders !== false;
    const approvalUpdates = b.approvalUpdates !== false;
    const stockAlerts = b.stockAlerts !== false;
    const announcements = b.announcements !== false;

    await queryDb(
      `INSERT INTO notification_preferences (
         user_id, order_updates, pickup_reminders, approval_updates, stock_alerts, announcements
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE
         SET order_updates = EXCLUDED.order_updates,
             pickup_reminders = EXCLUDED.pickup_reminders,
             approval_updates = EXCLUDED.approval_updates,
             stock_alerts = EXCLUDED.stock_alerts,
             announcements = EXCLUDED.announcements`,
      [req.user!.id, orderUpdates, pickupReminders, approvalUpdates, stockAlerts, announcements],
    );

    res.status(200).json({
      preferences: {
        orderUpdates,
        pickupReminders,
        approvalUpdates,
        stockAlerts,
        announcements,
      },
    });
  } catch (err) {
    next(err);
  }
}
