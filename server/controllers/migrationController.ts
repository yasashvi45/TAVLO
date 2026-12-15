import crypto from 'crypto';
import type {NextFunction, Request, Response} from 'express';
import {inspectDatabaseState} from '../config/db.ts';
import {
  envConfig,
  getNeonReadiness,
  hasAdminBootstrapKey,
  hasMigrationRunnerKey,
  hasPersistentPickupCodeSecret,
} from '../config/env.ts';
import {runMigration} from '../db/migrate.ts';
import {ApiError} from '../middleware/errorHandler.ts';

let migrationInFlight = false;
let migrationRunnerDisabled = false;

function timingSafeEqualSecret(provided: string, expected: string): boolean {
  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

function extractMigrationKey(req: Request): string {
  const headerKey = req.headers['x-migration-runner-key'];
  if (typeof headerKey === 'string' && headerKey.trim().length > 0) {
    return headerKey.trim();
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice('Bearer '.length).trim();
  }

  return '';
}

export async function runOneTimeMigration(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (migrationRunnerDisabled) {
      throw new ApiError(
        410,
        'The temporary migration runner has been disabled after schema initialization.',
        'MIGRATION_RUNNER_DISABLED',
      );
    }

    if (!hasMigrationRunnerKey()) {
      throw new ApiError(
        503,
        'MIGRATION_RUNNER_KEY must be configured in server environment secrets before running migration.',
        'MIGRATION_RUNNER_KEY_NOT_CONFIGURED',
      );
    }

    const suppliedKey = extractMigrationKey(req);
    if (!suppliedKey || !timingSafeEqualSecret(suppliedKey, envConfig.migrationRunnerKey)) {
      throw new ApiError(403, 'Invalid or missing migration runner key.', 'INVALID_MIGRATION_KEY');
    }

    const missingSecrets: string[] = [];
    if (!getNeonReadiness().configured) missingSecrets.push('DATABASE_URL');
    if (!hasPersistentPickupCodeSecret()) missingSecrets.push('PICKUP_CODE_SECRET');
    if (!hasAdminBootstrapKey()) missingSecrets.push('ADMIN_BOOTSTRAP_KEY');

    if (missingSecrets.length > 0) {
      throw new ApiError(
        503,
        `Cannot execute migration until required server secrets are configured: ${missingSecrets.join(', ')}.`,
        'REQUIRED_SECRETS_MISSING',
      );
    }

    if (migrationInFlight) {
      throw new ApiError(
        409,
        'A migration execution is already in progress. Concurrent requests are blocked.',
        'MIGRATION_IN_PROGRESS',
      );
    }

    migrationInFlight = true;
    try {
      const preCheck = await inspectDatabaseState();
      if (preCheck.schemaReady) {
        migrationRunnerDisabled = true;
        throw new ApiError(
          410,
          'Database schema is already initialized. Temporary migration runner is now disabled.',
          'MIGRATION_RUNNER_DISABLED',
        );
      }

      if (preCheck.existingTableCount > 0) {
        throw new ApiError(
          409,
          `Refusing initial migration: public schema is not empty (${preCheck.existingTableCount} existing table(s) found).`,
          'SCHEMA_NOT_EMPTY',
        );
      }

      const result = await runMigration({closePool: false});
      migrationRunnerDisabled = true;

      res.status(200).json({
        migrated: result.executed,
        runnerDisabled: true,
        database: result.after.database,
        before: {
          existingTableCount: result.before.existingTableCount,
          schemaReady: result.before.schemaReady,
        },
        after: {
          existingTableCount: result.after.existingTableCount,
          existingTables: result.after.existingTables,
          missingTables: result.after.missingTables,
          schemaReady: result.after.schemaReady,
        },
      });
    } finally {
      migrationInFlight = false;
    }
  } catch (err) {
    if (err instanceof ApiError) {
      next(err);
      return;
    }
    if (err instanceof Error && err.message.startsWith('Refusing to run migration:')) {
      next(new ApiError(409, err.message, 'MIGRATION_PREFLIGHT_FAILED'));
      return;
    }
    next(err);
  }
}
