import dotenv from 'dotenv';

dotenv.config();

const rawPort = Number(process.env.PORT ?? '3000');

export interface ServerConfig {
  port: number;
  nodeEnv: string;
  isProduction: boolean;
  isServerless: boolean;
  appUrl: string;
  databaseUrl: string;
  pickupCodeSecret: string;
  demoSessionSecret: string;
  adminBootstrapKey: string;
  migrationRunnerKey: string;
  googleMapsApiKey: string;
  storageProvider: string;
  publicBlobReadWriteToken: string;
  privateBlobReadWriteToken: string;
}

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

export const envConfig: ServerConfig = {
  port: Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  isServerless,
  appUrl: (process.env.APP_URL || '').trim(),
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
  pickupCodeSecret: (process.env.PICKUP_CODE_SECRET || '').trim(),
  demoSessionSecret: (process.env.DEMO_SESSION_SECRET || '').trim(),
  adminBootstrapKey: (process.env.ADMIN_BOOTSTRAP_KEY || '').trim(),
  migrationRunnerKey: (process.env.MIGRATION_RUNNER_KEY || '').trim(),
  googleMapsApiKey: (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '').trim(),
  storageProvider: (process.env.STORAGE_PROVIDER || '').trim().toLowerCase(),
  // Public food listing images only; falls back to BLOB_READ_WRITE_TOKEN for compatibility
  publicBlobReadWriteToken: (
    process.env.PUBLIC_BLOB_READ_WRITE_TOKEN ||
    process.env.BLOB_READ_WRITE_TOKEN ||
    ''
  ).trim(),
  // Sensitive verification docs & support attachments ONLY; never falls back to a public store token
  privateBlobReadWriteToken: (process.env.PRIVATE_BLOB_READ_WRITE_TOKEN || '').trim(),
};

function isValidPostgresUrl(value: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'postgresql:' || parsed.protocol === 'postgres:';
  } catch {
    return false;
  }
}

export interface NeonReadiness {
  configured: boolean;
  sslRequired: boolean;
}

export function getNeonReadiness(): NeonReadiness {
  const configured = isValidPostgresUrl(envConfig.databaseUrl);
  let sslRequired = false;
  if (configured) {
    try {
      const parsed = new URL(envConfig.databaseUrl);
      sslRequired = parsed.searchParams.get('sslmode') === 'require';
    } catch {
      sslRequired = false;
    }
  }
  return {
    configured,
    sslRequired,
  };
}

export function hasPersistentPickupCodeSecret(): boolean {
  return envConfig.pickupCodeSecret.length > 0;
}

export function hasAdminBootstrapKey(): boolean {
  return envConfig.adminBootstrapKey.length > 0;
}

export function hasMigrationRunnerKey(): boolean {
  return envConfig.migrationRunnerKey.length > 0;
}

export type ActiveStorageMode = 'vercel-blob' | 'local' | 'unconfigured';

export function getActivePublicStorageMode(): ActiveStorageMode {
  if (envConfig.storageProvider === 'blob' || (!envConfig.storageProvider && envConfig.publicBlobReadWriteToken)) {
    return envConfig.publicBlobReadWriteToken ? 'vercel-blob' : 'unconfigured';
  }
  if (envConfig.storageProvider === 'local') {
    return envConfig.isServerless ? 'unconfigured' : 'local';
  }
  return envConfig.isServerless ? 'unconfigured' : 'local';
}

export function getActivePrivateStorageMode(): ActiveStorageMode {
  if (envConfig.storageProvider === 'blob' || (!envConfig.storageProvider && envConfig.privateBlobReadWriteToken)) {
    return envConfig.privateBlobReadWriteToken ? 'vercel-blob' : 'unconfigured';
  }
  if (envConfig.storageProvider === 'local') {
    return envConfig.isServerless ? 'unconfigured' : 'local';
  }
  return envConfig.isServerless ? 'unconfigured' : 'local';
}

// Legacy alias scoped to private storage so demo doc seeding never assumes a public store is safe
export function getActiveStorageMode(): ActiveStorageMode {
  return getActivePrivateStorageMode();
}

export function isPersistentStorageConfigured(): boolean {
  return getActivePrivateStorageMode() !== 'unconfigured';
}
