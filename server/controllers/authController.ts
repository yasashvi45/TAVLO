import net from 'net';
import type {NextFunction, Request, Response} from 'express';
import {queryDb, withTransaction} from '../config/db.ts';
import {envConfig, hasAdminBootstrapKey} from '../config/env.ts';
import {USER_ROLES} from '../../shared/constants.js';
import {type AuthenticatedRequest, clearDemoSessionCookie, SESSION_COOKIE_NAME} from '../middleware/auth.ts';
import {ApiError} from '../middleware/errorHandler.ts';
import {dispatchAdminNotifications} from '../services/notificationService.ts';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  timingSafeEqualText,
  verifyPassword,
} from '../utils/crypto.ts';
import {
  isNonEmptyString,
  isValidEmail,
  isValidFssaiNumber,
  isValidPublicRegistrationRole,
  isValidRole,
  normalizeEmail,
  optionalTrimmedString,
} from '../utils/validation.ts';

const SESSION_DURATION_DAYS = 7;
const SESSION_MAX_AGE_SECONDS = SESSION_DURATION_DAYS * 24 * 60 * 60;

function parseValidIpAddress(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const candidate = raw.trim();
  if (!candidate) return null;

  if (net.isIP(candidate) !== 0) {
    return candidate;
  }

  const bracketedMatch = candidate.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketedMatch && net.isIP(bracketedMatch[1]) !== 0) {
    return bracketedMatch[1];
  }

  const ipv4PortMatch = candidate.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (ipv4PortMatch && net.isIP(ipv4PortMatch[1]) === 4) {
    return ipv4PortMatch[1];
  }

  return null;
}

export function extractClientIp(req: Request): string | null {
  const forwardedFor = req.headers['x-forwarded-for'];
  const firstForwarded = Array.isArray(forwardedFor)
    ? forwardedFor[0]
    : typeof forwardedFor === 'string'
      ? forwardedFor.split(',')[0]
      : null;

  return (
    parseValidIpAddress(firstForwarded) ??
    parseValidIpAddress(req.ip) ??
    parseValidIpAddress(req.socket?.remoteAddress) ??
    null
  );
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || proto.includes('https'));
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const attrs = isHttpsRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; ${attrs}`,
  );
}

function clearSessionCookie(req: Request, res: Response): void {
  const attrs = isHttpsRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; ${attrs}`,
  );
}

async function createUserSession(
  userId: string,
  req: Request,
  client?: {query: typeof queryDb},
): Promise<{token: string; expiresAt: string}> {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAtDate = new Date(Date.now() + SESSION_DURATION_DAYS * 24 * 60 * 60 * 1000);
  const userAgent = optionalTrimmedString(req.headers['user-agent'], 300);
  const clientIp = extractClientIp(req);

  const runner = client ? client.query.bind(client) : queryDb;
  await runner(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at, user_agent, ip_address)
     VALUES ($1, $2, $3, $4, $5::inet)`,
    [userId, tokenHash, expiresAtDate.toISOString(), userAgent, clientIp],
  );

  return {
    token: rawToken,
    expiresAt: expiresAtDate.toISOString(),
  };
}

export async function registerUser(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = req.body || {};
    const requestedRole = body.role;

    if (requestedRole === USER_ROLES.ADMIN) {
      throw new ApiError(403, 'Administrator accounts cannot be created via public registration.', 'FORBIDDEN_ROLE');
    }

    if (!isValidPublicRegistrationRole(requestedRole)) {
      throw new ApiError(400, 'Role must be CUSTOMER or BUSINESS.', 'INVALID_ROLE');
    }

    const email = normalizeEmail(body.email);
    const fullName = optionalTrimmedString(body.fullName, 120);
    const password = typeof body.password === 'string' ? body.password : '';

    if (!fullName || fullName.length < 2) {
      throw new ApiError(400, 'Full name must be at least 2 characters.', 'INVALID_NAME');
    }
    if (!isValidEmail(email)) {
      throw new ApiError(400, 'Please enter a valid email address.', 'INVALID_EMAIL');
    }
    if (password.length < 8 || password.length > 128) {
      throw new ApiError(400, 'Password must be between 8 and 128 characters.', 'INVALID_PASSWORD');
    }
    if (body.confirmPassword !== undefined && body.confirmPassword !== password) {
      throw new ApiError(400, 'Password and confirmation password do not match.', 'PASSWORD_MISMATCH');
    }

    const passwordHash = await hashPassword(password);

    if (requestedRole === USER_ROLES.CUSTOMER) {
      const phone = optionalTrimmedString(body.phone, 32);
      const area = optionalTrimmedString(body.area || body.preferredNeighborhood, 120);
      const city = optionalTrimmedString(body.city, 120) || 'Rajahmundry';
      const state = optionalTrimmedString(body.state, 80) || 'Andhra Pradesh';
      const country = optionalTrimmedString(body.country, 80) || 'India';
      const preferredNeighborhood = area || city;

      const created = await withTransaction(async (client) => {
        const dup = await client.query<{id: string}>(
          'SELECT id FROM users WHERE LOWER(email) = $1',
          [email],
        );
        if (dup.rows.length > 0) {
          throw new ApiError(409, 'An account with this email already exists.', 'EMAIL_EXISTS');
        }

        const userRes = await client.query<{
          id: string;
          email: string;
          full_name: string;
          role: string;
          created_at: string;
        }>(
          `INSERT INTO users (email, password_hash, full_name, role, is_active)
           VALUES ($1, $2, $3, 'CUSTOMER', TRUE)
           RETURNING id, email, full_name, role, created_at`,
          [email, passwordHash, fullName],
        );
        const user = userRes.rows[0];

        await client.query(
          `INSERT INTO customer_profiles (user_id, phone, preferred_neighborhood, country, state, city, area)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [user.id, phone, preferredNeighborhood, country, state, city, area],
        );

        const session = await createUserSession(user.id, req, client);
        return {user, session};
      });

      clearDemoSessionCookie(req, res);
      setSessionCookie(req, res, created.session.token);
      res.status(201).json({
        token: created.session.token,
        expiresAt: created.session.expiresAt,
        user: {
          id: created.user.id,
          email: created.user.email,
          fullName: created.user.full_name,
          role: created.user.role,
        },
      });
      return;
    }

    // BUSINESS registration
    const businessName = optionalTrimmedString(body.businessName, 160);
    const category = optionalTrimmedString(body.category, 80);
    const contactPhone = optionalTrimmedString(body.contactPhone, 32);
    const fssaiLicenseNumber = optionalTrimmedString(body.fssaiLicenseNumber, 14);
    const streetAddress = optionalTrimmedString(body.streetAddress, 240);
    const neighborhood = optionalTrimmedString(body.area || body.neighborhood, 120);
    const city = optionalTrimmedString(body.city, 120);
    const state = optionalTrimmedString(body.state, 80) || 'Andhra Pradesh';
    const district = optionalTrimmedString(body.district, 80);
    const country = optionalTrimmedString(body.country, 80) || 'India';
    const postalCode = optionalTrimmedString(body.postalCode, 24);
    const description = optionalTrimmedString(body.description, 600);
    const latRaw = body.latitude !== undefined && body.latitude !== null && body.latitude !== '' ? Number(body.latitude) : null;
    const lngRaw = body.longitude !== undefined && body.longitude !== null && body.longitude !== '' ? Number(body.longitude) : null;
    const latitude = latRaw !== null && Number.isFinite(latRaw) && latRaw >= -90 && latRaw <= 90 ? latRaw : null;
    const longitude = lngRaw !== null && Number.isFinite(lngRaw) && lngRaw >= -180 && lngRaw <= 180 ? lngRaw : null;

    if (!businessName || businessName.length < 2) {
      throw new ApiError(400, 'Business name must be at least 2 characters.', 'INVALID_BUSINESS_NAME');
    }
    if (!contactPhone || contactPhone.length < 7) {
      throw new ApiError(400, 'Contact phone number is required for business registration.', 'INVALID_PHONE');
    }
    if (!category) {
      throw new ApiError(400, 'Business category is required.', 'INVALID_CATEGORY');
    }
    if (!streetAddress || !neighborhood || !city) {
      throw new ApiError(
        400,
        'Street address, neighbourhood, and city are required for business registration.',
        'INVALID_ADDRESS',
      );
    }
    if (!isValidFssaiNumber(fssaiLicenseNumber)) {
      throw new ApiError(
        400,
        'FSSAI number must be a valid 14-digit number when provided.',
        'INVALID_FSSAI',
      );
    }

    const createdBusiness = await withTransaction(async (client) => {
      const dup = await client.query<{id: string}>(
        'SELECT id FROM users WHERE LOWER(email) = $1',
        [email],
      );
      if (dup.rows.length > 0) {
        throw new ApiError(409, 'An account with this email already exists.', 'EMAIL_EXISTS');
      }

      if (fssaiLicenseNumber) {
        const fssaiDup = await client.query<{id: string}>(
          'SELECT id FROM businesses WHERE fssai_license_number = $1',
          [fssaiLicenseNumber],
        );
        if (fssaiDup.rows.length > 0) {
          throw new ApiError(409, 'This FSSAI registration number is already linked to a business.', 'FSSAI_EXISTS');
        }
      }

      const userRes = await client.query<{
        id: string;
        email: string;
        full_name: string;
        role: string;
      }>(
        `INSERT INTO users (email, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, 'BUSINESS', TRUE)
         RETURNING id, email, full_name, role`,
        [email, passwordHash, fullName],
      );
      const user = userRes.rows[0];

      const bizRes = await client.query<{
        id: string;
        business_name: string;
        approval_status: string;
        is_suspended: boolean;
      }>(
        `INSERT INTO businesses (
           owner_user_id, business_name, category, description, contact_phone,
           fssai_license_number, street_address, pickup_street_address, neighborhood, area,
           city, district, state, country, postal_code, latitude, longitude,
           pickup_latitude, pickup_longitude, approval_status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $8, $9, $10, $11, $12, $13, $14, $15, $14, $15, 'PENDING')
         RETURNING id, business_name, approval_status, is_suspended`,
        [
          user.id,
          businessName,
          category,
          description,
          contactPhone,
          fssaiLicenseNumber,
          streetAddress,
          neighborhood,
          city,
          district,
          state,
          country,
          postalCode,
          latitude,
          longitude,
        ],
      );

      const session = await createUserSession(user.id, req, client);
      return {user, business: bizRes.rows[0], session};
    });

    clearDemoSessionCookie(req, res);
    setSessionCookie(req, res, createdBusiness.session.token);

    void dispatchAdminNotifications({
      eventType: 'NEW_BUSINESS_APPLICATION',
      title: 'New business application received',
      body: `${createdBusiness.business.business_name} (${city}) registered for partner verification.`,
      linkPath: '/admin/verification',
      entityType: 'business',
      entityId: createdBusiness.business.id,
      dedupKey: `new_biz_app_${createdBusiness.business.id}`,
      preferenceCategory: 'approvalUpdates',
      isDemo: false,
    });

    res.status(201).json({
      token: createdBusiness.session.token,
      expiresAt: createdBusiness.session.expiresAt,
      user: {
        id: createdBusiness.user.id,
        email: createdBusiness.user.email,
        fullName: createdBusiness.user.full_name,
        role: createdBusiness.user.role,
      },
      business: {
        id: createdBusiness.business.id,
        businessName: createdBusiness.business.business_name,
        approvalStatus: createdBusiness.business.approval_status,
        isSuspended: createdBusiness.business.is_suspended,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function loginUser(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const expectedRole = body.expectedRole;

    if (!isValidEmail(email) || !password) {
      throw new ApiError(400, 'Email and password are required.', 'INVALID_CREDENTIALS');
    }
    if (expectedRole !== undefined && expectedRole !== null && expectedRole !== '' && !isValidRole(expectedRole)) {
      throw new ApiError(400, 'Invalid account role specified for sign in.', 'INVALID_ROLE');
    }

    const userRes = await queryDb<{
      id: string;
      email: string;
      password_hash: string;
      full_name: string;
      role: string;
      is_active: boolean;
      is_demo: boolean;
    }>(
      `SELECT id, email, password_hash, full_name, role, is_active, COALESCE(is_demo, FALSE) AS is_demo
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [email],
    );

    if (userRes.rows.length === 0) {
      throw new ApiError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const user = userRes.rows[0];
    if (user.is_demo) {
      throw new ApiError(
        403,
        'Demo accounts cannot be signed into with a password. Use the "View Demo" option instead.',
        'DEMO_ACCOUNT_LOGIN_BLOCKED',
      );
    }

    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) {
      throw new ApiError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    if (!user.is_active) {
      throw new ApiError(403, 'This account has been deactivated. Contact TAVLO support.', 'ACCOUNT_DEACTIVATED');
    }

    if (expectedRole && user.role !== expectedRole) {
      throw new ApiError(
        403,
        `This sign-in portal is restricted to ${expectedRole} accounts.`,
        'ROLE_MISMATCH',
      );
    }

    let businessSummary: {
      id: string;
      businessName: string;
      approvalStatus: string;
      isSuspended: boolean;
      rejectionReason: string | null;
      suspensionReason: string | null;
    } | null = null;

    if (user.role === USER_ROLES.BUSINESS) {
      const bizRes = await queryDb<{
        id: string;
        business_name: string;
        approval_status: string;
        is_suspended: boolean;
        rejection_reason: string | null;
        suspension_reason: string | null;
      }>(
        `SELECT id, business_name, approval_status, is_suspended, rejection_reason, suspension_reason
         FROM businesses
         WHERE owner_user_id = $1
         LIMIT 1`,
        [user.id],
      );
      if (bizRes.rows.length > 0) {
        const b = bizRes.rows[0];
        businessSummary = {
          id: b.id,
          businessName: b.business_name,
          approvalStatus: b.approval_status,
          isSuspended: b.is_suspended,
          rejectionReason: b.rejection_reason,
          suspensionReason: b.suspension_reason,
        };
      }
    }

    const session = await createUserSession(user.id, req);
    clearDemoSessionCookie(req, res);
    setSessionCookie(req, res, session.token);

    res.status(200).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
      },
      business: businessSummary,
    });
  } catch (err) {
    next(err);
  }
}

export async function logoutUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      clearSessionCookie(req, res);
      throw new ApiError(401, 'Authentication is required.', 'UNAUTHORIZED');
    }
    await queryDb(
      'UPDATE user_sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL',
      [req.user.sessionId],
    );
    clearSessionCookie(req, res);
    res.status(200).json({loggedOut: true});
  } catch (err) {
    next(err);
  }
}

export async function getOptionalSession(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.user) {
    res.status(200).json({user: null, business: null});
    return;
  }
  await getCurrentUser(req, res, next);
}

export async function getCurrentUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new ApiError(401, 'Authentication is required.', 'UNAUTHORIZED');
    }

    let businessSummary = null;
    if (req.user.role === USER_ROLES.BUSINESS) {
      const bizRes = await queryDb<{
        id: string;
        business_name: string;
        approval_status: string;
        is_suspended: boolean;
        rejection_reason: string | null;
        suspension_reason: string | null;
      }>(
        `SELECT id, business_name, approval_status, is_suspended, rejection_reason, suspension_reason
         FROM businesses
         WHERE owner_user_id = $1
         LIMIT 1`,
        [req.user.id],
      );
      if (bizRes.rows.length > 0) {
        const b = bizRes.rows[0];
        businessSummary = {
          id: b.id,
          businessName: b.business_name,
          approvalStatus: b.approval_status,
          isSuspended: b.is_suspended,
          rejectionReason: b.rejection_reason,
          suspensionReason: b.suspension_reason,
        };
      }
    }

    res.status(200).json({
      user: {
        id: req.user.id,
        email: req.user.email,
        fullName: req.user.fullName,
        role: req.user.role,
      },
      business: businessSummary,
    });
  } catch (err) {
    next(err);
  }
}

export async function getAdminBootstrapStatus(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await queryDb<{exists: boolean}>(
      `SELECT EXISTS (
         SELECT 1 FROM users WHERE role = 'ADMIN' AND COALESCE(is_demo, FALSE) = FALSE
       ) AS exists`,
    );

    res.status(200).json({
      adminExists: Boolean(result.rows[0]?.exists),
      bootstrapKeyRequired: true,
      bootstrapKeyConfigured: hasAdminBootstrapKey(),
    });
  } catch (err) {
    next(err);
  }
}

export async function setupInitialAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!hasAdminBootstrapKey()) {
      throw new ApiError(
        503,
        'ADMIN_BOOTSTRAP_KEY must be configured in server secrets before using first-run web setup.',
        'ADMIN_BOOTSTRAP_NOT_CONFIGURED',
      );
    }

    const body = req.body || {};
    const fullName = optionalTrimmedString(body.fullName, 120);
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const bootstrapKey = typeof body.bootstrapKey === 'string' ? body.bootstrapKey.trim() : '';

    if (!bootstrapKey || !timingSafeEqualText(bootstrapKey, envConfig.adminBootstrapKey)) {
      throw new ApiError(403, 'Invalid or missing admin bootstrap key.', 'INVALID_BOOTSTRAP_KEY');
    }

    if (!isNonEmptyString(fullName, 120) || fullName.length < 2) {
      throw new ApiError(400, 'Full name must be at least 2 characters.', 'INVALID_NAME');
    }
    if (!isValidEmail(email)) {
      throw new ApiError(400, 'Please enter a valid email address.', 'INVALID_EMAIL');
    }
    if (password.length < 10 || password.length > 128) {
      throw new ApiError(400, 'Admin password must be at least 10 characters.', 'INVALID_PASSWORD');
    }

    const passwordHash = await hashPassword(password);

    const created = await withTransaction(async (client) => {
      // Serialize initial admin bootstrap using transaction advisory lock
      await client.query('SELECT pg_advisory_xact_lock(842901)');

      // Check ANY real admin account (active or inactive) so deactivation cannot reopen setup
      const adminCheck = await client.query<{id: string}>(
        `SELECT id FROM users WHERE role = 'ADMIN' AND COALESCE(is_demo, FALSE) = FALSE LIMIT 1`,
      );
      if (adminCheck.rows.length > 0) {
        throw new ApiError(
          403,
          'An administrator account already exists. Please sign in normally.',
          'ADMIN_ALREADY_EXISTS',
        );
      }

      const dup = await client.query<{id: string}>(
        'SELECT id FROM users WHERE LOWER(email) = $1',
        [email],
      );
      if (dup.rows.length > 0) {
        throw new ApiError(409, 'An account with this email already exists.', 'EMAIL_EXISTS');
      }

      const userRes = await client.query<{
        id: string;
        email: string;
        full_name: string;
        role: string;
      }>(
        `INSERT INTO users (email, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, 'ADMIN', TRUE)
         RETURNING id, email, full_name, role`,
        [email, passwordHash, fullName],
      );

      const user = userRes.rows[0];
      const session = await createUserSession(user.id, req, client);
      return {user, session};
    });

    clearDemoSessionCookie(req, res);
    setSessionCookie(req, res, created.session.token);
      res.status(201).json({
      token: created.session.token,
      expiresAt: created.session.expiresAt,
      user: {
        id: created.user.id,
        email: created.user.email,
        fullName: created.user.full_name,
        role: created.user.role,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function changePassword(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new ApiError(401, 'Authentication is required.', 'UNAUTHORIZED');
    }

    const body = req.body || {};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const confirmPassword = body.confirmPassword;
    const minLen = req.user.role === USER_ROLES.ADMIN ? 10 : 8;

    if (!currentPassword) {
      throw new ApiError(400, 'Current password is required.', 'INVALID_CURRENT_PASSWORD');
    }
    if (newPassword.length < minLen || newPassword.length > 128) {
      throw new ApiError(
        400,
        `New password must be between ${minLen} and 128 characters.`,
        'INVALID_NEW_PASSWORD',
      );
    }
    if (confirmPassword !== undefined && confirmPassword !== newPassword) {
      throw new ApiError(400, 'New password and confirmation password do not match.', 'PASSWORD_MISMATCH');
    }
    if (currentPassword === newPassword) {
      throw new ApiError(
        400,
        'New password must be different from your current password.',
        'PASSWORD_UNCHANGED',
      );
    }

    const userRes = await queryDb<{id: string; password_hash: string; is_active: boolean}>(
      'SELECT id, password_hash, is_active FROM users WHERE id = $1 LIMIT 1',
      [req.user.id],
    );

    if (userRes.rows.length === 0 || !userRes.rows[0].is_active) {
      throw new ApiError(401, 'Account is unavailable.', 'UNAUTHORIZED');
    }

    const valid = await verifyPassword(currentPassword, userRes.rows[0].password_hash);
    if (!valid) {
      throw new ApiError(400, 'Current password is incorrect.', 'INVALID_CURRENT_PASSWORD');
    }

    const nextHash = await hashPassword(newPassword);

    const revokedOtherSessions = await withTransaction(async (client) => {
      await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [nextHash, req.user!.id]);
      const revokeRes = await client.query(
        `UPDATE user_sessions
         SET revoked_at = NOW()
         WHERE user_id = $1
           AND id <> $2
           AND revoked_at IS NULL`,
        [req.user!.id, req.user!.sessionId],
      );
      return revokeRes.rowCount || 0;
    });

    res.status(200).json({
      updated: true,
      revokedOtherSessions,
      message: 'Password updated successfully.',
    });
  } catch (err) {
    next(err);
  }
}
