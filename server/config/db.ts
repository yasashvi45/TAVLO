import pg, {
  type Pool as PgPool,
  type PoolClient,
  type QueryResult,
  type QueryResultRow,
} from 'pg';
import {envConfig, getNeonReadiness} from './env.ts';

const {Pool} = pg;

const globalForDb = globalThis as typeof globalThis & {
  __tavloPgPool?: PgPool | null;
};

let pool: PgPool | null = globalForDb.__tavloPgPool ?? null;

export const REQUIRED_TABLES = [
  'users',
  'user_sessions',
  'customer_profiles',
  'businesses',
  'food_listings',
  'reservations',
  'pickup_codes',
  'pickup_verification_logs',
] as const;

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super('DATABASE_URL is not configured in server environment variables.');
    this.name = 'DatabaseNotConfiguredError';
  }
}

export function getDbPool(): PgPool | null {
  const {configured} = getNeonReadiness();
  if (!configured) {
    return null;
  }

  if (!pool) {
    pool = new Pool({
      connectionString: envConfig.databaseUrl,
      ssl: envConfig.databaseUrl.includes('sslmode=disable')
        ? false
        : {rejectUnauthorized: true},
      max: envConfig.isServerless ? 3 : 10,
      idleTimeoutMillis: envConfig.isServerless ? 10000 : 30000,
      connectionTimeoutMillis: 10000,
      allowExitOnIdle: envConfig.isServerless,
    });

    pool.on('error', (err) => {
      console.error('[TAVLO DB Pool Error]', err.message);
    });

    globalForDb.__tavloPgPool = pool;
  }

  return pool;
}

export async function queryDb<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<QueryResult<T>> {
  const dbPool = getDbPool();
  if (!dbPool) {
    throw new DatabaseNotConfiguredError();
  }
  return dbPool.query<T>(sql, params);
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const dbPool = getDbPool();
  if (!dbPool) {
    throw new DatabaseNotConfiguredError();
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failure when connection already dropped
    }
    throw err;
  } finally {
    client.release();
  }
}

export interface DatabaseInspectionResult {
  connected: boolean;
  database: string;
  serverTime: string;
  existingTableCount: number;
  existingTables: string[];
  missingTables: string[];
  schemaReady: boolean;
}

export async function inspectDatabaseState(): Promise<DatabaseInspectionResult> {
  const timeResult = await queryDb<{server_time: Date; database_name: string}>(
    'SELECT NOW() AS server_time, current_database() AS database_name',
  );

  const tablesResult = await queryDb<{table_name: string}>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC`,
  );

  const existingTables = tablesResult.rows.map((item) => item.table_name);
  const existingSet = new Set(existingTables);
  const missingTables = REQUIRED_TABLES.filter((name) => !existingSet.has(name));
  const row = timeResult.rows[0];

  return {
    connected: true,
    database: row?.database_name || 'unknown',
    serverTime: row?.server_time ? new Date(row.server_time).toISOString() : new Date().toISOString(),
    existingTableCount: existingTables.length,
    existingTables,
    missingTables,
    schemaReady: missingTables.length === 0,
  };
}
