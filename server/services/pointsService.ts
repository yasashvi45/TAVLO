import crypto from 'crypto';
import type {PoolClient} from 'pg';
import {queryDb, withTransaction} from '../config/db.ts';
import {ApiError} from '../middleware/errorHandler.ts';

export interface PointsConfig {
  id: string;
  pointsPerCompletedOrder: number;
  pointsPer100Inr: number;
  referralBonusPoints: number;
  minOrderCentsForPoints: number;
  updatedAt: string;
}

export async function getActivePointsConfig(client?: PoolClient): Promise<PointsConfig> {
  const exec = client
    ? (sql: string, params?: unknown[]) => client.query(sql, params)
    : (sql: string, params?: unknown[]) => queryDb(sql, params);

  const res = await exec(
    `SELECT id, points_per_completed_order, points_per_100_inr, referral_bonus_points,
            min_order_cents_for_points, updated_at
     FROM points_config
     WHERE is_active = TRUE
     ORDER BY updated_at DESC
     LIMIT 1`,
  );

  const row = res.rows[0] as
    | {
        id: string;
        points_per_completed_order: number;
        points_per_100_inr: number;
        referral_bonus_points: number;
        min_order_cents_for_points: number;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    return {
      id: 'default',
      pointsPerCompletedOrder: 15,
      pointsPer100Inr: 10,
      referralBonusPoints: 50,
      minOrderCentsForPoints: 5000,
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    id: row.id,
    pointsPerCompletedOrder: Number(row.points_per_completed_order),
    pointsPer100Inr: Number(row.points_per_100_inr),
    referralBonusPoints: Number(row.referral_bonus_points),
    minOrderCentsForPoints: Number(row.min_order_cents_for_points),
    updatedAt: row.updated_at,
  };
}

export async function ensureUserReferralCode(userId: string, client?: PoolClient): Promise<string> {
  const exec = client
    ? (sql: string, params?: unknown[]) => client.query(sql, params)
    : (sql: string, params?: unknown[]) => queryDb(sql, params);

  const existing = await exec(`SELECT code FROM user_referral_codes WHERE user_id = $1 LIMIT 1`, [userId]);
  if (existing.rows[0]) {
    return String((existing.rows[0] as {code: string}).code);
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = `TVL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    try {
      const ins = await exec(
        `INSERT INTO user_referral_codes (user_id, code)
         VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
         RETURNING code`,
        [userId, code],
      );
      if (ins.rows[0]) {
        return String((ins.rows[0] as {code: string}).code);
      }
    } catch {
      // retry unique code collision
    }
  }

  const fallback = `TVL-${userId.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  await exec(
    `INSERT INTO user_referral_codes (user_id, code) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
    [userId, fallback],
  );
  return fallback;
}

export async function creditPointsForCompletedOrder(
  client: PoolClient,
  input: {
    orderId: string;
    orderNumber: string;
    customerUserId: string;
    subtotalCents: number;
    isDemo?: boolean;
    configOverride?: Pick<
      PointsConfig,
      'pointsPerCompletedOrder' | 'pointsPer100Inr' | 'referralBonusPoints' | 'minOrderCentsForPoints'
    >;
  },
): Promise<{pointsAwarded: number; referralBonusAwarded: number; referrerUserId: string | null}> {
  const isDemo = Boolean(input.isDemo);
  const config = input.configOverride || (await getActivePointsConfig(client));
  let pointsAwarded = 0;

  if (input.subtotalCents >= config.minOrderCentsForPoints) {
    const per100 = Math.floor(input.subtotalCents / 10000) * config.pointsPer100Inr;
    const rawTotal = config.pointsPerCompletedOrder + per100;

    if (rawTotal > 0) {
      const ins = await client.query<{delta: number}>(
        `INSERT INTO points_ledger (user_id, delta, event_type, order_id, note, is_demo)
         VALUES ($1, $2, 'ORDER_COMPLETED', $3, $4, $5)
         ON CONFLICT (event_type, order_id) WHERE order_id IS NOT NULL DO NOTHING
         RETURNING delta`,
        [
          input.customerUserId,
          rawTotal,
          input.orderId,
          `Verified pickup completed for order ${input.orderNumber}`,
          isDemo,
        ],
      );
      if (ins.rows[0]) {
        pointsAwarded = Number(ins.rows[0].delta);
      }
    }
  }

  let referralBonusAwarded = 0;
  let referrerUserId: string | null = null;

  if (config.referralBonusPoints > 0) {
    const refRes = await client.query<{id: string; referrer_user_id: string}>(
      `SELECT rr.id, rr.referrer_user_id
       FROM referral_redemptions rr
       JOIN users ru ON ru.id = rr.referrer_user_id
       WHERE rr.referred_user_id = $1
         AND rr.status = 'PENDING'
         AND COALESCE(ru.is_demo, FALSE) = $2
       FOR UPDATE OF rr`,
      [input.customerUserId, isDemo],
    );

    if (refRes.rows[0]) {
      const refRow = refRes.rows[0];
      await client.query(
        `UPDATE referral_redemptions
         SET status = 'QUALIFIED', qualified_order_id = $1, qualified_at = NOW()
         WHERE id = $2`,
        [input.orderId, refRow.id],
      );

      const bonus = config.referralBonusPoints;
      const welcomeIns = await client.query<{delta: number}>(
        `INSERT INTO points_ledger (user_id, delta, event_type, referral_id, note, is_demo)
         VALUES ($1, $2, 'REFERRAL_WELCOME_BONUS', $3, 'First verified pickup completed with referral code', $4)
         ON CONFLICT (user_id, event_type, referral_id) WHERE referral_id IS NOT NULL DO NOTHING
         RETURNING delta`,
        [input.customerUserId, bonus, refRow.id, isDemo],
      );
      const referrerIns = await client.query<{delta: number}>(
        `INSERT INTO points_ledger (user_id, delta, event_type, referral_id, note, is_demo)
         VALUES ($1, $2, 'REFERRAL_REFERRER_BONUS', $3, 'Friend completed their first verified pickup', $4)
         ON CONFLICT (user_id, event_type, referral_id) WHERE referral_id IS NOT NULL DO NOTHING
         RETURNING delta`,
        [refRow.referrer_user_id, bonus, refRow.id, isDemo],
      );

      if (welcomeIns.rows[0]) {
        referralBonusAwarded = Number(welcomeIns.rows[0].delta);
      }
      if (referrerIns.rows[0]) {
        referrerUserId = refRow.referrer_user_id;
      }
    }
  }

  return {pointsAwarded, referralBonusAwarded, referrerUserId};
}

export async function getCustomerPointsSummary(userId: string) {
  const [config, referralCode, totalsRes, historyRes, referralsRes] = await Promise.all([
    getActivePointsConfig(),
    ensureUserReferralCode(userId),
    queryDb<{balance: string; earned: string; redeemed: string}>(
      `SELECT
         COALESCE(SUM(delta), 0) AS balance,
         COALESCE(SUM(delta) FILTER (WHERE delta > 0), 0) AS earned,
         COALESCE(ABS(SUM(delta) FILTER (WHERE delta < 0)), 0) AS redeemed
       FROM points_ledger
       WHERE user_id = $1`,
      [userId],
    ),
    queryDb<{
      id: string;
      delta: number;
      event_type: string;
      order_id: string | null;
      note: string | null;
      created_at: string;
    }>(
      `SELECT id, delta, event_type, order_id, note, created_at
       FROM points_ledger
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 40`,
      [userId],
    ),
    queryDb<{qualified_count: string; pending_count: string}>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'QUALIFIED') AS qualified_count,
         COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_count
       FROM referral_redemptions
       WHERE referrer_user_id = $1`,
      [userId],
    ),
  ]);

  const totals = totalsRes.rows[0];
  const refs = referralsRes.rows[0];

  return {
    balance: Number(totals?.balance || 0),
    lifetimeEarned: Number(totals?.earned || 0),
    lifetimeRedeemed: Number(totals?.redeemed || 0),
    referralCode,
    referrals: {
      qualifiedCount: Number(refs?.qualified_count || 0),
      pendingCount: Number(refs?.pending_count || 0),
    },
    rules: {
      pointsPerCompletedOrder: config.pointsPerCompletedOrder,
      pointsPer100Inr: config.pointsPer100Inr,
      referralBonusPoints: config.referralBonusPoints,
      minOrderCentsForPoints: config.minOrderCentsForPoints,
    },
    history: historyRes.rows.map((h) => ({
      id: h.id,
      delta: Number(h.delta),
      eventType: h.event_type,
      orderId: h.order_id,
      note: h.note,
      createdAt: h.created_at,
    })),
  };
}

export async function applyReferralCodeForUser(userId: string, rawCode: string, isDemo = false) {
  const code = rawCode.trim().toUpperCase();
  if (!code || code.length < 4) {
    throw new ApiError(400, 'Please enter a valid referral code.', 'INVALID_REFERRAL_CODE');
  }

  return withTransaction(async (client) => {
    const existingRedemption = await client.query<{id: string}>(
      `SELECT id FROM referral_redemptions WHERE referred_user_id = $1 LIMIT 1`,
      [userId],
    );
    if (existingRedemption.rows.length > 0) {
      throw new ApiError(409, 'A referral code has already been linked to your account.', 'REFERRAL_ALREADY_APPLIED');
    }

    const completedOrders = await client.query<{cnt: string}>(
      `SELECT COUNT(*) AS cnt FROM orders WHERE customer_user_id = $1 AND status = 'COMPLETED'`,
      [userId],
    );
    if (Number(completedOrders.rows[0]?.cnt || 0) > 0) {
      throw new ApiError(
        409,
        'Referral codes can only be applied before your first completed pickup.',
        'REFERRAL_ELIGIBILITY_PASSED',
      );
    }

    const ownerRes = await client.query<{user_id: string}>(
      `SELECT urc.user_id
       FROM user_referral_codes urc
       JOIN users u ON u.id = urc.user_id
       WHERE UPPER(urc.code) = $1
         AND u.is_active = TRUE
         AND COALESCE(u.is_demo, FALSE) = $2
       LIMIT 1`,
      [code, Boolean(isDemo)],
    );
    if (ownerRes.rows.length === 0) {
      throw new ApiError(404, 'Referral code not found.', 'REFERRAL_NOT_FOUND');
    }

    const referrerId = ownerRes.rows[0].user_id;
    if (referrerId === userId) {
      throw new ApiError(400, 'You cannot apply your own referral code.', 'SELF_REFERRAL_DISALLOWED');
    }

    const ins = await client.query<{id: string; status: string}>(
      `INSERT INTO referral_redemptions (referrer_user_id, referred_user_id, referral_code, status)
       VALUES ($1, $2, $3, 'PENDING')
       RETURNING id, status`,
      [referrerId, userId, code],
    );

    return {id: ins.rows[0].id, referralCode: code, status: ins.rows[0].status};
  });
}

export async function updatePointsConfigByAdmin(input: {
  adminUserId: string;
  pointsPerCompletedOrder: number;
  pointsPer100Inr: number;
  referralBonusPoints: number;
  minOrderCentsForPoints: number;
}): Promise<PointsConfig> {
  return withTransaction(async (client) => {
    const upd = await client.query<{
      id: string;
      points_per_completed_order: number;
      points_per_100_inr: number;
      referral_bonus_points: number;
      min_order_cents_for_points: number;
      updated_at: string;
    }>(
      `UPDATE points_config
       SET points_per_completed_order = $1,
           points_per_100_inr = $2,
           referral_bonus_points = $3,
           min_order_cents_for_points = $4,
           updated_by_admin_id = $5,
           updated_at = NOW()
       WHERE is_active = TRUE
       RETURNING id, points_per_completed_order, points_per_100_inr, referral_bonus_points,
                 min_order_cents_for_points, updated_at`,
      [
        input.pointsPerCompletedOrder,
        input.pointsPer100Inr,
        input.referralBonusPoints,
        input.minOrderCentsForPoints,
        input.adminUserId,
      ],
    );

    let row = upd.rows[0];
    if (!row) {
      const ins = await client.query<typeof row>(
        `INSERT INTO points_config (
           points_per_completed_order, points_per_100_inr, referral_bonus_points,
           min_order_cents_for_points, is_active, updated_by_admin_id
         )
         VALUES ($1, $2, $3, $4, TRUE, $5)
         RETURNING id, points_per_completed_order, points_per_100_inr, referral_bonus_points,
                   min_order_cents_for_points, updated_at`,
        [
          input.pointsPerCompletedOrder,
          input.pointsPer100Inr,
          input.referralBonusPoints,
          input.minOrderCentsForPoints,
          input.adminUserId,
        ],
      );
      row = ins.rows[0];
    }

    await client.query(
      `INSERT INTO admin_audit_logs (admin_user_id, action, target_type, target_id, details_json)
       VALUES ($1, 'UPDATE_POINTS_CONFIG', 'points_config', $2, $3::jsonb)`,
      [
        input.adminUserId,
        row.id,
        JSON.stringify({
          pointsPerCompletedOrder: input.pointsPerCompletedOrder,
          pointsPer100Inr: input.pointsPer100Inr,
          referralBonusPoints: input.referralBonusPoints,
          minOrderCentsForPoints: input.minOrderCentsForPoints,
        }),
      ],
    );

    return {
      id: row.id,
      pointsPerCompletedOrder: Number(row.points_per_completed_order),
      pointsPer100Inr: Number(row.points_per_100_inr),
      referralBonusPoints: Number(row.referral_bonus_points),
      minOrderCentsForPoints: Number(row.min_order_cents_for_points),
      updatedAt: row.updated_at,
    };
  });
}

export async function adjustUserPointsByAdmin(input: {
  adminUserId: string;
  targetUserId: string;
  delta: number;
  note: string;
}) {
  if (!Number.isInteger(input.delta) || input.delta === 0 || Math.abs(input.delta) > 50000) {
    throw new ApiError(400, 'Points adjustment must be a non-zero integer between -50000 and 50000.', 'INVALID_POINTS_DELTA');
  }

  return withTransaction(async (client) => {
    const userRes = await client.query<{id: string; full_name: string; email: string; role: string}>(
      `SELECT id, full_name, email, role
       FROM users
       WHERE id = $1 AND COALESCE(is_demo, FALSE) = FALSE
       LIMIT 1`,
      [input.targetUserId],
    );
    if (userRes.rows.length === 0) {
      throw new ApiError(404, 'User not found.', 'USER_NOT_FOUND');
    }

    const balRes = await client.query<{balance: string}>(
      `SELECT COALESCE(SUM(delta), 0) AS balance FROM points_ledger WHERE user_id = $1`,
      [input.targetUserId],
    );
    const currentBalance = Number(balRes.rows[0]?.balance || 0);
    if (currentBalance + input.delta < 0) {
      throw new ApiError(
        409,
        `Adjustment would drop customer balance below zero (current: ${currentBalance} pts).`,
        'NEGATIVE_BALANCE_DISALLOWED',
      );
    }

    const ledgerIns = await client.query<{id: string; delta: number; created_at: string}>(
      `INSERT INTO points_ledger (user_id, delta, event_type, note, created_by_admin_id)
       VALUES ($1, $2, 'ADMIN_ADJUSTMENT', $3, $4)
       RETURNING id, delta, created_at`,
      [input.targetUserId, input.delta, input.note, input.adminUserId],
    );

    await client.query(
      `INSERT INTO admin_audit_logs (admin_user_id, action, target_type, target_id, details_json)
       VALUES ($1, 'ADJUST_USER_POINTS', 'user', $2, $3::jsonb)`,
      [
        input.adminUserId,
        input.targetUserId,
        JSON.stringify({
          delta: input.delta,
          previousBalance: currentBalance,
          newBalance: currentBalance + input.delta,
          note: input.note,
        }),
      ],
    );

    return {
      ledgerEntryId: ledgerIns.rows[0].id,
      userId: input.targetUserId,
      userName: userRes.rows[0].full_name,
      delta: input.delta,
      newBalance: currentBalance + input.delta,
      note: input.note,
      createdAt: ledgerIns.rows[0].created_at,
    };
  });
}
