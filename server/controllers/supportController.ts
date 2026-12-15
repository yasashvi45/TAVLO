import crypto from 'crypto';
import type {NextFunction, Response} from 'express';
import {queryDb, withTransaction} from '../config/db.ts';
import type {AuthenticatedRequest} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {
  resolvePrivateSupportAttachmentPath,
  sanitizeOriginalFilename,
  storePrivateSupportAttachment,
} from '../services/documentStorage.ts';
import {dispatchAdminNotifications, dispatchNotification} from '../services/notificationService.ts';
import {
  isNonEmptyString,
  isValidUuid,
  optionalTrimmedString,
  parsePositiveInt,
} from '../utils/validation.ts';
import {
  SUPPORT_CATEGORIES,
  SUPPORT_PRIORITIES,
  SUPPORT_STATUSES,
  USER_ROLES,
} from '../../shared/constants.js';

function generateTicketNumber(): string {
  const stamp = Date.now().toString(36).toUpperCase().slice(-4);
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `SUP-${stamp}${rand}`;
}

export async function listSupportTickets(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const priorityParam = typeof req.query.priority === 'string' ? req.query.priority.toUpperCase() : 'ALL';
    const roleParam = typeof req.query.role === 'string' ? req.query.role.toUpperCase() : 'ALL';
    const cityParam = optionalTrimmedString(req.query.city, 120);
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1000);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;

    const conditions: string[] = ['COALESCE(st.is_demo, FALSE) = FALSE', 'COALESCE(u.is_demo, FALSE) = FALSE'];
    const params: unknown[] = [];

    if (user.role !== USER_ROLES.ADMIN) {
      params.push(user.id);
      conditions.push(`st.creator_user_id = $${params.length}`);
    } else if (roleParam === 'CUSTOMER' || roleParam === 'BUSINESS') {
      params.push(roleParam);
      conditions.push(`st.creator_role = $${params.length}`);
    }

    if (SUPPORT_STATUSES.includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`st.status = $${params.length}`);
    } else if (statusParam === 'ACTIVE_QUEUE') {
      conditions.push(`st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER')`);
    }

    if (SUPPORT_PRIORITIES.includes(priorityParam)) {
      params.push(priorityParam);
      conditions.push(`st.priority = $${params.length}`);
    }

    if (cityParam && cityParam !== 'All') {
      params.push(cityParam);
      conditions.push(`LOWER(COALESCE(st.city, '')) = LOWER($${params.length})`);
    }

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(st.ticket_number ILIKE $${idx} OR st.subject ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(b.business_name, '') ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [countRes, summaryRes, rowsRes] = await Promise.all([
      queryDb<{total: string}>(
        `SELECT COUNT(*) AS total
         FROM support_tickets st
         JOIN users u ON u.id = st.creator_user_id
         LEFT JOIN businesses b ON b.id = st.business_id
         ${whereClause}`,
        params,
      ),
      user.role === USER_ROLES.ADMIN
        ? queryDb<{
            open_count: string;
            in_progress_count: string;
            waiting_count: string;
            resolved_count: string;
            urgent_count: string;
          }>(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'OPEN') AS open_count,
               COUNT(*) FILTER (WHERE status = 'IN_PROGRESS') AS in_progress_count,
               COUNT(*) FILTER (WHERE status = 'WAITING_ON_USER') AS waiting_count,
               COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) AS resolved_count,
               COUNT(*) FILTER (WHERE priority IN ('HIGH', 'URGENT') AND status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER')) AS urgent_count
             FROM support_tickets
             WHERE COALESCE(is_demo, FALSE) = FALSE`,
          )
        : queryDb<{
            open_count: string;
            in_progress_count: string;
            waiting_count: string;
            resolved_count: string;
            urgent_count: string;
          }>(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'OPEN') AS open_count,
               COUNT(*) FILTER (WHERE status = 'IN_PROGRESS') AS in_progress_count,
               COUNT(*) FILTER (WHERE status = 'WAITING_ON_USER') AS waiting_count,
               COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) AS resolved_count,
               0 AS urgent_count
             FROM support_tickets
             WHERE creator_user_id = $1`,
            [user.id],
          ),
      queryDb<{
        id: string;
        ticket_number: string;
        creator_user_id: string;
        creator_role: string;
        creator_name: string;
        creator_email: string;
        business_id: string | null;
        business_name: string | null;
        order_id: string | null;
        order_number: string | null;
        city: string | null;
        category: string;
        priority: string;
        subject: string;
        status: string;
        assigned_admin_id: string | null;
        assigned_admin_name: string | null;
        last_reply_at: string;
        resolved_at: string | null;
        created_at: string;
        message_count: string;
        attachment_count: string;
      }>(
        `SELECT
           st.id,
           st.ticket_number,
           st.creator_user_id,
           st.creator_role,
           u.full_name AS creator_name,
           u.email AS creator_email,
           st.business_id,
           COALESCE(b.display_name, b.business_name) AS business_name,
           st.order_id,
           o.order_number,
           st.city,
           st.category,
           st.priority,
           st.subject,
           st.status,
           st.assigned_admin_id,
           adm.full_name AS assigned_admin_name,
           st.last_reply_at,
           st.resolved_at,
           st.created_at,
           (SELECT COUNT(*) FROM support_ticket_messages stm
            WHERE stm.ticket_id = st.id AND ($1 = TRUE OR stm.is_internal_note = FALSE)) AS message_count,
           (SELECT COUNT(*) FROM support_ticket_attachments sta WHERE sta.ticket_id = st.id) AS attachment_count
         FROM support_tickets st
         JOIN users u ON u.id = st.creator_user_id
         LEFT JOIN businesses b ON b.id = st.business_id
         LEFT JOIN orders o ON o.id = st.order_id
         LEFT JOIN users adm ON adm.id = st.assigned_admin_id
         ${whereClause}
         ORDER BY
           CASE WHEN st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER') THEN 0 ELSE 1 END,
           CASE st.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
           st.last_reply_at DESC
         LIMIT $${params.length + 2} OFFSET $${params.length + 3}`,
        [user.role === USER_ROLES.ADMIN, ...params, limit, offset],
      ),
    ]);

    const total = Number(countRes.rows[0]?.total || 0);
    const sum = summaryRes.rows[0];

    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        ticketNumber: r.ticket_number,
        creatorUserId: r.creator_user_id,
        creatorRole: r.creator_role,
        creatorName: r.creator_name,
        creatorEmail: r.creator_email,
        businessId: r.business_id,
        businessName: r.business_name,
        orderId: r.order_id,
        orderNumber: r.order_number,
        city: r.city,
        category: r.category,
        priority: r.priority,
        subject: r.subject,
        status: r.status,
        assignedAdminId: r.assigned_admin_id,
        assignedAdminName: r.assigned_admin_name,
        lastReplyAt: r.last_reply_at,
        resolvedAt: r.resolved_at,
        createdAt: r.created_at,
        messageCount: Number(r.message_count || 0),
        attachmentCount: Number(r.attachment_count || 0),
      })),
      summary: {
        open: Number(sum?.open_count || 0),
        inProgress: Number(sum?.in_progress_count || 0),
        waitingOnUser: Number(sum?.waiting_count || 0),
        resolved: Number(sum?.resolved_count || 0),
        urgentOpen: Number(sum?.urgent_count || 0),
      },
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

export async function createSupportTicket(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    if (user.role !== USER_ROLES.CUSTOMER && user.role !== USER_ROLES.BUSINESS) {
      throw new ApiError(403, 'Only customer or business accounts can open support tickets.', 'FORBIDDEN');
    }

    const body = req.body || {};
    const subject = optionalTrimmedString(body.subject, 180);
    const message = optionalTrimmedString(body.message, 4000);
    const category =
      typeof body.category === 'string' && SUPPORT_CATEGORIES.includes(body.category.toUpperCase())
        ? body.category.toUpperCase()
        : 'GENERAL';
    const priority =
      typeof body.priority === 'string' && SUPPORT_PRIORITIES.includes(body.priority.toUpperCase())
        ? body.priority.toUpperCase()
        : 'MEDIUM';
    const orderId = optionalTrimmedString(body.orderId, 60);
    const cityInput = optionalTrimmedString(body.city, 120);
    const attachmentDataUrl = typeof body.attachmentDataUrl === 'string' ? body.attachmentDataUrl : null;
    const attachmentFilename = optionalTrimmedString(body.attachmentFilename, 120) || 'attachment';

    if (!isNonEmptyString(subject, 180) || subject.length < 3) {
      throw new ApiError(400, 'Please enter a subject of at least 3 characters.', 'INVALID_SUBJECT');
    }
    if (!isNonEmptyString(message, 4000) || message.length < 5) {
      throw new ApiError(400, 'Please enter details of at least 5 characters.', 'INVALID_MESSAGE');
    }
    if (orderId && !isValidUuid(orderId)) {
      throw new ApiError(400, 'Invalid order reference ID.', 'INVALID_ORDER_ID');
    }

    const created = await withTransaction(async (client) => {
      let businessId: string | null = null;
      let resolvedCity = cityInput;

      if (user.role === USER_ROLES.BUSINESS) {
        const bizRes = await client.query<{id: string; city: string}>(
          `SELECT id, city FROM businesses WHERE owner_user_id = $1 LIMIT 1`,
          [user.id],
        );
        businessId = bizRes.rows[0]?.id || null;
        if (!resolvedCity && bizRes.rows[0]?.city) {
          resolvedCity = bizRes.rows[0].city;
        }
      } else {
        const profRes = await client.query<{city: string | null}>(
          `SELECT city FROM customer_profiles WHERE user_id = $1 LIMIT 1`,
          [user.id],
        );
        if (!resolvedCity && profRes.rows[0]?.city) {
          resolvedCity = profRes.rows[0].city;
        }
      }

      if (orderId) {
        const ordRes = await client.query<{id: string; business_id: string; customer_user_id: string}>(
          `SELECT id, business_id, customer_user_id FROM orders WHERE id = $1 LIMIT 1`,
          [orderId],
        );
        if (ordRes.rows.length === 0) {
          throw new ApiError(404, 'Referenced order not found.', 'ORDER_NOT_FOUND');
        }
        const ord = ordRes.rows[0];
        if (user.role === USER_ROLES.CUSTOMER && ord.customer_user_id !== user.id) {
          throw new ApiError(403, 'You can only link your own orders.', 'FORBIDDEN');
        }
        if (user.role === USER_ROLES.BUSINESS && businessId && ord.business_id !== businessId) {
          throw new ApiError(403, 'You can only link orders belonging to your business.', 'FORBIDDEN');
        }
        if (!businessId) businessId = ord.business_id;
      }

      const ticketNumber = generateTicketNumber();
      const ticketRes = await client.query<{
        id: string;
        ticket_number: string;
        status: string;
        created_at: string;
      }>(
        `INSERT INTO support_tickets (
           ticket_number, creator_user_id, creator_role, business_id, order_id,
           city, category, priority, subject, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'OPEN')
         RETURNING id, ticket_number, status, created_at`,
        [
          ticketNumber,
          user.id,
          user.role,
          businessId,
          orderId,
          resolvedCity || 'Rajahmundry',
          category,
          priority,
          subject,
        ],
      );
      const ticket = ticketRes.rows[0];

      const msgRes = await client.query<{id: string}>(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, $3, $4, FALSE)
         RETURNING id`,
        [ticket.id, user.id, user.role, message],
      );

      if (attachmentDataUrl) {
        const stored = storePrivateSupportAttachment({
          ticketId: ticket.id,
          dataUrl: attachmentDataUrl,
          originalFilename: attachmentFilename,
        });
        await client.query(
          `INSERT INTO support_ticket_attachments (
             ticket_id, message_id, uploaded_by_user_id, storage_key,
             original_filename, mime_type, file_size_bytes
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            ticket.id,
            msgRes.rows[0].id,
            user.id,
            stored.storageKey,
            stored.originalFilename,
            stored.mimeType,
            stored.fileSizeBytes,
          ],
        );
      }

      return ticket;
    });

    await dispatchAdminNotifications({
      eventType: 'SUPPORT_TICKET_OPENED',
      title: `New support ticket ${created.ticket_number}`,
      body: `${user.fullName} (${user.role.toLowerCase()}): ${subject}`,
      linkPath: '/admin/support',
      entityType: 'support_ticket',
      entityId: created.id,
      dedupKey: `support_new_${created.id}`,
    });

    res.status(201).json({
      ticket: {
        id: created.id,
        ticketNumber: created.ticket_number,
        status: created.status,
        subject,
        category,
        priority,
        createdAt: created.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getSupportTicketDetail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) {
      throw new ApiError(400, 'Invalid ticket ID.', 'INVALID_ID');
    }

    const ticketRes = await queryDb<{
      id: string;
      ticket_number: string;
      creator_user_id: string;
      creator_role: string;
      creator_name: string;
      creator_email: string;
      business_id: string | null;
      business_name: string | null;
      order_id: string | null;
      order_number: string | null;
      city: string | null;
      category: string;
      priority: string;
      subject: string;
      status: string;
      assigned_admin_id: string | null;
      assigned_admin_name: string | null;
      last_reply_at: string;
      resolved_at: string | null;
      created_at: string;
    }>(
      `SELECT
         st.*,
         u.full_name AS creator_name,
         u.email AS creator_email,
         COALESCE(b.display_name, b.business_name) AS business_name,
         o.order_number,
         adm.full_name AS assigned_admin_name
       FROM support_tickets st
       JOIN users u ON u.id = st.creator_user_id
       LEFT JOIN businesses b ON b.id = st.business_id
       LEFT JOIN orders o ON o.id = st.order_id
       LEFT JOIN users adm ON adm.id = st.assigned_admin_id
       WHERE st.id = $1
       LIMIT 1`,
      [ticketId],
    );

    if (ticketRes.rows.length === 0) {
      throw new ApiError(404, 'Support ticket not found.', 'TICKET_NOT_FOUND');
    }

    const t = ticketRes.rows[0];
    if (user.role !== USER_ROLES.ADMIN && t.creator_user_id !== user.id) {
      throw new ApiError(403, 'You do not have permission to view this support ticket.', 'FORBIDDEN');
    }

    const includeInternal = user.role === USER_ROLES.ADMIN;

    const [messagesRes, attachmentsRes] = await Promise.all([
      queryDb<{
        id: string;
        sender_user_id: string;
        sender_role: string;
        sender_name: string;
        message: string;
        is_internal_note: boolean;
        created_at: string;
      }>(
        `SELECT stm.id, stm.sender_user_id, stm.sender_role, u.full_name AS sender_name,
                stm.message, stm.is_internal_note, stm.created_at
         FROM support_ticket_messages stm
         JOIN users u ON u.id = stm.sender_user_id
         WHERE stm.ticket_id = $1
           AND ($2 = TRUE OR stm.is_internal_note = FALSE)
         ORDER BY stm.created_at ASC`,
        [ticketId, includeInternal],
      ),
      queryDb<{
        id: string;
        message_id: string | null;
        original_filename: string;
        mime_type: string;
        file_size_bytes: number;
        created_at: string;
      }>(
        `SELECT id, message_id, original_filename, mime_type, file_size_bytes, created_at
         FROM support_ticket_attachments
         WHERE ticket_id = $1
         ORDER BY created_at ASC`,
        [ticketId],
      ),
    ]);

    const attByMsg = new Map<
      string,
      Array<{id: string; originalFilename: string; mimeType: string; fileSizeBytes: number}>
    >();
    for (const a of attachmentsRes.rows) {
      if (!a.message_id) continue;
      const list = attByMsg.get(a.message_id) || [];
      list.push({
        id: a.id,
        originalFilename: a.original_filename,
        mimeType: a.mime_type,
        fileSizeBytes: a.file_size_bytes,
      });
      attByMsg.set(a.message_id, list);
    }

    res.status(200).json({
      ticket: {
        id: t.id,
        ticketNumber: t.ticket_number,
        creatorUserId: t.creator_user_id,
        creatorRole: t.creator_role,
        creatorName: t.creator_name,
        creatorEmail: t.creator_email,
        businessId: t.business_id,
        businessName: t.business_name,
        orderId: t.order_id,
        orderNumber: t.order_number,
        city: t.city,
        category: t.category,
        priority: t.priority,
        subject: t.subject,
        status: t.status,
        assignedAdminId: t.assigned_admin_id,
        assignedAdminName: t.assigned_admin_name,
        lastReplyAt: t.last_reply_at,
        resolvedAt: t.resolved_at,
        createdAt: t.created_at,
      },
      messages: messagesRes.rows.map((m) => ({
        id: m.id,
        senderUserId: m.sender_user_id,
        senderRole: m.sender_role,
        senderName: m.sender_name,
        message: m.message,
        isInternalNote: m.is_internal_note,
        createdAt: m.created_at,
        attachments: attByMsg.get(m.id) || [],
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function replyToSupportTicket(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) {
      throw new ApiError(400, 'Invalid ticket ID.', 'INVALID_ID');
    }

    const body = req.body || {};
    const message = optionalTrimmedString(body.message, 4000);
    const isInternalNote = user.role === USER_ROLES.ADMIN && Boolean(body.isInternalNote);
    const attachmentDataUrl = typeof body.attachmentDataUrl === 'string' ? body.attachmentDataUrl : null;
    const attachmentFilename = optionalTrimmedString(body.attachmentFilename, 120) || 'attachment';

    if (!isNonEmptyString(message, 4000)) {
      throw new ApiError(400, 'Reply message cannot be empty.', 'INVALID_MESSAGE');
    }

    const replyOutcome = await withTransaction(async (client) => {
      const tRes = await client.query<{
        id: string;
        ticket_number: string;
        creator_user_id: string;
        creator_role: 'CUSTOMER' | 'BUSINESS';
        status: string;
        subject: string;
      }>(
        `SELECT id, ticket_number, creator_user_id, creator_role, status, subject
         FROM support_tickets
         WHERE id = $1
         FOR UPDATE`,
        [ticketId],
      );
      if (tRes.rows.length === 0) {
        throw new ApiError(404, 'Support ticket not found.', 'TICKET_NOT_FOUND');
      }
      const ticket = tRes.rows[0];
      if (user.role !== USER_ROLES.ADMIN && ticket.creator_user_id !== user.id) {
        throw new ApiError(403, 'You do not have permission to reply to this ticket.', 'FORBIDDEN');
      }

      const msgRes = await client.query<{id: string; created_at: string}>(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, created_at`,
        [ticket.id, user.id, user.role, message, isInternalNote],
      );

      if (attachmentDataUrl && !isInternalNote) {
        const stored = storePrivateSupportAttachment({
          ticketId: ticket.id,
          dataUrl: attachmentDataUrl,
          originalFilename: attachmentFilename,
        });
        await client.query(
          `INSERT INTO support_ticket_attachments (
             ticket_id, message_id, uploaded_by_user_id, storage_key,
             original_filename, mime_type, file_size_bytes
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            ticket.id,
            msgRes.rows[0].id,
            user.id,
            stored.storageKey,
            stored.originalFilename,
            stored.mimeType,
            stored.fileSizeBytes,
          ],
        );
      }

      let nextStatus = ticket.status;
      if (!isInternalNote) {
        if (user.role === USER_ROLES.ADMIN) {
          nextStatus =
            typeof body.status === 'string' && SUPPORT_STATUSES.includes(body.status.toUpperCase())
              ? body.status.toUpperCase()
              : ticket.status === 'OPEN'
                ? 'IN_PROGRESS'
                : ticket.status;
        } else if (ticket.status === 'WAITING_ON_USER' || ticket.status === 'RESOLVED') {
          nextStatus = 'OPEN';
        }
      }

      await client.query(
        `UPDATE support_tickets
         SET status = $1,
             last_reply_at = NOW(),
             assigned_admin_id = CASE WHEN $2 = 'ADMIN' AND assigned_admin_id IS NULL THEN $3 ELSE assigned_admin_id END,
             resolved_at = CASE WHEN $1 IN ('RESOLVED', 'CLOSED') THEN COALESCE(resolved_at, NOW()) ELSE NULL END
         WHERE id = $4`,
        [nextStatus, user.role, user.id, ticket.id],
      );

      return {ticket, nextStatus, messageId: msgRes.rows[0].id, createdAt: msgRes.rows[0].created_at};
    });

    if (!isInternalNote) {
      if (user.role === USER_ROLES.ADMIN) {
        await dispatchNotification({
          userId: replyOutcome.ticket.creator_user_id,
          role: replyOutcome.ticket.creator_role,
          eventType: 'SUPPORT_TICKET_REPLY',
          title: `Support reply on ${replyOutcome.ticket.ticket_number}`,
          body: message.slice(0, 180),
          linkPath:
            replyOutcome.ticket.creator_role === 'BUSINESS'
              ? '/business/support'
              : '/customer/support',
          entityType: 'support_ticket',
          entityId: replyOutcome.ticket.id,
          dedupKey: `sup_reply_${replyOutcome.messageId}`,
        });
      } else {
        await dispatchAdminNotifications({
          eventType: 'SUPPORT_TICKET_USER_REPLY',
          title: `New reply on ${replyOutcome.ticket.ticket_number}`,
          body: `${user.fullName}: ${message.slice(0, 160)}`,
          linkPath: '/admin/support',
          entityType: 'support_ticket',
          entityId: replyOutcome.ticket.id,
          dedupKey: `sup_ureply_${replyOutcome.messageId}`,
        });
      }
    }

    res.status(201).json({
      message: {
        id: replyOutcome.messageId,
        createdAt: replyOutcome.createdAt,
        isInternalNote,
      },
      ticketStatus: replyOutcome.nextStatus,
    });
  } catch (err) {
    next(err);
  }
}

export async function updateSupportTicketStatus(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    if (user.role !== USER_ROLES.ADMIN) {
      throw new ApiError(403, 'Only administrators can modify ticket workflow status or priority.', 'FORBIDDEN');
    }

    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) {
      throw new ApiError(400, 'Invalid ticket ID.', 'INVALID_ID');
    }

    const body = req.body || {};
    const status =
      typeof body.status === 'string' && SUPPORT_STATUSES.includes(body.status.toUpperCase())
        ? body.status.toUpperCase()
        : null;
    const priority =
      typeof body.priority === 'string' && SUPPORT_PRIORITIES.includes(body.priority.toUpperCase())
        ? body.priority.toUpperCase()
        : null;
    const assignToMe = Boolean(body.assignToMe);

    const upd = await queryDb<{
      id: string;
      ticket_number: string;
      creator_user_id: string;
      creator_role: 'CUSTOMER' | 'BUSINESS';
      status: string;
      priority: string;
      assigned_admin_id: string | null;
      resolved_at: string | null;
    }>(
      `UPDATE support_tickets
       SET status = COALESCE($1, status),
           priority = COALESCE($2, priority),
           assigned_admin_id = CASE WHEN $3 THEN $4 ELSE assigned_admin_id END,
           resolved_at = CASE
             WHEN COALESCE($1, status) IN ('RESOLVED', 'CLOSED') THEN COALESCE(resolved_at, NOW())
             ELSE NULL
           END
       WHERE id = $5
       RETURNING id, ticket_number, creator_user_id, creator_role, status, priority, assigned_admin_id, resolved_at`,
      [status, priority, assignToMe, user.id, ticketId],
    );

    if (upd.rows.length === 0) {
      throw new ApiError(404, 'Support ticket not found.', 'TICKET_NOT_FOUND');
    }
    const row = upd.rows[0];

    if (status) {
      await dispatchNotification({
        userId: row.creator_user_id,
        role: row.creator_role,
        eventType: 'SUPPORT_TICKET_STATUS',
        title: `Ticket ${row.ticket_number} is now ${row.status.replace(/_/g, ' ')}`,
        body: `Your support request status was updated by TAVLO Support.`,
        linkPath: row.creator_role === 'BUSINESS' ? '/business/support' : '/customer/support',
        entityType: 'support_ticket',
        entityId: row.id,
        dedupKey: `sup_status_${row.id}_${row.status}_${Date.now()}`,
      });
    }

    res.status(200).json({
      ticket: {
        id: row.id,
        status: row.status,
        priority: row.priority,
        assignedAdminId: row.assigned_admin_id,
        resolvedAt: row.resolved_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function streamSupportAttachment(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    const attId = req.params.id;
    if (!isValidUuid(attId)) {
      throw new ApiError(400, 'Invalid attachment ID.', 'INVALID_ID');
    }

    const attRes = await queryDb<{
      storage_key: string;
      original_filename: string;
      mime_type: string;
      creator_user_id: string;
    }>(
      `SELECT sta.storage_key, sta.original_filename, sta.mime_type, st.creator_user_id
       FROM support_ticket_attachments sta
       JOIN support_tickets st ON st.id = sta.ticket_id
       WHERE sta.id = $1
       LIMIT 1`,
      [attId],
    );

    if (attRes.rows.length === 0) {
      throw new ApiError(404, 'Attachment not found.', 'ATTACHMENT_NOT_FOUND');
    }
    const att = attRes.rows[0];
    if (user.role !== USER_ROLES.ADMIN && att.creator_user_id !== user.id) {
      throw new ApiError(403, 'You do not have permission to access this attachment.', 'FORBIDDEN');
    }

    const filePath = resolvePrivateSupportAttachmentPath(att.storage_key);
    res.setHeader('Content-Type', att.mime_type);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${sanitizeOriginalFilename(att.original_filename)}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath);
  } catch (err) {
    next(err);
  }
}
