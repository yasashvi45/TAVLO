import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {
  type DatabaseInspectionResult,
  DatabaseNotConfiguredError,
  getDbPool,
  inspectDatabaseState,
  REQUIRED_TABLES,
  withTransaction,
} from '../config/db.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface MigrationExecutionResult {
  executed: boolean;
  skipped: boolean;
  before: DatabaseInspectionResult;
  after: DatabaseInspectionResult;
}

export async function runMigration(options: {closePool?: boolean} = {}): Promise<MigrationExecutionResult> {
  const closePool = options.closePool ?? true;
  const pool = getDbPool();
  if (!pool) {
    throw new DatabaseNotConfiguredError();
  }

  const migrationPath = path.resolve(__dirname, 'migrations', '001_tavlo_schema.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');

  try {
    const before = await inspectDatabaseState();
    console.log(
      `[TAVLO Migrate] Connected to ${before.database}. Existing tables (${before.existingTableCount}): ${before.existingTables.join(', ') || 'none'}`,
    );
    console.log(`[TAVLO Migrate] Missing required tables: ${before.missingTables.join(', ') || 'none'}`);

    const requiredSet = new Set<string>(REQUIRED_TABLES);
    const unexpectedTables = before.existingTables.filter((name) => !requiredSet.has(name));

    if (unexpectedTables.length > 0) {
      throw new Error(
        `Refusing to run migration: unexpected non-TAVLO table(s) found in public schema (${unexpectedTables.join(', ')}).`,
      );
    }

    if (before.existingTableCount > 0 && !before.schemaReady) {
      throw new Error(
        `Refusing to run migration: database is partially initialized. Existing tables: ${before.existingTables.join(', ')}; missing tables: ${before.missingTables.join(', ')}.`,
      );
    }

    if (before.schemaReady) {
      console.log(
        `[TAVLO Migrate] All ${REQUIRED_TABLES.length} required TAVLO tables already exist. Skipping migration.`,
      );
      return {
        executed: false,
        skipped: true,
        before,
        after: before,
      };
    }

    await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(842902)');
      await client.query(sql);
    });

    await applyIncrementalMigrations();

    const after = await inspectDatabaseState();
    console.log(
      `[TAVLO Migrate] Migration completed. Schema ready: ${after.schemaReady}. Tables (${after.existingTableCount}): ${after.existingTables.join(', ')}`,
    );

    return {
      executed: true,
      skipped: false,
      before,
      after,
    };
  } finally {
    if (closePool) {
      await pool.end();
    }
  }
}

export async function applyIncrementalMigrations(): Promise<{applied: string[]}> {
  const pool = getDbPool();
  if (!pool) {
    return {applied: []};
  }

  const before = await inspectDatabaseState();
  if (!before.schemaReady) {
    // Base 001 tables do not exist yet; never auto-initialize base schema
    return {applied: []};
  }

  const incrementalMigrations = [
    {version: '002', filename: '002_marketplace_expansion.sql'},
    {version: '003', filename: '003_city_ops_support_perf.sql'},
    {version: '004', filename: '004_directory_catalogue_demo.sql'},
    {version: '005', filename: '005_tavlo_points_personalization_perf.sql'},
    {version: '006', filename: '006_demo_isolation_security.sql'},
    {version: '007', filename: '007_demo_sandbox_parity.sql'},
    {version: '008', filename: '008_fix_enum_constraints.sql'},
  ];

  const appliedVersions: string[] = [];

  await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(842903)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const appliedRes = await client.query<{version: string}>(
      `SELECT version FROM schema_migrations`,
    );
    const appliedSet = new Set(appliedRes.rows.map((r) => r.version));

    for (const mig of incrementalMigrations) {
      if (appliedSet.has(mig.version)) {
        continue;
      }
      const migPath = path.resolve(__dirname, 'migrations', mig.filename);
      if (!fs.existsSync(migPath)) {
        continue;
      }
      const sql = fs.readFileSync(migPath, 'utf8');
      await client.query(sql);
      appliedVersions.push(mig.version);
      console.log(`[TAVLO Migrate] Applied incremental migration ${mig.filename}.`);
    }
  });

  return {applied: appliedVersions};
}

const isDirectExecution =
  !process.env.VERCEL &&
  !process.env.AWS_LAMBDA_FUNCTION_NAME &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  runMigration({closePool: true})
    .then(async (res) => {
      if (res.skipped && res.after.schemaReady) {
        // Pool closed above only if closePool: true; re-open safely via applyIncrementalMigrations if CLI runs on existing 001 DB
      }
    })
    .catch((err) => {
      console.error('[TAVLO Migrate] Failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
