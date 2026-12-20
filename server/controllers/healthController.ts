import type {Request, Response} from 'express';
import {DatabaseNotConfiguredError, inspectDatabaseState} from '../config/db.ts';
import {
  envConfig,
  getActivePrivateStorageMode,
  getActivePublicStorageMode,
  getActiveStorageMode,
  getNeonReadiness,
  hasAdminBootstrapKey,
  hasMigrationRunnerKey,
  hasPersistentPickupCodeSecret,
  isPersistentStorageConfigured,
} from '../config/env.ts';

export async function getHealthStatus(_req: Request, res: Response): Promise<void> {
  const neon = getNeonReadiness();

  let schemaReady = false;
  let missingTables: string[] = [];
  let connected = false;

  if (neon.configured) {
    try {
      const inspection = await inspectDatabaseState();
      connected = inspection.connected;
      schemaReady = inspection.schemaReady;
      missingTables = inspection.missingTables;
    } catch {
      connected = false;
      schemaReady = false;
    }
  }

  res.status(200).json({
    status: 'ok',
    service: 'tavlo-api',
    database: {
      configured: neon.configured,
      sslRequired: neon.sslRequired,
      connected,
      schemaReady,
      missingTableCount: missingTables.length,
    },
    security: {
      pickupCodeSecretConfigured: hasPersistentPickupCodeSecret(),
      adminBootstrapKeyConfigured: hasAdminBootstrapKey(),
      migrationRunnerKeyConfigured: hasMigrationRunnerKey(),
    },
    storage: {
      mode: getActiveStorageMode(),
      persistentConfigured: isPersistentStorageConfigured(),
      publicMode: getActivePublicStorageMode(),
      publicConfigured: getActivePublicStorageMode() !== 'unconfigured',
      privateMode: getActivePrivateStorageMode(),
      privateConfigured: getActivePrivateStorageMode() !== 'unconfigured',
    },
    notifications: {
      mode: envConfig.isServerless ? 'polling' : 'sse',
    },
  });
}

export async function getDatabaseHealthTest(_req: Request, res: Response): Promise<void> {
  const neon = getNeonReadiness();
  if (!neon.configured) {
    res.status(503).json({
      connected: false,
      schemaReady: false,
      code: 'DATABASE_NOT_CONFIGURED',
      error: 'DATABASE_URL secret is not configured in the server environment yet.',
    });
    return;
  }

  try {
    const inspection = await inspectDatabaseState();
    res.status(200).json({
      connected: inspection.connected,
      database: inspection.database,
      serverTime: inspection.serverTime,
      existingTableCount: inspection.existingTableCount,
      existingTables: envConfig.isProduction ? undefined : inspection.existingTables,
      missingTables: inspection.missingTables,
      schemaReady: inspection.schemaReady,
    });
  } catch (err) {
    if (err instanceof DatabaseNotConfiguredError) {
      res.status(503).json({
        connected: false,
        schemaReady: false,
        code: 'DATABASE_NOT_CONFIGURED',
        error: 'DATABASE_URL secret is not configured in the server environment yet.',
      });
      return;
    }

    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as {code?: unknown}).code || '')
        : '';
    console.error('[TAVLO DB Health Check Failed]', pgCode || 'CONNECTION_ERROR');

    res.status(503).json({
      connected: false,
      schemaReady: false,
      code: 'DATABASE_CONNECTION_FAILED',
      error: 'Unable to connect to PostgreSQL database. Verify your DATABASE_URL secret and SSL settings.',
    });
  }
}
