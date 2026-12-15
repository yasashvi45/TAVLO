import type {NextFunction, Request, Response} from 'express';
import {queryDb} from '../config/db.ts';
import {getNeonReadiness} from '../config/env.ts';
import {hashSessionToken} from '../utils/crypto.ts';
import {isValidRole, type UserRole} from '../utils/validation.ts';

export const SESSION_COOKIE_NAME = 'tavlo_session';
export const DEMO_SESSION_COOKIE_NAME = 'tavlo_demo_session';

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  sessionId: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

export function requireDatabaseConfigured(_req: Request, res: Response, next: NextFunction): void {
  const neon = getNeonReadiness();
  if (!neon.configured) {
    res.status(503).json({
      error: 'DATABASE_URL secret is not configured in the server environment yet.',
      code: 'DATABASE_NOT_CONFIGURED',
    });
    return;
  }
  next();
}

export function extractCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key !== name) continue;
    const rawVal = part.slice(eqIndex + 1).trim();
    if (!rawVal) return null;
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return null;
    }
  }
  return null;
}

export function clearDemoSessionCookie(req: Request, res: Response): void {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const isHttps = Boolean(req.secure || proto.includes('https'));
  const attrs = isHttps ? 'HttpOnly; Secure; SameSite=None; Partitioned' : 'HttpOnly; SameSite=Lax';
  res.append('Set-Cookie', `${DEMO_SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; ${attrs}`);
}

function extractRequestToken(req: Request): {token: string | null; method: 'bearer' | 'cookie' | null} {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer) {
      return {token: bearer, method: 'bearer'};
    }
  }

  const cookieToken = extractCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
  if (cookieToken) {
    return {token: cookieToken, method: 'cookie'};
  }

  return {token: null, method: null};
}

export function isCookieMutationCsrfSafe(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return true;
  }

  const requestedWith = req.headers['x-requested-with'];
  if (typeof requestedWith === 'string' && requestedWith.trim().length > 0) {
    return true;
  }

  const origin = req.headers.origin;
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  const expectedHost = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (typeof origin === 'string' && typeof expectedHost === 'string') {
    try {
      const parsedOrigin = new URL(origin);
      return parsedOrigin.host === expectedHost;
    } catch {
      return false;
    }
  }

  return false;
}

async function resolveSessionUser(rawToken: string): Promise<AuthenticatedUser | null> {
  if (!rawToken || rawToken.length < 32) {
    return null;
  }

  const tokenHash = hashSessionToken(rawToken);
  const result = await queryDb<{
    session_id: string;
    user_id: string;
    email: string;
    full_name: string;
    role: string;
  }>(
    `SELECT
       s.id AS session_id,
       u.id AS user_id,
       u.email,
       u.full_name,
       u.role
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > NOW()
       AND u.is_active = TRUE
       AND COALESCE(u.is_demo, FALSE) = FALSE
     LIMIT 1`,
    [tokenHash],
  );

  if (result.rows.length === 0) {
    return null;
  }

  const row = result.rows[0];
  if (!isValidRole(row.role)) {
    return null;
  }

  queryDb('UPDATE user_sessions SET last_used_at = NOW() WHERE id = $1', [row.session_id]).catch(
    () => {},
  );

  return {
    id: row.user_id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    sessionId: row.session_id,
  };
}

export async function authenticateRequest(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const neon = getNeonReadiness();
  if (!neon.configured) {
    res.status(503).json({
      error: 'Database authentication is not configured yet.',
      code: 'DATABASE_NOT_CONFIGURED',
    });
    return;
  }

  const {token, method} = extractRequestToken(req);
  if (!token || !method) {
    res.status(401).json({
      error: 'Authentication is required. Please sign in.',
      code: 'UNAUTHORIZED',
    });
    return;
  }

  if (method === 'cookie' && !isCookieMutationCsrfSafe(req)) {
    res.status(403).json({
      error: 'Request origin or custom header verification failed.',
      code: 'CSRF_VERIFICATION_FAILED',
    });
    return;
  }

  try {
    const user = await resolveSessionUser(token);
    if (!user) {
      res.status(401).json({
        error: 'Session is invalid, expired, or revoked. Please sign in again.',
        code: 'INVALID_SESSION',
      });
      return;
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export async function optionalAuthenticate(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const {token} = extractRequestToken(req);
    if (getNeonReadiness().configured && token) {
      const user = await resolveSessionUser(token);
      if (user) {
        req.user = user;
      }
    }
  } catch {
    // Ignore optional auth lookup failures when schema is uninitialized
  }
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        error: 'Authentication is required.',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: 'You do not have permission to access this resource.',
        code: 'FORBIDDEN',
      });
      return;
    }

    next();
  };
}
