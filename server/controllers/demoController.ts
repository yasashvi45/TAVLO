import crypto from 'crypto';
import type {NextFunction, Request, Response} from 'express';
import {queryDb} from '../config/db.ts';
import {envConfig} from '../config/env.ts';
import {
  clearDemoSessionCookie,
  DEMO_SESSION_COOKIE_NAME,
  extractCookieValue,
  isCookieMutationCsrfSafe,
} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {
  ensureDemoEnvironmentIfMissing,
  getDemoStatusSummary,
  resetDemoEnvironment,
} from '../services/rajaLaunchSeedService.ts';

export type DemoRole = 'CUSTOMER' | 'BUSINESS' | 'ADMIN';

const DEMO_EMAIL_BY_ROLE: Record<DemoRole, string> = {
  CUSTOMER: 'demo-customer@tavlo.local',
  BUSINESS: 'demo-partner@tavlo.local',
  ADMIN: 'demo-admin@tavlo.local',
};

const VALID_DEMO_ROLES = new Set<DemoRole>(['CUSTOMER', 'BUSINESS', 'ADMIN']);
const DEMO_SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const EPHEMERAL_DEMO_KEY = crypto.randomBytes(32).toString('hex');

export interface DemoSessionPayload {
  v: 1;
  isDemo: true;
  role: DemoRole;
  jti?: string;
  iat: number;
  exp: number;
}

const revokedDemoTokens = new Map<string, number>();

function pruneRevokedDemoTokens(now = Date.now()): void {
  if (revokedDemoTokens.size <= 200) return;
  for (const [jti, exp] of revokedDemoTokens.entries()) {
    if (exp <= now) revokedDemoTokens.delete(jti);
  }
}

let warnedEphemeralDemoSecret = false;

function getDemoSigningSecret(): string {
  const configured = envConfig.demoSessionSecret || envConfig.pickupCodeSecret;
  if (configured) return configured;
  if (envConfig.isServerless && !warnedEphemeralDemoSecret) {
    warnedEphemeralDemoSecret = true;
    console.warn(
      '[TAVLO Demo] DEMO_SESSION_SECRET is not set on this serverless runtime; demo cookies will not verify across cold starts or instances.',
    );
  }
  return EPHEMERAL_DEMO_KEY;
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || proto.includes('https'));
}

function setDemoSessionCookie(req: Request, res: Response, token: string): void {
  const maxAge = Math.floor(DEMO_SESSION_TTL_MS / 1000);
  const attrs = isHttpsRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.append(
    'Set-Cookie',
    `${DEMO_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; ${attrs}`,
  );
}

function signDemoToken(role: DemoRole): {token: string; payload: DemoSessionPayload} {
  const now = Date.now();
  const payload: DemoSessionPayload = {
    v: 1,
    isDemo: true,
    role,
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + DEMO_SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getDemoSigningSecret())
    .update(encoded)
    .digest('base64url');
  return {token: `${encoded}.${sig}`, payload};
}

function verifyDemoToken(rawToken: string | null): DemoSessionPayload | null {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const parts = rawToken.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', getDemoSigningSecret())
      .update(encoded)
      .digest('base64url');

    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<DemoSessionPayload>;
    if (
      parsed.v !== 1 ||
      parsed.isDemo !== true ||
      !parsed.role ||
      !VALID_DEMO_ROLES.has(parsed.role) ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now() ||
      (parsed.jti && revokedDemoTokens.has(parsed.jti))
    ) {
      return null;
    }

    return parsed as DemoSessionPayload;
  } catch {
    return null;
  }
}

export function resolveDemoSessionFromRequest(req: Request): DemoSessionPayload | null {
  const headerToken = req.headers['x-tavlo-demo-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    const verifiedHeader = verifyDemoToken(headerToken.trim());
    if (verifiedHeader) return verifiedHeader;
  }

  const cookieToken = extractCookieValue(req.headers.cookie, DEMO_SESSION_COOKIE_NAME);
  if (cookieToken) {
    return verifyDemoToken(cookieToken);
  }
  return null;
}

export function assertDemoMutationCsrf(req: Request): void {
  const headerToken = req.headers['x-tavlo-demo-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return;
  }
  if (!isCookieMutationCsrfSafe(req)) {
    throw new ApiError(403, 'Request origin or custom header verification failed.', 'CSRF_VERIFICATION_FAILED');
  }
}

async function buildEnrichedDemoSession(payload: DemoSessionPayload) {
  await ensureDemoEnvironmentIfMissing();
  const email = DEMO_EMAIL_BY_ROLE[payload.role];
  const userRes = await queryDb<{
    id: string;
    email: string;
    full_name: string;
    role: DemoRole;
  }>(
    `SELECT id, email, full_name, role
     FROM users
     WHERE LOWER(email) = LOWER($1)
       AND COALESCE(is_demo, FALSE) = TRUE
     LIMIT 1`,
    [email],
  );
  const demoUser = userRes.rows[0] || null;

  let demoBusiness: {
    id: string;
    businessName: string;
    displayName: string | null;
    approvalStatus: string;
    verificationStatus: string | null;
    isSuspended: boolean;
    city: string;
    neighborhood: string;
    area: string | null;
  } | null = null;

  if (payload.role === 'BUSINESS' && demoUser) {
    const bizRes = await queryDb<{
      id: string;
      business_name: string;
      display_name: string | null;
      approval_status: string;
      verification_status: string | null;
      is_suspended: boolean;
      city: string;
      neighborhood: string;
      area: string | null;
    }>(
      `SELECT id, business_name, display_name, approval_status, verification_status,
              is_suspended, city, neighborhood, area
       FROM businesses
       WHERE owner_user_id = $1
         AND COALESCE(is_demo, FALSE) = TRUE
       ORDER BY created_at ASC
       LIMIT 1`,
      [demoUser.id],
    );
    const b = bizRes.rows[0];
    if (b) {
      demoBusiness = {
        id: b.id,
        businessName: b.display_name || b.business_name,
        displayName: b.display_name,
        approvalStatus: b.approval_status,
        verificationStatus: b.verification_status,
        isSuspended: Boolean(b.is_suspended),
        city: b.city,
        neighborhood: b.neighborhood,
        area: b.area,
      };
    }
  }

  return {
    isDemo: true as const,
    id: demoUser?.id || `demo-${payload.role.toLowerCase()}`,
    role: payload.role,
    fullName:
      demoUser?.full_name ||
      (payload.role === 'CUSTOMER'
        ? 'Ananya Rao (Demo Customer)'
        : payload.role === 'BUSINESS'
          ? 'Ravi Kumar (Demo Partner)'
          : 'Operations Lead (Demo Admin)'),
    email: demoUser?.email || email,
    business: demoBusiness,
    expiresAt: new Date(payload.exp).toISOString(),
  };
}

export async function getDemoSessionMe(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const session = resolveDemoSessionFromRequest(req);
    if (!session) {
      res.status(200).json({demoSession: null});
      return;
    }
    const demoSession = await buildEnrichedDemoSession(session);
    res.status(200).json({demoSession});
  } catch (err) {
    next(err);
  }
}

export async function startDemoSession(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    assertDemoMutationCsrf(req);
    const rawRole = typeof req.body?.role === 'string' ? req.body.role.trim().toUpperCase() : '';
    if (!VALID_DEMO_ROLES.has(rawRole as DemoRole)) {
      throw new ApiError(400, 'Select Customer, Business, or Admin demo role.', 'INVALID_DEMO_ROLE');
    }
    const role = rawRole as DemoRole;
    const {token, payload} = signDemoToken(role);
    setDemoSessionCookie(req, res, token);
    const demoSession = await buildEnrichedDemoSession(payload);

    res.status(200).json({
      demoToken: token,
      demoSession,
    });
  } catch (err) {
    next(err);
  }
}

export async function exitDemoSession(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    assertDemoMutationCsrf(req);
    const active = resolveDemoSessionFromRequest(req);
    if (active?.jti) {
      pruneRevokedDemoTokens();
      revokedDemoTokens.set(active.jti, active.exp);
    }
    clearDemoSessionCookie(req, res);
    res.status(200).json({exited: true, demoSession: null});
  } catch (err) {
    next(err);
  }
}

export async function getPublicDemoStatus(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const summary = await getDemoStatusSummary();
    res.status(200).json({
      demoModeAvailable: true,
      simulatedNotice:
        'Demo Mode displays isolated simulated data only (is_demo = TRUE). No real payments, accounts, or notifications are affected.',
      ...summary,
    });
  } catch (err) {
    next(err);
  }
}

export async function resetPublicDemo(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    assertDemoMutationCsrf(req);
    const demoSession = resolveDemoSessionFromRequest(req);
    if (!demoSession) {
      throw new ApiError(401, 'Active Demo session required to reset sandbox items.', 'DEMO_SESSION_REQUIRED');
    }

    const result = await resetDemoEnvironment();
    res.status(200).json({
      reset: true,
      simulated: true,
      role: demoSession.role,
      ...result,
    });
  } catch (err) {
    next(err);
  }
}
