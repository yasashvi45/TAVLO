import type {NextFunction, Request, Response} from 'express';
import type {PoolClient} from 'pg';
import {queryDb, withTransaction} from '../../config/db.ts';
import type {AuthenticatedRequest} from '../../middleware/auth.ts';
import {ApiError} from '../../middleware/errorHandler.ts';
import {ensureDemoEnvironmentIfMissing} from '../../services/rajaLaunchSeedService.ts';
import {
  assertDemoMutationCsrf,
  resolveDemoSessionFromRequest,
  type DemoRole,
} from '../demoController.ts';

export interface DemoSandboxRequest extends AuthenticatedRequest {
  demoRole?: DemoRole;
}

export interface SandboxCategory {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  iconName: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
}

export interface SandboxSubcategory {
  id: string;
  categoryId: string;
  name: string;
  slug: string;
  sortOrder: number;
  isActive: boolean;
}

export interface SandboxCategoriesState {
  categories: SandboxCategory[];
  subcategories: SandboxSubcategory[];
}

export interface SandboxLocation {
  id: string;
  parentId: string | null;
  level: string;
  name: string;
  slug: string;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
  isActive: boolean;
  createdAt: string;
}

export interface SandboxCity {
  id: string;
  country: string;
  state: string;
  district: string | null;
  cityName: string;
  canonicalSlug: string;
  aliases: string[];
  latitude: number;
  longitude: number;
  defaultRadiusKm: number;
  currencyCode: string;
  isOperational: boolean;
  launchedAt: string | null;
  notes: string | null;
}

export interface SandboxPointsConfig {
  id: string;
  pointsPerCompletedOrder: number;
  pointsPer100Inr: number;
  referralBonusPoints: number;
  minOrderCentsForPoints: number;
  updatedAt: string;
}

export interface SandboxWaitlistEntry {
  id: string;
  cityName: string;
  stateName: string | null;
  locality: string | null;
  area?: string | null;
  email: string;
  createdAt: string;
}

export interface SandboxDirectoryEntry {
  id: string;
  canonicalKey: string;
  businessName: string;
  legalName: string;
  category: string;
  streetAddress: string;
  formattedAddress: string | null;
  area: string;
  city: string;
  state: string;
  country: string;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
  placeId: string | null;
  geocodeSource: string | null;
  locationVerificationStatus: string;
  directoryStatus: string;
  displayPhonePublic: string | null;
  sourceUrl: string | null;
  sourceEvidenceNote: string | null;
  claimedBusinessId: string | null;
  catalogueCount: number;
  updatedAt: string;
}

export interface SandboxAuditLog {
  id: string;
  adminName: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

const DEMO_EMAIL_BY_ROLE: Record<DemoRole, string> = {
  CUSTOMER: 'demo-customer@tavlo.local',
  BUSINESS: 'demo-partner@tavlo.local',
  ADMIN: 'demo-admin@tavlo.local',
};

export async function attachDemoActor(
  req: DemoSandboxRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const session = resolveDemoSessionFromRequest(req);
    if (!session) {
      throw new ApiError(
        401,
        'An active demo session is required. Open Get Started to launch a demo role.',
        'DEMO_SESSION_REQUIRED',
      );
    }

    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) {
      assertDemoMutationCsrf(req);
    }

    await ensureDemoEnvironmentIfMissing();

    const email = DEMO_EMAIL_BY_ROLE[session.role];
    const userRes = await queryDb<{
      id: string;
      email: string;
      full_name: string;
      role: 'CUSTOMER' | 'BUSINESS' | 'ADMIN';
      is_active: boolean;
    }>(
      `SELECT id, email, full_name, role, is_active
       FROM users
       WHERE LOWER(email) = LOWER($1)
         AND COALESCE(is_demo, FALSE) = TRUE
       LIMIT 1`,
      [email],
    );

    if (userRes.rows.length === 0) {
      throw new ApiError(500, 'Demo sandbox account could not be initialized.', 'DEMO_ACTOR_MISSING');
    }

    const row = userRes.rows[0];
    req.demoRole = session.role;
    req.user = {
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      sessionId: `demo:${session.role.toLowerCase()}`,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireDemoRole(...roles: DemoRole[]) {
  return (req: DemoSandboxRequest, _res: Response, next: NextFunction): void => {
    if (!req.demoRole || !roles.includes(req.demoRole)) {
      next(
        new ApiError(
          403,
          `This action requires a ${roles.join(' or ')} demo session.`,
          'DEMO_ROLE_FORBIDDEN',
        ),
      );
      return;
    }
    next();
  };
}

export async function getSandboxState<T>(key: string, fallback: T, client?: PoolClient): Promise<T> {
  const exec = client
    ? (sql: string, params?: unknown[]) => client.query(sql, params)
    : (sql: string, params?: unknown[]) => queryDb(sql, params);
  const res = await exec(`SELECT payload FROM demo_sandbox_state WHERE sandbox_key = $1 LIMIT 1`, [key]);
  const payload = (res.rows[0] as {payload?: T} | undefined)?.payload;
  return payload !== undefined && payload !== null ? payload : fallback;
}

export async function setSandboxState<T>(key: string, payload: T, client?: PoolClient): Promise<void> {
  const exec = client
    ? (sql: string, params?: unknown[]) => client.query(sql, params)
    : (sql: string, params?: unknown[]) => queryDb(sql, params);
  await exec(
    `INSERT INTO demo_sandbox_state (sandbox_key, payload, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (sandbox_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
    [key, JSON.stringify(payload)],
  );
}

export async function updateSandboxState<T>(
  key: string,
  fallback: T,
  updater: (current: T) => T,
): Promise<T> {
  return withTransaction(async (client) => {
    const res = await client.query<{payload: T}>(
      `SELECT payload FROM demo_sandbox_state WHERE sandbox_key = $1 FOR UPDATE`,
      [key],
    );
    const current = res.rows[0]?.payload !== undefined && res.rows[0]?.payload !== null ? res.rows[0].payload : fallback;
    const nextVal = updater(current);
    await setSandboxState(key, nextVal, client);
    return nextVal;
  });
}

export async function appendDemoAuditLog(input: {
  adminName: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  const entry: SandboxAuditLog = {
    id: crypto.randomUUID(),
    adminName: input.adminName,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId ?? null,
    details: input.details || {},
    createdAt: new Date().toISOString(),
  };
  await updateSandboxState<SandboxAuditLog[]>('audit_logs', [], (logs) => [entry, ...(Array.isArray(logs) ? logs : [])].slice(0, 80));
}

export async function getSandboxCityCoverage(requestedCity?: string | null) {
  const cities = await getSandboxState<SandboxCity[]>('cities', []);
  const operationalCities = cities.filter((c) => c.isOperational);
  const upcomingCities = cities.filter((c) => !c.isOperational);
  const defaultCity = operationalCities[0] || cities[0] || null;

  const raw = (requestedCity || '').trim().toLowerCase();
  if (!raw || raw === 'all' || raw === 'rajahmundry' || raw === 'rajamahendravaram') {
    const matched =
      operationalCities.find((c) => c.canonicalSlug === 'rajahmundry' || c.cityName.toLowerCase().includes('rajahmundry')) ||
      defaultCity;
    return {
      supported: true,
      matchedCity: matched,
      operationalCities,
      upcomingCities,
      defaultCity,
      message: null as string | null,
    };
  }

  const matchedOp = operationalCities.find(
    (c) =>
      c.cityName.toLowerCase() === raw ||
      c.canonicalSlug.toLowerCase() === raw ||
      c.aliases.some((a) => a.toLowerCase() === raw),
  );
  if (matchedOp) {
    return {
      supported: true,
      matchedCity: matchedOp,
      operationalCities,
      upcomingCities,
      defaultCity,
      message: null as string | null,
    };
  }

  const matchedUp = upcomingCities.find(
    (c) =>
      c.cityName.toLowerCase() === raw ||
      c.canonicalSlug.toLowerCase() === raw ||
      c.aliases.some((a) => a.toLowerCase() === raw),
  );

  return {
    supported: false,
    matchedCity: matchedUp || null,
    operationalCities,
    upcomingCities,
    defaultCity,
    message: matchedUp
      ? `${matchedUp.cityName} is coming soon in this sandbox! Active demo stores are currently seeded in ${defaultCity?.cityName || 'Rajahmundry'}.`
      : `We haven't launched in "${requestedCity}" yet. Explore active demo stores in ${defaultCity?.cityName || 'Rajahmundry'} or join the waitlist.`,
  };
}

export async function getOwnedDemoBusiness(userId: string) {
  const res = await queryDb<{
    id: string;
    owner_user_id: string;
    business_name: string;
    display_name: string | null;
    category: string;
    description: string | null;
    contact_phone: string | null;
    fssai_license_number: string | null;
    street_address: string;
    pickup_street_address: string | null;
    neighborhood: string;
    area: string | null;
    city: string;
    district: string | null;
    state: string | null;
    country: string;
    landmark: string | null;
    postal_code: string | null;
    latitude: number | null;
    longitude: number | null;
    pickup_latitude: number | null;
    pickup_longitude: number | null;
    pickup_instructions: string | null;
    google_place_id: string | null;
    verification_status: string;
    approval_status: string;
    rejection_reason: string | null;
    is_suspended: boolean;
    suspension_reason: string | null;
    is_demo: boolean;
    location_verification_status: string | null;
    geocode_source: string | null;
    formatted_address: string | null;
    created_at: string;
  }>(
    `SELECT * FROM businesses WHERE owner_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`,
    [userId],
  );
  if (res.rows.length === 0) {
    throw new ApiError(404, 'Demo business profile not found.', 'BUSINESS_NOT_FOUND');
  }
  return res.rows[0];
}

export function buildDemoRegionFilter(
  query: Record<string, unknown>,
  alias = 'b',
  startIndex = 1,
): {clause: string; params: unknown[]} {
  const str = (v: unknown, max = 120) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
  const country = str(query.country, 80);
  const state = str(query.state, 80);
  const city = str(query.city, 120);
  const area = str(query.area, 120);

  const conds: string[] = [`COALESCE(${alias}.is_demo, FALSE) = TRUE`];
  const params: unknown[] = [];

  if (country && country !== 'All') {
    params.push(country);
    conds.push(`LOWER(${alias}.country) = LOWER($${startIndex + params.length - 1})`);
  }
  if (state && state !== 'All') {
    params.push(state);
    conds.push(`LOWER(COALESCE(${alias}.state, '')) = LOWER($${startIndex + params.length - 1})`);
  }
  if (city && city !== 'All') {
    params.push(city);
    conds.push(`LOWER(${alias}.city) = LOWER($${startIndex + params.length - 1})`);
  }
  if (area && area !== 'All') {
    params.push(area);
    conds.push(
      `LOWER(COALESCE(${alias}.area, ${alias}.neighborhood)) = LOWER($${startIndex + params.length - 1})`,
    );
  }

  return {
    clause: conds.join(' AND '),
    params,
  };
}

export function resolveDemoRequestUser(req: Request) {
  return (req as DemoSandboxRequest).user!;
}
