var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// server/config/env.ts
import dotenv from "dotenv";
function isValidPostgresUrl(value) {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "postgresql:" || parsed.protocol === "postgres:";
  } catch {
    return false;
  }
}
function getNeonReadiness() {
  const configured = isValidPostgresUrl(envConfig.databaseUrl);
  let sslRequired = false;
  if (configured) {
    try {
      const parsed = new URL(envConfig.databaseUrl);
      sslRequired = parsed.searchParams.get("sslmode") === "require";
    } catch {
      sslRequired = false;
    }
  }
  return {
    configured,
    sslRequired
  };
}
function hasPersistentPickupCodeSecret() {
  return envConfig.pickupCodeSecret.length > 0;
}
function hasAdminBootstrapKey() {
  return envConfig.adminBootstrapKey.length > 0;
}
function hasMigrationRunnerKey() {
  return envConfig.migrationRunnerKey.length > 0;
}
function getActivePublicStorageMode() {
  if (envConfig.storageProvider === "blob" || !envConfig.storageProvider && envConfig.publicBlobReadWriteToken) {
    return envConfig.publicBlobReadWriteToken ? "vercel-blob" : "unconfigured";
  }
  if (envConfig.storageProvider === "local") {
    return envConfig.isServerless ? "unconfigured" : "local";
  }
  return envConfig.isServerless ? "unconfigured" : "local";
}
function getActivePrivateStorageMode() {
  if (envConfig.storageProvider === "blob" || !envConfig.storageProvider && envConfig.privateBlobReadWriteToken) {
    return envConfig.privateBlobReadWriteToken ? "vercel-blob" : "unconfigured";
  }
  if (envConfig.storageProvider === "local") {
    return envConfig.isServerless ? "unconfigured" : "local";
  }
  return envConfig.isServerless ? "unconfigured" : "local";
}
function getActiveStorageMode() {
  return getActivePrivateStorageMode();
}
function isPersistentStorageConfigured() {
  return getActivePrivateStorageMode() !== "unconfigured";
}
var rawPort, isServerless, envConfig;
var init_env = __esm({
  "server/config/env.ts"() {
    dotenv.config();
    rawPort = Number(process.env.PORT ?? "3000");
    isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    envConfig = {
      port: Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3e3,
      nodeEnv: process.env.NODE_ENV || "development",
      isProduction: process.env.NODE_ENV === "production",
      isServerless,
      appUrl: (process.env.APP_URL || "").trim(),
      databaseUrl: (process.env.DATABASE_URL || "").trim(),
      pickupCodeSecret: (process.env.PICKUP_CODE_SECRET || "").trim(),
      demoSessionSecret: (process.env.DEMO_SESSION_SECRET || "").trim(),
      adminBootstrapKey: (process.env.ADMIN_BOOTSTRAP_KEY || "").trim(),
      migrationRunnerKey: (process.env.MIGRATION_RUNNER_KEY || "").trim(),
      googleMapsApiKey: (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || "").trim(),
      storageProvider: (process.env.STORAGE_PROVIDER || "").trim().toLowerCase(),
      // Public food listing images only; falls back to BLOB_READ_WRITE_TOKEN for compatibility
      publicBlobReadWriteToken: (process.env.PUBLIC_BLOB_READ_WRITE_TOKEN || process.env.BLOB_READ_WRITE_TOKEN || "").trim(),
      // Sensitive verification docs & support attachments ONLY; never falls back to a public store token
      privateBlobReadWriteToken: (process.env.PRIVATE_BLOB_READ_WRITE_TOKEN || "").trim()
    };
  }
});

// server/config/db.ts
var db_exports = {};
__export(db_exports, {
  DatabaseNotConfiguredError: () => DatabaseNotConfiguredError,
  REQUIRED_TABLES: () => REQUIRED_TABLES,
  getDbPool: () => getDbPool,
  inspectDatabaseState: () => inspectDatabaseState,
  queryDb: () => queryDb,
  withTransaction: () => withTransaction
});
import pg from "pg";
function getDbPool() {
  const { configured } = getNeonReadiness();
  if (!configured) {
    return null;
  }
  if (!pool) {
    pool = new Pool({
      connectionString: envConfig.databaseUrl,
      ssl: envConfig.databaseUrl.includes("sslmode=disable") ? false : { rejectUnauthorized: true },
      max: envConfig.isServerless ? 3 : 10,
      idleTimeoutMillis: envConfig.isServerless ? 1e4 : 3e4,
      connectionTimeoutMillis: 1e4,
      allowExitOnIdle: envConfig.isServerless
    });
    pool.on("error", (err) => {
      console.error("[TAVLO DB Pool Error]", err.message);
    });
    globalForDb.__tavloPgPool = pool;
  }
  return pool;
}
async function queryDb(sql, params = []) {
  const dbPool = getDbPool();
  if (!dbPool) {
    throw new DatabaseNotConfiguredError();
  }
  return dbPool.query(sql, params);
}
async function withTransaction(fn) {
  const dbPool = getDbPool();
  if (!dbPool) {
    throw new DatabaseNotConfiguredError();
  }
  const client = await dbPool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
    }
    throw err;
  } finally {
    client.release();
  }
}
async function inspectDatabaseState() {
  const timeResult = await queryDb(
    "SELECT NOW() AS server_time, current_database() AS database_name"
  );
  const tablesResult = await queryDb(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC`
  );
  const existingTables = tablesResult.rows.map((item) => item.table_name);
  const existingSet = new Set(existingTables);
  const missingTables = REQUIRED_TABLES.filter((name) => !existingSet.has(name));
  const row = timeResult.rows[0];
  return {
    connected: true,
    database: row?.database_name || "unknown",
    serverTime: row?.server_time ? new Date(row.server_time).toISOString() : (/* @__PURE__ */ new Date()).toISOString(),
    existingTableCount: existingTables.length,
    existingTables,
    missingTables,
    schemaReady: missingTables.length === 0
  };
}
var Pool, globalForDb, pool, REQUIRED_TABLES, DatabaseNotConfiguredError;
var init_db = __esm({
  "server/config/db.ts"() {
    init_env();
    ({ Pool } = pg);
    globalForDb = globalThis;
    pool = globalForDb.__tavloPgPool ?? null;
    REQUIRED_TABLES = [
      "users",
      "user_sessions",
      "customer_profiles",
      "businesses",
      "food_listings",
      "reservations",
      "pickup_codes",
      "pickup_verification_logs"
    ];
    DatabaseNotConfiguredError = class extends Error {
      constructor() {
        super("DATABASE_URL is not configured in server environment variables.");
        this.name = "DatabaseNotConfiguredError";
      }
    };
  }
});

// server/app.ts
import fs3 from "fs";
import path3 from "path";
import express from "express";

// server/routes/index.ts
import { Router as Router14 } from "express";

// server/controllers/listingsController.ts
init_db();
init_env();

// server/middleware/errorHandler.ts
init_db();

// server/utils/crypto.ts
init_env();
import crypto2 from "crypto";
import { promisify } from "util";
var scryptAsync = promisify(crypto2.scrypt);
var PICKUP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
var PickupSecretNotConfiguredError = class extends Error {
  constructor() {
    super("PICKUP_CODE_SECRET must be configured in server environment secrets before pickup-code operations can run.");
    this.name = "PickupSecretNotConfiguredError";
  }
};
function requirePickupCodeSecret() {
  if (!hasPersistentPickupCodeSecret()) {
    throw new PickupSecretNotConfiguredError();
  }
  return envConfig.pickupCodeSecret;
}
async function hashPassword(password) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derivedKey = await scryptAsync(password, salt, 64);
  return `scrypt$${salt}$${derivedKey.toString("hex")}`;
}
async function verifyPassword(password, storedHash) {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  try {
    const expectedBuf = Buffer.from(expectedHex, "hex");
    const actualBuf = await scryptAsync(password, salt, expectedBuf.length);
    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto2.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}
function generateSessionToken() {
  return crypto2.randomBytes(32).toString("hex");
}
function hashSessionToken(rawToken) {
  return crypto2.createHash("sha256").update(rawToken).digest("hex");
}
function normalizePickupCode(code) {
  return code.trim().toUpperCase();
}
function generatePickupCode() {
  const bytes = crypto2.randomBytes(6);
  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix += PICKUP_ALPHABET[bytes[i] % PICKUP_ALPHABET.length];
  }
  return `TVL-${suffix}`;
}
function hashPickupCode(businessId, rawCode) {
  const secret = requirePickupCodeSecret();
  const normalized = normalizePickupCode(rawCode);
  return crypto2.createHmac("sha256", secret).update(`${businessId}:${normalized}`).digest("hex");
}
function getEncryptionKey(secret) {
  return crypto2.createHash("sha256").update(secret).digest();
}
function encryptPickupCode(rawCode) {
  const secret = requirePickupCodeSecret();
  const iv = crypto2.randomBytes(12);
  const cipher = crypto2.createCipheriv("aes-256-gcm", getEncryptionKey(secret), iv);
  const encrypted = Buffer.concat([
    cipher.update(normalizePickupCode(rawCode), "utf8"),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}
function decryptPickupCode(ciphertext) {
  if (!hasPersistentPickupCodeSecret()) {
    return null;
  }
  const parts = ciphertext.split(":");
  if (parts.length !== 3) {
    return null;
  }
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto2.createDecipheriv(
      "aes-256-gcm",
      getEncryptionKey(envConfig.pickupCodeSecret),
      Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final()
    ]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}
function timingSafeEqualText(a, b) {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto2.timingSafeEqual(aBuf, bBuf);
}
function getDemoPickupSecret() {
  return (hasPersistentPickupCodeSecret() ? envConfig.pickupCodeSecret : "") || process.env.DEMO_SESSION_SECRET?.trim() || "tavlo-demo-sandbox-pickup-key-v1";
}
function hashDemoPickupCode(businessId, rawCode) {
  const normalized = normalizePickupCode(rawCode);
  return crypto2.createHmac("sha256", getDemoPickupSecret()).update(`demo:${businessId}:${normalized}`).digest("hex");
}
function encryptDemoPickupCode(rawCode) {
  const iv = crypto2.randomBytes(12);
  const cipher = crypto2.createCipheriv("aes-256-gcm", getEncryptionKey(getDemoPickupSecret()), iv);
  const encrypted = Buffer.concat([
    cipher.update(normalizePickupCode(rawCode), "utf8"),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}
function decryptDemoPickupCode(ciphertext) {
  if (!ciphertext || typeof ciphertext !== "string") return null;
  const parts = ciphertext.split(":");
  if (parts.length !== 3) {
    return decryptPickupCode(ciphertext);
  }
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto2.createDecipheriv(
      "aes-256-gcm",
      getEncryptionKey(getDemoPickupSecret()),
      Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final()
    ]);
    return decrypted.toString("utf8");
  } catch {
    return decryptPickupCode(ciphertext);
  }
}

// server/middleware/errorHandler.ts
var ApiError = class extends Error {
  constructor(statusCode, message, code = "API_ERROR") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
};
function apiNotFoundHandler(_req, res) {
  res.status(404).json({
    error: "API endpoint not found.",
    code: "NOT_FOUND"
  });
}
function getPgErrorDetails(err) {
  if (typeof err === "object" && err !== null) {
    const code = "code" in err && typeof err.code === "string" ? err.code : null;
    const message = "message" in err && typeof err.message === "string" ? err.message : "";
    return { code, message };
  }
  return { code: null, message: "" };
}
function errorHandler(err, _req, res, _next) {
  if (err instanceof ApiError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code
    });
    return;
  }
  if (err instanceof DatabaseNotConfiguredError) {
    res.status(503).json({
      error: "PostgreSQL database is not configured yet.",
      code: "DATABASE_NOT_CONFIGURED"
    });
    return;
  }
  if (err instanceof PickupSecretNotConfiguredError) {
    res.status(503).json({
      error: err.message,
      code: "PICKUP_SECRET_NOT_CONFIGURED"
    });
    return;
  }
  const { code: errCode, message: errMessage } = getPgErrorDetails(err);
  if (errCode === "ENOENT" || typeof err === "object" && err !== null && "statusCode" in err && err.statusCode === 404) {
    res.status(404).json({
      error: "Requested resource was not found.",
      code: "NOT_FOUND"
    });
    return;
  }
  const pgCode = errCode;
  const pgMessage = errMessage;
  if (pgCode) {
    console.error("[TAVLO Database Error]", pgCode);
    if (pgCode === "42P01") {
      res.status(503).json({
        error: "Database schema is not initialized yet. Approve and run the Neon database migration before creating or accessing accounts.",
        code: "DATABASE_SCHEMA_NOT_INITIALIZED"
      });
      return;
    }
    if (pgCode === "23505") {
      res.status(409).json({
        error: "A record with this unique value already exists.",
        code: "DUPLICATE_RECORD"
      });
      return;
    }
    if (pgCode === "42501") {
      const isSystemPrivilegeError = /permission denied|must be owner/i.test(pgMessage);
      res.status(403).json({
        error: !isSystemPrivilegeError && pgMessage ? pgMessage : "Action is not permitted by database authorization rules.",
        code: "FORBIDDEN_DB_POLICY"
      });
      return;
    }
    if (pgCode === "23503" || pgCode === "22P02" || pgCode === "23502" || pgCode === "23514") {
      res.status(400).json({
        error: "Invalid or out-of-range database input.",
        code: "INVALID_DATABASE_INPUT"
      });
      return;
    }
    res.status(503).json({
      error: "A database operation failed.",
      code: "DATABASE_ERROR"
    });
    return;
  }
  console.error("[TAVLO Server Error]", err instanceof Error ? err.message : "Unknown error");
  res.status(500).json({
    error: "An unexpected server error occurred.",
    code: "INTERNAL_SERVER_ERROR"
  });
}

// server/services/geoService.ts
init_env();
var SOLUTION_ID = "gmp_mcp_codeassist_v1_aistudio";
function calculateHaversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => deg * Math.PI / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}
function isValidCoordinates(lat, lng) {
  const la = Number(lat);
  const lo = Number(lng);
  return Number.isFinite(la) && Number.isFinite(lo) && la >= -90 && la <= 90 && lo >= -180 && lo <= 180;
}
function extractParsedAddress(result) {
  const components = Array.isArray(result.addressComponents) ? result.addressComponents : [];
  const pick = (typesToFind) => components.find((c) => Array.isArray(c.types) && typesToFind.some((t) => c.types.includes(t)))?.longText || null;
  const streetNumber = pick(["street_number"]);
  const route = pick(["route"]);
  const streetAddress = [streetNumber, route].filter(Boolean).join(" ") || null;
  const area = pick(["sublocality_level_1", "sublocality", "neighborhood", "sublocality_level_2"]) || null;
  const city = pick(["locality", "postal_town"]) || null;
  const district = pick(["administrative_area_level_2", "administrative_area_level_3"]) || null;
  const state = pick(["administrative_area_level_1"]) || null;
  const country = pick(["country"]) || null;
  const postalCode = pick(["postal_code"]) || null;
  return {
    placeId: result.placeId || null,
    formattedAddress: result.formattedAddress || null,
    latitude: typeof result.location?.latitude === "number" ? result.location.latitude : null,
    longitude: typeof result.location?.longitude === "number" ? result.location.longitude : null,
    streetAddress,
    area,
    city,
    district,
    state,
    country,
    postalCode
  };
}
async function forwardGeocodeAddress(addressQuery, regionCode) {
  const apiKey = envConfig.googleMapsApiKey;
  if (!apiKey) {
    throw new ApiError(
      503,
      "Google Maps API key is not configured on the server.",
      "MAPS_KEY_NOT_CONFIGURED"
    );
  }
  const trimmed = addressQuery.trim();
  if (!trimmed || trimmed.length > 300) {
    throw new ApiError(400, "Address query must be between 1 and 300 characters.", "INVALID_ADDRESS");
  }
  const encoded = encodeURIComponent(trimmed);
  const url = new URL(`https://geocode.googleapis.com/v4/geocode/address/${encoded}`);
  url.searchParams.set("languageCode", "en");
  if (regionCode && /^[a-zA-Z]{2}$/.test(regionCode)) {
    url.searchParams.set("regionCode", regionCode.toLowerCase());
  }
  const response = await fetch(url.toString(), {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "results.placeId,results.formattedAddress,results.location,results.addressComponents",
      "X-Goog-Maps-Solution-ID": SOLUTION_ID
    }
  });
  if (!response.ok) {
    const status = response.status;
    if (status === 429 || status === 403) {
      throw new ApiError(
        503,
        "Maps geocoding quota or key restriction triggered. Enter coordinates or neighborhood details manually.",
        "MAPS_QUOTA_OR_RESTRICTED"
      );
    }
    throw new ApiError(502, `Geocoding lookup returned status ${status}.`, "GEOCODE_FAILED");
  }
  const payload = await response.json();
  const results = Array.isArray(payload?.results) ? payload.results : [];
  return results.slice(0, 5).map(extractParsedAddress);
}
async function reverseGeocodeCoordinates(lat, lng) {
  const apiKey = envConfig.googleMapsApiKey;
  if (!apiKey) {
    throw new ApiError(
      503,
      "Google Maps API key is not configured on the server.",
      "MAPS_KEY_NOT_CONFIGURED"
    );
  }
  if (!isValidCoordinates(lat, lng)) {
    throw new ApiError(400, "Valid latitude and longitude are required.", "INVALID_COORDINATES");
  }
  const url = new URL("https://geocode.googleapis.com/v4/geocode/location");
  url.searchParams.set("location.latitude", String(lat));
  url.searchParams.set("location.longitude", String(lng));
  url.searchParams.set("languageCode", "en");
  const response = await fetch(url.toString(), {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "results.placeId,results.formattedAddress,results.location,results.addressComponents",
      "X-Goog-Maps-Solution-ID": SOLUTION_ID
    }
  });
  if (!response.ok) {
    const status = response.status;
    if (status === 429 || status === 403) {
      throw new ApiError(
        503,
        "Reverse geocoding quota or key restriction triggered. Coordinates were saved without auto-filling address.",
        "MAPS_QUOTA_OR_RESTRICTED"
      );
    }
    throw new ApiError(502, `Reverse geocoding failed with status ${status}.`, "REVERSE_GEOCODE_FAILED");
  }
  const payload = await response.json();
  const results = Array.isArray(payload?.results) ? payload.results : [];
  return results.length > 0 ? extractParsedAddress(results[0]) : null;
}

// server/services/reservationLifecycle.ts
init_db();

// server/services/notificationService.ts
init_db();
import { EventEmitter } from "events";
var CATEGORY_COLUMN_MAP = {
  orderUpdates: "order_updates",
  pickupReminders: "pickup_reminders",
  approvalUpdates: "approval_updates",
  stockAlerts: "stock_alerts",
  announcements: "announcements"
};
function mapNotificationCategory(eventType) {
  const evt = String(eventType || "").toUpperCase();
  if (evt.includes("SUPPORT")) return "SUPPORT";
  if (evt.includes("POINT") || evt.includes("REFERRAL")) return "POINTS";
  if (evt.includes("DOC_") || evt.includes("BUSINESS_") || evt.includes("APPLICATION") || evt.includes("VERIF")) {
    return "VERIFICATION";
  }
  if (evt.includes("STOCK") || evt.includes("LISTING") || evt.includes("FOLLOWED_STORE") || evt.includes("EXPIRING")) {
    return "STOCK";
  }
  if (evt.includes("PICKUP")) return "PICKUPS";
  if (evt.includes("ORDER") || evt.includes("RESERVATION")) return "ORDERS";
  return "SYSTEM";
}
function getEventTypesForCategorySqlClause(category, column = "event_type") {
  const cat = String(category || "").toUpperCase();
  if (!cat || cat === "ALL") return null;
  if (cat === "SUPPORT") return `UPPER(${column}) LIKE '%SUPPORT%'`;
  if (cat === "POINTS") return `(UPPER(${column}) LIKE '%POINT%' OR UPPER(${column}) LIKE '%REFERRAL%')`;
  if (cat === "VERIFICATION") {
    return `(UPPER(${column}) LIKE '%DOC_%' OR UPPER(${column}) LIKE '%BUSINESS_%' OR UPPER(${column}) LIKE '%APPLICATION%' OR UPPER(${column}) LIKE '%VERIF%')`;
  }
  if (cat === "STOCK") {
    return `(UPPER(${column}) LIKE '%STOCK%' OR UPPER(${column}) LIKE '%LISTING%' OR UPPER(${column}) LIKE '%FOLLOWED_STORE%' OR UPPER(${column}) LIKE '%EXPIRING%')`;
  }
  if (cat === "PICKUPS") {
    return `(UPPER(${column}) LIKE '%PICKUP%' AND UPPER(${column}) NOT LIKE '%ORDER%' OR UPPER(${column}) LIKE '%PICKUP_REMINDER%' OR UPPER(${column}) LIKE '%UPCOMING_PICKUP%' OR UPPER(${column}) = 'PICKUP_COMPLETED')`;
  }
  if (cat === "ORDERS") {
    return `((UPPER(${column}) LIKE '%ORDER%' OR UPPER(${column}) LIKE '%RESERVATION%') AND UPPER(${column}) NOT LIKE '%SUPPORT%')`;
  }
  if (cat === "SYSTEM") {
    return `(UPPER(${column}) NOT LIKE '%SUPPORT%' AND UPPER(${column}) NOT LIKE '%POINT%' AND UPPER(${column}) NOT LIKE '%REFERRAL%' AND UPPER(${column}) NOT LIKE '%DOC_%' AND UPPER(${column}) NOT LIKE '%BUSINESS_%' AND UPPER(${column}) NOT LIKE '%APPLICATION%' AND UPPER(${column}) NOT LIKE '%VERIF%' AND UPPER(${column}) NOT LIKE '%STOCK%' AND UPPER(${column}) NOT LIKE '%LISTING%' AND UPPER(${column}) NOT LIKE '%FOLLOWED_STORE%' AND UPPER(${column}) NOT LIKE '%EXPIRING%' AND UPPER(${column}) NOT LIKE '%PICKUP%' AND UPPER(${column}) NOT LIKE '%ORDER%' AND UPPER(${column}) NOT LIKE '%RESERVATION%')`;
  }
  return null;
}
var notificationBus = new EventEmitter();
notificationBus.setMaxListeners(500);
function subscribeUserNotificationEvents(userId, listener) {
  const channel = `user:${userId}`;
  notificationBus.on(channel, listener);
  return () => {
    notificationBus.off(channel, listener);
  };
}
async function dispatchNotification(input) {
  const isDemo = Boolean(input.isDemo);
  try {
    if (input.preferenceCategory) {
      const col = CATEGORY_COLUMN_MAP[input.preferenceCategory];
      const prefRes = await queryDb(
        `SELECT ${col} AS enabled FROM notification_preferences WHERE user_id = $1 LIMIT 1`,
        [input.userId]
      );
      if (prefRes.rows.length > 0 && prefRes.rows[0].enabled === false) {
        return;
      }
    }
    const ins = await queryDb(
      `INSERT INTO notifications (
         user_id, role, event_type, title, body, link_path, entity_type, entity_id, dedup_key, is_demo
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (user_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
       RETURNING id, event_type, title, body, link_path, entity_type, entity_id,
                 is_read, read_at, is_archived, created_at`,
      [
        input.userId,
        input.role,
        input.eventType,
        input.title.slice(0, 200),
        input.body.slice(0, 800),
        input.linkPath ?? null,
        input.entityType ?? null,
        input.entityId ?? null,
        input.dedupKey ?? null,
        isDemo
      ]
    );
    const row = ins.rows[0];
    if (row && !isDemo) {
      notificationBus.emit(`user:${input.userId}`, {
        id: row.id,
        eventType: row.event_type,
        category: mapNotificationCategory(row.event_type),
        title: row.title,
        body: row.body,
        linkPath: row.link_path,
        entityType: row.entity_type,
        entityId: row.entity_id,
        isRead: row.is_read,
        readAt: row.read_at,
        isArchived: row.is_archived,
        createdAt: row.created_at
      });
    }
  } catch (err) {
    console.warn(
      "[TAVLO Notification Warning]",
      err instanceof Error ? err.message : "Unable to persist notification"
    );
  }
}
async function dispatchAdminNotifications(input) {
  const isDemo = Boolean(input.isDemo);
  try {
    const admins = await queryDb(
      `SELECT id
       FROM users
       WHERE role = 'ADMIN'
         AND is_active = TRUE
         AND COALESCE(is_demo, FALSE) = $1`,
      [isDemo]
    );
    await Promise.all(
      admins.rows.map(
        (admin) => dispatchNotification({
          ...input,
          userId: admin.id,
          role: "ADMIN",
          isDemo
        })
      )
    );
  } catch (err) {
    console.warn(
      "[TAVLO Admin Notification Warning]",
      err instanceof Error ? err.message : "Unable to persist admin notifications"
    );
  }
}
async function notifyFollowersOfNewListing(input) {
  const isDemo = Boolean(input.isDemo);
  try {
    const followers = await queryDb(
      `SELECT fb.user_id
       FROM followed_businesses fb
       JOIN users u ON u.id = fb.user_id
       WHERE fb.business_id = $1
         AND u.role = 'CUSTOMER'
         AND u.is_active = TRUE
         AND COALESCE(u.is_demo, FALSE) = $2
       LIMIT 300`,
      [input.businessId, isDemo]
    );
    if (followers.rows.length === 0) return;
    const priceInr = Math.round(input.surplusPriceCents / 100);
    await Promise.all(
      followers.rows.map(
        (f) => dispatchNotification({
          userId: f.user_id,
          role: "CUSTOMER",
          eventType: "FOLLOWED_STORE_DEAL",
          title: `New surplus pack at ${input.businessName}`,
          body: `${input.listingTitle} is now available for Rs.${priceInr}. Reserve before pickup closes.`,
          linkPath: `/food/${input.listingId}`,
          entityType: "listing",
          entityId: input.listingId,
          dedupKey: `followed_deal_${input.listingId}`,
          preferenceCategory: "stockAlerts",
          isDemo
        })
      )
    );
  } catch (err) {
    console.warn(
      "[TAVLO Follower Notification Warning]",
      err instanceof Error ? err.message : "Unable to notify store followers"
    );
  }
}
var reminderSyncTimestamps = /* @__PURE__ */ new Map();
var REMINDER_SYNC_COOLDOWN_MS = 3e4;
async function syncOperationalNotificationReminders(input) {
  const isDemo = Boolean(input.isDemo);
  const cacheKey = `${input.userId}:${isDemo ? "1" : "0"}`;
  const now = Date.now();
  const prev = reminderSyncTimestamps.get(cacheKey) || 0;
  if (now - prev < REMINDER_SYNC_COOLDOWN_MS) {
    return;
  }
  reminderSyncTimestamps.set(cacheKey, now);
  try {
    if (input.role === "CUSTOMER") {
      const closingOrders = await queryDb(
        `SELECT o.id, o.order_number, b.business_name, b.display_name, o.pickup_end_at
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.customer_user_id = $1
           AND COALESCE(o.is_demo, FALSE) = $2
           AND COALESCE(b.is_demo, FALSE) = $2
           AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           AND o.pickup_end_at > NOW()
           AND o.pickup_end_at <= NOW() + INTERVAL '90 minutes'
         ORDER BY o.pickup_end_at ASC
         LIMIT 5`,
        [input.userId, isDemo]
      );
      for (const ord of closingOrders.rows) {
        const storeName = ord.display_name || ord.business_name;
        const mins = Math.max(1, Math.round((new Date(ord.pickup_end_at).getTime() - now) / 6e4));
        await dispatchNotification({
          userId: input.userId,
          role: "CUSTOMER",
          eventType: "PICKUP_REMINDER",
          title: `Pickup window closing soon (${ord.order_number})`,
          body: `Collect your surplus order from ${storeName} within ${mins} minute${mins === 1 ? "" : "s"}.`,
          linkPath: `/customer/orders/${ord.id}`,
          entityType: "order",
          entityId: ord.id,
          dedupKey: `pickup_rem_cust_${ord.id}`,
          preferenceCategory: "pickupReminders",
          isDemo
        });
      }
      return;
    }
    if (input.role === "BUSINESS") {
      const [upcomingOrders, expiringListings] = await Promise.all([
        queryDb(
          `SELECT o.id, o.order_number, u.full_name AS customer_name, o.pickup_start_at
           FROM orders o
           JOIN businesses b ON b.id = o.business_id
           JOIN users u ON u.id = o.customer_user_id
           WHERE b.owner_user_id = $1
             AND COALESCE(b.is_demo, FALSE) = $2
             AND COALESCE(o.is_demo, FALSE) = $2
             AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
             AND o.pickup_end_at > NOW()
             AND o.pickup_start_at <= NOW() + INTERVAL '60 minutes'
           ORDER BY o.pickup_start_at ASC
           LIMIT 5`,
          [input.userId, isDemo]
        ),
        queryDb(
          `SELECT fl.id, fl.title, fl.remaining_quantity, fl.pickup_end_at
           FROM food_listings fl
           JOIN businesses b ON b.id = fl.business_id
           WHERE b.owner_user_id = $1
             AND COALESCE(b.is_demo, FALSE) = $2
             AND COALESCE(fl.is_demo, FALSE) = $2
             AND fl.status = 'ACTIVE'
             AND fl.remaining_quantity > 0
             AND fl.pickup_end_at > NOW()
             AND (fl.pickup_end_at <= NOW() + INTERVAL '90 minutes' OR fl.remaining_quantity <= 2)
           ORDER BY fl.pickup_end_at ASC
           LIMIT 6`,
          [input.userId, isDemo]
        )
      ]);
      for (const ord of upcomingOrders.rows) {
        await dispatchNotification({
          userId: input.userId,
          role: "BUSINESS",
          eventType: "UPCOMING_PICKUP",
          title: `Upcoming pickup: ${ord.order_number}`,
          body: `${ord.customer_name} has an upcoming surplus pickup window. Prepare the pack and verify their 6-digit code at handover.`,
          linkPath: `/business/pickups`,
          entityType: "order",
          entityId: ord.id,
          dedupKey: `upcoming_pickup_biz_${ord.id}`,
          preferenceCategory: "pickupReminders",
          isDemo
        });
      }
      for (const lst of expiringListings.rows) {
        const minsLeft = Math.round((new Date(lst.pickup_end_at).getTime() - now) / 6e4);
        if (minsLeft > 0 && minsLeft <= 90) {
          await dispatchNotification({
            userId: input.userId,
            role: "BUSINESS",
            eventType: "LISTING_EXPIRING",
            title: `Listing pickup window ending soon`,
            body: `${lst.title} (${lst.remaining_quantity} left) closes in ${minsLeft} min.`,
            linkPath: `/business/listings/${lst.id}/edit`,
            entityType: "listing",
            entityId: lst.id,
            dedupKey: `listing_expiring_${lst.id}`,
            preferenceCategory: "stockAlerts",
            isDemo
          });
        } else if (lst.remaining_quantity <= 2) {
          await dispatchNotification({
            userId: input.userId,
            role: "BUSINESS",
            eventType: "LOW_STOCK",
            title: `Low stock alert: ${lst.title}`,
            body: `Only ${lst.remaining_quantity} pack${lst.remaining_quantity === 1 ? "" : "s"} remaining before sell-out.`,
            linkPath: `/business/inventory`,
            entityType: "listing",
            entityId: lst.id,
            dedupKey: `low_stock_sync_${lst.id}_${lst.remaining_quantity}`,
            preferenceCategory: "stockAlerts",
            isDemo
          });
        }
      }
    }
  } catch (err) {
    console.warn(
      "[TAVLO Reminder Sync Warning]",
      err instanceof Error ? err.message : "Unable to synchronize reminder notifications"
    );
  }
}

// server/services/reservationLifecycle.ts
async function restoreListingAndVariantInventory(client, listingId, quantity, variantId) {
  if (variantId) {
    await client.query(
      `UPDATE product_variants
       SET remaining_quantity = LEAST(total_quantity, remaining_quantity + $1)
       WHERE id = $2 AND listing_id = $3`,
      [quantity, variantId, listingId]
    );
  }
  await client.query(
    `UPDATE food_listings fl
     SET remaining_quantity = LEAST(fl.total_quantity, fl.remaining_quantity + $1),
         status = CASE
           WHEN fl.status = 'SOLD_OUT'
             AND fl.pickup_end_at > NOW()
             AND EXISTS (
               SELECT 1
               FROM businesses b
               JOIN users u ON u.id = b.owner_user_id
               WHERE b.id = fl.business_id
                 AND b.approval_status = 'APPROVED'
                 AND b.is_suspended = FALSE
                 AND u.is_active = TRUE
             )
             THEN 'ACTIVE'
           WHEN fl.status = 'SOLD_OUT' THEN 'ARCHIVED'
           ELSE fl.status
         END
     WHERE fl.id = $2`,
    [quantity, listingId]
  );
}
var lastExpirySweepAt = 0;
var inFlightExpirySweep = null;
var EXPIRY_COOLDOWN_MS = 45e3;
async function expireOverdueReservations(existingClient, options) {
  const pendingNotifications = [];
  const run = async (client) => {
    let totalExpired = 0;
    const expiredRes = await client.query(
      `UPDATE reservations r
       SET status = 'EXPIRED',
           inventory_released_at = NOW()
       FROM food_listings fl
       WHERE r.listing_id = fl.id
         AND r.status = 'RESERVED'
         AND r.inventory_released_at IS NULL
         AND fl.pickup_end_at <= NOW()
       RETURNING r.id, r.listing_id, r.variant_id, r.order_id, r.quantity`
    );
    if (expiredRes.rows.length > 0) {
      totalExpired += expiredRes.rows.length;
      const reservationIds = expiredRes.rows.map((row) => row.id);
      await client.query(
        `UPDATE pickup_codes
         SET invalidated_at = NOW()
         WHERE reservation_id = ANY($1::uuid[])
           AND consumed_at IS NULL
           AND invalidated_at IS NULL`,
        [reservationIds]
      );
      const linkedOrderIds = expiredRes.rows.map((row) => row.order_id).filter((id) => Boolean(id));
      if (linkedOrderIds.length > 0) {
        const syncedOrders = await client.query(
          `UPDATE orders
           SET status = 'EXPIRED',
               pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
               inventory_released_at = COALESCE(inventory_released_at, NOW())
           WHERE id = ANY($1::uuid[])
             AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           RETURNING id, status`,
          [linkedOrderIds]
        );
        for (const ord of syncedOrders.rows) {
          await client.query(
            `INSERT INTO order_status_history (order_id, from_status, to_status, actor_role, note)
             VALUES ($1, 'PLACED', 'EXPIRED', 'SYSTEM', 'Pickup window expired automatically')`,
            [ord.id]
          );
        }
        if (syncedOrders.rows.length > 0) {
          const metaRes = await client.query(
            `SELECT o.id, o.order_number, o.customer_user_id, b.owner_user_id,
                    COALESCE(b.display_name, b.business_name) AS business_name,
                    COALESCE(o.is_demo, FALSE) AS is_demo
             FROM orders o
             JOIN businesses b ON b.id = o.business_id
             WHERE o.id = ANY($1::uuid[])`,
            [syncedOrders.rows.map((o) => o.id)]
          );
          for (const row of metaRes.rows) {
            pendingNotifications.push({
              orderId: row.id,
              orderNumber: row.order_number,
              customerUserId: row.customer_user_id,
              ownerUserId: row.owner_user_id,
              businessName: row.business_name,
              isDemo: row.is_demo
            });
          }
        }
      }
      for (const row of expiredRes.rows) {
        await restoreListingAndVariantInventory(client, row.listing_id, row.quantity, row.variant_id);
      }
    }
    const expiredOrders = await client.query(
      `UPDATE orders o
       SET status = 'EXPIRED',
           pickup_code_invalidated_at = COALESCE(o.pickup_code_invalidated_at, NOW()),
           inventory_released_at = NOW()
       WHERE o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
         AND o.inventory_released_at IS NULL
         AND o.pickup_end_at <= NOW()
       RETURNING o.id, o.status`
    );
    if (expiredOrders.rows.length > 0) {
      totalExpired += expiredOrders.rows.length;
      const orderIds = expiredOrders.rows.map((row) => row.id);
      const itemsRes = await client.query(
        `SELECT oi.listing_id, oi.variant_id, oi.quantity
         FROM order_items oi
         WHERE oi.order_id = ANY($1::uuid[])`,
        [orderIds]
      );
      for (const item of itemsRes.rows) {
        await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }
      for (const ord of expiredOrders.rows) {
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_role, note)
           VALUES ($1, $2, 'EXPIRED', 'SYSTEM', 'Pickup window expired automatically')`,
          [ord.id, "PLACED"]
        );
      }
      const metaRes = await client.query(
        `SELECT o.id, o.order_number, o.customer_user_id, b.owner_user_id,
                COALESCE(b.display_name, b.business_name) AS business_name,
                COALESCE(o.is_demo, FALSE) AS is_demo
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = ANY($1::uuid[])`,
        [orderIds]
      );
      for (const row of metaRes.rows) {
        pendingNotifications.push({
          orderId: row.id,
          orderNumber: row.order_number,
          customerUserId: row.customer_user_id,
          ownerUserId: row.owner_user_id,
          businessName: row.business_name,
          isDemo: row.is_demo
        });
      }
    }
    lastExpirySweepAt = Date.now();
    return totalExpired;
  };
  const emitExpiryNotifications = async () => {
    if (pendingNotifications.length === 0) return;
    await Promise.all(
      pendingNotifications.flatMap((t) => [
        dispatchNotification({
          userId: t.customerUserId,
          role: "CUSTOMER",
          eventType: "ORDER_EXPIRED",
          title: `Order ${t.orderNumber} expired`,
          body: `The pickup window at ${t.businessName} has closed and any reserved inventory was released.`,
          linkPath: `/customer/orders/${t.orderId}`,
          entityType: "order",
          entityId: t.orderId,
          dedupKey: `order_expired_cust_${t.orderId}`,
          preferenceCategory: "orderUpdates",
          isDemo: t.isDemo
        }),
        dispatchNotification({
          userId: t.ownerUserId,
          role: "BUSINESS",
          eventType: "ORDER_EXPIRED",
          title: `Order ${t.orderNumber} expired`,
          body: `Uncollected order ${t.orderNumber} expired after the pickup window ended.`,
          linkPath: `/business/orders/${t.orderId}`,
          entityType: "order",
          entityId: t.orderId,
          dedupKey: `order_expired_biz_${t.orderId}`,
          preferenceCategory: "orderUpdates",
          isDemo: t.isDemo
        })
      ])
    );
  };
  if (existingClient) {
    const count = await run(existingClient);
    setImmediate(() => {
      void emitExpiryNotifications();
    });
    return count;
  }
  const now = Date.now();
  if (!options?.force && now - lastExpirySweepAt < EXPIRY_COOLDOWN_MS) {
    return 0;
  }
  if (inFlightExpirySweep) {
    return inFlightExpirySweep;
  }
  inFlightExpirySweep = (async () => {
    const { queryDb: queryDb2 } = await Promise.resolve().then(() => (init_db(), db_exports));
    const precheck = await queryDb2(
      `SELECT (
         EXISTS (
           SELECT 1
           FROM reservations r
           JOIN food_listings fl ON fl.id = r.listing_id
           WHERE r.status = 'RESERVED'
             AND r.inventory_released_at IS NULL
             AND fl.pickup_end_at <= NOW()
         )
         OR EXISTS (
           SELECT 1
           FROM orders o
           WHERE o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
             AND o.inventory_released_at IS NULL
             AND o.pickup_end_at <= NOW()
         )
       ) AS has_overdue`
    );
    if (!precheck.rows[0]?.has_overdue) {
      lastExpirySweepAt = Date.now();
      return 0;
    }
    const expiredCount = await withTransaction(run);
    await emitExpiryNotifications();
    return expiredCount;
  })().finally(() => {
    inFlightExpirySweep = null;
  });
  return inFlightExpirySweep;
}

// shared/constants.js
var USER_ROLES = Object.freeze({
  CUSTOMER: "CUSTOMER",
  BUSINESS: "BUSINESS",
  ADMIN: "ADMIN"
});
var BUSINESS_APPROVAL_STATUS = Object.freeze({
  PENDING: "PENDING",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED"
});
var LISTING_STATUS = Object.freeze({
  DRAFT: "DRAFT",
  ACTIVE: "ACTIVE",
  PAUSED: "PAUSED",
  SOLD_OUT: "SOLD_OUT",
  ARCHIVED: "ARCHIVED",
  MODERATED: "MODERATED"
});
var RESERVATION_STATUS = Object.freeze({
  RESERVED: "RESERVED",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
  EXPIRED: "EXPIRED"
});
var ORDER_STATUS = Object.freeze({
  PLACED: "PLACED",
  CONFIRMED: "CONFIRMED",
  READY_FOR_PICKUP: "READY_FOR_PICKUP",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
  REJECTED: "REJECTED",
  EXPIRED: "EXPIRED"
});
var DOCUMENT_TYPES = Object.freeze([
  "FSSAI_CERTIFICATE",
  "GSTIN_CERTIFICATE",
  "PAN_CARD",
  "SHOP_ESTABLISHMENT_LICENSE",
  "TRADE_LICENSE",
  "HYGIENE_INSPECTION",
  "OWNER_ID_PROOF",
  "STOREFRONT_PHOTO"
]);
var DOCUMENT_TYPE_LABELS = Object.freeze({
  FSSAI_CERTIFICATE: "FSSAI Food License Certificate",
  GSTIN_CERTIFICATE: "GSTIN Registration Certificate",
  PAN_CARD: "PAN Card (Business / Proprietor)",
  SHOP_ESTABLISHMENT_LICENSE: "Shop & Establishment License",
  TRADE_LICENSE: "Municipal Trade License",
  HYGIENE_INSPECTION: "Kitchen Hygiene Inspection Report",
  OWNER_ID_PROOF: "Authorized Owner ID Proof",
  STOREFRONT_PHOTO: "Storefront & Counter Photo"
});
var SUPPORT_CATEGORIES = Object.freeze([
  "ORDER_ISSUE",
  "PICKUP_VERIFICATION",
  "PRODUCT_QUALITY",
  "ACCOUNT_ACCESS",
  "BUSINESS_VERIFICATION",
  "CITY_EXPANSION",
  "GENERAL"
]);
var SUPPORT_CATEGORY_LABELS = Object.freeze({
  ORDER_ISSUE: "Order or Cart Issue",
  PICKUP_VERIFICATION: "Pickup Code & Collection",
  PRODUCT_QUALITY: "Food Quality or Packaging",
  ACCOUNT_ACCESS: "Account & Sign-In",
  BUSINESS_VERIFICATION: "Business Verification & Docs",
  CITY_EXPANSION: "City & Area Request",
  GENERAL: "General Inquiry"
});
var SUPPORT_PRIORITIES = Object.freeze(["LOW", "MEDIUM", "HIGH", "URGENT"]);
var SUPPORT_STATUSES = Object.freeze([
  "OPEN",
  "IN_PROGRESS",
  "WAITING_ON_USER",
  "RESOLVED",
  "CLOSED"
]);
var UNSUPPORTED_CITY_MESSAGE = "TAVLO is not operating in your city yet. We are expanding to more locations. Please check back soon.";
var DEFAULT_LAUNCH_CITY = Object.freeze({
  cityName: "Rajahmundry",
  state: "Andhra Pradesh",
  district: "East Godavari",
  country: "India",
  latitude: 17.0005,
  longitude: 81.804,
  defaultRadiusKm: 18
});
var APP_ROUTES = Object.freeze({
  HOME: "/",
  GET_STARTED: "/get-started",
  EXPLORE: "/explore",
  NEARBY_STORES: "/nearby-stores",
  STORE_MENU: "/stores/:id",
  FOOD_DETAILS: "/food/:id",
  FOR_BUSINESSES: "/for-businesses",
  SIGN_IN: "/signin",
  SIGNIN: "/signin",
  SIGNIN_CUSTOMER: "/signin/customer",
  SIGNIN_BUSINESS: "/signin/business",
  REGISTER: "/register",
  REGISTER_CUSTOMER: "/register/customer",
  REGISTER_BUSINESS: "/register/business",
  ADMIN_LOGIN: "/admin/login",
  CUSTOMER_DASHBOARD: "/customer/dashboard",
  CUSTOMER_EXPLORE: "/customer/explore",
  CUSTOMER_NEARBY_STORES: "/customer/nearby-stores",
  CUSTOMER_CART: "/customer/cart",
  CUSTOMER_ORDERS: "/customer/orders",
  CUSTOMER_RESERVATIONS: "/customer/reservations",
  CUSTOMER_SAVED: "/customer/saved",
  CUSTOMER_POINTS: "/customer/points",
  CUSTOMER_PICKUP_HISTORY: "/customer/pickup-history",
  CUSTOMER_HISTORY: "/customer/history",
  CUSTOMER_NOTIFICATIONS: "/customer/notifications",
  CUSTOMER_SUPPORT: "/customer/support",
  CUSTOMER_PROFILE: "/customer/profile",
  CUSTOMER_SETTINGS: "/customer/settings",
  BUSINESS_DASHBOARD: "/business/dashboard",
  BUSINESS_MANAGE_FOOD: "/business/food",
  BUSINESS_FOOD: "/business/food",
  BUSINESS_LISTING_NEW: "/business/listings/new",
  BUSINESS_ORDERS: "/business/orders",
  BUSINESS_PICKUP: "/business/pickup",
  BUSINESS_INVENTORY: "/business/inventory",
  BUSINESS_ANALYTICS: "/business/analytics",
  BUSINESS_BRANCHES: "/business/branches",
  BUSINESS_VERIFICATION: "/business/verification",
  BUSINESS_IMPORT: "/business/import",
  BUSINESS_RESERVATIONS: "/business/reservations",
  BUSINESS_NOTIFICATIONS: "/business/notifications",
  BUSINESS_SUPPORT: "/business/support",
  BUSINESS_PROFILE: "/business/profile",
  BUSINESS_SETTINGS: "/business/settings",
  ADMIN_DASHBOARD: "/admin/dashboard",
  ADMIN_VERIFICATION: "/admin/verification",
  ADMIN_BUSINESSES: "/admin/businesses",
  ADMIN_CUSTOMERS: "/admin/customers",
  ADMIN_LISTINGS: "/admin/listings",
  ADMIN_ORDERS: "/admin/orders",
  ADMIN_CITIES: "/admin/cities",
  ADMIN_POINTS: "/admin/points",
  ADMIN_SUPPORT: "/admin/support",
  ADMIN_ANALYTICS: "/admin/analytics",
  ADMIN_ACTIVITY: "/admin/activity",
  ADMIN_CATEGORIES: "/admin/categories",
  ADMIN_LOCATIONS: "/admin/locations",
  ADMIN_ANNOUNCEMENTS: "/admin/announcements",
  ADMIN_NOTIFICATIONS: "/admin/notifications",
  ADMIN_SETTINGS: "/admin/settings"
});

// server/utils/validation.ts
var UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
var ALLOWED_DOC_TYPES = /* @__PURE__ */ new Set([
  "FSSAI_CERTIFICATE",
  "GSTIN_CERTIFICATE",
  "PAN_CARD",
  "SHOP_ESTABLISHMENT_LICENSE",
  "TRADE_LICENSE",
  "HYGIENE_INSPECTION",
  "OWNER_ID_PROOF",
  "STOREFRONT_PHOTO"
]);
var ALLOWED_DIETARY_LABELS = /* @__PURE__ */ new Set([
  "Veg",
  "Vegan",
  "Eggless",
  "Gluten-Free",
  "Dairy-Free",
  "Nut-Free",
  "Jain",
  "Halal",
  "Organic",
  "High-Protein"
]);
function isNonEmptyString(value, maxLength = 500) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength;
}
function optionalTrimmedString(value, maxLength = 1e3) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}
function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}
function isValidEmail(value) {
  const email = normalizeEmail(value);
  if (email.length < 3 || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function isValidRole(value) {
  return value === USER_ROLES.CUSTOMER || value === USER_ROLES.BUSINESS || value === USER_ROLES.ADMIN;
}
function isValidPublicRegistrationRole(value) {
  return value === USER_ROLES.CUSTOMER || value === USER_ROLES.BUSINESS;
}
function isValidUuid(value) {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}
function isValidFssaiNumber(value) {
  if (value === null || value === void 0 || value === "") return true;
  return typeof value === "string" && /^[0-9]{14}$/.test(value.trim());
}
function isValidDocType(value) {
  return typeof value === "string" && ALLOWED_DOC_TYPES.has(value.trim().toUpperCase());
}
function sanitizeDietaryLabels(value) {
  if (!Array.isArray(value)) return [];
  const clean = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, 40);
    if (!trimmed) continue;
    const matched = Array.from(ALLOWED_DIETARY_LABELS).find(
      (label) => label.toLowerCase() === trimmed.toLowerCase()
    );
    const val = matched || trimmed;
    if (!clean.includes(val)) clean.push(val);
    if (clean.length >= 10) break;
  }
  return clean;
}
function slugify(value) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}
function parsePositiveInt(value, fallback, max = 100) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return fallback;
  }
  return Math.min(parsed, max);
}
function parsePositiveCents(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }
  const cents = Math.round(numeric * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}
function isValidIsoDate(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}
function isValidImageUrl(value) {
  if (value === null || value === void 0 || value === "") return true;
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.startsWith("/src/assets/") || trimmed.startsWith("/uploads/")) {
    return !trimmed.includes("..");
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

// server/services/cityCoverageService.ts
init_db();
var cachedCities = null;
var CITY_CACHE_TTL_MS = 15e3;
function invalidateCityCoverageCache() {
  cachedCities = null;
}
function getCityMatchTermsLower(city) {
  const set = /* @__PURE__ */ new Set();
  set.add(city.cityName.trim().toLowerCase());
  set.add(city.canonicalSlug.trim().toLowerCase());
  for (const a of city.aliases || []) {
    const clean = String(a || "").trim().toLowerCase();
    if (clean) set.add(clean);
  }
  return Array.from(set);
}
async function getAllCityCoverage(options) {
  if (!options?.bypassCache && cachedCities && Date.now() - cachedCities.fetchedAt < CITY_CACHE_TTL_MS) {
    return cachedCities.items;
  }
  try {
    const [citiesRes, cityGeoRes, areaGeoRes] = await Promise.all([
      queryDb(
        `SELECT id, country, state, district, city_name, canonical_slug, aliases,
                latitude, longitude, default_radius_km, currency_code,
                is_operational, launched_at, notes
         FROM city_service_coverage
         ORDER BY is_operational DESC, city_name ASC`
      ),
      queryDb(
        `SELECT id, name, slug FROM geo_locations WHERE level = 'CITY' AND is_active = TRUE`
      ),
      queryDb(
        `SELECT id, parent_id, name, slug, postal_code, latitude, longitude
         FROM geo_locations
         WHERE level = 'AREA' AND is_active = TRUE
         ORDER BY name ASC`
      )
    ]);
    const cityGeoIdBySlug = /* @__PURE__ */ new Map();
    const cityGeoIdByName = /* @__PURE__ */ new Map();
    for (const cg of cityGeoRes.rows) {
      cityGeoIdBySlug.set(cg.slug.toLowerCase(), cg.id);
      cityGeoIdByName.set(cg.name.toLowerCase(), cg.id);
    }
    const areasByParent = /* @__PURE__ */ new Map();
    for (const a of areaGeoRes.rows) {
      if (!a.parent_id) continue;
      const list = areasByParent.get(a.parent_id) || [];
      list.push({
        id: a.id,
        name: a.name,
        slug: a.slug,
        postalCode: a.postal_code,
        latitude: a.latitude,
        longitude: a.longitude
      });
      areasByParent.set(a.parent_id, list);
    }
    const mapped = citiesRes.rows.map((r) => {
      const geoId = cityGeoIdBySlug.get(r.canonical_slug.toLowerCase()) || cityGeoIdByName.get(r.city_name.toLowerCase()) || null;
      return {
        id: r.id,
        country: r.country,
        state: r.state,
        district: r.district,
        cityName: r.city_name,
        canonicalSlug: r.canonical_slug,
        aliases: Array.isArray(r.aliases) ? r.aliases : [],
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        defaultRadiusKm: Number(r.default_radius_km || 15),
        currencyCode: r.currency_code || "INR",
        isOperational: Boolean(r.is_operational),
        launchedAt: r.launched_at,
        notes: r.notes,
        areas: geoId ? areasByParent.get(geoId) || [] : []
      };
    });
    cachedCities = { fetchedAt: Date.now(), items: mapped };
    return mapped;
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "42P01") {
      return [];
    }
    throw err;
  }
}
async function resolveCityCoverage(params) {
  const allCities = await getAllCityCoverage();
  const operationalCities = allCities.filter((c) => c.isOperational);
  const upcomingCities = allCities.filter((c) => !c.isOperational);
  const cityQuery = typeof params.city === "string" ? params.city.trim().toLowerCase() : "";
  const hasCoords = isValidCoordinates(params.lat, params.lng);
  if (cityQuery && cityQuery !== "all") {
    const matched = allCities.find((c) => {
      const terms = getCityMatchTermsLower(c);
      return terms.some(
        (term) => term === cityQuery || cityQuery.length >= 4 && (cityQuery.includes(term) || term.includes(cityQuery))
      );
    }) || null;
    if (matched) {
      if (matched.isOperational) {
        return {
          supported: true,
          matchedCity: matched,
          matchNamesLower: getCityMatchTermsLower(matched),
          operationalCities,
          upcomingCities,
          message: null
        };
      }
      return {
        supported: false,
        matchedCity: matched,
        matchNamesLower: [],
        operationalCities,
        upcomingCities,
        message: UNSUPPORTED_CITY_MESSAGE
      };
    }
    return {
      supported: false,
      matchedCity: null,
      matchNamesLower: [],
      operationalCities,
      upcomingCities,
      message: UNSUPPORTED_CITY_MESSAGE
    };
  }
  if (hasCoords) {
    let bestOperational = null;
    for (const c of operationalCities) {
      const dist = calculateHaversineKm(Number(params.lat), Number(params.lng), c.latitude, c.longitude);
      const effectiveRadius = Math.max(c.defaultRadiusKm || 15, 25);
      if (dist <= effectiveRadius && (!bestOperational || dist < bestOperational.dist)) {
        bestOperational = { city: c, dist };
      }
    }
    if (bestOperational) {
      return {
        supported: true,
        matchedCity: bestOperational.city,
        matchNamesLower: getCityMatchTermsLower(bestOperational.city),
        operationalCities,
        upcomingCities,
        message: null
      };
    }
    return {
      supported: false,
      matchedCity: null,
      matchNamesLower: [],
      operationalCities,
      upcomingCities,
      message: UNSUPPORTED_CITY_MESSAGE
    };
  }
  const defaultActive = operationalCities[0] || null;
  const activeNames = operationalCities.flatMap((c) => getCityMatchTermsLower(c));
  return {
    supported: operationalCities.length > 0,
    matchedCity: defaultActive,
    matchNamesLower: Array.from(new Set(activeNames)),
    operationalCities,
    upcomingCities,
    message: operationalCities.length > 0 ? null : UNSUPPORTED_CITY_MESSAGE
  };
}

// server/controllers/listingsController.ts
function isUndefinedTableError(err) {
  return typeof err === "object" && err !== null && "code" in err && err.code === "42P01";
}
var BROWSE_FILTERS_TTL_MS = 3e4;
var browseFiltersCache = /* @__PURE__ */ new Map();
function invalidateBrowseFiltersCache() {
  browseFiltersCache.clear();
}
async function getBrowseFiltersCached(demoOnly) {
  const cached = browseFiltersCache.get(demoOnly);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.rows;
  }
  const res = await queryDb(
    `SELECT DISTINCT fl.category, COALESCE(b.area, b.neighborhood) AS neighborhood, b.city
     FROM food_listings fl
     JOIN businesses b ON b.id = fl.business_id
     JOIN users u ON u.id = b.owner_user_id
     WHERE fl.status = 'ACTIVE'
       AND fl.remaining_quantity > 0
       AND fl.pickup_end_at > NOW()
       AND b.approval_status = 'APPROVED'
       AND b.is_suspended = FALSE
       AND COALESCE(b.is_demo, FALSE) = $1
       AND COALESCE(fl.is_demo, FALSE) = $1
       AND u.is_active = TRUE`,
    [demoOnly]
  );
  browseFiltersCache.set(demoOnly, {
    expiresAt: Date.now() + BROWSE_FILTERS_TTL_MS,
    rows: res.rows
  });
  return res.rows;
}
async function getPublicImpactStats(_req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({
      schemaReady: false,
      stats: {
        approvedBusinesses: 0,
        activeListings: 0,
        completedPickups: 0,
        portionsRescued: 0,
        totalCustomerSavingsCents: 0
      }
    });
    return;
  }
  try {
    await expireOverdueReservations();
    const statsRes = await queryDb(`
      SELECT
        (SELECT COUNT(*) FROM businesses b
          JOIN users u ON u.id = b.owner_user_id
          WHERE b.approval_status = 'APPROVED'
            AND b.is_suspended = FALSE
            AND COALESCE(b.is_demo, FALSE) = FALSE
            AND u.is_active = TRUE
        ) AS approved_businesses,
        (SELECT COUNT(*) FROM food_listings fl
          JOIN businesses b ON b.id = fl.business_id
          JOIN users u ON u.id = b.owner_user_id
          WHERE fl.status = 'ACTIVE'
            AND fl.remaining_quantity > 0
            AND fl.pickup_end_at > NOW()
            AND b.approval_status = 'APPROVED'
            AND b.is_suspended = FALSE
            AND COALESCE(b.is_demo, FALSE) = FALSE
            AND COALESCE(fl.is_demo, FALSE) = FALSE
            AND u.is_active = TRUE
        ) AS active_listings,
        (
          (SELECT COUNT(*) FROM orders WHERE status = 'COMPLETED' AND COALESCE(is_demo, FALSE) = FALSE)
        ) AS completed_pickups,
        (
          COALESCE((SELECT SUM(oi.quantity) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status = 'COMPLETED' AND COALESCE(o.is_demo, FALSE) = FALSE), 0)
        ) AS portions_rescued,
        (
          COALESCE((SELECT SUM(savings_cents) FROM orders WHERE status = 'COMPLETED' AND COALESCE(is_demo, FALSE) = FALSE), 0)
        ) AS total_savings_cents
    `);
    const row = statsRes.rows[0];
    res.status(200).json({
      schemaReady: true,
      stats: {
        approvedBusinesses: Number(row?.approved_businesses || 0),
        activeListings: Number(row?.active_listings || 0),
        completedPickups: Number(row?.completed_pickups || 0),
        portionsRescued: Number(row?.portions_rescued || 0),
        totalCustomerSavingsCents: Number(row?.total_savings_cents || 0)
      }
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({
        schemaReady: false,
        stats: {
          approvedBusinesses: 0,
          activeListings: 0,
          completedPickups: 0,
          portionsRescued: 0,
          totalCustomerSavingsCents: 0
        }
      });
      return;
    }
    next(err);
  }
}
async function listPublicFood(req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(503).json({
      error: "Database is not configured yet.",
      code: "DATABASE_NOT_CONFIGURED",
      items: []
    });
    return;
  }
  try {
    await expireOverdueReservations();
    const search = optionalTrimmedString(req.query.q, 120);
    const category = optionalTrimmedString(req.query.category, 80);
    const categoryId = optionalTrimmedString(req.query.categoryId, 60);
    const subcategoryId = optionalTrimmedString(req.query.subcategoryId, 60);
    const businessId = optionalTrimmedString(req.query.businessId, 60);
    const country = optionalTrimmedString(req.query.country, 80);
    const state = optionalTrimmedString(req.query.state, 80);
    const city = optionalTrimmedString(req.query.city, 120);
    const neighborhood = optionalTrimmedString(req.query.neighborhood || req.query.area, 120);
    const dietary = optionalTrimmedString(req.query.dietary, 40);
    const minPriceRaw = Number(req.query.minPriceCents);
    const minPriceCents = Number.isFinite(minPriceRaw) && minPriceRaw > 0 ? Math.round(minPriceRaw) : null;
    const maxPriceRaw = Number(req.query.maxPriceCents);
    const maxPriceCents = Number.isFinite(maxPriceRaw) && maxPriceRaw > 0 ? Math.round(maxPriceRaw) : null;
    const pickupWindow = typeof req.query.pickupWindow === "string" ? req.query.pickupWindow.toUpperCase() : "ALL";
    const excludeAllergen = optionalTrimmedString(req.query.excludeAllergen, 80);
    const sortParam = typeof req.query.sort === "string" ? req.query.sort : "pickup_asc";
    const featuredOnly = req.query.featured === "true";
    const includeFilters = req.query.includeFilters !== "false";
    const latRaw = req.query.lat !== void 0 ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== void 0 ? Number(req.query.lng) : NaN;
    const hasCoords = isValidCoordinates(latRaw, lngRaw);
    const radiusKmRaw = Number(req.query.radiusKm);
    const radiusKm = Number.isFinite(radiusKmRaw) && radiusKmRaw > 0 ? Math.min(radiusKmRaw, 100) : null;
    const swLat = req.query.swLat !== void 0 ? Number(req.query.swLat) : NaN;
    const swLng = req.query.swLng !== void 0 ? Number(req.query.swLng) : NaN;
    const neLat = req.query.neLat !== void 0 ? Number(req.query.neLat) : NaN;
    const neLng = req.query.neLng !== void 0 ? Number(req.query.neLng) : NaN;
    const hasBounds = isValidCoordinates(swLat, swLng) && isValidCoordinates(neLat, neLng) && neLat >= swLat && neLng >= swLng;
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 12, 48);
    const offset = (page - 1) * limit;
    const coverage = await resolveCityCoverage({
      city,
      lat: !city && hasCoords && radiusKm !== null ? latRaw : null,
      lng: !city && hasCoords && radiusKm !== null ? lngRaw : null
    });
    if (city && city !== "All" && !coverage.supported) {
      res.status(200).json({
        schemaReady: true,
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: [],
        filters: { categories: [], neighborhoods: [], cities: [] },
        pagination: { page: 1, limit, total: 0, totalPages: 1 }
      });
      return;
    }
    if (!city && hasCoords && radiusKm !== null && !coverage.supported) {
      res.status(200).json({
        schemaReady: true,
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: [],
        filters: { categories: [], neighborhoods: [], cities: [] },
        pagination: { page: 1, limit, total: 0, totalPages: 1 }
      });
      return;
    }
    const demoOnly = false;
    const conditions = [
      "fl.status = 'ACTIVE'",
      "fl.remaining_quantity > 0",
      "fl.pickup_end_at > NOW()",
      "b.approval_status = 'APPROVED'",
      "b.is_suspended = FALSE",
      "u.is_active = TRUE"
    ];
    const params = [demoOnly];
    conditions.push(`COALESCE(b.is_demo, FALSE) = $1 AND COALESCE(fl.is_demo, FALSE) = $1`);
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(fl.title ILIKE $${idx} OR fl.description ILIKE $${idx} OR fl.category ILIKE $${idx} OR b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.neighborhood ILIKE $${idx} OR COALESCE(b.area, '') ILIKE $${idx} OR b.city ILIKE $${idx} OR COALESCE(fl.ingredients, '') ILIKE $${idx})`
      );
    }
    if (category && category !== "All") {
      params.push(category);
      conditions.push(`LOWER(fl.category) = LOWER($${params.length})`);
    }
    if (categoryId && isValidUuid(categoryId)) {
      params.push(categoryId);
      conditions.push(`fl.category_id = $${params.length}`);
    }
    if (subcategoryId && isValidUuid(subcategoryId)) {
      params.push(subcategoryId);
      conditions.push(`fl.subcategory_id = $${params.length}`);
    }
    if (businessId && isValidUuid(businessId)) {
      params.push(businessId);
      conditions.push(`fl.business_id = $${params.length}`);
    }
    if (country && country !== "All") {
      params.push(country);
      conditions.push(`LOWER(b.country) = LOWER($${params.length})`);
    }
    if (state && state !== "All") {
      params.push(state);
      conditions.push(`LOWER(COALESCE(b.state, '')) = LOWER($${params.length})`);
    }
    if (coverage.matchNamesLower.length > 0) {
      params.push(coverage.matchNamesLower);
      conditions.push(`LOWER(b.city) = ANY($${params.length}::text[])`);
    } else if (city && city !== "All") {
      params.push(city);
      conditions.push(`LOWER(b.city) = LOWER($${params.length})`);
    }
    if (neighborhood && neighborhood !== "All") {
      params.push(neighborhood);
      conditions.push(`(LOWER(b.neighborhood) = LOWER($${params.length}) OR LOWER(COALESCE(b.area, '')) = LOWER($${params.length}))`);
    }
    if (dietary && dietary !== "All") {
      params.push(dietary);
      conditions.push(`EXISTS (SELECT 1 FROM unnest(fl.dietary_labels) dl WHERE LOWER(dl) = LOWER($${params.length}))`);
    }
    if (featuredOnly) {
      conditions.push("fl.is_featured = TRUE");
    }
    if (minPriceCents !== null) {
      params.push(minPriceCents);
      conditions.push(`fl.surplus_price_cents >= $${params.length}`);
    }
    if (maxPriceCents !== null) {
      params.push(maxPriceCents);
      conditions.push(`fl.surplus_price_cents <= $${params.length}`);
    }
    if (pickupWindow === "NEXT_2H") {
      conditions.push("fl.pickup_end_at <= NOW() + INTERVAL '2 hours'");
    } else if (pickupWindow === "TODAY") {
      conditions.push("fl.pickup_end_at <= date_trunc('day', NOW() + INTERVAL '1 day')");
    }
    if (excludeAllergen) {
      const terms = excludeAllergen.split(",").map((t) => t.trim()).filter((t) => t.length >= 2).slice(0, 5);
      for (const term of terms) {
        params.push(`%${term}%`);
        conditions.push(`fl.allergens NOT ILIKE $${params.length}`);
      }
    }
    if (hasBounds) {
      params.push(swLat, neLat, swLng, neLng);
      const bStart = params.length - 3;
      conditions.push(
        `COALESCE(bb.latitude, b.pickup_latitude, b.latitude) BETWEEN $${bStart} AND $${bStart + 1} AND COALESCE(bb.longitude, b.pickup_longitude, b.longitude) BETWEEN $${bStart + 2} AND $${bStart + 3}`
      );
    }
    const whereClause = conditions.join(" AND ");
    let orderBy = "fl.is_featured DESC, fl.pickup_end_at ASC, fl.created_at DESC";
    if (sortParam === "price_asc") {
      orderBy = "fl.surplus_price_cents ASC, fl.pickup_end_at ASC";
    } else if (sortParam === "newest") {
      orderBy = "fl.created_at DESC";
    } else if (sortParam === "discount_desc") {
      orderBy = "((fl.original_price_cents - fl.surplus_price_cents)::numeric / fl.original_price_cents) DESC, fl.pickup_end_at ASC";
    }
    const needsInMemoryDistanceFilter = hasCoords && (radiusKm !== null || sortParam === "nearby" || sortParam === "distance");
    const sqlParams = needsInMemoryDistanceFilter ? params : [...params, limit, offset];
    const limitSql = needsInMemoryDistanceFilter ? "" : `LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    const listPromise = queryDb(
      `SELECT
         fl.id,
         fl.business_id,
         b.business_name,
         b.display_name,
         b.neighborhood,
         b.area,
         b.city,
         b.state,
         b.country,
         COALESCE(b.pickup_latitude, b.latitude) AS biz_lat,
         COALESCE(b.pickup_longitude, b.longitude) AS biz_lng,
         fl.branch_id,
         bb.branch_name,
         bb.latitude AS branch_lat,
         bb.longitude AS branch_lng,
         bb.area AS branch_area,
         bb.city AS branch_city,
         fl.title,
         fl.category,
         fl.category_id,
         fl.subcategory_id,
         sc.name AS subcategory_name,
         fl.unit_of_measure,
         fl.unit_size,
         fl.dietary_labels,
         fl.storage_instructions,
         fl.is_featured,
         COALESCE(fl.is_demo, FALSE) AS is_demo,
         fl.description,
         fl.ingredients,
         fl.allergens,
         fl.handling_notes,
         fl.prepared_at,
         fl.use_by_at,
         fl.image_url,
         fl.original_price_cents,
         fl.surplus_price_cents,
         fl.total_quantity,
         fl.remaining_quantity,
         fl.pickup_start_at,
         fl.pickup_end_at,
         fl.status,
         COUNT(*) OVER() AS total_count
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       LEFT JOIN subcategories sc ON sc.id = fl.subcategory_id
       WHERE ${whereClause}
       ORDER BY ${orderBy}
       ${limitSql}`,
      sqlParams
    );
    const filtersPromise = includeFilters ? getBrowseFiltersCached(demoOnly) : Promise.resolve([]);
    const [listRes, filterRows] = await Promise.all([listPromise, filtersPromise]);
    const listingIds = listRes.rows.map((r) => r.id);
    const variantsByListing = /* @__PURE__ */ new Map();
    const variantsPromise = listingIds.length > 0 ? queryDb(
      `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                    remaining_quantity, total_quantity, is_default
             FROM product_variants
             WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
             ORDER BY is_default DESC, surplus_price_cents ASC`,
      [listingIds]
    ) : Promise.resolve({ rows: [] });
    const savedPromise = req.user && listingIds.length > 0 ? queryDb(
      `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = ANY($2::uuid[])`,
      [req.user.id, listingIds]
    ) : Promise.resolve({ rows: [] });
    const [variantsRes, savedRes] = await Promise.all([variantsPromise, savedPromise]);
    for (const v of variantsRes.rows) {
      const arr = variantsByListing.get(v.listing_id) || [];
      arr.push({
        id: v.id,
        variantLabel: v.variant_label,
        unitSize: v.unit_size,
        originalPriceCents: Number(v.original_price_cents),
        surplusPriceCents: Number(v.surplus_price_cents),
        remainingQuantity: v.remaining_quantity,
        totalQuantity: v.total_quantity,
        isDefault: v.is_default
      });
      variantsByListing.set(v.listing_id, arr);
    }
    const savedSet = new Set(savedRes.rows.map((s) => s.listing_id));
    let mapped = listRes.rows.map((row) => {
      const effectiveLat = row.branch_lat ?? row.biz_lat;
      const effectiveLng = row.branch_lng ?? row.biz_lng;
      const distanceKm = hasCoords && effectiveLat !== null && effectiveLng !== null ? calculateHaversineKm(latRaw, lngRaw, effectiveLat, effectiveLng) : null;
      return {
        id: row.id,
        businessId: row.business_id,
        businessName: row.display_name || row.business_name,
        neighborhood: row.branch_area || row.area || row.neighborhood,
        city: coverage.matchedCity?.cityName || row.branch_city || row.city,
        state: row.state,
        country: row.country,
        branchId: row.branch_id,
        branchName: row.branch_name,
        latitude: effectiveLat,
        longitude: effectiveLng,
        distanceKm,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        subcategoryName: row.subcategory_name,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        isFeatured: row.is_featured,
        isDemo: Boolean(row.is_demo),
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        variants: variantsByListing.get(row.id) || [],
        isSaved: savedSet.has(row.id)
      };
    });
    let total = Number(listRes.rows[0]?.total_count || 0);
    let pagedItems = mapped;
    if (needsInMemoryDistanceFilter) {
      if (hasCoords && radiusKm !== null) {
        mapped = mapped.filter((item) => item.distanceKm === null || item.distanceKm <= radiusKm);
      }
      if (hasCoords && (sortParam === "nearby" || sortParam === "distance")) {
        mapped.sort((a, b) => {
          if (a.distanceKm !== null && b.distanceKm !== null) {
            return a.distanceKm - b.distanceKm;
          }
          if (a.distanceKm !== null) return -1;
          if (b.distanceKm !== null) return 1;
          return new Date(a.pickupEndAt).getTime() - new Date(b.pickupEndAt).getTime();
        });
      }
      total = mapped.length;
      pagedItems = mapped.slice(offset, offset + limit);
    }
    const categories = Array.from(new Set(filterRows.map((r) => r.category))).sort();
    const neighborhoods = Array.from(new Set(filterRows.map((r) => r.neighborhood))).sort();
    const cities = coverage.operationalCities.map((c) => c.cityName);
    res.status(200).json({
      schemaReady: true,
      supported: true,
      message: null,
      matchedCity: coverage.matchedCity,
      items: pagedItems,
      filters: {
        categories,
        neighborhoods,
        cities: cities.length > 0 ? cities : Array.from(new Set(filterRows.map((r) => r.city))).sort()
      },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      res.status(200).json({
        schemaReady: false,
        supported: true,
        message: null,
        items: [],
        filters: { categories: [], neighborhoods: [], cities: [] },
        pagination: { page: 1, limit: 12, total: 0, totalPages: 1 }
      });
      return;
    }
    next(err);
  }
}
async function getPublicFoodDetail(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid food listing ID.", "INVALID_ID");
    }
    await expireOverdueReservations();
    const result = await queryDb(
      `SELECT
         fl.id,
         fl.business_id,
         b.business_name,
         b.display_name,
         b.category AS business_category,
         b.street_address,
         b.pickup_street_address,
         b.neighborhood,
         b.area,
         b.city,
         b.state,
         b.country,
         b.postal_code,
         COALESCE(b.pickup_latitude, b.latitude) AS latitude,
         COALESCE(b.pickup_longitude, b.longitude) AS longitude,
         b.pickup_instructions,
         b.fssai_license_number,
         fl.branch_id,
         bb.branch_name,
         bb.street_address AS branch_address,
         bb.area AS branch_area,
         bb.city AS branch_city,
         bb.latitude AS branch_lat,
         bb.longitude AS branch_lng,
         fl.title,
         fl.category,
         fl.category_id,
         fl.subcategory_id,
         sc.name AS subcategory_name,
         fl.unit_of_measure,
         fl.unit_size,
         fl.dietary_labels,
         fl.storage_instructions,
         fl.description,
         fl.ingredients,
         fl.allergens,
         fl.handling_notes,
         fl.prepared_at,
         fl.use_by_at,
         fl.image_url,
         fl.original_price_cents,
         fl.surplus_price_cents,
         fl.total_quantity,
         fl.remaining_quantity,
         fl.pickup_start_at,
         fl.pickup_end_at,
         COALESCE(fl.is_demo, FALSE) AS is_demo,
         fl.status
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       LEFT JOIN subcategories sc ON sc.id = fl.subcategory_id
       WHERE fl.id = $1
         AND fl.status IN ('ACTIVE', 'SOLD_OUT', 'PAUSED')
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = FALSE
         AND COALESCE(fl.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [id]
    );
    if (result.rows.length === 0) {
      throw new ApiError(404, "Food listing not found or no longer available.", "LISTING_NOT_FOUND");
    }
    const row = result.rows[0];
    const variantsRes = await queryDb(
      `SELECT id, variant_label, unit_size, original_price_cents, surplus_price_cents,
              total_quantity, remaining_quantity, is_default
       FROM product_variants
       WHERE listing_id = $1 AND is_active = TRUE
       ORDER BY is_default DESC, surplus_price_cents ASC`,
      [row.id]
    );
    let isSaved = false;
    let isFollowing = false;
    const followerCountRes = await queryDb(
      `SELECT COUNT(*) AS cnt FROM followed_businesses WHERE business_id = $1`,
      [row.business_id]
    );
    const followerCount = Number(followerCountRes.rows[0]?.cnt || 0);
    if (req.user) {
      const [savedRes, followRes] = await Promise.all([
        queryDb(
          `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = $2 LIMIT 1`,
          [req.user.id, row.id]
        ),
        queryDb(
          `SELECT business_id FROM followed_businesses WHERE user_id = $1 AND business_id = $2 LIMIT 1`,
          [req.user.id, row.business_id]
        )
      ]);
      isSaved = savedRes.rows.length > 0;
      isFollowing = followRes.rows.length > 0;
    }
    res.status(200).json({
      item: {
        id: row.id,
        businessId: row.business_id,
        businessName: row.display_name || row.business_name,
        businessCategory: row.business_category,
        streetAddress: row.branch_address || row.pickup_street_address || row.street_address,
        neighborhood: row.branch_area || row.area || row.neighborhood,
        city: row.branch_city || row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: row.branch_lat ?? row.latitude,
        longitude: row.branch_lng ?? row.longitude,
        pickupInstructions: row.pickup_instructions,
        branchId: row.branch_id,
        branchName: row.branch_name,
        fssaiLicenseNumber: row.fssai_license_number,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        subcategoryName: row.subcategory_name,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        isDemo: Boolean(row.is_demo),
        variants: variantsRes.rows.map((v) => ({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default
        })),
        isSaved,
        isFollowing,
        followerCount
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getPublicSearchSuggestions(req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({ items: [], stores: [], categories: [] });
    return;
  }
  try {
    const q = optionalTrimmedString(req.query.q, 80);
    const city = optionalTrimmedString(req.query.city, 80);
    const demoOnly = false;
    if (!q || q.length < 2) {
      res.status(200).json({ items: [], stores: [], categories: [] });
      return;
    }
    const pattern = `%${q}%`;
    const cityFilter = city && city !== "All" ? city : null;
    const [itemsRes, storesRes, categoriesRes] = await Promise.all([
      queryDb(
        `SELECT fl.id, fl.title, fl.category, b.business_name, b.display_name,
                fl.surplus_price_cents, b.area, b.neighborhood
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.status = 'ACTIVE'
           AND fl.remaining_quantity > 0
           AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED'
           AND b.is_suspended = FALSE
           AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = $1
           AND COALESCE(fl.is_demo, FALSE) = $1
           AND ($2::text IS NULL OR LOWER(b.city) = LOWER($2))
           AND (fl.title ILIKE $3 OR fl.category ILIKE $3 OR COALESCE(fl.ingredients, '') ILIKE $3)
         ORDER BY fl.is_featured DESC, fl.pickup_end_at ASC
         LIMIT 6`,
        [demoOnly, cityFilter, pattern]
      ),
      queryDb(
        `SELECT b.id, b.business_name, b.display_name, b.category, b.area, b.neighborhood, b.city
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'APPROVED'
           AND b.is_suspended = FALSE
           AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = $1
           AND ($2::text IS NULL OR LOWER(b.city) = LOWER($2))
           AND (b.business_name ILIKE $3 OR COALESCE(b.display_name, '') ILIKE $3 OR COALESCE(b.area, b.neighborhood) ILIKE $3)
         ORDER BY b.business_name ASC
         LIMIT 4`,
        [demoOnly, cityFilter, pattern]
      ),
      queryDb(
        `SELECT name FROM categories WHERE is_active = TRUE AND name ILIKE $1 ORDER BY sort_order ASC LIMIT 4`,
        [pattern]
      )
    ]);
    res.status(200).json({
      items: itemsRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        businessName: r.display_name || r.business_name,
        area: r.area || r.neighborhood,
        surplusPriceCents: Number(r.surplus_price_cents)
      })),
      stores: storesRes.rows.map((s) => ({
        id: s.id,
        businessName: s.display_name || s.business_name,
        category: s.category,
        area: s.area || s.neighborhood,
        city: s.city
      })),
      categories: categoriesRes.rows.map((c) => c.name)
    });
  } catch (err) {
    next(err);
  }
}

// server/controllers/migrationController.ts
init_db();
init_env();
import crypto3 from "crypto";

// server/db/migrate.ts
init_db();
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
async function runMigration(options = {}) {
  const closePool = options.closePool ?? true;
  const pool2 = getDbPool();
  if (!pool2) {
    throw new DatabaseNotConfiguredError();
  }
  const migrationPath = path.resolve(__dirname, "migrations", "001_tavlo_schema.sql");
  const sql = fs.readFileSync(migrationPath, "utf8");
  try {
    const before = await inspectDatabaseState();
    console.log(
      `[TAVLO Migrate] Connected to ${before.database}. Existing tables (${before.existingTableCount}): ${before.existingTables.join(", ") || "none"}`
    );
    console.log(`[TAVLO Migrate] Missing required tables: ${before.missingTables.join(", ") || "none"}`);
    const requiredSet = new Set(REQUIRED_TABLES);
    const unexpectedTables = before.existingTables.filter((name) => !requiredSet.has(name));
    if (unexpectedTables.length > 0) {
      throw new Error(
        `Refusing to run migration: unexpected non-TAVLO table(s) found in public schema (${unexpectedTables.join(", ")}).`
      );
    }
    if (before.existingTableCount > 0 && !before.schemaReady) {
      throw new Error(
        `Refusing to run migration: database is partially initialized. Existing tables: ${before.existingTables.join(", ")}; missing tables: ${before.missingTables.join(", ")}.`
      );
    }
    if (before.schemaReady) {
      console.log(
        `[TAVLO Migrate] All ${REQUIRED_TABLES.length} required TAVLO tables already exist. Skipping migration.`
      );
      return {
        executed: false,
        skipped: true,
        before,
        after: before
      };
    }
    await withTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(842902)");
      await client.query(sql);
    });
    await applyIncrementalMigrations();
    const after = await inspectDatabaseState();
    console.log(
      `[TAVLO Migrate] Migration completed. Schema ready: ${after.schemaReady}. Tables (${after.existingTableCount}): ${after.existingTables.join(", ")}`
    );
    return {
      executed: true,
      skipped: false,
      before,
      after
    };
  } finally {
    if (closePool) {
      await pool2.end();
    }
  }
}
async function applyIncrementalMigrations() {
  const pool2 = getDbPool();
  if (!pool2) {
    return { applied: [] };
  }
  const before = await inspectDatabaseState();
  if (!before.schemaReady) {
    return { applied: [] };
  }
  const incrementalMigrations = [
    { version: "002", filename: "002_marketplace_expansion.sql" },
    { version: "003", filename: "003_city_ops_support_perf.sql" },
    { version: "004", filename: "004_directory_catalogue_demo.sql" },
    { version: "005", filename: "005_tavlo_points_personalization_perf.sql" },
    { version: "006", filename: "006_demo_isolation_security.sql" },
    { version: "007", filename: "007_demo_sandbox_parity.sql" },
    { version: "008", filename: "008_fix_enum_constraints.sql" }
  ];
  const appliedVersions = [];
  await withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(842903)");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    const appliedRes = await client.query(
      `SELECT version FROM schema_migrations`
    );
    const appliedSet = new Set(appliedRes.rows.map((r) => r.version));
    for (const mig of incrementalMigrations) {
      if (appliedSet.has(mig.version)) {
        continue;
      }
      const migPath = path.resolve(__dirname, "migrations", mig.filename);
      if (!fs.existsSync(migPath)) {
        continue;
      }
      const sql = fs.readFileSync(migPath, "utf8");
      await client.query(sql);
      appliedVersions.push(mig.version);
      console.log(`[TAVLO Migrate] Applied incremental migration ${mig.filename}.`);
    }
  });
  return { applied: appliedVersions };
}
var isDirectExecution = !process.env.VERCEL && !process.env.AWS_LAMBDA_FUNCTION_NAME && Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectExecution) {
  runMigration({ closePool: true }).then(async (res) => {
    if (res.skipped && res.after.schemaReady) {
    }
  }).catch((err) => {
    console.error("[TAVLO Migrate] Failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

// server/controllers/migrationController.ts
var migrationInFlight = false;
var migrationRunnerDisabled = false;
function timingSafeEqualSecret(provided, expected) {
  const providedDigest = crypto3.createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = crypto3.createHash("sha256").update(expected, "utf8").digest();
  return crypto3.timingSafeEqual(providedDigest, expectedDigest);
}
function extractMigrationKey(req) {
  const headerKey = req.headers["x-migration-runner-key"];
  if (typeof headerKey === "string" && headerKey.trim().length > 0) {
    return headerKey.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    return authHeader.slice("Bearer ".length).trim();
  }
  return "";
}
async function runOneTimeMigration(req, res, next) {
  try {
    if (migrationRunnerDisabled) {
      throw new ApiError(
        410,
        "The temporary migration runner has been disabled after schema initialization.",
        "MIGRATION_RUNNER_DISABLED"
      );
    }
    if (!hasMigrationRunnerKey()) {
      throw new ApiError(
        503,
        "MIGRATION_RUNNER_KEY must be configured in server environment secrets before running migration.",
        "MIGRATION_RUNNER_KEY_NOT_CONFIGURED"
      );
    }
    const suppliedKey = extractMigrationKey(req);
    if (!suppliedKey || !timingSafeEqualSecret(suppliedKey, envConfig.migrationRunnerKey)) {
      throw new ApiError(403, "Invalid or missing migration runner key.", "INVALID_MIGRATION_KEY");
    }
    const missingSecrets = [];
    if (!getNeonReadiness().configured) missingSecrets.push("DATABASE_URL");
    if (!hasPersistentPickupCodeSecret()) missingSecrets.push("PICKUP_CODE_SECRET");
    if (!hasAdminBootstrapKey()) missingSecrets.push("ADMIN_BOOTSTRAP_KEY");
    if (missingSecrets.length > 0) {
      throw new ApiError(
        503,
        `Cannot execute migration until required server secrets are configured: ${missingSecrets.join(", ")}.`,
        "REQUIRED_SECRETS_MISSING"
      );
    }
    if (migrationInFlight) {
      throw new ApiError(
        409,
        "A migration execution is already in progress. Concurrent requests are blocked.",
        "MIGRATION_IN_PROGRESS"
      );
    }
    migrationInFlight = true;
    try {
      const preCheck = await inspectDatabaseState();
      if (preCheck.schemaReady) {
        migrationRunnerDisabled = true;
        throw new ApiError(
          410,
          "Database schema is already initialized. Temporary migration runner is now disabled.",
          "MIGRATION_RUNNER_DISABLED"
        );
      }
      if (preCheck.existingTableCount > 0) {
        throw new ApiError(
          409,
          `Refusing initial migration: public schema is not empty (${preCheck.existingTableCount} existing table(s) found).`,
          "SCHEMA_NOT_EMPTY"
        );
      }
      const result = await runMigration({ closePool: false });
      migrationRunnerDisabled = true;
      res.status(200).json({
        migrated: result.executed,
        runnerDisabled: true,
        database: result.after.database,
        before: {
          existingTableCount: result.before.existingTableCount,
          schemaReady: result.before.schemaReady
        },
        after: {
          existingTableCount: result.after.existingTableCount,
          existingTables: result.after.existingTables,
          missingTables: result.after.missingTables,
          schemaReady: result.after.schemaReady
        }
      });
    } finally {
      migrationInFlight = false;
    }
  } catch (err) {
    if (err instanceof ApiError) {
      next(err);
      return;
    }
    if (err instanceof Error && err.message.startsWith("Refusing to run migration:")) {
      next(new ApiError(409, err.message, "MIGRATION_PREFLIGHT_FAILED"));
      return;
    }
    next(err);
  }
}

// server/routes/healthRoutes.ts
import { Router } from "express";

// server/controllers/healthController.ts
init_db();
init_env();
async function getHealthStatus(_req, res) {
  const neon = getNeonReadiness();
  let schemaReady = false;
  let missingTables = [];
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
    status: "ok",
    service: "tavlo-api",
    database: {
      configured: neon.configured,
      sslRequired: neon.sslRequired,
      connected,
      schemaReady,
      missingTableCount: missingTables.length
    },
    security: {
      pickupCodeSecretConfigured: hasPersistentPickupCodeSecret(),
      adminBootstrapKeyConfigured: hasAdminBootstrapKey(),
      migrationRunnerKeyConfigured: hasMigrationRunnerKey()
    },
    storage: {
      mode: getActiveStorageMode(),
      persistentConfigured: isPersistentStorageConfigured(),
      publicMode: getActivePublicStorageMode(),
      publicConfigured: getActivePublicStorageMode() !== "unconfigured",
      privateMode: getActivePrivateStorageMode(),
      privateConfigured: getActivePrivateStorageMode() !== "unconfigured"
    },
    notifications: {
      mode: envConfig.isServerless ? "polling" : "sse"
    }
  });
}
async function getDatabaseHealthTest(_req, res) {
  const neon = getNeonReadiness();
  if (!neon.configured) {
    res.status(503).json({
      connected: false,
      schemaReady: false,
      code: "DATABASE_NOT_CONFIGURED",
      error: "DATABASE_URL secret is not configured in the server environment yet."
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
      existingTables: envConfig.isProduction ? void 0 : inspection.existingTables,
      missingTables: inspection.missingTables,
      schemaReady: inspection.schemaReady
    });
  } catch (err) {
    if (err instanceof DatabaseNotConfiguredError) {
      res.status(503).json({
        connected: false,
        schemaReady: false,
        code: "DATABASE_NOT_CONFIGURED",
        error: "DATABASE_URL secret is not configured in the server environment yet."
      });
      return;
    }
    const pgCode = typeof err === "object" && err !== null && "code" in err ? String(err.code || "") : "";
    console.error("[TAVLO DB Health Check Failed]", pgCode || "CONNECTION_ERROR");
    res.status(503).json({
      connected: false,
      schemaReady: false,
      code: "DATABASE_CONNECTION_FAILED",
      error: "Unable to connect to PostgreSQL database. Verify your DATABASE_URL secret and SSL settings."
    });
  }
}

// server/routes/healthRoutes.ts
var router = Router();
router.get("/", getHealthStatus);
router.get("/db", getDatabaseHealthTest);
var healthRoutes_default = router;

// server/routes/authRoutes.ts
import { Router as Router2 } from "express";

// server/controllers/authController.ts
init_db();
init_env();
import net from "net";

// server/middleware/auth.ts
init_db();
init_env();
var SESSION_COOKIE_NAME = "tavlo_session";
var DEMO_SESSION_COOKIE_NAME = "tavlo_demo_session";
function requireDatabaseConfigured(_req, res, next) {
  const neon = getNeonReadiness();
  if (!neon.configured) {
    res.status(503).json({
      error: "DATABASE_URL secret is not configured in the server environment yet.",
      code: "DATABASE_NOT_CONFIGURED"
    });
    return;
  }
  next();
}
function extractCookieValue(cookieHeader, name) {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const part of pairs) {
    const eqIndex = part.indexOf("=");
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
function clearDemoSessionCookie(req, res) {
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  const isHttps = Boolean(req.secure || proto.includes("https"));
  const attrs = isHttps ? "HttpOnly; Secure; SameSite=None; Partitioned" : "HttpOnly; SameSite=Lax";
  res.append("Set-Cookie", `${DEMO_SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; ${attrs}`);
}
function extractRequestToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice("Bearer ".length).trim();
    if (bearer) {
      return { token: bearer, method: "bearer" };
    }
  }
  const cookieToken = extractCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
  if (cookieToken) {
    return { token: cookieToken, method: "cookie" };
  }
  return { token: null, method: null };
}
function isCookieMutationCsrfSafe(req) {
  const method = req.method.toUpperCase();
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    return true;
  }
  const requestedWith = req.headers["x-requested-with"];
  if (typeof requestedWith === "string" && requestedWith.trim().length > 0) {
    return true;
  }
  const origin = req.headers.origin;
  const hostHeader = req.headers["x-forwarded-host"] || req.headers.host;
  const expectedHost = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (typeof origin === "string" && typeof expectedHost === "string") {
    try {
      const parsedOrigin = new URL(origin);
      return parsedOrigin.host === expectedHost;
    } catch {
      return false;
    }
  }
  return false;
}
async function resolveSessionUser(rawToken) {
  if (!rawToken || rawToken.length < 32) {
    return null;
  }
  const tokenHash = hashSessionToken(rawToken);
  const result = await queryDb(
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
    [tokenHash]
  );
  if (result.rows.length === 0) {
    return null;
  }
  const row = result.rows[0];
  if (!isValidRole(row.role)) {
    return null;
  }
  queryDb("UPDATE user_sessions SET last_used_at = NOW() WHERE id = $1", [row.session_id]).catch(
    () => {
    }
  );
  return {
    id: row.user_id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    sessionId: row.session_id
  };
}
async function authenticateRequest(req, res, next) {
  const neon = getNeonReadiness();
  if (!neon.configured) {
    res.status(503).json({
      error: "Database authentication is not configured yet.",
      code: "DATABASE_NOT_CONFIGURED"
    });
    return;
  }
  const { token, method } = extractRequestToken(req);
  if (!token || !method) {
    res.status(401).json({
      error: "Authentication is required. Please sign in.",
      code: "UNAUTHORIZED"
    });
    return;
  }
  if (method === "cookie" && !isCookieMutationCsrfSafe(req)) {
    res.status(403).json({
      error: "Request origin or custom header verification failed.",
      code: "CSRF_VERIFICATION_FAILED"
    });
    return;
  }
  try {
    const user = await resolveSessionUser(token);
    if (!user) {
      res.status(401).json({
        error: "Session is invalid, expired, or revoked. Please sign in again.",
        code: "INVALID_SESSION"
      });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}
async function optionalAuthenticate(req, _res, next) {
  try {
    const { token } = extractRequestToken(req);
    if (getNeonReadiness().configured && token) {
      const user = await resolveSessionUser(token);
      if (user) {
        req.user = user;
      }
    }
  } catch {
  }
  next();
}
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({
        error: "Authentication is required.",
        code: "UNAUTHORIZED"
      });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: "You do not have permission to access this resource.",
        code: "FORBIDDEN"
      });
      return;
    }
    next();
  };
}

// server/controllers/authController.ts
var SESSION_DURATION_DAYS = 7;
var SESSION_MAX_AGE_SECONDS = SESSION_DURATION_DAYS * 24 * 60 * 60;
function parseValidIpAddress(raw) {
  if (!raw || typeof raw !== "string") return null;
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
function extractClientIp(req) {
  const forwardedFor = req.headers["x-forwarded-for"];
  const firstForwarded = Array.isArray(forwardedFor) ? forwardedFor[0] : typeof forwardedFor === "string" ? forwardedFor.split(",")[0] : null;
  return parseValidIpAddress(firstForwarded) ?? parseValidIpAddress(req.ip) ?? parseValidIpAddress(req.socket?.remoteAddress) ?? null;
}
function isHttpsRequest(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  return Boolean(req.secure || proto.includes("https"));
}
function setSessionCookie(req, res, token) {
  const attrs = isHttpsRequest(req) ? "HttpOnly; Secure; SameSite=None; Partitioned" : "HttpOnly; SameSite=Lax";
  res.append(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; ${attrs}`
  );
}
function clearSessionCookie(req, res) {
  const attrs = isHttpsRequest(req) ? "HttpOnly; Secure; SameSite=None; Partitioned" : "HttpOnly; SameSite=Lax";
  res.append(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; ${attrs}`
  );
}
async function createUserSession(userId, req, client) {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAtDate = new Date(Date.now() + SESSION_DURATION_DAYS * 24 * 60 * 60 * 1e3);
  const userAgent = optionalTrimmedString(req.headers["user-agent"], 300);
  const clientIp = extractClientIp(req);
  const runner = client ? client.query.bind(client) : queryDb;
  await runner(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at, user_agent, ip_address)
     VALUES ($1, $2, $3, $4, $5::inet)`,
    [userId, tokenHash, expiresAtDate.toISOString(), userAgent, clientIp]
  );
  return {
    token: rawToken,
    expiresAt: expiresAtDate.toISOString()
  };
}
async function registerUser(req, res, next) {
  try {
    const body = req.body || {};
    const requestedRole = body.role;
    if (requestedRole === USER_ROLES.ADMIN) {
      throw new ApiError(403, "Administrator accounts cannot be created via public registration.", "FORBIDDEN_ROLE");
    }
    if (!isValidPublicRegistrationRole(requestedRole)) {
      throw new ApiError(400, "Role must be CUSTOMER or BUSINESS.", "INVALID_ROLE");
    }
    const email = normalizeEmail(body.email);
    const fullName = optionalTrimmedString(body.fullName, 120);
    const password = typeof body.password === "string" ? body.password : "";
    if (!fullName || fullName.length < 2) {
      throw new ApiError(400, "Full name must be at least 2 characters.", "INVALID_NAME");
    }
    if (!isValidEmail(email)) {
      throw new ApiError(400, "Please enter a valid email address.", "INVALID_EMAIL");
    }
    if (password.length < 8 || password.length > 128) {
      throw new ApiError(400, "Password must be between 8 and 128 characters.", "INVALID_PASSWORD");
    }
    if (body.confirmPassword !== void 0 && body.confirmPassword !== password) {
      throw new ApiError(400, "Password and confirmation password do not match.", "PASSWORD_MISMATCH");
    }
    const passwordHash = await hashPassword(password);
    if (requestedRole === USER_ROLES.CUSTOMER) {
      const phone = optionalTrimmedString(body.phone, 32);
      const area = optionalTrimmedString(body.area || body.preferredNeighborhood, 120);
      const city2 = optionalTrimmedString(body.city, 120) || "Rajahmundry";
      const state2 = optionalTrimmedString(body.state, 80) || "Andhra Pradesh";
      const country2 = optionalTrimmedString(body.country, 80) || "India";
      const preferredNeighborhood = area || city2;
      const created = await withTransaction(async (client) => {
        const dup = await client.query(
          "SELECT id FROM users WHERE LOWER(email) = $1",
          [email]
        );
        if (dup.rows.length > 0) {
          throw new ApiError(409, "An account with this email already exists.", "EMAIL_EXISTS");
        }
        const userRes = await client.query(
          `INSERT INTO users (email, password_hash, full_name, role, is_active)
           VALUES ($1, $2, $3, 'CUSTOMER', TRUE)
           RETURNING id, email, full_name, role, created_at`,
          [email, passwordHash, fullName]
        );
        const user = userRes.rows[0];
        await client.query(
          `INSERT INTO customer_profiles (user_id, phone, preferred_neighborhood, country, state, city, area)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [user.id, phone, preferredNeighborhood, country2, state2, city2, area]
        );
        const session = await createUserSession(user.id, req, client);
        return { user, session };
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
          role: created.user.role
        }
      });
      return;
    }
    const businessName = optionalTrimmedString(body.businessName, 160);
    const category = optionalTrimmedString(body.category, 80);
    const contactPhone = optionalTrimmedString(body.contactPhone, 32);
    const fssaiLicenseNumber = optionalTrimmedString(body.fssaiLicenseNumber, 14);
    const streetAddress = optionalTrimmedString(body.streetAddress, 240);
    const neighborhood = optionalTrimmedString(body.area || body.neighborhood, 120);
    const city = optionalTrimmedString(body.city, 120);
    const state = optionalTrimmedString(body.state, 80) || "Andhra Pradesh";
    const district = optionalTrimmedString(body.district, 80);
    const country = optionalTrimmedString(body.country, 80) || "India";
    const postalCode = optionalTrimmedString(body.postalCode, 24);
    const description = optionalTrimmedString(body.description, 600);
    const latRaw = body.latitude !== void 0 && body.latitude !== null && body.latitude !== "" ? Number(body.latitude) : null;
    const lngRaw = body.longitude !== void 0 && body.longitude !== null && body.longitude !== "" ? Number(body.longitude) : null;
    const latitude = latRaw !== null && Number.isFinite(latRaw) && latRaw >= -90 && latRaw <= 90 ? latRaw : null;
    const longitude = lngRaw !== null && Number.isFinite(lngRaw) && lngRaw >= -180 && lngRaw <= 180 ? lngRaw : null;
    if (!businessName || businessName.length < 2) {
      throw new ApiError(400, "Business name must be at least 2 characters.", "INVALID_BUSINESS_NAME");
    }
    if (!contactPhone || contactPhone.length < 7) {
      throw new ApiError(400, "Contact phone number is required for business registration.", "INVALID_PHONE");
    }
    if (!category) {
      throw new ApiError(400, "Business category is required.", "INVALID_CATEGORY");
    }
    if (!streetAddress || !neighborhood || !city) {
      throw new ApiError(
        400,
        "Street address, neighbourhood, and city are required for business registration.",
        "INVALID_ADDRESS"
      );
    }
    if (!isValidFssaiNumber(fssaiLicenseNumber)) {
      throw new ApiError(
        400,
        "FSSAI number must be a valid 14-digit number when provided.",
        "INVALID_FSSAI"
      );
    }
    const createdBusiness = await withTransaction(async (client) => {
      const dup = await client.query(
        "SELECT id FROM users WHERE LOWER(email) = $1",
        [email]
      );
      if (dup.rows.length > 0) {
        throw new ApiError(409, "An account with this email already exists.", "EMAIL_EXISTS");
      }
      if (fssaiLicenseNumber) {
        const fssaiDup = await client.query(
          "SELECT id FROM businesses WHERE fssai_license_number = $1",
          [fssaiLicenseNumber]
        );
        if (fssaiDup.rows.length > 0) {
          throw new ApiError(409, "This FSSAI registration number is already linked to a business.", "FSSAI_EXISTS");
        }
      }
      const userRes = await client.query(
        `INSERT INTO users (email, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, 'BUSINESS', TRUE)
         RETURNING id, email, full_name, role`,
        [email, passwordHash, fullName]
      );
      const user = userRes.rows[0];
      const bizRes = await client.query(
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
          longitude
        ]
      );
      const session = await createUserSession(user.id, req, client);
      return { user, business: bizRes.rows[0], session };
    });
    clearDemoSessionCookie(req, res);
    setSessionCookie(req, res, createdBusiness.session.token);
    void dispatchAdminNotifications({
      eventType: "NEW_BUSINESS_APPLICATION",
      title: "New business application received",
      body: `${createdBusiness.business.business_name} (${city}) registered for partner verification.`,
      linkPath: "/admin/verification",
      entityType: "business",
      entityId: createdBusiness.business.id,
      dedupKey: `new_biz_app_${createdBusiness.business.id}`,
      preferenceCategory: "approvalUpdates",
      isDemo: false
    });
    res.status(201).json({
      token: createdBusiness.session.token,
      expiresAt: createdBusiness.session.expiresAt,
      user: {
        id: createdBusiness.user.id,
        email: createdBusiness.user.email,
        fullName: createdBusiness.user.full_name,
        role: createdBusiness.user.role
      },
      business: {
        id: createdBusiness.business.id,
        businessName: createdBusiness.business.business_name,
        approvalStatus: createdBusiness.business.approval_status,
        isSuspended: createdBusiness.business.is_suspended
      }
    });
  } catch (err) {
    next(err);
  }
}
async function loginUser(req, res, next) {
  try {
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    const expectedRole = body.expectedRole;
    if (!isValidEmail(email) || !password) {
      throw new ApiError(400, "Email and password are required.", "INVALID_CREDENTIALS");
    }
    if (expectedRole !== void 0 && expectedRole !== null && expectedRole !== "" && !isValidRole(expectedRole)) {
      throw new ApiError(400, "Invalid account role specified for sign in.", "INVALID_ROLE");
    }
    const userRes = await queryDb(
      `SELECT id, email, password_hash, full_name, role, is_active, COALESCE(is_demo, FALSE) AS is_demo
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [email]
    );
    if (userRes.rows.length === 0) {
      throw new ApiError(401, "Invalid email or password.", "INVALID_CREDENTIALS");
    }
    const user = userRes.rows[0];
    if (user.is_demo) {
      throw new ApiError(
        403,
        'Demo accounts cannot be signed into with a password. Use the "View Demo" option instead.',
        "DEMO_ACCOUNT_LOGIN_BLOCKED"
      );
    }
    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) {
      throw new ApiError(401, "Invalid email or password.", "INVALID_CREDENTIALS");
    }
    if (!user.is_active) {
      throw new ApiError(403, "This account has been deactivated. Contact TAVLO support.", "ACCOUNT_DEACTIVATED");
    }
    if (expectedRole && user.role !== expectedRole) {
      throw new ApiError(
        403,
        `This sign-in portal is restricted to ${expectedRole} accounts.`,
        "ROLE_MISMATCH"
      );
    }
    let businessSummary = null;
    if (user.role === USER_ROLES.BUSINESS) {
      const bizRes = await queryDb(
        `SELECT id, business_name, approval_status, is_suspended, rejection_reason, suspension_reason
         FROM businesses
         WHERE owner_user_id = $1
         LIMIT 1`,
        [user.id]
      );
      if (bizRes.rows.length > 0) {
        const b = bizRes.rows[0];
        businessSummary = {
          id: b.id,
          businessName: b.business_name,
          approvalStatus: b.approval_status,
          isSuspended: b.is_suspended,
          rejectionReason: b.rejection_reason,
          suspensionReason: b.suspension_reason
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
        role: user.role
      },
      business: businessSummary
    });
  } catch (err) {
    next(err);
  }
}
async function logoutUser(req, res, next) {
  try {
    if (!req.user) {
      clearSessionCookie(req, res);
      throw new ApiError(401, "Authentication is required.", "UNAUTHORIZED");
    }
    await queryDb(
      "UPDATE user_sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL",
      [req.user.sessionId]
    );
    clearSessionCookie(req, res);
    res.status(200).json({ loggedOut: true });
  } catch (err) {
    next(err);
  }
}
async function getOptionalSession(req, res, next) {
  if (!req.user) {
    res.status(200).json({ user: null, business: null });
    return;
  }
  await getCurrentUser(req, res, next);
}
async function getCurrentUser(req, res, next) {
  try {
    if (!req.user) {
      throw new ApiError(401, "Authentication is required.", "UNAUTHORIZED");
    }
    let businessSummary = null;
    if (req.user.role === USER_ROLES.BUSINESS) {
      const bizRes = await queryDb(
        `SELECT id, business_name, approval_status, is_suspended, rejection_reason, suspension_reason
         FROM businesses
         WHERE owner_user_id = $1
         LIMIT 1`,
        [req.user.id]
      );
      if (bizRes.rows.length > 0) {
        const b = bizRes.rows[0];
        businessSummary = {
          id: b.id,
          businessName: b.business_name,
          approvalStatus: b.approval_status,
          isSuspended: b.is_suspended,
          rejectionReason: b.rejection_reason,
          suspensionReason: b.suspension_reason
        };
      }
    }
    res.status(200).json({
      user: {
        id: req.user.id,
        email: req.user.email,
        fullName: req.user.fullName,
        role: req.user.role
      },
      business: businessSummary
    });
  } catch (err) {
    next(err);
  }
}
async function getAdminBootstrapStatus(_req, res, next) {
  try {
    const result = await queryDb(
      `SELECT EXISTS (
         SELECT 1 FROM users WHERE role = 'ADMIN' AND COALESCE(is_demo, FALSE) = FALSE
       ) AS exists`
    );
    res.status(200).json({
      adminExists: Boolean(result.rows[0]?.exists),
      bootstrapKeyRequired: true,
      bootstrapKeyConfigured: hasAdminBootstrapKey()
    });
  } catch (err) {
    next(err);
  }
}
async function setupInitialAdmin(req, res, next) {
  try {
    if (!hasAdminBootstrapKey()) {
      throw new ApiError(
        503,
        "ADMIN_BOOTSTRAP_KEY must be configured in server secrets before using first-run web setup.",
        "ADMIN_BOOTSTRAP_NOT_CONFIGURED"
      );
    }
    const body = req.body || {};
    const fullName = optionalTrimmedString(body.fullName, 120);
    const email = normalizeEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    const bootstrapKey = typeof body.bootstrapKey === "string" ? body.bootstrapKey.trim() : "";
    if (!bootstrapKey || !timingSafeEqualText(bootstrapKey, envConfig.adminBootstrapKey)) {
      throw new ApiError(403, "Invalid or missing admin bootstrap key.", "INVALID_BOOTSTRAP_KEY");
    }
    if (!isNonEmptyString(fullName, 120) || fullName.length < 2) {
      throw new ApiError(400, "Full name must be at least 2 characters.", "INVALID_NAME");
    }
    if (!isValidEmail(email)) {
      throw new ApiError(400, "Please enter a valid email address.", "INVALID_EMAIL");
    }
    if (password.length < 10 || password.length > 128) {
      throw new ApiError(400, "Admin password must be at least 10 characters.", "INVALID_PASSWORD");
    }
    const passwordHash = await hashPassword(password);
    const created = await withTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(842901)");
      const adminCheck = await client.query(
        `SELECT id FROM users WHERE role = 'ADMIN' AND COALESCE(is_demo, FALSE) = FALSE LIMIT 1`
      );
      if (adminCheck.rows.length > 0) {
        throw new ApiError(
          403,
          "An administrator account already exists. Please sign in normally.",
          "ADMIN_ALREADY_EXISTS"
        );
      }
      const dup = await client.query(
        "SELECT id FROM users WHERE LOWER(email) = $1",
        [email]
      );
      if (dup.rows.length > 0) {
        throw new ApiError(409, "An account with this email already exists.", "EMAIL_EXISTS");
      }
      const userRes = await client.query(
        `INSERT INTO users (email, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, 'ADMIN', TRUE)
         RETURNING id, email, full_name, role`,
        [email, passwordHash, fullName]
      );
      const user = userRes.rows[0];
      const session = await createUserSession(user.id, req, client);
      return { user, session };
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
        role: created.user.role
      }
    });
  } catch (err) {
    next(err);
  }
}
async function changePassword(req, res, next) {
  try {
    if (!req.user) {
      throw new ApiError(401, "Authentication is required.", "UNAUTHORIZED");
    }
    const body = req.body || {};
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const confirmPassword = body.confirmPassword;
    const minLen = req.user.role === USER_ROLES.ADMIN ? 10 : 8;
    if (!currentPassword) {
      throw new ApiError(400, "Current password is required.", "INVALID_CURRENT_PASSWORD");
    }
    if (newPassword.length < minLen || newPassword.length > 128) {
      throw new ApiError(
        400,
        `New password must be between ${minLen} and 128 characters.`,
        "INVALID_NEW_PASSWORD"
      );
    }
    if (confirmPassword !== void 0 && confirmPassword !== newPassword) {
      throw new ApiError(400, "New password and confirmation password do not match.", "PASSWORD_MISMATCH");
    }
    if (currentPassword === newPassword) {
      throw new ApiError(
        400,
        "New password must be different from your current password.",
        "PASSWORD_UNCHANGED"
      );
    }
    const userRes = await queryDb(
      "SELECT id, password_hash, is_active FROM users WHERE id = $1 LIMIT 1",
      [req.user.id]
    );
    if (userRes.rows.length === 0 || !userRes.rows[0].is_active) {
      throw new ApiError(401, "Account is unavailable.", "UNAUTHORIZED");
    }
    const valid = await verifyPassword(currentPassword, userRes.rows[0].password_hash);
    if (!valid) {
      throw new ApiError(400, "Current password is incorrect.", "INVALID_CURRENT_PASSWORD");
    }
    const nextHash = await hashPassword(newPassword);
    const revokedOtherSessions = await withTransaction(async (client) => {
      await client.query("UPDATE users SET password_hash = $1 WHERE id = $2", [nextHash, req.user.id]);
      const revokeRes = await client.query(
        `UPDATE user_sessions
         SET revoked_at = NOW()
         WHERE user_id = $1
           AND id <> $2
           AND revoked_at IS NULL`,
        [req.user.id, req.user.sessionId]
      );
      return revokeRes.rowCount || 0;
    });
    res.status(200).json({
      updated: true,
      revokedOtherSessions,
      message: "Password updated successfully."
    });
  } catch (err) {
    next(err);
  }
}

// server/middleware/rateLimiter.ts
function createRateLimiter(options) {
  const store = /* @__PURE__ */ new Map();
  const { windowMs, maxRequests, keyPrefix, message, keyFn } = options;
  return (req, res, next) => {
    const now = Date.now();
    if (store.size > 5e3) {
      for (const [key, entry] of store.entries()) {
        if (entry.resetAt <= now) {
          store.delete(key);
        }
      }
    }
    const clientIp = String(req.ip || req.socket?.remoteAddress || "unknown");
    const customPart = keyFn ? keyFn(req) : "";
    const storeKey = `${keyPrefix}:${clientIp}:${customPart}`;
    const existing = store.get(storeKey);
    if (!existing || existing.resetAt <= now) {
      store.set(storeKey, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (existing.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1e3));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: message || "Too many requests. Please wait a moment before trying again.",
        code: "RATE_LIMITED"
      });
      return;
    }
    existing.count += 1;
    next();
  };
}

// server/routes/authRoutes.ts
var router2 = Router2();
var registerRateLimiter = createRateLimiter({
  keyPrefix: "auth_register",
  windowMs: 15 * 60 * 1e3,
  maxRequests: 40,
  message: "Too many registration attempts. Please try again in a few minutes."
});
var loginRateLimiter = createRateLimiter({
  keyPrefix: "auth_login",
  windowMs: 15 * 60 * 1e3,
  maxRequests: 60,
  keyFn: (req) => String(req.body?.email || "").trim().toLowerCase(),
  message: "Too many sign-in attempts. Please wait a moment and try again."
});
var adminSetupRateLimiter = createRateLimiter({
  keyPrefix: "auth_admin_setup",
  windowMs: 15 * 60 * 1e3,
  maxRequests: 15,
  message: "Too many admin bootstrap attempts. Please wait before retrying."
});
router2.post("/register", requireDatabaseConfigured, registerRateLimiter, registerUser);
router2.post("/login", requireDatabaseConfigured, loginRateLimiter, loginUser);
router2.post("/signin", requireDatabaseConfigured, loginRateLimiter, loginUser);
router2.post("/logout", requireDatabaseConfigured, authenticateRequest, logoutUser);
router2.post("/change-password", requireDatabaseConfigured, authenticateRequest, changePassword);
router2.get("/me", requireDatabaseConfigured, authenticateRequest, getCurrentUser);
router2.get("/session", requireDatabaseConfigured, optionalAuthenticate, getOptionalSession);
router2.get("/admin/status", requireDatabaseConfigured, getAdminBootstrapStatus);
router2.post("/admin/setup", requireDatabaseConfigured, adminSetupRateLimiter, setupInitialAdmin);
var authRoutes_default = router2;

// server/routes/geoRoutes.ts
import { Router as Router3 } from "express";

// server/controllers/geoController.ts
init_db();
init_env();
function isUndefinedTableError2(err) {
  return typeof err === "object" && err !== null && "code" in err && err.code === "42P01";
}
async function getCityCoverageEndpoint(_req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({ operationalCities: [], upcomingCities: [], defaultCity: null });
    return;
  }
  try {
    const cities = await getAllCityCoverage();
    const operationalCities = cities.filter((c) => c.isOperational);
    const upcomingCities = cities.filter((c) => !c.isOperational);
    res.status(200).json({
      operationalCities,
      upcomingCities,
      defaultCity: operationalCities[0] || null
    });
  } catch (err) {
    if (isUndefinedTableError2(err)) {
      res.status(200).json({ operationalCities: [], upcomingCities: [], defaultCity: null });
      return;
    }
    next(err);
  }
}
async function checkCityCoverageEndpoint(req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({
      supported: false,
      matchedCity: null,
      operationalCities: [],
      upcomingCities: [],
      message: null
    });
    return;
  }
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const latRaw = req.query.lat !== void 0 ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== void 0 ? Number(req.query.lng) : NaN;
    const resolution = await resolveCityCoverage({
      city,
      lat: Number.isFinite(latRaw) ? latRaw : null,
      lng: Number.isFinite(lngRaw) ? lngRaw : null
    });
    res.status(200).json({
      supported: resolution.supported,
      matchedCity: resolution.matchedCity,
      operationalCities: resolution.operationalCities,
      upcomingCities: resolution.upcomingCities,
      message: resolution.message
    });
  } catch (err) {
    next(err);
  }
}
async function getGeoHierarchy(req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({ items: [] });
    return;
  }
  try {
    const levelParam = typeof req.query.level === "string" ? req.query.level.toUpperCase() : "";
    const parentId = optionalTrimmedString(req.query.parentId, 60);
    const conditions = ["is_active = TRUE"];
    const params = [];
    if (["COUNTRY", "STATE", "DISTRICT", "CITY", "AREA"].includes(levelParam)) {
      params.push(levelParam);
      conditions.push(`level = $${params.length}`);
    }
    if (parentId) {
      if (!isValidUuid(parentId)) {
        throw new ApiError(400, "Invalid parent location ID.", "INVALID_PARENT_ID");
      }
      params.push(parentId);
      conditions.push(`parent_id = $${params.length}`);
    }
    const result = await queryDb(
      `SELECT id, parent_id, level, name, slug, postal_code, latitude, longitude
       FROM geo_locations
       WHERE ${conditions.join(" AND ")}
       ORDER BY level ASC, name ASC`,
      params
    );
    res.status(200).json({
      items: result.rows.map((r) => ({
        id: r.id,
        parentId: r.parent_id,
        level: r.level,
        name: r.name,
        slug: r.slug,
        postalCode: r.postal_code,
        latitude: r.latitude,
        longitude: r.longitude
      }))
    });
  } catch (err) {
    if (isUndefinedTableError2(err)) {
      res.status(200).json({ items: [] });
      return;
    }
    next(err);
  }
}
async function getPublicCategories(req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({ items: [] });
    return;
  }
  try {
    const [catsRes, subsRes, activeCountRes] = await Promise.all([
      queryDb(
        `SELECT id, name, slug, description, icon_name, sort_order
         FROM categories
         WHERE is_active = TRUE
         ORDER BY sort_order ASC, name ASC`
      ),
      queryDb(
        `SELECT id, category_id, name, slug, sort_order
         FROM subcategories
         WHERE is_active = TRUE
         ORDER BY sort_order ASC, name ASC`
      ),
      queryDb(
        `SELECT fl.category, COUNT(*) AS active_count
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.status = 'ACTIVE'
           AND fl.remaining_quantity > 0
           AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED'
           AND b.is_suspended = FALSE
           AND COALESCE(b.is_demo, FALSE) = $1
           AND COALESCE(fl.is_demo, FALSE) = $1
           AND u.is_active = TRUE
         GROUP BY fl.category`,
        [false]
      )
    ]);
    const countByName = /* @__PURE__ */ new Map();
    for (const row of activeCountRes.rows) {
      countByName.set(row.category.toLowerCase(), Number(row.active_count || 0));
    }
    const subsByCat = /* @__PURE__ */ new Map();
    for (const sub of subsRes.rows) {
      const list = subsByCat.get(sub.category_id) || [];
      list.push({
        id: sub.id,
        categoryId: sub.category_id,
        name: sub.name,
        slug: sub.slug,
        sortOrder: sub.sort_order
      });
      subsByCat.set(sub.category_id, list);
    }
    res.status(200).json({
      items: catsRes.rows.map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.slug,
        description: c.description,
        iconName: c.icon_name,
        sortOrder: c.sort_order,
        activeListingsCount: countByName.get(c.name.toLowerCase()) || 0,
        subcategories: subsByCat.get(c.id) || []
      }))
    });
  } catch (err) {
    if (isUndefinedTableError2(err)) {
      res.status(200).json({ items: [] });
      return;
    }
    next(err);
  }
}
async function geocodeAddressEndpoint(req, res, next) {
  try {
    const query = optionalTrimmedString(req.body?.query || req.body?.address, 300);
    const regionCode = optionalTrimmedString(req.body?.regionCode, 2) || void 0;
    if (!query) {
      throw new ApiError(400, "Please enter an address or area to geocode.", "INVALID_ADDRESS");
    }
    const results = await forwardGeocodeAddress(query, regionCode);
    res.status(200).json({ results });
  } catch (err) {
    next(err);
  }
}
async function reverseGeocodeEndpoint(req, res, next) {
  try {
    const lat = Number(req.body?.lat ?? req.body?.latitude);
    const lng = Number(req.body?.lng ?? req.body?.longitude);
    if (!isValidCoordinates(lat, lng)) {
      throw new ApiError(400, "Valid latitude and longitude are required.", "INVALID_COORDINATES");
    }
    const result = await reverseGeocodeCoordinates(lat, lng);
    res.status(200).json({ result });
  } catch (err) {
    next(err);
  }
}
async function listPublicNearbyStores(req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({ supported: true, message: null, matchedCity: null, items: [] });
    return;
  }
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const area = optionalTrimmedString(req.query.area, 120);
    const search = optionalTrimmedString(req.query.q, 120);
    const latRaw = req.query.lat !== void 0 ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== void 0 ? Number(req.query.lng) : NaN;
    const hasCoords = isValidCoordinates(latRaw, lngRaw);
    const radiusKmRaw = Number(req.query.radiusKm);
    const radiusKm = Number.isFinite(radiusKmRaw) && radiusKmRaw > 0 ? Math.min(radiusKmRaw, 100) : null;
    const swLat = req.query.swLat !== void 0 ? Number(req.query.swLat) : NaN;
    const swLng = req.query.swLng !== void 0 ? Number(req.query.swLng) : NaN;
    const neLat = req.query.neLat !== void 0 ? Number(req.query.neLat) : NaN;
    const neLng = req.query.neLng !== void 0 ? Number(req.query.neLng) : NaN;
    const hasBounds = isValidCoordinates(swLat, swLng) && isValidCoordinates(neLat, neLng) && neLat >= swLat && neLng >= swLng;
    const coverage = await resolveCityCoverage({
      city,
      lat: !city && hasCoords ? latRaw : null,
      lng: !city && hasCoords ? lngRaw : null
    });
    if (city && city !== "All" && !coverage.supported) {
      res.status(200).json({
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: []
      });
      return;
    }
    if (!city && hasCoords && !coverage.supported) {
      res.status(200).json({
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: []
      });
      return;
    }
    const demoOnly = false;
    const conditions = [
      "b.approval_status = 'APPROVED'",
      "b.is_suspended = FALSE",
      "u.is_active = TRUE"
    ];
    const params = [demoOnly];
    conditions.push(`COALESCE(b.is_demo, FALSE) = $1`);
    if (coverage.matchNamesLower.length > 0) {
      params.push(coverage.matchNamesLower);
      conditions.push(`LOWER(b.city) = ANY($${params.length}::text[])`);
    } else if (city && city !== "All") {
      params.push(city);
      conditions.push(`LOWER(b.city) = LOWER($${params.length})`);
    }
    if (area && area !== "All") {
      params.push(area);
      conditions.push(`LOWER(COALESCE(b.area, b.neighborhood)) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.category ILIKE $${idx} OR b.neighborhood ILIKE $${idx} OR COALESCE(b.area, '') ILIKE $${idx} OR b.city ILIKE $${idx})`
      );
    }
    if (hasBounds) {
      params.push(swLat, neLat, swLng, neLng);
      const bStart = params.length - 3;
      conditions.push(
        `COALESCE(b.pickup_latitude, b.latitude) BETWEEN $${bStart} AND $${bStart + 1} AND COALESCE(b.pickup_longitude, b.longitude) BETWEEN $${bStart + 2} AND $${bStart + 3}`
      );
    }
    const result = await queryDb(
      `SELECT
         b.id,
         b.business_name,
         b.display_name,
         b.category,
         b.description,
         b.street_address,
         b.pickup_street_address,
         b.neighborhood,
         b.area,
         b.city,
         b.state,
         b.country,
         b.postal_code,
         b.latitude,
         b.longitude,
         b.pickup_latitude,
         b.pickup_longitude,
         b.pickup_instructions,
         b.verification_status,
         COUNT(fl.id) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS active_listings_count,
         MIN(fl.surplus_price_cents) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS min_surplus_price_cents,
         MIN(fl.pickup_end_at) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS next_pickup_end_at
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN food_listings fl ON fl.business_id = b.id
       WHERE ${conditions.join(" AND ")}
       GROUP BY b.id
       ORDER BY active_listings_count DESC, b.business_name ASC`,
      params
    );
    let stores = result.rows.map((row) => {
      const storeLat = row.pickup_latitude ?? row.latitude;
      const storeLng = row.pickup_longitude ?? row.longitude;
      const distanceKm = hasCoords && storeLat !== null && storeLng !== null ? calculateHaversineKm(latRaw, lngRaw, storeLat, storeLng) : null;
      return {
        id: row.id,
        businessName: row.display_name || row.business_name,
        legalName: row.business_name,
        category: row.category,
        description: row.description,
        streetAddress: row.pickup_street_address || row.street_address,
        neighborhood: row.area || row.neighborhood,
        area: row.area || row.neighborhood,
        city: coverage.matchedCity?.cityName || row.city,
        rawCity: row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: storeLat,
        longitude: storeLng,
        pickupInstructions: row.pickup_instructions,
        verificationStatus: row.verification_status,
        activeListingsCount: Number(row.active_listings_count || 0),
        minSurplusPriceCents: row.min_surplus_price_cents ? Number(row.min_surplus_price_cents) : null,
        nextPickupEndAt: row.next_pickup_end_at,
        distanceKm
      };
    });
    if (hasCoords && radiusKm !== null) {
      stores = stores.filter((s) => s.distanceKm === null || s.distanceKm <= radiusKm);
    }
    if (hasCoords) {
      stores.sort((a, b) => {
        if (a.distanceKm !== null && b.distanceKm !== null) {
          return a.distanceKm - b.distanceKm;
        }
        if (a.distanceKm !== null) return -1;
        if (b.distanceKm !== null) return 1;
        return b.activeListingsCount - a.activeListingsCount;
      });
    }
    res.status(200).json({
      supported: true,
      message: null,
      matchedCity: coverage.matchedCity,
      items: stores
    });
  } catch (err) {
    if (isUndefinedTableError2(err)) {
      res.status(200).json({ supported: true, message: null, matchedCity: null, items: [] });
      return;
    }
    next(err);
  }
}
async function listPublicDirectory(req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({ supported: true, message: null, matchedCity: null, items: [] });
    return;
  }
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const area = optionalTrimmedString(req.query.area, 120);
    const category = optionalTrimmedString(req.query.category, 80);
    const search = optionalTrimmedString(req.query.q, 120);
    const demoOnly = false;
    const latRaw = req.query.lat !== void 0 ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== void 0 ? Number(req.query.lng) : NaN;
    const hasCoords = isValidCoordinates(latRaw, lngRaw);
    const radiusKmRaw = Number(req.query.radiusKm);
    const radiusKm = Number.isFinite(radiusKmRaw) && radiusKmRaw > 0 ? Math.min(radiusKmRaw, 100) : null;
    const coverage = await resolveCityCoverage({
      city,
      lat: !city && hasCoords ? latRaw : null,
      lng: !city && hasCoords ? lngRaw : null
    });
    if (city && city !== "All" && !coverage.supported || !city && hasCoords && !coverage.supported) {
      res.status(200).json({
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: []
      });
      return;
    }
    const partnerConds = [
      "b.approval_status = 'APPROVED'",
      "b.is_suspended = FALSE",
      "u.is_active = TRUE",
      "COALESCE(b.is_demo, FALSE) = $1"
    ];
    const partnerParams = [demoOnly];
    if (coverage.matchNamesLower.length > 0) {
      partnerParams.push(coverage.matchNamesLower);
      partnerConds.push(`LOWER(b.city) = ANY($${partnerParams.length}::text[])`);
    } else if (city && city !== "All") {
      partnerParams.push(city);
      partnerConds.push(`LOWER(b.city) = LOWER($${partnerParams.length})`);
    }
    if (area && area !== "All") {
      partnerParams.push(area);
      partnerConds.push(`LOWER(COALESCE(b.area, b.neighborhood)) = LOWER($${partnerParams.length})`);
    }
    if (category && category !== "All") {
      partnerParams.push(category);
      partnerConds.push(`LOWER(b.category) = LOWER($${partnerParams.length})`);
    }
    if (search) {
      partnerParams.push(`%${search}%`);
      const idx = partnerParams.length;
      partnerConds.push(
        `(b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.category ILIKE $${idx} OR COALESCE(b.area, b.neighborhood) ILIKE $${idx} OR b.street_address ILIKE $${idx})`
      );
    }
    const partnersRes = await queryDb(
      `SELECT
         b.id, b.business_name, b.display_name, b.category, b.description,
         b.street_address, b.pickup_street_address, b.landmark, b.neighborhood, b.area,
         b.city, b.district, b.state, b.country, b.postal_code,
         b.latitude, b.longitude, b.pickup_latitude, b.pickup_longitude,
         b.formatted_address, b.google_place_id, b.geocode_source,
         COALESCE(b.location_verification_status, 'UNVERIFIED') AS location_verification_status,
         b.verification_status, b.contact_phone, COALESCE(b.is_demo, FALSE) AS is_demo,
         b.directory_entry_id,
         COUNT(fl.id) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS active_listings_count,
         MIN(fl.surplus_price_cents) FILTER (
           WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         ) AS min_surplus_price_cents,
         (SELECT COUNT(*) FROM product_catalogue_items pci WHERE pci.business_id = b.id AND pci.is_available = TRUE AND COALESCE(pci.is_demo, FALSE) = COALESCE(b.is_demo, FALSE)) AS catalogue_count
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN food_listings fl ON fl.business_id = b.id AND COALESCE(fl.is_demo, FALSE) = COALESCE(b.is_demo, FALSE)
       WHERE ${partnerConds.join(" AND ")}
       GROUP BY b.id`,
      partnerParams
    );
    const dirConds = [
      "d.is_demo = FALSE",
      "d.directory_status NOT IN ('REJECTED', 'SUSPENDED')",
      "d.claimed_business_id IS NULL"
    ];
    const dirParams = [];
    if (coverage.matchNamesLower.length > 0) {
      dirParams.push(coverage.matchNamesLower);
      dirConds.push(`LOWER(d.city) = ANY($${dirParams.length}::text[])`);
    } else if (city && city !== "All") {
      dirParams.push(city);
      dirConds.push(`LOWER(d.city) = LOWER($${dirParams.length})`);
    }
    if (area && area !== "All") {
      dirParams.push(area);
      dirConds.push(`LOWER(d.area) = LOWER($${dirParams.length})`);
    }
    if (category && category !== "All") {
      dirParams.push(category);
      dirConds.push(`LOWER(d.primary_category) = LOWER($${dirParams.length})`);
    }
    if (search) {
      dirParams.push(`%${search}%`);
      const idx = dirParams.length;
      dirConds.push(
        `(d.business_name ILIKE $${idx} OR COALESCE(d.display_name, '') ILIKE $${idx} OR d.primary_category ILIKE $${idx} OR d.area ILIKE $${idx} OR d.street_address ILIKE $${idx})`
      );
    }
    const dirRes = await queryDb(
      `SELECT
         d.*,
         (SELECT COUNT(*) FROM product_catalogue_items pci WHERE pci.directory_entry_id = d.id AND pci.is_available = TRUE AND pci.is_demo = FALSE) AS catalogue_count
       FROM business_directory_entries d
       WHERE ${dirConds.join(" AND ")}
       ORDER BY d.business_name ASC`,
      dirParams
    );
    const partnerIds = partnersRes.rows.map((r) => r.id);
    const previewByBiz = /* @__PURE__ */ new Map();
    if (partnerIds.length > 0) {
      const previewRes = await queryDb(
        `SELECT id, business_id, title, category, image_url, original_price_cents,
                surplus_price_cents, remaining_quantity, pickup_start_at, pickup_end_at
         FROM (
           SELECT fl.*,
                  ROW_NUMBER() OVER (PARTITION BY fl.business_id ORDER BY fl.is_featured DESC, fl.pickup_end_at ASC) AS rn
           FROM food_listings fl
           WHERE fl.business_id = ANY($1::uuid[])
             AND fl.status = 'ACTIVE'
             AND fl.remaining_quantity > 0
             AND fl.pickup_end_at > NOW()
             AND COALESCE(fl.is_demo, FALSE) = $2
         ) ranked
         WHERE rn <= 4`,
        [partnerIds, demoOnly]
      );
      for (const p of previewRes.rows) {
        const list = previewByBiz.get(p.business_id) || [];
        list.push({
          id: p.id,
          title: p.title,
          category: p.category,
          imageUrl: p.image_url,
          originalPriceCents: Number(p.original_price_cents),
          surplusPriceCents: Number(p.surplus_price_cents),
          remainingQuantity: p.remaining_quantity,
          pickupStartAt: p.pickup_start_at,
          pickupEndAt: p.pickup_end_at
        });
        previewByBiz.set(p.business_id, list);
      }
    }
    const partnerItems = partnersRes.rows.map((row) => {
      const lat = row.pickup_latitude ?? row.latitude;
      const lng = row.pickup_longitude ?? row.longitude;
      const distanceKm = hasCoords && lat !== null && lng !== null ? calculateHaversineKm(latRaw, lngRaw, lat, lng) : null;
      return {
        id: row.id,
        businessId: row.id,
        directoryEntryId: row.directory_entry_id,
        entryType: row.is_demo ? "DEMO_PARTNER" : "PARTNER",
        isPartner: true,
        isDemo: Boolean(row.is_demo),
        businessName: row.display_name || row.business_name,
        legalName: row.business_name,
        category: row.category,
        description: row.description,
        streetAddress: row.pickup_street_address || row.street_address,
        landmark: row.landmark,
        area: row.area || row.neighborhood,
        neighborhood: row.area || row.neighborhood,
        city: coverage.matchedCity?.cityName || row.city,
        district: row.district,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: lat,
        longitude: lng,
        formattedAddress: row.formatted_address,
        placeId: row.google_place_id,
        geocodeSource: row.geocode_source,
        locationVerificationStatus: row.location_verification_status || "UNVERIFIED",
        directoryStatus: row.is_demo ? "DEMO_PARTNER" : "VERIFIED_PARTNER",
        partnerBadge: row.is_demo ? "Simulated Demo Store" : "Verified TAVLO Partner",
        verificationStatus: row.verification_status,
        displayPhonePublic: row.contact_phone,
        hoursText: null,
        sourceUrl: null,
        sourceEvidenceNote: row.is_demo ? "Simulated Hukumpeta store visible only while Demo Mode is active." : null,
        activeListingsCount: Number(row.active_listings_count || 0),
        minSurplusPriceCents: row.min_surplus_price_cents ? Number(row.min_surplus_price_cents) : null,
        catalogueCount: Number(row.catalogue_count || 0),
        previewProducts: previewByBiz.get(row.id) || [],
        distanceKm
      };
    });
    const directoryItems = dirRes.rows.map((d) => {
      const distanceKm = hasCoords && d.latitude !== null && d.longitude !== null ? calculateHaversineKm(latRaw, lngRaw, d.latitude, d.longitude) : null;
      return {
        id: d.id,
        businessId: null,
        directoryEntryId: d.id,
        canonicalKey: d.canonical_key,
        entryType: "DIRECTORY",
        isPartner: false,
        isDemo: false,
        businessName: d.display_name || d.business_name,
        legalName: d.business_name,
        category: d.primary_category,
        description: d.source_evidence_note,
        streetAddress: d.street_address,
        landmark: d.landmark,
        area: d.area,
        neighborhood: d.area,
        city: coverage.matchedCity?.cityName || d.city,
        district: d.district,
        state: d.state,
        country: d.country,
        postalCode: d.postal_code,
        latitude: d.latitude,
        longitude: d.longitude,
        formattedAddress: d.formatted_address,
        placeId: d.place_id,
        geocodeSource: d.geocode_source,
        locationVerificationStatus: d.location_verification_status,
        directoryStatus: d.directory_status,
        partnerBadge: "Not yet a TAVLO partner",
        verificationStatus: d.location_verification_status,
        displayPhonePublic: d.display_phone_public,
        hoursText: d.hours_text,
        sourceUrl: d.source_url,
        sourceEvidenceNote: d.source_evidence_note,
        activeListingsCount: 0,
        minSurplusPriceCents: null,
        catalogueCount: Number(d.catalogue_count || 0),
        previewProducts: [],
        distanceKm
      };
    });
    let combined = [...partnerItems, ...directoryItems];
    if (hasCoords && radiusKm !== null) {
      combined = combined.filter((s) => s.distanceKm === null || s.distanceKm <= radiusKm);
    }
    combined.sort((a, b) => {
      if (a.isPartner !== b.isPartner) return a.isPartner ? -1 : 1;
      if (a.activeListingsCount !== b.activeListingsCount) return b.activeListingsCount - a.activeListingsCount;
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      return a.businessName.localeCompare(b.businessName);
    });
    res.status(200).json({
      supported: true,
      message: null,
      matchedCity: coverage.matchedCity,
      items: combined
    });
  } catch (err) {
    if (isUndefinedTableError2(err)) {
      res.status(200).json({ supported: true, message: null, matchedCity: null, items: [] });
      return;
    }
    next(err);
  }
}
async function listPublicProductCatalogue(req, res, next) {
  if (!getNeonReadiness().configured) {
    res.status(200).json({ items: [] });
    return;
  }
  try {
    const directoryEntryId = optionalTrimmedString(req.query.directoryEntryId, 60);
    const businessId = optionalTrimmedString(req.query.businessId, 60);
    const category = optionalTrimmedString(req.query.category, 80);
    const search = optionalTrimmedString(req.query.q, 120);
    const demoOnly = false;
    const conds = [
      "pci.is_available = TRUE",
      "COALESCE(pci.is_demo, FALSE) = $1",
      "(pci.directory_entry_id IS NULL OR d.directory_status NOT IN ('REJECTED', 'SUSPENDED'))",
      "(pci.business_id IS NULL OR (b.approval_status = 'APPROVED' AND b.is_suspended = FALSE))"
    ];
    const params = [demoOnly];
    if (directoryEntryId && isValidUuid(directoryEntryId)) {
      params.push(directoryEntryId);
      conds.push(`pci.directory_entry_id = $${params.length}`);
    }
    if (businessId && isValidUuid(businessId)) {
      params.push(businessId);
      conds.push(`pci.business_id = $${params.length}`);
    }
    if (category && category !== "All") {
      params.push(category);
      conds.push(`LOWER(pci.category) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conds.push(
        `(pci.title ILIKE $${idx} OR pci.category ILIKE $${idx} OR COALESCE(pci.description, '') ILIKE $${idx} OR COALESCE(d.business_name, b.business_name, '') ILIKE $${idx})`
      );
    }
    const rowsRes = await queryDb(
      `SELECT
         pci.id, pci.canonical_key, pci.directory_entry_id, pci.business_id,
         COALESCE(d.display_name, d.business_name, b.display_name, b.business_name) AS store_name,
         COALESCE(d.area, b.area, b.neighborhood) AS store_area,
         COALESCE(d.city, b.city) AS store_city,
         pci.title, pci.category, pci.description, pci.unit_size, pci.price_cents,
         pci.currency, pci.variant_notes, pci.source_url, pci.source_provenance,
         pci.image_url, pci.is_demo
       FROM product_catalogue_items pci
       LEFT JOIN business_directory_entries d ON d.id = pci.directory_entry_id
       LEFT JOIN businesses b ON b.id = pci.business_id
       WHERE ${conds.join(" AND ")}
       ORDER BY pci.category ASC, pci.title ASC
       LIMIT 100`,
      params
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        canonicalKey: r.canonical_key,
        directoryEntryId: r.directory_entry_id,
        businessId: r.business_id,
        storeName: r.store_name,
        storeArea: r.store_area,
        storeCity: r.store_city,
        title: r.title,
        category: r.category,
        description: r.description,
        unitSize: r.unit_size,
        priceCents: r.price_cents !== null ? Number(r.price_cents) : null,
        currency: r.currency,
        variantNotes: r.variant_notes,
        sourceUrl: r.source_url,
        sourceProvenance: r.source_provenance,
        imageUrl: r.image_url,
        isDemo: Boolean(r.is_demo),
        isCatalogueOnly: true,
        reservable: false
      }))
    });
  } catch (err) {
    if (isUndefinedTableError2(err)) {
      res.status(200).json({ items: [] });
      return;
    }
    next(err);
  }
}
async function getPublicStoreDetail(req, res, next) {
  if (!getNeonReadiness().configured) {
    throw new ApiError(503, "Database not configured.", "DATABASE_NOT_CONFIGURED");
  }
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid store ID.", "INVALID_ID");
    }
    const bizRes = await queryDb(
      `SELECT b.id, b.business_name, b.display_name, b.category, b.description, b.contact_phone,
              b.street_address, b.pickup_street_address, b.landmark, b.neighborhood, b.area,
              b.city, b.district, b.state, b.country, b.postal_code,
              b.latitude, b.longitude, b.pickup_latitude, b.pickup_longitude,
              b.pickup_instructions, b.fssai_license_number, b.verification_status,
              b.location_verification_status, COALESCE(b.is_demo, FALSE) AS is_demo
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       WHERE b.id = $1
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [id]
    );
    if (bizRes.rows.length > 0) {
      const b = bizRes.rows[0];
      const [listingsRes, catalogueRes, branchesRes, followRes] = await Promise.all([
        queryDb(
          `SELECT id, title, category, unit_of_measure, unit_size, dietary_labels, description,
                  ingredients, allergens, image_url, original_price_cents, surplus_price_cents,
                  total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, is_featured
           FROM food_listings
           WHERE business_id = $1
             AND status = 'ACTIVE'
             AND remaining_quantity > 0
             AND pickup_end_at > NOW()
             AND COALESCE(is_demo, FALSE) = $2
           ORDER BY is_featured DESC, pickup_end_at ASC`,
          [b.id, Boolean(b.is_demo)]
        ),
        queryDb(
          `SELECT id, title, category, description, unit_size, price_cents, currency,
                  variant_notes, image_url, source_provenance
           FROM product_catalogue_items
           WHERE business_id = $1 AND is_available = TRUE AND COALESCE(is_demo, FALSE) = $2
           ORDER BY category ASC, title ASC`,
          [b.id, Boolean(b.is_demo)]
        ),
        queryDb(
          `SELECT id, branch_name, street_address, area, city, operating_hours, latitude, longitude
           FROM business_branches
           WHERE business_id = $1 AND is_active = TRUE
           ORDER BY is_primary DESC, created_at ASC`,
          [b.id]
        ),
        req.user ? queryDb(
          `SELECT
                 (SELECT COUNT(*) FROM followed_businesses WHERE business_id = $1) AS cnt,
                 EXISTS (SELECT 1 FROM followed_businesses WHERE user_id = $2 AND business_id = $1) AS is_following`,
          [b.id, req.user.id]
        ) : queryDb(
          `SELECT COUNT(*) AS cnt, FALSE AS is_following FROM followed_businesses WHERE business_id = $1`,
          [b.id]
        )
      ]);
      const listingIds = listingsRes.rows.map((l) => l.id);
      const savedSet = /* @__PURE__ */ new Set();
      const variantsMap = /* @__PURE__ */ new Map();
      if (listingIds.length > 0) {
        const [varRes, savedRes] = await Promise.all([
          queryDb(
            `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                    remaining_quantity, is_default
             FROM product_variants
             WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
             ORDER BY is_default DESC, surplus_price_cents ASC`,
            [listingIds]
          ),
          req.user ? queryDb(
            `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = ANY($2::uuid[])`,
            [req.user.id, listingIds]
          ) : Promise.resolve({ rows: [] })
        ]);
        for (const v of varRes.rows) {
          const arr = variantsMap.get(v.listing_id) || [];
          arr.push({
            id: v.id,
            variantLabel: v.variant_label,
            unitSize: v.unit_size,
            originalPriceCents: Number(v.original_price_cents),
            surplusPriceCents: Number(v.surplus_price_cents),
            remainingQuantity: v.remaining_quantity,
            isDefault: v.is_default
          });
          variantsMap.set(v.listing_id, arr);
        }
        for (const s of savedRes.rows) savedSet.add(s.listing_id);
      }
      const lat = b.pickup_latitude ?? b.latitude;
      const lng = b.pickup_longitude ?? b.longitude;
      res.status(200).json({
        entryType: b.is_demo ? "DEMO_PARTNER" : "PARTNER",
        isPartner: true,
        isDemo: Boolean(b.is_demo),
        store: {
          id: b.id,
          businessId: b.id,
          businessName: b.display_name || b.business_name,
          category: b.category,
          description: b.description,
          contactPhone: b.contact_phone,
          streetAddress: b.pickup_street_address || b.street_address,
          landmark: b.landmark,
          area: b.area || b.neighborhood,
          neighborhood: b.area || b.neighborhood,
          city: b.city,
          district: b.district,
          state: b.state,
          country: b.country,
          postalCode: b.postal_code,
          latitude: lat !== null ? Number(lat) : null,
          longitude: lng !== null ? Number(lng) : null,
          pickupInstructions: b.pickup_instructions,
          fssaiLicenseNumber: b.fssai_license_number,
          verificationStatus: b.verification_status,
          locationVerificationStatus: b.location_verification_status || "UNVERIFIED",
          partnerBadge: b.is_demo ? "Simulated Demo Store" : "Verified TAVLO Partner",
          followersCount: Number(followRes.rows[0]?.cnt || 0),
          isFollowing: Boolean(followRes.rows[0]?.is_following),
          branches: branchesRes.rows.map((br) => ({
            id: br.id,
            branchName: br.branch_name,
            streetAddress: br.street_address,
            area: br.area,
            city: br.city,
            operatingHours: br.operating_hours,
            latitude: br.latitude !== null ? Number(br.latitude) : null,
            longitude: br.longitude !== null ? Number(br.longitude) : null
          }))
        },
        activeListings: listingsRes.rows.map((l) => ({
          id: l.id,
          businessId: b.id,
          businessName: b.display_name || b.business_name,
          neighborhood: b.area || b.neighborhood,
          city: b.city,
          title: l.title,
          category: l.category,
          unitOfMeasure: l.unit_of_measure,
          unitSize: l.unit_size,
          dietaryLabels: Array.isArray(l.dietary_labels) ? l.dietary_labels : [],
          description: l.description,
          ingredients: l.ingredients,
          allergens: l.allergens,
          imageUrl: l.image_url,
          originalPriceCents: Number(l.original_price_cents),
          surplusPriceCents: Number(l.surplus_price_cents),
          totalQuantity: l.total_quantity,
          remainingQuantity: l.remaining_quantity,
          pickupStartAt: l.pickup_start_at,
          pickupEndAt: l.pickup_end_at,
          isFeatured: l.is_featured,
          isDemo: Boolean(b.is_demo),
          variants: variantsMap.get(l.id) || [],
          isSaved: savedSet.has(l.id)
        })),
        catalogueItems: catalogueRes.rows.map((c) => ({
          id: c.id,
          title: c.title,
          category: c.category,
          description: c.description,
          unitSize: c.unit_size,
          priceCents: c.price_cents !== null ? Number(c.price_cents) : null,
          currency: c.currency,
          variantNotes: c.variant_notes,
          imageUrl: c.image_url,
          sourceProvenance: c.source_provenance,
          isCatalogueOnly: true,
          reservable: false
        }))
      });
      return;
    }
    const dirRes = await queryDb(
      `SELECT id, business_name, display_name, primary_category, directory_status,
              street_address, landmark, area, city, district, state, country, postal_code,
              latitude, longitude, location_verification_status, display_phone_public,
              hours_text, source_evidence_note
       FROM business_directory_entries
       WHERE id = $1
         AND is_demo = FALSE
         AND directory_status NOT IN ('REJECTED', 'SUSPENDED')
       LIMIT 1`,
      [id]
    );
    if (dirRes.rows.length === 0) {
      throw new ApiError(404, "Store not found.", "STORE_NOT_FOUND");
    }
    const d = dirRes.rows[0];
    const catRes = await queryDb(
      `SELECT id, title, category, description, unit_size, price_cents, currency,
              variant_notes, image_url, source_provenance
       FROM product_catalogue_items
       WHERE directory_entry_id = $1 AND is_available = TRUE AND is_demo = FALSE
       ORDER BY category ASC, title ASC`,
      [d.id]
    );
    res.status(200).json({
      entryType: "DIRECTORY",
      isPartner: false,
      isDemo: false,
      store: {
        id: d.id,
        businessId: null,
        businessName: d.display_name || d.business_name,
        category: d.primary_category,
        description: d.source_evidence_note,
        contactPhone: d.display_phone_public,
        streetAddress: d.street_address,
        landmark: d.landmark,
        area: d.area,
        neighborhood: d.area,
        city: d.city,
        district: d.district,
        state: d.state,
        country: d.country,
        postalCode: d.postal_code,
        latitude: d.latitude !== null ? Number(d.latitude) : null,
        longitude: d.longitude !== null ? Number(d.longitude) : null,
        hoursText: d.hours_text,
        verificationStatus: d.location_verification_status,
        locationVerificationStatus: d.location_verification_status,
        partnerBadge: "Not yet a TAVLO partner",
        followersCount: 0,
        isFollowing: false,
        branches: []
      },
      activeListings: [],
      catalogueItems: catRes.rows.map((c) => ({
        id: c.id,
        title: c.title,
        category: c.category,
        description: c.description,
        unitSize: c.unit_size,
        priceCents: c.price_cents !== null ? Number(c.price_cents) : null,
        currency: c.currency,
        variantNotes: c.variant_notes,
        imageUrl: c.image_url,
        sourceProvenance: c.source_provenance,
        isCatalogueOnly: true,
        reservable: false
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function submitCityWaitlistRequest(req, res, next) {
  if (!getNeonReadiness().configured) {
    throw new ApiError(503, "Database is not configured yet.", "DATABASE_NOT_CONFIGURED");
  }
  try {
    const b = req.body || {};
    const cityName = optionalTrimmedString(b.cityName || b.city, 120);
    const area = optionalTrimmedString(b.area, 120);
    const emailInput = b.email || req.user?.email || "";
    const email = normalizeEmail(emailInput);
    const notes = optionalTrimmedString(b.notes, 300);
    if (!cityName || cityName.length < 2) {
      throw new ApiError(400, "Please enter your city name.", "INVALID_CITY");
    }
    if (!isValidEmail(email)) {
      throw new ApiError(400, "Please enter a valid email address.", "INVALID_EMAIL");
    }
    const inserted = await queryDb(
      `INSERT INTO city_waitlist_requests (city_name, area, email, user_id, notes)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (LOWER(city_name), LOWER(email)) DO UPDATE
         SET area = COALESCE(EXCLUDED.area, city_waitlist_requests.area),
             user_id = COALESCE(EXCLUDED.user_id, city_waitlist_requests.user_id),
             notes = COALESCE(EXCLUDED.notes, city_waitlist_requests.notes)
       RETURNING id, city_name, created_at`,
      [cityName, area, email, req.user?.id || null, notes]
    );
    res.status(201).json({
      registered: true,
      waitlistRequest: {
        id: inserted.rows[0].id,
        cityName: inserted.rows[0].city_name,
        area,
        email,
        createdAt: inserted.rows[0].created_at
      },
      message: `Thanks! We'll notify ${email} as soon as TAVLO launches surplus pickups in ${inserted.rows[0].city_name}.`
    });
  } catch (err) {
    next(err);
  }
}

// server/routes/geoRoutes.ts
var router3 = Router3();
router3.get("/coverage", getCityCoverageEndpoint);
router3.get("/check-city", checkCityCoverageEndpoint);
router3.post("/waitlist", optionalAuthenticate, submitCityWaitlistRequest);
router3.get("/hierarchy", getGeoHierarchy);
router3.get("/categories", getPublicCategories);
router3.get("/directory", listPublicDirectory);
router3.get("/catalogue", listPublicProductCatalogue);
router3.get("/stores", listPublicNearbyStores);
router3.get("/stores/:id", optionalAuthenticate, getPublicStoreDetail);
router3.get("/nearby-stores", listPublicNearbyStores);
router3.post("/geocode", authenticateRequest, geocodeAddressEndpoint);
router3.post("/reverse", authenticateRequest, reverseGeocodeEndpoint);
var geoRoutes_default = router3;

// server/routes/listingsRoutes.ts
import { Router as Router4 } from "express";
var router4 = Router4();
router4.get("/", optionalAuthenticate, listPublicFood);
router4.get("/suggestions", getPublicSearchSuggestions);
router4.get("/:id", optionalAuthenticate, getPublicFoodDetail);
var listingsRoutes_default = router4;

// server/routes/customerRoutes.ts
import { Router as Router5 } from "express";

// server/controllers/cartOrdersController.ts
init_db();
init_env();
import crypto4 from "crypto";
var ACTIVE_ORDER_STATUSES = ["PLACED", "CONFIRMED", "READY_FOR_PICKUP"];
function generateOrderNumber() {
  const hex = crypto4.randomBytes(4).toString("hex").toUpperCase();
  return `TVL-ORD-${hex}`;
}
async function buildCartResponse(customerUserId) {
  await expireOverdueReservations();
  const resRows = await queryDb(
    `SELECT
       ci.id AS cart_item_id,
       ci.quantity,
       ci.listing_id,
       ci.variant_id,
       fl.title,
       fl.category,
       fl.image_url,
       fl.unit_of_measure,
       fl.unit_size,
       fl.original_price_cents AS listing_original_cents,
       fl.surplus_price_cents AS listing_surplus_cents,
       fl.remaining_quantity AS listing_remaining,
       fl.status AS listing_status,
       fl.pickup_start_at,
       fl.pickup_end_at,
       pv.variant_label,
       pv.unit_size AS variant_unit_size,
       pv.original_price_cents AS variant_original_cents,
       pv.surplus_price_cents AS variant_surplus_cents,
       pv.remaining_quantity AS variant_remaining,
       pv.is_active AS variant_active,
       b.id AS business_id,
       b.business_name,
       b.display_name,
       b.street_address,
       b.pickup_street_address,
       b.neighborhood,
       b.area,
       b.city,
       b.approval_status,
       b.is_suspended,
       u.is_active AS owner_active,
       fl.branch_id,
       bb.branch_name,
       bb.street_address AS branch_address,
       bb.area AS branch_area,
       bb.city AS branch_city
     FROM cart_items ci
     JOIN food_listings fl ON fl.id = ci.listing_id
     JOIN businesses b ON b.id = fl.business_id
     JOIN users u ON u.id = b.owner_user_id
     LEFT JOIN product_variants pv ON pv.id = ci.variant_id
     LEFT JOIN business_branches bb ON bb.id = fl.branch_id
     WHERE ci.customer_user_id = $1
       AND COALESCE(b.is_demo, FALSE) = FALSE
       AND COALESCE(fl.is_demo, FALSE) = FALSE
     ORDER BY b.business_name ASC, ci.created_at ASC`,
    [customerUserId]
  );
  const items = resRows.rows.map((row) => {
    const unitOriginalCents = Number(row.variant_original_cents ?? row.listing_original_cents);
    const unitSurplusCents = Number(row.variant_surplus_cents ?? row.listing_surplus_cents);
    const availableStock = row.variant_id !== null ? Math.min(row.listing_remaining, row.variant_remaining ?? 0) : row.listing_remaining;
    const pickupExpired = new Date(row.pickup_end_at).getTime() <= Date.now();
    const businessOpen = row.approval_status === "APPROVED" && !row.is_suspended && row.owner_active;
    const variantValid = row.variant_id === null || row.variant_active === true;
    let warning = null;
    if (!businessOpen) {
      warning = "Store is currently unavailable.";
    } else if (pickupExpired) {
      warning = "Pickup window has ended.";
    } else if (row.listing_status !== "ACTIVE" || !variantValid) {
      warning = `Listing is currently ${row.listing_status.toLowerCase()}.`;
    } else if (availableStock <= 0) {
      warning = "Out of stock.";
    } else if (row.quantity > availableStock) {
      warning = `Only ${availableStock} remaining.`;
    }
    return {
      id: row.cart_item_id,
      listingId: row.listing_id,
      variantId: row.variant_id,
      variantLabel: row.variant_label,
      unitSize: row.variant_unit_size || row.unit_size,
      unitOfMeasure: row.unit_of_measure,
      title: row.title,
      category: row.category,
      imageUrl: row.image_url,
      quantity: row.quantity,
      unitOriginalCents,
      unitSurplusCents,
      lineSubtotalCents: unitSurplusCents * row.quantity,
      lineOriginalCents: unitOriginalCents * row.quantity,
      lineSavingsCents: Math.max(0, (unitOriginalCents - unitSurplusCents) * row.quantity),
      availableStock,
      pickupStartAt: row.pickup_start_at,
      pickupEndAt: row.pickup_end_at,
      businessId: row.business_id,
      businessName: row.display_name || row.business_name,
      branchId: row.branch_id,
      branchName: row.branch_name,
      streetAddress: row.branch_address || row.pickup_street_address || row.street_address,
      neighborhood: row.branch_area || row.area || row.neighborhood,
      city: row.branch_city || row.city,
      canCheckout: warning === null,
      warning
    };
  });
  const groupsMap = /* @__PURE__ */ new Map();
  for (const item of items) {
    const groupKey = `${item.businessId}:${item.branchId || "main"}`;
    let group = groupsMap.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        businessId: item.businessId,
        businessName: item.businessName,
        branchId: item.branchId,
        branchName: item.branchName,
        streetAddress: item.streetAddress,
        neighborhood: item.neighborhood,
        city: item.city,
        items: [],
        subtotalCents: 0,
        originalTotalCents: 0,
        savingsCents: 0,
        itemCount: 0,
        hasWarnings: false
      };
      groupsMap.set(groupKey, group);
    }
    group.items.push(item);
    group.subtotalCents += item.lineSubtotalCents;
    group.originalTotalCents += item.lineOriginalCents;
    group.savingsCents += item.lineSavingsCents;
    group.itemCount += item.quantity;
    if (!item.canCheckout) group.hasWarnings = true;
  }
  const groups = Array.from(groupsMap.values());
  const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
  const subtotalCents = items.reduce((sum, i) => sum + i.lineSubtotalCents, 0);
  const originalTotalCents = items.reduce((sum, i) => sum + i.lineOriginalCents, 0);
  const savingsCents = Math.max(0, originalTotalCents - subtotalCents);
  return {
    items,
    groups,
    summary: {
      lineCount: items.length,
      totalQuantity,
      businessCount: groups.length,
      subtotalCents,
      originalTotalCents,
      savingsCents,
      hasWarnings: items.some((i) => !i.canCheckout),
      paymentMethod: "PAY_AT_PICKUP"
    }
  };
}
async function getCart(req, res, next) {
  try {
    const cart = await buildCartResponse(req.user.id);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}
async function addCartItem(req, res, next) {
  try {
    const customerUserId = req.user.id;
    const listingId = req.body?.listingId;
    const variantId = optionalTrimmedString(req.body?.variantId, 60);
    const quantity = Number(req.body?.quantity ?? 1);
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Valid listingId is required.", "INVALID_LISTING_ID");
    }
    if (variantId && !isValidUuid(variantId)) {
      throw new ApiError(400, "Invalid variantId.", "INVALID_VARIANT_ID");
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new ApiError(400, "Quantity must be between 1 and 50.", "INVALID_QUANTITY");
    }
    await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const listingRes = await client.query(
        `SELECT fl.id, fl.remaining_quantity, fl.status, fl.pickup_end_at,
                b.approval_status, b.is_suspended, u.is_active AS owner_active,
                (COALESCE(b.is_demo, FALSE) OR COALESCE(fl.is_demo, FALSE)) AS is_demo
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = $1
         LIMIT 1`,
        [listingId]
      );
      if (listingRes.rows.length === 0 || listingRes.rows[0].is_demo) {
        throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
      }
      const listing = listingRes.rows[0];
      if (listing.approval_status !== "APPROVED" || listing.is_suspended || !listing.owner_active) {
        throw new ApiError(400, "This business is not accepting orders right now.", "BUSINESS_UNAVAILABLE");
      }
      if (listing.status !== "ACTIVE" || new Date(listing.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(409, "This listing is not active for pickup.", "LISTING_UNAVAILABLE");
      }
      let maxAvailable = listing.remaining_quantity;
      if (variantId) {
        const varRes = await client.query(
          `SELECT remaining_quantity, is_active FROM product_variants WHERE id = $1 AND listing_id = $2 LIMIT 1`,
          [variantId, listingId]
        );
        if (varRes.rows.length === 0 || !varRes.rows[0].is_active) {
          throw new ApiError(404, "Selected pack option is not available.", "VARIANT_UNAVAILABLE");
        }
        maxAvailable = Math.min(maxAvailable, varRes.rows[0].remaining_quantity);
      }
      const existingRes = await client.query(
        `SELECT id, quantity FROM cart_items
         WHERE customer_user_id = $1
           AND listing_id = $2
           AND COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) =
               COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
         LIMIT 1`,
        [customerUserId, listingId, variantId]
      );
      const nextQty = (existingRes.rows[0]?.quantity || 0) + quantity;
      if (nextQty > maxAvailable || nextQty > 50) {
        throw new ApiError(
          409,
          `Only ${Math.min(maxAvailable, 50)} portion(s) available for this item.`,
          "INSUFFICIENT_INVENTORY"
        );
      }
      if (existingRes.rows.length > 0) {
        await client.query(`UPDATE cart_items SET quantity = $1 WHERE id = $2`, [
          nextQty,
          existingRes.rows[0].id
        ]);
      } else {
        await client.query(
          `INSERT INTO cart_items (customer_user_id, listing_id, variant_id, quantity)
           VALUES ($1, $2, $3, $4)`,
          [customerUserId, listingId, variantId, nextQty]
        );
      }
    });
    const cart = await buildCartResponse(customerUserId);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}
async function updateCartItem(req, res, next) {
  try {
    const customerUserId = req.user.id;
    const itemId = req.params.id;
    const quantity = Number(req.body?.quantity);
    if (!isValidUuid(itemId)) {
      throw new ApiError(400, "Invalid cart item ID.", "INVALID_ID");
    }
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
      throw new ApiError(400, "Quantity must be between 0 and 50.", "INVALID_QUANTITY");
    }
    if (quantity === 0) {
      await queryDb("DELETE FROM cart_items WHERE id = $1 AND customer_user_id = $2", [
        itemId,
        customerUserId
      ]);
      const cart2 = await buildCartResponse(customerUserId);
      res.status(200).json(cart2);
      return;
    }
    const rowRes = await queryDb(
      `SELECT ci.id, fl.remaining_quantity AS listing_remaining,
              ci.variant_id, pv.remaining_quantity AS variant_remaining, fl.status
       FROM cart_items ci
       JOIN food_listings fl ON fl.id = ci.listing_id
       LEFT JOIN product_variants pv ON pv.id = ci.variant_id
       WHERE ci.id = $1 AND ci.customer_user_id = $2
       LIMIT 1`,
      [itemId, customerUserId]
    );
    if (rowRes.rows.length === 0) {
      throw new ApiError(404, "Cart item not found.", "CART_ITEM_NOT_FOUND");
    }
    const row = rowRes.rows[0];
    const maxStock = row.variant_id !== null ? Math.min(row.listing_remaining, row.variant_remaining ?? 0) : row.listing_remaining;
    if (row.status !== "ACTIVE" || quantity > maxStock) {
      throw new ApiError(409, `Only ${maxStock} portion(s) currently remaining.`, "INSUFFICIENT_INVENTORY");
    }
    await queryDb("UPDATE cart_items SET quantity = $1 WHERE id = $2 AND customer_user_id = $3", [
      quantity,
      itemId,
      customerUserId
    ]);
    const cart = await buildCartResponse(customerUserId);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}
async function removeCartItem(req, res, next) {
  try {
    const customerUserId = req.user.id;
    const itemId = req.params.id;
    if (!isValidUuid(itemId)) {
      throw new ApiError(400, "Invalid cart item ID.", "INVALID_ID");
    }
    await queryDb("DELETE FROM cart_items WHERE id = $1 AND customer_user_id = $2", [
      itemId,
      customerUserId
    ]);
    const cart = await buildCartResponse(customerUserId);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}
async function clearCart(req, res, next) {
  try {
    await queryDb("DELETE FROM cart_items WHERE customer_user_id = $1", [req.user.id]);
    const cart = await buildCartResponse(req.user.id);
    res.status(200).json(cart);
  } catch (err) {
    next(err);
  }
}
async function checkoutCart(req, res, next) {
  try {
    const customerUserId = req.user.id;
    const customerNotes = optionalTrimmedString(req.body?.customerNotes, 300);
    const filterBusinessId = optionalTrimmedString(req.body?.businessId, 60);
    if (filterBusinessId && !isValidUuid(filterBusinessId)) {
      throw new ApiError(400, "Invalid businessId filter.", "INVALID_BUSINESS_ID");
    }
    if (!hasPersistentPickupCodeSecret()) {
      throw new ApiError(
        503,
        "PICKUP_CODE_SECRET must be configured in server environment secrets before checkout can generate pickup codes.",
        "PICKUP_SECRET_NOT_CONFIGURED"
      );
    }
    const postCommitAlerts = [];
    const createdOrders = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const cartRows = await client.query(
        `SELECT ci.id AS cart_item_id, ci.listing_id, ci.variant_id, ci.quantity, fl.business_id
         FROM cart_items ci
         JOIN food_listings fl ON fl.id = ci.listing_id
         JOIN businesses b ON b.id = fl.business_id
         WHERE ci.customer_user_id = $1
           AND COALESCE(b.is_demo, FALSE) = FALSE
           AND COALESCE(fl.is_demo, FALSE) = FALSE
           ${filterBusinessId ? "AND fl.business_id = $2" : ""}
         ORDER BY ci.listing_id ASC, ci.variant_id ASC NULLS FIRST`,
        filterBusinessId ? [customerUserId, filterBusinessId] : [customerUserId]
      );
      if (cartRows.rows.length === 0) {
        throw new ApiError(400, "Your cart is empty.", "EMPTY_CART");
      }
      const listingIds = Array.from(new Set(cartRows.rows.map((r) => r.listing_id))).sort();
      const lockedListingsRes = await client.query(
        `SELECT
           fl.id, fl.business_id, fl.branch_id, fl.title, fl.unit_of_measure, fl.unit_size,
           fl.original_price_cents, fl.surplus_price_cents, fl.remaining_quantity,
           fl.pickup_start_at, fl.pickup_end_at, fl.status,
           b.approval_status, b.is_suspended, u.is_active AS owner_active,
           b.business_name, b.display_name, b.owner_user_id,
           (COALESCE(b.is_demo, FALSE) OR COALESCE(fl.is_demo, FALSE)) AS is_demo
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = ANY($1::uuid[])
         ORDER BY fl.id ASC
         FOR UPDATE OF fl`,
        [listingIds]
      );
      const listingMap = new Map(lockedListingsRes.rows.map((l) => [l.id, l]));
      const variantIds = Array.from(
        new Set(cartRows.rows.map((r) => r.variant_id).filter((id) => Boolean(id)))
      ).sort();
      const variantMap = /* @__PURE__ */ new Map();
      if (variantIds.length > 0) {
        const lockedVariantsRes = await client.query(
          `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                  remaining_quantity, is_active
           FROM product_variants
           WHERE id = ANY($1::uuid[])
           ORDER BY id ASC
           FOR UPDATE`,
          [variantIds]
        );
        for (const v of lockedVariantsRes.rows) variantMap.set(v.id, v);
      }
      const listingUsage = /* @__PURE__ */ new Map();
      const variantUsage = /* @__PURE__ */ new Map();
      const validatedLines = [];
      for (const cartRow of cartRows.rows) {
        const listing = listingMap.get(cartRow.listing_id);
        if (!listing || listing.is_demo) {
          throw new ApiError(
            404,
            "Simulated demo items cannot be purchased through standard checkout.",
            "LISTING_NOT_FOUND"
          );
        }
        if (listing.approval_status !== "APPROVED" || listing.is_suspended || !listing.owner_active) {
          throw new ApiError(
            409,
            `${listing.display_name || listing.business_name} is currently unavailable.`,
            "BUSINESS_UNAVAILABLE"
          );
        }
        if (listing.status !== "ACTIVE") {
          throw new ApiError(
            409,
            `"${listing.title}" is currently ${listing.status.toLowerCase()} and cannot be ordered.`,
            "LISTING_UNAVAILABLE"
          );
        }
        if (new Date(listing.pickup_end_at).getTime() <= Date.now()) {
          throw new ApiError(
            409,
            `The pickup window for "${listing.title}" has ended.`,
            "PICKUP_WINDOW_ENDED"
          );
        }
        const usedForListing = (listingUsage.get(listing.id) || 0) + cartRow.quantity;
        if (usedForListing > listing.remaining_quantity) {
          throw new ApiError(
            409,
            `Only ${listing.remaining_quantity} portion(s) of "${listing.title}" remain.`,
            "INSUFFICIENT_INVENTORY"
          );
        }
        listingUsage.set(listing.id, usedForListing);
        let variant = null;
        if (cartRow.variant_id) {
          variant = variantMap.get(cartRow.variant_id) || null;
          if (!variant || variant.listing_id !== listing.id || !variant.is_active) {
            throw new ApiError(409, `Pack option for "${listing.title}" is no longer available.`, "VARIANT_UNAVAILABLE");
          }
          const usedForVar = (variantUsage.get(variant.id) || 0) + cartRow.quantity;
          if (usedForVar > variant.remaining_quantity) {
            throw new ApiError(
              409,
              `Only ${variant.remaining_quantity} remaining for "${listing.title} (${variant.variant_label})".`,
              "INSUFFICIENT_INVENTORY"
            );
          }
          variantUsage.set(variant.id, usedForVar);
        }
        const unitPriceCents = Number(variant?.surplus_price_cents ?? listing.surplus_price_cents);
        const originalPriceCents = Number(variant?.original_price_cents ?? listing.original_price_cents);
        validatedLines.push({
          cartItemId: cartRow.cart_item_id,
          listing,
          variant,
          quantity: cartRow.quantity,
          unitPriceCents,
          originalPriceCents,
          lineTotalCents: unitPriceCents * cartRow.quantity
        });
      }
      const groups = /* @__PURE__ */ new Map();
      for (const line of validatedLines) {
        const key = `${line.listing.business_id}:${line.listing.branch_id || "main"}`;
        const list = groups.get(key) || [];
        list.push(line);
        groups.set(key, list);
      }
      const ordersResult = [];
      for (const lines of groups.values()) {
        const firstBiz = lines[0].listing;
        const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
        const originalTotalCents = lines.reduce(
          (sum, l) => sum + Math.max(l.unitPriceCents, l.originalPriceCents) * l.quantity,
          0
        );
        const savingsCents = Math.max(0, originalTotalCents - subtotalCents);
        const startMs = Math.max(...lines.map((l) => Date.parse(l.listing.pickup_start_at)));
        const endMs = Math.min(...lines.map((l) => Date.parse(l.listing.pickup_end_at)));
        const pickupStartAt = new Date(Math.min(startMs, endMs - 6e4)).toISOString();
        const pickupEndAt = new Date(endMs).toISOString();
        let rawPickupCode = "";
        let codeHash = "";
        let codeCiphertext = "";
        let allocated = false;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          rawPickupCode = generatePickupCode();
          codeHash = hashPickupCode(firstBiz.business_id, rawPickupCode);
          codeCiphertext = encryptPickupCode(rawPickupCode);
          const collisionCheck = await client.query(
            `SELECT (
               EXISTS (SELECT 1 FROM pickup_codes WHERE business_id = $1 AND code_hash = $2)
               OR
               EXISTS (SELECT 1 FROM orders WHERE business_id = $1 AND pickup_code_hash = $2)
             ) AS exists_flag`,
            [firstBiz.business_id, codeHash]
          );
          if (!collisionCheck.rows[0]?.exists_flag) {
            allocated = true;
            break;
          }
        }
        if (!allocated) {
          throw new ApiError(500, "Could not allocate unique pickup code. Please try again.", "CODE_GENERATION_FAILED");
        }
        const orderNumber = generateOrderNumber();
        const orderInsert = await client.query(
          `INSERT INTO orders (
             order_number, customer_user_id, business_id, branch_id,
             status, payment_method, payment_status,
             subtotal_cents, original_total_cents, savings_cents,
             pickup_start_at, pickup_end_at,
             pickup_code_hash, pickup_code_ciphertext, customer_notes, is_demo
           )
           VALUES (
             $1, $2, $3, $4,
             'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP',
             $5::bigint, $6::bigint, $7::bigint,
             $8, $9,
             $10, $11, $12, $13
           )
           RETURNING id, status, created_at`,
          [
            orderNumber,
            customerUserId,
            firstBiz.business_id,
            firstBiz.branch_id,
            subtotalCents.toString(),
            originalTotalCents.toString(),
            savingsCents.toString(),
            pickupStartAt,
            pickupEndAt,
            codeHash,
            codeCiphertext,
            customerNotes,
            Boolean(firstBiz.is_demo)
          ]
        );
        const orderRow = orderInsert.rows[0];
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
           VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Order placed via Pay at Pickup checkout')`,
          [orderRow.id, customerUserId]
        );
        const itemOutputs = [];
        for (const line of lines) {
          await client.query(
            `INSERT INTO order_items (
               order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot,
               quantity, unit_price_cents, original_price_cents, line_total_cents
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint)`,
            [
              orderRow.id,
              line.listing.id,
              line.variant?.id || null,
              line.listing.title,
              line.variant?.variant_label || null,
              line.variant?.unit_size || line.listing.unit_size || line.listing.unit_of_measure || "parcel",
              line.quantity,
              line.unitPriceCents.toString(),
              Math.max(line.unitPriceCents, line.originalPriceCents).toString(),
              line.lineTotalCents.toString()
            ]
          );
          itemOutputs.push({
            listingId: line.listing.id,
            variantId: line.variant?.id || null,
            title: line.listing.title,
            variantLabel: line.variant?.variant_label || null,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            lineTotalCents: line.lineTotalCents
          });
        }
        ordersResult.push({
          id: orderRow.id,
          orderNumber,
          businessId: firstBiz.business_id,
          businessName: firstBiz.display_name || firstBiz.business_name,
          branchId: firstBiz.branch_id,
          status: orderRow.status,
          paymentMethod: "PAY_AT_PICKUP",
          paymentStatus: "DUE_AT_PICKUP",
          subtotalCents,
          originalTotalCents,
          savingsCents,
          pickupStartAt,
          pickupEndAt,
          pickupCode: rawPickupCode,
          items: itemOutputs
        });
        const totalUnits = lines.reduce((sum, l) => sum + l.quantity, 0);
        const lowStockItems = [];
        for (const l of lines) {
          const used = listingUsage.get(l.listing.id) || 0;
          const rem = Math.max(0, l.listing.remaining_quantity - used);
          if (rem <= 2 && !lowStockItems.some((x) => x.listingId === l.listing.id)) {
            lowStockItems.push({ listingId: l.listing.id, title: l.listing.title, remaining: rem });
          }
        }
        postCommitAlerts.push({
          orderId: orderRow.id,
          orderNumber,
          businessId: firstBiz.business_id,
          businessName: firstBiz.display_name || firstBiz.business_name,
          ownerUserId: firstBiz.owner_user_id,
          subtotalCents,
          totalUnits,
          isDemo: Boolean(firstBiz.is_demo),
          lowStockItems
        });
      }
      for (const [listingId, qtyUsed] of listingUsage.entries()) {
        const listing = listingMap.get(listingId);
        const nextRem = listing.remaining_quantity - qtyUsed;
        const nextStatus = nextRem === 0 ? "SOLD_OUT" : "ACTIVE";
        await client.query(
          `UPDATE food_listings SET remaining_quantity = $1, status = $2 WHERE id = $3`,
          [nextRem, nextStatus, listingId]
        );
      }
      for (const [variantId, qtyUsed] of variantUsage.entries()) {
        const variant = variantMap.get(variantId);
        const nextRem = Math.max(0, variant.remaining_quantity - qtyUsed);
        await client.query(
          `UPDATE product_variants SET remaining_quantity = $1 WHERE id = $2`,
          [nextRem, variantId]
        );
      }
      const checkedOutCartIds = validatedLines.map((l) => l.cartItemId);
      await client.query(`DELETE FROM cart_items WHERE id = ANY($1::uuid[]) AND customer_user_id = $2`, [
        checkedOutCartIds,
        customerUserId
      ]);
      return ordersResult;
    });
    for (const alert of postCommitAlerts) {
      if (alert.isDemo) continue;
      await Promise.all([
        dispatchNotification({
          userId: customerUserId,
          role: "CUSTOMER",
          eventType: "ORDER_PLACED",
          title: `Order ${alert.orderNumber} placed`,
          body: `Your Pay at Pickup order from ${alert.businessName} (${alert.totalUnits} item${alert.totalUnits > 1 ? "s" : ""}) is confirmed for reservation. Show your pickup code at the counter.`,
          linkPath: `/customer/orders/${alert.orderId}`,
          entityType: "order",
          entityId: alert.orderId,
          dedupKey: `order_placed_cust_${alert.orderId}`,
          preferenceCategory: "orderUpdates"
        }),
        dispatchNotification({
          userId: alert.ownerUserId,
          role: "BUSINESS",
          eventType: "NEW_ORDER",
          title: `New order ${alert.orderNumber}`,
          body: `A customer placed a ${alert.totalUnits}-item Pay at Pickup order. Review and confirm when ready.`,
          linkPath: `/business/orders/${alert.orderId}`,
          entityType: "order",
          entityId: alert.orderId,
          dedupKey: `order_placed_biz_${alert.orderId}`,
          preferenceCategory: "orderUpdates"
        }),
        ...alert.lowStockItems.map(
          (ls) => dispatchNotification({
            userId: alert.ownerUserId,
            role: "BUSINESS",
            eventType: ls.remaining === 0 ? "OUT_OF_STOCK" : "LOW_STOCK",
            title: ls.remaining === 0 ? `Sold out: ${ls.title}` : `Low stock: ${ls.title}`,
            body: ls.remaining === 0 ? `"${ls.title}" just reached 0 portions remaining.` : `"${ls.title}" has only ${ls.remaining} portion(s) remaining.`,
            linkPath: "/business/food",
            entityType: "listing",
            entityId: ls.listingId,
            dedupKey: `stock_${ls.remaining === 0 ? "zero" : "low"}_${ls.listingId}_${alert.orderId}`,
            preferenceCategory: "stockAlerts"
          })
        )
      ]);
    }
    res.status(201).json({
      orders: createdOrders,
      orderCount: createdOrders.length
    });
  } catch (err) {
    next(err);
  }
}
async function listCustomerOrders(req, res, next) {
  try {
    const customerUserId = req.user.id;
    await expireOverdueReservations();
    const scope = typeof req.query.scope === "string" ? req.query.scope.toUpperCase() : "ALL";
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;
    const conditions = [
      "o.customer_user_id = $1",
      "COALESCE(o.is_demo, FALSE) = FALSE",
      "COALESCE(b.is_demo, FALSE) = FALSE"
    ];
    const params = [customerUserId];
    if (["PLACED", "CONFIRMED", "READY_FOR_PICKUP", "COMPLETED", "CANCELLED", "REJECTED", "EXPIRED"].includes(
      statusParam
    )) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    } else if (scope === "ACTIVE") {
      conditions.push(`o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')`);
    } else if (scope === "HISTORY") {
      conditions.push(`o.status IN ('COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED')`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(o.order_number ILIKE $${idx} OR b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.title_snapshot ILIKE $${idx}))`
      );
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         o.id, o.order_number, o.business_id, b.business_name, b.display_name,
         b.street_address, b.pickup_street_address, b.neighborhood, b.area, b.city,
         o.branch_id, bb.branch_name,
         o.status, o.payment_method, o.payment_status,
         o.subtotal_cents, o.original_total_cents, o.savings_cents,
         o.pickup_start_at, o.pickup_end_at, o.pickup_code_ciphertext,
         o.created_at, o.completed_at, o.cancelled_at, o.rejected_at, o.rejection_reason
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    const orderIds = rowsRes.rows.map((r) => r.id);
    const itemsMap = /* @__PURE__ */ new Map();
    if (orderIds.length > 0) {
      const itemsRes = await queryDb(
        `SELECT id, order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot,
                unit_snapshot, quantity, unit_price_cents, line_total_cents
         FROM order_items
         WHERE order_id = ANY($1::uuid[])
         ORDER BY created_at ASC`,
        [orderIds]
      );
      for (const item of itemsRes.rows) {
        const arr = itemsMap.get(item.order_id) || [];
        arr.push({
          id: item.id,
          listingId: item.listing_id,
          variantId: item.variant_id,
          title: item.title_snapshot,
          variantLabel: item.variant_label_snapshot,
          unit: item.unit_snapshot,
          quantity: item.quantity,
          unitPriceCents: Number(item.unit_price_cents),
          lineTotalCents: Number(item.line_total_cents)
        });
        itemsMap.set(item.order_id, arr);
      }
    }
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        businessId: row.business_id,
        businessName: row.display_name || row.business_name,
        streetAddress: row.pickup_street_address || row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        branchId: row.branch_id,
        branchName: row.branch_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        originalTotalCents: Number(row.original_total_cents),
        savingsCents: Number(row.savings_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        pickupCode: ACTIVE_ORDER_STATUSES.includes(row.status) && row.pickup_code_ciphertext ? decryptPickupCode(row.pickup_code_ciphertext) : null,
        createdAt: row.created_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        rejectedAt: row.rejected_at,
        rejectionReason: row.rejection_reason,
        items: itemsMap.get(row.id) || []
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getCustomerOrderDetail(req, res, next) {
  try {
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    }
    await expireOverdueReservations();
    const orderRes = await queryDb(
      `SELECT
         o.*, b.business_name, b.display_name, b.contact_phone,
         b.street_address, b.pickup_street_address, b.neighborhood, b.area, b.city,
         b.pickup_instructions,
         COALESCE(bb.latitude, b.pickup_latitude, b.latitude) AS latitude,
         COALESCE(bb.longitude, b.pickup_longitude, b.longitude) AS longitude,
         bb.branch_name, bb.street_address AS branch_address
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE o.id = $1 AND o.customer_user_id = $2
         AND COALESCE(o.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [orderId, req.user.id]
    );
    if (orderRes.rows.length === 0) {
      throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
    }
    const row = orderRes.rows[0];
    const [itemsRes, historyRes] = await Promise.all([
      queryDb(
        `SELECT oi.id, oi.listing_id, oi.variant_id, oi.title_snapshot, oi.variant_label_snapshot,
                oi.unit_snapshot, oi.quantity, oi.unit_price_cents, oi.original_price_cents,
                oi.line_total_cents, fl.image_url
         FROM order_items oi
         LEFT JOIN food_listings fl ON fl.id = oi.listing_id
         WHERE oi.order_id = $1
         ORDER BY oi.created_at ASC`,
        [orderId]
      ),
      queryDb(
        `SELECT id, from_status, to_status, actor_role, note, created_at
         FROM order_status_history
         WHERE order_id = $1
         ORDER BY created_at ASC`,
        [orderId]
      )
    ]);
    res.status(200).json({
      order: {
        id: row.id,
        orderNumber: row.order_number,
        businessId: row.business_id,
        businessName: row.display_name || row.business_name,
        contactPhone: row.contact_phone,
        streetAddress: row.branch_address || row.pickup_street_address || row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        pickupInstructions: row.pickup_instructions,
        latitude: row.latitude,
        longitude: row.longitude,
        branchId: row.branch_id,
        branchName: row.branch_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        originalTotalCents: Number(row.original_total_cents),
        savingsCents: Number(row.savings_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        pickupCode: ACTIVE_ORDER_STATUSES.includes(row.status) && row.pickup_code_ciphertext ? decryptPickupCode(row.pickup_code_ciphertext) : null,
        customerNotes: row.customer_notes,
        rejectionReason: row.rejection_reason,
        confirmedAt: row.confirmed_at,
        readyAt: row.ready_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        rejectedAt: row.rejected_at,
        createdAt: row.created_at,
        items: itemsRes.rows.map((i) => ({
          id: i.id,
          listingId: i.listing_id,
          variantId: i.variant_id,
          title: i.title_snapshot,
          variantLabel: i.variant_label_snapshot,
          unit: i.unit_snapshot,
          quantity: i.quantity,
          unitPriceCents: Number(i.unit_price_cents),
          originalPriceCents: Number(i.original_price_cents),
          lineTotalCents: Number(i.line_total_cents),
          imageUrl: i.image_url
        })),
        statusHistory: historyRes.rows.map((h) => ({
          id: h.id,
          fromStatus: h.from_status,
          toStatus: h.to_status,
          actorRole: h.actor_role,
          note: h.note,
          createdAt: h.created_at
        }))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function cancelCustomerOrder(req, res, next) {
  try {
    const customerUserId = req.user.id;
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    }
    const cancelInfo = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const lockRes = await client.query(
        `SELECT o.id, o.order_number, o.customer_user_id, o.business_id, o.status,
                o.pickup_end_at, o.inventory_released_at, b.owner_user_id, b.business_name,
                COALESCE(o.is_demo, FALSE) OR COALESCE(b.is_demo, FALSE) AS is_demo
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1
         FOR UPDATE OF o`,
        [orderId]
      );
      if (lockRes.rows.length === 0) {
        throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
      }
      const ord = lockRes.rows[0];
      if (ord.customer_user_id !== customerUserId) {
        throw new ApiError(403, "You can only cancel your own orders.", "FORBIDDEN");
      }
      if (!ACTIVE_ORDER_STATUSES.includes(ord.status)) {
        throw new ApiError(409, `Cannot cancel an order with status ${ord.status}.`, "CANNOT_CANCEL_ORDER");
      }
      if (new Date(ord.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(409, "Pickup window has ended; this order cannot be cancelled.", "PICKUP_WINDOW_ENDED");
      }
      const updatedRes = await client.query(
        `UPDATE orders
         SET status = 'CANCELLED',
             cancelled_at = NOW(),
             pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
             inventory_released_at = NOW()
         WHERE id = $1
           AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           AND inventory_released_at IS NULL
         RETURNING id, cancelled_at`,
        [ord.id]
      );
      if (updatedRes.rows.length === 0) {
        throw new ApiError(409, "Order was already updated or cancelled.", "CANNOT_CANCEL_ORDER");
      }
      const linkedRes = await client.query(
        `UPDATE reservations
         SET status = 'CANCELLED',
             cancelled_at = COALESCE(cancelled_at, NOW()),
             inventory_released_at = COALESCE(inventory_released_at, NOW())
         WHERE order_id = $1 AND status = 'RESERVED'
         RETURNING id`,
        [ord.id]
      );
      if (linkedRes.rows.length > 0) {
        await client.query(
          `UPDATE pickup_codes
           SET invalidated_at = COALESCE(invalidated_at, NOW())
           WHERE reservation_id = ANY($1::uuid[]) AND consumed_at IS NULL`,
          [linkedRes.rows.map((r) => r.id)]
        );
      }
      const itemsRes = await client.query(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);
      for (const item of itemsRes.rows) {
        await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'CANCELLED', $3, 'CUSTOMER', 'Cancelled by customer before pickup')`,
        [ord.id, ord.status, customerUserId]
      );
      return {
        id: ord.id,
        orderNumber: ord.order_number,
        status: "CANCELLED",
        cancelledAt: updatedRes.rows[0].cancelled_at,
        ownerUserId: ord.owner_user_id,
        businessName: ord.business_name,
        isDemo: Boolean(ord.is_demo)
      };
    });
    await Promise.all([
      dispatchNotification({
        userId: customerUserId,
        role: "CUSTOMER",
        eventType: "ORDER_CANCELLED",
        title: `Order ${cancelInfo.orderNumber} cancelled`,
        body: `Your order with ${cancelInfo.businessName} was cancelled and reserved portions were released.`,
        linkPath: `/customer/orders/${cancelInfo.id}`,
        entityType: "order",
        entityId: cancelInfo.id,
        dedupKey: `order_cancel_cust_${cancelInfo.id}`,
        preferenceCategory: "orderUpdates",
        isDemo: cancelInfo.isDemo
      }),
      dispatchNotification({
        userId: cancelInfo.ownerUserId,
        role: "BUSINESS",
        eventType: "ORDER_CANCELLED",
        title: `Customer cancelled ${cancelInfo.orderNumber}`,
        body: `Customer cancelled order ${cancelInfo.orderNumber}. Stock has been returned to your listing.`,
        linkPath: `/business/orders/${cancelInfo.id}`,
        entityType: "order",
        entityId: cancelInfo.id,
        dedupKey: `order_cancel_biz_${cancelInfo.id}`,
        preferenceCategory: "orderUpdates",
        isDemo: cancelInfo.isDemo
      })
    ]);
    res.status(200).json({
      order: {
        id: cancelInfo.id,
        orderNumber: cancelInfo.orderNumber,
        status: cancelInfo.status,
        cancelledAt: cancelInfo.cancelledAt
      }
    });
  } catch (err) {
    next(err);
  }
}
async function listSavedListings(req, res, next) {
  try {
    await expireOverdueReservations();
    const resRows = await queryDb(
      `SELECT
         fl.id, fl.business_id, b.business_name, b.display_name,
         b.neighborhood, b.area, b.city, fl.title, fl.category, fl.image_url,
         fl.original_price_cents, fl.surplus_price_cents,
         fl.remaining_quantity, fl.total_quantity,
         fl.pickup_start_at, fl.pickup_end_at, fl.status, fl.dietary_labels,
         sl.created_at AS saved_at
       FROM saved_listings sl
       JOIN food_listings fl ON fl.id = sl.listing_id
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE sl.user_id = $1
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = FALSE
         AND COALESCE(fl.is_demo, FALSE) = FALSE
       ORDER BY sl.created_at DESC`,
      [req.user.id]
    );
    res.status(200).json({
      items: resRows.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        title: r.title,
        category: r.category,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        status: r.status,
        dietaryLabels: Array.isArray(r.dietary_labels) ? r.dietary_labels : [],
        savedAt: r.saved_at,
        isSaved: true
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function saveListing(req, res, next) {
  try {
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const exists = await queryDb(
      `SELECT fl.id
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       WHERE fl.id = $1
         AND COALESCE(fl.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [listingId]
    );
    if (exists.rows.length === 0) {
      throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
    }
    await queryDb(
      `INSERT INTO saved_listings (user_id, listing_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, listing_id) DO NOTHING`,
      [req.user.id, listingId]
    );
    res.status(200).json({ saved: true, listingId });
  } catch (err) {
    next(err);
  }
}
async function unsaveListing(req, res, next) {
  try {
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    await queryDb(`DELETE FROM saved_listings WHERE user_id = $1 AND listing_id = $2`, [
      req.user.id,
      listingId
    ]);
    res.status(200).json({ saved: false, listingId });
  } catch (err) {
    next(err);
  }
}
async function reorderCustomerOrder(req, res, next) {
  try {
    const customerUserId = req.user.id;
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    }
    const orderCheck = await queryDb(
      `SELECT id, customer_user_id, COALESCE(is_demo, FALSE) AS is_demo FROM orders WHERE id = $1 LIMIT 1`,
      [orderId]
    );
    if (orderCheck.rows.length === 0 || orderCheck.rows[0].is_demo) {
      throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
    }
    if (orderCheck.rows[0].customer_user_id !== customerUserId) {
      throw new ApiError(403, "You can only reorder your own orders.", "FORBIDDEN");
    }
    const itemsRes = await queryDb(
      `SELECT
         oi.listing_id, oi.variant_id, oi.title_snapshot, oi.quantity,
         fl.status AS listing_status, fl.remaining_quantity, fl.pickup_end_at,
         b.approval_status, b.is_suspended, u.is_active AS owner_active,
         (COALESCE(fl.is_demo, FALSE) OR COALESCE(b.is_demo, FALSE)) AS is_demo,
         pv.remaining_quantity AS variant_remaining, pv.is_active AS variant_active
       FROM order_items oi
       LEFT JOIN food_listings fl ON fl.id = oi.listing_id
       LEFT JOIN businesses b ON b.id = fl.business_id
       LEFT JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN product_variants pv ON pv.id = oi.variant_id
       WHERE oi.order_id = $1
       ORDER BY oi.created_at ASC`,
      [orderId]
    );
    const addedItems = [];
    const skippedItems = [];
    await withTransaction(async (client) => {
      for (const row of itemsRes.rows) {
        const isEligible = !row.is_demo && row.listing_status === "ACTIVE" && row.approval_status === "APPROVED" && !row.is_suspended && Boolean(row.owner_active) && row.pickup_end_at !== null && new Date(row.pickup_end_at).getTime() > Date.now() && (row.variant_id === null || row.variant_active === true);
        const maxStock = row.variant_id !== null ? Math.min(row.remaining_quantity ?? 0, row.variant_remaining ?? 0) : row.remaining_quantity ?? 0;
        if (!isEligible || maxStock <= 0) {
          skippedItems.push({
            title: row.title_snapshot,
            reason: "Currently out of stock or outside active pickup window"
          });
          continue;
        }
        const existingCart = await client.query(
          `SELECT id, quantity FROM cart_items
           WHERE customer_user_id = $1
             AND listing_id = $2
             AND COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) =
                 COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
           LIMIT 1`,
          [customerUserId, row.listing_id, row.variant_id]
        );
        const currentInCart = existingCart.rows[0]?.quantity || 0;
        const targetQty = Math.min(50, maxStock, currentInCart + row.quantity);
        const deltaAdded = targetQty - currentInCart;
        if (deltaAdded <= 0) {
          skippedItems.push({
            title: row.title_snapshot,
            reason: "Maximum currently available stock is already in your cart"
          });
          continue;
        }
        if (existingCart.rows[0]) {
          await client.query(`UPDATE cart_items SET quantity = $1 WHERE id = $2`, [
            targetQty,
            existingCart.rows[0].id
          ]);
        } else {
          await client.query(
            `INSERT INTO cart_items (customer_user_id, listing_id, variant_id, quantity)
             VALUES ($1, $2, $3, $4)`,
            [customerUserId, row.listing_id, row.variant_id, targetQty]
          );
        }
        addedItems.push({
          listingId: row.listing_id,
          title: row.title_snapshot,
          quantityAdded: deltaAdded
        });
      }
    });
    const cart = await buildCartResponse(customerUserId);
    res.status(200).json({
      addedCount: addedItems.reduce((sum, i) => sum + i.quantityAdded, 0),
      addedItems,
      skippedItems,
      cart
    });
  } catch (err) {
    next(err);
  }
}

// server/controllers/customerController.ts
init_db();

// server/services/pointsService.ts
init_db();
import crypto5 from "crypto";
async function getActivePointsConfig(client) {
  const exec = client ? (sql, params) => client.query(sql, params) : (sql, params) => queryDb(sql, params);
  const res = await exec(
    `SELECT id, points_per_completed_order, points_per_100_inr, referral_bonus_points,
            min_order_cents_for_points, updated_at
     FROM points_config
     WHERE is_active = TRUE
     ORDER BY updated_at DESC
     LIMIT 1`
  );
  const row = res.rows[0];
  if (!row) {
    return {
      id: "default",
      pointsPerCompletedOrder: 15,
      pointsPer100Inr: 10,
      referralBonusPoints: 50,
      minOrderCentsForPoints: 5e3,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  return {
    id: row.id,
    pointsPerCompletedOrder: Number(row.points_per_completed_order),
    pointsPer100Inr: Number(row.points_per_100_inr),
    referralBonusPoints: Number(row.referral_bonus_points),
    minOrderCentsForPoints: Number(row.min_order_cents_for_points),
    updatedAt: row.updated_at
  };
}
async function ensureUserReferralCode(userId, client) {
  const exec = client ? (sql, params) => client.query(sql, params) : (sql, params) => queryDb(sql, params);
  const existing = await exec(`SELECT code FROM user_referral_codes WHERE user_id = $1 LIMIT 1`, [userId]);
  if (existing.rows[0]) {
    return String(existing.rows[0].code);
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = `TVL-${crypto5.randomBytes(3).toString("hex").toUpperCase()}`;
    try {
      const ins = await exec(
        `INSERT INTO user_referral_codes (user_id, code)
         VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
         RETURNING code`,
        [userId, code]
      );
      if (ins.rows[0]) {
        return String(ins.rows[0].code);
      }
    } catch {
    }
  }
  const fallback = `TVL-${userId.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
  await exec(
    `INSERT INTO user_referral_codes (user_id, code) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
    [userId, fallback]
  );
  return fallback;
}
async function creditPointsForCompletedOrder(client, input) {
  const isDemo = Boolean(input.isDemo);
  const config = input.configOverride || await getActivePointsConfig(client);
  let pointsAwarded = 0;
  if (input.subtotalCents >= config.minOrderCentsForPoints) {
    const per100 = Math.floor(input.subtotalCents / 1e4) * config.pointsPer100Inr;
    const rawTotal = config.pointsPerCompletedOrder + per100;
    if (rawTotal > 0) {
      const ins = await client.query(
        `INSERT INTO points_ledger (user_id, delta, event_type, order_id, note, is_demo)
         VALUES ($1, $2, 'ORDER_COMPLETED', $3, $4, $5)
         ON CONFLICT (event_type, order_id) WHERE order_id IS NOT NULL DO NOTHING
         RETURNING delta`,
        [
          input.customerUserId,
          rawTotal,
          input.orderId,
          `Verified pickup completed for order ${input.orderNumber}`,
          isDemo
        ]
      );
      if (ins.rows[0]) {
        pointsAwarded = Number(ins.rows[0].delta);
      }
    }
  }
  let referralBonusAwarded = 0;
  let referrerUserId = null;
  if (config.referralBonusPoints > 0) {
    const refRes = await client.query(
      `SELECT rr.id, rr.referrer_user_id
       FROM referral_redemptions rr
       JOIN users ru ON ru.id = rr.referrer_user_id
       WHERE rr.referred_user_id = $1
         AND rr.status = 'PENDING'
         AND COALESCE(ru.is_demo, FALSE) = $2
       FOR UPDATE OF rr`,
      [input.customerUserId, isDemo]
    );
    if (refRes.rows[0]) {
      const refRow = refRes.rows[0];
      await client.query(
        `UPDATE referral_redemptions
         SET status = 'QUALIFIED', qualified_order_id = $1, qualified_at = NOW()
         WHERE id = $2`,
        [input.orderId, refRow.id]
      );
      const bonus = config.referralBonusPoints;
      const welcomeIns = await client.query(
        `INSERT INTO points_ledger (user_id, delta, event_type, referral_id, note, is_demo)
         VALUES ($1, $2, 'REFERRAL_WELCOME_BONUS', $3, 'First verified pickup completed with referral code', $4)
         ON CONFLICT (user_id, event_type, referral_id) WHERE referral_id IS NOT NULL DO NOTHING
         RETURNING delta`,
        [input.customerUserId, bonus, refRow.id, isDemo]
      );
      const referrerIns = await client.query(
        `INSERT INTO points_ledger (user_id, delta, event_type, referral_id, note, is_demo)
         VALUES ($1, $2, 'REFERRAL_REFERRER_BONUS', $3, 'Friend completed their first verified pickup', $4)
         ON CONFLICT (user_id, event_type, referral_id) WHERE referral_id IS NOT NULL DO NOTHING
         RETURNING delta`,
        [refRow.referrer_user_id, bonus, refRow.id, isDemo]
      );
      if (welcomeIns.rows[0]) {
        referralBonusAwarded = Number(welcomeIns.rows[0].delta);
      }
      if (referrerIns.rows[0]) {
        referrerUserId = refRow.referrer_user_id;
      }
    }
  }
  return { pointsAwarded, referralBonusAwarded, referrerUserId };
}
async function getCustomerPointsSummary(userId) {
  const [config, referralCode, totalsRes, historyRes, referralsRes] = await Promise.all([
    getActivePointsConfig(),
    ensureUserReferralCode(userId),
    queryDb(
      `SELECT
         COALESCE(SUM(delta), 0) AS balance,
         COALESCE(SUM(delta) FILTER (WHERE delta > 0), 0) AS earned,
         COALESCE(ABS(SUM(delta) FILTER (WHERE delta < 0)), 0) AS redeemed
       FROM points_ledger
       WHERE user_id = $1`,
      [userId]
    ),
    queryDb(
      `SELECT id, delta, event_type, order_id, note, created_at
       FROM points_ledger
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 40`,
      [userId]
    ),
    queryDb(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'QUALIFIED') AS qualified_count,
         COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_count
       FROM referral_redemptions
       WHERE referrer_user_id = $1`,
      [userId]
    )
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
      pendingCount: Number(refs?.pending_count || 0)
    },
    rules: {
      pointsPerCompletedOrder: config.pointsPerCompletedOrder,
      pointsPer100Inr: config.pointsPer100Inr,
      referralBonusPoints: config.referralBonusPoints,
      minOrderCentsForPoints: config.minOrderCentsForPoints
    },
    history: historyRes.rows.map((h) => ({
      id: h.id,
      delta: Number(h.delta),
      eventType: h.event_type,
      orderId: h.order_id,
      note: h.note,
      createdAt: h.created_at
    }))
  };
}
async function applyReferralCodeForUser(userId, rawCode, isDemo = false) {
  const code = rawCode.trim().toUpperCase();
  if (!code || code.length < 4) {
    throw new ApiError(400, "Please enter a valid referral code.", "INVALID_REFERRAL_CODE");
  }
  return withTransaction(async (client) => {
    const existingRedemption = await client.query(
      `SELECT id FROM referral_redemptions WHERE referred_user_id = $1 LIMIT 1`,
      [userId]
    );
    if (existingRedemption.rows.length > 0) {
      throw new ApiError(409, "A referral code has already been linked to your account.", "REFERRAL_ALREADY_APPLIED");
    }
    const completedOrders = await client.query(
      `SELECT COUNT(*) AS cnt FROM orders WHERE customer_user_id = $1 AND status = 'COMPLETED'`,
      [userId]
    );
    if (Number(completedOrders.rows[0]?.cnt || 0) > 0) {
      throw new ApiError(
        409,
        "Referral codes can only be applied before your first completed pickup.",
        "REFERRAL_ELIGIBILITY_PASSED"
      );
    }
    const ownerRes = await client.query(
      `SELECT urc.user_id
       FROM user_referral_codes urc
       JOIN users u ON u.id = urc.user_id
       WHERE UPPER(urc.code) = $1
         AND u.is_active = TRUE
         AND COALESCE(u.is_demo, FALSE) = $2
       LIMIT 1`,
      [code, Boolean(isDemo)]
    );
    if (ownerRes.rows.length === 0) {
      throw new ApiError(404, "Referral code not found.", "REFERRAL_NOT_FOUND");
    }
    const referrerId = ownerRes.rows[0].user_id;
    if (referrerId === userId) {
      throw new ApiError(400, "You cannot apply your own referral code.", "SELF_REFERRAL_DISALLOWED");
    }
    const ins = await client.query(
      `INSERT INTO referral_redemptions (referrer_user_id, referred_user_id, referral_code, status)
       VALUES ($1, $2, $3, 'PENDING')
       RETURNING id, status`,
      [referrerId, userId, code]
    );
    return { id: ins.rows[0].id, referralCode: code, status: ins.rows[0].status };
  });
}
async function updatePointsConfigByAdmin(input) {
  return withTransaction(async (client) => {
    const upd = await client.query(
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
        input.adminUserId
      ]
    );
    let row = upd.rows[0];
    if (!row) {
      const ins = await client.query(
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
          input.adminUserId
        ]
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
          minOrderCentsForPoints: input.minOrderCentsForPoints
        })
      ]
    );
    return {
      id: row.id,
      pointsPerCompletedOrder: Number(row.points_per_completed_order),
      pointsPer100Inr: Number(row.points_per_100_inr),
      referralBonusPoints: Number(row.referral_bonus_points),
      minOrderCentsForPoints: Number(row.min_order_cents_for_points),
      updatedAt: row.updated_at
    };
  });
}
async function adjustUserPointsByAdmin(input) {
  if (!Number.isInteger(input.delta) || input.delta === 0 || Math.abs(input.delta) > 5e4) {
    throw new ApiError(400, "Points adjustment must be a non-zero integer between -50000 and 50000.", "INVALID_POINTS_DELTA");
  }
  return withTransaction(async (client) => {
    const userRes = await client.query(
      `SELECT id, full_name, email, role
       FROM users
       WHERE id = $1 AND COALESCE(is_demo, FALSE) = FALSE
       LIMIT 1`,
      [input.targetUserId]
    );
    if (userRes.rows.length === 0) {
      throw new ApiError(404, "User not found.", "USER_NOT_FOUND");
    }
    const balRes = await client.query(
      `SELECT COALESCE(SUM(delta), 0) AS balance FROM points_ledger WHERE user_id = $1`,
      [input.targetUserId]
    );
    const currentBalance = Number(balRes.rows[0]?.balance || 0);
    if (currentBalance + input.delta < 0) {
      throw new ApiError(
        409,
        `Adjustment would drop customer balance below zero (current: ${currentBalance} pts).`,
        "NEGATIVE_BALANCE_DISALLOWED"
      );
    }
    const ledgerIns = await client.query(
      `INSERT INTO points_ledger (user_id, delta, event_type, note, created_by_admin_id)
       VALUES ($1, $2, 'ADMIN_ADJUSTMENT', $3, $4)
       RETURNING id, delta, created_at`,
      [input.targetUserId, input.delta, input.note, input.adminUserId]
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
          note: input.note
        })
      ]
    );
    return {
      ledgerEntryId: ledgerIns.rows[0].id,
      userId: input.targetUserId,
      userName: userRes.rows[0].full_name,
      delta: input.delta,
      newBalance: currentBalance + input.delta,
      note: input.note,
      createdAt: ledgerIns.rows[0].created_at
    };
  });
}

// server/controllers/customerController.ts
function sanitizeStringList(raw, maxItems = 12, maxLen = 40) {
  if (!Array.isArray(raw)) return [];
  const clean = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
    }
    if (clean.length >= maxItems) break;
  }
  return clean;
}
async function getCustomerDashboard(req, res, next) {
  try {
    const userId = req.user.id;
    await expireOverdueReservations();
    const statsRes = await queryDb(
      `SELECT
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS active_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status = 'COMPLETED') AS completed_pickups,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status = 'EXPIRED') AS expired_orders,
         COALESCE((SELECT SUM(savings_cents) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND status = 'COMPLETED'), 0) AS total_saved_cents,
         COALESCE((SELECT SUM(ci.quantity) FROM cart_items ci JOIN food_listings fl ON fl.id = ci.listing_id JOIN businesses b ON b.id = fl.business_id WHERE ci.customer_user_id = $1 AND COALESCE(fl.is_demo, FALSE) = FALSE AND COALESCE(b.is_demo, FALSE) = FALSE), 0) AS cart_count,
         (SELECT COUNT(*) FROM saved_listings sl JOIN food_listings fl ON fl.id = sl.listing_id JOIN businesses b ON b.id = fl.business_id WHERE sl.user_id = $1 AND COALESCE(fl.is_demo, FALSE) = FALSE AND COALESCE(b.is_demo, FALSE) = FALSE) AS saved_count,
         COALESCE((SELECT SUM(delta) FROM points_ledger WHERE user_id = $1), 0) AS points_balance,
         (SELECT COUNT(*) FROM followed_businesses fb JOIN businesses b ON b.id = fb.business_id WHERE fb.user_id = $1 AND COALESCE(b.is_demo, FALSE) = FALSE) AS followed_count`,
      [userId]
    );
    const nextPickupRes = await queryDb(
      `SELECT
         o.id,
         o.order_number,
         o.business_id,
         b.business_name,
         b.display_name,
         b.street_address,
         b.pickup_street_address,
         b.neighborhood,
         b.area,
         b.city,
         o.status,
         o.subtotal_cents,
         o.pickup_start_at,
         o.pickup_end_at,
         o.pickup_code_ciphertext,
         (SELECT pc.code_ciphertext
          FROM reservations r
          JOIN pickup_codes pc ON pc.reservation_id = r.id
          WHERE r.order_id = o.id
          LIMIT 1) AS legacy_code_ciphertext,
         (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_user_id = $1
         AND COALESCE(o.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
         AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
         AND o.pickup_end_at > NOW()
       ORDER BY o.pickup_end_at ASC
       LIMIT 1`,
      [userId]
    );
    const recentOrdersRes = await queryDb(
      `SELECT
         o.id,
         o.order_number,
         b.business_name,
         b.display_name,
         b.neighborhood,
         b.area,
         o.status,
         o.subtotal_cents,
         o.pickup_start_at,
         o.pickup_end_at,
         o.created_at,
         o.pickup_code_ciphertext,
         (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_user_id = $1
         AND COALESCE(o.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY o.created_at DESC
       LIMIT 6`,
      [userId]
    );
    const recentRes = await queryDb(
      `SELECT
         r.id,
         r.order_id,
         r.listing_id,
         fl.title AS listing_title,
         b.business_name,
         b.neighborhood,
         r.quantity,
         r.total_price_cents,
         r.status,
         fl.pickup_start_at,
         fl.pickup_end_at,
         r.reserved_at,
         pc.code_ciphertext
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       LEFT JOIN pickup_codes pc ON pc.reservation_id = r.id
       WHERE r.customer_user_id = $1
         AND COALESCE(r.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY r.reserved_at DESC
       LIMIT 6`,
      [userId]
    );
    const profileRes = await queryDb(
      `SELECT preferred_neighborhood, city, area, latitude, longitude, search_radius_km
       FROM customer_profiles
       WHERE user_id = $1
       LIMIT 1`,
      [userId]
    );
    const prof = profileRes.rows[0];
    const preferredNeighborhood = prof?.area || prof?.preferred_neighborhood || prof?.city || null;
    const hasCoords = isValidCoordinates(prof?.latitude, prof?.longitude);
    const recommendedRes = await queryDb(
      `SELECT
         fl.id,
         fl.title,
         fl.category,
         b.business_name,
         b.display_name,
         b.neighborhood,
         b.area,
         b.city,
         COALESCE(bb.latitude, b.pickup_latitude, b.latitude) AS latitude,
         COALESCE(bb.longitude, b.pickup_longitude, b.longitude) AS longitude,
         fl.image_url,
         fl.original_price_cents,
         fl.surplus_price_cents,
         fl.remaining_quantity,
         fl.pickup_start_at,
         fl.pickup_end_at
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE fl.status = 'ACTIVE'
         AND fl.remaining_quantity > 0
         AND fl.pickup_end_at > NOW()
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(fl.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY
         CASE
           WHEN $1::text IS NOT NULL AND (LOWER(COALESCE(b.area, b.neighborhood)) = LOWER($1::text) OR LOWER(b.city) = LOWER($1::text)) THEN 0
           ELSE 1
         END,
         fl.pickup_end_at ASC
       LIMIT 18`,
      [preferredNeighborhood]
    );
    const recommendedMapped = recommendedRes.rows.map((row) => ({
      id: row.id,
      title: row.title,
      category: row.category,
      businessName: row.display_name || row.business_name,
      neighborhood: row.area || row.neighborhood,
      city: row.city,
      distanceKm: hasCoords && row.latitude !== null && row.longitude !== null ? calculateHaversineKm(prof.latitude, prof.longitude, row.latitude, row.longitude) : null,
      imageUrl: row.image_url,
      originalPriceCents: Number(row.original_price_cents),
      surplusPriceCents: Number(row.surplus_price_cents),
      remainingQuantity: row.remaining_quantity,
      pickupStartAt: row.pickup_start_at,
      pickupEndAt: row.pickup_end_at
    })).sort((a, b) => {
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      return 0;
    }).slice(0, 4);
    const [followedRes, recentlyViewedRes] = await Promise.all([
      queryDb(
        `SELECT b.id, b.business_name, b.display_name, b.category, b.area, b.neighborhood, b.city,
                (SELECT COUNT(*) FROM food_listings fl
                 WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = FALSE
                ) AS active_listings_count
         FROM followed_businesses fb
         JOIN businesses b ON b.id = fb.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fb.user_id = $1 AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE AND COALESCE(b.is_demo, FALSE) = FALSE
         ORDER BY active_listings_count DESC, fb.created_at DESC
         LIMIT 6`,
        [userId]
      ),
      queryDb(
        `SELECT fl.id, fl.business_id, fl.title, fl.category, b.business_name, b.display_name,
                b.area, b.neighborhood, fl.image_url, fl.original_price_cents,
                fl.surplus_price_cents, fl.remaining_quantity, fl.pickup_end_at
         FROM recently_viewed_listings rvl
         JOIN food_listings fl ON fl.id = rvl.listing_id
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE rvl.user_id = $1
           AND fl.status = 'ACTIVE'
           AND fl.remaining_quantity > 0
           AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED'
           AND b.is_suspended = FALSE
           AND u.is_active = TRUE
           AND COALESCE(fl.is_demo, FALSE) = FALSE
           AND COALESCE(b.is_demo, FALSE) = FALSE
         ORDER BY rvl.viewed_at DESC
         LIMIT 6`,
        [userId]
      )
    ]);
    const s = statsRes.rows[0];
    const nextRow = nextPickupRes.rows[0];
    const nextCipher = nextRow?.pickup_code_ciphertext || nextRow?.legacy_code_ciphertext || null;
    res.status(200).json({
      stats: {
        totalReservations: Number(s?.total_orders || 0),
        activeReservations: Number(s?.active_orders || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        cancelledReservations: Number(s?.cancelled_orders || 0),
        expiredReservations: Number(s?.expired_orders || 0),
        totalSavedCents: Number(s?.total_saved_cents || 0),
        cartCount: Number(s?.cart_count || 0),
        savedCount: Number(s?.saved_count || 0),
        pointsBalance: Number(s?.points_balance || 0),
        followedCount: Number(s?.followed_count || 0)
      },
      preferredNeighborhood,
      location: prof ? {
        city: prof.city,
        area: prof.area,
        latitude: prof.latitude,
        longitude: prof.longitude,
        searchRadiusKm: prof.search_radius_km ?? 10
      } : null,
      nextPickup: nextRow ? {
        id: nextRow.id,
        orderNumber: nextRow.order_number,
        listingTitle: nextRow.item_summary || "Surplus Order",
        businessName: nextRow.display_name || nextRow.business_name,
        streetAddress: nextRow.pickup_street_address || nextRow.street_address,
        neighborhood: nextRow.area || nextRow.neighborhood,
        city: nextRow.city,
        status: nextRow.status,
        quantity: Number(nextRow.total_units || 1),
        totalPriceCents: Number(nextRow.subtotal_cents),
        pickupStartAt: nextRow.pickup_start_at,
        pickupEndAt: nextRow.pickup_end_at,
        pickupCode: nextCipher ? decryptPickupCode(nextCipher) : null
      } : null,
      recentOrders: recentOrdersRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        listingTitle: row.item_summary || "Surplus Order",
        businessName: row.display_name || row.business_name,
        neighborhood: row.area || row.neighborhood,
        status: row.status,
        quantity: Number(row.total_units || 1),
        totalPriceCents: Number(row.subtotal_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        createdAt: row.created_at,
        pickupCode: ["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(row.status) && row.pickup_code_ciphertext ? decryptPickupCode(row.pickup_code_ciphertext) : null
      })),
      recentReservations: recentRes.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        listingId: row.listing_id,
        listingTitle: row.listing_title,
        businessName: row.business_name,
        neighborhood: row.neighborhood,
        quantity: row.quantity,
        totalPriceCents: Number(row.total_price_cents),
        status: row.status,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        reservedAt: row.reserved_at,
        pickupCode: row.status === "RESERVED" && row.code_ciphertext ? decryptPickupCode(row.code_ciphertext) : null
      })),
      recommendedListings: recommendedMapped,
      followedStores: followedRes.rows.map((f) => ({
        id: f.id,
        businessName: f.display_name || f.business_name,
        category: f.category,
        area: f.area || f.neighborhood,
        city: f.city,
        activeListingsCount: Number(f.active_listings_count || 0)
      })),
      recentlyViewed: recentlyViewedRes.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        title: r.title,
        category: r.category,
        businessName: r.display_name || r.business_name,
        neighborhood: r.area || r.neighborhood,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        pickupEndAt: r.pickup_end_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function getCustomerProfile(req, res, next) {
  try {
    const userId = req.user.id;
    const result = await queryDb(
      `SELECT
         u.id,
         u.email,
         u.full_name,
         cp.phone,
         cp.preferred_neighborhood,
         cp.country,
         cp.state,
         cp.district,
         cp.city,
         cp.area,
         cp.postal_code,
         cp.latitude,
         cp.longitude,
         cp.search_radius_km,
         cp.location_consent_at,
         cp.dietary_preferences,
         cp.excluded_allergens,
         u.created_at
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1
       LIMIT 1`,
      [userId]
    );
    if (result.rows.length === 0) {
      throw new ApiError(404, "Customer profile not found.", "NOT_FOUND");
    }
    const row = result.rows[0];
    res.status(200).json({
      profile: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        phone: row.phone,
        preferredNeighborhood: row.preferred_neighborhood,
        country: row.country,
        state: row.state,
        district: row.district,
        city: row.city,
        area: row.area,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
        searchRadiusKm: row.search_radius_km ?? 10,
        locationConsentAt: row.location_consent_at,
        dietaryPreferences: Array.isArray(row.dietary_preferences) ? row.dietary_preferences : [],
        excludedAllergens: Array.isArray(row.excluded_allergens) ? row.excluded_allergens : [],
        createdAt: row.created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function updateCustomerProfile(req, res, next) {
  try {
    const userId = req.user.id;
    const body = req.body || {};
    const existingUser = await queryDb(
      "SELECT full_name FROM users WHERE id = $1 LIMIT 1",
      [userId]
    );
    const currentName = existingUser.rows[0]?.full_name || req.user.fullName;
    const fullName = body.fullName !== void 0 ? optionalTrimmedString(body.fullName, 120) : currentName;
    if (!isNonEmptyString(fullName, 120) || fullName.length < 2) {
      throw new ApiError(400, "Full name must be at least 2 characters.", "INVALID_NAME");
    }
    const phone = optionalTrimmedString(body.phone, 32);
    const country = optionalTrimmedString(body.country, 80);
    const state = optionalTrimmedString(body.state, 80);
    const district = optionalTrimmedString(body.district, 80);
    const city = optionalTrimmedString(body.city, 120);
    const area = optionalTrimmedString(body.area, 120);
    const preferredNeighborhood = optionalTrimmedString(body.preferredNeighborhood, 120) || area || city;
    const postalCode = optionalTrimmedString(body.postalCode, 24);
    const hasDietaryUpdate = body.dietaryPreferences !== void 0;
    const dietaryPreferences = hasDietaryUpdate ? sanitizeStringList(body.dietaryPreferences, 10, 40) : null;
    const hasAllergenUpdate = body.excludedAllergens !== void 0;
    const excludedAllergens = hasAllergenUpdate ? sanitizeStringList(body.excludedAllergens, 12, 40) : null;
    let latitude = null;
    let longitude = null;
    if (body.latitude !== void 0 && body.latitude !== null && body.latitude !== "") {
      if (!isValidCoordinates(body.latitude, body.longitude)) {
        throw new ApiError(400, "Invalid latitude or longitude coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(body.latitude);
      longitude = Number(body.longitude);
    }
    const radiusRaw = Number(body.searchRadiusKm);
    const searchRadiusKm = Number.isInteger(radiusRaw) && radiusRaw >= 1 && radiusRaw <= 100 ? radiusRaw : 10;
    const grantedConsent = Boolean(body.locationConsent);
    if (body.fullName !== void 0) {
      await queryDb("UPDATE users SET full_name = $1 WHERE id = $2", [fullName, userId]);
    }
    const saved = await queryDb(
      `INSERT INTO customer_profiles (
         user_id, phone, preferred_neighborhood, country, state, district, city, area,
         postal_code, latitude, longitude, search_radius_km, location_consent_at,
         dietary_preferences, excluded_allergens
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
         CASE WHEN $13 THEN NOW() ELSE NULL END,
         COALESCE($14::text[], '{}'::text[]),
         COALESCE($15::text[], '{}'::text[])
       )
       ON CONFLICT (user_id) DO UPDATE
         SET phone = COALESCE($2, customer_profiles.phone),
             preferred_neighborhood = COALESCE($3, customer_profiles.preferred_neighborhood),
             country = COALESCE($4, customer_profiles.country),
             state = COALESCE($5, customer_profiles.state),
             district = COALESCE($6, customer_profiles.district),
             city = COALESCE($7, customer_profiles.city),
             area = COALESCE($8, customer_profiles.area),
             postal_code = COALESCE($9, customer_profiles.postal_code),
             latitude = COALESCE($10, customer_profiles.latitude),
             longitude = COALESCE($11, customer_profiles.longitude),
             search_radius_km = $12,
             location_consent_at = CASE WHEN $13 THEN NOW() ELSE customer_profiles.location_consent_at END,
             dietary_preferences = CASE WHEN $16::boolean THEN COALESCE($14::text[], '{}'::text[]) ELSE customer_profiles.dietary_preferences END,
             excluded_allergens = CASE WHEN $17::boolean THEN COALESCE($15::text[], '{}'::text[]) ELSE customer_profiles.excluded_allergens END
       RETURNING phone, preferred_neighborhood, country, state, district, city, area,
                 postal_code, latitude, longitude, search_radius_km, location_consent_at,
                 dietary_preferences, excluded_allergens`,
      [
        userId,
        phone,
        preferredNeighborhood,
        country,
        state,
        district,
        city,
        area,
        postalCode,
        latitude,
        longitude,
        searchRadiusKm,
        grantedConsent,
        dietaryPreferences,
        excludedAllergens,
        hasDietaryUpdate,
        hasAllergenUpdate
      ]
    );
    const p = saved.rows[0];
    res.status(200).json({
      profile: {
        id: userId,
        email: req.user.email,
        fullName,
        phone: p.phone,
        preferredNeighborhood: p.preferred_neighborhood,
        country: p.country,
        state: p.state,
        district: p.district,
        city: p.city,
        area: p.area,
        postalCode: p.postal_code,
        latitude: p.latitude,
        longitude: p.longitude,
        searchRadiusKm: p.search_radius_km,
        locationConsentAt: p.location_consent_at,
        dietaryPreferences: Array.isArray(p.dietary_preferences) ? p.dietary_preferences : [],
        excludedAllergens: Array.isArray(p.excluded_allergens) ? p.excluded_allergens : []
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getCustomerPoints(req, res, next) {
  try {
    const summary = await getCustomerPointsSummary(req.user.id);
    res.status(200).json(summary);
  } catch (err) {
    next(err);
  }
}
async function applyCustomerReferral(req, res, next) {
  try {
    const code = typeof req.body?.code === "string" ? req.body.code : "";
    const result = await applyReferralCodeForUser(req.user.id, code);
    res.status(201).json({ referral: result });
  } catch (err) {
    next(err);
  }
}
async function listFollowedBusinesses(req, res, next) {
  try {
    const rows = await queryDb(
      `SELECT b.id, b.business_name, b.display_name, b.category, b.street_address,
              b.area, b.neighborhood, b.city, fb.created_at AS followed_at,
              (SELECT COUNT(*) FROM food_listings fl
               WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = FALSE
              ) AS active_listings_count
       FROM followed_businesses fb
       JOIN businesses b ON b.id = fb.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE fb.user_id = $1 AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY active_listings_count DESC, fb.created_at DESC`,
      [req.user.id]
    );
    res.status(200).json({
      items: rows.rows.map((r) => ({
        id: r.id,
        businessName: r.display_name || r.business_name,
        category: r.category,
        streetAddress: r.street_address,
        area: r.area || r.neighborhood,
        city: r.city,
        followedAt: r.followed_at,
        activeListingsCount: Number(r.active_listings_count || 0)
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function followBusiness(req, res, next) {
  try {
    const businessId = req.params.businessId;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    }
    const exists = await queryDb(
      `SELECT id FROM businesses WHERE id = $1 AND approval_status = 'APPROVED' AND is_suspended = FALSE AND COALESCE(is_demo, FALSE) = FALSE LIMIT 1`,
      [businessId]
    );
    if (exists.rows.length === 0) {
      throw new ApiError(404, "Partner store not found.", "BUSINESS_NOT_FOUND");
    }
    await queryDb(
      `INSERT INTO followed_businesses (user_id, business_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, business_id) DO NOTHING`,
      [req.user.id, businessId]
    );
    res.status(200).json({ following: true, businessId });
  } catch (err) {
    next(err);
  }
}
async function unfollowBusiness(req, res, next) {
  try {
    const businessId = req.params.businessId;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    }
    await queryDb(`DELETE FROM followed_businesses WHERE user_id = $1 AND business_id = $2`, [
      req.user.id,
      businessId
    ]);
    res.status(200).json({ following: false, businessId });
  } catch (err) {
    next(err);
  }
}
async function listRecentlyViewed(req, res, next) {
  try {
    const rows = await queryDb(
      `SELECT fl.id, fl.business_id, fl.title, fl.category, b.business_name, b.display_name,
              b.area, b.neighborhood, b.city, fl.image_url, fl.original_price_cents,
              fl.surplus_price_cents, fl.remaining_quantity, fl.pickup_start_at, fl.pickup_end_at,
              rvl.viewed_at
       FROM recently_viewed_listings rvl
       JOIN food_listings fl ON fl.id = rvl.listing_id
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE rvl.user_id = $1
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(fl.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY rvl.viewed_at DESC
       LIMIT 10`,
      [req.user.id]
    );
    res.status(200).json({
      items: rows.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        title: r.title,
        category: r.category,
        businessName: r.display_name || r.business_name,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        viewedAt: r.viewed_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function recordRecentlyViewed(req, res, next) {
  try {
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const exists = await queryDb(
      `SELECT fl.id
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       WHERE fl.id = $1 AND COALESCE(fl.is_demo, FALSE) = FALSE AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [listingId]
    );
    if (exists.rows.length === 0) {
      res.status(200).json({ recorded: false });
      return;
    }
    await queryDb(
      `INSERT INTO recently_viewed_listings (user_id, listing_id, viewed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (user_id, listing_id) DO UPDATE SET viewed_at = NOW()`,
      [req.user.id, listingId]
    );
    res.status(200).json({ recorded: true, listingId });
  } catch (err) {
    next(err);
  }
}

// server/controllers/reservationsController.ts
init_db();
init_env();
import crypto6 from "crypto";
async function listCustomerReservations(req, res, next) {
  try {
    const userId = req.user.id;
    await expireOverdueReservations();
    const scope = typeof req.query.scope === "string" ? req.query.scope.toUpperCase() : "ALL";
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;
    const conditions = [
      "r.customer_user_id = $1",
      "COALESCE(r.is_demo, FALSE) = FALSE",
      "COALESCE(b.is_demo, FALSE) = FALSE",
      "COALESCE(fl.is_demo, FALSE) = FALSE"
    ];
    const params = [userId];
    if (["RESERVED", "COMPLETED", "CANCELLED", "EXPIRED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    } else if (scope === "ACTIVE") {
      conditions.push("r.status = 'RESERVED'");
    } else if (scope === "HISTORY") {
      conditions.push("r.status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')");
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR b.business_name ILIKE $${idx} OR b.neighborhood ILIKE $${idx})`
      );
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const listParams = [...params, limit, offset];
    const rowsRes = await queryDb(
      `SELECT
         r.id,
         r.order_id,
         r.listing_id,
         r.variant_id,
         r.variant_label,
         fl.title AS listing_title,
         fl.image_url,
         r.business_id,
         b.business_name,
         b.street_address,
         b.neighborhood,
         b.city,
         r.quantity,
         r.unit_price_cents,
         r.total_price_cents,
         fl.original_price_cents,
         r.status,
         r.reserved_at,
         r.completed_at,
         r.cancelled_at,
         fl.pickup_start_at,
         fl.pickup_end_at,
         pc.code_ciphertext,
         pc.consumed_at
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       LEFT JOIN pickup_codes pc ON pc.reservation_id = r.id
       WHERE ${whereClause}
       ORDER BY r.reserved_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        listingId: row.listing_id,
        variantId: row.variant_id,
        variantLabel: row.variant_label,
        listingTitle: row.listing_title,
        imageUrl: row.image_url,
        businessId: row.business_id,
        businessName: row.business_name,
        streetAddress: row.street_address,
        neighborhood: row.neighborhood,
        city: row.city,
        quantity: row.quantity,
        unitPriceCents: Number(row.unit_price_cents),
        totalPriceCents: Number(row.total_price_cents),
        originalPriceCents: Number(row.original_price_cents),
        status: row.status,
        reservedAt: row.reserved_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        pickupCode: row.status === "RESERVED" && row.code_ciphertext ? decryptPickupCode(row.code_ciphertext) : null,
        consumedAt: row.consumed_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function createReservation(req, res, next) {
  try {
    const customerId = req.user.id;
    const body = req.body || {};
    const listingId = body.listingId;
    const variantId = optionalTrimmedString(body.variantId, 60);
    const quantity = Number(body.quantity);
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Valid listingId is required.", "INVALID_LISTING_ID");
    }
    if (variantId && !isValidUuid(variantId)) {
      throw new ApiError(400, "Invalid variantId.", "INVALID_VARIANT_ID");
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new ApiError(400, "Quantity must be a whole number between 1 and 50.", "INVALID_QUANTITY");
    }
    if (!hasPersistentPickupCodeSecret()) {
      throw new ApiError(
        503,
        "PICKUP_CODE_SECRET must be configured in server environment secrets before reservations can generate pickup codes.",
        "PICKUP_SECRET_NOT_CONFIGURED"
      );
    }
    let postCommitMeta = null;
    const created = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const lockRes = await client.query(
        `SELECT
           fl.id,
           fl.business_id,
           fl.branch_id,
           fl.title,
           fl.unit_of_measure,
           fl.unit_size,
           fl.original_price_cents,
           fl.surplus_price_cents,
           fl.remaining_quantity,
           fl.pickup_start_at,
           fl.pickup_end_at,
           fl.status,
           b.approval_status,
           b.is_suspended,
           u.is_active AS owner_active,
           b.owner_user_id,
           b.business_name,
           (COALESCE(b.is_demo, FALSE) OR COALESCE(fl.is_demo, FALSE)) AS is_demo
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = $1
         FOR UPDATE OF fl`,
        [listingId]
      );
      if (lockRes.rows.length === 0 || lockRes.rows[0].is_demo) {
        throw new ApiError(404, "Food listing not found.", "LISTING_NOT_FOUND");
      }
      const listing = lockRes.rows[0];
      if (listing.approval_status !== "APPROVED" || listing.is_suspended || !listing.owner_active) {
        throw new ApiError(400, "This business is not currently accepting reservations.", "BUSINESS_UNAVAILABLE");
      }
      if (listing.status !== "ACTIVE") {
        throw new ApiError(409, "This food listing is no longer available.", "LISTING_UNAVAILABLE");
      }
      if (new Date(listing.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(409, "The pickup window for this listing has ended.", "PICKUP_WINDOW_ENDED");
      }
      if (listing.remaining_quantity < quantity) {
        throw new ApiError(
          409,
          `Only ${listing.remaining_quantity} portion(s) remaining.`,
          "INSUFFICIENT_INVENTORY"
        );
      }
      let selectedVariant = null;
      if (variantId) {
        const varRes = await client.query(
          `SELECT id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                  remaining_quantity, is_active
           FROM product_variants
           WHERE id = $1 AND listing_id = $2
           FOR UPDATE`,
          [variantId, listing.id]
        );
        if (varRes.rows.length === 0 || !varRes.rows[0].is_active) {
          throw new ApiError(404, "Selected pack option is not available.", "VARIANT_UNAVAILABLE");
        }
        if (varRes.rows[0].remaining_quantity < quantity) {
          throw new ApiError(
            409,
            `Only ${varRes.rows[0].remaining_quantity} remaining for ${varRes.rows[0].variant_label}.`,
            "INSUFFICIENT_INVENTORY"
          );
        }
        selectedVariant = varRes.rows[0];
        await client.query(
          `UPDATE product_variants SET remaining_quantity = remaining_quantity - $1 WHERE id = $2`,
          [quantity, selectedVariant.id]
        );
      }
      const nextRemaining = listing.remaining_quantity - quantity;
      const nextStatus = nextRemaining === 0 ? "SOLD_OUT" : "ACTIVE";
      await client.query(
        `UPDATE food_listings
         SET remaining_quantity = $1,
             status = $2
         WHERE id = $3`,
        [nextRemaining, nextStatus, listing.id]
      );
      const unitPriceCents = BigInt(selectedVariant?.surplus_price_cents ?? listing.surplus_price_cents);
      const originalUnitCents = BigInt(selectedVariant?.original_price_cents ?? listing.original_price_cents);
      const totalPriceCents = unitPriceCents * BigInt(quantity);
      const originalTotalCents = originalUnitCents * BigInt(quantity);
      const savingsCents = originalTotalCents > totalPriceCents ? originalTotalCents - totalPriceCents : 0n;
      let rawPickupCode = "";
      let codeHash = "";
      let codeCiphertext = "";
      let codeAllocated = false;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        rawPickupCode = generatePickupCode();
        codeHash = hashPickupCode(listing.business_id, rawPickupCode);
        codeCiphertext = encryptPickupCode(rawPickupCode);
        const existingCode = await client.query(
          `SELECT (
             EXISTS (SELECT 1 FROM pickup_codes WHERE business_id = $1 AND code_hash = $2)
             OR
             EXISTS (SELECT 1 FROM orders WHERE business_id = $1 AND pickup_code_hash = $2)
           ) AS exists_flag`,
          [listing.business_id, codeHash]
        );
        if (!existingCode.rows[0]?.exists_flag) {
          codeAllocated = true;
          break;
        }
      }
      if (!codeAllocated) {
        throw new ApiError(500, "Could not allocate a unique pickup code. Please try again.", "CODE_GENERATION_FAILED");
      }
      const orderNumber = `TVL-ORD-${crypto6.randomBytes(4).toString("hex").toUpperCase()}`;
      const orderInsert = await client.query(
        `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id,
           status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents,
           pickup_start_at, pickup_end_at,
           pickup_code_hash, pickup_code_ciphertext, is_demo
         )
         VALUES (
           $1, $2, $3, $4,
           'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP',
           $5::bigint, $6::bigint, $7::bigint,
           $8, $9,
           NULL, $10, $11
         )
         RETURNING id`,
        [
          orderNumber,
          customerId,
          listing.business_id,
          listing.branch_id,
          totalPriceCents.toString(),
          originalTotalCents.toString(),
          savingsCents.toString(),
          listing.pickup_start_at,
          listing.pickup_end_at,
          codeCiphertext,
          Boolean(listing.is_demo)
        ]
      );
      const orderId = orderInsert.rows[0].id;
      await client.query(
        `INSERT INTO order_items (
           order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot,
           quantity, unit_price_cents, original_price_cents, line_total_cents
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint)`,
        [
          orderId,
          listing.id,
          selectedVariant?.id || null,
          listing.title,
          selectedVariant?.variant_label || null,
          selectedVariant?.unit_size || listing.unit_size || listing.unit_of_measure || "parcel",
          quantity,
          unitPriceCents.toString(),
          originalUnitCents.toString(),
          totalPriceCents.toString()
        ]
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Instant reservation placed (Pay at Pickup)')`,
        [orderId, customerId]
      );
      const resInsert = await client.query(
        `INSERT INTO reservations (
           listing_id, customer_user_id, business_id, quantity, unit_price_cents, total_price_cents, status,
           order_id, variant_id, variant_label, is_demo
         )
         VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, 'RESERVED', $7, $8, $9, $10)
         RETURNING id, status, reserved_at`,
        [
          listing.id,
          customerId,
          listing.business_id,
          quantity,
          unitPriceCents.toString(),
          totalPriceCents.toString(),
          orderId,
          selectedVariant?.id || null,
          selectedVariant?.variant_label || null,
          Boolean(listing.is_demo)
        ]
      );
      const reservation = resInsert.rows[0];
      await client.query(
        `INSERT INTO pickup_codes (
           reservation_id, business_id, code_hash, code_ciphertext, expires_at
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [
          reservation.id,
          listing.business_id,
          codeHash,
          codeCiphertext,
          listing.pickup_end_at
        ]
      );
      postCommitMeta = {
        orderId,
        orderNumber,
        ownerUserId: listing.owner_user_id,
        businessName: listing.business_name,
        listingTitle: listing.title,
        nextRemaining,
        isDemo: Boolean(listing.is_demo)
      };
      return {
        id: reservation.id,
        orderId,
        orderNumber,
        listingId: listing.id,
        variantId: selectedVariant?.id || null,
        variantLabel: selectedVariant?.variant_label || null,
        listingTitle: listing.title,
        businessId: listing.business_id,
        businessName: listing.business_name,
        quantity,
        unitPriceCents: Number(unitPriceCents),
        totalPriceCents: Number(totalPriceCents),
        status: reservation.status,
        reservedAt: reservation.reserved_at,
        pickupStartAt: listing.pickup_start_at,
        pickupEndAt: listing.pickup_end_at,
        pickupCode: rawPickupCode,
        remainingQuantity: nextRemaining
      };
    });
    const meta = postCommitMeta;
    if (meta && !meta.isDemo) {
      await Promise.all([
        dispatchNotification({
          userId: customerId,
          role: "CUSTOMER",
          eventType: "ORDER_PLACED",
          title: `Reservation confirmed (${meta.orderNumber})`,
          body: `Your pickup at ${meta.businessName} for "${meta.listingTitle}" is reserved. Pay at pickup.`,
          linkPath: `/customer/orders/${meta.orderId}`,
          entityType: "order",
          entityId: meta.orderId,
          dedupKey: `res_cust_${created.id}`,
          preferenceCategory: "orderUpdates"
        }),
        dispatchNotification({
          userId: meta.ownerUserId,
          role: "BUSINESS",
          eventType: "NEW_ORDER",
          title: `New reservation ${meta.orderNumber}`,
          body: `${quantity}x "${meta.listingTitle}" reserved for pickup.`,
          linkPath: `/business/orders/${meta.orderId}`,
          entityType: "order",
          entityId: meta.orderId,
          dedupKey: `res_biz_${created.id}`,
          preferenceCategory: "orderUpdates"
        }),
        ...meta.nextRemaining <= 2 ? [
          dispatchNotification({
            userId: meta.ownerUserId,
            role: "BUSINESS",
            eventType: meta.nextRemaining === 0 ? "OUT_OF_STOCK" : "LOW_STOCK",
            title: meta.nextRemaining === 0 ? `Sold out: ${meta.listingTitle}` : `Low stock: ${meta.listingTitle}`,
            body: meta.nextRemaining === 0 ? `"${meta.listingTitle}" has 0 portions remaining.` : `"${meta.listingTitle}" has only ${meta.nextRemaining} portion(s) remaining.`,
            linkPath: "/business/food",
            entityType: "listing",
            entityId: listingId,
            dedupKey: `res_stock_${created.id}`,
            preferenceCategory: "stockAlerts"
          })
        ] : []
      ]);
    }
    res.status(201).json({ reservation: created });
  } catch (err) {
    next(err);
  }
}
async function getReservationDetail(req, res, next) {
  try {
    const reservationId = req.params.id;
    if (!isValidUuid(reservationId)) {
      throw new ApiError(400, "Invalid reservation ID.", "INVALID_ID");
    }
    await expireOverdueReservations();
    const result = await queryDb(
      `SELECT
         r.id,
         r.order_id,
         r.listing_id,
         r.variant_id,
         r.variant_label,
         fl.title AS listing_title,
         fl.category,
         fl.image_url,
         fl.allergens,
         fl.handling_notes,
         r.customer_user_id,
         cu.full_name AS customer_name,
         cu.email AS customer_email,
         r.business_id,
         b.business_name,
         b.owner_user_id,
         b.street_address,
         b.neighborhood,
         b.city,
         r.quantity,
         r.unit_price_cents,
         r.total_price_cents,
         fl.original_price_cents,
         r.status,
         r.reserved_at,
         r.completed_at,
         r.cancelled_at,
         fl.pickup_start_at,
         fl.pickup_end_at,
         pc.code_ciphertext,
         pc.consumed_at
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       JOIN users cu ON cu.id = r.customer_user_id
       LEFT JOIN pickup_codes pc ON pc.reservation_id = r.id
       WHERE r.id = $1
         AND COALESCE(r.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [reservationId]
    );
    if (result.rows.length === 0) {
      throw new ApiError(404, "Reservation not found.", "RESERVATION_NOT_FOUND");
    }
    const row = result.rows[0];
    const user = req.user;
    const isOwningCustomer = user.role === USER_ROLES.CUSTOMER && row.customer_user_id === user.id;
    const isOwningBusiness = user.role === USER_ROLES.BUSINESS && row.owner_user_id === user.id;
    const isAdmin = user.role === USER_ROLES.ADMIN;
    if (!isOwningCustomer && !isOwningBusiness && !isAdmin) {
      throw new ApiError(403, "You do not have permission to view this reservation.", "FORBIDDEN");
    }
    res.status(200).json({
      reservation: {
        id: row.id,
        orderId: row.order_id,
        listingId: row.listing_id,
        variantId: row.variant_id,
        variantLabel: row.variant_label,
        listingTitle: row.listing_title,
        category: row.category,
        imageUrl: row.image_url,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        customerName: isOwningBusiness || isAdmin ? row.customer_name : void 0,
        customerEmail: isAdmin ? row.customer_email : void 0,
        businessId: row.business_id,
        businessName: row.business_name,
        streetAddress: row.street_address,
        neighborhood: row.neighborhood,
        city: row.city,
        quantity: row.quantity,
        unitPriceCents: Number(row.unit_price_cents),
        totalPriceCents: Number(row.total_price_cents),
        originalPriceCents: Number(row.original_price_cents),
        status: row.status,
        reservedAt: row.reserved_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        pickupCode: isOwningCustomer && row.status === "RESERVED" && row.code_ciphertext ? decryptPickupCode(row.code_ciphertext) : null,
        consumedAt: row.consumed_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function cancelReservation(req, res, next) {
  try {
    const reservationId = req.params.id;
    if (!isValidUuid(reservationId)) {
      throw new ApiError(400, "Invalid reservation ID.", "INVALID_ID");
    }
    const userId = req.user.id;
    let cancelAlert = null;
    const cancelled = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const checkRes = await client.query(
        `SELECT r.id, r.customer_user_id, r.status, fl.pickup_end_at, r.order_id,
                b.owner_user_id, b.business_name, COALESCE(b.is_demo, FALSE) AS is_demo
         FROM reservations r
         JOIN food_listings fl ON fl.id = r.listing_id
         JOIN businesses b ON b.id = r.business_id
         WHERE r.id = $1
         FOR UPDATE OF r`,
        [reservationId]
      );
      if (checkRes.rows.length === 0) {
        throw new ApiError(404, "Reservation not found.", "RESERVATION_NOT_FOUND");
      }
      const target = checkRes.rows[0];
      if (target.customer_user_id !== userId) {
        throw new ApiError(403, "You can only cancel your own reservations.", "FORBIDDEN");
      }
      if (target.status !== "RESERVED") {
        throw new ApiError(
          409,
          `Cannot cancel a reservation with status ${target.status}.`,
          "CANNOT_CANCEL_RESERVATION"
        );
      }
      if (new Date(target.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(
          409,
          "Pickup window has already ended; this reservation cannot be cancelled.",
          "PICKUP_WINDOW_ENDED"
        );
      }
      const updateRes = await client.query(
        `UPDATE reservations
         SET status = 'CANCELLED',
             cancelled_at = NOW(),
             inventory_released_at = NOW()
         WHERE id = $1
           AND customer_user_id = $2
           AND status = 'RESERVED'
           AND inventory_released_at IS NULL
         RETURNING id, listing_id, variant_id, quantity, cancelled_at`,
        [reservationId, userId]
      );
      if (updateRes.rows.length === 0) {
        throw new ApiError(409, "Reservation could not be cancelled.", "CANNOT_CANCEL_RESERVATION");
      }
      const row = updateRes.rows[0];
      await client.query(
        `UPDATE pickup_codes
         SET invalidated_at = NOW()
         WHERE reservation_id = $1
           AND consumed_at IS NULL
           AND invalidated_at IS NULL`,
        [row.id]
      );
      if (target.order_id) {
        const ordUpd = await client.query(
          `UPDATE orders
           SET status = 'CANCELLED',
               cancelled_at = COALESCE(cancelled_at, NOW()),
               pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
               inventory_released_at = COALESCE(inventory_released_at, NOW())
           WHERE id = $1 AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           RETURNING status`,
          [target.order_id]
        );
        if (ordUpd.rows.length > 0) {
          await client.query(
            `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
             VALUES ($1, 'PLACED', 'CANCELLED', $2, 'CUSTOMER', 'Reservation cancelled by customer')`,
            [target.order_id, userId]
          );
        }
      }
      await restoreListingAndVariantInventory(client, row.listing_id, row.quantity, row.variant_id);
      cancelAlert = {
        orderId: target.order_id,
        ownerUserId: target.owner_user_id,
        businessName: target.business_name,
        isDemo: Boolean(target.is_demo)
      };
      return {
        id: row.id,
        status: "CANCELLED",
        cancelledAt: row.cancelled_at,
        restoredQuantity: row.quantity
      };
    });
    if (cancelAlert) {
      const alert = cancelAlert;
      await dispatchNotification({
        userId: alert.ownerUserId,
        role: "BUSINESS",
        eventType: "ORDER_CANCELLED",
        title: "Customer cancelled reservation",
        body: `A customer cancelled their reservation at ${alert.businessName}. Stock has been returned.`,
        linkPath: alert.orderId ? `/business/orders/${alert.orderId}` : "/business/orders",
        entityType: "order",
        entityId: alert.orderId || reservationId,
        dedupKey: `res_cancel_biz_${reservationId}`,
        preferenceCategory: "orderUpdates",
        isDemo: alert.isDemo
      });
    }
    res.status(200).json({ reservation: cancelled });
  } catch (err) {
    next(err);
  }
}

// server/routes/customerRoutes.ts
var router5 = Router5();
router5.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.CUSTOMER));
router5.get("/dashboard", getCustomerDashboard);
router5.get("/profile", getCustomerProfile);
router5.put("/profile", updateCustomerProfile);
router5.get("/points", getCustomerPoints);
router5.post("/points/referral", applyCustomerReferral);
router5.get("/followed-businesses", listFollowedBusinesses);
router5.post("/followed-businesses/:businessId", followBusiness);
router5.delete("/followed-businesses/:businessId", unfollowBusiness);
router5.get("/recently-viewed", listRecentlyViewed);
router5.post("/recently-viewed/:listingId", recordRecentlyViewed);
router5.get("/reservations", listCustomerReservations);
router5.get("/orders", listCustomerOrders);
router5.get("/orders/:id", getCustomerOrderDetail);
router5.post("/orders/:id/cancel", cancelCustomerOrder);
router5.post("/orders/:id/reorder", reorderCustomerOrder);
router5.get("/saved", listSavedListings);
router5.post("/saved/:listingId", saveListing);
router5.delete("/saved/:listingId", unsaveListing);
var customerRoutes_default = router5;

// server/routes/reservationsRoutes.ts
import { Router as Router6 } from "express";
var router6 = Router6();
router6.use(requireDatabaseConfigured, authenticateRequest);
router6.get("/", requireRole(USER_ROLES.CUSTOMER), listCustomerReservations);
router6.post("/", requireRole(USER_ROLES.CUSTOMER), createReservation);
router6.get(
  "/:id",
  requireRole(USER_ROLES.CUSTOMER, USER_ROLES.BUSINESS, USER_ROLES.ADMIN),
  getReservationDetail
);
router6.post("/:id/cancel", requireRole(USER_ROLES.CUSTOMER), cancelReservation);
var reservationsRoutes_default = router6;

// server/routes/ordersRoutes.ts
import { Router as Router7 } from "express";
var cartRouter = Router7();
cartRouter.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.CUSTOMER));
cartRouter.get("/", getCart);
cartRouter.post("/items", addCartItem);
cartRouter.patch("/items/:id", updateCartItem);
cartRouter.delete("/items/:id", removeCartItem);
cartRouter.delete("/", clearCart);
var checkoutRouter = Router7();
checkoutRouter.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.CUSTOMER));
checkoutRouter.post("/", checkoutCart);
var ordersRouter = Router7();
ordersRouter.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.CUSTOMER));
ordersRouter.get("/", listCustomerOrders);
ordersRouter.get("/:id", getCustomerOrderDetail);
ordersRouter.post("/:id/cancel", cancelCustomerOrder);
ordersRouter.post("/:id/reorder", reorderCustomerOrder);

// server/routes/notificationsRoutes.ts
import { Router as Router8 } from "express";

// server/controllers/notificationsController.ts
init_db();
init_env();
async function fetchLiveUnreadCount(userId) {
  const resCount = await queryDb(
    `SELECT COUNT(*) AS unread
     FROM notifications
     WHERE user_id = $1
       AND COALESCE(is_demo, FALSE) = FALSE
       AND is_archived = FALSE
       AND is_read = FALSE`,
    [userId]
  );
  return Number(resCount.rows[0]?.unread || 0);
}
async function streamNotifications(req, res, next) {
  try {
    const userId = req.user.id;
    const isProbe = req.query.check === "1";
    if (envConfig.isServerless || isProbe) {
      const unreadCount2 = await fetchLiveUnreadCount(userId);
      res.status(200).json({
        streamingSupported: !envConfig.isServerless,
        mode: envConfig.isServerless ? "polling" : "sse",
        unreadCount: unreadCount2
      });
      return;
    }
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    const unreadCount = await fetchLiveUnreadCount(userId);
    res.write(`event: ready
data: ${JSON.stringify({ unreadCount })}

`);
    const unsubscribe = subscribeUserNotificationEvents(userId, (notification) => {
      try {
        res.write(`event: notification
data: ${JSON.stringify({ notification })}

`);
      } catch {
      }
    });
    const heartbeat = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}

`);
      } catch {
        clearInterval(heartbeat);
        unsubscribe();
      }
    }, 25e3);
    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  } catch (err) {
    next(err);
  }
}
async function listNotifications(req, res, next) {
  try {
    const userId = req.user.id;
    const role = req.user.role;
    await syncOperationalNotificationReminders({ userId, role, isDemo: false });
    const filter = typeof req.query.filter === "string" ? req.query.filter.toUpperCase() : "ALL";
    const category = typeof req.query.category === "string" ? req.query.category.toUpperCase() : "ALL";
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["user_id = $1", "COALESCE(is_demo, FALSE) = FALSE"];
    const params = [userId];
    if (filter === "UNREAD") {
      conditions.push("is_archived = FALSE AND is_read = FALSE");
    } else if (filter === "READ") {
      conditions.push("is_archived = FALSE AND is_read = TRUE");
    } else if (filter === "ARCHIVED") {
      conditions.push("is_archived = TRUE");
    } else {
      conditions.push("is_archived = FALSE");
    }
    const catSql = getEventTypesForCategorySqlClause(category);
    if (catSql) {
      conditions.push(catSql);
    }
    const whereClause = conditions.join(" AND ");
    const [countRes, unreadCount, listRes, announcementsRes] = await Promise.all([
      queryDb(
        `SELECT COUNT(*) AS total FROM notifications WHERE ${whereClause}`,
        params
      ),
      fetchLiveUnreadCount(userId),
      queryDb(
        `SELECT id, event_type, title, body, link_path, entity_type, entity_id,
                is_read, read_at, is_archived, created_at
         FROM notifications
         WHERE ${whereClause}
         ORDER BY created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
      queryDb(
        `SELECT id, title, body, target_role, target_city, target_area, created_at
         FROM platform_announcements
         WHERE COALESCE(is_demo, FALSE) = FALSE
           AND (target_role = 'ALL' OR target_role = $1)
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY created_at DESC
         LIMIT 5`,
        [role]
      )
    ]);
    const total = Number(countRes.rows[0]?.total || 0);
    res.status(200).json({
      items: listRes.rows.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        category: mapNotificationCategory(r.event_type),
        title: r.title,
        body: r.body,
        linkPath: r.link_path,
        entityType: r.entity_type,
        entityId: r.entity_id,
        isRead: r.is_read,
        readAt: r.read_at,
        isArchived: r.is_archived,
        createdAt: r.created_at
      })),
      unreadCount,
      announcements: announcementsRes.rows.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        targetRole: a.target_role,
        targetCity: a.target_city,
        targetArea: a.target_area,
        createdAt: a.created_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getUnreadNotificationCount(req, res, next) {
  try {
    await syncOperationalNotificationReminders({
      userId: req.user.id,
      role: req.user.role,
      isDemo: false
    });
    const unreadCount = await fetchLiveUnreadCount(req.user.id);
    res.status(200).json({ unreadCount });
  } catch (err) {
    next(err);
  }
}
async function markNotificationRead(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid notification ID.", "INVALID_ID");
    }
    const updated = await queryDb(
      `UPDATE notifications
       SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, is_read, read_at`,
      [id, req.user.id]
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, "Notification not found.", "NOTIFICATION_NOT_FOUND");
    }
    const unreadCount = await fetchLiveUnreadCount(req.user.id);
    res.status(200).json({
      notification: {
        id: updated.rows[0].id,
        isRead: updated.rows[0].is_read,
        readAt: updated.rows[0].read_at
      },
      unreadCount
    });
  } catch (err) {
    next(err);
  }
}
async function markAllNotificationsRead(req, res, next) {
  try {
    const updated = await queryDb(
      `UPDATE notifications
       SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = FALSE AND is_read = FALSE`,
      [req.user.id]
    );
    const unreadCount = await fetchLiveUnreadCount(req.user.id);
    res.status(200).json({ updatedCount: updated.rowCount || 0, unreadCount });
  } catch (err) {
    next(err);
  }
}
async function archiveNotification(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid notification ID.", "INVALID_ID");
    }
    const updated = await queryDb(
      `UPDATE notifications
       SET is_archived = TRUE, is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, is_archived`,
      [id, req.user.id]
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, "Notification not found.", "NOTIFICATION_NOT_FOUND");
    }
    const unreadCount = await fetchLiveUnreadCount(req.user.id);
    res.status(200).json({
      notification: { id: updated.rows[0].id, isArchived: updated.rows[0].is_archived },
      unreadCount
    });
  } catch (err) {
    next(err);
  }
}
async function deleteNotification(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid notification ID.", "INVALID_ID");
    }
    const deleted = await queryDb(
      `DELETE FROM notifications WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = FALSE`,
      [id, req.user.id]
    );
    if ((deleted.rowCount || 0) === 0) {
      throw new ApiError(404, "Notification not found.", "NOTIFICATION_NOT_FOUND");
    }
    const unreadCount = await fetchLiveUnreadCount(req.user.id);
    res.status(200).json({ deleted: true, id, unreadCount });
  } catch (err) {
    next(err);
  }
}
async function getNotificationPreferences(req, res, next) {
  try {
    const prefRes = await queryDb(
      `SELECT order_updates, pickup_reminders, approval_updates, stock_alerts, announcements
       FROM notification_preferences
       WHERE user_id = $1
       LIMIT 1`,
      [req.user.id]
    );
    const row = prefRes.rows[0];
    res.status(200).json({
      preferences: {
        orderUpdates: row?.order_updates ?? true,
        pickupReminders: row?.pickup_reminders ?? true,
        approvalUpdates: row?.approval_updates ?? true,
        stockAlerts: row?.stock_alerts ?? true,
        announcements: row?.announcements ?? true
      }
    });
  } catch (err) {
    next(err);
  }
}
async function updateNotificationPreferences(req, res, next) {
  try {
    const b = req.body || {};
    const orderUpdates = b.orderUpdates !== false;
    const pickupReminders = b.pickupReminders !== false;
    const approvalUpdates = b.approvalUpdates !== false;
    const stockAlerts = b.stockAlerts !== false;
    const announcements = b.announcements !== false;
    await queryDb(
      `INSERT INTO notification_preferences (
         user_id, order_updates, pickup_reminders, approval_updates, stock_alerts, announcements
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE
         SET order_updates = EXCLUDED.order_updates,
             pickup_reminders = EXCLUDED.pickup_reminders,
             approval_updates = EXCLUDED.approval_updates,
             stock_alerts = EXCLUDED.stock_alerts,
             announcements = EXCLUDED.announcements`,
      [req.user.id, orderUpdates, pickupReminders, approvalUpdates, stockAlerts, announcements]
    );
    res.status(200).json({
      preferences: {
        orderUpdates,
        pickupReminders,
        approvalUpdates,
        stockAlerts,
        announcements
      }
    });
  } catch (err) {
    next(err);
  }
}

// server/routes/notificationsRoutes.ts
var router7 = Router8();
router7.use(requireDatabaseConfigured, authenticateRequest);
router7.get("/", listNotifications);
router7.get("/stream", streamNotifications);
router7.get("/unread-count", getUnreadNotificationCount);
router7.get("/preferences", getNotificationPreferences);
router7.put("/preferences", updateNotificationPreferences);
router7.post("/read-all", markAllNotificationsRead);
router7.patch("/:id/read", markNotificationRead);
router7.patch("/:id/archive", archiveNotification);
router7.delete("/:id", deleteNotification);
var notificationsRoutes_default = router7;

// server/routes/businessRoutes.ts
import { Router as Router9 } from "express";

// server/controllers/businessController.ts
init_db();
init_env();

// server/services/documentStorage.ts
init_env();
import fs2 from "fs";
import path2 from "path";
import crypto7 from "crypto";
var PUBLIC_UPLOADS_ROOT = path2.resolve(process.cwd(), "uploads");
var PRIVATE_DOCS_ROOT = path2.resolve(process.cwd(), "private_uploads", "verification_docs");
var PRIVATE_SUPPORT_ROOT = path2.resolve(process.cwd(), "private_uploads", "support_attachments");
var MAX_DOC_BYTES = 5 * 1024 * 1024;
var MAX_FOOD_IMAGE_BYTES = 2 * 1024 * 1024;
var VERCEL_BLOB_API_BASE = "https://blob.vercel-storage.com";
var BLOB_KEY_PREFIX = "blob:";
var ALLOWED_DOC_MIMES = /* @__PURE__ */ new Map([
  ["application/pdf", "pdf"],
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"]
]);
var ALLOWED_IMAGE_MIMES = /* @__PURE__ */ new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"]
]);
function matchesMagicBytes(mimeType, buffer) {
  if (mimeType === "application/pdf") {
    return buffer.subarray(0, 4).toString("ascii") === "%PDF";
  }
  if (mimeType === "image/jpeg") {
    return buffer[0] === 255 && buffer[1] === 216;
  }
  if (mimeType === "image/png") {
    return buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71;
  }
  if (mimeType === "image/webp") {
    return buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
  }
  return false;
}
function sanitizeOriginalFilename(rawName) {
  const base = path2.basename(String(rawName || "verification-document"));
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  return clean || "verification-document";
}
function sanitizeKeySegment(segment) {
  const clean = String(segment || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (!clean || clean.includes("..")) {
    throw new ApiError(400, "Invalid storage path segment.", "INVALID_STORAGE_PATH");
  }
  return clean;
}
function parseValidatedDataUrl(params) {
  const mimePattern = Array.from(params.allowedMimes.keys()).map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const regex = new RegExp(`^data:(${mimePattern});base64,([A-Za-z0-9+/=]+)$`);
  const match = params.dataUrl.match(regex);
  if (!match) {
    throw new ApiError(400, params.formatError.message, params.formatError.code);
  }
  const mimeType = match[1];
  const ext = params.allowedMimes.get(mimeType);
  if (!ext) {
    throw new ApiError(400, params.formatError.message, params.formatError.code);
  }
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length === 0 || buffer.length > params.maxBytes) {
    throw new ApiError(400, params.sizeError.message, params.sizeError.code);
  }
  if (!matchesMagicBytes(mimeType, buffer)) {
    throw new ApiError(400, params.bytesError.message, params.bytesError.code);
  }
  return { mimeType, ext, buffer };
}
function ensurePublicStorageConfiguredError() {
  return new ApiError(
    503,
    "Public image storage is not configured for this serverless deployment. Set PUBLIC_BLOB_READ_WRITE_TOKEN (or BLOB_READ_WRITE_TOKEN) in Vercel environment variables.",
    "STORAGE_NOT_CONFIGURED"
  );
}
function ensurePrivateStorageConfiguredError() {
  return new ApiError(
    503,
    "Private document storage is not configured for this serverless deployment. Set PRIVATE_BLOB_READ_WRITE_TOKEN backed by a Vercel Blob private store.",
    "PRIVATE_STORAGE_NOT_CONFIGURED"
  );
}
function isPublicVercelBlobUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && parsed.hostname.endsWith(".blob.vercel-storage.com") && !parsed.hostname.includes(".private.blob.vercel-storage.com");
  } catch {
    return false;
  }
}
function isPrivateVercelBlobUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && parsed.hostname.endsWith(".private.blob.vercel-storage.com");
  } catch {
    return false;
  }
}
async function putVercelBlob(params) {
  const isPrivate = params.tier === "private";
  const token = isPrivate ? envConfig.privateBlobReadWriteToken : envConfig.publicBlobReadWriteToken;
  if (!token) {
    throw isPrivate ? ensurePrivateStorageConfiguredError() : ensurePublicStorageConfiguredError();
  }
  const encodedPath = params.objectPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": params.mimeType,
    "x-api-version": "7",
    "x-vercel-blob-access": isPrivate ? "private" : "public",
    "x-add-random-suffix": "1",
    "x-cache-control-max-age": String(isPrivate ? 0 : params.cacheControlMaxAge ?? 31536e3)
  };
  const response = await fetch(`${VERCEL_BLOB_API_BASE}/${encodedPath}`, {
    method: "PUT",
    headers,
    body: new Uint8Array(params.buffer)
  });
  if (!response.ok) {
    console.error(`[TAVLO Storage Error] ${params.tier} Blob upload failed with status`, response.status);
    throw new ApiError(502, "Unable to store uploaded file in object storage.", "STORAGE_UPLOAD_FAILED");
  }
  const payload = await response.json();
  const url = payload?.url || "";
  if (isPrivate) {
    if (!isPrivateVercelBlobUrl(url)) {
      await deleteVercelBlob(url, "public").catch(() => void 0);
      console.error("[TAVLO Storage Error] Private upload did not target a *.private.blob.vercel-storage.com store.");
      throw new ApiError(
        502,
        "PRIVATE_BLOB_READ_WRITE_TOKEN must point to a Vercel Blob private store.",
        "INVALID_PRIVATE_STORAGE_TARGET"
      );
    }
    return { url };
  }
  if (!isPublicVercelBlobUrl(url)) {
    throw new ApiError(502, "Public image storage returned an invalid file URL.", "STORAGE_UPLOAD_FAILED");
  }
  return { url };
}
async function deleteVercelBlob(rawUrl, tier) {
  const isPrivate = tier === "private";
  const token = isPrivate ? envConfig.privateBlobReadWriteToken : envConfig.publicBlobReadWriteToken;
  const validUrl = isPrivate ? isPrivateVercelBlobUrl(rawUrl) : isPublicVercelBlobUrl(rawUrl);
  if (!token || !validUrl) {
    return;
  }
  await fetch(`${VERCEL_BLOB_API_BASE}/delete`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-api-version": "7"
    },
    body: JSON.stringify({ urls: [rawUrl] })
  });
}
function writeLocalPrivateFile(params) {
  const safeFolder = sanitizeKeySegment(params.folderId);
  fs2.mkdirSync(params.rootDir, { recursive: true });
  const folderDir = path2.resolve(params.rootDir, safeFolder);
  if (!folderDir.startsWith(params.rootDir + path2.sep)) {
    throw new ApiError(400, "Invalid storage path.", "INVALID_STORAGE_PATH");
  }
  fs2.mkdirSync(folderDir, { recursive: true });
  const fileName = `${crypto7.randomUUID()}.${params.ext}`;
  const storageKey = `${safeFolder}/${fileName}`;
  const targetPath = path2.resolve(params.rootDir, storageKey);
  if (!targetPath.startsWith(folderDir + path2.sep)) {
    throw new ApiError(400, "Invalid storage path.", "INVALID_STORAGE_PATH");
  }
  fs2.writeFileSync(targetPath, params.buffer);
  return storageKey;
}
function resolveLocalPath(rootDir, storageKey, missingCode, missingMessage) {
  if (!storageKey || storageKey.includes("..") || path2.isAbsolute(storageKey)) {
    throw new ApiError(400, "Invalid storage key.", "INVALID_STORAGE_PATH");
  }
  const resolved = path2.resolve(rootDir, storageKey);
  if (!resolved.startsWith(rootDir + path2.sep)) {
    throw new ApiError(400, "Invalid storage path.", "INVALID_STORAGE_PATH");
  }
  if (!fs2.existsSync(resolved)) {
    throw new ApiError(404, missingMessage, missingCode);
  }
  return resolved;
}
async function storePublicFoodImage(params) {
  const parsed = parseValidatedDataUrl({
    dataUrl: params.dataUrl,
    allowedMimes: ALLOWED_IMAGE_MIMES,
    maxBytes: MAX_FOOD_IMAGE_BYTES,
    formatError: {
      message: "Upload must be a valid JPEG, PNG, or WebP image.",
      code: "INVALID_IMAGE_FILE"
    },
    sizeError: {
      message: "Image size must be under 2 MB.",
      code: "IMAGE_TOO_LARGE"
    },
    bytesError: {
      message: "Image content does not match declared file format.",
      code: "INVALID_IMAGE_BYTES"
    }
  });
  const mode = getActivePublicStorageMode();
  const safePrefix = params.prefix ? `${sanitizeKeySegment(params.prefix)}-` : "";
  const filename = `${safePrefix}${crypto7.randomUUID()}.${parsed.ext}`;
  if (mode === "vercel-blob") {
    const uploaded = await putVercelBlob({
      tier: "public",
      objectPath: `food-images/${filename}`,
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      cacheControlMaxAge: 31536e3
    });
    return { imageUrl: uploaded.url };
  }
  if (mode === "unconfigured") {
    throw ensurePublicStorageConfiguredError();
  }
  fs2.mkdirSync(PUBLIC_UPLOADS_ROOT, { recursive: true });
  const targetPath = path2.resolve(PUBLIC_UPLOADS_ROOT, filename);
  if (!targetPath.startsWith(PUBLIC_UPLOADS_ROOT + path2.sep)) {
    throw new ApiError(400, "Invalid upload path.", "INVALID_PATH");
  }
  fs2.writeFileSync(targetPath, parsed.buffer);
  return { imageUrl: `/uploads/${filename}` };
}
async function storePrivateVerificationDocument(params) {
  const parsed = parseValidatedDataUrl({
    dataUrl: params.dataUrl,
    allowedMimes: ALLOWED_DOC_MIMES,
    maxBytes: MAX_DOC_BYTES,
    formatError: {
      message: "Verification document must be a valid PDF, JPEG, PNG, or WebP file.",
      code: "INVALID_DOCUMENT_FORMAT"
    },
    sizeError: {
      message: "Document size must be under 5 MB.",
      code: "DOCUMENT_TOO_LARGE"
    },
    bytesError: {
      message: "Uploaded file signature does not match the declared PDF or image type.",
      code: "INVALID_DOCUMENT_BYTES"
    }
  });
  const mode = getActivePrivateStorageMode();
  let storageKey;
  if (mode === "vercel-blob") {
    const safeBiz = sanitizeKeySegment(params.businessId);
    const uploaded = await putVercelBlob({
      tier: "private",
      objectPath: `verification-docs/${safeBiz}/${crypto7.randomUUID()}.${parsed.ext}`,
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      cacheControlMaxAge: 0
    });
    storageKey = `${BLOB_KEY_PREFIX}${uploaded.url}`;
  } else if (mode === "local") {
    storageKey = writeLocalPrivateFile({
      rootDir: PRIVATE_DOCS_ROOT,
      folderId: params.businessId,
      ext: parsed.ext,
      buffer: parsed.buffer
    });
  } else {
    throw ensurePrivateStorageConfiguredError();
  }
  return {
    storageKey,
    mimeType: parsed.mimeType,
    fileSizeBytes: parsed.buffer.length,
    originalFilename: sanitizeOriginalFilename(params.originalFilename)
  };
}
async function storePrivateSupportAttachment(params) {
  const parsed = parseValidatedDataUrl({
    dataUrl: params.dataUrl,
    allowedMimes: ALLOWED_DOC_MIMES,
    maxBytes: MAX_DOC_BYTES,
    formatError: {
      message: "Support attachment must be a valid PDF, JPEG, PNG, or WebP file.",
      code: "INVALID_ATTACHMENT_FORMAT"
    },
    sizeError: {
      message: "Attachment size must be under 5 MB.",
      code: "ATTACHMENT_TOO_LARGE"
    },
    bytesError: {
      message: "Attachment file signature does not match the declared PDF or image type.",
      code: "INVALID_ATTACHMENT_BYTES"
    }
  });
  const mode = getActivePrivateStorageMode();
  let storageKey;
  if (mode === "vercel-blob") {
    const safeTicket = sanitizeKeySegment(params.ticketId);
    const uploaded = await putVercelBlob({
      tier: "private",
      objectPath: `support-attachments/${safeTicket}/${crypto7.randomUUID()}.${parsed.ext}`,
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      cacheControlMaxAge: 0
    });
    storageKey = `${BLOB_KEY_PREFIX}${uploaded.url}`;
  } else if (mode === "local") {
    storageKey = writeLocalPrivateFile({
      rootDir: PRIVATE_SUPPORT_ROOT,
      folderId: params.ticketId,
      ext: parsed.ext,
      buffer: parsed.buffer
    });
  } else {
    throw ensurePrivateStorageConfiguredError();
  }
  return {
    storageKey,
    mimeType: parsed.mimeType,
    fileSizeBytes: parsed.buffer.length,
    originalFilename: sanitizeOriginalFilename(params.originalFilename || "support-attachment")
  };
}
function resolvePrivateDocumentPath(storageKey) {
  return resolveLocalPath(
    PRIVATE_DOCS_ROOT,
    storageKey,
    "DOCUMENT_FILE_MISSING",
    "Verification document file not found on storage."
  );
}
function resolvePrivateSupportAttachmentPath(storageKey) {
  return resolveLocalPath(
    PRIVATE_SUPPORT_ROOT,
    storageKey,
    "ATTACHMENT_FILE_MISSING",
    "Support attachment file not found on storage."
  );
}
async function sendStoredPrivateFile(res, params) {
  const safeFilename = sanitizeOriginalFilename(params.originalFilename);
  res.setHeader("Content-Type", params.mimeType);
  res.setHeader("Content-Disposition", `inline; filename="${safeFilename}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (params.storageKey.startsWith(BLOB_KEY_PREFIX)) {
    const rawUrl = params.storageKey.slice(BLOB_KEY_PREFIX.length);
    if (!isPrivateVercelBlobUrl(rawUrl)) {
      throw new ApiError(400, "Invalid private storage reference.", "INVALID_STORAGE_PATH");
    }
    if (!envConfig.privateBlobReadWriteToken) {
      throw ensurePrivateStorageConfiguredError();
    }
    const upstream = await fetch(rawUrl, {
      headers: {
        authorization: `Bearer ${envConfig.privateBlobReadWriteToken}`
      },
      cache: "no-store"
    });
    if (upstream.status === 404) {
      throw new ApiError(
        404,
        params.kind === "verification_doc" ? "Verification document file not found on storage." : "Support attachment file not found on storage.",
        params.kind === "verification_doc" ? "DOCUMENT_FILE_MISSING" : "ATTACHMENT_FILE_MISSING"
      );
    }
    if (!upstream.ok) {
      throw new ApiError(502, "Unable to read stored private file right now.", "STORAGE_READ_FAILED");
    }
    const arrayBuffer = await upstream.arrayBuffer();
    res.send(Buffer.from(arrayBuffer));
    return;
  }
  const filePath = params.kind === "verification_doc" ? resolvePrivateDocumentPath(params.storageKey) : resolvePrivateSupportAttachmentPath(params.storageKey);
  res.sendFile(filePath);
}
async function deleteStoredPrivateFile(storageKey, kind) {
  try {
    if (storageKey.startsWith(BLOB_KEY_PREFIX)) {
      const rawUrl = storageKey.slice(BLOB_KEY_PREFIX.length);
      await deleteVercelBlob(rawUrl, "private");
      return;
    }
    const filePath = kind === "verification_doc" ? resolvePrivateDocumentPath(storageKey) : resolvePrivateSupportAttachmentPath(storageKey);
    if (fs2.existsSync(filePath)) {
      fs2.unlinkSync(filePath);
    }
  } catch {
  }
}

// server/controllers/businessController.ts
async function getOwnedBusiness(userId) {
  const res = await queryDb("SELECT * FROM businesses WHERE owner_user_id = $1 LIMIT 1", [userId]);
  if (res.rows.length === 0) {
    throw new ApiError(404, "Business profile not found for this account.", "BUSINESS_NOT_FOUND");
  }
  return res.rows[0];
}
function assertBusinessCanOperate(biz) {
  if (biz.approval_status !== "APPROVED") {
    throw new ApiError(
      403,
      `Your business account is currently ${biz.approval_status}. Admin approval is required before publishing listings.`,
      "BUSINESS_NOT_APPROVED"
    );
  }
  if (biz.is_suspended) {
    throw new ApiError(
      403,
      "Your business account is currently suspended and cannot publish or reactivate listings.",
      "BUSINESS_SUSPENDED"
    );
  }
}
function parseVariantsInput(rawVariants) {
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) return null;
  const parsed = [];
  for (let i = 0; i < Math.min(rawVariants.length, 10); i += 1) {
    const v = rawVariants[i] || {};
    const label = optionalTrimmedString(v.variantLabel, 80);
    const orig = parsePositiveCents(v.originalPrice);
    const surp = parsePositiveCents(v.surplusPrice);
    const qty = Number(v.totalQuantity ?? v.quantity ?? 1);
    const rem = v.remainingQuantity !== void 0 ? Number(v.remainingQuantity) : qty;
    if (!label || !orig || !surp || surp > orig || !Number.isInteger(qty) || qty < 1 || qty > 500) {
      throw new ApiError(
        400,
        `Variant #${i + 1} requires label, valid prices (surplus <= original), and quantity 1\u2013500.`,
        "INVALID_VARIANT"
      );
    }
    if (!Number.isInteger(rem) || rem < 0 || rem > qty) {
      throw new ApiError(
        400,
        `Variant "${label}" remaining quantity must be between 0 and ${qty}.`,
        "INVALID_VARIANT"
      );
    }
    parsed.push({
      id: isValidUuid(v.id) ? v.id : void 0,
      variantLabel: label,
      unitSize: optionalTrimmedString(v.unitSize, 40),
      sku: optionalTrimmedString(v.sku, 60),
      originalPriceCents: orig,
      surplusPriceCents: surp,
      totalQuantity: qty,
      remainingQuantity: rem,
      isDefault: Boolean(v.isDefault) || i === 0
    });
  }
  return parsed;
}
async function getBusinessOverview(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    await expireOverdueReservations();
    const statsRes = await queryDb(
      `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1) AS total_listings,
         (SELECT COUNT(*) FROM food_listings
          WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()
         ) AS active_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'PAUSED') AS paused_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'SOLD_OUT') AS sold_out_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ARCHIVED') AS archived_listings,
         (SELECT COALESCE(SUM(remaining_quantity), 0) FROM food_listings
          WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()
         ) AS remaining_stock,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_pickups,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_orders,
         (SELECT COALESCE(SUM(oi.quantity), 0)
          FROM order_items oi JOIN orders o ON o.id = oi.order_id
          WHERE o.business_id = $1 AND o.status = 'COMPLETED'
         ) AS portions_sold,
         (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders
          WHERE business_id = $1 AND status = 'COMPLETED'
         ) AS completed_revenue_cents,
         (SELECT COUNT(*) FROM business_branches WHERE business_id = $1 AND is_active = TRUE) AS branches_count,
         (SELECT COUNT(*) FROM business_verification_documents WHERE business_id = $1 AND status = 'VERIFIED') AS verified_docs_count`,
      [biz.id]
    );
    const [upcomingRes, recentRes, alertsRes, topListingsRes] = await Promise.all([
      queryDb(
        `SELECT
           o.id,
           o.order_number,
           u.full_name AS customer_name,
           o.status,
           o.subtotal_cents,
           o.pickup_start_at,
           o.pickup_end_at,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
           COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN users u ON u.id = o.customer_user_id
         WHERE o.business_id = $1
           AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           AND o.pickup_end_at > NOW()
         ORDER BY o.pickup_end_at ASC
         LIMIT 6`,
        [biz.id]
      ),
      queryDb(
        `SELECT
           o.id,
           o.order_number,
           u.full_name AS customer_name,
           o.status,
           o.subtotal_cents,
           o.created_at,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
           COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN users u ON u.id = o.customer_user_id
         WHERE o.business_id = $1
         ORDER BY o.created_at DESC
         LIMIT 6`,
        [biz.id]
      ),
      queryDb(
        `SELECT id, title, remaining_quantity, total_quantity, pickup_end_at, surplus_price_cents
         FROM food_listings
         WHERE business_id = $1
           AND status = 'ACTIVE'
           AND remaining_quantity > 0
           AND pickup_end_at > NOW()
           AND (pickup_end_at <= NOW() + INTERVAL '2 hours' OR remaining_quantity <= 3)
         ORDER BY pickup_end_at ASC, remaining_quantity ASC
         LIMIT 8`,
        [biz.id]
      ),
      queryDb(
        `SELECT fl.id, fl.title, fl.category, fl.status, fl.remaining_quantity, fl.total_quantity,
                fl.surplus_price_cents,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.quantity ELSE 0 END), 0) AS units_sold,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.line_total_cents ELSE 0 END), 0) AS revenue_cents
         FROM food_listings fl
         LEFT JOIN order_items oi ON oi.listing_id = fl.id
         LEFT JOIN orders o ON o.id = oi.order_id
         WHERE fl.business_id = $1
         GROUP BY fl.id
         ORDER BY units_sold DESC, fl.created_at DESC
         LIMIT 5`,
        [biz.id]
      )
    ]);
    const s = statsRes.rows[0];
    const nowMs = Date.now();
    const expiringListings = alertsRes.rows.filter((r) => new Date(r.pickup_end_at).getTime() - nowMs <= 2 * 60 * 60 * 1e3).map((r) => ({
      id: r.id,
      title: r.title,
      remainingQuantity: r.remaining_quantity,
      totalQuantity: r.total_quantity,
      pickupEndAt: r.pickup_end_at,
      surplusPriceCents: Number(r.surplus_price_cents)
    }));
    const lowStockListings = alertsRes.rows.filter((r) => r.remaining_quantity <= 3).map((r) => ({
      id: r.id,
      title: r.title,
      remainingQuantity: r.remaining_quantity,
      totalQuantity: r.total_quantity,
      pickupEndAt: r.pickup_end_at,
      surplusPriceCents: Number(r.surplus_price_cents)
    }));
    res.status(200).json({
      business: {
        id: biz.id,
        businessName: biz.display_name || biz.business_name,
        legalName: biz.business_name,
        category: biz.category,
        approvalStatus: biz.approval_status,
        verificationStatus: biz.verification_status,
        rejectionReason: biz.rejection_reason,
        isSuspended: biz.is_suspended,
        suspensionReason: biz.suspension_reason,
        neighborhood: biz.area || biz.neighborhood,
        city: biz.city,
        state: biz.state,
        country: biz.country,
        latitude: biz.pickup_latitude ?? biz.latitude,
        longitude: biz.pickup_longitude ?? biz.longitude
      },
      stats: {
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        pausedListings: Number(s?.paused_listings || 0),
        soldOutListings: Number(s?.sold_out_listings || 0),
        archivedListings: Number(s?.archived_listings || 0),
        remainingStock: Number(s?.remaining_stock || 0),
        totalReservations: Number(s?.total_orders || 0),
        openReservations: Number(s?.open_orders || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        cancelledReservations: Number(s?.cancelled_orders || 0),
        portionsSold: Number(s?.portions_sold || 0),
        completedRevenueCents: Number(s?.completed_revenue_cents || 0),
        branchesCount: Number(s?.branches_count || 0),
        verifiedDocsCount: Number(s?.verified_docs_count || 0),
        expiringSoonCount: expiringListings.length,
        lowStockCount: lowStockListings.length
      },
      alerts: {
        expiringListings,
        lowStockListings
      },
      topListings: topListingsRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        status: r.status,
        remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity,
        surplusPriceCents: Number(r.surplus_price_cents),
        unitsSold: Number(r.units_sold || 0),
        revenueCents: Number(r.revenue_cents || 0)
      })),
      upcomingPickups: upcomingRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        listingTitle: row.item_summary || "Surplus Order",
        customerName: row.customer_name,
        status: row.status,
        quantity: Number(row.total_units || 1),
        totalPriceCents: Number(row.subtotal_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at
      })),
      recentActivity: recentRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        listingTitle: row.item_summary || "Surplus Order",
        customerName: row.customer_name,
        quantity: Number(row.total_units || 1),
        totalPriceCents: Number(row.subtotal_cents),
        status: row.status,
        reservedAt: row.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function getBusinessProfile(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    res.status(200).json({
      business: {
        id: biz.id,
        businessName: biz.business_name,
        displayName: biz.display_name,
        category: biz.category,
        description: biz.description,
        contactPhone: biz.contact_phone,
        fssaiLicenseNumber: biz.fssai_license_number,
        streetAddress: biz.street_address,
        pickupStreetAddress: biz.pickup_street_address || biz.street_address,
        neighborhood: biz.neighborhood,
        area: biz.area || biz.neighborhood,
        city: biz.city,
        district: biz.district,
        state: biz.state,
        country: biz.country,
        landmark: biz.landmark,
        postalCode: biz.postal_code,
        latitude: biz.pickup_latitude ?? biz.latitude,
        longitude: biz.pickup_longitude ?? biz.longitude,
        pickupInstructions: biz.pickup_instructions,
        googlePlaceId: biz.google_place_id,
        verificationStatus: biz.verification_status,
        approvalStatus: biz.approval_status,
        rejectionReason: biz.rejection_reason,
        isSuspended: biz.is_suspended,
        suspensionReason: biz.suspension_reason,
        isDemo: Boolean(biz.is_demo),
        locationVerificationStatus: biz.location_verification_status || "UNVERIFIED",
        geocodeSource: biz.geocode_source || null,
        formattedAddress: biz.formatted_address || null,
        createdAt: biz.created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function updateBusinessProfile(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    const body = req.body || {};
    const businessName = optionalTrimmedString(body.businessName, 160);
    const displayName = optionalTrimmedString(body.displayName, 160);
    const category = optionalTrimmedString(body.category, 80);
    const description = optionalTrimmedString(body.description, 600);
    const contactPhone = optionalTrimmedString(body.contactPhone, 32);
    const fssaiLicenseNumber = optionalTrimmedString(body.fssaiLicenseNumber, 14);
    const streetAddress = optionalTrimmedString(body.streetAddress, 240);
    const pickupStreetAddress = optionalTrimmedString(body.pickupStreetAddress, 240) || streetAddress;
    const area = optionalTrimmedString(body.area || body.neighborhood, 120);
    const neighborhood = area;
    const city = optionalTrimmedString(body.city, 120);
    const district = optionalTrimmedString(body.district, 120);
    const state = optionalTrimmedString(body.state, 120);
    const country = optionalTrimmedString(body.country, 80) || biz.country || "India";
    const landmark = optionalTrimmedString(body.landmark, 160);
    const postalCode = optionalTrimmedString(body.postalCode, 24);
    const pickupInstructions = optionalTrimmedString(body.pickupInstructions, 320);
    const googlePlaceId = optionalTrimmedString(body.googlePlaceId, 120);
    let latitude = biz.latitude;
    let longitude = biz.longitude;
    if (body.latitude !== void 0 && body.latitude !== null && body.latitude !== "") {
      if (!isValidCoordinates(body.latitude, body.longitude)) {
        throw new ApiError(400, "Invalid latitude or longitude coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(body.latitude);
      longitude = Number(body.longitude);
    }
    if (!businessName || businessName.length < 2) {
      throw new ApiError(400, "Business name must be at least 2 characters.", "INVALID_BUSINESS_NAME");
    }
    if (!category || !streetAddress || !neighborhood || !city) {
      throw new ApiError(
        400,
        "Category, street address, area/neighbourhood, and city are required.",
        "INVALID_INPUT"
      );
    }
    if (!isValidFssaiNumber(fssaiLicenseNumber)) {
      throw new ApiError(400, "FSSAI number must be 14 digits when provided.", "INVALID_FSSAI");
    }
    if (fssaiLicenseNumber) {
      const fssaiDup = await queryDb(
        "SELECT id FROM businesses WHERE fssai_license_number = $1 AND id <> $2 LIMIT 1",
        [fssaiLicenseNumber, biz.id]
      );
      if (fssaiDup.rows.length > 0) {
        throw new ApiError(409, "This FSSAI registration number is already in use.", "FSSAI_EXISTS");
      }
    }
    const updated = await queryDb(
      `UPDATE businesses
       SET business_name = $1,
           display_name = $2,
           category = $3,
           description = $4,
           contact_phone = $5,
           fssai_license_number = $6,
           street_address = $7,
           pickup_street_address = $8,
           neighborhood = $9,
           area = $10,
           city = $11,
           district = $12,
           state = $13,
           country = $14,
           landmark = $15,
           postal_code = $16,
           latitude = $17,
           longitude = $18,
           pickup_latitude = $17,
           pickup_longitude = $18,
           pickup_instructions = $19,
           google_place_id = $20
       WHERE id = $21
       RETURNING id, business_name, display_name, category, description, contact_phone,
                 fssai_license_number, street_address, pickup_street_address, neighborhood, area,
                 city, district, state, country, landmark, postal_code, latitude, longitude,
                 pickup_instructions, google_place_id, approval_status, is_suspended`,
      [
        businessName,
        displayName,
        category,
        description,
        contactPhone,
        fssaiLicenseNumber,
        streetAddress,
        pickupStreetAddress,
        neighborhood,
        area,
        city,
        district,
        state,
        country,
        landmark,
        postalCode,
        latitude,
        longitude,
        pickupInstructions,
        googlePlaceId,
        biz.id
      ]
    );
    const row = updated.rows[0];
    res.status(200).json({
      business: {
        id: row.id,
        businessName: row.business_name,
        displayName: row.display_name,
        category: row.category,
        description: row.description,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address,
        pickupStreetAddress: row.pickup_street_address,
        neighborhood: row.neighborhood,
        area: row.area,
        city: row.city,
        district: row.district,
        state: row.state,
        country: row.country,
        landmark: row.landmark,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
        pickupInstructions: row.pickup_instructions,
        googlePlaceId: row.google_place_id,
        approvalStatus: row.approval_status,
        isSuspended: row.is_suspended
      }
    });
  } catch (err) {
    next(err);
  }
}
async function confirmBusinessPickupPin(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    const body = req.body || {};
    if (!isValidCoordinates(body.latitude, body.longitude)) {
      throw new ApiError(400, "Valid latitude and longitude coordinates are required to confirm pin.", "INVALID_COORDINATES");
    }
    const lat = Number(Number(body.latitude).toFixed(6));
    const lng = Number(Number(body.longitude).toFixed(6));
    const pickupStreetAddress = optionalTrimmedString(body.pickupStreetAddress, 240) || biz.pickup_street_address || biz.street_address;
    const formattedAddress = optionalTrimmedString(body.formattedAddress, 280) || pickupStreetAddress;
    const landmark = optionalTrimmedString(body.landmark, 160) ?? biz.landmark;
    const googlePlaceId = optionalTrimmedString(body.googlePlaceId, 120) ?? biz.google_place_id;
    const updated = await withTransaction(async (client) => {
      const updBiz = await client.query(
        `UPDATE businesses
         SET latitude = $1,
             longitude = $2,
             pickup_latitude = $1,
             pickup_longitude = $2,
             pickup_street_address = $3,
             formatted_address = $4,
             landmark = $5,
             google_place_id = $6,
             location_verification_status = 'OWNER_PIN_CONFIRMED',
             geocode_source = 'OWNER_CONFIRMED_PIN'
         WHERE id = $7
         RETURNING id, latitude, longitude, pickup_latitude, pickup_longitude,
                   pickup_street_address, formatted_address, landmark, google_place_id,
                   location_verification_status, geocode_source`,
        [lat, lng, pickupStreetAddress, formattedAddress, landmark, googlePlaceId, biz.id]
      );
      await client.query(
        `UPDATE business_directory_entries
         SET latitude = $1,
             longitude = $2,
             formatted_address = COALESCE($3, formatted_address),
             place_id = COALESCE($4, place_id),
             location_verification_status = 'OWNER_PIN_CONFIRMED',
             geocode_source = 'OWNER_CONFIRMED_PIN'
         WHERE claimed_business_id = $5`,
        [lat, lng, formattedAddress, googlePlaceId, biz.id]
      );
      return updBiz.rows[0];
    });
    res.status(200).json({
      business: {
        id: updated.id,
        latitude: Number(updated.pickup_latitude ?? updated.latitude),
        longitude: Number(updated.pickup_longitude ?? updated.longitude),
        pickupStreetAddress: updated.pickup_street_address,
        formattedAddress: updated.formatted_address,
        landmark: updated.landmark,
        googlePlaceId: updated.google_place_id,
        locationVerificationStatus: updated.location_verification_status,
        geocodeSource: updated.geocode_source
      }
    });
  } catch (err) {
    next(err);
  }
}
async function listBusinessListings(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;
    const conditions = ["fl.business_id = $1"];
    const params = [biz.id];
    if (["ACTIVE", "DRAFT", "PAUSED", "SOLD_OUT", "ARCHIVED", "MODERATED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`fl.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(fl.title ILIKE $${idx} OR fl.category ILIKE $${idx} OR COALESCE(fl.sku, '') ILIKE $${idx} OR fl.description ILIKE $${idx})`
      );
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total FROM food_listings fl WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const listParams = [...params, limit, offset];
    const rowsRes = await queryDb(
      `SELECT
         fl.*,
         bb.branch_name,
         (SELECT COUNT(DISTINCT o.id)
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          WHERE oi.listing_id = fl.id
            AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
         ) AS open_order_count
       FROM food_listings fl
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE ${whereClause}
       ORDER BY fl.created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );
    const listingIds = rowsRes.rows.map((r) => r.id);
    const variantsMap = /* @__PURE__ */ new Map();
    if (listingIds.length > 0) {
      const varRes = await queryDb(
        `SELECT id, listing_id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents,
                total_quantity, remaining_quantity, is_default
         FROM product_variants
         WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
         ORDER BY is_default DESC, created_at ASC`,
        [listingIds]
      );
      for (const v of varRes.rows) {
        const arr = variantsMap.get(v.listing_id) || [];
        arr.push({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          sku: v.sku,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default
        });
        variantsMap.set(v.listing_id, arr);
      }
    }
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        branchId: row.branch_id,
        branchName: row.branch_name,
        sku: row.sku,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        isFeatured: row.is_featured,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        moderationNote: row.moderation_note,
        activeReservations: Number(row.open_order_count || 0),
        variants: variantsMap.get(row.id) || [],
        createdAt: row.created_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getBusinessListingDetail(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    await expireOverdueReservations();
    const rowRes = await queryDb(`SELECT * FROM food_listings WHERE id = $1 AND business_id = $2 LIMIT 1`, [
      listingId,
      biz.id
    ]);
    if (rowRes.rows.length === 0) {
      throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
    }
    const row = rowRes.rows[0];
    const [varRes, recentRes] = await Promise.all([
      queryDb(
        `SELECT id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents,
                total_quantity, remaining_quantity, is_default
         FROM product_variants
         WHERE listing_id = $1 AND is_active = TRUE
         ORDER BY is_default DESC, created_at ASC`,
        [row.id]
      ),
      queryDb(
        `SELECT o.id, o.order_number, u.full_name AS customer_name,
                oi.quantity, oi.line_total_cents AS total_price_cents,
                o.status, o.created_at AS reserved_at
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN users u ON u.id = o.customer_user_id
         WHERE oi.listing_id = $1 AND o.business_id = $2
         ORDER BY o.created_at DESC
         LIMIT 15`,
        [listingId, biz.id]
      )
    ]);
    res.status(200).json({
      listing: {
        id: row.id,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        branchId: row.branch_id,
        sku: row.sku,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        isFeatured: row.is_featured,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        moderationNote: row.moderation_note,
        variants: varRes.rows.map((v) => ({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          sku: v.sku,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default
        })),
        createdAt: row.created_at
      },
      reservations: recentRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        customerName: r.customer_name,
        quantity: r.quantity,
        totalPriceCents: Number(r.total_price_cents),
        status: r.status,
        reservedAt: r.reserved_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function createBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    const body = req.body || {};
    const requestedStatus = typeof body.status === "string" && body.status.toUpperCase() === "DRAFT" ? "DRAFT" : "ACTIVE";
    if (requestedStatus === "ACTIVE") {
      assertBusinessCanOperate(biz);
    }
    const title = optionalTrimmedString(body.title, 160);
    let category = optionalTrimmedString(body.category, 80);
    const categoryId = isValidUuid(body.categoryId) ? body.categoryId : null;
    const subcategoryId = isValidUuid(body.subcategoryId) ? body.subcategoryId : null;
    const branchId = isValidUuid(body.branchId) ? body.branchId : null;
    const sku = optionalTrimmedString(body.sku, 60);
    const unitOfMeasure = optionalTrimmedString(body.unitOfMeasure, 30) || "parcel";
    const unitSize = optionalTrimmedString(body.unitSize, 40);
    const dietaryLabels = sanitizeDietaryLabels(body.dietaryLabels);
    const storageInstructions = optionalTrimmedString(body.storageInstructions, 300);
    const isFeatured = Boolean(body.isFeatured);
    const description = optionalTrimmedString(body.description, 1e3);
    const ingredients = optionalTrimmedString(body.ingredients, 600);
    const allergens = optionalTrimmedString(body.allergens, 300) || "None declared";
    const handlingNotes = optionalTrimmedString(body.handlingNotes, 400);
    const imageUrl = optionalTrimmedString(body.imageUrl, 500);
    const variants = parseVariantsInput(body.variants);
    let originalPriceCents = parsePositiveCents(body.originalPrice);
    let surplusPriceCents = parsePositiveCents(body.surplusPrice);
    let totalQuantity = Number(body.totalQuantity);
    if (variants) {
      const defVar = variants.find((v) => v.isDefault) || variants[0];
      originalPriceCents = defVar.originalPriceCents;
      surplusPriceCents = defVar.surplusPriceCents;
      totalQuantity = variants.reduce((sum, v) => sum + v.totalQuantity, 0);
    }
    const pickupStartAt = body.pickupStartAt;
    const pickupEndAt = body.pickupEndAt;
    const preparedAt = body.preparedAt || null;
    const useByAt = body.useByAt || null;
    if (!title || title.length < 2) {
      throw new ApiError(400, "Food title must be at least 2 characters.", "INVALID_TITLE");
    }
    if (categoryId && !category) {
      const cRes = await queryDb("SELECT name FROM categories WHERE id = $1 LIMIT 1", [
        categoryId
      ]);
      if (cRes.rows[0]) category = cRes.rows[0].name;
    }
    if (!category || !description) {
      throw new ApiError(400, "Category and description are required.", "INVALID_INPUT");
    }
    if (!originalPriceCents || !surplusPriceCents || surplusPriceCents > originalPriceCents) {
      throw new ApiError(
        400,
        "Surplus price must be greater than zero and not exceed the original price.",
        "INVALID_PRICE"
      );
    }
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 500) {
      throw new ApiError(400, "Total quantity must be between 1 and 500.", "INVALID_QUANTITY");
    }
    if (!isValidIsoDate(pickupStartAt) || !isValidIsoDate(pickupEndAt)) {
      throw new ApiError(400, "Valid pickup start and end times are required.", "INVALID_PICKUP_WINDOW");
    }
    const startMs = Date.parse(pickupStartAt);
    const endMs = Date.parse(pickupEndAt);
    if (endMs <= startMs || endMs <= Date.now()) {
      throw new ApiError(
        400,
        "Pickup end time must be after pickup start time and in the future.",
        "INVALID_PICKUP_WINDOW"
      );
    }
    if (preparedAt !== null && !isValidIsoDate(preparedAt)) {
      throw new ApiError(400, "Prepared time must be a valid timestamp.", "INVALID_PREPARED_TIME");
    }
    if (useByAt !== null && !isValidIsoDate(useByAt)) {
      throw new ApiError(400, "Use-by time must be a valid timestamp.", "INVALID_USE_BY_TIME");
    }
    if (preparedAt && Date.parse(preparedAt) > endMs) {
      throw new ApiError(400, "Prepared time cannot be after pickup end time.", "INVALID_PREPARED_TIME");
    }
    if (useByAt && Date.parse(useByAt) < startMs) {
      throw new ApiError(400, "Use-by time cannot be before pickup start time.", "INVALID_USE_BY_TIME");
    }
    if (preparedAt && useByAt && Date.parse(useByAt) < Date.parse(preparedAt)) {
      throw new ApiError(400, "Use-by time cannot be earlier than prepared time.", "INVALID_USE_BY_TIME");
    }
    if (!isValidImageUrl(imageUrl)) {
      throw new ApiError(400, "Image URL must use http(s), /src/assets/, or /uploads/.", "INVALID_IMAGE_URL");
    }
    if (branchId) {
      const brCheck = await queryDb(
        `SELECT id FROM business_branches WHERE id = $1 AND business_id = $2 LIMIT 1`,
        [branchId, biz.id]
      );
      if (brCheck.rows.length === 0) {
        throw new ApiError(400, "Selected branch does not belong to your business.", "INVALID_BRANCH");
      }
    }
    const created = await withTransaction(async (client) => {
      let resolvedCategoryId = categoryId;
      if (!resolvedCategoryId) {
        const catMatch = await client.query(
          `SELECT id FROM categories WHERE LOWER(name) = LOWER($1) LIMIT 1`,
          [category]
        );
        resolvedCategoryId = catMatch.rows[0]?.id || null;
      }
      const insertRes = await client.query(
        `INSERT INTO food_listings (
           business_id, title, category, category_id, subcategory_id, branch_id, sku,
           unit_of_measure, unit_size, dietary_labels, storage_instructions, is_featured,
           description, ingredients, allergens, handling_notes,
           prepared_at, use_by_at, image_url, original_price_cents, surplus_price_cents,
           total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, status
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13, $14, $15, $16,
           $17, $18, $19, $20::bigint, $21::bigint,
           $22, $22, $23, $24, $25
         )
         RETURNING id, status, created_at`,
        [
          biz.id,
          title,
          category,
          resolvedCategoryId,
          subcategoryId,
          branchId,
          sku,
          unitOfMeasure,
          unitSize,
          dietaryLabels,
          storageInstructions,
          isFeatured,
          description,
          ingredients,
          allergens,
          handlingNotes,
          preparedAt ? new Date(preparedAt).toISOString() : null,
          useByAt ? new Date(useByAt).toISOString() : null,
          imageUrl,
          originalPriceCents.toString(),
          surplusPriceCents.toString(),
          totalQuantity,
          new Date(startMs).toISOString(),
          new Date(endMs).toISOString(),
          requestedStatus
        ]
      );
      const newId = insertRes.rows[0].id;
      if (variants) {
        for (const v of variants) {
          await client.query(
            `INSERT INTO product_variants (
               listing_id, variant_label, unit_size, sku,
               original_price_cents, surplus_price_cents,
               total_quantity, remaining_quantity, is_default
             )
             VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, $7, $8, $9)`,
            [
              newId,
              v.variantLabel,
              v.unitSize,
              v.sku,
              v.originalPriceCents.toString(),
              v.surplusPriceCents.toString(),
              v.totalQuantity,
              v.remainingQuantity,
              v.isDefault
            ]
          );
        }
      }
      return insertRes.rows[0];
    });
    if (created.status === "ACTIVE") {
      invalidateBrowseFiltersCache();
      void notifyFollowersOfNewListing({
        businessId: biz.id,
        businessName: biz.display_name || biz.business_name,
        listingId: created.id,
        listingTitle: title,
        surplusPriceCents,
        isDemo: Boolean(biz.is_demo)
      });
    }
    res.status(201).json({
      listing: {
        id: created.id,
        title,
        status: created.status,
        createdAt: created.created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function updateBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const body = req.body || {};
    const updated = await withTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT id, business_id, total_quantity, remaining_quantity, status, pickup_start_at,
                pickup_end_at, prepared_at, use_by_at, category_id, subcategory_id, branch_id
         FROM food_listings WHERE id = $1 FOR UPDATE`,
        [listingId]
      );
      if (existingRes.rows.length === 0) {
        throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
      }
      const current = existingRes.rows[0];
      if (current.business_id !== biz.id) {
        throw new ApiError(403, "You can only update your own listings.", "FORBIDDEN");
      }
      if (current.status === "MODERATED") {
        throw new ApiError(403, "Moderated listings cannot be edited or reactivated.", "LISTING_MODERATED");
      }
      const title = optionalTrimmedString(body.title, 160);
      const category = optionalTrimmedString(body.category, 80);
      const categoryId = body.categoryId !== void 0 ? isValidUuid(body.categoryId) ? body.categoryId : null : current.category_id;
      const subcategoryId = body.subcategoryId !== void 0 ? isValidUuid(body.subcategoryId) ? body.subcategoryId : null : current.subcategory_id;
      const branchId = body.branchId !== void 0 ? isValidUuid(body.branchId) ? body.branchId : null : current.branch_id;
      const sku = optionalTrimmedString(body.sku, 60);
      const unitOfMeasure = optionalTrimmedString(body.unitOfMeasure, 30) || "parcel";
      const unitSize = optionalTrimmedString(body.unitSize, 40);
      const dietaryLabels = sanitizeDietaryLabels(body.dietaryLabels);
      const storageInstructions = optionalTrimmedString(body.storageInstructions, 300);
      const isFeatured = Boolean(body.isFeatured);
      const description = optionalTrimmedString(body.description, 1e3);
      const ingredients = optionalTrimmedString(body.ingredients, 600);
      const allergens = optionalTrimmedString(body.allergens, 300) || "None declared";
      const handlingNotes = optionalTrimmedString(body.handlingNotes, 400);
      const imageUrl = optionalTrimmedString(body.imageUrl, 500);
      const variants = parseVariantsInput(body.variants);
      let originalPriceCents = parsePositiveCents(body.originalPrice);
      let surplusPriceCents = parsePositiveCents(body.surplusPrice);
      let nextRemaining = Number(body.remainingQuantity);
      if (variants) {
        const defVar = variants.find((v) => v.isDefault) || variants[0];
        originalPriceCents = defVar.originalPriceCents;
        surplusPriceCents = defVar.surplusPriceCents;
        nextRemaining = variants.reduce((sum, v) => sum + v.remainingQuantity, 0);
      }
      const pickupStartAt = body.pickupStartAt || current.pickup_start_at;
      const pickupEndAt = body.pickupEndAt || current.pickup_end_at;
      const preparedAt = body.preparedAt !== void 0 ? body.preparedAt || null : current.prepared_at;
      const useByAt = body.useByAt !== void 0 ? body.useByAt || null : current.use_by_at;
      const republish = Boolean(body.republish);
      if (!title || !category || !description) {
        throw new ApiError(400, "Title, category, and description are required.", "INVALID_INPUT");
      }
      if (!originalPriceCents || !surplusPriceCents || surplusPriceCents > originalPriceCents) {
        throw new ApiError(400, "Invalid original or surplus price.", "INVALID_PRICE");
      }
      if (!Number.isInteger(nextRemaining) || nextRemaining < 0 || nextRemaining > 500) {
        throw new ApiError(400, "Remaining quantity must be between 0 and 500.", "INVALID_QUANTITY");
      }
      if (!isValidIsoDate(pickupStartAt) || !isValidIsoDate(pickupEndAt)) {
        throw new ApiError(400, "Invalid pickup window.", "INVALID_PICKUP_WINDOW");
      }
      const startMs = Date.parse(pickupStartAt);
      const endMs = Date.parse(pickupEndAt);
      if (endMs <= startMs) {
        throw new ApiError(400, "Pickup end must be after pickup start.", "INVALID_PICKUP_WINDOW");
      }
      if (preparedAt !== null && !isValidIsoDate(preparedAt)) {
        throw new ApiError(400, "Prepared time must be a valid timestamp.", "INVALID_PREPARED_TIME");
      }
      if (useByAt !== null && !isValidIsoDate(useByAt)) {
        throw new ApiError(400, "Use-by time must be a valid timestamp.", "INVALID_USE_BY_TIME");
      }
      if (preparedAt && Date.parse(preparedAt) > endMs) {
        throw new ApiError(400, "Prepared time cannot be after pickup end time.", "INVALID_PREPARED_TIME");
      }
      if (useByAt && Date.parse(useByAt) < startMs) {
        throw new ApiError(400, "Use-by time cannot be before pickup start time.", "INVALID_USE_BY_TIME");
      }
      if (preparedAt && useByAt && Date.parse(useByAt) < Date.parse(preparedAt)) {
        throw new ApiError(400, "Use-by time cannot be earlier than prepared time.", "INVALID_USE_BY_TIME");
      }
      if (!isValidImageUrl(imageUrl)) {
        throw new ApiError(400, "Invalid image URL.", "INVALID_IMAGE_URL");
      }
      const reservedSoFar = Math.max(0, current.total_quantity - current.remaining_quantity);
      const nextTotal = Math.max(current.total_quantity, reservedSoFar + nextRemaining);
      const saveAsDraft = typeof body.status === "string" && body.status.toUpperCase() === "DRAFT";
      let nextStatus = current.status;
      if (saveAsDraft && current.status === "DRAFT") {
        nextStatus = "DRAFT";
      } else if (current.status !== "ARCHIVED" && current.status !== "PAUSED" && current.status !== "DRAFT" || republish) {
        if (republish && endMs <= Date.now()) {
          throw new ApiError(
            400,
            "Pickup end time must be in the future before republishing this listing.",
            "INVALID_PICKUP_WINDOW"
          );
        }
        if (nextRemaining === 0) {
          nextStatus = "SOLD_OUT";
        } else {
          assertBusinessCanOperate(biz);
          nextStatus = "ACTIVE";
        }
      }
      await client.query(
        `UPDATE food_listings
         SET title = $1,
             category = $2,
             category_id = $3,
             subcategory_id = $4,
             branch_id = $5,
             sku = $6,
             unit_of_measure = $7,
             unit_size = $8,
             dietary_labels = $9,
             storage_instructions = $10,
             is_featured = $11,
             description = $12,
             ingredients = $13,
             allergens = $14,
             handling_notes = $15,
             prepared_at = $16,
             use_by_at = $17,
             image_url = $18,
             original_price_cents = $19::bigint,
             surplus_price_cents = $20::bigint,
             total_quantity = $21,
             remaining_quantity = $22,
             pickup_start_at = $23,
             pickup_end_at = $24,
             status = $25
         WHERE id = $26`,
        [
          title,
          category,
          categoryId,
          subcategoryId,
          branchId,
          sku,
          unitOfMeasure,
          unitSize,
          dietaryLabels,
          storageInstructions,
          isFeatured,
          description,
          ingredients,
          allergens,
          handlingNotes,
          preparedAt ? new Date(preparedAt).toISOString() : null,
          useByAt ? new Date(useByAt).toISOString() : null,
          imageUrl,
          originalPriceCents.toString(),
          surplusPriceCents.toString(),
          nextTotal,
          nextRemaining,
          new Date(startMs).toISOString(),
          new Date(endMs).toISOString(),
          nextStatus,
          listingId
        ]
      );
      if (body.variants !== void 0) {
        await client.query(`UPDATE product_variants SET is_active = FALSE WHERE listing_id = $1`, [
          listingId
        ]);
        if (variants) {
          for (const v of variants) {
            if (v.id) {
              await client.query(
                `UPDATE product_variants
                 SET variant_label = $1, unit_size = $2, sku = $3,
                     original_price_cents = $4::bigint, surplus_price_cents = $5::bigint,
                     total_quantity = $6, remaining_quantity = $7, is_default = $8, is_active = TRUE
                 WHERE id = $9 AND listing_id = $10`,
                [
                  v.variantLabel,
                  v.unitSize,
                  v.sku,
                  v.originalPriceCents.toString(),
                  v.surplusPriceCents.toString(),
                  v.totalQuantity,
                  v.remainingQuantity,
                  v.isDefault,
                  v.id,
                  listingId
                ]
              );
            } else {
              await client.query(
                `INSERT INTO product_variants (
                   listing_id, variant_label, unit_size, sku,
                   original_price_cents, surplus_price_cents,
                   total_quantity, remaining_quantity, is_default, is_active
                 )
                 VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, $7, $8, $9, TRUE)`,
                [
                  listingId,
                  v.variantLabel,
                  v.unitSize,
                  v.sku,
                  v.originalPriceCents.toString(),
                  v.surplusPriceCents.toString(),
                  v.totalQuantity,
                  v.remainingQuantity,
                  v.isDefault
                ]
              );
            }
          }
        }
      }
      return {
        id: listingId,
        status: nextStatus,
        remainingQuantity: nextRemaining,
        publishedNow: current.status === "DRAFT" && nextStatus === "ACTIVE",
        title,
        surplusPriceCents
      };
    });
    invalidateBrowseFiltersCache();
    if (updated.publishedNow) {
      void notifyFollowersOfNewListing({
        businessId: biz.id,
        businessName: biz.display_name || biz.business_name,
        listingId: updated.id,
        listingTitle: updated.title,
        surplusPriceCents: updated.surplusPriceCents,
        isDemo: Boolean(biz.is_demo)
      });
    }
    res.status(200).json({
      listing: {
        id: updated.id,
        status: updated.status,
        remainingQuantity: updated.remainingQuantity
      }
    });
  } catch (err) {
    next(err);
  }
}
async function archiveBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const resUpdate = await queryDb(
      `UPDATE food_listings
       SET status = 'ARCHIVED'
       WHERE id = $1
         AND business_id = $2
         AND status <> 'MODERATED'
       RETURNING id, status`,
      [listingId, biz.id]
    );
    if (resUpdate.rows.length === 0) {
      throw new ApiError(404, "Listing not found, unauthorized, or already moderated.", "LISTING_NOT_FOUND");
    }
    res.status(200).json({ listing: resUpdate.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function uploadBusinessFoodImage(req, res, next) {
  try {
    await getOwnedBusiness(req.user.id);
    const body = req.body || {};
    const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
    const { imageUrl } = await storePublicFoodImage({ dataUrl });
    res.status(201).json({ imageUrl });
  } catch (err) {
    next(err);
  }
}
async function listBusinessReservations(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["r.business_id = $1"];
    const params = [biz.id];
    if (["RESERVED", "COMPLETED", "CANCELLED", "EXPIRED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR u.full_name ILIKE $${idx})`);
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN users u ON u.id = r.customer_user_id
       WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const listRes = await queryDb(
      `SELECT
         r.id,
         r.order_id,
         r.listing_id,
         fl.title AS listing_title,
         u.full_name AS customer_name,
         r.quantity,
         r.total_price_cents,
         r.status,
         r.reserved_at,
         r.completed_at,
         fl.pickup_start_at,
         fl.pickup_end_at
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN users u ON u.id = r.customer_user_id
       WHERE ${whereClause}
       ORDER BY r.reserved_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: listRes.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        listingId: row.listing_id,
        listingTitle: row.listing_title,
        customerName: row.customer_name,
        quantity: row.quantity,
        totalPriceCents: Number(row.total_price_cents),
        status: row.status,
        reservedAt: row.reserved_at,
        completedAt: row.completed_at,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function verifyPickupCode(req, res, next) {
  try {
    const userId = req.user.id;
    const biz = await getOwnedBusiness(userId);
    const rawCode = typeof req.body?.pickupCode === "string" ? req.body.pickupCode : "";
    const normalizedCode = normalizePickupCode(rawCode);
    if (!isNonEmptyString(normalizedCode, 32)) {
      throw new ApiError(400, "Please enter a valid pickup code.", "INVALID_CODE_INPUT");
    }
    if (!hasPersistentPickupCodeSecret()) {
      throw new ApiError(
        503,
        "PICKUP_CODE_SECRET must be configured in server environment secrets before pickup codes can be verified.",
        "PICKUP_SECRET_NOT_CONFIGURED"
      );
    }
    const codeHash = hashPickupCode(biz.id, normalizedCode);
    let customerNotify = null;
    const verification = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const orderRes = await client.query(
        `SELECT
           o.id, o.order_number, o.customer_user_id, cu.full_name AS customer_name,
           o.status, o.subtotal_cents, o.pickup_end_at,
           o.pickup_code_consumed_at, o.pickup_code_invalidated_at,
           (SELECT string_agg(oi.title_snapshot || ' x' || oi.quantity::text, ', ' ORDER BY oi.created_at)
            FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
           COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN users cu ON cu.id = o.customer_user_id
         WHERE o.business_id = $1 AND o.pickup_code_hash = $2
         FOR UPDATE OF o`,
        [biz.id, codeHash]
      );
      if (orderRes.rows.length > 0) {
        const ord = orderRes.rows[0];
        if (ord.pickup_code_consumed_at !== null || ord.status === "COMPLETED") {
          await client.query(
            `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome)
             VALUES ($1, $2, $3, 'ALREADY_USED')`,
            [biz.id, ord.id, userId]
          );
          return {
            verified: false,
            statusCode: 409,
            outcome: "ALREADY_USED",
            message: `Pickup code for ${ord.order_number} has already been redeemed.`
          };
        }
        if (ord.pickup_code_invalidated_at !== null || ord.status === "CANCELLED" || ord.status === "REJECTED") {
          await client.query(
            `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome)
             VALUES ($1, $2, $3, 'CANCELLED')`,
            [biz.id, ord.id, userId]
          );
          return {
            verified: false,
            statusCode: 409,
            outcome: "CANCELLED",
            message: `Order ${ord.order_number} was cancelled or rejected.`
          };
        }
        if (ord.status === "EXPIRED" || new Date(ord.pickup_end_at).getTime() <= Date.now()) {
          await client.query(
            `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome)
             VALUES ($1, $2, $3, 'EXPIRED')`,
            [biz.id, ord.id, userId]
          );
          return {
            verified: false,
            statusCode: 410,
            outcome: "EXPIRED",
            message: `Pickup window for ${ord.order_number} has expired.`
          };
        }
        const nowRes2 = await client.query(
          `UPDATE orders
           SET status = 'COMPLETED',
               payment_status = 'COLLECTED',
               completed_at = NOW(),
               confirmed_at = COALESCE(confirmed_at, NOW()),
               ready_at = COALESCE(ready_at, NOW()),
               pickup_code_consumed_at = NOW(),
               pickup_verified_by_user_id = $1
           WHERE id = $2 AND business_id = $3
             AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           RETURNING completed_at`,
          [userId, ord.id, biz.id]
        );
        if (nowRes2.rows.length === 0) {
          throw new ApiError(409, "Order state changed concurrently.", "VERIFICATION_CONFLICT");
        }
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
           VALUES ($1, $2, 'COMPLETED', $3, 'BUSINESS', 'Verified counter pickup code and collected Pay at Pickup')`,
          [ord.id, ord.status, userId]
        );
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome)
           VALUES ($1, $2, $3, 'VERIFIED')`,
          [biz.id, ord.id, userId]
        );
        const ptsResult = await creditPointsForCompletedOrder(client, {
          orderId: ord.id,
          orderNumber: ord.order_number,
          customerUserId: ord.customer_user_id,
          subtotalCents: Number(ord.subtotal_cents),
          isDemo: Boolean(biz.is_demo)
        });
        customerNotify = {
          customerUserId: ord.customer_user_id,
          orderId: ord.id,
          orderNumber: ord.order_number,
          pointsAwarded: ptsResult.pointsAwarded,
          referralBonusAwarded: ptsResult.referralBonusAwarded,
          referrerUserId: ptsResult.referrerUserId,
          referralBonusAmount: ptsResult.referralBonusAwarded
        };
        return {
          verified: true,
          statusCode: 200,
          outcome: "VERIFIED",
          pointsAwarded: ptsResult.pointsAwarded + ptsResult.referralBonusAwarded,
          message: `Pickup verified for order ${ord.order_number} and marked complete.`,
          reservation: {
            id: ord.id,
            orderId: ord.id,
            orderNumber: ord.order_number,
            listingTitle: ord.item_summary || "Surplus Order",
            customerName: ord.customer_name,
            quantity: Number(ord.total_units || 1),
            totalPriceCents: Number(ord.subtotal_cents),
            completedAt: nowRes2.rows[0].completed_at
          }
        };
      }
      const codeRes = await client.query(
        `SELECT
           pc.id AS code_id,
           pc.reservation_id,
           r.order_id,
           r.customer_user_id,
           pc.expires_at,
           pc.consumed_at,
           pc.invalidated_at,
           r.status AS reservation_status,
           r.quantity,
           r.total_price_cents,
           fl.title AS listing_title,
           u.full_name AS customer_name
         FROM pickup_codes pc
         JOIN reservations r ON r.id = pc.reservation_id AND r.business_id = pc.business_id
         JOIN food_listings fl ON fl.id = r.listing_id
         JOIN users u ON u.id = r.customer_user_id
         WHERE pc.business_id = $1
           AND pc.code_hash = $2
         FOR UPDATE OF pc, r`,
        [biz.id, codeHash]
      );
      if (codeRes.rows.length === 0) {
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, reservation_id, attempted_by_user_id, outcome)
           VALUES ($1, NULL, $2, 'INVALID_CODE')`,
          [biz.id, userId]
        );
        return {
          verified: false,
          statusCode: 404,
          outcome: "INVALID_CODE",
          message: "No matching order or reservation found for this pickup code at your business."
        };
      }
      const match = codeRes.rows[0];
      if (match.consumed_at !== null || match.reservation_status === "COMPLETED") {
        await client.query(
          "UPDATE pickup_codes SET failed_attempts = failed_attempts + 1 WHERE id = $1",
          [match.code_id]
        );
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, reservation_id, order_id, attempted_by_user_id, outcome)
           VALUES ($1, $2, $3, $4, 'ALREADY_USED')`,
          [biz.id, match.reservation_id, match.order_id, userId]
        );
        return {
          verified: false,
          statusCode: 409,
          outcome: "ALREADY_USED",
          message: "This pickup code has already been redeemed."
        };
      }
      if (match.invalidated_at !== null || match.reservation_status === "CANCELLED") {
        await client.query(
          "UPDATE pickup_codes SET failed_attempts = failed_attempts + 1 WHERE id = $1",
          [match.code_id]
        );
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, reservation_id, order_id, attempted_by_user_id, outcome)
           VALUES ($1, $2, $3, $4, 'CANCELLED')`,
          [biz.id, match.reservation_id, match.order_id, userId]
        );
        return {
          verified: false,
          statusCode: 409,
          outcome: "CANCELLED",
          message: "This order was cancelled and its pickup code is no longer valid."
        };
      }
      if (match.reservation_status === "EXPIRED" || new Date(match.expires_at).getTime() <= Date.now()) {
        await client.query(
          "UPDATE pickup_codes SET failed_attempts = failed_attempts + 1 WHERE id = $1",
          [match.code_id]
        );
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, reservation_id, order_id, attempted_by_user_id, outcome)
           VALUES ($1, $2, $3, $4, 'EXPIRED')`,
          [biz.id, match.reservation_id, match.order_id, userId]
        );
        return {
          verified: false,
          statusCode: 410,
          outcome: "EXPIRED",
          message: "This pickup window has expired."
        };
      }
      const nowRes = await client.query(
        `UPDATE reservations
         SET status = 'COMPLETED',
             completed_at = NOW()
         WHERE id = $1
           AND business_id = $2
           AND status = 'RESERVED'
         RETURNING completed_at`,
        [match.reservation_id, biz.id]
      );
      if (nowRes.rows.length === 0) {
        throw new ApiError(409, "Reservation state changed concurrently.", "VERIFICATION_CONFLICT");
      }
      await client.query(
        `UPDATE pickup_codes
         SET consumed_at = NOW(),
             verified_by_user_id = $1
         WHERE id = $2
           AND consumed_at IS NULL
           AND invalidated_at IS NULL`,
        [userId, match.code_id]
      );
      let orderNumber = "";
      let ptsAwardedFallback = 0;
      let refBonusFallback = 0;
      let referrerFallback = null;
      if (match.order_id) {
        const ordUpd = await client.query(
          `UPDATE orders
           SET status = 'COMPLETED',
               payment_status = 'COLLECTED',
               completed_at = NOW(),
               confirmed_at = COALESCE(confirmed_at, NOW()),
               ready_at = COALESCE(ready_at, NOW()),
               pickup_code_consumed_at = NOW(),
               pickup_verified_by_user_id = $1
           WHERE id = $2 AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')
           RETURNING order_number`,
          [userId, match.order_id]
        );
        orderNumber = ordUpd.rows[0]?.order_number || "";
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
           VALUES ($1, 'PLACED', 'COMPLETED', $2, 'BUSINESS', 'Verified counter pickup code')`,
          [match.order_id, userId]
        );
        if (ordUpd.rows.length > 0) {
          const ptsResult = await creditPointsForCompletedOrder(client, {
            orderId: match.order_id,
            orderNumber: orderNumber || match.reservation_id.slice(0, 8),
            customerUserId: match.customer_user_id,
            subtotalCents: Number(match.total_price_cents),
            isDemo: Boolean(biz.is_demo)
          });
          ptsAwardedFallback = ptsResult.pointsAwarded;
          refBonusFallback = ptsResult.referralBonusAwarded;
          referrerFallback = ptsResult.referrerUserId;
        }
        customerNotify = {
          customerUserId: match.customer_user_id,
          orderId: match.order_id,
          orderNumber: orderNumber || match.reservation_id.slice(0, 8),
          pointsAwarded: ptsAwardedFallback,
          referralBonusAwarded: refBonusFallback,
          referrerUserId: referrerFallback,
          referralBonusAmount: refBonusFallback
        };
      }
      await client.query(
        `INSERT INTO pickup_verification_logs (business_id, reservation_id, order_id, attempted_by_user_id, outcome)
         VALUES ($1, $2, $3, $4, 'VERIFIED')`,
        [biz.id, match.reservation_id, match.order_id, userId]
      );
      return {
        verified: true,
        statusCode: 200,
        outcome: "VERIFIED",
        pointsAwarded: ptsAwardedFallback + refBonusFallback,
        message: "Pickup verified and reservation marked complete.",
        reservation: {
          id: match.reservation_id,
          orderId: match.order_id,
          orderNumber,
          listingTitle: match.listing_title,
          customerName: match.customer_name,
          quantity: match.quantity,
          totalPriceCents: Number(match.total_price_cents),
          completedAt: nowRes.rows[0].completed_at
        }
      };
    });
    if (customerNotify) {
      const n = customerNotify;
      const notifCalls = [
        dispatchNotification({
          userId: n.customerUserId,
          role: "CUSTOMER",
          eventType: "PICKUP_COMPLETED",
          title: `Pickup completed (${n.orderNumber})`,
          body: `Thank you for picking up your order at ${biz.display_name || biz.business_name} and rescuing surplus food!`,
          linkPath: `/customer/orders/${n.orderId}`,
          entityType: "order",
          entityId: n.orderId,
          dedupKey: `pickup_done_${n.orderId}`,
          preferenceCategory: "orderUpdates"
        })
      ];
      if (n.pointsAwarded > 0) {
        notifCalls.push(
          dispatchNotification({
            userId: n.customerUserId,
            role: "CUSTOMER",
            eventType: "POINTS_EARNED",
            title: `+${n.pointsAwarded + n.referralBonusAwarded} TAVLO Points earned`,
            body: `You earned ${n.pointsAwarded} points from order ${n.orderNumber}${n.referralBonusAwarded > 0 ? ` plus +${n.referralBonusAwarded} referral welcome bonus` : ""}.`,
            linkPath: "/customer/points",
            entityType: "order",
            entityId: n.orderId,
            dedupKey: `points_order_${n.orderId}`,
            preferenceCategory: "orderUpdates"
          })
        );
      }
      if (n.referrerUserId && n.referralBonusAmount > 0) {
        notifCalls.push(
          dispatchNotification({
            userId: n.referrerUserId,
            role: "CUSTOMER",
            eventType: "REFERRAL_BONUS_EARNED",
            title: `+${n.referralBonusAmount} TAVLO Referral Bonus`,
            body: `A friend you invited completed their first pickup! Your referral points have been credited.`,
            linkPath: "/customer/points",
            entityType: "order",
            entityId: n.orderId,
            dedupKey: `points_ref_${n.referrerUserId}_${n.orderId}`,
            preferenceCategory: "orderUpdates"
          })
        );
      }
      await Promise.all(notifCalls);
    }
    res.status(verification.statusCode).json(verification);
  } catch (err) {
    next(err);
  }
}
async function listBusinessPickupLogs(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    const outcomeParam = typeof req.query.outcome === "string" ? req.query.outcome.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["pvl.business_id = $1"];
    const params = [biz.id];
    if (["VERIFIED", "INVALID_CODE", "ALREADY_USED", "EXPIRED", "CANCELLED"].includes(outcomeParam)) {
      params.push(outcomeParam);
      conditions.push(`pvl.outcome = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(COALESCE(fl.title, '') ILIKE $${idx} OR COALESCE(cu.full_name, ocu.full_name, '') ILIKE $${idx} OR COALESCE(o.order_number, pvl.reservation_id::text, '') ILIKE $${idx})`
      );
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM pickup_verification_logs pvl
       LEFT JOIN reservations r ON r.id = pvl.reservation_id
       LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN users cu ON cu.id = r.customer_user_id
       LEFT JOIN orders o ON o.id = pvl.order_id
       LEFT JOIN users ocu ON ocu.id = o.customer_user_id
       WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         pvl.id,
         pvl.reservation_id,
         pvl.order_id,
         o.order_number,
         pvl.outcome,
         pvl.created_at,
         COALESCE(
           fl.title,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = pvl.order_id)
         ) AS listing_title,
         COALESCE(cu.full_name, ocu.full_name) AS customer_name,
         COALESCE(
           r.quantity,
           (SELECT SUM(oi.quantity)::int FROM order_items oi WHERE oi.order_id = pvl.order_id)
         ) AS quantity
       FROM pickup_verification_logs pvl
       LEFT JOIN reservations r ON r.id = pvl.reservation_id
       LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN users cu ON cu.id = r.customer_user_id
       LEFT JOIN orders o ON o.id = pvl.order_id
       LEFT JOIN users ocu ON ocu.id = o.customer_user_id
       WHERE ${whereClause}
       ORDER BY pvl.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        reservationId: row.reservation_id,
        orderId: row.order_id,
        orderNumber: row.order_number,
        outcome: row.outcome,
        createdAt: row.created_at,
        listingTitle: row.listing_title,
        customerName: row.customer_name,
        quantity: row.quantity
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getBusinessAnalytics(req, res, next) {
  try {
    const biz = await getOwnedBusiness(req.user.id);
    await expireOverdueReservations();
    const summaryRes = await queryDb(
      `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1) AS total_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'PAUSED') AS paused_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'SOLD_OUT') AS sold_out_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ARCHIVED') AS archived_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'MODERATED') AS moderated_listings,
         (SELECT COALESCE(SUM(total_quantity), 0) FROM food_listings WHERE business_id = $1) AS published_portions,
         (SELECT COALESCE(SUM(remaining_quantity), 0) FROM food_listings WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS remaining_portions,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_count,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_count,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_count,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'EXPIRED') AS expired_count,
         (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.business_id = $1 AND o.status = 'COMPLETED') AS completed_portions,
         (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_revenue_cents,
         (SELECT COALESCE(SUM(savings_cents), 0) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS customer_savings_cents`,
      [biz.id]
    );
    const dailyRes = await queryDb(
      `SELECT
         d::date::text AS day,
         COUNT(o.id) AS reservations_count,
         COUNT(o.id) FILTER (WHERE o.status = 'COMPLETED') AS completed_count,
         COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN o.subtotal_cents ELSE 0 END), 0) AS revenue_cents
       FROM generate_series((CURRENT_DATE - INTERVAL '13 days')::date, CURRENT_DATE, INTERVAL '1 day') AS d
       LEFT JOIN orders o
         ON o.business_id = $1
        AND o.created_at >= d
        AND o.created_at < d + INTERVAL '1 day'
       GROUP BY d
       ORDER BY d ASC`,
      [biz.id]
    );
    const topListingsRes = await queryDb(
      `SELECT
         fl.id,
         fl.title,
         fl.category,
         fl.status,
         fl.total_quantity,
         fl.remaining_quantity,
         COUNT(DISTINCT oi.order_id) AS reservation_count,
         COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.quantity ELSE 0 END), 0) AS completed_portions,
         COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.line_total_cents ELSE 0 END), 0) AS revenue_cents
       FROM food_listings fl
       LEFT JOIN order_items oi ON oi.listing_id = fl.id
       LEFT JOIN orders o ON o.id = oi.order_id
       WHERE fl.business_id = $1
       GROUP BY fl.id
       ORDER BY revenue_cents DESC, reservation_count DESC, fl.created_at DESC
       LIMIT 6`,
      [biz.id]
    );
    const s = summaryRes.rows[0];
    const publishedPortions = Number(s?.published_portions || 0);
    const completedPortions = Number(s?.completed_portions || 0);
    const totalReservations = Number(s?.total_orders || 0);
    const cancelledCount = Number(s?.cancelled_count || 0);
    res.status(200).json({
      summary: {
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        pausedListings: Number(s?.paused_listings || 0),
        soldOutListings: Number(s?.sold_out_listings || 0),
        archivedListings: Number(s?.archived_listings || 0),
        moderatedListings: Number(s?.moderated_listings || 0),
        publishedPortions,
        remainingPortions: Number(s?.remaining_portions || 0),
        completedPortions,
        sellThroughPct: publishedPortions > 0 ? Math.round(completedPortions / publishedPortions * 100) : 0,
        totalReservations,
        reservedCount: Number(s?.open_count || 0),
        completedCount: Number(s?.completed_count || 0),
        cancelledCount,
        expiredCount: Number(s?.expired_count || 0),
        cancellationRatePct: totalReservations > 0 ? Math.round(cancelledCount / totalReservations * 100) : 0,
        completedRevenueCents: Number(s?.completed_revenue_cents || 0),
        customerSavingsCents: Number(s?.customer_savings_cents || 0)
      },
      dailySeries: dailyRes.rows.map((row) => ({
        day: row.day,
        reservationsCount: Number(row.reservations_count || 0),
        completedCount: Number(row.completed_count || 0),
        revenueCents: Number(row.revenue_cents || 0)
      })),
      topListings: topListingsRes.rows.map((row) => ({
        id: row.id,
        title: row.title,
        category: row.category,
        status: row.status,
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        reservationCount: Number(row.reservation_count || 0),
        completedPortions: Number(row.completed_portions || 0),
        revenueCents: Number(row.revenue_cents || 0)
      }))
    });
  } catch (err) {
    next(err);
  }
}

// server/controllers/businessOpsController.ts
init_db();
async function getOwnedBiz(userId) {
  const res = await queryDb(
    `SELECT id, owner_user_id, business_name, display_name, approval_status, is_suspended
     FROM businesses WHERE owner_user_id = $1 LIMIT 1`,
    [userId]
  );
  if (res.rows.length === 0) {
    throw new ApiError(404, "Business profile not found for this account.", "BUSINESS_NOT_FOUND");
  }
  return res.rows[0];
}
function assertCanOperate(biz) {
  if (biz.approval_status !== "APPROVED") {
    throw new ApiError(
      403,
      `Your business account is currently ${biz.approval_status}. Admin approval is required.`,
      "BUSINESS_NOT_APPROVED"
    );
  }
  if (biz.is_suspended) {
    throw new ApiError(403, "Your business account is currently suspended.", "BUSINESS_SUSPENDED");
  }
}
async function listBusinessBranches(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const resRows = await queryDb(
      `SELECT * FROM business_branches WHERE business_id = $1 ORDER BY is_primary DESC, created_at ASC`,
      [biz.id]
    );
    res.status(200).json({
      items: resRows.rows.map((r) => ({
        id: r.id,
        branchName: r.branch_name,
        contactPhone: r.contact_phone,
        streetAddress: r.street_address,
        area: r.area,
        city: r.city,
        district: r.district,
        state: r.state,
        country: r.country,
        postalCode: r.postal_code,
        landmark: r.landmark,
        latitude: r.latitude,
        longitude: r.longitude,
        operatingHours: r.operating_hours,
        pickupInstructions: r.pickup_instructions,
        googlePlaceId: r.google_place_id,
        isPrimary: r.is_primary,
        isActive: r.is_active,
        createdAt: r.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function createBusinessBranch(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const b = req.body || {};
    const branchName = optionalTrimmedString(b.branchName, 140);
    const contactPhone = optionalTrimmedString(b.contactPhone, 32);
    const streetAddress = optionalTrimmedString(b.streetAddress, 240);
    const area = optionalTrimmedString(b.area, 120);
    const city = optionalTrimmedString(b.city, 120);
    const district = optionalTrimmedString(b.district, 120);
    const state = optionalTrimmedString(b.state, 120);
    const country = optionalTrimmedString(b.country, 80) || "India";
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    const landmark = optionalTrimmedString(b.landmark, 160);
    const operatingHours = optionalTrimmedString(b.operatingHours, 160);
    const pickupInstructions = optionalTrimmedString(b.pickupInstructions, 300);
    const googlePlaceId = optionalTrimmedString(b.googlePlaceId, 120);
    const isPrimary = Boolean(b.isPrimary);
    if (!branchName || !streetAddress || !area || !city) {
      throw new ApiError(400, "Branch name, street address, area, and city are required.", "INVALID_BRANCH");
    }
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, "Invalid latitude or longitude coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const branch = await withTransaction(async (client) => {
      if (isPrimary) {
        await client.query(`UPDATE business_branches SET is_primary = FALSE WHERE business_id = $1`, [
          biz.id
        ]);
      }
      const inserted = await client.query(
        `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city,
           district, state, country, postal_code, landmark, latitude, longitude,
           operating_hours, pickup_instructions, google_place_id, is_primary
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING id`,
        [
          biz.id,
          branchName,
          contactPhone,
          streetAddress,
          area,
          city,
          district,
          state,
          country,
          postalCode,
          landmark,
          latitude,
          longitude,
          operatingHours,
          pickupInstructions,
          googlePlaceId,
          isPrimary
        ]
      );
      return { id: inserted.rows[0].id, branchName };
    });
    res.status(201).json({ branch });
  } catch (err) {
    next(err);
  }
}
async function updateBusinessBranch(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const branchId = req.params.id;
    if (!isValidUuid(branchId)) {
      throw new ApiError(400, "Invalid branch ID.", "INVALID_ID");
    }
    const b = req.body || {};
    const branchName = optionalTrimmedString(b.branchName, 140);
    const contactPhone = optionalTrimmedString(b.contactPhone, 32);
    const streetAddress = optionalTrimmedString(b.streetAddress, 240);
    const area = optionalTrimmedString(b.area, 120);
    const city = optionalTrimmedString(b.city, 120);
    const district = optionalTrimmedString(b.district, 120);
    const state = optionalTrimmedString(b.state, 120);
    const country = optionalTrimmedString(b.country, 80) || "India";
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    const landmark = optionalTrimmedString(b.landmark, 160);
    const operatingHours = optionalTrimmedString(b.operatingHours, 160);
    const pickupInstructions = optionalTrimmedString(b.pickupInstructions, 300);
    const googlePlaceId = optionalTrimmedString(b.googlePlaceId, 120);
    const isPrimary = Boolean(b.isPrimary);
    const isActive = b.isActive !== false;
    if (!branchName || !streetAddress || !area || !city) {
      throw new ApiError(400, "Branch name, street address, area, and city are required.", "INVALID_BRANCH");
    }
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, "Invalid coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    await withTransaction(async (client) => {
      if (isPrimary) {
        await client.query(`UPDATE business_branches SET is_primary = FALSE WHERE business_id = $1`, [
          biz.id
        ]);
      }
      const updated = await client.query(
        `UPDATE business_branches
         SET branch_name = $1, contact_phone = $2, street_address = $3, area = $4, city = $5,
             district = $6, state = $7, country = $8, postal_code = $9, landmark = $10,
             latitude = $11, longitude = $12, operating_hours = $13, pickup_instructions = $14,
             google_place_id = $15, is_primary = $16, is_active = $17
         WHERE id = $18 AND business_id = $19`,
        [
          branchName,
          contactPhone,
          streetAddress,
          area,
          city,
          district,
          state,
          country,
          postalCode,
          landmark,
          latitude,
          longitude,
          operatingHours,
          pickupInstructions,
          googlePlaceId,
          isPrimary,
          isActive,
          branchId,
          biz.id
        ]
      );
      if ((updated.rowCount || 0) === 0) {
        throw new ApiError(404, "Branch not found.", "BRANCH_NOT_FOUND");
      }
    });
    res.status(200).json({ updated: true, id: branchId });
  } catch (err) {
    next(err);
  }
}
async function deleteBusinessBranch(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const branchId = req.params.id;
    if (!isValidUuid(branchId)) {
      throw new ApiError(400, "Invalid branch ID.", "INVALID_ID");
    }
    const del = await queryDb(`DELETE FROM business_branches WHERE id = $1 AND business_id = $2`, [
      branchId,
      biz.id
    ]);
    if ((del.rowCount || 0) === 0) {
      throw new ApiError(404, "Branch not found.", "BRANCH_NOT_FOUND");
    }
    res.status(200).json({ deleted: true, id: branchId });
  } catch (err) {
    next(err);
  }
}
async function listBusinessVerificationDocs(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const docsRes = await queryDb(
      `SELECT id, document_type, document_number, original_filename, mime_type,
              file_size_bytes, status, review_notes, reviewed_at, expires_at, created_at
       FROM business_verification_documents
       WHERE business_id = $1
       ORDER BY created_at DESC`,
      [biz.id]
    );
    res.status(200).json({
      items: docsRes.rows.map((d) => ({
        id: d.id,
        documentType: d.document_type,
        documentNumber: d.document_number,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        status: d.status,
        reviewNotes: d.review_notes,
        reviewedAt: d.reviewed_at,
        expiresAt: d.expires_at,
        createdAt: d.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function uploadBusinessVerificationDoc(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const body = req.body || {};
    const docType = typeof body.documentType === "string" ? body.documentType.trim().toUpperCase() : "";
    const documentNumber = optionalTrimmedString(body.documentNumber, 120);
    const originalFilename = optionalTrimmedString(body.originalFilename, 140) || "document";
    const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
    const expiresAt = body.expiresAt ? String(body.expiresAt) : null;
    if (!isValidDocType(docType)) {
      throw new ApiError(400, "Please choose a valid verification document type.", "INVALID_DOC_TYPE");
    }
    if (expiresAt && !isValidIsoDate(expiresAt)) {
      throw new ApiError(400, "Invalid document expiry date.", "INVALID_EXPIRY_DATE");
    }
    if (!dataUrl) {
      throw new ApiError(400, "Please attach a PDF, JPEG, PNG, or WebP document file.", "MISSING_FILE");
    }
    const stored = await storePrivateVerificationDocument({
      businessId: biz.id,
      dataUrl,
      originalFilename
    });
    const inserted = await withTransaction(async (client) => {
      const resInsert = await client.query(
        `INSERT INTO business_verification_documents (
           business_id, document_type, document_number, storage_key,
           original_filename, mime_type, file_size_bytes, status, expires_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'UPLOADED', $8)
         RETURNING id, status, created_at`,
        [
          biz.id,
          docType,
          documentNumber,
          stored.storageKey,
          stored.originalFilename,
          stored.mimeType,
          stored.fileSizeBytes,
          expiresAt ? new Date(expiresAt).toISOString() : null
        ]
      );
      await client.query(
        `UPDATE businesses
         SET verification_status = CASE
           WHEN verification_status = 'VERIFIED' THEN 'VERIFIED'
           ELSE 'DOCUMENTS_SUBMITTED'
         END
         WHERE id = $1`,
        [biz.id]
      );
      return resInsert.rows[0];
    });
    await dispatchAdminNotifications({
      eventType: "DOC_UPLOADED",
      title: `Verification doc submitted by ${biz.display_name || biz.business_name}`,
      body: `${docType.replace(/_/g, " ")} was uploaded for administrative verification.`,
      linkPath: "/admin/businesses",
      entityType: "business",
      entityId: biz.id,
      dedupKey: `admin_doc_${inserted.id}`,
      preferenceCategory: "approvalUpdates"
    });
    res.status(201).json({
      document: {
        id: inserted.id,
        documentType: docType,
        documentNumber,
        originalFilename: stored.originalFilename,
        mimeType: stored.mimeType,
        fileSizeBytes: stored.fileSizeBytes,
        status: inserted.status,
        createdAt: inserted.created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function streamBusinessVerificationDoc(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const docId = req.params.id;
    if (!isValidUuid(docId)) {
      throw new ApiError(400, "Invalid document ID.", "INVALID_ID");
    }
    const docRes = await queryDb(
      `SELECT business_id, storage_key, original_filename, mime_type
       FROM business_verification_documents
       WHERE id = $1
       LIMIT 1`,
      [docId]
    );
    if (docRes.rows.length === 0) {
      throw new ApiError(404, "Verification document not found.", "DOC_NOT_FOUND");
    }
    const doc = docRes.rows[0];
    if (doc.business_id !== biz.id) {
      throw new ApiError(403, "You do not have permission to view this private document.", "FORBIDDEN");
    }
    await sendStoredPrivateFile(res, {
      storageKey: doc.storage_key,
      mimeType: doc.mime_type,
      originalFilename: doc.original_filename,
      kind: "verification_doc"
    });
  } catch (err) {
    next(err);
  }
}
async function deleteBusinessVerificationDoc(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const docId = req.params.id;
    if (!isValidUuid(docId)) {
      throw new ApiError(400, "Invalid document ID.", "INVALID_ID");
    }
    const docRes = await queryDb(
      `SELECT id, storage_key, status
       FROM business_verification_documents
       WHERE id = $1 AND business_id = $2
       LIMIT 1`,
      [docId, biz.id]
    );
    if (docRes.rows.length === 0) {
      throw new ApiError(404, "Verification document not found.", "DOC_NOT_FOUND");
    }
    const doc = docRes.rows[0];
    if (doc.status === "VERIFIED") {
      throw new ApiError(409, "Verified documents cannot be deleted.", "CANNOT_DELETE_VERIFIED_DOC");
    }
    await queryDb(`DELETE FROM business_verification_documents WHERE id = $1 AND business_id = $2`, [
      docId,
      biz.id
    ]);
    await deleteStoredPrivateFile(doc.storage_key, "verification_doc");
    res.status(200).json({ deleted: true, id: docId });
  } catch (err) {
    next(err);
  }
}
async function pauseBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const upd = await queryDb(
      `UPDATE food_listings
       SET status = 'PAUSED'
       WHERE id = $1 AND business_id = $2 AND status IN ('ACTIVE', 'SOLD_OUT')
       RETURNING id, status`,
      [listingId, biz.id]
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, "Active listing not found or cannot be paused.", "LISTING_NOT_FOUND");
    }
    res.status(200).json({ listing: upd.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function unpauseBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    assertCanOperate(biz);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const upd = await queryDb(
      `UPDATE food_listings
       SET status = CASE WHEN remaining_quantity > 0 THEN 'ACTIVE' ELSE 'SOLD_OUT' END
       WHERE id = $1 AND business_id = $2 AND status = 'PAUSED'
       RETURNING id, status, remaining_quantity`,
      [listingId, biz.id]
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, "Paused listing not found.", "LISTING_NOT_FOUND");
    }
    res.status(200).json({
      listing: {
        id: upd.rows[0].id,
        status: upd.rows[0].status,
        remainingQuantity: upd.rows[0].remaining_quantity
      }
    });
  } catch (err) {
    next(err);
  }
}
async function adjustBusinessListingStock(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const deltaRaw = req.body?.delta !== void 0 ? Number(req.body.delta) : null;
    const explicitQtyRaw = req.body?.remainingQuantity !== void 0 ? Number(req.body.remainingQuantity) : null;
    if ((deltaRaw === null || !Number.isInteger(deltaRaw)) && (explicitQtyRaw === null || !Number.isInteger(explicitQtyRaw))) {
      throw new ApiError(400, "Provide an integer delta or remainingQuantity.", "INVALID_QUANTITY");
    }
    const updated = await withTransaction(async (client) => {
      const existing = await client.query(
        `SELECT id, business_id, total_quantity, remaining_quantity, status, pickup_end_at
         FROM food_listings WHERE id = $1 FOR UPDATE`,
        [listingId]
      );
      if (existing.rows.length === 0) {
        throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
      }
      const cur = existing.rows[0];
      if (cur.business_id !== biz.id) {
        throw new ApiError(403, "Forbidden.", "FORBIDDEN");
      }
      if (cur.status === "MODERATED" || cur.status === "ARCHIVED") {
        throw new ApiError(409, `Cannot adjust stock on a ${cur.status.toLowerCase()} listing.`, "INVALID_STATUS");
      }
      const nextRemaining = Math.max(
        0,
        Math.min(
          500,
          explicitQtyRaw !== null ? explicitQtyRaw : cur.remaining_quantity + (deltaRaw || 0)
        )
      );
      const reservedSoFar = Math.max(0, cur.total_quantity - cur.remaining_quantity);
      const nextTotal = Math.max(cur.total_quantity, reservedSoFar + nextRemaining);
      let nextStatus = cur.status;
      if (cur.status !== "PAUSED") {
        if (nextRemaining === 0) {
          nextStatus = "SOLD_OUT";
        } else if (new Date(cur.pickup_end_at).getTime() > Date.now()) {
          assertCanOperate(biz);
          nextStatus = "ACTIVE";
        }
      }
      await client.query(
        `UPDATE food_listings
         SET remaining_quantity = $1, total_quantity = $2, status = $3
         WHERE id = $4`,
        [nextRemaining, nextTotal, nextStatus, cur.id]
      );
      return {
        id: cur.id,
        remainingQuantity: nextRemaining,
        totalQuantity: nextTotal,
        status: nextStatus
      };
    });
    res.status(200).json({ listing: updated });
  } catch (err) {
    next(err);
  }
}
async function duplicateBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    assertCanOperate(biz);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const cloned = await withTransaction(async (client) => {
      const srcRes = await client.query(`SELECT * FROM food_listings WHERE id = $1 AND business_id = $2 LIMIT 1`, [
        listingId,
        biz.id
      ]);
      if (srcRes.rows.length === 0) {
        throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
      }
      const s = srcRes.rows[0];
      const startAt = new Date(Date.now() + 15 * 60 * 1e3).toISOString();
      const endAt = new Date(Date.now() + 4 * 60 * 60 * 1e3).toISOString();
      const ins = await client.query(
        `INSERT INTO food_listings (
           business_id, title, category, category_id, subcategory_id, branch_id, sku,
           unit_of_measure, unit_size, dietary_labels, storage_instructions,
           description, ingredients, allergens, handling_notes, image_url,
           original_price_cents, surplus_price_cents, total_quantity, remaining_quantity,
           pickup_start_at, pickup_end_at, status
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11,
           $12, $13, $14, $15, $16,
           $17::bigint, $18::bigint, $19, $19,
           $20, $21, 'ACTIVE'
         )
         RETURNING id, title, status`,
        [
          biz.id,
          `${s.title} (Copy)`.slice(0, 160),
          s.category,
          s.category_id,
          s.subcategory_id,
          s.branch_id,
          s.sku ? `${s.sku}-COPY`.slice(0, 60) : null,
          s.unit_of_measure,
          s.unit_size,
          s.dietary_labels || [],
          s.storage_instructions,
          s.description,
          s.ingredients,
          s.allergens,
          s.handling_notes,
          s.image_url,
          s.original_price_cents,
          s.surplus_price_cents,
          s.total_quantity,
          startAt,
          endAt
        ]
      );
      const newListingId = ins.rows[0].id;
      const vars = await client.query(`SELECT * FROM product_variants WHERE listing_id = $1 AND is_active = TRUE`, [listingId]);
      for (const v of vars.rows) {
        await client.query(
          `INSERT INTO product_variants (
             listing_id, variant_label, unit_size, sku,
             original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default
           )
           VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, $7, $7, $8)`,
          [
            newListingId,
            v.variant_label,
            v.unit_size,
            v.sku,
            v.original_price_cents,
            v.surplus_price_cents,
            v.total_quantity,
            v.is_default
          ]
        );
      }
      return ins.rows[0];
    });
    res.status(201).json({ listing: cloned });
  } catch (err) {
    next(err);
  }
}
function escapeCsvCell(value) {
  const str = value === null || value === void 0 ? "" : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
function parseCsvText(csvText) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    const next = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}
async function exportBusinessListingsCsv(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const rowsRes = await queryDb(
      `SELECT title, category, sku, unit_of_measure, unit_size,
              original_price_cents, surplus_price_cents, total_quantity, remaining_quantity,
              status, dietary_labels, allergens, pickup_start_at, pickup_end_at, description
       FROM food_listings
       WHERE business_id = $1
       ORDER BY created_at DESC`,
      [biz.id]
    );
    const header = [
      "title",
      "category",
      "sku",
      "unitOfMeasure",
      "unitSize",
      "originalPrice",
      "surplusPrice",
      "totalQuantity",
      "remainingQuantity",
      "status",
      "dietaryLabels",
      "allergens",
      "pickupStartAt",
      "pickupEndAt",
      "description"
    ];
    const lines = [header.join(",")];
    for (const r of rowsRes.rows) {
      lines.push(
        [
          r.title,
          r.category,
          r.sku || "",
          r.unit_of_measure,
          r.unit_size || "",
          (Number(r.original_price_cents) / 100).toFixed(2),
          (Number(r.surplus_price_cents) / 100).toFixed(2),
          r.total_quantity,
          r.remaining_quantity,
          r.status,
          (r.dietary_labels || []).join("|"),
          r.allergens,
          r.pickup_start_at,
          r.pickup_end_at,
          r.description
        ].map(escapeCsvCell).join(",")
      );
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="tavlo-catalog.csv"');
    res.status(200).send(lines.join("\n"));
  } catch (err) {
    next(err);
  }
}
async function validateCsvRows(csvText) {
  const matrix = parseCsvText(csvText);
  if (matrix.length < 2) {
    throw new ApiError(400, "CSV must include a header row and at least one product row.", "EMPTY_CSV");
  }
  if (matrix.length > 101) {
    throw new ApiError(400, "Bulk import supports up to 100 products per batch.", "CSV_TOO_LARGE");
  }
  const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ""));
  const catRes = await queryDb(
    `SELECT id, name, slug FROM categories WHERE is_active = TRUE`
  );
  const catLookup = /* @__PURE__ */ new Map();
  for (const c of catRes.rows) {
    catLookup.set(c.name.toLowerCase(), { id: c.id, name: c.name });
    catLookup.set(c.slug.toLowerCase(), { id: c.id, name: c.name });
  }
  const pickCell = (cells, aliases) => {
    for (const alias of aliases) {
      const idx = headers.indexOf(alias);
      if (idx !== -1 && cells[idx] !== void 0) {
        return cells[idx].trim();
      }
    }
    return "";
  };
  const defaultStart = new Date(Date.now() + 15 * 60 * 1e3).toISOString();
  const defaultEnd = new Date(Date.now() + 4 * 60 * 60 * 1e3).toISOString();
  const parsedRows = [];
  for (let rIdx = 1; rIdx < matrix.length; rIdx += 1) {
    const cells = matrix[rIdx];
    const rowNum = rIdx + 1;
    const errors = [];
    const title = optionalTrimmedString(pickCell(cells, ["title", "name", "productname"]), 160);
    const rawCat = optionalTrimmedString(pickCell(cells, ["category", "categoryname"]), 80);
    const matchedCat = rawCat ? catLookup.get(rawCat.toLowerCase()) || null : null;
    const category = matchedCat?.name || rawCat;
    const sku = optionalTrimmedString(pickCell(cells, ["sku", "productcode"]), 60);
    const unitOfMeasure = optionalTrimmedString(pickCell(cells, ["unitofmeasure", "unit"]), 30) || "parcel";
    const unitSize = optionalTrimmedString(pickCell(cells, ["unitsize", "packsize", "weight"]), 40);
    const originalPriceCents = parsePositiveCents(
      pickCell(cells, ["originalprice", "mrp", "retailprice"])
    );
    const surplusPriceCents = parsePositiveCents(
      pickCell(cells, ["surplusprice", "price", "sellingprice"])
    );
    const qtyRaw = Number(pickCell(cells, ["quantity", "totalquantity", "stock"]));
    const totalQuantity = Number.isInteger(qtyRaw) ? qtyRaw : 0;
    const rawDietary = pickCell(cells, ["dietarylabels", "dietary"]);
    const dietaryLabels = sanitizeDietaryLabels(
      rawDietary ? rawDietary.split(/[|,]/).map((x) => x.trim()) : []
    );
    const allergens = optionalTrimmedString(pickCell(cells, ["allergens"]), 300) || "None declared";
    const description = optionalTrimmedString(pickCell(cells, ["description", "details"]), 1e3) || (title ? `Fresh surplus ${title} packed for neighborhood pickup.` : null);
    const rawStart = pickCell(cells, ["pickupstartat", "pickupstart"]);
    const rawEnd = pickCell(cells, ["pickupendat", "pickupend"]);
    const pickupStartAt = rawStart && isValidIsoDate(rawStart) ? new Date(rawStart).toISOString() : defaultStart;
    const pickupEndAt = rawEnd && isValidIsoDate(rawEnd) ? new Date(rawEnd).toISOString() : defaultEnd;
    if (!title || title.length < 2) errors.push("Title must be at least 2 characters.");
    if (!category) errors.push("Category is required.");
    if (!originalPriceCents) errors.push("Original price must be > 0.");
    if (!surplusPriceCents) errors.push("Surplus price must be > 0.");
    if (originalPriceCents && surplusPriceCents && surplusPriceCents > originalPriceCents) {
      errors.push("Surplus price cannot exceed original price.");
    }
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 500) {
      errors.push("Quantity must be an integer between 1 and 500.");
    }
    if (Date.parse(pickupEndAt) <= Date.parse(pickupStartAt) || Date.parse(pickupEndAt) <= Date.now()) {
      errors.push("Pickup end timestamp must be in the future and after pickup start.");
    }
    parsedRows.push({
      rowNumber: rowNum,
      title,
      category,
      categoryId: matchedCat?.id || null,
      sku,
      unitOfMeasure,
      unitSize,
      originalPriceCents,
      surplusPriceCents,
      totalQuantity,
      dietaryLabels,
      allergens,
      description,
      pickupStartAt,
      pickupEndAt,
      errors
    });
  }
  return parsedRows;
}
async function validateBusinessListingsImport(req, res, next) {
  try {
    await getOwnedBiz(req.user.id);
    const csvText = typeof req.body?.csvText === "string" ? req.body.csvText : "";
    if (!isNonEmptyString(csvText, 5e5)) {
      throw new ApiError(400, "Please paste or upload CSV data to validate.", "MISSING_CSV");
    }
    const rows = await validateCsvRows(csvText);
    const validCount = rows.filter((r) => r.errors.length === 0).length;
    const invalidCount = rows.length - validCount;
    res.status(200).json({
      totalRows: rows.length,
      validCount,
      invalidCount,
      rows
    });
  } catch (err) {
    next(err);
  }
}
async function commitBusinessListingsImport(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    assertCanOperate(biz);
    const csvText = typeof req.body?.csvText === "string" ? req.body.csvText : "";
    if (!isNonEmptyString(csvText, 5e5)) {
      throw new ApiError(400, "CSV data is required for import.", "MISSING_CSV");
    }
    const rows = await validateCsvRows(csvText);
    const validRows = rows.filter((r) => r.errors.length === 0);
    if (validRows.length === 0) {
      throw new ApiError(400, "No valid product rows found in CSV.", "NO_VALID_ROWS");
    }
    const createdIds = await withTransaction(async (client) => {
      const ids = [];
      for (const r of validRows) {
        const ins = await client.query(
          `INSERT INTO food_listings (
             business_id, title, category, category_id, sku, unit_of_measure, unit_size,
             dietary_labels, description, allergens, original_price_cents, surplus_price_cents,
             total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, status
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11::bigint, $12::bigint,
             $13, $13, $14, $15, 'ACTIVE'
           )
           RETURNING id`,
          [
            biz.id,
            r.title,
            r.category,
            r.categoryId,
            r.sku,
            r.unitOfMeasure,
            r.unitSize,
            r.dietaryLabels,
            r.description,
            r.allergens,
            r.originalPriceCents.toString(),
            r.surplusPriceCents.toString(),
            r.totalQuantity,
            r.pickupStartAt,
            r.pickupEndAt
          ]
        );
        ids.push(ins.rows[0].id);
      }
      return ids;
    });
    res.status(201).json({
      importedCount: createdIds.length,
      skippedInvalidCount: rows.length - validRows.length,
      listingIds: createdIds
    });
  } catch (err) {
    next(err);
  }
}
async function listBusinessOrders(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["o.business_id = $1"];
    const params = [biz.id];
    if (["PLACED", "CONFIRMED", "READY_FOR_PICKUP", "COMPLETED", "CANCELLED", "REJECTED", "EXPIRED"].includes(
      statusParam
    )) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    } else if (statusParam === "ACTIVE") {
      conditions.push(`o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(o.order_number ILIKE $${idx} OR cu.full_name ILIKE $${idx} OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.title_snapshot ILIKE $${idx}))`
      );
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         o.id, o.order_number, cu.full_name AS customer_name,
         o.status, o.payment_method, o.payment_status, o.subtotal_cents,
         o.pickup_start_at, o.pickup_end_at, bb.branch_name,
         o.customer_notes, o.rejection_reason, o.created_at, o.completed_at
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE ${whereClause}
       ORDER BY
         CASE WHEN o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') THEN 0 ELSE 1 END,
         o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    const orderIds = rowsRes.rows.map((r) => r.id);
    const itemsMap = /* @__PURE__ */ new Map();
    if (orderIds.length > 0) {
      const itemsRes = await queryDb(
        `SELECT order_id, title_snapshot, variant_label_snapshot, quantity, line_total_cents
         FROM order_items
         WHERE order_id = ANY($1::uuid[])`,
        [orderIds]
      );
      for (const item of itemsRes.rows) {
        const arr = itemsMap.get(item.order_id) || [];
        arr.push({
          title: item.title_snapshot,
          variantLabel: item.variant_label_snapshot,
          quantity: item.quantity,
          lineTotalCents: Number(item.line_total_cents)
        });
        itemsMap.set(item.order_id, arr);
      }
    }
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        customerName: row.customer_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        branchName: row.branch_name,
        customerNotes: row.customer_notes,
        rejectionReason: row.rejection_reason,
        createdAt: row.created_at,
        completedAt: row.completed_at,
        items: itemsMap.get(row.id) || []
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getBusinessOrderDetail(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    }
    await expireOverdueReservations();
    const ordRes = await queryDb(
      `SELECT
         o.id, o.order_number, cu.full_name AS customer_name,
         o.status, o.payment_method, o.payment_status,
         o.subtotal_cents, o.original_total_cents, o.savings_cents,
         o.pickup_start_at, o.pickup_end_at, bb.branch_name,
         o.customer_notes, o.rejection_reason,
         o.confirmed_at, o.ready_at, o.completed_at, o.cancelled_at, o.rejected_at, o.created_at
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE o.id = $1 AND o.business_id = $2
       LIMIT 1`,
      [orderId, biz.id]
    );
    if (ordRes.rows.length === 0) {
      throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
    }
    const row = ordRes.rows[0];
    const [itemsRes, historyRes] = await Promise.all([
      queryDb(
        `SELECT id, listing_id, title_snapshot, variant_label_snapshot, unit_snapshot,
                quantity, unit_price_cents, line_total_cents
         FROM order_items WHERE order_id = $1 ORDER BY created_at ASC`,
        [orderId]
      ),
      queryDb(
        `SELECT id, from_status, to_status, actor_role, note, created_at
         FROM order_status_history WHERE order_id = $1 ORDER BY created_at ASC`,
        [orderId]
      )
    ]);
    res.status(200).json({
      order: {
        id: row.id,
        orderNumber: row.order_number,
        customerName: row.customer_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        originalTotalCents: Number(row.original_total_cents),
        savingsCents: Number(row.savings_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        branchName: row.branch_name,
        customerNotes: row.customer_notes,
        rejectionReason: row.rejection_reason,
        confirmedAt: row.confirmed_at,
        readyAt: row.ready_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        rejectedAt: row.rejected_at,
        createdAt: row.created_at,
        items: itemsRes.rows.map((i) => ({
          id: i.id,
          listingId: i.listing_id,
          title: i.title_snapshot,
          variantLabel: i.variant_label_snapshot,
          unit: i.unit_snapshot,
          quantity: i.quantity,
          unitPriceCents: Number(i.unit_price_cents),
          lineTotalCents: Number(i.line_total_cents)
        })),
        statusHistory: historyRes.rows.map((h) => ({
          id: h.id,
          fromStatus: h.from_status,
          toStatus: h.to_status,
          actorRole: h.actor_role,
          note: h.note,
          createdAt: h.created_at
        }))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function confirmBusinessOrder(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    }
    const result = await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE orders
         SET status = 'CONFIRMED', confirmed_at = NOW()
         WHERE id = $1 AND business_id = $2 AND status = 'PLACED'
         RETURNING id, order_number, customer_user_id, status`,
        [orderId, biz.id]
      );
      if (upd.rows.length === 0) {
        throw new ApiError(409, "Only newly placed orders can be confirmed.", "INVALID_ORDER_STATE");
      }
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, 'PLACED', 'CONFIRMED', $2, 'BUSINESS', 'Order accepted by store')`,
        [orderId, req.user.id]
      );
      return upd.rows[0];
    });
    await dispatchNotification({
      userId: result.customer_user_id,
      role: "CUSTOMER",
      eventType: "ORDER_CONFIRMED",
      title: `Order ${result.order_number} confirmed`,
      body: `${biz.display_name || biz.business_name} accepted your surplus order and is preparing it.`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: "order",
      entityId: result.id,
      dedupKey: `order_confirmed_${result.id}`,
      preferenceCategory: "orderUpdates"
    });
    res.status(200).json({ order: { id: result.id, status: result.status } });
  } catch (err) {
    next(err);
  }
}
async function readyBusinessOrder(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    }
    const result = await withTransaction(async (client) => {
      const prevRes = await client.query(
        `SELECT status FROM orders WHERE id = $1 AND business_id = $2 FOR UPDATE`,
        [orderId, biz.id]
      );
      if (prevRes.rows.length === 0) {
        throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
      }
      const prevStatus = prevRes.rows[0].status;
      if (!["PLACED", "CONFIRMED"].includes(prevStatus)) {
        throw new ApiError(409, `Order in status ${prevStatus} cannot be marked ready.`, "INVALID_ORDER_STATE");
      }
      const upd = await client.query(
        `UPDATE orders
         SET status = 'READY_FOR_PICKUP',
             confirmed_at = COALESCE(confirmed_at, NOW()),
             ready_at = NOW()
         WHERE id = $1 AND business_id = $2
         RETURNING id, order_number, customer_user_id, status`,
        [orderId, biz.id]
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'READY_FOR_PICKUP', $3, 'BUSINESS', 'Parcel packed and ready at pickup counter')`,
        [orderId, prevStatus, req.user.id]
      );
      return upd.rows[0];
    });
    await dispatchNotification({
      userId: result.customer_user_id,
      role: "CUSTOMER",
      eventType: "ORDER_READY",
      title: `Order ${result.order_number} ready for pickup`,
      body: `Head to ${biz.display_name || biz.business_name} and present your pickup code at the counter.`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: "order",
      entityId: result.id,
      dedupKey: `order_ready_${result.id}`,
      preferenceCategory: "pickupReminders"
    });
    res.status(200).json({ order: { id: result.id, status: result.status } });
  } catch (err) {
    next(err);
  }
}
async function rejectBusinessOrder(req, res, next) {
  try {
    const biz = await getOwnedBiz(req.user.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    }
    const reason = optionalTrimmedString(req.body?.reason, 300) || "Unable to fulfill surplus parcel at this pickup window.";
    const result = await withTransaction(async (client) => {
      const lockRes = await client.query(
        `SELECT id, order_number, customer_user_id, status, inventory_released_at
         FROM orders WHERE id = $1 AND business_id = $2 FOR UPDATE`,
        [orderId, biz.id]
      );
      if (lockRes.rows.length === 0) {
        throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
      }
      const ord = lockRes.rows[0];
      if (!["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(ord.status)) {
        throw new ApiError(409, `Order in status ${ord.status} cannot be rejected.`, "INVALID_ORDER_STATE");
      }
      if (ord.inventory_released_at !== null) {
        throw new ApiError(409, "Order inventory was already released.", "INVENTORY_ALREADY_RELEASED");
      }
      await client.query(
        `UPDATE orders
         SET status = 'REJECTED',
             rejected_at = NOW(),
             rejection_reason = $1,
             pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
             inventory_released_at = NOW()
         WHERE id = $2`,
        [reason, ord.id]
      );
      const linkedRes = await client.query(
        `UPDATE reservations
         SET status = 'CANCELLED',
             cancelled_at = COALESCE(cancelled_at, NOW()),
             inventory_released_at = COALESCE(inventory_released_at, NOW())
         WHERE order_id = $1 AND status = 'RESERVED'
         RETURNING id`,
        [ord.id]
      );
      if (linkedRes.rows.length > 0) {
        await client.query(
          `UPDATE pickup_codes SET invalidated_at = COALESCE(invalidated_at, NOW())
           WHERE reservation_id = ANY($1::uuid[]) AND consumed_at IS NULL`,
          [linkedRes.rows.map((r) => r.id)]
        );
      }
      const itemsRes = await client.query(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);
      for (const item of itemsRes.rows) {
        await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'REJECTED', $3, 'BUSINESS', $4)`,
        [ord.id, ord.status, req.user.id, reason]
      );
      return ord;
    });
    await dispatchNotification({
      userId: result.customer_user_id,
      role: "CUSTOMER",
      eventType: "ORDER_REJECTED",
      title: `Order ${result.order_number} could not be fulfilled`,
      body: `${biz.display_name || biz.business_name} rejected this order: ${reason}`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: "order",
      entityId: result.id,
      dedupKey: `order_rejected_${result.id}`,
      preferenceCategory: "orderUpdates"
    });
    res.status(200).json({ order: { id: result.id, status: "REJECTED", reason } });
  } catch (err) {
    next(err);
  }
}

// server/routes/businessRoutes.ts
var router8 = Router9();
router8.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.BUSINESS));
router8.get("/dashboard", getBusinessOverview);
router8.get("/overview", getBusinessOverview);
router8.get("/analytics", getBusinessAnalytics);
router8.get("/profile", getBusinessProfile);
router8.put("/profile", updateBusinessProfile);
router8.post("/profile/confirm-pin", confirmBusinessPickupPin);
router8.get("/branches", listBusinessBranches);
router8.post("/branches", createBusinessBranch);
router8.put("/branches/:id", updateBusinessBranch);
router8.delete("/branches/:id", deleteBusinessBranch);
router8.get("/verification-docs", listBusinessVerificationDocs);
router8.post("/verification-docs", uploadBusinessVerificationDoc);
router8.get("/verification-docs/:id/file", streamBusinessVerificationDoc);
router8.delete("/verification-docs/:id", deleteBusinessVerificationDoc);
router8.get("/listings", listBusinessListings);
router8.get("/listings/export.csv", exportBusinessListingsCsv);
router8.post("/listings/import/validate", validateBusinessListingsImport);
router8.post("/listings/import/commit", commitBusinessListingsImport);
router8.get("/listings/:id", getBusinessListingDetail);
router8.post("/listings", createBusinessListing);
router8.put("/listings/:id", updateBusinessListing);
router8.patch("/listings/:id/archive", archiveBusinessListing);
router8.patch("/listings/:id/pause", pauseBusinessListing);
router8.patch("/listings/:id/unpause", unpauseBusinessListing);
router8.patch("/listings/:id/stock", adjustBusinessListingStock);
router8.post("/listings/:id/duplicate", duplicateBusinessListing);
router8.post("/uploads", uploadBusinessFoodImage);
router8.get("/orders", listBusinessOrders);
router8.get("/orders/:id", getBusinessOrderDetail);
router8.patch("/orders/:id/confirm", confirmBusinessOrder);
router8.patch("/orders/:id/ready", readyBusinessOrder);
router8.patch("/orders/:id/reject", rejectBusinessOrder);
router8.get("/reservations", listBusinessReservations);
router8.post("/pickup/verify", verifyPickupCode);
router8.get("/pickup-logs", listBusinessPickupLogs);
var businessRoutes_default = router8;

// server/routes/adminRoutes.ts
import { Router as Router10 } from "express";

// server/controllers/adminController.ts
init_db();
function buildRegionFilter(query, alias = "b", startIndex = 1) {
  const country = optionalTrimmedString(query.country, 80);
  const state = optionalTrimmedString(query.state, 80);
  const city = optionalTrimmedString(query.city, 120);
  const area = optionalTrimmedString(query.area, 120);
  const conds = [];
  const params = [];
  if (country && country !== "All") {
    params.push(country);
    conds.push(`LOWER(${alias}.country) = LOWER($${startIndex + params.length - 1})`);
  }
  if (state && state !== "All") {
    params.push(state);
    conds.push(`LOWER(COALESCE(${alias}.state, '')) = LOWER($${startIndex + params.length - 1})`);
  }
  if (city && city !== "All") {
    params.push(city);
    conds.push(`LOWER(${alias}.city) = LOWER($${startIndex + params.length - 1})`);
  }
  if (area && area !== "All") {
    params.push(area);
    conds.push(
      `LOWER(COALESCE(${alias}.area, ${alias}.neighborhood)) = LOWER($${startIndex + params.length - 1})`
    );
  }
  const baseDemoClause = "COALESCE(" + alias + ".is_demo, FALSE) = FALSE";
  const allConds = [baseDemoClause, ...conds];
  return {
    clause: allConds.join(" AND "),
    params
  };
}
async function getAdminOverview(req, res, next) {
  try {
    await expireOverdueReservations();
    const reg = buildRegionFilter(req.query, "b", 1);
    const statsRes = await queryDb(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = FALSE) AS total_customers,
         (SELECT COUNT(*) FROM businesses b WHERE ${reg.clause}) AS total_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'PENDING' AND ${reg.clause}) AS pending_approvals,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND ${reg.clause}) AS approved_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.is_suspended = TRUE AND ${reg.clause}) AS suspended_businesses,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE ${reg.clause}) AS total_listings,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE fl.status = 'ACTIVE' AND fl.pickup_end_at > NOW() AND ${reg.clause}) AS active_listings,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE ${reg.clause}) AS total_orders,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'COMPLETED' AND ${reg.clause}) AS completed_pickups,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status IN ('CANCELLED', 'REJECTED') AND ${reg.clause}) AS cancelled_orders,
         (SELECT COALESCE(SUM(oi.quantity), 0)
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS portions_rescued,
         (SELECT COALESCE(SUM(o.savings_cents), 0)
          FROM orders o JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS total_savings_cents,
         (SELECT COALESCE(SUM(o.subtotal_cents), 0)
          FROM orders o JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS completed_revenue_cents,
         (SELECT COUNT(*)
          FROM business_verification_documents d
          JOIN businesses b ON b.id = d.business_id
          WHERE d.status = 'UPLOADED' AND ${reg.clause}
         ) AS pending_docs_count,
         (SELECT COUNT(*)
          FROM support_tickets st
          WHERE COALESCE(st.is_demo, FALSE) = FALSE
            AND st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_USER')
         ) AS open_support_tickets,
         (SELECT COUNT(*) FROM geo_locations WHERE level = 'CITY' AND is_active = TRUE) AS active_cities_count,
         (SELECT COUNT(*) FROM geo_locations WHERE level = 'AREA' AND is_active = TRUE) AS active_areas_count`,
      reg.params
    );
    const [pendingQueueRes, recentOrdersRes, auditLogsRes] = await Promise.all([
      queryDb(
        `SELECT b.id, b.business_name, b.category, b.neighborhood, b.area, b.city,
                b.verification_status, u.full_name AS owner_name, b.created_at
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'PENDING' AND ${reg.clause}
         ORDER BY b.created_at ASC
         LIMIT 6`,
        reg.params
      ),
      queryDb(
        `SELECT
           o.id,
           o.order_number,
           b.business_name,
           u.full_name AS customer_name,
           o.subtotal_cents,
           o.status,
           o.created_at,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
           COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         JOIN users u ON u.id = o.customer_user_id
         WHERE ${reg.clause}
         ORDER BY o.created_at DESC
         LIMIT 6`,
        reg.params
      ),
      queryDb(
        `SELECT al.id, al.action, al.target_type, al.target_id, u.full_name AS admin_name, al.created_at
         FROM admin_audit_logs al
         JOIN users u ON u.id = al.admin_user_id
         WHERE COALESCE(u.is_demo, FALSE) = FALSE
         ORDER BY al.created_at DESC
         LIMIT 6`
      )
    ]);
    const s = statsRes.rows[0];
    res.status(200).json({
      stats: {
        totalCustomers: Number(s?.total_customers || 0),
        totalBusinesses: Number(s?.total_businesses || 0),
        pendingApprovals: Number(s?.pending_approvals || 0),
        approvedBusinesses: Number(s?.approved_businesses || 0),
        suspendedBusinesses: Number(s?.suspended_businesses || 0),
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        totalReservations: Number(s?.total_orders || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        cancelledReservations: Number(s?.cancelled_orders || 0),
        portionsRescued: Number(s?.portions_rescued || 0),
        totalSavingsCents: Number(s?.total_savings_cents || 0),
        completedRevenueCents: Number(s?.completed_revenue_cents || 0),
        pendingDocsCount: Number(s?.pending_docs_count || 0),
        openSupportTickets: Number(s?.open_support_tickets || 0),
        activeCitiesCount: Number(s?.active_cities_count || 0),
        activeAreasCount: Number(s?.active_areas_count || 0)
      },
      pendingQueue: pendingQueueRes.rows.map((row) => ({
        id: row.id,
        businessName: row.business_name,
        category: row.category,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        verificationStatus: row.verification_status,
        ownerName: row.owner_name,
        createdAt: row.created_at
      })),
      recentReservations: recentOrdersRes.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        listingTitle: row.item_summary || "Surplus Order",
        businessName: row.business_name,
        customerName: row.customer_name,
        quantity: Number(row.total_units || 1),
        totalPriceCents: Number(row.subtotal_cents),
        status: row.status,
        reservedAt: row.created_at
      })),
      recentAuditActivity: auditLogsRes.rows.map((a) => ({
        id: a.id,
        action: a.action,
        targetType: a.target_type,
        targetId: a.target_id,
        adminName: a.admin_name,
        createdAt: a.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function listAdminBusinesses(req, res, next) {
  try {
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const reg = buildRegionFilter(req.query, "b", 1);
    const conditions = reg.clause === "1=1" ? [] : [reg.clause];
    const params = [...reg.params];
    if (["PENDING", "APPROVED", "REJECTED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`b.approval_status = $${params.length}`);
    } else if (statusParam === "SUSPENDED") {
      conditions.push("b.is_suspended = TRUE");
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.category ILIKE $${idx} OR b.neighborhood ILIKE $${idx} OR b.city ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`
      );
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         b.*,
         u.full_name AS owner_name,
         u.email AS owner_email,
         u.is_active AS owner_active,
         (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id) AS listing_count,
         (SELECT COUNT(*) FROM business_verification_documents d WHERE d.business_id = b.id) AS docs_count
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       ${whereClause}
       ORDER BY
         CASE WHEN b.approval_status = 'PENDING' THEN 0 ELSE 1 END,
         b.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        ownerUserId: row.owner_user_id,
        ownerName: row.owner_name,
        ownerEmail: row.owner_email,
        ownerActive: row.owner_active,
        businessName: row.business_name,
        displayName: row.display_name,
        category: row.category,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        state: row.state,
        country: row.country,
        verificationStatus: row.verification_status,
        approvalStatus: row.approval_status,
        rejectionReason: row.rejection_reason,
        reviewedAt: row.reviewed_at,
        isSuspended: row.is_suspended,
        suspensionReason: row.suspension_reason,
        suspendedAt: row.suspended_at,
        listingCount: Number(row.listing_count || 0),
        docsCount: Number(row.docs_count || 0),
        createdAt: row.created_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getAdminBusinessDetail(req, res, next) {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    }
    const bizRes = await queryDb(
      `SELECT
         b.*,
         u.full_name AS owner_name,
         u.email AS owner_email,
         u.is_active AS owner_active
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       WHERE b.id = $1
         AND COALESCE(b.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [businessId]
    );
    if (bizRes.rows.length === 0) {
      throw new ApiError(404, "Business not found.", "BUSINESS_NOT_FOUND");
    }
    const row = bizRes.rows[0];
    const [statsRes, listingsRes, docsRes] = await Promise.all([
      queryDb(
        `SELECT
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1) AS total_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1) AS total_reservations,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_pickups,
           (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_revenue_cents`,
        [businessId]
      ),
      queryDb(
        `SELECT id, title, category, surplus_price_cents, remaining_quantity, total_quantity, status, pickup_end_at
         FROM food_listings
         WHERE business_id = $1
         ORDER BY created_at DESC
         LIMIT 10`,
        [businessId]
      ),
      queryDb(
        `SELECT id, document_type, document_number, original_filename, mime_type,
                file_size_bytes, status, review_notes, created_at
         FROM business_verification_documents
         WHERE business_id = $1
         ORDER BY created_at DESC`,
        [businessId]
      )
    ]);
    const s = statsRes.rows[0];
    const mappedListings = listingsRes.rows.map((l) => ({
      id: l.id,
      title: l.title,
      category: l.category,
      surplusPriceCents: Number(l.surplus_price_cents),
      remainingQuantity: l.remaining_quantity,
      totalQuantity: l.total_quantity,
      status: l.status,
      pickupEndAt: l.pickup_end_at
    }));
    res.status(200).json({
      business: {
        id: row.id,
        ownerUserId: row.owner_user_id,
        ownerName: row.owner_name,
        ownerEmail: row.owner_email,
        ownerActive: row.owner_active,
        businessName: row.business_name,
        displayName: row.display_name,
        category: row.category,
        description: row.description,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
        verificationStatus: row.verification_status,
        approvalStatus: row.approval_status,
        rejectionReason: row.rejection_reason,
        reviewedAt: row.reviewed_at,
        isSuspended: row.is_suspended,
        suspensionReason: row.suspension_reason,
        suspendedAt: row.suspended_at,
        createdAt: row.created_at
      },
      stats: {
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        totalReservations: Number(s?.total_reservations || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        completedRevenueCents: Number(s?.completed_revenue_cents || 0)
      },
      listings: mappedListings,
      recentListings: mappedListings,
      verificationDocuments: docsRes.rows.map((d) => ({
        id: d.id,
        documentType: d.document_type,
        documentNumber: d.document_number,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        status: d.status,
        reviewNotes: d.review_notes,
        createdAt: d.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function approveBusiness(req, res, next) {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    }
    const updated = await queryDb(
      `UPDATE businesses
       SET approval_status = 'APPROVED',
           reviewed_by_admin_id = $1,
           reviewed_at = NOW(),
           rejection_reason = NULL
       WHERE id = $2
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, owner_user_id, business_name, approval_status, reviewed_at`,
      [req.user.id, businessId]
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, "Business not found.", "BUSINESS_NOT_FOUND");
    }
    const row = updated.rows[0];
    await dispatchNotification({
      userId: row.owner_user_id,
      role: "BUSINESS",
      eventType: "BUSINESS_APPROVED",
      title: `${row.business_name} is now approved!`,
      body: "Your store has been approved by TAVLO administration. You can now publish surplus listings.",
      linkPath: "/business/dashboard",
      entityType: "business",
      entityId: row.id,
      dedupKey: `biz_approved_${row.id}_${row.reviewed_at}`,
      preferenceCategory: "approvalUpdates"
    });
    res.status(200).json({ business: row });
  } catch (err) {
    next(err);
  }
}
async function rejectBusiness(req, res, next) {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    }
    const rejectionReason = optionalTrimmedString(req.body?.reason, 400);
    if (!rejectionReason) {
      throw new ApiError(400, "A rejection reason is required.", "INVALID_REASON");
    }
    const updated = await queryDb(
      `UPDATE businesses
       SET approval_status = 'REJECTED',
           reviewed_by_admin_id = $1,
           reviewed_at = NOW(),
           rejection_reason = $2
       WHERE id = $3
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, owner_user_id, business_name, approval_status, rejection_reason`,
      [req.user.id, rejectionReason, businessId]
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, "Business not found.", "BUSINESS_NOT_FOUND");
    }
    const row = updated.rows[0];
    await dispatchNotification({
      userId: row.owner_user_id,
      role: "BUSINESS",
      eventType: "BUSINESS_REJECTED",
      title: `Application update for ${row.business_name}`,
      body: `Your business approval request was not approved: ${rejectionReason}`,
      linkPath: "/business/verification",
      entityType: "business",
      entityId: row.id,
      preferenceCategory: "approvalUpdates"
    });
    res.status(200).json({ business: row });
  } catch (err) {
    next(err);
  }
}
async function suspendBusiness(req, res, next) {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    }
    const reason = optionalTrimmedString(req.body?.reason, 400) || "Suspended by marketplace administration.";
    const updated = await queryDb(
      `UPDATE businesses
       SET is_suspended = TRUE,
           suspended_by_admin_id = $1,
           suspended_at = NOW(),
           suspension_reason = $2
       WHERE id = $3
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, owner_user_id, business_name, is_suspended, suspension_reason`,
      [req.user.id, reason, businessId]
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, "Business not found.", "BUSINESS_NOT_FOUND");
    }
    const row = updated.rows[0];
    await dispatchNotification({
      userId: row.owner_user_id,
      role: "BUSINESS",
      eventType: "BUSINESS_SUSPENDED",
      title: `${row.business_name} suspended`,
      body: reason,
      linkPath: "/business/profile",
      entityType: "business",
      entityId: row.id,
      preferenceCategory: "approvalUpdates"
    });
    res.status(200).json({ business: row });
  } catch (err) {
    next(err);
  }
}
async function reinstateBusiness(req, res, next) {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    }
    const updated = await queryDb(
      `UPDATE businesses
       SET is_suspended = FALSE,
           suspended_by_admin_id = NULL,
           suspended_at = NULL,
           suspension_reason = NULL
       WHERE id = $1
         AND approval_status = 'APPROVED'
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, owner_user_id, business_name, is_suspended, approval_status`,
      [businessId]
    );
    if (updated.rows.length === 0) {
      throw new ApiError(
        400,
        "Only previously approved businesses can be reinstated from suspension.",
        "CANNOT_REINSTATE"
      );
    }
    const row = updated.rows[0];
    await dispatchNotification({
      userId: row.owner_user_id,
      role: "BUSINESS",
      eventType: "BUSINESS_REINSTATED",
      title: `${row.business_name} reinstated`,
      body: "Your store suspension has been lifted. Active listings may now resume.",
      linkPath: "/business/dashboard",
      entityType: "business",
      entityId: row.id,
      preferenceCategory: "approvalUpdates"
    });
    res.status(200).json({ business: row });
  } catch (err) {
    next(err);
  }
}
async function listAdminCustomers(req, res, next) {
  try {
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["u.role = 'CUSTOMER'", "COALESCE(u.is_demo, FALSE) = FALSE"];
    const params = [];
    if (statusParam === "ACTIVE") {
      conditions.push("u.is_active = TRUE");
    } else if (statusParam === "INACTIVE") {
      conditions.push("u.is_active = FALSE");
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(u.full_name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(cp.preferred_neighborhood, '') ILIKE $${idx} OR COALESCE(cp.city, '') ILIKE $${idx})`
      );
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         u.id,
         u.full_name,
         u.email,
         u.is_active,
         cp.phone,
         cp.preferred_neighborhood,
         cp.city,
         cp.area,
         u.created_at,
         (SELECT COUNT(*) FROM orders o WHERE o.customer_user_id = u.id) AS order_count
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE ${whereClause}
       ORDER BY u.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        isActive: row.is_active,
        phone: row.phone,
        preferredNeighborhood: row.area || row.preferred_neighborhood,
        city: row.city,
        reservationCount: Number(row.order_count || 0),
        createdAt: row.created_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getAdminCustomerDetail(req, res, next) {
  try {
    const customerId = req.params.id;
    if (!isValidUuid(customerId)) {
      throw new ApiError(400, "Invalid customer ID.", "INVALID_ID");
    }
    const userRes = await queryDb(
      `SELECT u.id, u.full_name, u.email, u.is_active, cp.phone, cp.preferred_neighborhood,
              cp.city, cp.area, cp.country, u.created_at
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = FALSE
       LIMIT 1`,
      [customerId]
    );
    if (userRes.rows.length === 0) {
      throw new ApiError(404, "Customer account not found.", "CUSTOMER_NOT_FOUND");
    }
    const row = userRes.rows[0];
    const ordersRes = await queryDb(
      `SELECT
         o.id, o.order_number, b.business_name, o.subtotal_cents, o.status, o.created_at,
         (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_user_id = $1
         AND COALESCE(o.is_demo, FALSE) = FALSE
         AND COALESCE(b.is_demo, FALSE) = FALSE
       ORDER BY o.created_at DESC
       LIMIT 15`,
      [customerId]
    );
    const mappedOrders = ordersRes.rows.map((r) => ({
      id: r.id,
      orderNumber: r.order_number,
      listingTitle: r.item_summary || "Surplus Order",
      businessName: r.business_name,
      quantity: Number(r.total_units || 1),
      totalPriceCents: Number(r.subtotal_cents),
      status: r.status,
      reservedAt: r.created_at
    }));
    res.status(200).json({
      customer: {
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        isActive: row.is_active,
        phone: row.phone,
        preferredNeighborhood: row.area || row.preferred_neighborhood,
        city: row.city,
        country: row.country,
        createdAt: row.created_at
      },
      reservations: mappedOrders,
      recentReservations: mappedOrders
    });
  } catch (err) {
    next(err);
  }
}
async function setUserActiveStatus(req, res, next) {
  try {
    const targetUserId = req.params.id;
    if (!isValidUuid(targetUserId)) {
      throw new ApiError(400, "Invalid user ID.", "INVALID_ID");
    }
    if (targetUserId === req.user.id) {
      throw new ApiError(400, "Administrators cannot deactivate their own account.", "SELF_DEACTIVATION_BLOCKED");
    }
    const isActive = Boolean(req.body?.isActive);
    const updated = await queryDb(
      `UPDATE users
       SET is_active = $1
       WHERE id = $2
         AND role <> 'ADMIN'
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, is_active, role`,
      [isActive, targetUserId]
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, "Customer or business account not found.", "USER_NOT_FOUND");
    }
    if (!isActive) {
      await queryDb(
        "UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL",
        [targetUserId]
      );
    }
    res.status(200).json({ user: updated.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function listAdminListings(req, res, next) {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const reg = buildRegionFilter(req.query, "b", 1);
    const conditions = reg.clause === "1=1" ? [] : [reg.clause];
    const params = [...reg.params];
    if (["ACTIVE", "PAUSED", "SOLD_OUT", "ARCHIVED", "MODERATED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`fl.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(fl.title ILIKE $${idx} OR fl.category ILIKE $${idx} OR b.business_name ILIKE $${idx})`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         fl.id, fl.title, fl.category, fl.description, fl.ingredients, fl.allergens,
         fl.handling_notes, fl.prepared_at, fl.use_by_at, fl.business_id,
         b.business_name, b.city, b.area, b.neighborhood,
         fl.original_price_cents, fl.surplus_price_cents, fl.remaining_quantity,
         fl.total_quantity, fl.status, fl.moderation_note, fl.pickup_start_at,
         fl.pickup_end_at, fl.created_at
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       ${whereClause}
       ORDER BY fl.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        title: row.title,
        category: row.category,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        businessId: row.business_id,
        businessName: row.business_name,
        city: row.city,
        area: row.area || row.neighborhood,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        remainingQuantity: row.remaining_quantity,
        totalQuantity: row.total_quantity,
        status: row.status,
        moderationNote: row.moderation_note,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        createdAt: row.created_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function moderateListing(req, res, next) {
  try {
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    }
    const note = optionalTrimmedString(req.body?.note, 400) || "Removed by platform moderation.";
    const updated = await queryDb(
      `UPDATE food_listings
       SET status = 'MODERATED',
           moderated_by_admin_id = $1,
           moderated_at = NOW(),
           moderation_note = $2
       WHERE id = $3
         AND COALESCE(is_demo, FALSE) = FALSE
       RETURNING id, business_id, title, status, moderation_note`,
      [req.user.id, note, listingId]
    );
    if (updated.rows.length === 0) {
      throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
    }
    const row = updated.rows[0];
    const ownerRes = await queryDb(
      "SELECT owner_user_id FROM businesses WHERE id = $1 LIMIT 1",
      [row.business_id]
    );
    if (ownerRes.rows[0]?.owner_user_id) {
      await dispatchNotification({
        userId: ownerRes.rows[0].owner_user_id,
        role: "BUSINESS",
        eventType: "LISTING_MODERATED",
        title: `Listing moderated: ${row.title}`,
        body: note,
        linkPath: "/business/food",
        entityType: "listing",
        entityId: row.id,
        dedupKey: `listing_mod_${row.id}`
      });
    }
    res.status(200).json({ listing: row });
  } catch (err) {
    next(err);
  }
}
async function listAdminReservations(req, res, next) {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["COALESCE(r.is_demo, FALSE) = FALSE", "COALESCE(b.is_demo, FALSE) = FALSE"];
    const params = [];
    if (["RESERVED", "COMPLETED", "CANCELLED", "EXPIRED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR b.business_name ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`
      );
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       JOIN users u ON u.id = r.customer_user_id
       ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         r.id,
         fl.title AS listing_title,
         b.business_name,
         u.full_name AS customer_name,
         u.email AS customer_email,
         r.quantity,
         r.total_price_cents,
         r.status,
         r.reserved_at,
         r.completed_at
       FROM reservations r
       JOIN food_listings fl ON fl.id = r.listing_id
       JOIN businesses b ON b.id = r.business_id
       JOIN users u ON u.id = r.customer_user_id
       ${whereClause}
       ORDER BY r.reserved_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        listingTitle: row.listing_title,
        businessName: row.business_name,
        customerName: row.customer_name,
        customerEmail: row.customer_email,
        quantity: row.quantity,
        totalPriceCents: Number(row.total_price_cents),
        status: row.status,
        reservedAt: row.reserved_at,
        completedAt: row.completed_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function listAdminPickupLogs(req, res, next) {
  try {
    const outcomeParam = typeof req.query.outcome === "string" ? req.query.outcome.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["COALESCE(b.is_demo, FALSE) = FALSE"];
    const params = [];
    if (["VERIFIED", "INVALID_CODE", "ALREADY_USED", "EXPIRED", "CANCELLED"].includes(outcomeParam)) {
      params.push(outcomeParam);
      conditions.push(`pvl.outcome = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(b.business_name ILIKE $${idx} OR au.email ILIKE $${idx} OR COALESCE(fl.title, '') ILIKE $${idx} OR COALESCE(o.order_number, pvl.reservation_id::text, '') ILIKE $${idx})`
      );
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM pickup_verification_logs pvl
       JOIN businesses b ON b.id = pvl.business_id
       JOIN users au ON au.id = pvl.attempted_by_user_id
       LEFT JOIN reservations r ON r.id = pvl.reservation_id
       LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN orders o ON o.id = pvl.order_id
       ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         pvl.id,
         b.business_name,
         au.email AS actor_email,
         pvl.reservation_id,
         pvl.order_id,
         o.order_number,
         COALESCE(
           fl.title,
           (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = pvl.order_id)
         ) AS listing_title,
         pvl.outcome,
         pvl.created_at
       FROM pickup_verification_logs pvl
       JOIN businesses b ON b.id = pvl.business_id
       JOIN users au ON au.id = pvl.attempted_by_user_id
       LEFT JOIN reservations r ON r.id = pvl.reservation_id
       LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN orders o ON o.id = pvl.order_id
       ${whereClause}
       ORDER BY pvl.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        businessName: row.business_name,
        actorEmail: row.actor_email,
        reservationId: row.reservation_id,
        orderId: row.order_id,
        orderNumber: row.order_number,
        listingTitle: row.listing_title,
        outcome: row.outcome,
        createdAt: row.created_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getAdminAnalytics(req, res, next) {
  try {
    await expireOverdueReservations();
    const reg = buildRegionFilter(req.query, "b", 1);
    const summaryRes = await queryDb(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = FALSE) AS total_customers,
         (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = FALSE AND is_active = TRUE) AS active_customers,
         (SELECT COUNT(*) FROM businesses b WHERE ${reg.clause}) AS total_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'PENDING' AND ${reg.clause}) AS pending_approvals,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND ${reg.clause}) AS approved_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'REJECTED' AND ${reg.clause}) AS rejected_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.is_suspended = TRUE AND ${reg.clause}) AS suspended_businesses,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE ${reg.clause}) AS total_listings,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE fl.status = 'ACTIVE' AND fl.pickup_end_at > NOW() AND ${reg.clause}) AS active_listings,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE fl.status = 'MODERATED' AND ${reg.clause}) AS moderated_listings,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE ${reg.clause}) AS total_orders,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND ${reg.clause}) AS open_count,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'COMPLETED' AND ${reg.clause}) AS completed_count,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status IN ('CANCELLED', 'REJECTED') AND ${reg.clause}) AS cancelled_count,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'EXPIRED' AND ${reg.clause}) AS expired_count,
         (SELECT COALESCE(SUM(oi.quantity), 0)
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS portions_rescued,
         (SELECT COALESCE(SUM(o.savings_cents), 0)
          FROM orders o JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS total_savings_cents,
         (SELECT COALESCE(SUM(o.subtotal_cents), 0)
          FROM orders o JOIN businesses b ON b.id = o.business_id
          WHERE o.status = 'COMPLETED' AND ${reg.clause}
         ) AS completed_revenue_cents`,
      reg.params
    );
    const dailyRes = await queryDb(
      `SELECT
         d::date::text AS day,
         (SELECT COUNT(*) FROM users u WHERE u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = FALSE AND u.created_at >= d AND u.created_at < d + INTERVAL '1 day') AS new_customers,
         (SELECT COUNT(*) FROM businesses b WHERE b.created_at >= d AND b.created_at < d + INTERVAL '1 day' AND ${reg.clause}) AS new_businesses,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.created_at >= d AND o.created_at < d + INTERVAL '1 day' AND ${reg.clause}) AS reservations_count,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'COMPLETED' AND o.completed_at >= d AND o.completed_at < d + INTERVAL '1 day' AND ${reg.clause}) AS completed_count,
         (SELECT COALESCE(SUM(o.subtotal_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE o.status = 'COMPLETED' AND o.completed_at >= d AND o.completed_at < d + INTERVAL '1 day' AND ${reg.clause}) AS revenue_cents
       FROM generate_series((CURRENT_DATE - INTERVAL '13 days')::date, CURRENT_DATE, INTERVAL '1 day') AS d
       ORDER BY d ASC`,
      reg.params
    );
    const categoriesRes = await queryDb(
      `SELECT
         fl.category,
         COUNT(DISTINCT fl.id) AS listing_count,
         COALESCE(SUM(fl.total_quantity), 0) AS portions_total,
         COALESCE((
           SELECT SUM(oi.quantity)
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           JOIN food_listings fl2 ON fl2.id = oi.listing_id
           JOIN businesses b2 ON b2.id = fl2.business_id
           WHERE fl2.category = fl.category AND o.status = 'COMPLETED'
         ), 0) AS completed_portions,
         COALESCE((
           SELECT SUM(oi.line_total_cents)
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           JOIN food_listings fl2 ON fl2.id = oi.listing_id
           WHERE fl2.category = fl.category AND o.status = 'COMPLETED'
         ), 0) AS revenue_cents
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       WHERE ${reg.clause}
       GROUP BY fl.category
       ORDER BY listing_count DESC, fl.category ASC`,
      reg.params
    );
    const s = summaryRes.rows[0];
    res.status(200).json({
      summary: {
        totalCustomers: Number(s?.total_customers || 0),
        activeCustomers: Number(s?.active_customers || 0),
        totalBusinesses: Number(s?.total_businesses || 0),
        pendingApprovals: Number(s?.pending_approvals || 0),
        approvedBusinesses: Number(s?.approved_businesses || 0),
        rejectedBusinesses: Number(s?.rejected_businesses || 0),
        suspendedBusinesses: Number(s?.suspended_businesses || 0),
        totalListings: Number(s?.total_listings || 0),
        activeListings: Number(s?.active_listings || 0),
        moderatedListings: Number(s?.moderated_listings || 0),
        totalReservations: Number(s?.total_orders || 0),
        reservedCount: Number(s?.open_count || 0),
        completedCount: Number(s?.completed_count || 0),
        cancelledCount: Number(s?.cancelled_count || 0),
        expiredCount: Number(s?.expired_count || 0),
        portionsRescued: Number(s?.portions_rescued || 0),
        totalSavingsCents: Number(s?.total_savings_cents || 0),
        completedRevenueCents: Number(s?.completed_revenue_cents || 0)
      },
      dailySeries: dailyRes.rows.map((row) => ({
        day: row.day,
        newCustomers: Number(row.new_customers || 0),
        newBusinesses: Number(row.new_businesses || 0),
        reservationsCount: Number(row.reservations_count || 0),
        completedCount: Number(row.completed_count || 0),
        revenueCents: Number(row.revenue_cents || 0)
      })),
      categories: categoriesRes.rows.map((row) => ({
        category: row.category,
        listingCount: Number(row.listing_count || 0),
        portionsTotal: Number(row.portions_total || 0),
        completedPortions: Number(row.completed_portions || 0),
        revenueCents: Number(row.revenue_cents || 0)
      }))
    });
  } catch (err) {
    next(err);
  }
}

// server/controllers/adminOpsController.ts
init_db();

// server/services/rajaLaunchSeedService.ts
init_db();
init_env();
import crypto8 from "crypto";
var DEMO_TINY_PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
var DEMO_TINY_PDF_DATA_URL = "data:application/pdf;base64," + Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n",
  "utf8"
).toString("base64");
async function ensureServiceUser(client, email, fullName, role, isDemo = false) {
  const existing = await client.query(
    `SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
    [email]
  );
  if (existing.rows[0]?.id) {
    await client.query(
      `UPDATE users SET full_name = $1, is_active = TRUE, is_demo = $2 WHERE id = $3`,
      [fullName, isDemo, existing.rows[0].id]
    );
    return existing.rows[0].id;
  }
  const randomPwd = crypto8.randomBytes(32).toString("hex");
  const hash = await hashPassword(randomPwd);
  const ins = await client.query(
    `INSERT INTO users (email, password_hash, full_name, role, is_active, is_demo)
     VALUES ($1, $2, $3, $4, TRUE, $5)
     RETURNING id`,
    [email, hash, fullName, role, isDemo]
  );
  return ins.rows[0].id;
}
async function ensureDemoEnvironmentInternal(resetExisting) {
  let seedStep = "start";
  try {
    return await withTransaction(async (client) => {
      seedStep = "ensure_users";
      const [
        demoCustomerId,
        demoCustomer2Id,
        demoOwner1Id,
        demoOwner2Id,
        demoOwnerPendingId,
        demoAdminId
      ] = await Promise.all([
        ensureServiceUser(client, "demo-customer@tavlo.local", "[DEMO] Aarav Sharma", "CUSTOMER", true),
        ensureServiceUser(client, "demo-customer-2@tavlo.local", "[DEMO] Priya Reddy", "CUSTOMER", true),
        ensureServiceUser(client, "demo-partner@tavlo.local", "Hukumpeta Demo Kitchen Operator", "BUSINESS", true),
        ensureServiceUser(client, "demo-partner-2@tavlo.local", "Godavari Demo Tiffin Operator", "BUSINESS", true),
        ensureServiceUser(client, "demo-partner-pending@tavlo.local", "Danavaipeta Demo Sweets Owner", "BUSINESS", true),
        ensureServiceUser(client, "demo-admin@tavlo.local", "[DEMO] Platform Ops Admin", "ADMIN", true)
      ]);
      const hasSandboxTableRes = await client.query(
        `SELECT to_regclass('public.demo_sandbox_state') AS ok`
      );
      const hasSandboxTable = Boolean(hasSandboxTableRes.rows[0]?.ok);
      seedStep = "customer_profiles";
      await client.query(
        `INSERT INTO customer_profiles (
         user_id, phone, preferred_neighborhood, country, state, district, city, area,
         postal_code, latitude, longitude, search_radius_km, dietary_preferences
       )
       VALUES ($1, '+91 98480 11223', 'Hukumpeta', 'India', 'Andhra Pradesh', 'East Godavari', 'Rajahmundry', 'Hukumpeta', '533107', 17.0020, 81.8110, 10, ARRAY['Vegetarian'])
       ON CONFLICT (user_id) DO UPDATE SET
         preferred_neighborhood = EXCLUDED.preferred_neighborhood,
         city = EXCLUDED.city,
         area = EXCLUDED.area,
         latitude = EXCLUDED.latitude,
         longitude = EXCLUDED.longitude`,
        [demoCustomerId]
      );
      await client.query(
        `INSERT INTO customer_profiles (
         user_id, phone, preferred_neighborhood, country, state, district, city, area,
         postal_code, latitude, longitude, search_radius_km, dietary_preferences
       )
       VALUES ($1, '+91 98480 44556', 'Morampudi', 'India', 'Andhra Pradesh', 'East Godavari', 'Rajahmundry', 'Morampudi', '533103', 16.9955, 81.8070, 10, ARRAY['Vegetarian'])
       ON CONFLICT (user_id) DO UPDATE SET
         preferred_neighborhood = EXCLUDED.preferred_neighborhood,
         city = EXCLUDED.city,
         area = EXCLUDED.area`,
        [demoCustomer2Id]
      );
      await client.query(
        `INSERT INTO user_referral_codes (user_id, code) VALUES ($1, 'TVL-DEMO-RJM')
       ON CONFLICT (user_id) DO UPDATE SET code = EXCLUDED.code`,
        [demoCustomerId]
      );
      await client.query(
        `INSERT INTO user_referral_codes (user_id, code) VALUES ($1, 'TVL-DEMO-PRIYA')
       ON CONFLICT (user_id) DO UPDATE SET code = EXCLUDED.code`,
        [demoCustomer2Id]
      );
      async function upsertDemoBiz(cfg) {
        const existing = await client.query(
          `SELECT id FROM businesses WHERE owner_user_id = $1 LIMIT 1`,
          [cfg.ownerUserId]
        );
        if (existing.rows[0]?.id) {
          await client.query(
            `UPDATE businesses
           SET business_name = $1,
               display_name = $2,
               category = $3,
               description = $4,
               contact_phone = $5,
               fssai_license_number = $6,
               street_address = $7,
               pickup_street_address = $7,
               neighborhood = $8,
               area = $8,
               city = $9,
               district = 'East Godavari',
               state = 'Andhra Pradesh',
               country = 'India',
               postal_code = $10,
               landmark = $11,
               latitude = $12,
               longitude = $13,
               pickup_latitude = $12,
               pickup_longitude = $13,
               pickup_instructions = $14,
               approval_status = $15,
               reviewed_by_admin_id = CASE WHEN $15 = 'APPROVED' THEN $18::uuid ELSE NULL END,
               reviewed_at = CASE WHEN $15 = 'APPROVED' THEN NOW() ELSE NULL END,
               verification_status = $16,
               is_suspended = FALSE,
               suspended_by_admin_id = NULL,
               suspended_at = NULL,
               suspension_reason = NULL,
               rejection_reason = NULL,
               is_demo = TRUE,
               location_verification_status = 'ADMIN_VERIFIED',
               geocode_source = 'DEMO_SIMULATED'
           WHERE id = $17`,
            [
              cfg.businessName,
              cfg.displayName,
              cfg.category,
              cfg.description,
              cfg.phone,
              cfg.fssai,
              cfg.streetAddress,
              cfg.area,
              cfg.city,
              cfg.postalCode,
              cfg.landmark,
              cfg.lat,
              cfg.lng,
              cfg.pickupInstructions,
              cfg.approvalStatus,
              cfg.verificationStatus,
              existing.rows[0].id,
              demoAdminId
            ]
          );
          return existing.rows[0].id;
        }
        const ins = await client.query(
          `INSERT INTO businesses (
           owner_user_id, business_name, display_name, category, description,
           contact_phone, fssai_license_number, street_address, pickup_street_address,
           neighborhood, area, city, district, state, country, postal_code, landmark,
           latitude, longitude, pickup_latitude, pickup_longitude,
           pickup_instructions, approval_status, reviewed_by_admin_id, reviewed_at,
           verification_status, is_demo, location_verification_status, geocode_source
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $8,
           $9, $9, $10, 'East Godavari', 'Andhra Pradesh', 'India', $11, $12,
           $13, $14, $13, $14,
           $15, $16, $17::uuid, CASE WHEN $16 = 'APPROVED' THEN NOW() ELSE NULL END,
           $18, TRUE, 'ADMIN_VERIFIED', 'DEMO_SIMULATED'
         )
         RETURNING id`,
          [
            cfg.ownerUserId,
            cfg.businessName,
            cfg.displayName,
            cfg.category,
            cfg.description,
            cfg.phone,
            cfg.fssai,
            cfg.streetAddress,
            cfg.area,
            cfg.city,
            cfg.postalCode,
            cfg.landmark,
            cfg.lat,
            cfg.lng,
            cfg.pickupInstructions,
            cfg.approvalStatus,
            cfg.approvalStatus === "APPROVED" ? demoAdminId : null,
            cfg.verificationStatus
          ]
        );
        return ins.rows[0].id;
      }
      seedStep = "upsert_demo_biz_1";
      const demoBusinessId = await upsertDemoBiz({
        ownerUserId: demoOwner1Id,
        businessName: "Hukumpeta Demo Kitchen & Bakery (Simulated)",
        displayName: "Hukumpeta Demo Kitchen & Bakery",
        category: "Bakery & Desserts",
        description: "Simulated flagship TAVLO demo partner in Hukumpeta, Rajahmundry showcasing bakery boxes, snacks, dairy packs, and pickup code workflows.",
        phone: "+91 883 240 0101",
        fssai: "99900011122201",
        streetAddress: "Simulated Demo Counter, Near NH-16, Hukumpeta",
        area: "Hukumpeta",
        city: "Rajahmundry",
        postalCode: "533107",
        landmark: "Near Aditya Nagar / NH-16 Demo Marker",
        lat: 17.0021,
        lng: 81.8122,
        approvalStatus: "APPROVED",
        verificationStatus: "VERIFIED",
        pickupInstructions: "DEMO ONLY \u2014 Present your simulated TVL pickup code at the main bakery counter."
      });
      const demoBusiness2Id = await upsertDemoBiz({
        ownerUserId: demoOwner2Id,
        businessName: "Godavari Demo Tiffin House (Simulated)",
        displayName: "Godavari Demo Tiffin House",
        category: "Meals & Ready to Eat",
        description: "Simulated Andhra meals, biryani parcels, and festive Godavari sweet boxes in Morampudi, Rajahmundry.",
        phone: "+91 883 240 0202",
        fssai: "99900011122202",
        streetAddress: "14-22 Morampudi Junction Road, Morampudi",
        area: "Morampudi",
        city: "Rajahmundry",
        postalCode: "533103",
        landmark: "Opposite Morampudi Demo Bus Stop",
        lat: 16.9968,
        lng: 81.8082,
        approvalStatus: "APPROVED",
        verificationStatus: "VERIFIED",
        pickupInstructions: "DEMO ONLY \u2014 Collect meal parcels at the dedicated TAVLO pickup window."
      });
      const demoBusinessPendingId = await upsertDemoBiz({
        ownerUserId: demoOwnerPendingId,
        businessName: "Danavaipeta Demo Sweets (Pending Review)",
        displayName: "Danavaipeta Demo Sweets",
        category: "Sweets & Confectionery",
        description: "Simulated pending partner onboarding application awaiting Admin Demo compliance document verification and store approval.",
        phone: "+91 883 240 0303",
        fssai: "99900011122203",
        streetAddress: "45-8 Main Market Lane, Danavaipeta",
        area: "Danavaipeta",
        city: "Rajahmundry",
        postalCode: "533103",
        landmark: "Danavaipeta Park Road",
        lat: 17.0045,
        lng: 81.7932,
        approvalStatus: "PENDING",
        verificationStatus: "DOCUMENTS_SUBMITTED",
        pickupInstructions: "Counter pickup inside Danavaipeta Demo Sweets."
      });
      const checkCounts = await client.query(
        `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE is_demo = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
         (SELECT COUNT(*) FROM orders WHERE is_demo = TRUE) AS orders_cnt,
         ${hasSandboxTable ? `(SELECT COUNT(*) FROM demo_sandbox_state)` : "0"} AS sandbox_cnt`
      );
      const needsFullSeed = resetExisting || Number(checkCounts.rows[0]?.active_listings || 0) < 3 || Number(checkCounts.rows[0]?.orders_cnt || 0) === 0 || hasSandboxTable && Number(checkCounts.rows[0]?.sandbox_cnt || 0) === 0;
      const catsRes = await client.query(
        `SELECT id, name FROM categories WHERE is_active = TRUE`
      );
      const catIdMap = new Map(catsRes.rows.map((c) => [c.name.toLowerCase(), c.id]));
      const demoCatalogue = [
        {
          key: "demo-cat-andhra-thali",
          bizId: demoBusiness2Id,
          title: "Demo Andhra Veg Thali (Regular Catalogue)",
          category: "Meals & Ready to Eat",
          unitSize: "Full Meal Box",
          priceCents: 18e3,
          desc: "Simulated regular menu reference item (not live surplus).",
          img: "/assets/images/cat_andhra_meals-960.jpg"
        },
        {
          key: "demo-cat-aloo-puffs",
          bizId: demoBusinessId,
          title: "Demo Masala Aloo Puffs (Regular Catalogue)",
          category: "Bakery & Desserts",
          unitSize: "Pack of 4",
          priceCents: 12e3,
          desc: "Simulated regular bakery reference item (not live surplus).",
          img: "/assets/images/cat_indian_bakery-960.jpg"
        },
        {
          key: "demo-cat-sweets-box",
          bizId: demoBusiness2Id,
          title: "Demo Festive Laddu & Kaja Assortment (Regular Catalogue)",
          category: "Sweets & Confectionery",
          unitSize: "500 g box",
          priceCents: 32e3,
          desc: "Simulated regular sweet box reference item (not live surplus).",
          img: "/assets/images/cat_andhra_snacks_sweets-960.jpg"
        }
      ];
      seedStep = "catalogue_items";
      for (const c of demoCatalogue) {
        await client.query(
          `INSERT INTO product_catalogue_items (
           canonical_key, business_id, title, category, category_id,
           description, unit_size, price_cents, currency,
           source_provenance, image_url, is_demo, is_available
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, 'INR', 'DEMO_SIMULATED', $9, TRUE, TRUE)
         ON CONFLICT (canonical_key) DO UPDATE SET
           business_id = EXCLUDED.business_id,
           category_id = EXCLUDED.category_id,
           is_demo = TRUE`,
          [
            c.key,
            c.bizId,
            c.title,
            c.category,
            catIdMap.get(c.category.toLowerCase()) || null,
            c.desc,
            c.unitSize,
            c.priceCents,
            c.img
          ]
        );
      }
      if (needsFullSeed) {
        seedStep = "cleanup_demo";
        await client.query(
          `DELETE FROM pickup_verification_logs
         WHERE is_demo = TRUE
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)
            OR order_id IN (SELECT id FROM orders WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))
            OR reservation_id IN (SELECT id FROM reservations WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM points_ledger
         WHERE is_demo = TRUE
            OR user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR order_id IN (SELECT id FROM orders WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM support_ticket_attachments
         WHERE ticket_id IN (SELECT id FROM support_tickets WHERE is_demo = TRUE OR creator_user_id IN (SELECT id FROM users WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM support_ticket_messages
         WHERE ticket_id IN (SELECT id FROM support_tickets WHERE is_demo = TRUE OR creator_user_id IN (SELECT id FROM users WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM support_tickets
         WHERE is_demo = TRUE OR creator_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)`
        );
        await client.query(
          `DELETE FROM notifications
         WHERE is_demo = TRUE OR user_id IN (SELECT id FROM users WHERE is_demo = TRUE)`
        );
        await client.query(`DELETE FROM platform_announcements WHERE is_demo = TRUE`);
        await client.query(
          `DELETE FROM cart_items
         WHERE customer_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM saved_listings
         WHERE user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM followed_businesses
         WHERE user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`
        );
        await client.query(
          `DELETE FROM recently_viewed_listings
         WHERE user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM pickup_codes
         WHERE reservation_id IN (SELECT id FROM reservations WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`
        );
        await client.query(
          `DELETE FROM order_status_history
         WHERE order_id IN (SELECT id FROM orders WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM order_items
         WHERE order_id IN (SELECT id FROM orders WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM reservations
         WHERE is_demo = TRUE
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)
            OR listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM orders
         WHERE is_demo = TRUE
            OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)
            OR customer_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)`
        );
        await client.query(
          `DELETE FROM product_variants
         WHERE listing_id IN (SELECT id FROM food_listings WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE))`
        );
        await client.query(
          `DELETE FROM food_listings
         WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`
        );
        await client.query(
          `DELETE FROM business_verification_documents
         WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`
        );
        await client.query(
          `DELETE FROM business_branches
         WHERE is_demo = TRUE OR business_id IN (SELECT id FROM businesses WHERE is_demo = TRUE)`
        );
        await client.query(
          `DELETE FROM referral_redemptions
         WHERE referrer_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)
            OR referred_user_id IN (SELECT id FROM users WHERE is_demo = TRUE)`
        );
        await client.query(`DELETE FROM admin_audit_logs WHERE is_demo = TRUE`);
        await client.query(`DELETE FROM city_waitlist_requests WHERE is_demo = TRUE`);
        seedStep = "branches";
        const branch1Res = await client.query(
          `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city,
           district, state, country, postal_code, landmark, latitude, longitude,
           operating_hours, pickup_instructions, is_primary, is_active, is_demo
         )
         VALUES (
           $1, 'Hukumpeta Main Bakery Counter', '+91 883 240 0101',
           'Simulated Demo Counter, Near NH-16, Hukumpeta', 'Hukumpeta', 'Rajahmundry',
           'East Godavari', 'Andhra Pradesh', 'India', '533107', 'NH-16 Service Road',
           17.0021, 81.8122, '08:00 AM - 10:00 PM', 'Ask for the TAVLO Demo pickup shelf.', TRUE, TRUE, TRUE
         )
         RETURNING id`,
          [demoBusinessId]
        );
        const branch1Id = branch1Res.rows[0].id;
        await client.query(
          `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city,
           district, state, country, postal_code, landmark, latitude, longitude,
           operating_hours, pickup_instructions, is_primary, is_active, is_demo
         )
         VALUES (
           $1, 'NH-16 Evening Express Kiosk', '+91 883 240 0102',
           'Plot 9, Aditya Nagar Corner, Hukumpeta', 'Hukumpeta', 'Rajahmundry',
           'East Godavari', 'Andhra Pradesh', 'India', '533107', 'Aditya Nagar Arch',
           17.0031, 81.8134, '04:00 PM - 09:30 PM', 'Express counter beside billing desk.', FALSE, TRUE, TRUE
         )`,
          [demoBusinessId]
        );
        const branch2Res = await client.query(
          `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city,
           district, state, country, postal_code, landmark, latitude, longitude,
           operating_hours, pickup_instructions, is_primary, is_active, is_demo
         )
         VALUES (
           $1, 'Morampudi Main Kitchen', '+91 883 240 0202',
           '14-22 Morampudi Junction Road, Morampudi', 'Morampudi', 'Rajahmundry',
           'East Godavari', 'Andhra Pradesh', 'India', '533103', 'Morampudi Junction',
           16.9968, 81.8082, '11:00 AM - 10:00 PM', 'Pickup counter on ground floor.', TRUE, TRUE, TRUE
         )
         RETURNING id`,
          [demoBusiness2Id]
        );
        const branch2Id = branch2Res.rows[0].id;
        seedStep = "verification_docs";
        if (isPersistentStorageConfigured()) {
          const doc1 = await storePrivateVerificationDocument({
            businessId: demoBusinessId,
            dataUrl: DEMO_TINY_PDF_DATA_URL,
            originalFilename: "demo-hukumpeta-fssai-license.pdf"
          });
          await client.query(
            `INSERT INTO business_verification_documents (
             business_id, document_type, document_number, storage_key, original_filename,
             mime_type, file_size_bytes, status, review_notes, reviewed_by_admin_id, reviewed_at, is_demo
           )
           VALUES ($1, 'FSSAI_CERTIFICATE', '99900011122201', $2, $3, $4, $5, 'VERIFIED', 'Verified in demo sandbox baseline.', $6, NOW(), TRUE)`,
            [demoBusinessId, doc1.storageKey, doc1.originalFilename, doc1.mimeType, doc1.fileSizeBytes, demoAdminId]
          );
          const docPendingFssai = await storePrivateVerificationDocument({
            businessId: demoBusinessPendingId,
            dataUrl: DEMO_TINY_PDF_DATA_URL,
            originalFilename: "danavaipeta-sweets-fssai.pdf"
          });
          await client.query(
            `INSERT INTO business_verification_documents (
             business_id, document_type, document_number, storage_key, original_filename,
             mime_type, file_size_bytes, status, is_demo
           )
           VALUES ($1, 'FSSAI_CERTIFICATE', '99900011122203', $2, $3, $4, $5, 'UPLOADED', TRUE)`,
            [
              demoBusinessPendingId,
              docPendingFssai.storageKey,
              docPendingFssai.originalFilename,
              docPendingFssai.mimeType,
              docPendingFssai.fileSizeBytes
            ]
          );
          const docPendingPhoto = await storePrivateVerificationDocument({
            businessId: demoBusinessPendingId,
            dataUrl: DEMO_TINY_PNG_DATA_URL,
            originalFilename: "danavaipeta-storefront.png"
          });
          await client.query(
            `INSERT INTO business_verification_documents (
             business_id, document_type, document_number, storage_key, original_filename,
             mime_type, file_size_bytes, status, is_demo
           )
           VALUES ($1, 'STOREFRONT_PHOTO', 'STORE-DNV-01', $2, $3, $4, $5, 'UPLOADED', TRUE)`,
            [
              demoBusinessPendingId,
              docPendingPhoto.storageKey,
              docPendingPhoto.originalFilename,
              docPendingPhoto.mimeType,
              docPendingPhoto.fileSizeBytes
            ]
          );
        }
        const now = Date.now();
        const pickupStart = new Date(now + 15 * 60 * 1e3).toISOString();
        const pickupEnd = new Date(now + 6 * 60 * 60 * 1e3).toISOString();
        const useBy = new Date(now + 10 * 60 * 60 * 1e3).toISOString();
        const seedListings = [
          {
            bizId: demoBusinessId,
            branchId: branch1Id,
            sku: "DEMO-BKR-001",
            title: "[DEMO] Hukumpeta Evening Bakery Surplus Box",
            category: "Bakery & Desserts",
            unit: "box",
            unitSize: "600 g",
            orig: 24e3,
            surp: 9900,
            qty: 6,
            status: "ACTIVE",
            featured: true,
            img: "/assets/images/cat_indian_bakery-960.jpg",
            allergens: "Wheat, Dairy",
            dietary: ["Vegetarian"],
            desc: "DEMO ONLY: Fresh end-of-day masala aloo puffs, milk bread, and butter biscuits from Hukumpeta Demo Kitchen.",
            hasVariants: true
          },
          {
            bizId: demoBusinessId,
            branchId: branch1Id,
            sku: "DEMO-SNK-002",
            title: "[DEMO] Evening Punugulu, Samosa & Sweets Saver Pack",
            category: "Surplus Combos & Food Boxes",
            unit: "box",
            unitSize: "500 g",
            orig: 2e4,
            surp: 8500,
            qty: 8,
            status: "ACTIVE",
            featured: true,
            img: "/assets/images/cat_andhra_snacks_sweets-960.jpg",
            allergens: "Wheat, Cashews",
            dietary: ["Vegetarian"],
            desc: "DEMO ONLY: Festive snack and sweet saver bundle for testing multi-item cart checkout.",
            hasVariants: false
          },
          {
            bizId: demoBusinessId,
            branchId: branch1Id,
            sku: "DEMO-DRY-003",
            title: "[DEMO] Artisanal Paneer & Curd Dairy Pack",
            category: "Dairy & Eggs",
            unit: "pack",
            unitSize: "400 g",
            orig: 16e3,
            surp: 7500,
            qty: 4,
            status: "ACTIVE",
            featured: false,
            img: "/assets/images/cat_dairy_market-960.jpg",
            allergens: "Dairy",
            dietary: ["Vegetarian"],
            desc: "DEMO ONLY: Same-day fresh paneer block and set curd pack chilled for pickup.",
            hasVariants: false
          },
          {
            bizId: demoBusinessId,
            branchId: branch1Id,
            sku: "DEMO-BEV-004",
            title: "[DEMO] Filter Coffee & Rusk Morning Combo",
            category: "Beverages",
            unit: "combo",
            unitSize: "2 Cups + 6 Rusks",
            orig: 14e3,
            surp: 6e3,
            qty: 5,
            status: "PAUSED",
            featured: false,
            img: "/assets/images/cat_indian_bakery-960.jpg",
            allergens: "Wheat, Dairy",
            dietary: ["Vegetarian"],
            desc: "DEMO ONLY: Paused listing ready to test Unpause / Stock Adjustment inside Business Demo.",
            hasVariants: false
          },
          {
            bizId: demoBusinessId,
            branchId: branch1Id,
            sku: "DEMO-DRF-005",
            title: "[DEMO] Weekend Plum Cake Draft Bundle",
            category: "Bakery & Desserts",
            unit: "box",
            unitSize: "500 g",
            orig: 28e3,
            surp: 12e3,
            qty: 3,
            status: "DRAFT",
            featured: false,
            img: "/assets/images/cat_indian_bakery-960.jpg",
            allergens: "Wheat, Nuts, Dairy",
            dietary: ["Vegetarian"],
            desc: "DEMO ONLY: Draft surplus bundle ready to publish or duplicate.",
            hasVariants: false
          },
          {
            bizId: demoBusiness2Id,
            branchId: branch2Id,
            sku: "DEMO-MEL-006",
            title: "[DEMO] Andhra Meals & Biryani Surplus Parcel",
            category: "Meals & Ready to Eat",
            unit: "parcel",
            unitSize: "1 Meal Box",
            orig: 22e3,
            surp: 10500,
            qty: 5,
            status: "ACTIVE",
            featured: true,
            img: "/assets/images/cat_andhra_meals-960.jpg",
            allergens: "Dairy",
            dietary: ["Halal"],
            desc: "DEMO ONLY: Freshly packed Andhra curry, pappu, pulihora, and dum biryani parcel.",
            hasVariants: false
          },
          {
            bizId: demoBusiness2Id,
            branchId: branch2Id,
            sku: "DEMO-SWT-007",
            title: "[DEMO] Godavari Pootharekulu & Dry Fruit Sweet Box",
            category: "Sweets & Confectionery",
            unit: "box",
            unitSize: "400 g",
            orig: 3e4,
            surp: 14e3,
            qty: 7,
            status: "ACTIVE",
            featured: true,
            img: "/assets/images/cat_andhra_snacks_sweets-960.jpg",
            allergens: "Ghee, Cashews, Almonds",
            dietary: ["Vegetarian"],
            desc: "DEMO ONLY: Atreyapuram-style bellam pootharekulu and kaju barfi assortment.",
            hasVariants: false
          }
        ];
        const insertedListingIds = [];
        let defaultVariantId = null;
        seedStep = "listings";
        for (const l of seedListings) {
          const catId = catIdMap.get(l.category.toLowerCase()) || null;
          const lRes = await client.query(
            `INSERT INTO food_listings (
             business_id, branch_id, sku, title, category, category_id, unit_of_measure, unit_size,
             dietary_labels, description, allergens, handling_notes,
             use_by_at, image_url, original_price_cents, surplus_price_cents,
             total_quantity, remaining_quantity, pickup_start_at, pickup_end_at,
             status, is_featured, is_demo
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8,
             $9, $10, $11, 'Simulated demo parcel \u2014 test checkout and pickup verification.',
             $12, $13, $14::bigint, $15::bigint,
             $16, $16, $17, $18,
             $19, $20, TRUE
           )
           RETURNING id`,
            [
              l.bizId,
              l.branchId,
              l.sku,
              l.title,
              l.category,
              catId,
              l.unit,
              l.unitSize,
              l.dietary,
              l.desc,
              l.allergens,
              useBy,
              l.img,
              l.orig,
              l.surp,
              l.qty,
              pickupStart,
              pickupEnd,
              l.status,
              l.featured
            ]
          );
          const newLid = lRes.rows[0].id;
          insertedListingIds.push(newLid);
          if (l.hasVariants) {
            const v1 = await client.query(
              `INSERT INTO product_variants (
               listing_id, variant_label, unit_size, sku,
               original_price_cents, surplus_price_cents,
               total_quantity, remaining_quantity, is_default, is_active
             )
             VALUES ($1, 'Standard Box', '600 g', 'DEMO-BKR-001-STD', 24000, 9900, 4, 4, TRUE, TRUE)
             RETURNING id`,
              [newLid]
            );
            defaultVariantId = v1.rows[0].id;
            await client.query(
              `INSERT INTO product_variants (
               listing_id, variant_label, unit_size, sku,
               original_price_cents, surplus_price_cents,
               total_quantity, remaining_quantity, is_default, is_active
             )
             VALUES ($1, 'Family Box', '1 kg', 'DEMO-BKR-001-FAM', 38000, 15900, 2, 2, FALSE, TRUE)`,
              [newLid]
            );
          }
        }
        const [listing1Id, listing2Id, listing3Id, , , listing6Id] = insertedListingIds;
        seedStep = "orders";
        const readyCode = "TVL-DMRD01";
        const readyOrderRes = await client.query(
          `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id,
           status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents,
           pickup_start_at, pickup_end_at, pickup_code_hash, pickup_code_ciphertext,
           confirmed_at, ready_at, is_demo
         )
         VALUES (
           'TVL-DEMO-READY1', $1, $2, $3,
           'READY_FOR_PICKUP', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP',
           9900, 24000, 14100,
           $4, $5, $6, $7,
           NOW() - INTERVAL '20 minutes', NOW() - INTERVAL '10 minutes', TRUE
         )
         RETURNING id`,
          [
            demoCustomerId,
            demoBusinessId,
            branch1Id,
            pickupStart,
            pickupEnd,
            hashDemoPickupCode(demoBusinessId, readyCode),
            encryptDemoPickupCode(readyCode)
          ]
        );
        const readyOrderId = readyOrderRes.rows[0].id;
        await client.query(
          `INSERT INTO order_items (
           order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot,
           quantity, unit_price_cents, original_price_cents, line_total_cents
         )
         VALUES ($1, $2, $3, '[DEMO] Hukumpeta Evening Bakery Surplus Box', 'Standard Box', '600 g', 1, 9900, 24000, 9900)`,
          [readyOrderId, listing1Id, defaultVariantId]
        );
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES
           ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Simulated demo order placed'),
           ($1, 'PLACED', 'READY_FOR_PICKUP', $3, 'BUSINESS', 'Packed and ready for counter verification with TVL-DMRD01')`,
          [readyOrderId, demoCustomerId, demoOwner1Id]
        );
        const placedCode = "TVL-DMNW02";
        const placedOrderRes = await client.query(
          `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id,
           status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents,
           pickup_start_at, pickup_end_at, pickup_code_hash, pickup_code_ciphertext, is_demo
         )
         VALUES (
           'TVL-DEMO-NEW02', $1, $2, $3,
           'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP',
           8500, 20000, 11500,
           $4, $5, $6, $7, TRUE
         )
         RETURNING id`,
          [
            demoCustomerId,
            demoBusinessId,
            branch1Id,
            pickupStart,
            pickupEnd,
            hashDemoPickupCode(demoBusinessId, placedCode),
            encryptDemoPickupCode(placedCode)
          ]
        );
        const placedOrderId = placedOrderRes.rows[0].id;
        await client.query(
          `INSERT INTO order_items (
           order_id, listing_id, title_snapshot, unit_snapshot,
           quantity, unit_price_cents, original_price_cents, line_total_cents
         )
         VALUES ($1, $2, '[DEMO] Evening Punugulu, Samosa & Sweets Saver Pack', '500 g', 1, 8500, 20000, 8500)`,
          [placedOrderId, listing2Id]
        );
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Simulated demo order placed')`,
          [placedOrderId, demoCustomerId]
        );
        const doneCode = "TVL-DMDN03";
        const doneOrderRes = await client.query(
          `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id,
           status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents,
           pickup_start_at, pickup_end_at, pickup_code_hash, pickup_code_ciphertext,
           confirmed_at, ready_at, completed_at, pickup_code_consumed_at, pickup_verified_by_user_id, is_demo
         )
         VALUES (
           'TVL-DEMO-DONE3', $1, $2, $3,
           'COMPLETED', 'PAY_AT_PICKUP', 'COLLECTED',
           7500, 16000, 8500,
           NOW() - INTERVAL '3 hours', NOW() - INTERVAL '1 hour', $4, $5,
           NOW() - INTERVAL '2 hours 50 minutes', NOW() - INTERVAL '2 hours 30 minutes',
           NOW() - INTERVAL '2 hours', NOW() - INTERVAL '2 hours', $6, TRUE
         )
         RETURNING id`,
          [
            demoCustomerId,
            demoBusinessId,
            branch1Id,
            hashDemoPickupCode(demoBusinessId, doneCode),
            encryptDemoPickupCode(doneCode),
            demoOwner1Id
          ]
        );
        const doneOrderId = doneOrderRes.rows[0].id;
        await client.query(
          `INSERT INTO order_items (
           order_id, listing_id, title_snapshot, unit_snapshot,
           quantity, unit_price_cents, original_price_cents, line_total_cents
         )
         VALUES ($1, $2, '[DEMO] Artisanal Paneer & Curd Dairy Pack', '400 g', 1, 7500, 16000, 7500)`,
          [doneOrderId, listing3Id]
        );
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES
           ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Simulated demo order placed'),
           ($1, 'PLACED', 'COMPLETED', $3, 'BUSINESS', 'Verified counter pickup code and collected Pay at Pickup')`,
          [doneOrderId, demoCustomerId, demoOwner1Id]
        );
        await client.query(
          `INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo)
         VALUES ($1, $2, $3, 'VERIFIED', TRUE)`,
          [demoBusinessId, doneOrderId, demoOwner1Id]
        );
        await client.query(
          `INSERT INTO points_ledger (user_id, delta, event_type, order_id, note, is_demo)
         VALUES ($1, 25, 'ORDER_COMPLETED', $2, 'Verified pickup completed for demo order TVL-DEMO-DONE3', TRUE)`,
          [demoCustomerId, doneOrderId]
        );
        await client.query(
          `INSERT INTO saved_listings (user_id, listing_id) VALUES ($1, $2), ($1, $3)
         ON CONFLICT (user_id, listing_id) DO NOTHING`,
          [demoCustomerId, listing1Id, listing6Id]
        );
        await client.query(
          `INSERT INTO followed_businesses (user_id, business_id) VALUES ($1, $2)
         ON CONFLICT (user_id, business_id) DO NOTHING`,
          [demoCustomerId, demoBusinessId]
        );
        seedStep = "notifications";
        await client.query(
          `INSERT INTO notifications (
           user_id, role, event_type, title, body, link_path, entity_type, entity_id, is_read, is_demo
         )
         VALUES
           ($1, 'CUSTOMER', 'ORDER_READY', 'Demo order TVL-DEMO-READY1 ready for pickup', 'Present pickup code TVL-DMRD01 at Hukumpeta Demo Kitchen & Bakery.', $2, 'order', $3, FALSE, TRUE),
           ($1, 'CUSTOMER', 'POINTS_EARNED', '+25 TAVLO Points earned', 'Completed demo pickup TVL-DEMO-DONE3 credited 25 loyalty points.', '/customer/points', 'order', $4, FALSE, TRUE),
           ($5, 'BUSINESS', 'NEW_ORDER', 'New demo order TVL-DEMO-NEW02', 'Aarav Sharma reserved Evening Punugulu, Samosa & Sweets Saver Pack.', $6, 'order', $7, FALSE, TRUE),
           ($5, 'BUSINESS', 'LOW_STOCK', 'Low stock alert: Artisanal Paneer & Curd Dairy Pack', '4 packs remaining in active evening pickup window.', '/business/food', 'listing', $8, FALSE, TRUE),
           ($9, 'ADMIN', 'DOC_UPLOADED', 'Pending demo partner: Danavaipeta Demo Sweets', '2 compliance verification documents awaiting Admin Demo review.', '/admin/businesses', 'business', $10, FALSE, TRUE)`,
          [
            demoCustomerId,
            `/customer/orders/${readyOrderId}`,
            readyOrderId,
            doneOrderId,
            demoOwner1Id,
            `/business/orders/${placedOrderId}`,
            placedOrderId,
            listing3Id,
            demoAdminId,
            demoBusinessPendingId
          ]
        );
        await client.query(
          `INSERT INTO platform_announcements (
           created_by_admin_id, title, body, target_role, target_country, target_state, target_city, is_demo
         )
         VALUES (
           $1,
           '[DEMO] Rajahmundry Evening Rescue Hour Active',
           'Welcome to the isolated TAVLO sandbox! Try reserving parcels, verifying TVL-DMRD01 in Business Demo, or approving Danavaipeta Demo Sweets in Admin Demo.',
           'ALL', 'India', 'Andhra Pradesh', 'Rajahmundry', TRUE
         )`,
          [demoAdminId]
        );
        seedStep = "support_tickets";
        const custTicketRes = await client.query(
          `INSERT INTO support_tickets (
           ticket_number, creator_user_id, creator_role, business_id, order_id,
           city, category, priority, subject, status, is_demo
         )
         VALUES (
           'SUP-DEMO01', $1, 'CUSTOMER', $2, $3,
           'Rajahmundry', 'PICKUP_VERIFICATION', 'MEDIUM',
           '[DEMO] Can I send a family member to collect TVL-DEMO-READY1?', 'OPEN', TRUE
         )
         RETURNING id`,
          [demoCustomerId, demoBusinessId, readyOrderId]
        );
        await client.query(
          `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, 'CUSTOMER', 'Hi team, checking if my brother can show my TVL-DMRD01 pickup code at the Hukumpeta counter.', FALSE)`,
          [custTicketRes.rows[0].id, demoCustomerId]
        );
        const bizTicketRes = await client.query(
          `INSERT INTO support_tickets (
           ticket_number, creator_user_id, creator_role, business_id,
           city, category, priority, subject, status, is_demo
         )
         VALUES (
           'SUP-DEMO02', $1, 'BUSINESS', $2,
           'Rajahmundry', 'BUSINESS_VERIFICATION', 'HIGH',
           '[DEMO] Confirming NH-16 Express Kiosk pickup pin', 'IN_PROGRESS', TRUE
         )
         RETURNING id`,
          [demoOwner1Id, demoBusinessId]
        );
        await client.query(
          `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES
           ($1, $2, 'BUSINESS', 'Please confirm our second kiosk pin appears accurately for Rajahmundry shoppers.', FALSE),
           ($1, $3, 'ADMIN', 'Confirmed in sandbox! Both Hukumpeta branches are active on the Nearby Stores map.', FALSE)`,
          [bizTicketRes.rows[0].id, demoOwner1Id, demoAdminId]
        );
        seedStep = "sandbox_state";
        if (hasSandboxTable) {
          const [catsSnap, subsSnap, citiesSnap, locsSnap, ptsCfgSnap, dirSnap] = await Promise.all([
            client.query(`SELECT id, name, slug, description, icon_name, sort_order, is_active, created_at FROM categories ORDER BY sort_order ASC, name ASC`),
            client.query(`SELECT id, category_id, name, slug, sort_order, is_active FROM subcategories ORDER BY sort_order ASC, name ASC`),
            client.query(`SELECT id, country, state, district, city_name, canonical_slug, aliases, latitude, longitude, default_radius_km, currency_code, is_operational, launched_at, notes FROM city_service_coverage ORDER BY is_operational DESC, city_name ASC`),
            client.query(`SELECT id, parent_id, level, name, slug, postal_code, latitude, longitude, is_active, created_at FROM geo_locations ORDER BY level ASC, name ASC`),
            client.query(`SELECT id, points_per_completed_order, points_per_100_inr, referral_bonus_points, min_order_cents_for_points, updated_at FROM points_config WHERE is_active = TRUE ORDER BY updated_at DESC LIMIT 1`),
            client.query(`SELECT id, canonical_key, business_name, display_name, primary_category, street_address, formatted_address, area, city, state, country, postal_code, latitude, longitude, place_id, geocode_source, location_verification_status, directory_status, display_phone_public, source_url, source_evidence_note, claimed_business_id, updated_at FROM business_directory_entries WHERE COALESCE(is_demo, FALSE) = FALSE ORDER BY business_name ASC`)
          ]);
          const categoriesSnapshot = {
            categories: catsSnap.rows.map((c) => ({
              id: c.id,
              name: c.name,
              slug: c.slug,
              description: c.description,
              iconName: c.icon_name,
              sortOrder: Number(c.sort_order),
              isActive: Boolean(c.is_active),
              createdAt: c.created_at
            })),
            subcategories: subsSnap.rows.map((s) => ({
              id: s.id,
              categoryId: s.category_id,
              name: s.name,
              slug: s.slug,
              sortOrder: Number(s.sort_order),
              isActive: Boolean(s.is_active)
            }))
          };
          const locationsSnapshot = locsSnap.rows.map((l) => ({
            id: l.id,
            parentId: l.parent_id,
            level: l.level,
            name: l.name,
            slug: l.slug,
            postalCode: l.postal_code,
            latitude: l.latitude !== null ? Number(l.latitude) : null,
            longitude: l.longitude !== null ? Number(l.longitude) : null,
            isActive: Boolean(l.is_active),
            createdAt: l.created_at
          }));
          const citiesSnapshot = citiesSnap.rows.map((c) => ({
            id: c.id,
            country: c.country,
            state: c.state,
            district: c.district,
            cityName: c.city_name,
            canonicalSlug: c.canonical_slug,
            aliases: Array.isArray(c.aliases) ? c.aliases : [],
            latitude: Number(c.latitude),
            longitude: Number(c.longitude),
            defaultRadiusKm: Number(c.default_radius_km),
            currencyCode: c.currency_code || "INR",
            isOperational: Boolean(c.is_operational),
            launchedAt: c.launched_at,
            notes: c.notes
          }));
          const cfgRow = ptsCfgSnap.rows[0];
          const pointsConfigSnapshot = cfgRow ? {
            id: cfgRow.id,
            pointsPerCompletedOrder: Number(cfgRow.points_per_completed_order),
            pointsPer100Inr: Number(cfgRow.points_per_100_inr),
            referralBonusPoints: Number(cfgRow.referral_bonus_points),
            minOrderCentsForPoints: Number(cfgRow.min_order_cents_for_points),
            updatedAt: cfgRow.updated_at
          } : {
            id: "demo-points-cfg",
            pointsPerCompletedOrder: 15,
            pointsPer100Inr: 10,
            referralBonusPoints: 50,
            minOrderCentsForPoints: 5e3,
            updatedAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          const waitlistSnapshot = [
            {
              id: crypto8.randomUUID(),
              cityName: "Kakinada",
              stateName: "Andhra Pradesh",
              locality: "Bhanugudi Junction",
              area: "Bhanugudi Junction",
              email: "kakinada-demo@tavlo.local",
              createdAt: new Date(now - 3600 * 1e3 * 6).toISOString()
            },
            {
              id: crypto8.randomUUID(),
              cityName: "Visakhapatnam",
              stateName: "Andhra Pradesh",
              locality: "MVP Colony",
              area: "MVP Colony",
              email: "vizag-demo@tavlo.local",
              createdAt: new Date(now - 3600 * 1e3 * 2).toISOString()
            }
          ];
          const directorySnapshot = dirSnap.rows.map((d) => ({
            id: d.id,
            canonicalKey: d.canonical_key,
            businessName: d.display_name || d.business_name,
            legalName: d.business_name,
            category: d.primary_category,
            streetAddress: d.street_address,
            formattedAddress: d.formatted_address,
            area: d.area,
            city: d.city,
            state: d.state,
            country: d.country,
            postalCode: d.postal_code,
            latitude: d.latitude !== null ? Number(d.latitude) : null,
            longitude: d.longitude !== null ? Number(d.longitude) : null,
            placeId: d.place_id,
            geocodeSource: d.geocode_source,
            locationVerificationStatus: d.location_verification_status,
            directoryStatus: d.directory_status,
            displayPhonePublic: d.display_phone_public,
            sourceUrl: d.source_url,
            sourceEvidenceNote: d.source_evidence_note,
            claimedBusinessId: d.claimed_business_id,
            catalogueCount: d.canonical_key === "bhaktanjaneya-tapeswaram-sweets-morampudi" ? 23 : 0,
            updatedAt: d.updated_at
          }));
          const auditLogsSnapshot = [
            {
              id: crypto8.randomUUID(),
              adminName: "[DEMO] Platform Ops Admin",
              action: "DEMO_SANDBOX_INITIALIZED",
              targetType: "sandbox",
              targetId: demoBusinessId,
              details: { environment: "isolated_demo_v2", city: "Rajahmundry" },
              createdAt: (/* @__PURE__ */ new Date()).toISOString()
            }
          ];
          const snapshots = [
            ["categories", categoriesSnapshot],
            ["locations", locationsSnapshot],
            ["cities", citiesSnapshot],
            ["points_config", pointsConfigSnapshot],
            ["waitlist", waitlistSnapshot],
            ["directory", directorySnapshot],
            ["audit_logs", auditLogsSnapshot]
          ];
          for (const [key, payload] of snapshots) {
            await client.query(
              `INSERT INTO demo_sandbox_state (sandbox_key, payload)
             VALUES ($1, $2::jsonb)
             ON CONFLICT (sandbox_key) DO UPDATE SET payload = EXCLUDED.payload`,
              [key, JSON.stringify(payload)]
            );
          }
        }
      }
      const counts = await client.query(
        `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE is_demo = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS listings,
         (SELECT COUNT(*) FROM product_catalogue_items WHERE is_demo = TRUE) AS catalogue`
      );
      return {
        demoBusinessId,
        demoListingsCount: Number(counts.rows[0]?.listings || 0),
        demoCatalogueCount: Number(counts.rows[0]?.catalogue || 0)
      };
    });
  } catch (err) {
    const pg2 = err;
    console.error("[TAVLO Demo Seed Error]", { step: seedStep, code: pg2?.code, constraint: pg2?.constraint, table: pg2?.table, message: pg2?.message });
    throw err;
  }
}
async function ensureDemoEnvironmentIfMissing() {
  const check = await queryDb(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE COALESCE(is_demo, FALSE) = TRUE) AS u_cnt,
       CASE WHEN to_regclass('public.demo_sandbox_state') IS NOT NULL
            THEN (SELECT COUNT(*) FROM demo_sandbox_state)
            ELSE 0
       END AS s_cnt`
  );
  if (Number(check.rows[0]?.u_cnt || 0) < 3 || Number(check.rows[0]?.s_cnt || 0) < 5) {
    await ensureDemoEnvironmentInternal(false);
  }
}
async function resetDemoEnvironment() {
  return ensureDemoEnvironmentInternal(true);
}
async function getDemoStatusSummary() {
  const counts = await queryDb(`
    SELECT
      (SELECT COUNT(*) FROM businesses WHERE is_demo = TRUE) AS demo_businesses,
      (SELECT COUNT(*) FROM food_listings WHERE is_demo = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS demo_listings,
      (SELECT COUNT(*) FROM orders WHERE is_demo = TRUE) AS demo_orders
  `);
  const row = counts.rows[0];
  return {
    demoBusinesses: Number(row?.demo_businesses || 0),
    demoActiveListings: Number(row?.demo_listings || 0),
    demoOrders: Number(row?.demo_orders || 0)
  };
}

// server/controllers/adminOpsController.ts
async function listAdminCategories(_req, res, next) {
  try {
    const [catsRes, subsRes] = await Promise.all([
      queryDb(`SELECT * FROM categories ORDER BY sort_order ASC, name ASC`),
      queryDb(`SELECT * FROM subcategories ORDER BY sort_order ASC, name ASC`)
    ]);
    const subsMap = /* @__PURE__ */ new Map();
    for (const s of subsRes.rows) {
      const list = subsMap.get(s.category_id) || [];
      list.push({
        id: s.id,
        categoryId: s.category_id,
        name: s.name,
        slug: s.slug,
        sortOrder: s.sort_order,
        isActive: s.is_active
      });
      subsMap.set(s.category_id, list);
    }
    res.status(200).json({
      items: catsRes.rows.map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.slug,
        description: c.description,
        iconName: c.icon_name,
        sortOrder: c.sort_order,
        isActive: c.is_active,
        createdAt: c.created_at,
        subcategories: subsMap.get(c.id) || []
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function createAdminCategory(req, res, next) {
  try {
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    const description = optionalTrimmedString(b.description, 240);
    const iconName = optionalTrimmedString(b.iconName, 40) || "parcel";
    const sortOrder = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100;
    if (!name || name.length < 2) {
      throw new ApiError(400, "Category name must be at least 2 characters.", "INVALID_CATEGORY");
    }
    const slug = slugify(b.slug ? String(b.slug) : name);
    const ins = await queryDb(
      `INSERT INTO categories (name, slug, description, icon_name, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, slug`,
      [name, slug, description, iconName, sortOrder]
    );
    res.status(201).json({ category: ins.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function updateAdminCategory(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid category ID.", "INVALID_ID");
    }
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    const description = optionalTrimmedString(b.description, 240);
    const iconName = optionalTrimmedString(b.iconName, 40) || "parcel";
    const sortOrder = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100;
    const isActive = b.isActive !== false;
    if (!name || name.length < 2) {
      throw new ApiError(400, "Category name is required.", "INVALID_CATEGORY");
    }
    const upd = await queryDb(
      `UPDATE categories
       SET name = $1, description = $2, icon_name = $3, sort_order = $4, is_active = $5
       WHERE id = $6
       RETURNING id, name, is_active`,
      [name, description, iconName, sortOrder, isActive, id]
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, "Category not found.", "CATEGORY_NOT_FOUND");
    }
    res.status(200).json({ category: upd.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function createAdminSubcategory(req, res, next) {
  try {
    const b = req.body || {};
    const categoryId = b.categoryId;
    const name = optionalTrimmedString(b.name, 80);
    const sortOrder = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100;
    if (!isValidUuid(categoryId) || !name || name.length < 2) {
      throw new ApiError(400, "Valid categoryId and subcategory name are required.", "INVALID_INPUT");
    }
    const slug = slugify(name);
    const ins = await queryDb(
      `INSERT INTO subcategories (category_id, name, slug, sort_order)
       VALUES ($1, $2, $3, $4)
       RETURNING id, category_id, name, slug`,
      [categoryId, name, slug, sortOrder]
    );
    res.status(201).json({ subcategory: ins.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function updateAdminSubcategory(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid subcategory ID.", "INVALID_ID");
    }
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    const isActive = b.isActive !== false;
    const sortOrder = Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100;
    if (!name || name.length < 2) {
      throw new ApiError(400, "Subcategory name is required.", "INVALID_INPUT");
    }
    const upd = await queryDb(
      `UPDATE subcategories
       SET name = $1, is_active = $2, sort_order = $3
       WHERE id = $4
       RETURNING id, name, is_active`,
      [name, isActive, sortOrder, id]
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, "Subcategory not found.", "SUBCATEGORY_NOT_FOUND");
    }
    res.status(200).json({ subcategory: upd.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function listAdminLocations(req, res, next) {
  try {
    const levelParam = typeof req.query.level === "string" ? req.query.level.toUpperCase() : "";
    const parentId = optionalTrimmedString(req.query.parentId, 60);
    const conditions = [];
    const params = [];
    if (["COUNTRY", "STATE", "DISTRICT", "CITY", "AREA"].includes(levelParam)) {
      params.push(levelParam);
      conditions.push(`gl.level = $${params.length}`);
    }
    if (parentId && isValidUuid(parentId)) {
      params.push(parentId);
      conditions.push(`gl.parent_id = $${params.length}`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const resRows = await queryDb(
      `SELECT gl.*, p.name AS parent_name
       FROM geo_locations gl
       LEFT JOIN geo_locations p ON p.id = gl.parent_id
       ${whereClause}
       ORDER BY gl.level ASC, gl.name ASC`,
      params
    );
    res.status(200).json({
      items: resRows.rows.map((r) => ({
        id: r.id,
        parentId: r.parent_id,
        parentName: r.parent_name,
        level: r.level,
        name: r.name,
        slug: r.slug,
        postalCode: r.postal_code,
        latitude: r.latitude,
        longitude: r.longitude,
        isActive: r.is_active,
        createdAt: r.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function createAdminLocation(req, res, next) {
  try {
    const b = req.body || {};
    const level = typeof b.level === "string" ? b.level.trim().toUpperCase() : "";
    const parentId = optionalTrimmedString(b.parentId, 60);
    const name = optionalTrimmedString(b.name, 120);
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    if (!["COUNTRY", "STATE", "DISTRICT", "CITY", "AREA"].includes(level)) {
      throw new ApiError(400, "Valid location level is required.", "INVALID_LEVEL");
    }
    if (!name || name.length < 2) {
      throw new ApiError(400, "Location name must be at least 2 characters.", "INVALID_NAME");
    }
    if (level !== "COUNTRY" && (!parentId || !isValidUuid(parentId))) {
      throw new ApiError(400, "A parent location is required for non-country entries.", "INVALID_PARENT");
    }
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, "Invalid latitude or longitude coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const ins = await queryDb(
      `INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, level, name`,
      [parentId || null, level, name, slugify(name), postalCode, latitude, longitude]
    );
    res.status(201).json({ location: ins.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function updateAdminLocation(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid location ID.", "INVALID_ID");
    }
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 120);
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    const isActive = b.isActive !== false;
    if (!name || name.length < 2) {
      throw new ApiError(400, "Location name is required.", "INVALID_NAME");
    }
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, "Invalid coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const upd = await queryDb(
      `UPDATE geo_locations
       SET name = $1, slug = $2, postal_code = $3, latitude = $4, longitude = $5, is_active = $6
       WHERE id = $7
       RETURNING id, name, is_active`,
      [name, slugify(name), postalCode, latitude, longitude, isActive, id]
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, "Location not found.", "LOCATION_NOT_FOUND");
    }
    res.status(200).json({ location: upd.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function deleteAdminLocation(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid location ID.", "INVALID_ID");
    }
    const del = await queryDb(`DELETE FROM geo_locations WHERE id = $1`, [id]);
    if ((del.rowCount || 0) === 0) {
      throw new ApiError(404, "Location not found.", "LOCATION_NOT_FOUND");
    }
    res.status(200).json({ deleted: true, id });
  } catch (err) {
    next(err);
  }
}
async function listAdminBusinessDocuments(req, res, next) {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) {
      throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    }
    const docs = await queryDb(
      `SELECT id, document_type, document_number, original_filename, mime_type,
              file_size_bytes, status, review_notes, reviewed_at, expires_at, created_at
       FROM business_verification_documents
       WHERE business_id = $1
       ORDER BY created_at DESC`,
      [businessId]
    );
    res.status(200).json({
      items: docs.rows.map((d) => ({
        id: d.id,
        documentType: d.document_type,
        documentNumber: d.document_number,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        status: d.status,
        reviewNotes: d.review_notes,
        reviewedAt: d.reviewed_at,
        expiresAt: d.expires_at,
        createdAt: d.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function streamAdminVerificationDoc(req, res, next) {
  try {
    const docId = req.params.id;
    if (!isValidUuid(docId)) {
      throw new ApiError(400, "Invalid document ID.", "INVALID_ID");
    }
    const docRes = await queryDb(
      `SELECT storage_key, original_filename, mime_type
       FROM business_verification_documents WHERE id = $1 LIMIT 1`,
      [docId]
    );
    if (docRes.rows.length === 0) {
      throw new ApiError(404, "Verification document not found.", "DOC_NOT_FOUND");
    }
    const doc = docRes.rows[0];
    await sendStoredPrivateFile(res, {
      storageKey: doc.storage_key,
      mimeType: doc.mime_type,
      originalFilename: doc.original_filename,
      kind: "verification_doc"
    });
  } catch (err) {
    next(err);
  }
}
async function reviewAdminVerificationDoc(req, res, next) {
  try {
    const docId = req.params.id;
    if (!isValidUuid(docId)) {
      throw new ApiError(400, "Invalid document ID.", "INVALID_ID");
    }
    const status = typeof req.body?.status === "string" ? req.body.status.trim().toUpperCase() : "";
    const notes = optionalTrimmedString(req.body?.notes || req.body?.reviewNotes, 400);
    if (!["VERIFIED", "REJECTED"].includes(status)) {
      throw new ApiError(400, "Review status must be VERIFIED or REJECTED.", "INVALID_STATUS");
    }
    if (status === "REJECTED" && !notes) {
      throw new ApiError(400, "A reason/note is required when rejecting a document.", "MISSING_NOTES");
    }
    const reviewInfo = await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE business_verification_documents
         SET status = $1,
             review_notes = $2,
             reviewed_by_admin_id = $3,
             reviewed_at = NOW()
         WHERE id = $4
         RETURNING id, business_id, document_type, status`,
        [status, notes, req.user.id, docId]
      );
      if (upd.rows.length === 0) {
        throw new ApiError(404, "Verification document not found.", "DOC_NOT_FOUND");
      }
      const doc = upd.rows[0];
      const countsRes = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'VERIFIED') AS verified_cnt,
           COUNT(*) FILTER (WHERE status = 'REJECTED') AS rejected_cnt
         FROM business_verification_documents
         WHERE business_id = $1`,
        [doc.business_id]
      );
      const verifiedCnt = Number(countsRes.rows[0]?.verified_cnt || 0);
      const rejectedCnt = Number(countsRes.rows[0]?.rejected_cnt || 0);
      const nextBizVerifStatus = verifiedCnt > 0 ? "VERIFIED" : rejectedCnt > 0 ? "REJECTED" : "DOCUMENTS_SUBMITTED";
      const bizRes = await client.query(
        `UPDATE businesses
         SET verification_status = $1
         WHERE id = $2
         RETURNING owner_user_id, business_name`,
        [nextBizVerifStatus, doc.business_id]
      );
      return {
        doc,
        ownerUserId: bizRes.rows[0]?.owner_user_id,
        businessName: bizRes.rows[0]?.business_name,
        nextBizVerifStatus
      };
    });
    if (reviewInfo.ownerUserId) {
      await dispatchNotification({
        userId: reviewInfo.ownerUserId,
        role: "BUSINESS",
        eventType: status === "VERIFIED" ? "DOC_VERIFIED" : "DOC_REJECTED",
        title: status === "VERIFIED" ? `Verification document approved` : `Verification document requires attention`,
        body: status === "VERIFIED" ? `${reviewInfo.doc.document_type.replace(/_/g, " ")} was verified by platform compliance.` : `${reviewInfo.doc.document_type.replace(/_/g, " ")} was rejected: ${notes}`,
        linkPath: "/business/verification",
        entityType: "business_verification_document",
        entityId: docId,
        dedupKey: `doc_review_${docId}_${status}`,
        preferenceCategory: "approvalUpdates"
      });
    }
    res.status(200).json({
      document: {
        id: reviewInfo.doc.id,
        status: reviewInfo.doc.status,
        reviewNotes: notes,
        businessVerificationStatus: reviewInfo.nextBizVerifStatus
      }
    });
  } catch (err) {
    next(err);
  }
}
async function listAdminOrders(req, res, next) {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const country = optionalTrimmedString(req.query.country, 80);
    const state = optionalTrimmedString(req.query.state, 80);
    const city = optionalTrimmedString(req.query.city, 120);
    const area = optionalTrimmedString(req.query.area, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const includeDemo = false;
    const conditions = [`COALESCE(o.is_demo, FALSE) = $1`, `COALESCE(b.is_demo, FALSE) = $1`];
    const params = [includeDemo];
    if (["PLACED", "CONFIRMED", "READY_FOR_PICKUP", "COMPLETED", "CANCELLED", "REJECTED", "EXPIRED"].includes(
      statusParam
    )) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    }
    if (country && country !== "All") {
      params.push(country);
      conditions.push(`LOWER(b.country) = LOWER($${params.length})`);
    }
    if (state && state !== "All") {
      params.push(state);
      conditions.push(`LOWER(COALESCE(b.state, '')) = LOWER($${params.length})`);
    }
    if (city && city !== "All") {
      params.push(city);
      conditions.push(`LOWER(b.city) = LOWER($${params.length})`);
    }
    if (area && area !== "All") {
      params.push(area);
      conditions.push(`LOWER(COALESCE(b.area, b.neighborhood)) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(o.order_number ILIKE $${idx} OR b.business_name ILIKE $${idx} OR cu.full_name ILIKE $${idx} OR cu.email ILIKE $${idx})`
      );
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       JOIN users cu ON cu.id = o.customer_user_id
       ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         o.id, o.order_number, b.business_name, b.city, b.area, b.neighborhood,
         cu.full_name AS customer_name, cu.email AS customer_email,
         o.subtotal_cents, o.status, o.payment_status, o.created_at, o.completed_at,
         (SELECT string_agg(oi.title_snapshot || ' x' || oi.quantity::text, ', ' ORDER BY oi.created_at)
          FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       JOIN users cu ON cu.id = o.customer_user_id
       ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        businessName: r.business_name,
        city: r.city,
        area: r.area || r.neighborhood,
        customerName: r.customer_name,
        customerEmail: r.customer_email,
        listingTitle: r.item_summary || "Surplus Order",
        quantity: Number(r.total_units || 1),
        subtotalCents: Number(r.subtotal_cents),
        status: r.status,
        paymentStatus: r.payment_status,
        createdAt: r.created_at,
        completedAt: r.completed_at
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function cancelAdminOrder(req, res, next) {
  try {
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    }
    const reason = optionalTrimmedString(req.body?.reason, 300) || "Cancelled by platform administration.";
    const cancelInfo = await withTransaction(async (client) => {
      const lockRes = await client.query(
        `SELECT o.id, o.order_number, o.customer_user_id, o.status, o.inventory_released_at, b.owner_user_id
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1
           AND COALESCE(o.is_demo, FALSE) = FALSE
           AND COALESCE(b.is_demo, FALSE) = FALSE
         FOR UPDATE OF o`,
        [orderId]
      );
      if (lockRes.rows.length === 0) {
        throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
      }
      const ord = lockRes.rows[0];
      if (!["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(ord.status)) {
        throw new ApiError(409, `Cannot cancel order in status ${ord.status}.`, "INVALID_ORDER_STATE");
      }
      await client.query(
        `UPDATE orders
         SET status = 'CANCELLED',
             cancelled_at = NOW(),
             rejection_reason = $1,
             pickup_code_invalidated_at = COALESCE(pickup_code_invalidated_at, NOW()),
             inventory_released_at = COALESCE(inventory_released_at, NOW())
         WHERE id = $2`,
        [reason, ord.id]
      );
      const linkedRes = await client.query(
        `UPDATE reservations
         SET status = 'CANCELLED',
             cancelled_at = COALESCE(cancelled_at, NOW()),
             inventory_released_at = COALESCE(inventory_released_at, NOW())
         WHERE order_id = $1 AND status = 'RESERVED'
         RETURNING id`,
        [ord.id]
      );
      if (linkedRes.rows.length > 0) {
        await client.query(
          `UPDATE pickup_codes SET invalidated_at = COALESCE(invalidated_at, NOW())
           WHERE reservation_id = ANY($1::uuid[]) AND consumed_at IS NULL`,
          [linkedRes.rows.map((r) => r.id)]
        );
      }
      if (ord.inventory_released_at === null) {
        const itemsRes = await client.query(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);
        for (const item of itemsRes.rows) {
          await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
        }
      }
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'CANCELLED', $3, 'ADMIN', $4)`,
        [ord.id, ord.status, req.user.id, reason]
      );
      return ord;
    });
    await Promise.all([
      dispatchNotification({
        userId: cancelInfo.customer_user_id,
        role: "CUSTOMER",
        eventType: "ADMIN_ORDER_CANCELLED",
        title: `Order ${cancelInfo.order_number} cancelled by support`,
        body: reason,
        linkPath: `/customer/orders/${cancelInfo.id}`,
        entityType: "order",
        entityId: cancelInfo.id,
        dedupKey: `admin_cancel_cust_${cancelInfo.id}`
      }),
      dispatchNotification({
        userId: cancelInfo.owner_user_id,
        role: "BUSINESS",
        eventType: "ADMIN_ORDER_CANCELLED",
        title: `Admin cancelled order ${cancelInfo.order_number}`,
        body: reason,
        linkPath: `/business/orders/${cancelInfo.id}`,
        entityType: "order",
        entityId: cancelInfo.id,
        dedupKey: `admin_cancel_biz_${cancelInfo.id}`
      })
    ]);
    res.status(200).json({ order: { id: cancelInfo.id, status: "CANCELLED" } });
  } catch (err) {
    next(err);
  }
}
async function listAdminAnnouncements(_req, res, next) {
  try {
    const resRows = await queryDb(
      `SELECT pa.*, u.full_name AS author_name
       FROM platform_announcements pa
       JOIN users u ON u.id = pa.created_by_admin_id
       WHERE COALESCE(pa.is_demo, FALSE) = FALSE
       ORDER BY pa.created_at DESC
       LIMIT 30`
    );
    res.status(200).json({
      items: resRows.rows.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        targetRole: a.target_role,
        targetCountry: a.target_country,
        targetState: a.target_state,
        targetCity: a.target_city,
        targetArea: a.target_area,
        expiresAt: a.expires_at,
        createdAt: a.created_at,
        authorName: a.author_name
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function createAdminAnnouncement(req, res, next) {
  try {
    const b = req.body || {};
    const title = optionalTrimmedString(b.title, 160);
    const bodyText = optionalTrimmedString(b.body, 800);
    const targetRole = typeof b.targetRole === "string" && ["ALL", "CUSTOMER", "BUSINESS"].includes(b.targetRole.toUpperCase()) ? b.targetRole.toUpperCase() : "ALL";
    const targetCountry = optionalTrimmedString(b.targetCountry, 80);
    const targetState = optionalTrimmedString(b.targetState, 80);
    const targetCity = optionalTrimmedString(b.targetCity, 120);
    const targetArea = optionalTrimmedString(b.targetArea, 120);
    if (!isNonEmptyString(title, 160) || title.length < 2 || !isNonEmptyString(bodyText, 800)) {
      throw new ApiError(400, "Announcement title and message are required.", "INVALID_ANNOUNCEMENT");
    }
    const inserted = await queryDb(
      `INSERT INTO platform_announcements (
         created_by_admin_id, title, body, target_role,
         target_country, target_state, target_city, target_area
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, created_at`,
      [
        req.user.id,
        title,
        bodyText,
        targetRole,
        targetCountry,
        targetState,
        targetCity,
        targetArea
      ]
    );
    const announcementId = inserted.rows[0].id;
    const recipients = await queryDb(
      `SELECT DISTINCT u.id, u.role
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       LEFT JOIN businesses b ON b.owner_user_id = u.id
       WHERE u.is_active = TRUE
         AND COALESCE(u.is_demo, FALSE) = FALSE
         AND u.role IN ('CUSTOMER', 'BUSINESS')
         AND ($1 = 'ALL' OR u.role = $1)
         AND ($2::text IS NULL OR LOWER(COALESCE(cp.country, b.country, '')) = LOWER($2))
         AND ($3::text IS NULL OR LOWER(COALESCE(cp.state, b.state, '')) = LOWER($3))
         AND ($4::text IS NULL OR LOWER(COALESCE(cp.city, b.city, '')) = LOWER($4))
         AND ($5::text IS NULL OR LOWER(COALESCE(cp.area, cp.preferred_neighborhood, b.area, b.neighborhood, '')) = LOWER($5))
       LIMIT 500`,
      [targetRole, targetCountry, targetState, targetCity, targetArea]
    );
    await Promise.all(
      recipients.rows.map(
        (u) => dispatchNotification({
          userId: u.id,
          role: u.role,
          eventType: "PLATFORM_ANNOUNCEMENT",
          title,
          body: bodyText,
          linkPath: u.role === "BUSINESS" ? "/business/dashboard" : "/customer/dashboard",
          entityType: "announcement",
          entityId: announcementId,
          dedupKey: `announce_${announcementId}`,
          preferenceCategory: "announcements"
        })
      )
    );
    res.status(201).json({
      announcement: {
        id: announcementId,
        title,
        body: bodyText,
        targetRole,
        recipientCount: recipients.rows.length,
        createdAt: inserted.rows[0].created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function listAdminCities(_req, res, next) {
  try {
    const cities = await getAllCityCoverage({ bypassCache: true });
    const [bizStatsRes, listingStatsRes, orderStatsRes] = await Promise.all([
      queryDb(
        `SELECT LOWER(city) AS city_lower,
                COUNT(*) AS total_businesses,
                COUNT(*) FILTER (WHERE approval_status = 'APPROVED' AND is_suspended = FALSE) AS approved_businesses
         FROM businesses
         WHERE COALESCE(is_demo, FALSE) = FALSE
         GROUP BY LOWER(city)`
      ),
      queryDb(
        `SELECT LOWER(b.city) AS city_lower, COUNT(*) AS active_listings
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
           AND COALESCE(b.is_demo, FALSE) = FALSE
           AND COALESCE(fl.is_demo, FALSE) = FALSE
         GROUP BY LOWER(b.city)`
      ),
      queryDb(
        `SELECT LOWER(b.city) AS city_lower, COUNT(*) AS total_orders
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE COALESCE(o.is_demo, FALSE) = FALSE
           AND COALESCE(b.is_demo, FALSE) = FALSE
         GROUP BY LOWER(b.city)`
      )
    ]);
    const bizMap = new Map(bizStatsRes.rows.map((r) => [r.city_lower, r]));
    const lstMap = new Map(listingStatsRes.rows.map((r) => [r.city_lower, Number(r.active_listings || 0)]));
    const ordMap = new Map(orderStatsRes.rows.map((r) => [r.city_lower, Number(r.total_orders || 0)]));
    const enriched = cities.map((c) => {
      const terms = Array.from(
        /* @__PURE__ */ new Set([c.cityName.toLowerCase(), c.canonicalSlug.toLowerCase(), ...c.aliases.map((a) => a.toLowerCase())])
      );
      let totalBusinesses = 0;
      let approvedBusinesses = 0;
      let activeListings = 0;
      let totalOrders = 0;
      for (const term of terms) {
        const b = bizMap.get(term);
        if (b) {
          totalBusinesses += Number(b.total_businesses || 0);
          approvedBusinesses += Number(b.approved_businesses || 0);
        }
        activeListings += lstMap.get(term) || 0;
        totalOrders += ordMap.get(term) || 0;
      }
      return {
        ...c,
        metrics: {
          totalBusinesses,
          approvedBusinesses,
          activeListings,
          totalOrders
        }
      };
    });
    res.status(200).json({ items: enriched });
  } catch (err) {
    next(err);
  }
}
async function createAdminCity(req, res, next) {
  try {
    const b = req.body || {};
    const country = optionalTrimmedString(b.country, 80) || "India";
    const state = optionalTrimmedString(b.state, 80);
    const district = optionalTrimmedString(b.district, 80);
    const cityName = optionalTrimmedString(b.cityName, 120);
    const defaultRadiusKm = Number.isInteger(Number(b.defaultRadiusKm)) ? Math.max(1, Math.min(100, Number(b.defaultRadiusKm))) : 15;
    const isOperational = Boolean(b.isOperational);
    const notes = optionalTrimmedString(b.notes, 300);
    if (!state || !cityName || cityName.length < 2) {
      throw new ApiError(400, "State and city name are required.", "INVALID_CITY");
    }
    const lat = Number(b.latitude);
    const lng = Number(b.longitude);
    if (!isValidCoordinates(lat, lng)) {
      throw new ApiError(400, "Valid latitude and longitude coordinates are required.", "INVALID_COORDINATES");
    }
    const rawAliases = Array.isArray(b.aliases) ? b.aliases : typeof b.aliases === "string" ? b.aliases.split(",") : [];
    const aliases = Array.from(
      /* @__PURE__ */ new Set([
        cityName,
        ...rawAliases.map((a) => String(a || "").trim()).filter((a) => a.length >= 2)
      ])
    ).slice(0, 10);
    const canonicalSlug = slugify(cityName);
    const created = await withTransaction(async (client) => {
      const ins = await client.query(
        `INSERT INTO city_service_coverage (
           country, state, district, city_name, canonical_slug, aliases,
           latitude, longitude, default_radius_km, currency_code, is_operational, launched_at, notes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'INR', $10, CASE WHEN $10 THEN NOW() ELSE NULL END, $11)
         RETURNING id, city_name, is_operational`,
        [country, state, district, cityName, canonicalSlug, aliases, lat, lng, defaultRadiusKm, isOperational, notes]
      );
      let countryId = (await client.query(
        `SELECT id FROM geo_locations WHERE level = 'COUNTRY' AND slug = $1 LIMIT 1`,
        [slugify(country)]
      )).rows[0]?.id;
      if (!countryId) {
        countryId = (await client.query(
          `INSERT INTO geo_locations (parent_id, level, name, slug) VALUES (NULL, 'COUNTRY', $1, $2) RETURNING id`,
          [country, slugify(country)]
        )).rows[0].id;
      }
      let stateId = (await client.query(
        `SELECT id FROM geo_locations WHERE level = 'STATE' AND parent_id = $1 AND slug = $2 LIMIT 1`,
        [countryId, slugify(state)]
      )).rows[0]?.id;
      if (!stateId) {
        stateId = (await client.query(
          `INSERT INTO geo_locations (parent_id, level, name, slug) VALUES ($1, 'STATE', $2, $3) RETURNING id`,
          [countryId, state, slugify(state)]
        )).rows[0].id;
      }
      let parentForCityId = stateId;
      if (district) {
        let distId = (await client.query(
          `SELECT id FROM geo_locations WHERE level = 'DISTRICT' AND parent_id = $1 AND slug = $2 LIMIT 1`,
          [stateId, slugify(district)]
        )).rows[0]?.id;
        if (!distId) {
          distId = (await client.query(
            `INSERT INTO geo_locations (parent_id, level, name, slug) VALUES ($1, 'DISTRICT', $2, $3) RETURNING id`,
            [stateId, district, slugify(district)]
          )).rows[0].id;
        }
        parentForCityId = distId;
      }
      await client.query(
        `INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
         VALUES ($1, 'CITY', $2, $3, $4, $5)
         ON CONFLICT DO NOTHING`,
        [parentForCityId, cityName, canonicalSlug, lat, lng]
      );
      return ins.rows[0];
    });
    invalidateCityCoverageCache();
    res.status(201).json({
      city: {
        id: created.id,
        cityName: created.city_name,
        isOperational: created.is_operational
      }
    });
  } catch (err) {
    next(err);
  }
}
async function updateAdminCity(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid city ID.", "INVALID_ID");
    }
    const b = req.body || {};
    const hasOperationalFlag = typeof b.isOperational === "boolean";
    const isOperational = hasOperationalFlag ? b.isOperational : null;
    const defaultRadiusKm = b.defaultRadiusKm !== void 0 && Number.isInteger(Number(b.defaultRadiusKm)) ? Math.max(1, Math.min(100, Number(b.defaultRadiusKm))) : null;
    const notes = b.notes !== void 0 ? optionalTrimmedString(b.notes, 300) : void 0;
    let aliases = null;
    if (b.aliases !== void 0) {
      const raw = Array.isArray(b.aliases) ? b.aliases : String(b.aliases || "").split(",");
      aliases = Array.from(
        new Set(raw.map((a) => String(a || "").trim()).filter((a) => a.length >= 2))
      ).slice(0, 12);
    }
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.longitude !== void 0) {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, "Invalid latitude/longitude coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const upd = await queryDb(
      `UPDATE city_service_coverage
       SET is_operational = COALESCE($1, is_operational),
           default_radius_km = COALESCE($2, default_radius_km),
           notes = CASE WHEN $3::boolean THEN $4 ELSE notes END,
           aliases = COALESCE($5, aliases),
           latitude = COALESCE($6, latitude),
           longitude = COALESCE($7, longitude),
           launched_at = CASE
             WHEN COALESCE($1, is_operational) = TRUE THEN COALESCE(launched_at, NOW())
             ELSE launched_at
           END
       WHERE id = $8
       RETURNING id, city_name, is_operational, default_radius_km, launched_at`,
      [
        isOperational,
        defaultRadiusKm,
        notes !== void 0,
        notes ?? null,
        aliases,
        latitude,
        longitude,
        id
      ]
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, "City coverage record not found.", "CITY_NOT_FOUND");
    }
    invalidateCityCoverageCache();
    const row = upd.rows[0];
    res.status(200).json({
      city: {
        id: row.id,
        cityName: row.city_name,
        isOperational: row.is_operational,
        defaultRadiusKm: row.default_radius_km,
        launchedAt: row.launched_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function addAdminCityArea(req, res, next) {
  try {
    const cityId = req.params.id;
    if (!isValidUuid(cityId)) {
      throw new ApiError(400, "Invalid city ID.", "INVALID_ID");
    }
    const b = req.body || {};
    const areaName = optionalTrimmedString(b.name, 120);
    const postalCode = optionalTrimmedString(b.postalCode, 24);
    if (!areaName || areaName.length < 2) {
      throw new ApiError(400, "Area name must be at least 2 characters.", "INVALID_AREA_NAME");
    }
    const cityRes = await queryDb(
      `SELECT city_name, canonical_slug, state, country, latitude, longitude
       FROM city_service_coverage WHERE id = $1 LIMIT 1`,
      [cityId]
    );
    if (cityRes.rows.length === 0) {
      throw new ApiError(404, "City not found.", "CITY_NOT_FOUND");
    }
    const cityRow = cityRes.rows[0];
    let geoCityId = (await queryDb(
      `SELECT id FROM geo_locations WHERE level = 'CITY' AND slug = $1 LIMIT 1`,
      [cityRow.canonical_slug]
    )).rows[0]?.id;
    if (!geoCityId) {
      const geoIns = await queryDb(
        `INSERT INTO geo_locations (parent_id, level, name, slug, latitude, longitude)
         VALUES (NULL, 'CITY', $1, $2, $3, $4) RETURNING id`,
        [cityRow.city_name, cityRow.canonical_slug, cityRow.latitude, cityRow.longitude]
      );
      geoCityId = geoIns.rows[0].id;
    }
    let lat = null;
    let lng = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, "Invalid area coordinates.", "INVALID_COORDINATES");
      }
      lat = Number(b.latitude);
      lng = Number(b.longitude);
    }
    const areaIns = await queryDb(
      `INSERT INTO geo_locations (parent_id, level, name, slug, postal_code, latitude, longitude)
       VALUES ($1, 'AREA', $2, $3, $4, $5, $6)
       RETURNING id, name, slug, postal_code`,
      [geoCityId, areaName, slugify(areaName), postalCode, lat, lng]
    );
    invalidateCityCoverageCache();
    res.status(201).json({ area: areaIns.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function deleteAdminCityArea(req, res, next) {
  try {
    const areaId = req.params.id;
    if (!isValidUuid(areaId)) {
      throw new ApiError(400, "Invalid area ID.", "INVALID_ID");
    }
    const del = await queryDb(
      `DELETE FROM geo_locations WHERE id = $1 AND level = 'AREA'`,
      [areaId]
    );
    if ((del.rowCount || 0) === 0) {
      throw new ApiError(404, "Area not found.", "AREA_NOT_FOUND");
    }
    invalidateCityCoverageCache();
    res.status(200).json({ deleted: true, id: areaId });
  } catch (err) {
    next(err);
  }
}
var VALID_DIRECTORY_STATUSES = [
  "DISCOVERED",
  "UNCLAIMED",
  "INVITED",
  "CLAIMED",
  "VERIFICATION_PENDING",
  "VERIFIED_PARTNER",
  "REJECTED",
  "SUSPENDED"
];
var VALID_LOCATION_VERIFICATION_STATUSES = [
  "UNVERIFIED",
  "ADDRESS_GEOCODED",
  "OWNER_PIN_CONFIRMED",
  "ADMIN_VERIFIED",
  "NEEDS_REVIEW"
];
async function listAdminDirectoryEntries(req, res, next) {
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const status = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const locStatus = typeof req.query.locationStatus === "string" ? req.query.locationStatus.toUpperCase() : "ALL";
    const conditions = ["COALESCE(bde.is_demo, FALSE) = FALSE"];
    const params = [];
    if (city && city !== "All") {
      params.push(city);
      conditions.push(`LOWER(bde.city) = LOWER($${params.length})`);
    }
    if (status && status !== "ALL" && VALID_DIRECTORY_STATUSES.includes(status)) {
      params.push(status);
      conditions.push(`bde.directory_status = $${params.length}`);
    }
    if (locStatus && locStatus !== "ALL" && VALID_LOCATION_VERIFICATION_STATUSES.includes(locStatus)) {
      params.push(locStatus);
      conditions.push(`bde.location_verification_status = $${params.length}`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rowsRes = await queryDb(
      `SELECT bde.*,
              (SELECT COUNT(*) FROM product_catalogue_items pci WHERE pci.directory_entry_id = bde.id AND pci.is_demo = FALSE) AS catalogue_count
       FROM business_directory_entries bde
       ${whereClause}
       ORDER BY
         CASE bde.location_verification_status
           WHEN 'NEEDS_REVIEW' THEN 0
           WHEN 'UNVERIFIED' THEN 1
           WHEN 'ADDRESS_GEOCODED' THEN 2
           ELSE 3
         END,
         bde.business_name ASC`,
      params
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        canonicalKey: r.canonical_key,
        businessName: r.display_name || r.business_name,
        legalName: r.business_name,
        category: r.primary_category,
        streetAddress: r.street_address,
        formattedAddress: r.formatted_address,
        area: r.area,
        city: r.city,
        state: r.state,
        country: r.country,
        postalCode: r.postal_code,
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        placeId: r.place_id,
        geocodeSource: r.geocode_source,
        locationVerificationStatus: r.location_verification_status,
        directoryStatus: r.directory_status,
        displayPhonePublic: r.display_phone_public,
        sourceUrl: r.source_url,
        sourceEvidenceNote: r.source_evidence_note,
        claimedBusinessId: r.claimed_business_id,
        catalogueCount: Number(r.catalogue_count || 0),
        updatedAt: r.updated_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function updateAdminDirectoryEntry(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid directory entry ID.", "INVALID_ID");
    }
    const b = req.body || {};
    const directoryStatus = typeof b.directoryStatus === "string" && VALID_DIRECTORY_STATUSES.includes(b.directoryStatus) ? b.directoryStatus : null;
    const locationVerificationStatus = typeof b.locationVerificationStatus === "string" && VALID_LOCATION_VERIFICATION_STATUSES.includes(b.locationVerificationStatus) ? b.locationVerificationStatus : null;
    const streetAddress = optionalTrimmedString(b.streetAddress || b.addressLine, 280);
    const area = optionalTrimmedString(b.area, 120);
    const sourceEvidenceNote = b.sourceEvidenceNote !== void 0 ? optionalTrimmedString(b.sourceEvidenceNote, 1e3) : void 0;
    const displayPhonePublic = b.displayPhonePublic !== void 0 ? optionalTrimmedString(b.displayPhonePublic, 40) : void 0;
    const claimedBusinessId = b.claimedBusinessId !== void 0 && b.claimedBusinessId !== "" ? isValidUuid(String(b.claimedBusinessId)) ? String(b.claimedBusinessId) : (() => {
      throw new ApiError(400, "Invalid claimed business ID.", "INVALID_ID");
    })() : void 0;
    let lat = null;
    let lng = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) {
        throw new ApiError(400, "Invalid coordinates.", "INVALID_COORDINATES");
      }
      lat = Number(Number(b.latitude).toFixed(6));
      lng = Number(Number(b.longitude).toFixed(6));
    }
    const upd = await queryDb(
      `UPDATE business_directory_entries
       SET directory_status = COALESCE($1, directory_status),
           location_verification_status = COALESCE($2, location_verification_status),
           street_address = COALESCE($3, street_address),
           area = COALESCE($4, area),
           latitude = COALESCE($5, latitude),
           longitude = COALESCE($6, longitude),
           source_evidence_note = CASE WHEN $7::boolean THEN $8 ELSE source_evidence_note END,
           display_phone_public = CASE WHEN $9::boolean THEN $10 ELSE display_phone_public END,
           claimed_business_id = CASE WHEN $11::boolean THEN $12::uuid ELSE claimed_business_id END
       WHERE id = $13
       RETURNING id, business_name, directory_status, location_verification_status,
                 latitude, longitude, place_id, formatted_address, source_evidence_note`,
      [
        directoryStatus,
        locationVerificationStatus,
        streetAddress,
        area,
        lat,
        lng,
        sourceEvidenceNote !== void 0,
        sourceEvidenceNote ?? null,
        displayPhonePublic !== void 0,
        displayPhonePublic ?? null,
        claimedBusinessId !== void 0,
        claimedBusinessId ?? null,
        id
      ]
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, "Directory entry not found.", "NOT_FOUND");
    }
    const r = upd.rows[0];
    res.status(200).json({
      entry: {
        id: r.id,
        businessName: r.business_name,
        directoryStatus: r.directory_status,
        locationVerificationStatus: r.location_verification_status,
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        placeId: r.place_id,
        formattedAddress: r.formatted_address,
        sourceEvidenceNote: r.source_evidence_note
      }
    });
  } catch (err) {
    next(err);
  }
}
async function regeocodeAdminDirectoryEntry(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid directory entry ID.", "INVALID_ID");
    }
    const existing = await queryDb(
      `SELECT id, business_name, street_address, area, city, state, postal_code, location_verification_status
       FROM business_directory_entries WHERE id = $1 LIMIT 1`,
      [id]
    );
    if (existing.rows.length === 0) {
      throw new ApiError(404, "Directory entry not found.", "NOT_FOUND");
    }
    const row = existing.rows[0];
    const customQuery = optionalTrimmedString(req.body?.addressQuery, 300);
    const queryStr = customQuery || `${row.business_name}, ${row.street_address}, ${row.area}, ${row.city}, ${row.state} ${row.postal_code || ""}, India`;
    const geoResults = await forwardGeocodeAddress(queryStr, "IN");
    const geo = Array.isArray(geoResults) ? geoResults.find((g) => g.latitude !== null && g.longitude !== null) || geoResults[0] : null;
    if (!geo || geo.latitude === null || geo.longitude === null) {
      throw new ApiError(
        422,
        "Google Geocoding API returned no match for this address query.",
        "GEOCODE_NO_MATCH"
      );
    }
    const nextLocStatus = row.location_verification_status === "NEEDS_REVIEW" ? "NEEDS_REVIEW" : "ADDRESS_GEOCODED";
    const upd = await queryDb(
      `UPDATE business_directory_entries
       SET latitude = $1,
           longitude = $2,
           formatted_address = $3,
           place_id = $4,
           geocode_source = 'GOOGLE_GEOCODING_V4',
           location_verification_status = $5
       WHERE id = $6
       RETURNING id, latitude, longitude, formatted_address, place_id, location_verification_status, geocode_source`,
      [geo.latitude, geo.longitude, geo.formattedAddress, geo.placeId, nextLocStatus, id]
    );
    const u = upd.rows[0];
    res.status(200).json({
      entry: {
        id: u.id,
        latitude: Number(u.latitude),
        longitude: Number(u.longitude),
        formattedAddress: u.formatted_address,
        placeId: u.place_id,
        locationVerificationStatus: u.location_verification_status,
        geocodeSource: u.geocode_source
      }
    });
  } catch (err) {
    next(err);
  }
}
async function adminResetDemoData(_req, res, next) {
  try {
    const result = await resetDemoEnvironment();
    res.status(200).json({
      reset: true,
      ...result
    });
  } catch (err) {
    next(err);
  }
}
async function getAdminPointsOverview(req, res, next) {
  try {
    const q = optionalTrimmedString(req.query.q, 80);
    const [config, ledgerRes, auditRes, customersRes] = await Promise.all([
      getActivePointsConfig(),
      queryDb(
        `SELECT pl.id, pl.user_id, u.full_name AS user_name, u.email AS user_email,
                pl.delta, pl.event_type, pl.order_id, pl.note, pl.created_at
         FROM points_ledger pl
         JOIN users u ON u.id = pl.user_id
         WHERE COALESCE(u.is_demo, FALSE) = FALSE
           AND COALESCE(pl.is_demo, FALSE) = FALSE
         ORDER BY pl.created_at DESC
         LIMIT 30`
      ),
      queryDb(
        `SELECT aal.id, u.full_name AS admin_name, aal.action, aal.target_type,
                aal.target_id, aal.details_json, aal.created_at
         FROM admin_audit_logs aal
         JOIN users u ON u.id = aal.admin_user_id
         WHERE COALESCE(aal.is_demo, FALSE) = FALSE
           AND COALESCE(u.is_demo, FALSE) = FALSE
         ORDER BY aal.created_at DESC
         LIMIT 30`
      ),
      queryDb(
        `SELECT u.id, u.full_name, u.email,
                COALESCE((SELECT SUM(pl.delta) FROM points_ledger pl WHERE pl.user_id = u.id), 0) AS balance,
                (SELECT COUNT(*) FROM orders o WHERE o.customer_user_id = u.id AND o.status = 'COMPLETED') AS completed_orders
         FROM users u
         WHERE u.role = 'CUSTOMER'
           AND COALESCE(u.is_demo, FALSE) = FALSE
           AND ($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%')
         ORDER BY balance DESC, u.created_at DESC
         LIMIT 15`,
        [q]
      )
    ]);
    res.status(200).json({
      config,
      recentLedger: ledgerRes.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userName: r.user_name,
        userEmail: r.user_email,
        delta: Number(r.delta),
        eventType: r.event_type,
        orderId: r.order_id,
        note: r.note,
        createdAt: r.created_at
      })),
      auditLogs: auditRes.rows.map((a) => ({
        id: a.id,
        adminName: a.admin_name,
        action: a.action,
        targetType: a.target_type,
        targetId: a.target_id,
        details: a.details_json || {},
        createdAt: a.created_at
      })),
      customers: customersRes.rows.map((c) => ({
        id: c.id,
        fullName: c.full_name,
        email: c.email,
        pointsBalance: Number(c.balance || 0),
        completedOrders: Number(c.completed_orders || 0)
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function updateAdminPointsConfig(req, res, next) {
  try {
    const b = req.body || {};
    const pointsPerCompletedOrder = Number(b.pointsPerCompletedOrder);
    const pointsPer100Inr = Number(b.pointsPer100Inr);
    const referralBonusPoints = Number(b.referralBonusPoints);
    const minOrderCentsForPoints = Number(b.minOrderCentsForPoints);
    if (!Number.isInteger(pointsPerCompletedOrder) || pointsPerCompletedOrder < 0 || pointsPerCompletedOrder > 500 || !Number.isInteger(pointsPer100Inr) || pointsPer100Inr < 0 || pointsPer100Inr > 500 || !Number.isInteger(referralBonusPoints) || referralBonusPoints < 0 || referralBonusPoints > 1e3 || !Number.isInteger(minOrderCentsForPoints) || minOrderCentsForPoints < 0 || minOrderCentsForPoints > 5e5) {
      throw new ApiError(400, "All points configuration parameters must be valid non-negative integers.", "INVALID_POINTS_CONFIG");
    }
    const updated = await updatePointsConfigByAdmin({
      adminUserId: req.user.id,
      pointsPerCompletedOrder,
      pointsPer100Inr,
      referralBonusPoints,
      minOrderCentsForPoints
    });
    res.status(200).json({ config: updated });
  } catch (err) {
    next(err);
  }
}
async function adjustAdminCustomerPoints(req, res, next) {
  try {
    const targetUserId = typeof req.body?.userId === "string" ? req.body.userId.trim() : "";
    const delta = Number(req.body?.delta);
    const note = optionalTrimmedString(req.body?.note || req.body?.reason, 240);
    if (!isValidUuid(targetUserId)) {
      throw new ApiError(400, "Valid customer user ID is required.", "INVALID_USER_ID");
    }
    if (!note || note.length < 4) {
      throw new ApiError(400, "An audit note/reason of at least 4 characters is required.", "MISSING_AUDIT_NOTE");
    }
    const adjustment = await adjustUserPointsByAdmin({
      adminUserId: req.user.id,
      targetUserId,
      delta,
      note
    });
    await dispatchNotification({
      userId: targetUserId,
      role: "CUSTOMER",
      eventType: "POINTS_ADJUSTED",
      title: delta > 0 ? `+${delta} TAVLO Points credited` : `${delta} TAVLO Points adjusted`,
      body: `${note} (Current balance: ${adjustment.newBalance} pts)`,
      linkPath: "/customer/points",
      entityType: "points_ledger",
      entityId: adjustment.ledgerEntryId,
      dedupKey: `pts_adj_${adjustment.ledgerEntryId}`,
      preferenceCategory: "orderUpdates"
    });
    res.status(201).json({ adjustment });
  } catch (err) {
    next(err);
  }
}
async function listAdminWaitlistRequests(_req, res, next) {
  try {
    const [summaryRes, recentRes] = await Promise.all([
      queryDb(
        `SELECT MAX(city_name) AS city_name, MAX(state_name) AS state_name,
                COUNT(*) AS request_count, MAX(created_at) AS latest_at
         FROM city_waitlist_requests
         WHERE COALESCE(is_demo, FALSE) = FALSE
         GROUP BY LOWER(city_name)
         ORDER BY request_count DESC, latest_at DESC
         LIMIT 25`
      ),
      queryDb(
        `SELECT id, city_name, state_name, locality, email, created_at
         FROM city_waitlist_requests
         WHERE COALESCE(is_demo, FALSE) = FALSE
         ORDER BY created_at DESC
         LIMIT 40`
      )
    ]);
    res.status(200).json({
      summary: summaryRes.rows.map((s) => ({
        cityName: s.city_name,
        stateName: s.state_name,
        requestCount: Number(s.request_count || 0),
        latestAt: s.latest_at
      })),
      requests: recentRes.rows.map((r) => ({
        id: r.id,
        cityName: r.city_name,
        stateName: r.state_name,
        locality: r.locality,
        email: r.email,
        createdAt: r.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}

// server/routes/adminRoutes.ts
var router9 = Router10();
router9.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.ADMIN));
router9.get("/dashboard", getAdminOverview);
router9.get("/overview", getAdminOverview);
router9.get("/analytics", getAdminAnalytics);
router9.get("/businesses", listAdminBusinesses);
router9.get("/businesses/:id", getAdminBusinessDetail);
router9.get("/businesses/:id/documents", listAdminBusinessDocuments);
router9.patch("/businesses/:id/approve", approveBusiness);
router9.patch("/businesses/:id/reject", rejectBusiness);
router9.patch("/businesses/:id/suspend", suspendBusiness);
router9.patch("/businesses/:id/reinstate", reinstateBusiness);
router9.get("/directory", listAdminDirectoryEntries);
router9.patch("/directory/:id", updateAdminDirectoryEntry);
router9.post("/directory/:id/geocode", regeocodeAdminDirectoryEntry);
router9.post("/demo/reset", adminResetDemoData);
router9.get("/verification-docs/:id/file", streamAdminVerificationDoc);
router9.patch("/verification-docs/:id/review", reviewAdminVerificationDoc);
router9.get("/customers", listAdminCustomers);
router9.get("/customers/:id", getAdminCustomerDetail);
router9.patch("/users/:id/status", setUserActiveStatus);
router9.get("/listings", listAdminListings);
router9.patch("/listings/:id/moderate", moderateListing);
router9.get("/orders", listAdminOrders);
router9.patch("/orders/:id/cancel", cancelAdminOrder);
router9.get("/categories", listAdminCategories);
router9.post("/categories", createAdminCategory);
router9.put("/categories/:id", updateAdminCategory);
router9.post("/subcategories", createAdminSubcategory);
router9.put("/subcategories/:id", updateAdminSubcategory);
router9.get("/locations", listAdminLocations);
router9.post("/locations", createAdminLocation);
router9.put("/locations/:id", updateAdminLocation);
router9.delete("/locations/:id", deleteAdminLocation);
router9.get("/cities", listAdminCities);
router9.post("/cities", createAdminCity);
router9.patch("/cities/:id", updateAdminCity);
router9.post("/cities/:id/areas", addAdminCityArea);
router9.delete("/areas/:id", deleteAdminCityArea);
router9.get("/waitlist", listAdminWaitlistRequests);
router9.get("/points", getAdminPointsOverview);
router9.put("/points/config", updateAdminPointsConfig);
router9.post("/points/adjust", adjustAdminCustomerPoints);
router9.get("/announcements", listAdminAnnouncements);
router9.post("/announcements", createAdminAnnouncement);
router9.get("/reservations", listAdminReservations);
router9.get("/pickup-logs", listAdminPickupLogs);
var adminRoutes_default = router9;

// server/routes/supportRoutes.ts
import { Router as Router11 } from "express";

// server/controllers/supportController.ts
init_db();
import crypto9 from "crypto";
function generateTicketNumber() {
  const stamp = Date.now().toString(36).toUpperCase().slice(-4);
  const rand = crypto9.randomBytes(2).toString("hex").toUpperCase();
  return `SUP-${stamp}${rand}`;
}
async function listSupportTickets(req, res, next) {
  try {
    const user = req.user;
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const priorityParam = typeof req.query.priority === "string" ? req.query.priority.toUpperCase() : "ALL";
    const roleParam = typeof req.query.role === "string" ? req.query.role.toUpperCase() : "ALL";
    const cityParam = optionalTrimmedString(req.query.city, 120);
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["COALESCE(st.is_demo, FALSE) = FALSE", "COALESCE(u.is_demo, FALSE) = FALSE"];
    const params = [];
    if (user.role !== USER_ROLES.ADMIN) {
      params.push(user.id);
      conditions.push(`st.creator_user_id = $${params.length}`);
    } else if (roleParam === "CUSTOMER" || roleParam === "BUSINESS") {
      params.push(roleParam);
      conditions.push(`st.creator_role = $${params.length}`);
    }
    if (SUPPORT_STATUSES.includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`st.status = $${params.length}`);
    } else if (statusParam === "ACTIVE_QUEUE") {
      conditions.push(`st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER')`);
    }
    if (SUPPORT_PRIORITIES.includes(priorityParam)) {
      params.push(priorityParam);
      conditions.push(`st.priority = $${params.length}`);
    }
    if (cityParam && cityParam !== "All") {
      params.push(cityParam);
      conditions.push(`LOWER(COALESCE(st.city, '')) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(st.ticket_number ILIKE $${idx} OR st.subject ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(b.business_name, '') ILIKE $${idx})`
      );
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const [countRes, summaryRes, rowsRes] = await Promise.all([
      queryDb(
        `SELECT COUNT(*) AS total
         FROM support_tickets st
         JOIN users u ON u.id = st.creator_user_id
         LEFT JOIN businesses b ON b.id = st.business_id
         ${whereClause}`,
        params
      ),
      user.role === USER_ROLES.ADMIN ? queryDb(
        `SELECT
               COUNT(*) FILTER (WHERE status = 'OPEN') AS open_count,
               COUNT(*) FILTER (WHERE status = 'IN_PROGRESS') AS in_progress_count,
               COUNT(*) FILTER (WHERE status = 'WAITING_ON_USER') AS waiting_count,
               COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) AS resolved_count,
               COUNT(*) FILTER (WHERE priority IN ('HIGH', 'URGENT') AND status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER')) AS urgent_count
             FROM support_tickets
             WHERE COALESCE(is_demo, FALSE) = FALSE`
      ) : queryDb(
        `SELECT
               COUNT(*) FILTER (WHERE status = 'OPEN') AS open_count,
               COUNT(*) FILTER (WHERE status = 'IN_PROGRESS') AS in_progress_count,
               COUNT(*) FILTER (WHERE status = 'WAITING_ON_USER') AS waiting_count,
               COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) AS resolved_count,
               0 AS urgent_count
             FROM support_tickets
             WHERE creator_user_id = $1`,
        [user.id]
      ),
      queryDb(
        `SELECT
           st.id,
           st.ticket_number,
           st.creator_user_id,
           st.creator_role,
           u.full_name AS creator_name,
           u.email AS creator_email,
           st.business_id,
           COALESCE(b.display_name, b.business_name) AS business_name,
           st.order_id,
           o.order_number,
           st.city,
           st.category,
           st.priority,
           st.subject,
           st.status,
           st.assigned_admin_id,
           adm.full_name AS assigned_admin_name,
           st.last_reply_at,
           st.resolved_at,
           st.created_at,
           (SELECT COUNT(*) FROM support_ticket_messages stm
            WHERE stm.ticket_id = st.id AND ($1 = TRUE OR stm.is_internal_note = FALSE)) AS message_count,
           (SELECT COUNT(*) FROM support_ticket_attachments sta WHERE sta.ticket_id = st.id) AS attachment_count
         FROM support_tickets st
         JOIN users u ON u.id = st.creator_user_id
         LEFT JOIN businesses b ON b.id = st.business_id
         LEFT JOIN orders o ON o.id = st.order_id
         LEFT JOIN users adm ON adm.id = st.assigned_admin_id
         ${whereClause}
         ORDER BY
           CASE WHEN st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER') THEN 0 ELSE 1 END,
           CASE st.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
           st.last_reply_at DESC
         LIMIT $${params.length + 2} OFFSET $${params.length + 3}`,
        [user.role === USER_ROLES.ADMIN, ...params, limit, offset]
      )
    ]);
    const total = Number(countRes.rows[0]?.total || 0);
    const sum = summaryRes.rows[0];
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        ticketNumber: r.ticket_number,
        creatorUserId: r.creator_user_id,
        creatorRole: r.creator_role,
        creatorName: r.creator_name,
        creatorEmail: r.creator_email,
        businessId: r.business_id,
        businessName: r.business_name,
        orderId: r.order_id,
        orderNumber: r.order_number,
        city: r.city,
        category: r.category,
        priority: r.priority,
        subject: r.subject,
        status: r.status,
        assignedAdminId: r.assigned_admin_id,
        assignedAdminName: r.assigned_admin_name,
        lastReplyAt: r.last_reply_at,
        resolvedAt: r.resolved_at,
        createdAt: r.created_at,
        messageCount: Number(r.message_count || 0),
        attachmentCount: Number(r.attachment_count || 0)
      })),
      summary: {
        open: Number(sum?.open_count || 0),
        inProgress: Number(sum?.in_progress_count || 0),
        waitingOnUser: Number(sum?.waiting_count || 0),
        resolved: Number(sum?.resolved_count || 0),
        urgentOpen: Number(sum?.urgent_count || 0)
      },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function createSupportTicket(req, res, next) {
  try {
    const user = req.user;
    if (user.role !== USER_ROLES.CUSTOMER && user.role !== USER_ROLES.BUSINESS) {
      throw new ApiError(403, "Only customer or business accounts can open support tickets.", "FORBIDDEN");
    }
    const body = req.body || {};
    const subject = optionalTrimmedString(body.subject, 180);
    const message = optionalTrimmedString(body.message, 4e3);
    const category = typeof body.category === "string" && SUPPORT_CATEGORIES.includes(body.category.toUpperCase()) ? body.category.toUpperCase() : "GENERAL";
    const priority = typeof body.priority === "string" && SUPPORT_PRIORITIES.includes(body.priority.toUpperCase()) ? body.priority.toUpperCase() : "MEDIUM";
    const orderId = optionalTrimmedString(body.orderId, 60);
    const cityInput = optionalTrimmedString(body.city, 120);
    const attachmentDataUrl = typeof body.attachmentDataUrl === "string" ? body.attachmentDataUrl : null;
    const attachmentFilename = optionalTrimmedString(body.attachmentFilename, 120) || "attachment";
    if (!isNonEmptyString(subject, 180) || subject.length < 3) {
      throw new ApiError(400, "Please enter a subject of at least 3 characters.", "INVALID_SUBJECT");
    }
    if (!isNonEmptyString(message, 4e3) || message.length < 5) {
      throw new ApiError(400, "Please enter details of at least 5 characters.", "INVALID_MESSAGE");
    }
    if (orderId && !isValidUuid(orderId)) {
      throw new ApiError(400, "Invalid order reference ID.", "INVALID_ORDER_ID");
    }
    const created = await withTransaction(async (client) => {
      let businessId = null;
      let resolvedCity = cityInput;
      if (user.role === USER_ROLES.BUSINESS) {
        const bizRes = await client.query(
          `SELECT id, city FROM businesses WHERE owner_user_id = $1 LIMIT 1`,
          [user.id]
        );
        businessId = bizRes.rows[0]?.id || null;
        if (!resolvedCity && bizRes.rows[0]?.city) {
          resolvedCity = bizRes.rows[0].city;
        }
      } else {
        const profRes = await client.query(
          `SELECT city FROM customer_profiles WHERE user_id = $1 LIMIT 1`,
          [user.id]
        );
        if (!resolvedCity && profRes.rows[0]?.city) {
          resolvedCity = profRes.rows[0].city;
        }
      }
      if (orderId) {
        const ordRes = await client.query(
          `SELECT id, business_id, customer_user_id FROM orders WHERE id = $1 LIMIT 1`,
          [orderId]
        );
        if (ordRes.rows.length === 0) {
          throw new ApiError(404, "Referenced order not found.", "ORDER_NOT_FOUND");
        }
        const ord = ordRes.rows[0];
        if (user.role === USER_ROLES.CUSTOMER && ord.customer_user_id !== user.id) {
          throw new ApiError(403, "You can only link your own orders.", "FORBIDDEN");
        }
        if (user.role === USER_ROLES.BUSINESS && businessId && ord.business_id !== businessId) {
          throw new ApiError(403, "You can only link orders belonging to your business.", "FORBIDDEN");
        }
        if (!businessId) businessId = ord.business_id;
      }
      const ticketNumber = generateTicketNumber();
      const ticketRes = await client.query(
        `INSERT INTO support_tickets (
           ticket_number, creator_user_id, creator_role, business_id, order_id,
           city, category, priority, subject, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'OPEN')
         RETURNING id, ticket_number, status, created_at`,
        [
          ticketNumber,
          user.id,
          user.role,
          businessId,
          orderId,
          resolvedCity || "Rajahmundry",
          category,
          priority,
          subject
        ]
      );
      const ticket = ticketRes.rows[0];
      const msgRes = await client.query(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, $3, $4, FALSE)
         RETURNING id`,
        [ticket.id, user.id, user.role, message]
      );
      if (attachmentDataUrl) {
        const stored = await storePrivateSupportAttachment({
          ticketId: ticket.id,
          dataUrl: attachmentDataUrl,
          originalFilename: attachmentFilename
        });
        await client.query(
          `INSERT INTO support_ticket_attachments (
             ticket_id, message_id, uploaded_by_user_id, storage_key,
             original_filename, mime_type, file_size_bytes
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            ticket.id,
            msgRes.rows[0].id,
            user.id,
            stored.storageKey,
            stored.originalFilename,
            stored.mimeType,
            stored.fileSizeBytes
          ]
        );
      }
      return ticket;
    });
    await dispatchAdminNotifications({
      eventType: "SUPPORT_TICKET_OPENED",
      title: `New support ticket ${created.ticket_number}`,
      body: `${user.fullName} (${user.role.toLowerCase()}): ${subject}`,
      linkPath: "/admin/support",
      entityType: "support_ticket",
      entityId: created.id,
      dedupKey: `support_new_${created.id}`
    });
    res.status(201).json({
      ticket: {
        id: created.id,
        ticketNumber: created.ticket_number,
        status: created.status,
        subject,
        category,
        priority,
        createdAt: created.created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function getSupportTicketDetail(req, res, next) {
  try {
    const user = req.user;
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) {
      throw new ApiError(400, "Invalid ticket ID.", "INVALID_ID");
    }
    const ticketRes = await queryDb(
      `SELECT
         st.*,
         u.full_name AS creator_name,
         u.email AS creator_email,
         COALESCE(b.display_name, b.business_name) AS business_name,
         o.order_number,
         adm.full_name AS assigned_admin_name
       FROM support_tickets st
       JOIN users u ON u.id = st.creator_user_id
       LEFT JOIN businesses b ON b.id = st.business_id
       LEFT JOIN orders o ON o.id = st.order_id
       LEFT JOIN users adm ON adm.id = st.assigned_admin_id
       WHERE st.id = $1
       LIMIT 1`,
      [ticketId]
    );
    if (ticketRes.rows.length === 0) {
      throw new ApiError(404, "Support ticket not found.", "TICKET_NOT_FOUND");
    }
    const t = ticketRes.rows[0];
    if (user.role !== USER_ROLES.ADMIN && t.creator_user_id !== user.id) {
      throw new ApiError(403, "You do not have permission to view this support ticket.", "FORBIDDEN");
    }
    const includeInternal = user.role === USER_ROLES.ADMIN;
    const [messagesRes, attachmentsRes] = await Promise.all([
      queryDb(
        `SELECT stm.id, stm.sender_user_id, stm.sender_role, u.full_name AS sender_name,
                stm.message, stm.is_internal_note, stm.created_at
         FROM support_ticket_messages stm
         JOIN users u ON u.id = stm.sender_user_id
         WHERE stm.ticket_id = $1
           AND ($2 = TRUE OR stm.is_internal_note = FALSE)
         ORDER BY stm.created_at ASC`,
        [ticketId, includeInternal]
      ),
      queryDb(
        `SELECT id, message_id, original_filename, mime_type, file_size_bytes, created_at
         FROM support_ticket_attachments
         WHERE ticket_id = $1
         ORDER BY created_at ASC`,
        [ticketId]
      )
    ]);
    const attByMsg = /* @__PURE__ */ new Map();
    for (const a of attachmentsRes.rows) {
      if (!a.message_id) continue;
      const list = attByMsg.get(a.message_id) || [];
      list.push({
        id: a.id,
        originalFilename: a.original_filename,
        mimeType: a.mime_type,
        fileSizeBytes: a.file_size_bytes
      });
      attByMsg.set(a.message_id, list);
    }
    res.status(200).json({
      ticket: {
        id: t.id,
        ticketNumber: t.ticket_number,
        creatorUserId: t.creator_user_id,
        creatorRole: t.creator_role,
        creatorName: t.creator_name,
        creatorEmail: t.creator_email,
        businessId: t.business_id,
        businessName: t.business_name,
        orderId: t.order_id,
        orderNumber: t.order_number,
        city: t.city,
        category: t.category,
        priority: t.priority,
        subject: t.subject,
        status: t.status,
        assignedAdminId: t.assigned_admin_id,
        assignedAdminName: t.assigned_admin_name,
        lastReplyAt: t.last_reply_at,
        resolvedAt: t.resolved_at,
        createdAt: t.created_at
      },
      messages: messagesRes.rows.map((m) => ({
        id: m.id,
        senderUserId: m.sender_user_id,
        senderRole: m.sender_role,
        senderName: m.sender_name,
        message: m.message,
        isInternalNote: m.is_internal_note,
        createdAt: m.created_at,
        attachments: attByMsg.get(m.id) || []
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function replyToSupportTicket(req, res, next) {
  try {
    const user = req.user;
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) {
      throw new ApiError(400, "Invalid ticket ID.", "INVALID_ID");
    }
    const body = req.body || {};
    const message = optionalTrimmedString(body.message, 4e3);
    const isInternalNote = user.role === USER_ROLES.ADMIN && Boolean(body.isInternalNote);
    const attachmentDataUrl = typeof body.attachmentDataUrl === "string" ? body.attachmentDataUrl : null;
    const attachmentFilename = optionalTrimmedString(body.attachmentFilename, 120) || "attachment";
    if (!isNonEmptyString(message, 4e3)) {
      throw new ApiError(400, "Reply message cannot be empty.", "INVALID_MESSAGE");
    }
    const replyOutcome = await withTransaction(async (client) => {
      const tRes = await client.query(
        `SELECT id, ticket_number, creator_user_id, creator_role, status, subject
         FROM support_tickets
         WHERE id = $1
         FOR UPDATE`,
        [ticketId]
      );
      if (tRes.rows.length === 0) {
        throw new ApiError(404, "Support ticket not found.", "TICKET_NOT_FOUND");
      }
      const ticket = tRes.rows[0];
      if (user.role !== USER_ROLES.ADMIN && ticket.creator_user_id !== user.id) {
        throw new ApiError(403, "You do not have permission to reply to this ticket.", "FORBIDDEN");
      }
      const msgRes = await client.query(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, created_at`,
        [ticket.id, user.id, user.role, message, isInternalNote]
      );
      if (attachmentDataUrl && !isInternalNote) {
        const stored = await storePrivateSupportAttachment({
          ticketId: ticket.id,
          dataUrl: attachmentDataUrl,
          originalFilename: attachmentFilename
        });
        await client.query(
          `INSERT INTO support_ticket_attachments (
             ticket_id, message_id, uploaded_by_user_id, storage_key,
             original_filename, mime_type, file_size_bytes
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            ticket.id,
            msgRes.rows[0].id,
            user.id,
            stored.storageKey,
            stored.originalFilename,
            stored.mimeType,
            stored.fileSizeBytes
          ]
        );
      }
      let nextStatus = ticket.status;
      if (!isInternalNote) {
        if (user.role === USER_ROLES.ADMIN) {
          nextStatus = typeof body.status === "string" && SUPPORT_STATUSES.includes(body.status.toUpperCase()) ? body.status.toUpperCase() : ticket.status === "OPEN" ? "IN_PROGRESS" : ticket.status;
        } else if (ticket.status === "WAITING_ON_USER" || ticket.status === "RESOLVED") {
          nextStatus = "OPEN";
        }
      }
      await client.query(
        `UPDATE support_tickets
         SET status = $1,
             last_reply_at = NOW(),
             assigned_admin_id = CASE WHEN $2 = 'ADMIN' AND assigned_admin_id IS NULL THEN $3 ELSE assigned_admin_id END,
             resolved_at = CASE WHEN $1 IN ('RESOLVED', 'CLOSED') THEN COALESCE(resolved_at, NOW()) ELSE NULL END
         WHERE id = $4`,
        [nextStatus, user.role, user.id, ticket.id]
      );
      return { ticket, nextStatus, messageId: msgRes.rows[0].id, createdAt: msgRes.rows[0].created_at };
    });
    if (!isInternalNote) {
      if (user.role === USER_ROLES.ADMIN) {
        await dispatchNotification({
          userId: replyOutcome.ticket.creator_user_id,
          role: replyOutcome.ticket.creator_role,
          eventType: "SUPPORT_TICKET_REPLY",
          title: `Support reply on ${replyOutcome.ticket.ticket_number}`,
          body: message.slice(0, 180),
          linkPath: replyOutcome.ticket.creator_role === "BUSINESS" ? "/business/support" : "/customer/support",
          entityType: "support_ticket",
          entityId: replyOutcome.ticket.id,
          dedupKey: `sup_reply_${replyOutcome.messageId}`
        });
      } else {
        await dispatchAdminNotifications({
          eventType: "SUPPORT_TICKET_USER_REPLY",
          title: `New reply on ${replyOutcome.ticket.ticket_number}`,
          body: `${user.fullName}: ${message.slice(0, 160)}`,
          linkPath: "/admin/support",
          entityType: "support_ticket",
          entityId: replyOutcome.ticket.id,
          dedupKey: `sup_ureply_${replyOutcome.messageId}`
        });
      }
    }
    res.status(201).json({
      message: {
        id: replyOutcome.messageId,
        createdAt: replyOutcome.createdAt,
        isInternalNote
      },
      ticketStatus: replyOutcome.nextStatus
    });
  } catch (err) {
    next(err);
  }
}
async function updateSupportTicketStatus(req, res, next) {
  try {
    const user = req.user;
    if (user.role !== USER_ROLES.ADMIN) {
      throw new ApiError(403, "Only administrators can modify ticket workflow status or priority.", "FORBIDDEN");
    }
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) {
      throw new ApiError(400, "Invalid ticket ID.", "INVALID_ID");
    }
    const body = req.body || {};
    const status = typeof body.status === "string" && SUPPORT_STATUSES.includes(body.status.toUpperCase()) ? body.status.toUpperCase() : null;
    const priority = typeof body.priority === "string" && SUPPORT_PRIORITIES.includes(body.priority.toUpperCase()) ? body.priority.toUpperCase() : null;
    const assignToMe = Boolean(body.assignToMe);
    const upd = await queryDb(
      `UPDATE support_tickets
       SET status = COALESCE($1, status),
           priority = COALESCE($2, priority),
           assigned_admin_id = CASE WHEN $3 THEN $4 ELSE assigned_admin_id END,
           resolved_at = CASE
             WHEN COALESCE($1, status) IN ('RESOLVED', 'CLOSED') THEN COALESCE(resolved_at, NOW())
             ELSE NULL
           END
       WHERE id = $5
       RETURNING id, ticket_number, creator_user_id, creator_role, status, priority, assigned_admin_id, resolved_at`,
      [status, priority, assignToMe, user.id, ticketId]
    );
    if (upd.rows.length === 0) {
      throw new ApiError(404, "Support ticket not found.", "TICKET_NOT_FOUND");
    }
    const row = upd.rows[0];
    if (status) {
      await dispatchNotification({
        userId: row.creator_user_id,
        role: row.creator_role,
        eventType: "SUPPORT_TICKET_STATUS",
        title: `Ticket ${row.ticket_number} is now ${row.status.replace(/_/g, " ")}`,
        body: `Your support request status was updated by TAVLO Support.`,
        linkPath: row.creator_role === "BUSINESS" ? "/business/support" : "/customer/support",
        entityType: "support_ticket",
        entityId: row.id,
        dedupKey: `sup_status_${row.id}_${row.status}_${Date.now()}`
      });
    }
    res.status(200).json({
      ticket: {
        id: row.id,
        status: row.status,
        priority: row.priority,
        assignedAdminId: row.assigned_admin_id,
        resolvedAt: row.resolved_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function streamSupportAttachment(req, res, next) {
  try {
    const user = req.user;
    const attId = req.params.id;
    if (!isValidUuid(attId)) {
      throw new ApiError(400, "Invalid attachment ID.", "INVALID_ID");
    }
    const attRes = await queryDb(
      `SELECT sta.storage_key, sta.original_filename, sta.mime_type, st.creator_user_id
       FROM support_ticket_attachments sta
       JOIN support_tickets st ON st.id = sta.ticket_id
       WHERE sta.id = $1
       LIMIT 1`,
      [attId]
    );
    if (attRes.rows.length === 0) {
      throw new ApiError(404, "Attachment not found.", "ATTACHMENT_NOT_FOUND");
    }
    const att = attRes.rows[0];
    if (user.role !== USER_ROLES.ADMIN && att.creator_user_id !== user.id) {
      throw new ApiError(403, "You do not have permission to access this attachment.", "FORBIDDEN");
    }
    await sendStoredPrivateFile(res, {
      storageKey: att.storage_key,
      mimeType: att.mime_type,
      originalFilename: att.original_filename,
      kind: "support_attachment"
    });
  } catch (err) {
    next(err);
  }
}

// server/routes/supportRoutes.ts
var router10 = Router11();
router10.use(requireDatabaseConfigured, authenticateRequest);
router10.get("/tickets", listSupportTickets);
router10.post("/tickets", createSupportTicket);
router10.get("/tickets/:id", getSupportTicketDetail);
router10.post("/tickets/:id/messages", replyToSupportTicket);
router10.patch("/tickets/:id", updateSupportTicketStatus);
router10.get("/attachments/:id/file", streamSupportAttachment);
var supportRoutes_default = router10;

// server/routes/demoRoutes.ts
import { Router as Router13 } from "express";

// server/controllers/demoController.ts
init_db();
init_env();
import crypto10 from "crypto";
var DEMO_EMAIL_BY_ROLE = {
  CUSTOMER: "demo-customer@tavlo.local",
  BUSINESS: "demo-partner@tavlo.local",
  ADMIN: "demo-admin@tavlo.local"
};
var VALID_DEMO_ROLES = /* @__PURE__ */ new Set(["CUSTOMER", "BUSINESS", "ADMIN"]);
var DEMO_SESSION_TTL_MS = 4 * 60 * 60 * 1e3;
var EPHEMERAL_DEMO_KEY = crypto10.randomBytes(32).toString("hex");
var revokedDemoTokens = /* @__PURE__ */ new Map();
function pruneRevokedDemoTokens(now = Date.now()) {
  if (revokedDemoTokens.size <= 200) return;
  for (const [jti, exp] of revokedDemoTokens.entries()) {
    if (exp <= now) revokedDemoTokens.delete(jti);
  }
}
var warnedEphemeralDemoSecret = false;
function getDemoSigningSecret() {
  const configured = envConfig.demoSessionSecret || envConfig.pickupCodeSecret;
  if (configured) return configured;
  if (envConfig.isServerless && !warnedEphemeralDemoSecret) {
    warnedEphemeralDemoSecret = true;
    console.warn(
      "[TAVLO Demo] DEMO_SESSION_SECRET is not set on this serverless runtime; demo cookies will not verify across cold starts or instances."
    );
  }
  return EPHEMERAL_DEMO_KEY;
}
function isHttpsRequest2(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  return Boolean(req.secure || proto.includes("https"));
}
function setDemoSessionCookie(req, res, token) {
  const maxAge = Math.floor(DEMO_SESSION_TTL_MS / 1e3);
  const attrs = isHttpsRequest2(req) ? "HttpOnly; Secure; SameSite=None; Partitioned" : "HttpOnly; SameSite=Lax";
  res.append(
    "Set-Cookie",
    `${DEMO_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; ${attrs}`
  );
}
function signDemoToken(role) {
  const now = Date.now();
  const payload = {
    v: 1,
    isDemo: true,
    role,
    jti: crypto10.randomUUID(),
    iat: now,
    exp: now + DEMO_SESSION_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto10.createHmac("sha256", getDemoSigningSecret()).update(encoded).digest("base64url");
  return { token: `${encoded}.${sig}`, payload };
}
function verifyDemoToken(rawToken) {
  if (!rawToken || typeof rawToken !== "string") return null;
  const parts = rawToken.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;
  try {
    const expectedSig = crypto10.createHmac("sha256", getDemoSigningSecret()).update(encoded).digest("base64url");
    const a = Buffer.from(providedSig, "utf8");
    const b = Buffer.from(expectedSig, "utf8");
    if (a.length !== b.length || !crypto10.timingSafeEqual(a, b)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (parsed.v !== 1 || parsed.isDemo !== true || !parsed.role || !VALID_DEMO_ROLES.has(parsed.role) || typeof parsed.exp !== "number" || parsed.exp <= Date.now() || parsed.jti && revokedDemoTokens.has(parsed.jti)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function resolveDemoSessionFromRequest(req) {
  const headerToken = req.headers["x-tavlo-demo-token"];
  if (typeof headerToken === "string" && headerToken.trim()) {
    const verifiedHeader = verifyDemoToken(headerToken.trim());
    if (verifiedHeader) return verifiedHeader;
  }
  const cookieToken = extractCookieValue(req.headers.cookie, DEMO_SESSION_COOKIE_NAME);
  if (cookieToken) {
    return verifyDemoToken(cookieToken);
  }
  return null;
}
function assertDemoMutationCsrf(req) {
  const headerToken = req.headers["x-tavlo-demo-token"];
  if (typeof headerToken === "string" && headerToken.trim()) {
    return;
  }
  if (!isCookieMutationCsrfSafe(req)) {
    throw new ApiError(403, "Request origin or custom header verification failed.", "CSRF_VERIFICATION_FAILED");
  }
}
async function buildEnrichedDemoSession(payload) {
  await ensureDemoEnvironmentIfMissing();
  const email = DEMO_EMAIL_BY_ROLE[payload.role];
  const userRes = await queryDb(
    `SELECT id, email, full_name, role
     FROM users
     WHERE LOWER(email) = LOWER($1)
       AND COALESCE(is_demo, FALSE) = TRUE
     LIMIT 1`,
    [email]
  );
  const demoUser = userRes.rows[0] || null;
  let demoBusiness = null;
  if (payload.role === "BUSINESS" && demoUser) {
    const bizRes = await queryDb(
      `SELECT id, business_name, display_name, approval_status, verification_status,
              is_suspended, city, neighborhood, area
       FROM businesses
       WHERE owner_user_id = $1
         AND COALESCE(is_demo, FALSE) = TRUE
       ORDER BY created_at ASC
       LIMIT 1`,
      [demoUser.id]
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
        area: b.area
      };
    }
  }
  return {
    isDemo: true,
    id: demoUser?.id || `demo-${payload.role.toLowerCase()}`,
    role: payload.role,
    fullName: demoUser?.full_name || (payload.role === "CUSTOMER" ? "Ananya Rao (Demo Customer)" : payload.role === "BUSINESS" ? "Ravi Kumar (Demo Partner)" : "Operations Lead (Demo Admin)"),
    email: demoUser?.email || email,
    business: demoBusiness,
    expiresAt: new Date(payload.exp).toISOString()
  };
}
async function getDemoSessionMe(req, res, next) {
  try {
    const session = resolveDemoSessionFromRequest(req);
    if (!session) {
      res.status(200).json({ demoSession: null });
      return;
    }
    const demoSession = await buildEnrichedDemoSession(session);
    res.status(200).json({ demoSession });
  } catch (err) {
    next(err);
  }
}
async function startDemoSession(req, res, next) {
  try {
    assertDemoMutationCsrf(req);
    const rawRole = typeof req.body?.role === "string" ? req.body.role.trim().toUpperCase() : "";
    if (!VALID_DEMO_ROLES.has(rawRole)) {
      throw new ApiError(400, "Select Customer, Business, or Admin demo role.", "INVALID_DEMO_ROLE");
    }
    const role = rawRole;
    const { token, payload } = signDemoToken(role);
    setDemoSessionCookie(req, res, token);
    const demoSession = await buildEnrichedDemoSession(payload);
    res.status(200).json({
      demoToken: token,
      demoSession
    });
  } catch (err) {
    next(err);
  }
}
async function exitDemoSession(req, res, next) {
  try {
    assertDemoMutationCsrf(req);
    const active = resolveDemoSessionFromRequest(req);
    if (active?.jti) {
      pruneRevokedDemoTokens();
      revokedDemoTokens.set(active.jti, active.exp);
    }
    clearDemoSessionCookie(req, res);
    res.status(200).json({ exited: true, demoSession: null });
  } catch (err) {
    next(err);
  }
}
async function getPublicDemoStatus(_req, res, next) {
  try {
    const summary = await getDemoStatusSummary();
    res.status(200).json({
      demoModeAvailable: true,
      simulatedNotice: "Demo Mode displays isolated simulated data only (is_demo = TRUE). No real payments, accounts, or notifications are affected.",
      ...summary
    });
  } catch (err) {
    next(err);
  }
}
async function resetPublicDemo(req, res, next) {
  try {
    assertDemoMutationCsrf(req);
    const demoSession = resolveDemoSessionFromRequest(req);
    if (!demoSession) {
      throw new ApiError(401, "Active Demo session required to reset sandbox items.", "DEMO_SESSION_REQUIRED");
    }
    const result = await resetDemoEnvironment();
    res.status(200).json({
      reset: true,
      simulated: true,
      role: demoSession.role,
      ...result
    });
  } catch (err) {
    next(err);
  }
}

// server/controllers/demoParityController.ts
import { Router as Router12 } from "express";

// server/controllers/demo/demoSandboxHelpers.ts
init_db();
var DEMO_EMAIL_BY_ROLE2 = {
  CUSTOMER: "demo-customer@tavlo.local",
  BUSINESS: "demo-partner@tavlo.local",
  ADMIN: "demo-admin@tavlo.local"
};
async function attachDemoActor(req, _res, next) {
  try {
    const session = resolveDemoSessionFromRequest(req);
    if (!session) {
      throw new ApiError(
        401,
        "An active demo session is required. Open Get Started to launch a demo role.",
        "DEMO_SESSION_REQUIRED"
      );
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) {
      assertDemoMutationCsrf(req);
    }
    await ensureDemoEnvironmentIfMissing();
    const email = DEMO_EMAIL_BY_ROLE2[session.role];
    const userRes = await queryDb(
      `SELECT id, email, full_name, role, is_active
       FROM users
       WHERE LOWER(email) = LOWER($1)
         AND COALESCE(is_demo, FALSE) = TRUE
       LIMIT 1`,
      [email]
    );
    if (userRes.rows.length === 0) {
      throw new ApiError(500, "Demo sandbox account could not be initialized.", "DEMO_ACTOR_MISSING");
    }
    const row = userRes.rows[0];
    req.demoRole = session.role;
    req.user = {
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      sessionId: `demo:${session.role.toLowerCase()}`
    };
    next();
  } catch (err) {
    next(err);
  }
}
function requireDemoRole(...roles) {
  return (req, _res, next) => {
    if (!req.demoRole || !roles.includes(req.demoRole)) {
      next(
        new ApiError(
          403,
          `This action requires a ${roles.join(" or ")} demo session.`,
          "DEMO_ROLE_FORBIDDEN"
        )
      );
      return;
    }
    next();
  };
}
async function getSandboxState(key, fallback, client) {
  const exec = client ? (sql, params) => client.query(sql, params) : (sql, params) => queryDb(sql, params);
  const res = await exec(`SELECT payload FROM demo_sandbox_state WHERE sandbox_key = $1 LIMIT 1`, [key]);
  const payload = res.rows[0]?.payload;
  return payload !== void 0 && payload !== null ? payload : fallback;
}
async function setSandboxState(key, payload, client) {
  const exec = client ? (sql, params) => client.query(sql, params) : (sql, params) => queryDb(sql, params);
  await exec(
    `INSERT INTO demo_sandbox_state (sandbox_key, payload, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (sandbox_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
    [key, JSON.stringify(payload)]
  );
}
async function updateSandboxState(key, fallback, updater) {
  return withTransaction(async (client) => {
    const res = await client.query(
      `SELECT payload FROM demo_sandbox_state WHERE sandbox_key = $1 FOR UPDATE`,
      [key]
    );
    const current = res.rows[0]?.payload !== void 0 && res.rows[0]?.payload !== null ? res.rows[0].payload : fallback;
    const nextVal = updater(current);
    await setSandboxState(key, nextVal, client);
    return nextVal;
  });
}
async function appendDemoAuditLog(input) {
  const entry = {
    id: crypto.randomUUID(),
    adminName: input.adminName,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId ?? null,
    details: input.details || {},
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  await updateSandboxState("audit_logs", [], (logs) => [entry, ...Array.isArray(logs) ? logs : []].slice(0, 80));
}
async function getSandboxCityCoverage(requestedCity) {
  const cities = await getSandboxState("cities", []);
  const operationalCities = cities.filter((c) => c.isOperational);
  const upcomingCities = cities.filter((c) => !c.isOperational);
  const defaultCity = operationalCities[0] || cities[0] || null;
  const raw = (requestedCity || "").trim().toLowerCase();
  if (!raw || raw === "all" || raw === "rajahmundry" || raw === "rajamahendravaram") {
    const matched = operationalCities.find((c) => c.canonicalSlug === "rajahmundry" || c.cityName.toLowerCase().includes("rajahmundry")) || defaultCity;
    return {
      supported: true,
      matchedCity: matched,
      operationalCities,
      upcomingCities,
      defaultCity,
      message: null
    };
  }
  const matchedOp = operationalCities.find(
    (c) => c.cityName.toLowerCase() === raw || c.canonicalSlug.toLowerCase() === raw || c.aliases.some((a) => a.toLowerCase() === raw)
  );
  if (matchedOp) {
    return {
      supported: true,
      matchedCity: matchedOp,
      operationalCities,
      upcomingCities,
      defaultCity,
      message: null
    };
  }
  const matchedUp = upcomingCities.find(
    (c) => c.cityName.toLowerCase() === raw || c.canonicalSlug.toLowerCase() === raw || c.aliases.some((a) => a.toLowerCase() === raw)
  );
  return {
    supported: false,
    matchedCity: matchedUp || null,
    operationalCities,
    upcomingCities,
    defaultCity,
    message: matchedUp ? `${matchedUp.cityName} is coming soon in this sandbox! Active demo stores are currently seeded in ${defaultCity?.cityName || "Rajahmundry"}.` : `We haven't launched in "${requestedCity}" yet. Explore active demo stores in ${defaultCity?.cityName || "Rajahmundry"} or join the waitlist.`
  };
}
async function getOwnedDemoBusiness(userId) {
  const res = await queryDb(
    `SELECT * FROM businesses WHERE owner_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`,
    [userId]
  );
  if (res.rows.length === 0) {
    throw new ApiError(404, "Demo business profile not found.", "BUSINESS_NOT_FOUND");
  }
  return res.rows[0];
}
function buildDemoRegionFilter(query, alias = "b", startIndex = 1) {
  const str = (v, max = 120) => typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
  const country = str(query.country, 80);
  const state = str(query.state, 80);
  const city = str(query.city, 120);
  const area = str(query.area, 120);
  const conds = [`COALESCE(${alias}.is_demo, FALSE) = TRUE`];
  const params = [];
  if (country && country !== "All") {
    params.push(country);
    conds.push(`LOWER(${alias}.country) = LOWER($${startIndex + params.length - 1})`);
  }
  if (state && state !== "All") {
    params.push(state);
    conds.push(`LOWER(COALESCE(${alias}.state, '')) = LOWER($${startIndex + params.length - 1})`);
  }
  if (city && city !== "All") {
    params.push(city);
    conds.push(`LOWER(${alias}.city) = LOWER($${startIndex + params.length - 1})`);
  }
  if (area && area !== "All") {
    params.push(area);
    conds.push(
      `LOWER(COALESCE(${alias}.area, ${alias}.neighborhood)) = LOWER($${startIndex + params.length - 1})`
    );
  }
  return {
    clause: conds.join(" AND "),
    params
  };
}
function resolveDemoRequestUser(req) {
  return req.user;
}

// server/controllers/demo/demoPublicAndCustomer.ts
init_db();
import crypto11 from "crypto";
function sanitizeStringList2(raw, maxItems = 12, maxLen = 40) {
  if (!Array.isArray(raw)) return [];
  const clean = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
    }
    if (clean.length >= maxItems) break;
  }
  return clean;
}
function generateOrderNumber2() {
  return `TVL-DM-${crypto11.randomBytes(3).toString("hex").toUpperCase()}`;
}
function generateTicketNumber2() {
  const stamp = Date.now().toString(36).toUpperCase().slice(-4);
  const rand = crypto11.randomBytes(2).toString("hex").toUpperCase();
  return `SUP-DM${stamp.slice(-2)}${rand}`;
}
async function demoPublicImpact(_req, res, next) {
  try {
    const r = await queryDb(
      `SELECT
         COALESCE((SELECT SUM(oi.quantity) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status = 'COMPLETED' AND COALESCE(o.is_demo, FALSE) = TRUE), 0) AS rescued_meals,
         (SELECT COUNT(*) FROM businesses WHERE approval_status = 'APPROVED' AND is_suspended = FALSE AND COALESCE(is_demo, FALSE) = TRUE) AS partner_stores,
         COALESCE((SELECT SUM(savings_cents) FROM orders WHERE status = 'COMPLETED' AND COALESCE(is_demo, FALSE) = TRUE), 0) AS savings_cents,
         (SELECT COUNT(*) FROM orders WHERE status = 'COMPLETED' AND COALESCE(is_demo, FALSE) = TRUE) AS completed_orders`
    );
    const row = r.rows[0];
    res.status(200).json({
      stats: {
        rescuedMeals: Number(row?.rescued_meals || 0),
        partnerStores: Number(row?.partner_stores || 0),
        customerSavingsInr: Math.round(Number(row?.savings_cents || 0) / 100),
        completedOrders: Number(row?.completed_orders || 0)
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoListFood(req, res, next) {
  try {
    await expireOverdueReservations();
    const user = resolveDemoRequestUser(req);
    const search = optionalTrimmedString(req.query.q, 120);
    const category = optionalTrimmedString(req.query.category, 80);
    const categoryId = optionalTrimmedString(req.query.categoryId, 60);
    const subcategoryId = optionalTrimmedString(req.query.subcategoryId, 60);
    const businessId = optionalTrimmedString(req.query.businessId, 60);
    const country = optionalTrimmedString(req.query.country, 80);
    const state = optionalTrimmedString(req.query.state, 80);
    const city = optionalTrimmedString(req.query.city, 120);
    const area = optionalTrimmedString(req.query.neighborhood || req.query.area, 120);
    const dietary = optionalTrimmedString(req.query.dietary, 60);
    const pickupWindow = optionalTrimmedString(req.query.pickupWindow, 30);
    const excludeAllergen = optionalTrimmedString(req.query.excludeAllergen, 60);
    const minPriceCents = req.query.minPriceCents !== void 0 ? Number(req.query.minPriceCents) : null;
    const maxPriceCents = req.query.maxPriceCents !== void 0 ? Number(req.query.maxPriceCents) : null;
    const sort = typeof req.query.sort === "string" ? req.query.sort : "pickup_asc";
    const featuredOnly = req.query.featured === "true" || req.query.featured === "1";
    const includeFilters = req.query.includeFilters !== "false";
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 18, 50);
    const offset = (page - 1) * limit;
    const latRaw = req.query.lat !== void 0 && req.query.lat !== "" ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== void 0 && req.query.lng !== "" ? Number(req.query.lng) : NaN;
    const radiusRaw = req.query.radiusKm !== void 0 && req.query.radiusKm !== "" ? Number(req.query.radiusKm) : NaN;
    const hasCoords = Number.isFinite(latRaw) && Number.isFinite(lngRaw);
    const radiusKm = Number.isFinite(radiusRaw) && radiusRaw > 0 && radiusRaw <= 100 ? radiusRaw : null;
    const swLat = req.query.swLat !== void 0 ? Number(req.query.swLat) : NaN;
    const swLng = req.query.swLng !== void 0 ? Number(req.query.swLng) : NaN;
    const neLat = req.query.neLat !== void 0 ? Number(req.query.neLat) : NaN;
    const neLng = req.query.neLng !== void 0 ? Number(req.query.neLng) : NaN;
    const hasBounds = [swLat, swLng, neLat, neLng].every(Number.isFinite);
    const coverage = await getSandboxCityCoverage(city);
    if (city && city !== "All" && !coverage.supported) {
      res.status(200).json({
        items: [],
        pagination: { page: 1, limit, total: 0, totalPages: 1 },
        filters: includeFilters ? { categories: [], cities: [], areas: [] } : void 0,
        locationCoverage: {
          supported: false,
          requestedCity: city,
          matchedCity: coverage.matchedCity,
          message: coverage.message,
          operationalCities: coverage.operationalCities,
          upcomingCities: coverage.upcomingCities
        }
      });
      return;
    }
    const conditions = [
      "fl.status = 'ACTIVE'",
      "fl.remaining_quantity > 0",
      "fl.pickup_end_at > NOW()",
      "b.approval_status = 'APPROVED'",
      "b.is_suspended = FALSE",
      "u.is_active = TRUE",
      "COALESCE(b.is_demo, FALSE) = TRUE",
      "COALESCE(fl.is_demo, FALSE) = TRUE"
    ];
    const params = [];
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(
        `(fl.title ILIKE $${idx} OR fl.description ILIKE $${idx} OR fl.category ILIKE $${idx} OR b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR COALESCE(b.area, b.neighborhood) ILIKE $${idx})`
      );
    }
    if (category && category !== "All") {
      params.push(category);
      conditions.push(`LOWER(fl.category) = LOWER($${params.length})`);
    }
    if (categoryId && isValidUuid(categoryId)) {
      params.push(categoryId);
      conditions.push(`fl.category_id = $${params.length}`);
    }
    if (subcategoryId && isValidUuid(subcategoryId)) {
      params.push(subcategoryId);
      conditions.push(`fl.subcategory_id = $${params.length}`);
    }
    if (businessId && isValidUuid(businessId)) {
      params.push(businessId);
      conditions.push(`fl.business_id = $${params.length}`);
    }
    if (country && country !== "All") {
      params.push(country);
      conditions.push(`LOWER(b.country) = LOWER($${params.length})`);
    }
    if (state && state !== "All") {
      params.push(state);
      conditions.push(`LOWER(COALESCE(b.state, '')) = LOWER($${params.length})`);
    }
    if (city && city !== "All" && coverage.matchedCity) {
      const cityAliases = Array.from(
        new Set([coverage.matchedCity.cityName, ...coverage.matchedCity.aliases].map((a) => a.toLowerCase()))
      );
      params.push(cityAliases);
      conditions.push(`LOWER(b.city) = ANY($${params.length}::text[])`);
    }
    if (area && area !== "All") {
      params.push(area);
      conditions.push(`LOWER(COALESCE(bb.area, b.area, b.neighborhood)) = LOWER($${params.length})`);
    }
    if (dietary && dietary !== "All") {
      params.push(dietary);
      conditions.push(`EXISTS (SELECT 1 FROM unnest(COALESCE(fl.dietary_labels, ARRAY[]::text[])) d WHERE LOWER(d) = LOWER($${params.length}))`);
    }
    if (excludeAllergen) {
      params.push(`%${excludeAllergen}%`);
      conditions.push(`fl.allergens NOT ILIKE $${params.length}`);
    }
    if (Number.isFinite(minPriceCents) && minPriceCents > 0) {
      params.push(Math.round(minPriceCents));
      conditions.push(`fl.surplus_price_cents >= $${params.length}`);
    }
    if (Number.isFinite(maxPriceCents) && maxPriceCents > 0) {
      params.push(Math.round(maxPriceCents));
      conditions.push(`fl.surplus_price_cents <= $${params.length}`);
    }
    if (pickupWindow === "NEXT_2H") {
      conditions.push(`fl.pickup_end_at <= NOW() + INTERVAL '2 hours'`);
    } else if (pickupWindow === "TODAY") {
      conditions.push(`fl.pickup_end_at <= (CURRENT_DATE + INTERVAL '1 day')`);
    }
    if (featuredOnly) {
      conditions.push("fl.is_featured = TRUE");
    }
    const latExpr = `COALESCE(bb.latitude, b.pickup_latitude, b.latitude)`;
    const lngExpr = `COALESCE(bb.longitude, b.pickup_longitude, b.longitude)`;
    if (hasBounds) {
      params.push(swLat, neLat, swLng, neLng);
      conditions.push(
        `${latExpr} IS NOT NULL AND ${lngExpr} IS NOT NULL AND ${latExpr} BETWEEN $${params.length - 3} AND $${params.length - 2} AND ${lngExpr} BETWEEN $${params.length - 1} AND $${params.length}`
      );
    }
    let distanceSelect = "NULL::double precision AS distance_km";
    let distanceOrder = "";
    if (hasCoords) {
      params.push(latRaw, lngRaw);
      const latIdx = params.length - 1;
      const lngIdx = params.length;
      distanceSelect = `CASE WHEN ${latExpr} IS NOT NULL AND ${lngExpr} IS NOT NULL THEN ROUND((6371 * acos(LEAST(1, GREATEST(-1, cos(radians($${latIdx})) * cos(radians(${latExpr})) * cos(radians(${lngExpr}) - radians($${lngIdx})) + sin(radians($${latIdx})) * sin(radians(${latExpr}))))))::numeric, 2)::double precision ELSE NULL END AS distance_km`;
      if (radiusKm !== null) {
        params.push(radiusKm);
        const radIdx = params.length;
        conditions.push(
          `(${latExpr} IS NULL OR ${lngExpr} IS NULL OR (6371 * acos(LEAST(1, GREATEST(-1, cos(radians($${latIdx})) * cos(radians(${latExpr})) * cos(radians(${lngExpr}) - radians($${lngIdx})) + sin(radians($${latIdx})) * sin(radians(${latExpr})))))) <= $${radIdx})`
        );
      }
      distanceOrder = "distance_km ASC NULLS LAST, fl.pickup_end_at ASC";
    }
    let orderBy = "fl.is_featured DESC, fl.pickup_end_at ASC, fl.created_at DESC";
    if (sort === "price_asc") {
      orderBy = "fl.surplus_price_cents ASC, fl.pickup_end_at ASC";
    } else if (sort === "newest") {
      orderBy = "fl.created_at DESC";
    } else if (sort === "discount_desc") {
      orderBy = "((fl.original_price_cents - fl.surplus_price_cents)::float / GREATEST(fl.original_price_cents, 1)) DESC, fl.pickup_end_at ASC";
    } else if ((sort === "nearby" || sort === "distance") && distanceOrder) {
      orderBy = distanceOrder;
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT
         fl.id, fl.business_id, fl.branch_id, bb.branch_name, fl.title, fl.category, fl.category_id, fl.subcategory_id,
         fl.unit_of_measure, fl.unit_size, fl.dietary_labels, fl.is_featured, fl.description, fl.ingredients, fl.allergens,
         fl.image_url, fl.original_price_cents, fl.surplus_price_cents, fl.total_quantity, fl.remaining_quantity,
         fl.pickup_start_at, fl.pickup_end_at, fl.created_at,
         b.business_name, b.display_name,
         COALESCE(bb.street_address, b.pickup_street_address, b.street_address) AS street_address,
         COALESCE(bb.area, b.area, b.neighborhood) AS neighborhood,
         COALESCE(bb.city, b.city) AS city,
         b.state, b.country,
         ${latExpr} AS latitude,
         ${lngExpr} AS longitude,
         b.location_verification_status,
         TRUE AS is_demo,
         ${distanceSelect}
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE ${whereClause}
       ORDER BY ${orderBy}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    const listingIds = rowsRes.rows.map((r) => r.id);
    const savedSet = /* @__PURE__ */ new Set();
    const variantsMap = /* @__PURE__ */ new Map();
    if (listingIds.length > 0) {
      const [varRes, savedRes] = await Promise.all([
        queryDb(
          `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                  remaining_quantity, is_default
           FROM product_variants
           WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
           ORDER BY is_default DESC, surplus_price_cents ASC`,
          [listingIds]
        ),
        user.role === USER_ROLES.CUSTOMER ? queryDb(
          `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = ANY($2::uuid[])`,
          [user.id, listingIds]
        ) : Promise.resolve({ rows: [] })
      ]);
      for (const v of varRes.rows) {
        const list = variantsMap.get(v.listing_id) || [];
        list.push({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default
        });
        variantsMap.set(v.listing_id, list);
      }
      for (const s of savedRes.rows) savedSet.add(s.listing_id);
    }
    let filters;
    if (includeFilters) {
      const catsState = await getSandboxState("categories", { categories: [], subcategories: [] });
      const countsRes = await queryDb(
        `SELECT fl.category, b.city, COALESCE(bb.area, b.area, b.neighborhood) AS area
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         LEFT JOIN business_branches bb ON bb.id = fl.branch_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE`
      );
      const countByCat = /* @__PURE__ */ new Map();
      const citiesSet = /* @__PURE__ */ new Set();
      const areasSet = /* @__PURE__ */ new Set();
      for (const row of countsRes.rows) {
        const key = row.category.toLowerCase();
        countByCat.set(key, (countByCat.get(key) || 0) + 1);
        if (row.city) citiesSet.add(row.city);
        if (row.area) areasSet.add(row.area);
      }
      filters = {
        categories: catsState.categories.filter((c) => c.isActive).map((c) => ({
          id: c.id,
          name: c.name,
          count: countByCat.get(c.name.toLowerCase()) || 0
        })),
        cities: Array.from(citiesSet).sort(),
        areas: Array.from(areasSet).sort()
      };
    }
    res.status(200).json({
      items: rowsRes.rows.map((row) => {
        const orig = Number(row.original_price_cents);
        const surp = Number(row.surplus_price_cents);
        return {
          id: row.id,
          businessId: row.business_id,
          branchId: row.branch_id,
          branchName: row.branch_name,
          businessName: row.display_name || row.business_name,
          title: row.title,
          category: row.category,
          categoryId: row.category_id,
          subcategoryId: row.subcategory_id,
          unitOfMeasure: row.unit_of_measure,
          unitSize: row.unit_size,
          dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
          isFeatured: row.is_featured,
          description: row.description,
          ingredients: row.ingredients,
          allergens: row.allergens,
          imageUrl: row.image_url,
          originalPriceCents: orig,
          surplusPriceCents: surp,
          discountPercentage: orig > 0 ? Math.max(0, Math.round((orig - surp) / orig * 100)) : 0,
          totalQuantity: row.total_quantity,
          remainingQuantity: row.remaining_quantity,
          pickupStartAt: row.pickup_start_at,
          pickupEndAt: row.pickup_end_at,
          streetAddress: row.street_address,
          neighborhood: row.neighborhood,
          area: row.neighborhood,
          city: row.city,
          state: row.state,
          country: row.country,
          latitude: row.latitude !== null ? Number(row.latitude) : null,
          longitude: row.longitude !== null ? Number(row.longitude) : null,
          locationVerificationStatus: row.location_verification_status,
          distanceKm: row.distance_km !== null ? Number(row.distance_km) : null,
          isDemo: true,
          isSaved: savedSet.has(row.id),
          variants: variantsMap.get(row.id) || [],
          createdAt: row.created_at
        };
      }),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      },
      filters,
      locationCoverage: {
        supported: true,
        requestedCity: city || null,
        matchedCity: coverage.matchedCity,
        message: null,
        operationalCities: coverage.operationalCities,
        upcomingCities: coverage.upcomingCities
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoSearchSuggestions(req, res, next) {
  try {
    const q = optionalTrimmedString(req.query.q, 80);
    if (!q || q.length < 2) {
      res.status(200).json({ items: [], stores: [], categories: [] });
      return;
    }
    const pattern = `%${q}%`;
    const [itemsRes, storesRes, catsState] = await Promise.all([
      queryDb(
        `SELECT fl.id, fl.title, fl.category, fl.surplus_price_cents
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
           AND (fl.title ILIKE $1 OR fl.category ILIKE $1)
         ORDER BY fl.is_featured DESC, fl.pickup_end_at ASC
         LIMIT 6`,
        [pattern]
      ),
      queryDb(
        `SELECT b.id, b.business_name, b.display_name, COALESCE(b.area, b.neighborhood) AS neighborhood, b.city
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE
           AND (b.business_name ILIKE $1 OR COALESCE(b.display_name, '') ILIKE $1 OR COALESCE(b.area, b.neighborhood) ILIKE $1)
         ORDER BY b.business_name ASC
         LIMIT 4`,
        [pattern]
      ),
      getSandboxState("categories", { categories: [], subcategories: [] })
    ]);
    const lowerQ = q.toLowerCase();
    const matchedCats = catsState.categories.filter((c) => c.isActive && c.name.toLowerCase().includes(lowerQ)).slice(0, 4).map((c) => c.name);
    res.status(200).json({
      items: itemsRes.rows.map((i) => ({
        id: i.id,
        title: i.title,
        category: i.category,
        surplusPriceCents: Number(i.surplus_price_cents)
      })),
      stores: storesRes.rows.map((s) => ({
        id: s.id,
        businessName: s.display_name || s.business_name,
        area: s.neighborhood,
        neighborhood: s.neighborhood,
        city: s.city
      })),
      categories: matchedCats
    });
  } catch (err) {
    next(err);
  }
}
async function demoFoodDetail(req, res, next) {
  try {
    await expireOverdueReservations();
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) {
      throw new ApiError(400, "Invalid food listing ID.", "INVALID_ID");
    }
    const user = resolveDemoRequestUser(req);
    const rowRes = await queryDb(
      `SELECT
         fl.*,
         bb.branch_name,
         bb.operating_hours AS branch_hours,
         b.business_name,
         b.display_name,
         b.category AS business_category,
         b.description AS business_description,
         COALESCE(bb.street_address, b.pickup_street_address, b.street_address) AS street_address,
         COALESCE(bb.area, b.area, b.neighborhood) AS neighborhood,
         COALESCE(bb.city, b.city) AS city,
         b.state,
         b.country,
         COALESCE(bb.postal_code, b.postal_code) AS postal_code,
         COALESCE(bb.landmark, b.landmark) AS landmark,
         COALESCE(bb.pickup_instructions, b.pickup_instructions) AS pickup_instructions,
         COALESCE(bb.contact_phone, b.contact_phone) AS contact_phone,
         b.fssai_license_number,
         COALESCE(bb.latitude, b.pickup_latitude, b.latitude) AS latitude,
         COALESCE(bb.longitude, b.pickup_longitude, b.longitude) AS longitude,
         b.approval_status,
         b.is_suspended,
         u.is_active AS owner_active,
         (SELECT COUNT(*) FROM followed_businesses fb WHERE fb.business_id = b.id) AS follower_count,
         EXISTS (SELECT 1 FROM followed_businesses fb WHERE fb.business_id = b.id AND fb.user_id = $2) AS is_following,
         EXISTS (SELECT 1 FROM saved_listings sl WHERE sl.listing_id = fl.id AND sl.user_id = $2) AS is_saved
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE fl.id = $1
         AND COALESCE(b.is_demo, FALSE) = TRUE
         AND COALESCE(fl.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [listingId, user.id]
    );
    if (rowRes.rows.length === 0) {
      throw new ApiError(404, "Food listing not found.", "LISTING_NOT_FOUND");
    }
    const row = rowRes.rows[0];
    if (row.approval_status !== "APPROVED" || row.is_suspended || !row.owner_active) {
      throw new ApiError(404, "Food listing not found.", "LISTING_NOT_FOUND");
    }
    const varRes = await queryDb(
      `SELECT id, variant_label, unit_size, original_price_cents, surplus_price_cents,
              total_quantity, remaining_quantity, is_default
       FROM product_variants
       WHERE listing_id = $1 AND is_active = TRUE
       ORDER BY is_default DESC, surplus_price_cents ASC`,
      [row.id]
    );
    const orig = Number(row.original_price_cents);
    const surp = Number(row.surplus_price_cents);
    res.status(200).json({
      item: {
        id: row.id,
        businessId: row.business_id,
        branchId: row.branch_id,
        branchName: row.branch_name,
        branchHours: row.branch_hours,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        isFeatured: row.is_featured,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: orig,
        surplusPriceCents: surp,
        discountPercentage: orig > 0 ? Math.max(0, Math.round((orig - surp) / orig * 100)) : 0,
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        businessName: row.display_name || row.business_name,
        businessCategory: row.business_category,
        businessDescription: row.business_description,
        streetAddress: row.street_address,
        neighborhood: row.neighborhood,
        area: row.neighborhood,
        city: row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        landmark: row.landmark,
        pickupInstructions: row.pickup_instructions,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        latitude: row.latitude !== null ? Number(row.latitude) : null,
        longitude: row.longitude !== null ? Number(row.longitude) : null,
        followerCount: Number(row.follower_count || 0),
        isFollowing: Boolean(row.is_following),
        isSaved: Boolean(row.is_saved),
        isDemo: true,
        variants: varRes.rows.map((v) => ({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default
        }))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoGeoCoverage(_req, res, next) {
  try {
    const coverage = await getSandboxCityCoverage(null);
    res.status(200).json({
      operationalCities: coverage.operationalCities,
      upcomingCities: coverage.upcomingCities,
      defaultCity: coverage.defaultCity
    });
  } catch (err) {
    next(err);
  }
}
async function demoGeoCheckCity(req, res, next) {
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const coverage = await getSandboxCityCoverage(city);
    res.status(200).json({
      supported: coverage.supported,
      requestedCity: city,
      matchedCity: coverage.matchedCity,
      message: coverage.message,
      operationalCities: coverage.operationalCities,
      upcomingCities: coverage.upcomingCities
    });
  } catch (err) {
    next(err);
  }
}
async function demoGeoWaitlist(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    const b = req.body || {};
    const cityName = optionalTrimmedString(b.cityName || b.city, 120);
    const stateName = optionalTrimmedString(b.stateName || b.state, 80);
    const locality = optionalTrimmedString(b.area || b.locality, 120);
    const email = normalizeEmail(b.email || user.email || "");
    if (!cityName || cityName.length < 2) {
      throw new ApiError(400, "Please enter your city name.", "INVALID_CITY");
    }
    if (!isValidEmail(email)) {
      throw new ApiError(400, "Please enter a valid email address.", "INVALID_EMAIL");
    }
    let createdEntry = null;
    await updateSandboxState("waitlist", [], (items) => {
      const list = Array.isArray(items) ? [...items] : [];
      const existingIdx = list.findIndex(
        (x) => x.cityName.toLowerCase() === cityName.toLowerCase() && x.email.toLowerCase() === email.toLowerCase()
      );
      if (existingIdx >= 0) {
        list[existingIdx] = {
          ...list[existingIdx],
          locality: locality || list[existingIdx].locality,
          area: locality || list[existingIdx].area,
          stateName: stateName || list[existingIdx].stateName
        };
        createdEntry = list[existingIdx];
      } else {
        createdEntry = {
          id: crypto11.randomUUID(),
          cityName,
          stateName: stateName || "Andhra Pradesh",
          locality,
          area: locality,
          email,
          createdAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        list.unshift(createdEntry);
      }
      return list;
    });
    res.status(201).json({
      registered: true,
      waitlistRequest: createdEntry,
      message: `Thanks! We added ${email} to the sandbox waitlist for ${cityName}.`
    });
  } catch (err) {
    next(err);
  }
}
async function demoGeoHierarchy(req, res, next) {
  try {
    const levelParam = typeof req.query.level === "string" ? req.query.level.toUpperCase() : "";
    const parentId = optionalTrimmedString(req.query.parentId, 60);
    const locations = await getSandboxState("locations", []);
    let items = locations.filter((l) => l.isActive);
    if (["COUNTRY", "STATE", "DISTRICT", "CITY", "AREA"].includes(levelParam)) {
      items = items.filter((l) => l.level === levelParam);
    }
    if (parentId) {
      items = items.filter((l) => l.parentId === parentId);
    }
    res.status(200).json({ items });
  } catch (err) {
    next(err);
  }
}
async function demoGeoCategories(_req, res, next) {
  try {
    const [catsState, countsRes] = await Promise.all([
      getSandboxState("categories", { categories: [], subcategories: [] }),
      queryDb(
        `SELECT fl.category, COUNT(*) AS cnt
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
           AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
         GROUP BY fl.category`
      )
    ]);
    const countMap = new Map(countsRes.rows.map((r) => [r.category.toLowerCase(), Number(r.cnt || 0)]));
    res.status(200).json({
      items: catsState.categories.filter((c) => c.isActive).map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.slug,
        description: c.description,
        iconName: c.iconName,
        sortOrder: c.sortOrder,
        activeListingsCount: countMap.get(c.name.toLowerCase()) || 0,
        subcategories: catsState.subcategories.filter((s) => s.isActive && s.categoryId === c.id)
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoGeoDirectory(req, res, next) {
  try {
    const search = optionalTrimmedString(req.query.q, 120)?.toLowerCase() || "";
    const [partnersRes, dirState] = await Promise.all([
      queryDb(
        `SELECT b.*,
                (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE) AS active_listings_count
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE
         ORDER BY b.business_name ASC`
      ),
      getSandboxState("directory", [])
    ]);
    const partnerItems = partnersRes.rows.map((row) => ({
      id: row.id,
      businessId: row.id,
      entryType: "DEMO_PARTNER",
      isPartner: true,
      isDemo: true,
      businessName: row.display_name || row.business_name,
      category: row.category,
      description: row.description,
      streetAddress: row.pickup_street_address || row.street_address,
      landmark: row.landmark,
      area: row.area || row.neighborhood,
      neighborhood: row.area || row.neighborhood,
      city: row.city,
      state: row.state,
      country: row.country,
      postalCode: row.postal_code,
      latitude: Number(row.pickup_latitude ?? row.latitude),
      longitude: Number(row.pickup_longitude ?? row.longitude),
      locationVerificationStatus: row.location_verification_status || "ADMIN_VERIFIED",
      partnerBadge: "Simulated Demo Store",
      verificationStatus: row.verification_status,
      displayPhonePublic: row.contact_phone,
      activeListingsCount: Number(row.active_listings_count || 0),
      catalogueCount: 0
    })).filter(
      (x) => !search || x.businessName.toLowerCase().includes(search) || x.area.toLowerCase().includes(search) || x.category.toLowerCase().includes(search)
    );
    const directoryItems = dirState.filter((d) => !d.claimedBusinessId && !["REJECTED", "SUSPENDED"].includes(d.directoryStatus)).map((d) => ({
      id: d.id,
      businessId: null,
      directoryEntryId: d.id,
      entryType: "DIRECTORY",
      isPartner: false,
      isDemo: false,
      businessName: d.businessName,
      category: d.category,
      description: d.sourceEvidenceNote,
      streetAddress: d.streetAddress,
      area: d.area,
      neighborhood: d.area,
      city: d.city,
      state: d.state,
      country: d.country,
      postalCode: d.postalCode,
      latitude: d.latitude,
      longitude: d.longitude,
      locationVerificationStatus: d.locationVerificationStatus,
      directoryStatus: d.directoryStatus,
      partnerBadge: "Not yet a TAVLO partner",
      displayPhonePublic: d.displayPhonePublic,
      activeListingsCount: 0,
      catalogueCount: d.catalogueCount || 0
    })).filter(
      (x) => !search || x.businessName.toLowerCase().includes(search) || x.area.toLowerCase().includes(search) || x.category.toLowerCase().includes(search)
    );
    res.status(200).json({ items: [...partnerItems, ...directoryItems] });
  } catch (err) {
    next(err);
  }
}
async function demoGeoCatalogue(req, res, next) {
  try {
    const businessId = optionalTrimmedString(req.query.businessId, 60);
    const category = optionalTrimmedString(req.query.category, 80);
    const search = optionalTrimmedString(req.query.q, 120);
    const conds = ["pci.is_available = TRUE", "COALESCE(pci.is_demo, FALSE) = TRUE"];
    const params = [];
    if (businessId && isValidUuid(businessId)) {
      params.push(businessId);
      conds.push(`pci.business_id = $${params.length}`);
    }
    if (category && category !== "All") {
      params.push(category);
      conds.push(`LOWER(pci.category) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      conds.push(`(pci.title ILIKE $${params.length} OR pci.category ILIKE $${params.length})`);
    }
    const rowsRes = await queryDb(
      `SELECT pci.id, pci.canonical_key, pci.directory_entry_id, pci.business_id,
              COALESCE(b.display_name, b.business_name) AS store_name,
              COALESCE(b.area, b.neighborhood) AS store_area,
              b.city AS store_city,
              pci.title, pci.category, pci.description, pci.unit_size, pci.price_cents,
              pci.currency, pci.variant_notes, pci.source_url, pci.source_provenance, pci.image_url
       FROM product_catalogue_items pci
       LEFT JOIN businesses b ON b.id = pci.business_id
       WHERE ${conds.join(" AND ")}
       ORDER BY pci.category ASC, pci.title ASC
       LIMIT 100`,
      params
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        canonicalKey: r.canonical_key,
        directoryEntryId: r.directory_entry_id,
        businessId: r.business_id,
        storeName: r.store_name,
        storeArea: r.store_area,
        storeCity: r.store_city,
        title: r.title,
        category: r.category,
        description: r.description,
        unitSize: r.unit_size,
        priceCents: r.price_cents !== null ? Number(r.price_cents) : null,
        currency: r.currency,
        variantNotes: r.variant_notes,
        sourceUrl: r.source_url,
        sourceProvenance: r.source_provenance,
        imageUrl: r.image_url,
        isDemo: true,
        isCatalogueOnly: true,
        reservable: false
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoGeoNearbyStores(req, res, next) {
  try {
    const city = optionalTrimmedString(req.query.city, 120);
    const search = optionalTrimmedString(req.query.q, 120)?.toLowerCase() || "";
    const latRaw = req.query.lat !== void 0 && req.query.lat !== "" ? Number(req.query.lat) : NaN;
    const lngRaw = req.query.lng !== void 0 && req.query.lng !== "" ? Number(req.query.lng) : NaN;
    const radiusRaw = req.query.radiusKm !== void 0 && req.query.radiusKm !== "" ? Number(req.query.radiusKm) : NaN;
    const hasCoords = Number.isFinite(latRaw) && Number.isFinite(lngRaw);
    const radiusKm = Number.isFinite(radiusRaw) && radiusRaw > 0 ? radiusRaw : null;
    const coverage = await getSandboxCityCoverage(city);
    if (city && city !== "All" && !coverage.supported) {
      res.status(200).json({
        supported: false,
        message: coverage.message,
        matchedCity: coverage.matchedCity,
        items: []
      });
      return;
    }
    const [partnersRes, dirState] = await Promise.all([
      queryDb(
        `SELECT b.*,
                (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE) AS active_listings_count,
                (SELECT MIN(fl.surplus_price_cents) FROM food_listings fl WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE) AS min_surplus_price_cents,
                (SELECT COUNT(*) FROM product_catalogue_items pci WHERE pci.business_id = b.id AND pci.is_available = TRUE AND COALESCE(pci.is_demo, FALSE) = TRUE) AS catalogue_count
         FROM businesses b
         JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
           AND COALESCE(b.is_demo, FALSE) = TRUE
         ORDER BY b.business_name ASC`
      ),
      getSandboxState("directory", [])
    ]);
    const partnerIds = partnersRes.rows.map((p) => p.id);
    const previewByBiz = /* @__PURE__ */ new Map();
    if (partnerIds.length > 0) {
      const pRes = await queryDb(
        `SELECT id, business_id, title, category, image_url, original_price_cents, surplus_price_cents,
                remaining_quantity, pickup_start_at, pickup_end_at
         FROM food_listings
         WHERE business_id = ANY($1::uuid[])
           AND status = 'ACTIVE' AND remaining_quantity > 0 AND pickup_end_at > NOW()
           AND COALESCE(is_demo, FALSE) = TRUE
         ORDER BY is_featured DESC, pickup_end_at ASC`,
        [partnerIds]
      );
      for (const p of pRes.rows) {
        const list = previewByBiz.get(p.business_id) || [];
        list.push({
          id: p.id,
          title: p.title,
          category: p.category,
          imageUrl: p.image_url,
          originalPriceCents: Number(p.original_price_cents),
          surplusPriceCents: Number(p.surplus_price_cents),
          remainingQuantity: p.remaining_quantity,
          pickupStartAt: p.pickup_start_at,
          pickupEndAt: p.pickup_end_at
        });
        previewByBiz.set(p.business_id, list);
      }
    }
    const partnerItems = partnersRes.rows.map((row) => {
      const lat = row.pickup_latitude !== null ? Number(row.pickup_latitude) : row.latitude !== null ? Number(row.latitude) : null;
      const lng = row.pickup_longitude !== null ? Number(row.pickup_longitude) : row.longitude !== null ? Number(row.longitude) : null;
      const distanceKm = hasCoords && lat !== null && lng !== null ? calculateHaversineKm(latRaw, lngRaw, lat, lng) : null;
      return {
        id: row.id,
        businessId: row.id,
        directoryEntryId: null,
        entryType: "DEMO_PARTNER",
        isPartner: true,
        isDemo: true,
        businessName: row.display_name || row.business_name,
        legalName: row.business_name,
        category: row.category,
        description: row.description,
        streetAddress: row.pickup_street_address || row.street_address,
        landmark: row.landmark,
        area: row.area || row.neighborhood,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        district: row.district,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: lat,
        longitude: lng,
        formattedAddress: row.formatted_address,
        placeId: row.google_place_id,
        geocodeSource: row.geocode_source,
        locationVerificationStatus: row.location_verification_status || "ADMIN_VERIFIED",
        directoryStatus: "DEMO_PARTNER",
        partnerBadge: "Simulated Demo Store",
        verificationStatus: row.verification_status,
        displayPhonePublic: row.contact_phone,
        hoursText: null,
        activeListingsCount: Number(row.active_listings_count || 0),
        minSurplusPriceCents: row.min_surplus_price_cents ? Number(row.min_surplus_price_cents) : null,
        catalogueCount: Number(row.catalogue_count || 0),
        previewProducts: previewByBiz.get(row.id) || [],
        distanceKm
      };
    });
    const directoryItems = dirState.filter((d) => !d.claimedBusinessId && !["REJECTED", "SUSPENDED"].includes(d.directoryStatus)).map((d) => {
      const distanceKm = hasCoords && d.latitude !== null && d.longitude !== null ? calculateHaversineKm(latRaw, lngRaw, d.latitude, d.longitude) : null;
      return {
        id: d.id,
        businessId: null,
        directoryEntryId: d.id,
        canonicalKey: d.canonicalKey,
        entryType: "DIRECTORY",
        isPartner: false,
        isDemo: false,
        businessName: d.businessName,
        legalName: d.legalName,
        category: d.category,
        description: d.sourceEvidenceNote,
        streetAddress: d.streetAddress,
        landmark: null,
        area: d.area,
        neighborhood: d.area,
        city: d.city,
        district: "East Godavari",
        state: d.state,
        country: d.country,
        postalCode: d.postalCode,
        latitude: d.latitude,
        longitude: d.longitude,
        formattedAddress: d.formattedAddress,
        placeId: d.placeId,
        geocodeSource: d.geocodeSource,
        locationVerificationStatus: d.locationVerificationStatus,
        directoryStatus: d.directoryStatus,
        partnerBadge: "Not yet a TAVLO partner",
        verificationStatus: d.locationVerificationStatus,
        displayPhonePublic: d.displayPhonePublic,
        activeListingsCount: 0,
        minSurplusPriceCents: null,
        catalogueCount: d.catalogueCount || 0,
        previewProducts: [],
        distanceKm
      };
    });
    let combined = [...partnerItems, ...directoryItems].filter((item) => {
      if (!search) return true;
      return item.businessName.toLowerCase().includes(search) || (item.area || "").toLowerCase().includes(search) || (item.category || "").toLowerCase().includes(search);
    });
    if (hasCoords && radiusKm !== null) {
      combined = combined.filter((s) => s.distanceKm === null || s.distanceKm <= radiusKm);
    }
    combined.sort((a, b) => {
      if (a.isPartner !== b.isPartner) return a.isPartner ? -1 : 1;
      if (a.activeListingsCount !== b.activeListingsCount) return b.activeListingsCount - a.activeListingsCount;
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      return a.businessName.localeCompare(b.businessName);
    });
    res.status(200).json({
      supported: true,
      message: null,
      matchedCity: coverage.matchedCity,
      items: combined
    });
  } catch (err) {
    next(err);
  }
}
async function demoGeoStoreDetail(req, res, next) {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      throw new ApiError(400, "Invalid store ID.", "INVALID_ID");
    }
    const user = resolveDemoRequestUser(req);
    const bizRes = await queryDb(
      `SELECT b.*
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       WHERE b.id = $1
         AND b.approval_status = 'APPROVED'
         AND b.is_suspended = FALSE
         AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [id]
    );
    if (bizRes.rows.length > 0) {
      const b = bizRes.rows[0];
      const [listingsRes, catalogueRes, branchesRes, followRes] = await Promise.all([
        queryDb(
          `SELECT id, title, category, unit_of_measure, unit_size, dietary_labels, description,
                  ingredients, allergens, image_url, original_price_cents, surplus_price_cents,
                  total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, is_featured
           FROM food_listings
           WHERE business_id = $1 AND status = 'ACTIVE' AND remaining_quantity > 0 AND pickup_end_at > NOW()
             AND COALESCE(is_demo, FALSE) = TRUE
           ORDER BY is_featured DESC, pickup_end_at ASC`,
          [b.id]
        ),
        queryDb(
          `SELECT id, title, category, description, unit_size, price_cents, currency,
                  variant_notes, image_url, source_provenance
           FROM product_catalogue_items
           WHERE business_id = $1 AND is_available = TRUE AND COALESCE(is_demo, FALSE) = TRUE
           ORDER BY category ASC, title ASC`,
          [b.id]
        ),
        queryDb(
          `SELECT id, branch_name, street_address, area, city, operating_hours, latitude, longitude
           FROM business_branches
           WHERE business_id = $1 AND is_active = TRUE
           ORDER BY is_primary DESC, created_at ASC`,
          [b.id]
        ),
        queryDb(
          `SELECT
             (SELECT COUNT(*) FROM followed_businesses WHERE business_id = $1) AS cnt,
             EXISTS (SELECT 1 FROM followed_businesses WHERE user_id = $2 AND business_id = $1) AS is_following`,
          [b.id, user.id]
        )
      ]);
      const listingIds = listingsRes.rows.map((l) => l.id);
      const savedSet = /* @__PURE__ */ new Set();
      const variantsMap = /* @__PURE__ */ new Map();
      if (listingIds.length > 0) {
        const [varRes, savedRes] = await Promise.all([
          queryDb(
            `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents,
                    remaining_quantity, is_default
             FROM product_variants
             WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE
             ORDER BY is_default DESC, surplus_price_cents ASC`,
            [listingIds]
          ),
          queryDb(
            `SELECT listing_id FROM saved_listings WHERE user_id = $1 AND listing_id = ANY($2::uuid[])`,
            [user.id, listingIds]
          )
        ]);
        for (const v of varRes.rows) {
          const list = variantsMap.get(v.listing_id) || [];
          list.push({
            id: v.id,
            variantLabel: v.variant_label,
            unitSize: v.unit_size,
            originalPriceCents: Number(v.original_price_cents),
            surplusPriceCents: Number(v.surplus_price_cents),
            remainingQuantity: v.remaining_quantity,
            isDefault: v.is_default
          });
          variantsMap.set(v.listing_id, list);
        }
        for (const s of savedRes.rows) savedSet.add(s.listing_id);
      }
      const lat = b.pickup_latitude ?? b.latitude;
      const lng = b.pickup_longitude ?? b.longitude;
      res.status(200).json({
        entryType: "DEMO_PARTNER",
        isPartner: true,
        isDemo: true,
        store: {
          id: b.id,
          businessId: b.id,
          businessName: b.display_name || b.business_name,
          category: b.category,
          description: b.description,
          contactPhone: b.contact_phone,
          streetAddress: b.pickup_street_address || b.street_address,
          landmark: b.landmark,
          area: b.area || b.neighborhood,
          neighborhood: b.area || b.neighborhood,
          city: b.city,
          district: b.district,
          state: b.state,
          country: b.country,
          postalCode: b.postal_code,
          latitude: lat !== null ? Number(lat) : null,
          longitude: lng !== null ? Number(lng) : null,
          pickupInstructions: b.pickup_instructions,
          fssaiLicenseNumber: b.fssai_license_number,
          verificationStatus: b.verification_status,
          locationVerificationStatus: b.location_verification_status || "ADMIN_VERIFIED",
          partnerBadge: "Simulated Demo Store",
          followersCount: Number(followRes.rows[0]?.cnt || 0),
          isFollowing: Boolean(followRes.rows[0]?.is_following),
          branches: branchesRes.rows.map((br) => ({
            id: br.id,
            branchName: br.branch_name,
            streetAddress: br.street_address,
            area: br.area,
            city: br.city,
            operatingHours: br.operating_hours,
            latitude: br.latitude !== null ? Number(br.latitude) : null,
            longitude: br.longitude !== null ? Number(br.longitude) : null
          }))
        },
        activeListings: listingsRes.rows.map((l) => ({
          id: l.id,
          businessId: b.id,
          businessName: b.display_name || b.business_name,
          neighborhood: b.area || b.neighborhood,
          city: b.city,
          title: l.title,
          category: l.category,
          unitOfMeasure: l.unit_of_measure,
          unitSize: l.unit_size,
          dietaryLabels: Array.isArray(l.dietary_labels) ? l.dietary_labels : [],
          description: l.description,
          ingredients: l.ingredients,
          allergens: l.allergens,
          imageUrl: l.image_url,
          originalPriceCents: Number(l.original_price_cents),
          surplusPriceCents: Number(l.surplus_price_cents),
          totalQuantity: l.total_quantity,
          remainingQuantity: l.remaining_quantity,
          pickupStartAt: l.pickup_start_at,
          pickupEndAt: l.pickup_end_at,
          isFeatured: l.is_featured,
          isDemo: true,
          variants: variantsMap.get(l.id) || [],
          isSaved: savedSet.has(l.id)
        })),
        catalogueItems: catalogueRes.rows.map((c) => ({
          id: c.id,
          title: c.title,
          category: c.category,
          description: c.description,
          unitSize: c.unit_size,
          priceCents: c.price_cents !== null ? Number(c.price_cents) : null,
          currency: c.currency,
          variantNotes: c.variant_notes,
          imageUrl: c.image_url,
          sourceProvenance: c.source_provenance,
          isCatalogueOnly: true,
          reservable: false
        }))
      });
      return;
    }
    const dirState = await getSandboxState("directory", []);
    const dir = dirState.find((d) => d.id === id && !["REJECTED", "SUSPENDED"].includes(d.directoryStatus));
    if (!dir) {
      throw new ApiError(404, "Store not found.", "STORE_NOT_FOUND");
    }
    res.status(200).json({
      entryType: "DIRECTORY",
      isPartner: false,
      isDemo: false,
      store: {
        id: dir.id,
        businessId: null,
        businessName: dir.businessName,
        category: dir.category,
        description: dir.sourceEvidenceNote,
        contactPhone: dir.displayPhonePublic,
        streetAddress: dir.streetAddress,
        landmark: null,
        area: dir.area,
        neighborhood: dir.area,
        city: dir.city,
        district: "East Godavari",
        state: dir.state,
        country: dir.country,
        postalCode: dir.postalCode,
        latitude: dir.latitude,
        longitude: dir.longitude,
        verificationStatus: dir.locationVerificationStatus,
        locationVerificationStatus: dir.locationVerificationStatus,
        partnerBadge: "Not yet a TAVLO partner",
        followersCount: 0,
        isFollowing: false,
        branches: []
      },
      activeListings: [],
      catalogueItems: []
    });
  } catch (err) {
    next(err);
  }
}
async function demoGeoGeocode(req, res, next) {
  try {
    const query = optionalTrimmedString(req.body?.address || req.body?.query, 300);
    const regionCode = optionalTrimmedString(req.body?.regionCode, 4) || "IN";
    if (!query || query.length < 3) {
      throw new ApiError(400, "Please enter an address or landmark to search.", "INVALID_ADDRESS");
    }
    const candidates = await forwardGeocodeAddress(query, regionCode);
    res.status(200).json({ candidates });
  } catch (err) {
    next(err);
  }
}
async function demoGeoReverse(req, res, next) {
  try {
    const lat = Number(req.body?.lat ?? req.body?.latitude);
    const lng = Number(req.body?.lng ?? req.body?.longitude);
    if (!isValidCoordinates(lat, lng)) {
      throw new ApiError(400, "Valid latitude and longitude coordinates are required.", "INVALID_COORDINATES");
    }
    const result = await reverseGeocodeCoordinates(lat, lng);
    res.status(200).json({ result });
  } catch (err) {
    next(err);
  }
}
async function demoCustomerDashboard(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    await expireOverdueReservations();
    const statsRes = await queryDb(
      `SELECT
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS active_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_pickups,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_orders,
         (SELECT COUNT(*) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'EXPIRED') AS expired_orders,
         COALESCE((SELECT SUM(savings_cents) FROM orders WHERE customer_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED'), 0) AS total_saved_cents,
         COALESCE((SELECT SUM(ci.quantity) FROM cart_items ci JOIN food_listings fl ON fl.id = ci.listing_id JOIN businesses b ON b.id = fl.business_id WHERE ci.customer_user_id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE), 0) AS cart_count,
         (SELECT COUNT(*) FROM saved_listings sl JOIN food_listings fl ON fl.id = sl.listing_id JOIN businesses b ON b.id = fl.business_id WHERE sl.user_id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE) AS saved_count,
         COALESCE((SELECT SUM(delta) FROM points_ledger WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE), 0) AS points_balance,
         (SELECT COUNT(*) FROM followed_businesses fb JOIN businesses b ON b.id = fb.business_id WHERE fb.user_id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE) AS followed_count`,
      [userId]
    );
    const [nextPickupRes, recentOrdersRes] = await Promise.all([
      queryDb(
        `SELECT o.id, o.order_number, o.business_id, b.business_name, b.display_name, b.street_address,
                b.pickup_street_address, b.neighborhood, b.area, b.city, o.status, o.subtotal_cents,
                o.pickup_start_at, o.pickup_end_at, o.pickup_code_ciphertext,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.customer_user_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE
           AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND o.pickup_end_at > NOW()
         ORDER BY o.pickup_end_at ASC
         LIMIT 1`,
        [userId]
      ),
      queryDb(
        `SELECT o.id, o.order_number, b.business_name, b.display_name, b.neighborhood, b.area, o.status,
                o.subtotal_cents, o.pickup_start_at, o.pickup_end_at, o.created_at, o.pickup_code_ciphertext,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.customer_user_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE
         ORDER BY o.created_at DESC
         LIMIT 6`,
        [userId]
      )
    ]);
    const s = statsRes.rows[0];
    const nextPickup = nextPickupRes.rows[0];
    const nextCode = nextPickup?.pickup_code_ciphertext ? decryptDemoPickupCode(nextPickup.pickup_code_ciphertext) : null;
    res.status(200).json({
      stats: {
        totalReservations: Number(s?.total_orders || 0),
        activeReservations: Number(s?.active_orders || 0),
        completedPickups: Number(s?.completed_pickups || 0),
        cancelledReservations: Number(s?.cancelled_orders || 0),
        expiredReservations: Number(s?.expired_orders || 0),
        totalSavedCents: Number(s?.total_saved_cents || 0),
        cartCount: Number(s?.cart_count || 0),
        savedCount: Number(s?.saved_count || 0),
        pointsBalance: Number(s?.points_balance || 0),
        followedCount: Number(s?.followed_count || 0)
      },
      nextPickup: nextPickup ? {
        id: nextPickup.id,
        orderNumber: nextPickup.order_number,
        businessId: nextPickup.business_id,
        listingTitle: nextPickup.item_summary || "Demo Surplus Order",
        businessName: nextPickup.display_name || nextPickup.business_name,
        streetAddress: nextPickup.pickup_street_address || nextPickup.street_address,
        neighborhood: nextPickup.area || nextPickup.neighborhood,
        city: nextPickup.city,
        quantity: Number(nextPickup.total_units || 1),
        totalPriceCents: Number(nextPickup.subtotal_cents),
        status: nextPickup.status,
        pickupStartAt: nextPickup.pickup_start_at,
        pickupEndAt: nextPickup.pickup_end_at,
        pickupCode: nextCode
      } : null,
      recentReservations: recentOrdersRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        listingTitle: r.item_summary || "Demo Surplus Order",
        businessName: r.display_name || r.business_name,
        neighborhood: r.area || r.neighborhood,
        quantity: Number(r.total_units || 1),
        totalPriceCents: Number(r.subtotal_cents),
        status: r.status,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        reservedAt: r.created_at,
        pickupCode: ["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(r.status) && r.pickup_code_ciphertext ? decryptDemoPickupCode(r.pickup_code_ciphertext) : null
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetCustomerProfile(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rowRes = await queryDb(
      `SELECT u.id, u.email, u.full_name, cp.phone, cp.preferred_neighborhood,
              cp.country, cp.state, cp.district, cp.city, cp.area, cp.postal_code,
              cp.latitude, cp.longitude, cp.search_radius_km,
              cp.dietary_preferences, cp.saved_allergens, u.created_at
       FROM users u
       LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1 AND COALESCE(u.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [userId]
    );
    const r = rowRes.rows[0];
    if (!r) throw new ApiError(404, "Customer profile not found.", "NOT_FOUND");
    res.status(200).json({
      profile: {
        id: r.id,
        email: r.email,
        fullName: r.full_name,
        phone: r.phone || "",
        preferredNeighborhood: r.area || r.preferred_neighborhood || "Hukumpeta",
        country: r.country || "India",
        state: r.state || "Andhra Pradesh",
        district: r.district || "East Godavari",
        city: r.city || "Rajahmundry",
        area: r.area || r.preferred_neighborhood || "Hukumpeta",
        postalCode: r.postal_code || "",
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        searchRadiusKm: r.search_radius_km || 10,
        dietaryPreferences: Array.isArray(r.dietary_preferences) ? r.dietary_preferences : [],
        savedAllergens: Array.isArray(r.saved_allergens) ? r.saved_allergens : [],
        createdAt: r.created_at,
        isDemo: true
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateCustomerProfile(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const body = req.body || {};
    const fullName = optionalTrimmedString(body.fullName, 120);
    const phone = optionalTrimmedString(body.phone, 40);
    const area = optionalTrimmedString(body.area || body.preferredNeighborhood, 120) || "Hukumpeta";
    const country = optionalTrimmedString(body.country, 80) || "India";
    const state = optionalTrimmedString(body.state, 80) || "Andhra Pradesh";
    const district = optionalTrimmedString(body.district, 80);
    const city = optionalTrimmedString(body.city, 120) || "Rajahmundry";
    const postalCode = optionalTrimmedString(body.postalCode, 24);
    const radiusKmRaw = Number(body.searchRadiusKm);
    const searchRadiusKm = Number.isInteger(radiusKmRaw) && radiusKmRaw >= 1 && radiusKmRaw <= 100 ? radiusKmRaw : 10;
    const dietaryPreferences = sanitizeStringList2(body.dietaryPreferences, 10, 40);
    const savedAllergens = sanitizeStringList2(body.savedAllergens, 12, 40);
    let latitude = null;
    let longitude = null;
    if (body.latitude !== void 0 && body.latitude !== null && body.latitude !== "") {
      if (!isValidCoordinates(body.latitude, body.longitude)) {
        throw new ApiError(400, "Latitude and longitude must be valid coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(body.latitude);
      longitude = Number(body.longitude);
    }
    if (!isNonEmptyString(fullName, 120) || fullName.length < 2) {
      throw new ApiError(400, "Full name must be at least 2 characters.", "INVALID_NAME");
    }
    await queryDb(`UPDATE users SET full_name = $1 WHERE id = $2 AND COALESCE(is_demo, FALSE) = TRUE`, [fullName, userId]);
    await queryDb(
      `INSERT INTO customer_profiles (
         user_id, phone, preferred_neighborhood, country, state, district, city, area,
         postal_code, latitude, longitude, search_radius_km, dietary_preferences, saved_allergens
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (user_id) DO UPDATE SET
         phone = EXCLUDED.phone,
         preferred_neighborhood = EXCLUDED.preferred_neighborhood,
         country = EXCLUDED.country,
         state = EXCLUDED.state,
         district = EXCLUDED.district,
         city = EXCLUDED.city,
         area = EXCLUDED.area,
         postal_code = EXCLUDED.postal_code,
         latitude = COALESCE(EXCLUDED.latitude, customer_profiles.latitude),
         longitude = COALESCE(EXCLUDED.longitude, customer_profiles.longitude),
         search_radius_km = EXCLUDED.search_radius_km,
         dietary_preferences = EXCLUDED.dietary_preferences,
         saved_allergens = EXCLUDED.saved_allergens`,
      [
        userId,
        phone,
        area,
        country,
        state,
        district,
        city,
        area,
        postalCode,
        latitude,
        longitude,
        searchRadiusKm,
        dietaryPreferences,
        savedAllergens
      ]
    );
    res.status(200).json({
      profile: {
        fullName,
        phone: phone || "",
        preferredNeighborhood: area,
        country,
        state,
        district: district || "",
        city,
        area,
        postalCode: postalCode || "",
        latitude,
        longitude,
        searchRadiusKm,
        dietaryPreferences,
        savedAllergens
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetCustomerPoints(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const defaultCfg = await getActivePointsConfig();
    const [config, referralCode, totalsRes, historyRes, referralsRes] = await Promise.all([
      getSandboxState("points_config", defaultCfg),
      ensureUserReferralCode(userId),
      queryDb(
        `SELECT
           COALESCE(SUM(delta), 0) AS balance,
           COALESCE(SUM(delta) FILTER (WHERE delta > 0), 0) AS earned,
           COALESCE(ABS(SUM(delta) FILTER (WHERE delta < 0)), 0) AS redeemed
         FROM points_ledger
         WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE`,
        [userId]
      ),
      queryDb(
        `SELECT id, delta, event_type, order_id, note, created_at
         FROM points_ledger
         WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE
         ORDER BY created_at DESC
         LIMIT 40`,
        [userId]
      ),
      queryDb(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'QUALIFIED') AS qualified_count,
           COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_count
         FROM referral_redemptions
         WHERE referrer_user_id = $1`,
        [userId]
      )
    ]);
    const totals = totalsRes.rows[0];
    const refs = referralsRes.rows[0];
    res.status(200).json({
      balance: Number(totals?.balance || 0),
      lifetimeEarned: Number(totals?.earned || 0),
      lifetimeRedeemed: Number(totals?.redeemed || 0),
      referralCode,
      referrals: {
        qualifiedCount: Number(refs?.qualified_count || 0),
        pendingCount: Number(refs?.pending_count || 0)
      },
      rules: {
        pointsPerCompletedOrder: config.pointsPerCompletedOrder,
        pointsPer100Inr: config.pointsPer100Inr,
        referralBonusPoints: config.referralBonusPoints,
        minOrderCentsForPoints: config.minOrderCentsForPoints
      },
      history: historyRes.rows.map((h) => ({
        id: h.id,
        delta: Number(h.delta),
        eventType: h.event_type,
        orderId: h.order_id,
        note: h.note,
        createdAt: h.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoApplyCustomerReferral(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rawCode = typeof req.body?.code === "string" ? req.body.code : "";
    const referral = await applyReferralCodeForUser(userId, rawCode, true);
    res.status(201).json({ referral });
  } catch (err) {
    next(err);
  }
}
async function demoListFollowedBusinesses(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rowsRes = await queryDb(
      `SELECT fb.business_id, fb.created_at AS followed_at,
              b.business_name, b.display_name, b.category, b.neighborhood, b.area, b.city,
              (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE) AS active_listings_count
       FROM followed_businesses fb
       JOIN businesses b ON b.id = fb.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE fb.user_id = $1 AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = TRUE
       ORDER BY fb.created_at DESC`,
      [userId]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.business_id,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        category: r.category,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        activeListingsCount: Number(r.active_listings_count || 0),
        followedAt: r.followed_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoFollowBusiness(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const businessId = req.params.businessId;
    if (!isValidUuid(businessId)) throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    const bizCheck = await queryDb(
      `SELECT b.id FROM businesses b JOIN users u ON u.id = b.owner_user_id
       WHERE b.id = $1 AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [businessId]
    );
    if (bizCheck.rows.length === 0) throw new ApiError(404, "Store not found.", "STORE_NOT_FOUND");
    await queryDb(
      `INSERT INTO followed_businesses (user_id, business_id) VALUES ($1, $2) ON CONFLICT (user_id, business_id) DO NOTHING`,
      [userId, businessId]
    );
    res.status(201).json({ following: true, businessId });
  } catch (err) {
    next(err);
  }
}
async function demoUnfollowBusiness(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const businessId = req.params.businessId;
    if (!isValidUuid(businessId)) throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    await queryDb(`DELETE FROM followed_businesses WHERE user_id = $1 AND business_id = $2`, [userId, businessId]);
    res.status(200).json({ following: false, businessId });
  } catch (err) {
    next(err);
  }
}
async function demoListRecentlyViewed(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rowsRes = await queryDb(
      `SELECT fl.id, fl.business_id, b.business_name, b.display_name, fl.title, fl.category,
              fl.image_url, fl.original_price_cents, fl.surplus_price_cents,
              fl.remaining_quantity, fl.pickup_end_at, b.neighborhood, b.area, b.city, rv.viewed_at
       FROM recently_viewed_listings rv
       JOIN food_listings fl ON fl.id = rv.listing_id
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE rv.user_id = $1 AND fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW()
         AND b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND u.is_active = TRUE
         AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
       ORDER BY rv.viewed_at DESC
       LIMIT 10`,
      [userId]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        title: r.title,
        category: r.category,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        pickupEndAt: r.pickup_end_at,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        viewedAt: r.viewed_at,
        isDemo: true
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoRecordRecentlyViewed(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    await queryDb(
      `INSERT INTO recently_viewed_listings (user_id, listing_id, viewed_at)
       SELECT $1, id, NOW() FROM food_listings WHERE id = $2 AND COALESCE(is_demo, FALSE) = TRUE
       ON CONFLICT (user_id, listing_id) DO UPDATE SET viewed_at = NOW()`,
      [userId, listingId]
    );
    res.status(200).json({ recorded: true });
  } catch (err) {
    next(err);
  }
}
async function demoListSavedListings(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const rowsRes = await queryDb(
      `SELECT fl.id, fl.business_id, b.business_name, b.display_name, fl.title, fl.category,
              fl.image_url, fl.original_price_cents, fl.surplus_price_cents, fl.remaining_quantity,
              fl.status, fl.pickup_start_at, fl.pickup_end_at, b.neighborhood, b.area, b.city, sl.created_at AS saved_at
       FROM saved_listings sl
       JOIN food_listings fl ON fl.id = sl.listing_id
       JOIN businesses b ON b.id = fl.business_id
       WHERE sl.user_id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
       ORDER BY sl.created_at DESC`,
      [userId]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        title: r.title,
        category: r.category,
        imageUrl: r.image_url,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        status: r.status,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        savedAt: r.saved_at,
        isSaved: true,
        isDemo: true
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoSaveListing(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    const check = await queryDb(
      `SELECT fl.id FROM food_listings fl JOIN businesses b ON b.id = fl.business_id
       WHERE fl.id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE LIMIT 1`,
      [listingId]
    );
    if (check.rows.length === 0) throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
    await queryDb(
      `INSERT INTO saved_listings (user_id, listing_id) VALUES ($1, $2) ON CONFLICT (user_id, listing_id) DO NOTHING`,
      [userId, listingId]
    );
    res.status(201).json({ saved: true, listingId });
  } catch (err) {
    next(err);
  }
}
async function demoUnsaveListing(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const listingId = req.params.listingId;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    await queryDb(`DELETE FROM saved_listings WHERE user_id = $1 AND listing_id = $2`, [userId, listingId]);
    res.status(200).json({ saved: false, listingId });
  } catch (err) {
    next(err);
  }
}
async function buildDemoCartResponse(customerUserId) {
  await expireOverdueReservations();
  const resRows = await queryDb(
    `SELECT ci.id AS cart_item_id, ci.quantity, ci.listing_id, ci.variant_id,
            fl.title, fl.category, fl.image_url, fl.unit_of_measure, fl.unit_size,
            fl.original_price_cents AS listing_original_cents,
            fl.surplus_price_cents AS listing_surplus_cents,
            fl.remaining_quantity AS listing_remaining, fl.status AS listing_status,
            fl.pickup_start_at, fl.pickup_end_at,
            pv.variant_label, pv.unit_size AS variant_unit_size,
            pv.original_price_cents AS variant_original_cents,
            pv.surplus_price_cents AS variant_surplus_cents,
            pv.remaining_quantity AS variant_remaining, pv.is_active AS variant_active,
            b.id AS business_id, b.business_name, b.display_name, b.street_address, b.pickup_street_address,
            b.neighborhood, b.area, b.city, b.approval_status, b.is_suspended, u.is_active AS owner_active,
            fl.branch_id, bb.branch_name, bb.street_address AS branch_address, bb.area AS branch_area, bb.city AS branch_city
     FROM cart_items ci
     JOIN food_listings fl ON fl.id = ci.listing_id
     JOIN businesses b ON b.id = fl.business_id
     JOIN users u ON u.id = b.owner_user_id
     LEFT JOIN product_variants pv ON pv.id = ci.variant_id
     LEFT JOIN business_branches bb ON bb.id = fl.branch_id
     WHERE ci.customer_user_id = $1
       AND COALESCE(b.is_demo, FALSE) = TRUE
       AND COALESCE(fl.is_demo, FALSE) = TRUE
     ORDER BY b.business_name ASC, ci.created_at ASC`,
    [customerUserId]
  );
  const items = resRows.rows.map((row) => {
    const unitOriginalCents = Number(row.variant_original_cents ?? row.listing_original_cents);
    const unitSurplusCents = Number(row.variant_surplus_cents ?? row.listing_surplus_cents);
    const availableStock = row.variant_id !== null ? Math.min(row.listing_remaining, row.variant_remaining ?? 0) : row.listing_remaining;
    const pickupExpired = new Date(row.pickup_end_at).getTime() <= Date.now();
    const businessOpen = row.approval_status === "APPROVED" && !row.is_suspended && row.owner_active;
    const variantValid = row.variant_id === null || row.variant_active === true;
    let warning = null;
    if (!businessOpen) warning = "Store is currently unavailable.";
    else if (pickupExpired) warning = "Pickup window has ended.";
    else if (row.listing_status !== "ACTIVE" || !variantValid) warning = `Listing is currently ${row.listing_status.toLowerCase()}.`;
    else if (availableStock <= 0) warning = "Out of stock.";
    else if (row.quantity > availableStock) warning = `Only ${availableStock} remaining.`;
    return {
      id: row.cart_item_id,
      listingId: row.listing_id,
      variantId: row.variant_id,
      variantLabel: row.variant_label,
      unitSize: row.variant_unit_size || row.unit_size,
      unitOfMeasure: row.unit_of_measure,
      title: row.title,
      category: row.category,
      imageUrl: row.image_url,
      quantity: row.quantity,
      unitOriginalCents,
      unitSurplusCents,
      lineSubtotalCents: unitSurplusCents * row.quantity,
      lineOriginalCents: unitOriginalCents * row.quantity,
      lineSavingsCents: Math.max(0, (unitOriginalCents - unitSurplusCents) * row.quantity),
      availableStock,
      pickupStartAt: row.pickup_start_at,
      pickupEndAt: row.pickup_end_at,
      businessId: row.business_id,
      businessName: row.display_name || row.business_name,
      branchId: row.branch_id,
      branchName: row.branch_name,
      streetAddress: row.branch_address || row.pickup_street_address || row.street_address,
      neighborhood: row.branch_area || row.area || row.neighborhood,
      city: row.branch_city || row.city,
      canCheckout: warning === null,
      warning
    };
  });
  const groupsMap = /* @__PURE__ */ new Map();
  for (const item of items) {
    const groupKey = `${item.businessId}:${item.branchId || "main"}`;
    let group = groupsMap.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        businessId: item.businessId,
        businessName: item.businessName,
        branchId: item.branchId,
        branchName: item.branchName,
        streetAddress: item.streetAddress,
        neighborhood: item.neighborhood,
        city: item.city,
        items: [],
        subtotalCents: 0,
        originalTotalCents: 0,
        savingsCents: 0,
        itemCount: 0,
        hasWarnings: false
      };
      groupsMap.set(groupKey, group);
    }
    group.items.push(item);
    group.subtotalCents += item.lineSubtotalCents;
    group.originalTotalCents += item.lineOriginalCents;
    group.savingsCents += item.lineSavingsCents;
    group.itemCount += item.quantity;
    if (!item.canCheckout) group.hasWarnings = true;
  }
  const groups = Array.from(groupsMap.values());
  const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
  const subtotalCents = items.reduce((sum, i) => sum + i.lineSubtotalCents, 0);
  const originalTotalCents = items.reduce((sum, i) => sum + i.lineOriginalCents, 0);
  return {
    items,
    groups,
    summary: {
      lineCount: items.length,
      totalQuantity,
      businessCount: groups.length,
      subtotalCents,
      originalTotalCents,
      savingsCents: Math.max(0, originalTotalCents - subtotalCents),
      hasWarnings: items.some((i) => !i.canCheckout),
      paymentMethod: "PAY_AT_PICKUP"
    }
  };
}
async function demoGetCart(req, res, next) {
  try {
    res.status(200).json(await buildDemoCartResponse(resolveDemoRequestUser(req).id));
  } catch (err) {
    next(err);
  }
}
async function demoAddCartItem(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const listingId = req.body?.listingId;
    const variantId = optionalTrimmedString(req.body?.variantId, 60);
    const quantity = Number(req.body?.quantity ?? 1);
    if (!isValidUuid(listingId)) throw new ApiError(400, "Valid listingId is required.", "INVALID_LISTING_ID");
    if (variantId && !isValidUuid(variantId)) throw new ApiError(400, "Invalid variantId.", "INVALID_VARIANT_ID");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new ApiError(400, "Quantity must be between 1 and 50.", "INVALID_QUANTITY");
    }
    await expireOverdueReservations();
    const listingRes = await queryDb(
      `SELECT fl.id, fl.status, fl.remaining_quantity, fl.pickup_end_at,
              b.approval_status, b.is_suspended, u.is_active AS owner_active
       FROM food_listings fl
       JOIN businesses b ON b.id = fl.business_id
       JOIN users u ON u.id = b.owner_user_id
       WHERE fl.id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [listingId]
    );
    if (listingRes.rows.length === 0) throw new ApiError(404, "Food listing not found.", "LISTING_NOT_FOUND");
    const listing = listingRes.rows[0];
    if (listing.approval_status !== "APPROVED" || listing.is_suspended || !listing.owner_active) {
      throw new ApiError(400, "This store is not currently accepting orders.", "BUSINESS_UNAVAILABLE");
    }
    if (listing.status !== "ACTIVE" || new Date(listing.pickup_end_at).getTime() <= Date.now()) {
      throw new ApiError(409, "This listing is no longer open for pickup.", "LISTING_UNAVAILABLE");
    }
    let maxAvailable = listing.remaining_quantity;
    let resolvedVariantId = variantId || null;
    if (resolvedVariantId) {
      const vRes = await queryDb(
        `SELECT id, remaining_quantity, is_active FROM product_variants WHERE id = $1 AND listing_id = $2 LIMIT 1`,
        [resolvedVariantId, listingId]
      );
      if (vRes.rows.length === 0 || !vRes.rows[0].is_active) throw new ApiError(404, "Selected variant not found.", "VARIANT_NOT_FOUND");
      maxAvailable = Math.min(maxAvailable, vRes.rows[0].remaining_quantity);
    } else {
      const defVar = await queryDb(
        `SELECT id, remaining_quantity FROM product_variants WHERE listing_id = $1 AND is_active = TRUE ORDER BY is_default DESC, created_at ASC LIMIT 1`,
        [listingId]
      );
      if (defVar.rows[0]) {
        resolvedVariantId = defVar.rows[0].id;
        maxAvailable = Math.min(maxAvailable, defVar.rows[0].remaining_quantity);
      }
    }
    const existing = await queryDb(
      `SELECT id, quantity FROM cart_items
       WHERE customer_user_id = $1 AND listing_id = $2
         AND ((variant_id IS NULL AND $3::uuid IS NULL) OR variant_id = $3::uuid)
       LIMIT 1`,
      [customerUserId, listingId, resolvedVariantId]
    );
    const nextQty = (existing.rows[0]?.quantity || 0) + quantity;
    if (nextQty > maxAvailable) {
      throw new ApiError(409, `Only ${maxAvailable} portion(s) remaining for this selection.`, "INSUFFICIENT_INVENTORY");
    }
    if (existing.rows[0]) {
      await queryDb(`UPDATE cart_items SET quantity = $1, updated_at = NOW() WHERE id = $2`, [nextQty, existing.rows[0].id]);
    } else {
      await queryDb(
        `INSERT INTO cart_items (customer_user_id, listing_id, variant_id, quantity) VALUES ($1, $2, $3, $4)`,
        [customerUserId, listingId, resolvedVariantId, quantity]
      );
    }
    res.status(201).json(await buildDemoCartResponse(customerUserId));
  } catch (err) {
    next(err);
  }
}
async function demoUpdateCartItem(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const itemId = req.params.id;
    const quantity = Number(req.body?.quantity);
    if (!isValidUuid(itemId)) throw new ApiError(400, "Invalid cart item ID.", "INVALID_ID");
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
      throw new ApiError(400, "Quantity must be between 0 and 50.", "INVALID_QUANTITY");
    }
    if (quantity === 0) {
      await queryDb(`DELETE FROM cart_items WHERE id = $1 AND customer_user_id = $2`, [itemId, customerUserId]);
      res.status(200).json(await buildDemoCartResponse(customerUserId));
      return;
    }
    const rowRes = await queryDb(
      `SELECT ci.id, fl.remaining_quantity AS listing_remaining, pv.remaining_quantity AS variant_remaining
       FROM cart_items ci
       JOIN food_listings fl ON fl.id = ci.listing_id
       LEFT JOIN product_variants pv ON pv.id = ci.variant_id
       WHERE ci.id = $1 AND ci.customer_user_id = $2
         AND COALESCE(fl.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [itemId, customerUserId]
    );
    if (rowRes.rows.length === 0) throw new ApiError(404, "Cart item not found.", "CART_ITEM_NOT_FOUND");
    const row = rowRes.rows[0];
    const maxAvail = row.variant_remaining !== null ? Math.min(row.listing_remaining, row.variant_remaining) : row.listing_remaining;
    if (quantity > maxAvail) throw new ApiError(409, `Only ${maxAvail} portion(s) currently available.`, "INSUFFICIENT_INVENTORY");
    await queryDb(`UPDATE cart_items SET quantity = $1, updated_at = NOW() WHERE id = $2`, [quantity, itemId]);
    res.status(200).json(await buildDemoCartResponse(customerUserId));
  } catch (err) {
    next(err);
  }
}
async function demoRemoveCartItem(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const itemId = req.params.id;
    if (!isValidUuid(itemId)) throw new ApiError(400, "Invalid cart item ID.", "INVALID_ID");
    await queryDb(`DELETE FROM cart_items WHERE id = $1 AND customer_user_id = $2`, [itemId, customerUserId]);
    res.status(200).json(await buildDemoCartResponse(customerUserId));
  } catch (err) {
    next(err);
  }
}
async function demoClearCart(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    await queryDb(`DELETE FROM cart_items WHERE customer_user_id = $1`, [customerUserId]);
    res.status(200).json(await buildDemoCartResponse(customerUserId));
  } catch (err) {
    next(err);
  }
}
async function demoCheckoutCart(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const customerNotes = optionalTrimmedString(req.body?.customerNotes, 300);
    const filterBusinessId = optionalTrimmedString(req.body?.businessId, 60);
    if (filterBusinessId && !isValidUuid(filterBusinessId)) {
      throw new ApiError(400, "Invalid businessId filter.", "INVALID_BUSINESS_ID");
    }
    const postCommitAlerts = [];
    const createdOrders = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const cartRows = await client.query(
        `SELECT ci.id AS cart_item_id, ci.listing_id, ci.variant_id, ci.quantity
         FROM cart_items ci
         JOIN food_listings fl ON fl.id = ci.listing_id
         JOIN businesses b ON b.id = fl.business_id
         WHERE ci.customer_user_id = $1
           AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
           ${filterBusinessId ? "AND fl.business_id = $2" : ""}
         ORDER BY ci.listing_id ASC, ci.variant_id ASC NULLS FIRST`,
        filterBusinessId ? [customerUserId, filterBusinessId] : [customerUserId]
      );
      if (cartRows.rows.length === 0) throw new ApiError(400, "Your cart is empty.", "EMPTY_CART");
      const listingIds = Array.from(new Set(cartRows.rows.map((r) => r.listing_id))).sort();
      const lockedListingsRes = await client.query(
        `SELECT fl.id, fl.business_id, fl.branch_id, fl.title, fl.unit_of_measure, fl.unit_size,
                fl.original_price_cents, fl.surplus_price_cents, fl.remaining_quantity,
                fl.pickup_start_at, fl.pickup_end_at, fl.status,
                b.approval_status, b.is_suspended, u.is_active AS owner_active,
                b.business_name, b.display_name, b.owner_user_id
         FROM food_listings fl
         JOIN businesses b ON b.id = fl.business_id
         JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = ANY($1::uuid[]) AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
         ORDER BY fl.id ASC
         FOR UPDATE OF fl`,
        [listingIds]
      );
      const listingMap = new Map(lockedListingsRes.rows.map((l) => [l.id, l]));
      const variantIds = Array.from(new Set(cartRows.rows.map((r) => r.variant_id).filter((x) => Boolean(x)))).sort();
      const variantMap = /* @__PURE__ */ new Map();
      if (variantIds.length > 0) {
        const vRes = await client.query(
          `SELECT id, listing_id, variant_label, unit_size, original_price_cents, surplus_price_cents, remaining_quantity, is_active
           FROM product_variants WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
          [variantIds]
        );
        for (const v of vRes.rows) variantMap.set(v.id, v);
      }
      const listingUsage = /* @__PURE__ */ new Map();
      const variantUsage = /* @__PURE__ */ new Map();
      const grouped = /* @__PURE__ */ new Map();
      for (const ci of cartRows.rows) {
        const listing = listingMap.get(ci.listing_id);
        if (!listing) throw new ApiError(404, "A cart item is no longer available.", "LISTING_NOT_FOUND");
        if (listing.approval_status !== "APPROVED" || listing.is_suspended || !listing.owner_active) {
          throw new ApiError(409, `${listing.title} is currently unavailable.`, "BUSINESS_UNAVAILABLE");
        }
        if (listing.status !== "ACTIVE" || new Date(listing.pickup_end_at).getTime() <= Date.now()) {
          throw new ApiError(409, `The pickup window for "${listing.title}" has closed.`, "PICKUP_WINDOW_ENDED");
        }
        const nextLUsage = (listingUsage.get(listing.id) || 0) + ci.quantity;
        if (nextLUsage > listing.remaining_quantity) {
          throw new ApiError(409, `Only ${listing.remaining_quantity} remaining for "${listing.title}".`, "INSUFFICIENT_INVENTORY");
        }
        listingUsage.set(listing.id, nextLUsage);
        const variant = ci.variant_id ? variantMap.get(ci.variant_id) || null : null;
        if (ci.variant_id) {
          if (!variant || !variant.is_active) throw new ApiError(409, `Selected variant for "${listing.title}" is unavailable.`, "VARIANT_UNAVAILABLE");
          const nextVUsage = (variantUsage.get(variant.id) || 0) + ci.quantity;
          if (nextVUsage > variant.remaining_quantity) {
            throw new ApiError(409, `Only ${variant.remaining_quantity} remaining for ${variant.variant_label}.`, "INSUFFICIENT_INVENTORY");
          }
          variantUsage.set(variant.id, nextVUsage);
        }
        const unitOriginalCents = Number(variant?.original_price_cents ?? listing.original_price_cents);
        const unitPriceCents = Number(variant?.surplus_price_cents ?? listing.surplus_price_cents);
        const key = `${listing.business_id}:${listing.branch_id || "main"}`;
        const list = grouped.get(key) || [];
        list.push({
          listing,
          variant,
          quantity: ci.quantity,
          unitOriginalCents,
          unitPriceCents,
          lineOriginalCents: unitOriginalCents * ci.quantity,
          lineTotalCents: unitPriceCents * ci.quantity
        });
        grouped.set(key, list);
      }
      const lowStockByBusiness = /* @__PURE__ */ new Map();
      for (const [listingId, used] of listingUsage.entries()) {
        const upd = await client.query(
          `UPDATE food_listings
           SET remaining_quantity = remaining_quantity - $1,
               status = CASE WHEN remaining_quantity - $1 = 0 THEN 'SOLD_OUT' ELSE status END
           WHERE id = $2
           RETURNING id, business_id, title, remaining_quantity`,
          [used, listingId]
        );
        const row = upd.rows[0];
        if (row && row.remaining_quantity <= 2) {
          const arr = lowStockByBusiness.get(row.business_id) || [];
          arr.push({ listingId: row.id, title: row.title, remaining: row.remaining_quantity });
          lowStockByBusiness.set(row.business_id, arr);
        }
      }
      for (const [variantId, used] of variantUsage.entries()) {
        await client.query(`UPDATE product_variants SET remaining_quantity = remaining_quantity - $1 WHERE id = $2`, [used, variantId]);
      }
      const ordersResult = [];
      for (const lines of grouped.values()) {
        const firstBiz = lines[0].listing;
        const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
        const originalTotalCents = lines.reduce((sum, l) => sum + l.lineOriginalCents, 0);
        const savingsCents = Math.max(0, originalTotalCents - subtotalCents);
        const startMs = Math.max(...lines.map((l) => Date.parse(l.listing.pickup_start_at)));
        const endMs = Math.min(...lines.map((l) => Date.parse(l.listing.pickup_end_at)));
        const effectiveEndMs = endMs > startMs ? endMs : Math.max(...lines.map((l) => Date.parse(l.listing.pickup_end_at)));
        let rawPickupCode = "";
        let codeHash = "";
        let codeCiphertext = "";
        for (let attempt = 0; attempt < 6; attempt += 1) {
          rawPickupCode = generatePickupCode();
          codeHash = hashDemoPickupCode(firstBiz.business_id, rawPickupCode);
          codeCiphertext = encryptDemoPickupCode(rawPickupCode);
          const col = await client.query(
            `SELECT EXISTS (SELECT 1 FROM orders WHERE business_id = $1 AND pickup_code_hash = $2) AS exists_flag`,
            [firstBiz.business_id, codeHash]
          );
          if (!col.rows[0]?.exists_flag) break;
        }
        const orderNumber = generateOrderNumber2();
        const orderInsert = await client.query(
          `INSERT INTO orders (
             order_number, customer_user_id, business_id, branch_id,
             status, payment_method, payment_status,
             subtotal_cents, original_total_cents, savings_cents,
             pickup_start_at, pickup_end_at, pickup_code_hash, pickup_code_ciphertext,
             customer_notes, is_demo
           )
           VALUES ($1, $2, $3, $4, 'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP', $5::bigint, $6::bigint, $7::bigint, $8, $9, $10, $11, $12, TRUE)
           RETURNING id, status, created_at`,
          [
            orderNumber,
            customerUserId,
            firstBiz.business_id,
            firstBiz.branch_id,
            subtotalCents.toString(),
            originalTotalCents.toString(),
            savingsCents.toString(),
            new Date(Math.min(startMs, effectiveEndMs)).toISOString(),
            new Date(effectiveEndMs).toISOString(),
            codeHash,
            codeCiphertext,
            customerNotes
          ]
        );
        const orderRow = orderInsert.rows[0];
        await client.query(
          `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
           VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Demo checkout order placed via Pay at Pickup')`,
          [orderRow.id, customerUserId]
        );
        const itemOutputs = [];
        for (const line of lines) {
          await client.query(
            `INSERT INTO order_items (
               order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot,
               quantity, unit_price_cents, original_price_cents, line_total_cents
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint)`,
            [
              orderRow.id,
              line.listing.id,
              line.variant?.id || null,
              line.listing.title,
              line.variant?.variant_label || null,
              line.variant?.unit_size || line.listing.unit_size || line.listing.unit_of_measure || "parcel",
              line.quantity,
              line.unitPriceCents.toString(),
              Math.max(line.unitPriceCents, line.unitOriginalCents).toString(),
              line.lineTotalCents.toString()
            ]
          );
          itemOutputs.push({
            listingId: line.listing.id,
            variantId: line.variant?.id || null,
            title: line.listing.title,
            variantLabel: line.variant?.variant_label || null,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            lineTotalCents: line.lineTotalCents
          });
        }
        ordersResult.push({
          id: orderRow.id,
          orderNumber,
          businessId: firstBiz.business_id,
          businessName: firstBiz.display_name || firstBiz.business_name,
          status: orderRow.status,
          paymentMethod: "PAY_AT_PICKUP",
          paymentStatus: "DUE_AT_PICKUP",
          subtotalCents,
          originalTotalCents,
          savingsCents,
          pickupStartAt: new Date(Math.min(startMs, effectiveEndMs)).toISOString(),
          pickupEndAt: new Date(effectiveEndMs).toISOString(),
          pickupCode: rawPickupCode,
          items: itemOutputs,
          createdAt: orderRow.created_at
        });
        postCommitAlerts.push({
          orderId: orderRow.id,
          orderNumber,
          businessId: firstBiz.business_id,
          businessName: firstBiz.display_name || firstBiz.business_name,
          ownerUserId: firstBiz.owner_user_id,
          subtotalCents,
          totalUnits: lines.reduce((sum, l) => sum + l.quantity, 0),
          lowStockItems: lowStockByBusiness.get(firstBiz.business_id) || []
        });
      }
      await client.query(`DELETE FROM cart_items WHERE id = ANY($1::uuid[])`, [cartRows.rows.map((r) => r.cart_item_id)]);
      return ordersResult;
    });
    await Promise.all(
      postCommitAlerts.flatMap((a) => {
        const calls = [
          dispatchNotification({
            userId: customerUserId,
            role: "CUSTOMER",
            eventType: "ORDER_PLACED",
            title: `Demo order ${a.orderNumber} placed`,
            body: `Pay at pickup at ${a.businessName}. Show your TVL pickup code at the counter.`,
            linkPath: `/customer/orders/${a.orderId}`,
            entityType: "order",
            entityId: a.orderId,
            dedupKey: `order_placed_cust_${a.orderId}`,
            preferenceCategory: "orderUpdates",
            isDemo: true
          }),
          dispatchNotification({
            userId: a.ownerUserId,
            role: "BUSINESS",
            eventType: "ORDER_RECEIVED",
            title: `New demo order ${a.orderNumber}`,
            body: `Customer placed a Pay at Pickup order (${a.totalUnits} item${a.totalUnits > 1 ? "s" : ""}).`,
            linkPath: "/business/orders",
            entityType: "order",
            entityId: a.orderId,
            dedupKey: `order_placed_biz_${a.orderId}`,
            preferenceCategory: "orderUpdates",
            isDemo: true
          })
        ];
        for (const low of a.lowStockItems) {
          calls.push(
            dispatchNotification({
              userId: a.ownerUserId,
              role: "BUSINESS",
              eventType: low.remaining === 0 ? "LISTING_SOLD_OUT" : "LOW_STOCK",
              title: low.remaining === 0 ? `${low.title} is now sold out` : `Low stock: ${low.title} (${low.remaining} left)`,
              body: `Demo customer orders updated your remaining counter inventory.`,
              linkPath: "/business/listings",
              entityType: "listing",
              entityId: low.listingId,
              dedupKey: `stock_${low.listingId}_${low.remaining}`,
              preferenceCategory: "stockAlerts",
              isDemo: true
            })
          );
        }
        return calls;
      })
    );
    res.status(201).json({
      orders: createdOrders,
      order: createdOrders[0] || null,
      cart: await buildDemoCartResponse(customerUserId)
    });
  } catch (err) {
    next(err);
  }
}
async function demoListCustomerOrders(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;
    const conds = [
      "o.customer_user_id = $1",
      "COALESCE(o.is_demo, FALSE) = TRUE",
      "COALESCE(b.is_demo, FALSE) = TRUE"
    ];
    const params = [customerUserId];
    if (statusParam === "ACTIVE") {
      conds.push(`o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')`);
    } else if (["PLACED", "CONFIRMED", "READY_FOR_PICKUP", "COMPLETED", "CANCELLED", "REJECTED", "EXPIRED"].includes(statusParam)) {
      params.push(statusParam);
      conds.push(`o.status = $${params.length}`);
    }
    const whereClause = conds.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total FROM orders o JOIN businesses b ON b.id = o.business_id WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT o.*, b.business_name, b.display_name, b.street_address, b.pickup_street_address,
              b.neighborhood, b.area, b.city
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    const orderIds = rowsRes.rows.map((r) => r.id);
    const itemsMap = /* @__PURE__ */ new Map();
    if (orderIds.length > 0) {
      const oiRes = await queryDb(
        `SELECT oi.*, fl.image_url FROM order_items oi LEFT JOIN food_listings fl ON fl.id = oi.listing_id
         WHERE oi.order_id = ANY($1::uuid[]) ORDER BY oi.created_at ASC`,
        [orderIds]
      );
      for (const oi of oiRes.rows) {
        const list = itemsMap.get(oi.order_id) || [];
        list.push({
          id: oi.id,
          listingId: oi.listing_id,
          variantId: oi.variant_id,
          title: oi.title_snapshot,
          variantLabel: oi.variant_label_snapshot,
          quantity: oi.quantity,
          unitPriceCents: Number(oi.unit_price_cents),
          lineTotalCents: Number(oi.line_total_cents),
          imageUrl: oi.image_url
        });
        itemsMap.set(oi.order_id, list);
      }
    }
    res.status(200).json({
      items: rowsRes.rows.map((r) => {
        const lineItems = itemsMap.get(r.id) || [];
        const totalUnits = lineItems.reduce((sum, l) => sum + Number(l.quantity || 1), 0);
        const firstTitle = lineItems[0]?.title || "Demo Order";
        const summaryTitle = lineItems.length > 1 ? `${firstTitle} +${lineItems.length - 1} more` : firstTitle;
        return {
          id: r.id,
          orderNumber: r.order_number,
          businessId: r.business_id,
          businessName: r.display_name || r.business_name,
          streetAddress: r.pickup_street_address || r.street_address,
          neighborhood: r.area || r.neighborhood,
          city: r.city,
          status: r.status,
          paymentMethod: r.payment_method,
          paymentStatus: r.payment_status,
          subtotalCents: Number(r.subtotal_cents),
          totalPriceCents: Number(r.subtotal_cents),
          originalTotalCents: Number(r.original_total_cents),
          savingsCents: Number(r.savings_cents),
          quantity: totalUnits,
          listingTitle: summaryTitle,
          pickupStartAt: r.pickup_start_at,
          pickupEndAt: r.pickup_end_at,
          pickupCode: ["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(r.status) && r.pickup_code_ciphertext ? decryptDemoPickupCode(r.pickup_code_ciphertext) : null,
          items: lineItems,
          createdAt: r.created_at,
          reservedAt: r.created_at,
          completedAt: r.completed_at,
          cancelledAt: r.cancelled_at
        };
      }),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetCustomerOrderDetail(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    await expireOverdueReservations();
    const ordRes = await queryDb(
      `SELECT o.*, b.business_name, b.display_name, b.street_address, b.pickup_street_address,
              b.landmark, b.neighborhood, b.area, b.city, b.pickup_instructions, b.contact_phone,
              COALESCE(b.pickup_latitude, b.latitude) AS latitude,
              COALESCE(b.pickup_longitude, b.longitude) AS longitude
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1 AND o.customer_user_id = $2
         AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [orderId, customerUserId]
    );
    if (ordRes.rows.length === 0) throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
    const r = ordRes.rows[0];
    const [itemsRes, histRes] = await Promise.all([
      queryDb(
        `SELECT oi.*, fl.image_url FROM order_items oi LEFT JOIN food_listings fl ON fl.id = oi.listing_id
         WHERE oi.order_id = $1 ORDER BY oi.created_at ASC`,
        [orderId]
      ),
      queryDb(`SELECT id, from_status, to_status, actor_role, note, created_at FROM order_status_history WHERE order_id = $1 ORDER BY created_at ASC`, [orderId])
    ]);
    res.status(200).json({
      order: {
        id: r.id,
        orderNumber: r.order_number,
        businessId: r.business_id,
        businessName: r.display_name || r.business_name,
        streetAddress: r.pickup_street_address || r.street_address,
        landmark: r.landmark,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        pickupInstructions: r.pickup_instructions,
        contactPhone: r.contact_phone,
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        status: r.status,
        paymentMethod: r.payment_method,
        paymentStatus: r.payment_status,
        subtotalCents: Number(r.subtotal_cents),
        originalTotalCents: Number(r.original_total_cents),
        savingsCents: Number(r.savings_cents),
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        pickupCode: ["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(r.status) && r.pickup_code_ciphertext ? decryptDemoPickupCode(r.pickup_code_ciphertext) : null,
        customerNotes: r.customer_notes,
        cancellationReason: r.rejection_reason,
        rejectionReason: r.rejection_reason,
        createdAt: r.created_at,
        confirmedAt: r.confirmed_at,
        readyAt: r.ready_at,
        completedAt: r.completed_at,
        cancelledAt: r.cancelled_at,
        items: itemsRes.rows.map((i) => ({
          id: i.id,
          listingId: i.listing_id,
          variantId: i.variant_id,
          title: i.title_snapshot,
          variantLabel: i.variant_label_snapshot,
          unitSize: i.unit_snapshot,
          quantity: i.quantity,
          unitPriceCents: Number(i.unit_price_cents),
          originalPriceCents: Number(i.original_price_cents),
          lineTotalCents: Number(i.line_total_cents),
          imageUrl: i.image_url
        })),
        history: histRes.rows.map((h) => ({
          id: h.id,
          fromStatus: h.from_status,
          toStatus: h.to_status,
          actorRole: h.actor_role,
          note: h.note,
          createdAt: h.created_at
        }))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoCancelCustomerOrder(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const orderId = req.params.id;
    const reason = optionalTrimmedString(req.body?.reason, 240) || "Cancelled by customer in Demo Mode";
    if (!isValidUuid(orderId)) throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    const outcome = await withTransaction(async (client) => {
      const ordRes = await client.query(
        `SELECT o.id, o.order_number, o.business_id, o.status, b.owner_user_id
         FROM orders o JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1 AND o.customer_user_id = $2
           AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE
         FOR UPDATE OF o`,
        [orderId, customerUserId]
      );
      if (ordRes.rows.length === 0) throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
      const ord = ordRes.rows[0];
      if (!["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(ord.status)) {
        throw new ApiError(409, `Order cannot be cancelled while status is ${ord.status}.`, "INVALID_STATUS");
      }
      await client.query(
        `UPDATE orders
         SET status = 'CANCELLED', cancelled_at = NOW(), rejection_reason = $1,
             pickup_code_invalidated_at = NOW(), inventory_released_at = NOW()
         WHERE id = $2`,
        [reason, orderId]
      );
      await client.query(
        `UPDATE reservations SET status = 'CANCELLED', cancelled_at = NOW(), inventory_released_at = NOW()
         WHERE order_id = $1 AND status = 'RESERVED'`,
        [orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'CANCELLED', $3, 'CUSTOMER', $4)`,
        [orderId, ord.status, customerUserId, reason]
      );
      const itemsRes = await client.query(
        `SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`,
        [orderId]
      );
      for (const item of itemsRes.rows) {
        await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }
      return ord;
    });
    await dispatchNotification({
      userId: outcome.owner_user_id,
      role: "BUSINESS",
      eventType: "ORDER_CANCELLED",
      title: `Demo order ${outcome.order_number} cancelled`,
      body: `The customer cancelled this pickup order (${reason}). Stock has been restored.`,
      linkPath: "/business/orders",
      entityType: "order",
      entityId: orderId,
      dedupKey: `order_cancel_cust_${orderId}`,
      preferenceCategory: "orderUpdates",
      isDemo: true
    });
    res.status(200).json({ order: { id: orderId, status: "CANCELLED" } });
  } catch (err) {
    next(err);
  }
}
async function demoReorderCustomerOrder(req, res, next) {
  try {
    const customerUserId = resolveDemoRequestUser(req).id;
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    const itemsRes = await queryDb(
      `SELECT oi.listing_id, oi.variant_id, oi.quantity, fl.remaining_quantity, fl.status
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN food_listings fl ON fl.id = oi.listing_id
       WHERE o.id = $1 AND o.customer_user_id = $2
         AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE`,
      [orderId, customerUserId]
    );
    if (itemsRes.rows.length === 0) throw new ApiError(404, "Order items not found.", "ORDER_NOT_FOUND");
    let added = 0;
    for (const item of itemsRes.rows) {
      if (item.status !== "ACTIVE" || item.remaining_quantity <= 0) continue;
      const qty = Math.min(item.quantity, item.remaining_quantity);
      const ex = await queryDb(
        `SELECT id, quantity FROM cart_items
         WHERE customer_user_id = $1 AND listing_id = $2
           AND ((variant_id IS NULL AND $3::uuid IS NULL) OR variant_id = $3::uuid)
         LIMIT 1`,
        [customerUserId, item.listing_id, item.variant_id]
      );
      if (ex.rows[0]) {
        await queryDb(`UPDATE cart_items SET quantity = LEAST($1, quantity + $2), updated_at = NOW() WHERE id = $3`, [
          item.remaining_quantity,
          qty,
          ex.rows[0].id
        ]);
      } else {
        await queryDb(
          `INSERT INTO cart_items (customer_user_id, listing_id, variant_id, quantity) VALUES ($1, $2, $3, $4)`,
          [customerUserId, item.listing_id, item.variant_id, qty]
        );
      }
      added += 1;
    }
    res.status(200).json({ addedCount: added, cart: await buildDemoCartResponse(customerUserId) });
  } catch (err) {
    next(err);
  }
}
async function demoListReservations(req, res, next) {
  try {
    await demoListCustomerOrders(req, res, next);
  } catch (err) {
    next(err);
  }
}
async function demoCreateReservation(req, res, next) {
  try {
    const customerId = resolveDemoRequestUser(req).id;
    const listingId = req.body?.listingId;
    const variantId = optionalTrimmedString(req.body?.variantId, 60);
    const quantity = Number(req.body?.quantity ?? 1);
    if (!isValidUuid(listingId)) throw new ApiError(400, "Valid listingId is required.", "INVALID_LISTING_ID");
    if (variantId && !isValidUuid(variantId)) throw new ApiError(400, "Invalid variantId.", "INVALID_VARIANT_ID");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new ApiError(400, "Quantity must be between 1 and 50.", "INVALID_QUANTITY");
    }
    let ownerAlert = null;
    const created = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const lRes = await client.query(
        `SELECT fl.*, b.approval_status, b.is_suspended, u.is_active AS owner_active, b.owner_user_id, b.business_name
         FROM food_listings fl JOIN businesses b ON b.id = fl.business_id JOIN users u ON u.id = b.owner_user_id
         WHERE fl.id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE AND COALESCE(fl.is_demo, FALSE) = TRUE
         FOR UPDATE OF fl`,
        [listingId]
      );
      if (lRes.rows.length === 0) throw new ApiError(404, "Food listing not found.", "LISTING_NOT_FOUND");
      const l = lRes.rows[0];
      if (l.approval_status !== "APPROVED" || l.is_suspended || !l.owner_active || l.status !== "ACTIVE") {
        throw new ApiError(409, "This listing is not available for reservation.", "LISTING_UNAVAILABLE");
      }
      if (new Date(l.pickup_end_at).getTime() <= Date.now()) {
        throw new ApiError(409, "Pickup window has ended.", "PICKUP_WINDOW_ENDED");
      }
      if (l.remaining_quantity < quantity) {
        throw new ApiError(409, `Only ${l.remaining_quantity} portion(s) remaining.`, "INSUFFICIENT_INVENTORY");
      }
      let unitOrig = Number(l.original_price_cents);
      let unitSurp = Number(l.surplus_price_cents);
      let varLabel = null;
      let varUnit = l.unit_size || l.unit_of_measure;
      if (variantId) {
        const vRes = await client.query(
          `SELECT * FROM product_variants WHERE id = $1 AND listing_id = $2 FOR UPDATE`,
          [variantId, l.id]
        );
        if (vRes.rows.length === 0 || !vRes.rows[0].is_active) throw new ApiError(404, "Variant not found.", "VARIANT_NOT_FOUND");
        const v = vRes.rows[0];
        if (v.remaining_quantity < quantity) throw new ApiError(409, `Only ${v.remaining_quantity} remaining.`, "INSUFFICIENT_INVENTORY");
        unitOrig = Number(v.original_price_cents);
        unitSurp = Number(v.surplus_price_cents);
        varLabel = v.variant_label;
        if (v.unit_size) varUnit = v.unit_size;
        await client.query(`UPDATE product_variants SET remaining_quantity = remaining_quantity - $1 WHERE id = $2`, [quantity, v.id]);
      }
      await client.query(
        `UPDATE food_listings SET remaining_quantity = remaining_quantity - $1,
           status = CASE WHEN remaining_quantity - $1 = 0 THEN 'SOLD_OUT' ELSE status END
         WHERE id = $2`,
        [quantity, l.id]
      );
      const rawCode = generatePickupCode();
      const codeHash = hashDemoPickupCode(l.business_id, rawCode);
      const codeCipher = encryptDemoPickupCode(rawCode);
      const orderNumber = generateOrderNumber2();
      const subtotalCents = unitSurp * quantity;
      const origTotalCents = unitOrig * quantity;
      const savingsCents = Math.max(0, origTotalCents - subtotalCents);
      const ordRes = await client.query(
        `INSERT INTO orders (
           order_number, customer_user_id, business_id, branch_id, status, payment_method, payment_status,
           subtotal_cents, original_total_cents, savings_cents, pickup_start_at, pickup_end_at,
           pickup_code_hash, pickup_code_ciphertext, is_demo
         )
         VALUES ($1, $2, $3, $4, 'PLACED', 'PAY_AT_PICKUP', 'DUE_AT_PICKUP', $5::bigint, $6::bigint, $7::bigint, $8, $9, $10, $11, TRUE)
         RETURNING id, created_at`,
        [orderNumber, customerId, l.business_id, l.branch_id, subtotalCents.toString(), origTotalCents.toString(), savingsCents.toString(), l.pickup_start_at, l.pickup_end_at, codeHash, codeCipher]
      );
      const ordId = ordRes.rows[0].id;
      await client.query(
        `INSERT INTO order_items (order_id, listing_id, variant_id, title_snapshot, variant_label_snapshot, unit_snapshot, quantity, unit_price_cents, original_price_cents, line_total_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::bigint, $9::bigint, $10::bigint)`,
        [ordId, l.id, variantId || null, l.title, varLabel, varUnit, quantity, unitSurp.toString(), unitOrig.toString(), subtotalCents.toString()]
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, NULL, 'PLACED', $2, 'CUSTOMER', 'Direct demo reservation placed')`,
        [ordId, customerId]
      );
      ownerAlert = { ownerUserId: l.owner_user_id, orderId: ordId, orderNumber, businessName: l.business_name, title: l.title };
      return {
        id: ordId,
        orderId: ordId,
        orderNumber,
        listingId: l.id,
        title: l.title,
        businessId: l.business_id,
        businessName: l.business_name,
        quantity,
        totalPriceCents: subtotalCents,
        status: "PLACED",
        pickupStartAt: l.pickup_start_at,
        pickupEndAt: l.pickup_end_at,
        pickupCode: rawCode,
        createdAt: ordRes.rows[0].created_at
      };
    });
    const alertTarget = ownerAlert;
    if (alertTarget) {
      const a = alertTarget;
      await Promise.all([
        dispatchNotification({
          userId: customerId,
          role: "CUSTOMER",
          eventType: "ORDER_PLACED",
          title: `Demo order ${a.orderNumber} placed`,
          body: `Your reservation for ${a.title} at ${a.businessName} is ready. Show pickup code ${created.pickupCode}.`,
          linkPath: `/customer/orders/${a.orderId}`,
          entityType: "order",
          entityId: a.orderId,
          dedupKey: `res_cust_${a.orderId}`,
          isDemo: true
        }),
        dispatchNotification({
          userId: a.ownerUserId,
          role: "BUSINESS",
          eventType: "ORDER_RECEIVED",
          title: `New demo order ${a.orderNumber}`,
          body: `${a.title} (${quantity} unit${quantity > 1 ? "s" : ""}) reserved.`,
          linkPath: "/business/orders",
          entityType: "order",
          entityId: a.orderId,
          dedupKey: `res_biz_${a.orderId}`,
          isDemo: true
        })
      ]);
    }
    res.status(201).json({ reservation: created, order: created });
  } catch (err) {
    next(err);
  }
}
async function demoGetReservationDetail(req, res, next) {
  req.params.id = req.params.id;
  await demoGetCustomerOrderDetail(req, res, next);
}
async function demoCancelReservation(req, res, next) {
  await demoCancelCustomerOrder(req, res, next);
}
async function fetchDemoUnreadCount(userId) {
  const r = await queryDb(
    `SELECT COUNT(*) AS unread FROM notifications WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND is_archived = FALSE AND is_read = FALSE`,
    [userId]
  );
  return Number(r.rows[0]?.unread || 0);
}
async function demoListNotifications(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    await syncOperationalNotificationReminders({ userId: user.id, role: user.role, isDemo: true });
    const filter = typeof req.query.filter === "string" ? req.query.filter.toUpperCase() : "ALL";
    const category = typeof req.query.category === "string" ? req.query.category.toUpperCase() : "ALL";
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conds = ["user_id = $1", "COALESCE(is_demo, FALSE) = TRUE"];
    if (filter === "UNREAD") conds.push("is_archived = FALSE AND is_read = FALSE");
    else if (filter === "READ") conds.push("is_archived = FALSE AND is_read = TRUE");
    else if (filter === "ARCHIVED") conds.push("is_archived = TRUE");
    else conds.push("is_archived = FALSE");
    const catSql = getEventTypesForCategorySqlClause(category);
    if (catSql) conds.push(catSql);
    const whereClause = conds.join(" AND ");
    const [countRes, unreadCount, listRes, annRes] = await Promise.all([
      queryDb(`SELECT COUNT(*) AS total FROM notifications WHERE ${whereClause}`, [user.id]),
      fetchDemoUnreadCount(user.id),
      queryDb(
        `SELECT id, event_type, title, body, link_path, entity_type, entity_id, is_read, read_at, is_archived, created_at
         FROM notifications WHERE ${whereClause} ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [user.id, limit, offset]
      ),
      queryDb(
        `SELECT id, title, body, target_role, target_city, target_area, created_at
         FROM platform_announcements
         WHERE COALESCE(is_demo, FALSE) = TRUE
           AND (target_role = 'ALL' OR target_role = $1)
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY created_at DESC LIMIT 5`,
        [user.role]
      )
    ]);
    const total = Number(countRes.rows[0]?.total || 0);
    res.status(200).json({
      items: listRes.rows.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        category: mapNotificationCategory(r.event_type),
        title: r.title,
        body: r.body,
        linkPath: r.link_path,
        entityType: r.entity_type,
        entityId: r.entity_id,
        isRead: r.is_read,
        readAt: r.read_at,
        isArchived: r.is_archived,
        createdAt: r.created_at
      })),
      unreadCount,
      announcements: annRes.rows.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        targetRole: a.target_role,
        targetCity: a.target_city,
        targetArea: a.target_area,
        createdAt: a.created_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoUnreadNotificationCount(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    await syncOperationalNotificationReminders({ userId: user.id, role: user.role, isDemo: true });
    const unreadCount = await fetchDemoUnreadCount(user.id);
    res.status(200).json({ unreadCount });
  } catch (err) {
    next(err);
  }
}
async function demoGetNotificationPrefs(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const r = await queryDb(`SELECT * FROM notification_preferences WHERE user_id = $1 LIMIT 1`, [userId]);
    const p = r.rows[0];
    res.status(200).json({
      preferences: {
        orderUpdates: p ? p.order_updates : true,
        pickupReminders: p ? p.pickup_reminders : true,
        approvalUpdates: p ? p.approval_updates : true,
        stockAlerts: p ? p.stock_alerts : true,
        announcements: p ? p.announcements : true
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateNotificationPrefs(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const b = req.body || {};
    const prefs = {
      orderUpdates: b.orderUpdates !== false,
      pickupReminders: b.pickupReminders !== false,
      approvalUpdates: b.approvalUpdates !== false,
      stockAlerts: b.stockAlerts !== false,
      announcements: b.announcements !== false
    };
    await queryDb(
      `INSERT INTO notification_preferences (user_id, order_updates, pickup_reminders, approval_updates, stock_alerts, announcements, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         order_updates = EXCLUDED.order_updates,
         pickup_reminders = EXCLUDED.pickup_reminders,
         approval_updates = EXCLUDED.approval_updates,
         stock_alerts = EXCLUDED.stock_alerts,
         announcements = EXCLUDED.announcements,
         updated_at = NOW()`,
      [userId, prefs.orderUpdates, prefs.pickupReminders, prefs.approvalUpdates, prefs.stockAlerts, prefs.announcements]
    );
    res.status(200).json({ preferences: prefs });
  } catch (err) {
    next(err);
  }
}
async function demoMarkAllNotificationsRead(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const updated = await queryDb(
      `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND is_read = FALSE`,
      [userId]
    );
    const unreadCount = await fetchDemoUnreadCount(userId);
    res.status(200).json({ updated: true, updatedCount: updated.rowCount || 0, unreadCount });
  } catch (err) {
    next(err);
  }
}
async function demoMarkNotificationRead(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const id = req.params.id;
    if (!isValidUuid(id)) throw new ApiError(400, "Invalid notification ID.", "INVALID_ID");
    const upd = await queryDb(
      `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = TRUE RETURNING id, read_at`,
      [id, userId]
    );
    if (upd.rows.length === 0) throw new ApiError(404, "Notification not found.", "NOT_FOUND");
    const unreadCount = await fetchDemoUnreadCount(userId);
    res.status(200).json({
      notification: { id: upd.rows[0].id, isRead: true, readAt: upd.rows[0].read_at },
      unreadCount
    });
  } catch (err) {
    next(err);
  }
}
async function demoArchiveNotification(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const id = req.params.id;
    if (!isValidUuid(id)) throw new ApiError(400, "Invalid notification ID.", "INVALID_ID");
    const upd = await queryDb(
      `UPDATE notifications SET is_archived = TRUE, is_read = TRUE, read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = TRUE RETURNING id`,
      [id, userId]
    );
    if (upd.rows.length === 0) throw new ApiError(404, "Notification not found.", "NOT_FOUND");
    const unreadCount = await fetchDemoUnreadCount(userId);
    res.status(200).json({ notification: { id, isArchived: true }, unreadCount });
  } catch (err) {
    next(err);
  }
}
async function demoDeleteNotification(req, res, next) {
  try {
    const userId = resolveDemoRequestUser(req).id;
    const id = req.params.id;
    if (!isValidUuid(id)) throw new ApiError(400, "Invalid notification ID.", "INVALID_ID");
    const deleted = await queryDb(
      `DELETE FROM notifications WHERE id = $1 AND user_id = $2 AND COALESCE(is_demo, FALSE) = TRUE`,
      [id, userId]
    );
    if ((deleted.rowCount || 0) === 0) throw new ApiError(404, "Notification not found.", "NOT_FOUND");
    const unreadCount = await fetchDemoUnreadCount(userId);
    res.status(200).json({ deleted: true, id, unreadCount });
  } catch (err) {
    next(err);
  }
}
async function demoListSupportTickets(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    const isAdmin = user.role === USER_ROLES.ADMIN;
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const priorityParam = typeof req.query.priority === "string" ? req.query.priority.toUpperCase() : "ALL";
    const roleParam = typeof req.query.role === "string" ? req.query.role.toUpperCase() : "ALL";
    const cityParam = optionalTrimmedString(req.query.city, 120);
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conds = ["COALESCE(st.is_demo, FALSE) = TRUE", "COALESCE(u.is_demo, FALSE) = TRUE"];
    const params = [];
    if (!isAdmin) {
      params.push(user.id);
      conds.push(`st.creator_user_id = $${params.length}`);
    } else if (roleParam === "CUSTOMER" || roleParam === "BUSINESS") {
      params.push(roleParam);
      conds.push(`st.creator_role = $${params.length}`);
    }
    if (SUPPORT_STATUSES.includes(statusParam)) {
      params.push(statusParam);
      conds.push(`st.status = $${params.length}`);
    } else if (statusParam === "ACTIVE_QUEUE") {
      conds.push(`st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER')`);
    }
    if (SUPPORT_PRIORITIES.includes(priorityParam)) {
      params.push(priorityParam);
      conds.push(`st.priority = $${params.length}`);
    }
    if (cityParam && cityParam !== "All") {
      params.push(cityParam);
      conds.push(`LOWER(COALESCE(st.city, '')) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conds.push(`(st.ticket_number ILIKE $${idx} OR st.subject ILIKE $${idx} OR u.full_name ILIKE $${idx})`);
    }
    const whereClause = conds.join(" AND ");
    const [countRes, summaryRes, rowsRes] = await Promise.all([
      queryDb(
        `SELECT COUNT(*) AS total FROM support_tickets st JOIN users u ON u.id = st.creator_user_id LEFT JOIN businesses b ON b.id = st.business_id WHERE ${whereClause}`,
        params
      ),
      isAdmin ? queryDb(
        `SELECT COUNT(*) FILTER (WHERE status = 'OPEN') AS open_count,
                    COUNT(*) FILTER (WHERE status = 'IN_PROGRESS') AS in_progress_count,
                    COUNT(*) FILTER (WHERE status = 'WAITING_ON_USER') AS waiting_count,
                    COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) AS resolved_count,
                    COUNT(*) FILTER (WHERE priority IN ('HIGH', 'URGENT') AND status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER')) AS urgent_count
             FROM support_tickets WHERE COALESCE(is_demo, FALSE) = TRUE`
      ) : queryDb(
        `SELECT COUNT(*) FILTER (WHERE status = 'OPEN') AS open_count,
                    COUNT(*) FILTER (WHERE status = 'IN_PROGRESS') AS in_progress_count,
                    COUNT(*) FILTER (WHERE status = 'WAITING_ON_USER') AS waiting_count,
                    COUNT(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) AS resolved_count,
                    0 AS urgent_count
             FROM support_tickets WHERE creator_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE`,
        [user.id]
      ),
      queryDb(
        `SELECT st.id, st.ticket_number, st.creator_user_id, st.creator_role, u.full_name AS creator_name,
                u.email AS creator_email, st.business_id, COALESCE(b.display_name, b.business_name) AS business_name,
                st.order_id, o.order_number, st.city, st.category, st.priority, st.subject, st.status,
                st.assigned_admin_id, adm.full_name AS assigned_admin_name, st.last_reply_at, st.resolved_at, st.created_at,
                (SELECT COUNT(*) FROM support_ticket_messages stm WHERE stm.ticket_id = st.id AND ($${params.length + 1}::boolean = TRUE OR stm.is_internal_note = FALSE)) AS message_count,
                (SELECT COUNT(*) FROM support_ticket_attachments sta WHERE sta.ticket_id = st.id) AS attachment_count
         FROM support_tickets st
         JOIN users u ON u.id = st.creator_user_id
         LEFT JOIN businesses b ON b.id = st.business_id
         LEFT JOIN orders o ON o.id = st.order_id
         LEFT JOIN users adm ON adm.id = st.assigned_admin_id
         WHERE ${whereClause}
         ORDER BY CASE WHEN st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER') THEN 0 ELSE 1 END, st.last_reply_at DESC
         LIMIT $${params.length + 2} OFFSET $${params.length + 3}`,
        [...params, isAdmin, limit, offset]
      )
    ]);
    const total = Number(countRes.rows[0]?.total || 0);
    const sum = summaryRes.rows[0];
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        ticketNumber: r.ticket_number,
        creatorUserId: r.creator_user_id,
        creatorRole: r.creator_role,
        creatorName: r.creator_name,
        creatorEmail: r.creator_email,
        businessId: r.business_id,
        businessName: r.business_name,
        orderId: r.order_id,
        orderNumber: r.order_number,
        city: r.city,
        category: r.category,
        priority: r.priority,
        subject: r.subject,
        status: r.status,
        assignedAdminId: r.assigned_admin_id,
        assignedAdminName: r.assigned_admin_name,
        lastReplyAt: r.last_reply_at,
        resolvedAt: r.resolved_at,
        createdAt: r.created_at,
        messageCount: Number(r.message_count || 0),
        attachmentCount: Number(r.attachment_count || 0)
      })),
      summary: {
        open: Number(sum?.open_count || 0),
        inProgress: Number(sum?.in_progress_count || 0),
        waitingOnUser: Number(sum?.waiting_count || 0),
        resolved: Number(sum?.resolved_count || 0),
        urgentOpen: Number(sum?.urgent_count || 0)
      },
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoCreateSupportTicket(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    if (user.role !== USER_ROLES.CUSTOMER && user.role !== USER_ROLES.BUSINESS) {
      throw new ApiError(403, "Only customer or business demo accounts can open support tickets.", "FORBIDDEN");
    }
    const b = req.body || {};
    const subject = optionalTrimmedString(b.subject, 180);
    const message = optionalTrimmedString(b.message, 4e3);
    const category = typeof b.category === "string" && SUPPORT_CATEGORIES.includes(b.category.toUpperCase()) ? b.category.toUpperCase() : "GENERAL";
    const priority = typeof b.priority === "string" && SUPPORT_PRIORITIES.includes(b.priority.toUpperCase()) ? b.priority.toUpperCase() : "MEDIUM";
    const orderId = optionalTrimmedString(b.orderId, 60);
    const city = optionalTrimmedString(b.city, 120) || "Rajahmundry";
    const attachmentDataUrl = typeof b.attachmentDataUrl === "string" ? b.attachmentDataUrl : null;
    const attachmentFilename = optionalTrimmedString(b.attachmentFilename, 120) || "attachment";
    if (!isNonEmptyString(subject, 180) || subject.length < 3) throw new ApiError(400, "Please enter a subject of at least 3 characters.", "INVALID_SUBJECT");
    if (!isNonEmptyString(message, 4e3) || message.length < 5) throw new ApiError(400, "Please enter details of at least 5 characters.", "INVALID_MESSAGE");
    if (orderId && !isValidUuid(orderId)) throw new ApiError(400, "Invalid order reference ID.", "INVALID_ORDER_ID");
    const created = await withTransaction(async (client) => {
      let businessId = null;
      if (user.role === USER_ROLES.BUSINESS) {
        const bizRes = await client.query(`SELECT id FROM businesses WHERE owner_user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`, [user.id]);
        businessId = bizRes.rows[0]?.id || null;
      }
      const ticketNumber = generateTicketNumber2();
      const tRes = await client.query(
        `INSERT INTO support_tickets (
           ticket_number, creator_user_id, creator_role, business_id, order_id, city, category, priority, subject, status, is_demo
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'OPEN', TRUE)
         RETURNING id, ticket_number, status, created_at`,
        [ticketNumber, user.id, user.role, businessId, orderId, city, category, priority, subject]
      );
      const t = tRes.rows[0];
      const msgRes = await client.query(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, $3, $4, FALSE) RETURNING id`,
        [t.id, user.id, user.role, message]
      );
      if (attachmentDataUrl && attachmentDataUrl.startsWith("data:")) {
        const stored = await storePrivateSupportAttachment({ ticketId: t.id, dataUrl: attachmentDataUrl, originalFilename: attachmentFilename });
        await client.query(
          `INSERT INTO support_ticket_attachments (ticket_id, message_id, uploaded_by_user_id, storage_key, original_filename, mime_type, file_size_bytes)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [t.id, msgRes.rows[0].id, user.id, stored.storageKey, stored.originalFilename, stored.mimeType, stored.fileSizeBytes]
        );
      }
      return t;
    });
    await dispatchAdminNotifications({
      eventType: "SUPPORT_TICKET_OPENED",
      title: `New demo support ticket ${created.ticket_number}`,
      body: `${user.fullName} opened: "${subject}"`,
      linkPath: `/admin/support`,
      entityType: "support_ticket",
      entityId: created.id,
      dedupKey: `sup_new_${created.id}`,
      isDemo: true
    });
    res.status(201).json({
      ticket: {
        id: created.id,
        ticketNumber: created.ticket_number,
        status: created.status,
        subject,
        category,
        priority,
        createdAt: created.created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetSupportTicketDetail(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) throw new ApiError(400, "Invalid ticket ID.", "INVALID_ID");
    const tRes = await queryDb(
      `SELECT st.*, u.full_name AS creator_name, u.email AS creator_email,
              COALESCE(b.display_name, b.business_name) AS business_name,
              o.order_number, adm.full_name AS assigned_admin_name
       FROM support_tickets st
       JOIN users u ON u.id = st.creator_user_id
       LEFT JOIN businesses b ON b.id = st.business_id
       LEFT JOIN orders o ON o.id = st.order_id
       LEFT JOIN users adm ON adm.id = st.assigned_admin_id
       WHERE st.id = $1 AND COALESCE(st.is_demo, FALSE) = TRUE
       LIMIT 1`,
      [ticketId]
    );
    if (tRes.rows.length === 0) throw new ApiError(404, "Support ticket not found.", "TICKET_NOT_FOUND");
    const t = tRes.rows[0];
    if (user.role !== USER_ROLES.ADMIN && t.creator_user_id !== user.id) {
      throw new ApiError(403, "You can only view your own support tickets.", "FORBIDDEN");
    }
    const [msgRes, attRes] = await Promise.all([
      queryDb(
        `SELECT stm.*, u.full_name AS sender_name FROM support_ticket_messages stm JOIN users u ON u.id = stm.sender_user_id
         WHERE stm.ticket_id = $1 AND ($2::boolean = TRUE OR stm.is_internal_note = FALSE)
         ORDER BY stm.created_at ASC`,
        [ticketId, user.role === USER_ROLES.ADMIN]
      ),
      queryDb(
        `SELECT id, message_id, original_filename, mime_type, file_size_bytes, created_at FROM support_ticket_attachments WHERE ticket_id = $1 ORDER BY created_at ASC`,
        [ticketId]
      )
    ]);
    res.status(200).json({
      ticket: {
        id: t.id,
        ticketNumber: t.ticket_number,
        creatorUserId: t.creator_user_id,
        creatorRole: t.creator_role,
        creatorName: t.creator_name,
        creatorEmail: t.creator_email,
        businessId: t.business_id,
        businessName: t.business_name,
        orderId: t.order_id,
        orderNumber: t.order_number,
        city: t.city,
        category: t.category,
        priority: t.priority,
        subject: t.subject,
        status: t.status,
        assignedAdminId: t.assigned_admin_id,
        assignedAdminName: t.assigned_admin_name,
        lastReplyAt: t.last_reply_at,
        resolvedAt: t.resolved_at,
        createdAt: t.created_at
      },
      messages: msgRes.rows.map((m) => ({
        id: m.id,
        senderUserId: m.sender_user_id,
        senderRole: m.sender_role,
        senderName: m.sender_name,
        message: m.message,
        isInternalNote: m.is_internal_note,
        createdAt: m.created_at
      })),
      attachments: attRes.rows.map((a) => ({
        id: a.id,
        messageId: a.message_id,
        originalFilename: a.original_filename,
        mimeType: a.mime_type,
        fileSizeBytes: a.file_size_bytes,
        downloadUrl: `/api/support/attachments/${a.id}/file`,
        createdAt: a.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoReplySupportTicket(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) throw new ApiError(400, "Invalid ticket ID.", "INVALID_ID");
    const b = req.body || {};
    const message = optionalTrimmedString(b.message, 4e3);
    const isInternalNote = user.role === USER_ROLES.ADMIN && Boolean(b.isInternalNote);
    const attachmentDataUrl = typeof b.attachmentDataUrl === "string" ? b.attachmentDataUrl : null;
    const attachmentFilename = optionalTrimmedString(b.attachmentFilename, 120) || "attachment";
    if (!isNonEmptyString(message, 4e3) || message.length < 2) {
      throw new ApiError(400, "Reply message cannot be empty.", "INVALID_MESSAGE");
    }
    const replyOutcome = await withTransaction(async (client) => {
      const tRes = await client.query(
        `SELECT id, ticket_number, creator_user_id, creator_role, status, subject FROM support_tickets WHERE id = $1 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [ticketId]
      );
      if (tRes.rows.length === 0) throw new ApiError(404, "Support ticket not found.", "TICKET_NOT_FOUND");
      const ticket = tRes.rows[0];
      if (user.role !== USER_ROLES.ADMIN && ticket.creator_user_id !== user.id) {
        throw new ApiError(403, "You can only reply to your own support tickets.", "FORBIDDEN");
      }
      const msgIns = await client.query(
        `INSERT INTO support_ticket_messages (ticket_id, sender_user_id, sender_role, message, is_internal_note)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
        [ticket.id, user.id, user.role, message, isInternalNote]
      );
      if (attachmentDataUrl && attachmentDataUrl.startsWith("data:")) {
        const stored = await storePrivateSupportAttachment({ ticketId: ticket.id, dataUrl: attachmentDataUrl, originalFilename: attachmentFilename });
        await client.query(
          `INSERT INTO support_ticket_attachments (ticket_id, message_id, uploaded_by_user_id, storage_key, original_filename, mime_type, file_size_bytes)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [ticket.id, msgIns.rows[0].id, user.id, stored.storageKey, stored.originalFilename, stored.mimeType, stored.fileSizeBytes]
        );
      }
      const nextStatus = isInternalNote ? ticket.status : user.role === USER_ROLES.ADMIN ? "WAITING_ON_USER" : ticket.status === "RESOLVED" || ticket.status === "CLOSED" ? "OPEN" : "IN_PROGRESS";
      await client.query(
        `UPDATE support_tickets SET status = $1, last_reply_at = NOW(), resolved_at = CASE WHEN $1 IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER') THEN NULL ELSE resolved_at END WHERE id = $2`,
        [nextStatus, ticket.id]
      );
      return { ticket, messageId: msgIns.rows[0].id, createdAt: msgIns.rows[0].created_at, nextStatus };
    });
    if (!isInternalNote) {
      if (user.role === USER_ROLES.ADMIN) {
        await dispatchNotification({
          userId: replyOutcome.ticket.creator_user_id,
          role: replyOutcome.ticket.creator_role,
          eventType: "SUPPORT_TICKET_REPLY",
          title: `Reply on ${replyOutcome.ticket.ticket_number}`,
          body: message.slice(0, 140),
          linkPath: replyOutcome.ticket.creator_role === "BUSINESS" ? "/business/support" : "/customer/support",
          entityType: "support_ticket",
          entityId: replyOutcome.ticket.id,
          dedupKey: `sup_reply_${replyOutcome.messageId}`,
          isDemo: true
        });
      } else {
        await dispatchAdminNotifications({
          eventType: "SUPPORT_TICKET_REPLY",
          title: `Demo ticket ${replyOutcome.ticket.ticket_number} updated`,
          body: `${user.fullName}: ${message.slice(0, 120)}`,
          linkPath: "/admin/support",
          entityType: "support_ticket",
          entityId: replyOutcome.ticket.id,
          dedupKey: `sup_ureply_${replyOutcome.messageId}`,
          isDemo: true
        });
      }
    }
    res.status(201).json({
      message: { id: replyOutcome.messageId, createdAt: replyOutcome.createdAt, isInternalNote },
      ticketStatus: replyOutcome.nextStatus
    });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateSupportTicketStatus(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    const ticketId = req.params.id;
    if (!isValidUuid(ticketId)) throw new ApiError(400, "Invalid ticket ID.", "INVALID_ID");
    const b = req.body || {};
    const status = typeof b.status === "string" && SUPPORT_STATUSES.includes(b.status.toUpperCase()) ? b.status.toUpperCase() : null;
    const priority = typeof b.priority === "string" && SUPPORT_PRIORITIES.includes(b.priority.toUpperCase()) ? b.priority.toUpperCase() : null;
    const assignToMe = Boolean(b.assignToMe);
    const upd = await queryDb(
      `UPDATE support_tickets
       SET status = COALESCE($1, status),
           priority = COALESCE($2, priority),
           assigned_admin_id = CASE WHEN $3 THEN $4 ELSE assigned_admin_id END,
           resolved_at = CASE WHEN COALESCE($1, status) IN ('RESOLVED', 'CLOSED') THEN COALESCE(resolved_at, NOW()) ELSE NULL END
       WHERE id = $5 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, ticket_number, creator_user_id, creator_role, status, priority, assigned_admin_id, resolved_at`,
      [status, priority, assignToMe, user.id, ticketId]
    );
    if (upd.rows.length === 0) throw new ApiError(404, "Support ticket not found.", "TICKET_NOT_FOUND");
    const row = upd.rows[0];
    if (status) {
      await dispatchNotification({
        userId: row.creator_user_id,
        role: row.creator_role,
        eventType: "SUPPORT_TICKET_STATUS",
        title: `Ticket ${row.ticket_number} is now ${row.status.replace(/_/g, " ")}`,
        body: `Your demo support request status was updated.`,
        linkPath: row.creator_role === "BUSINESS" ? "/business/support" : "/customer/support",
        entityType: "support_ticket",
        entityId: row.id,
        dedupKey: `sup_status_${row.id}_${row.status}_${Date.now()}`,
        isDemo: true
      });
    }
    res.status(200).json({
      ticket: {
        id: row.id,
        status: row.status,
        priority: row.priority,
        assignedAdminId: row.assigned_admin_id,
        resolvedAt: row.resolved_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoStreamSupportAttachment(req, res, next) {
  try {
    const user = resolveDemoRequestUser(req);
    const attId = req.params.id;
    if (!isValidUuid(attId)) throw new ApiError(400, "Invalid attachment ID.", "INVALID_ID");
    const attRes = await queryDb(
      `SELECT sta.storage_key, sta.original_filename, sta.mime_type, st.creator_user_id
       FROM support_ticket_attachments sta JOIN support_tickets st ON st.id = sta.ticket_id
       WHERE sta.id = $1 AND COALESCE(st.is_demo, FALSE) = TRUE LIMIT 1`,
      [attId]
    );
    if (attRes.rows.length === 0) throw new ApiError(404, "Attachment not found.", "ATTACHMENT_NOT_FOUND");
    const att = attRes.rows[0];
    if (user.role !== USER_ROLES.ADMIN && att.creator_user_id !== user.id) {
      throw new ApiError(403, "Permission denied.", "FORBIDDEN");
    }
    await sendStoredPrivateFile(res, {
      storageKey: att.storage_key,
      mimeType: att.mime_type,
      originalFilename: att.original_filename,
      kind: "support_attachment"
    });
  } catch (err) {
    next(err);
  }
}

// server/controllers/demo/demoBusinessHandlers.ts
init_db();
function assertCanOperate2(biz) {
  if (biz.approval_status !== "APPROVED") {
    throw new ApiError(403, `Your demo business is currently ${biz.approval_status}. Admin approval is required.`, "BUSINESS_NOT_APPROVED");
  }
  if (biz.is_suspended) {
    throw new ApiError(403, "Your demo business is currently suspended.", "BUSINESS_SUSPENDED");
  }
}
function parseVariantsInput2(rawVariants) {
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) return null;
  const parsed = [];
  for (let i = 0; i < Math.min(rawVariants.length, 10); i += 1) {
    const v = rawVariants[i] || {};
    const label = optionalTrimmedString(v.variantLabel, 80);
    const orig = parsePositiveCents(v.originalPrice);
    const surp = parsePositiveCents(v.surplusPrice);
    const qty = Number(v.totalQuantity ?? v.quantity ?? 1);
    const rem = v.remainingQuantity !== void 0 ? Number(v.remainingQuantity) : qty;
    if (!label || !orig || !surp || surp > orig || !Number.isInteger(qty) || qty < 1 || qty > 500) {
      throw new ApiError(400, `Variant #${i + 1} requires label, valid prices, and quantity 1-500.`, "INVALID_VARIANT");
    }
    if (!Number.isInteger(rem) || rem < 0 || rem > qty) {
      throw new ApiError(400, `Variant "${label}" remaining quantity must be between 0 and ${qty}.`, "INVALID_VARIANT");
    }
    parsed.push({
      id: isValidUuid(v.id) ? v.id : void 0,
      variantLabel: label,
      unitSize: optionalTrimmedString(v.unitSize, 40),
      sku: optionalTrimmedString(v.sku, 60),
      originalPriceCents: orig,
      surplusPriceCents: surp,
      totalQuantity: qty,
      remainingQuantity: rem,
      isDefault: Boolean(v.isDefault) || i === 0
    });
  }
  return parsed;
}
async function demoBusinessOverview(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const statsRes = await queryDb(
      `SELECT
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'PAUSED') AS paused_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'SOLD_OUT') AS sold_out_listings,
         (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ARCHIVED') AS archived_listings,
         (SELECT COALESCE(SUM(remaining_quantity), 0) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS remaining_stock,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_orders,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_pickups,
         (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_orders,
         (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED') AS portions_sold,
         (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_revenue_cents,
         (SELECT COUNT(*) FROM business_branches WHERE business_id = $1 AND is_active = TRUE) AS branches_count,
         (SELECT COUNT(*) FROM business_verification_documents WHERE business_id = $1 AND status = 'VERIFIED') AS verified_docs_count`,
      [biz.id]
    );
    const [upcomingRes, recentRes, alertsRes, topListingsRes] = await Promise.all([
      queryDb(
        `SELECT o.id, o.order_number, u.full_name AS customer_name, o.status, o.subtotal_cents,
                o.pickup_start_at, o.pickup_end_at,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o JOIN users u ON u.id = o.customer_user_id
         WHERE o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE
           AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND o.pickup_end_at > NOW()
         ORDER BY o.pickup_end_at ASC LIMIT 6`,
        [biz.id]
      ),
      queryDb(
        `SELECT o.id, o.order_number, u.full_name AS customer_name, o.status, o.subtotal_cents, o.created_at,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o JOIN users u ON u.id = o.customer_user_id
         WHERE o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE
         ORDER BY o.created_at DESC LIMIT 6`,
        [biz.id]
      ),
      queryDb(
        `SELECT id, title, remaining_quantity, total_quantity, pickup_end_at, surplus_price_cents
         FROM food_listings
         WHERE business_id = $1
           AND COALESCE(is_demo, FALSE) = TRUE
           AND status = 'ACTIVE'
           AND remaining_quantity > 0
           AND pickup_end_at > NOW()
           AND (pickup_end_at <= NOW() + INTERVAL '2 hours' OR remaining_quantity <= 3)
         ORDER BY pickup_end_at ASC, remaining_quantity ASC
         LIMIT 8`,
        [biz.id]
      ),
      queryDb(
        `SELECT fl.id, fl.title, fl.category, fl.status, fl.remaining_quantity, fl.total_quantity,
                fl.surplus_price_cents,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.quantity ELSE 0 END), 0) AS units_sold,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.line_total_cents ELSE 0 END), 0) AS revenue_cents
         FROM food_listings fl
         LEFT JOIN order_items oi ON oi.listing_id = fl.id
         LEFT JOIN orders o ON o.id = oi.order_id AND COALESCE(o.is_demo, FALSE) = TRUE
         WHERE fl.business_id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE
         GROUP BY fl.id
         ORDER BY units_sold DESC, fl.created_at DESC
         LIMIT 5`,
        [biz.id]
      )
    ]);
    const s = statsRes.rows[0] || {};
    const nowMs = Date.now();
    const expiringListings = alertsRes.rows.filter((r) => new Date(r.pickup_end_at).getTime() - nowMs <= 2 * 60 * 60 * 1e3).map((r) => ({
      id: r.id,
      title: r.title,
      remainingQuantity: r.remaining_quantity,
      totalQuantity: r.total_quantity,
      pickupEndAt: r.pickup_end_at,
      surplusPriceCents: Number(r.surplus_price_cents)
    }));
    const lowStockListings = alertsRes.rows.filter((r) => r.remaining_quantity <= 3).map((r) => ({
      id: r.id,
      title: r.title,
      remainingQuantity: r.remaining_quantity,
      totalQuantity: r.total_quantity,
      pickupEndAt: r.pickup_end_at,
      surplusPriceCents: Number(r.surplus_price_cents)
    }));
    res.status(200).json({
      business: {
        id: biz.id,
        businessName: biz.display_name || biz.business_name,
        legalName: biz.business_name,
        category: biz.category,
        approvalStatus: biz.approval_status,
        verificationStatus: biz.verification_status,
        rejectionReason: biz.rejection_reason,
        isSuspended: biz.is_suspended,
        suspensionReason: biz.suspension_reason,
        neighborhood: biz.area || biz.neighborhood,
        city: biz.city,
        state: biz.state,
        country: biz.country,
        latitude: biz.pickup_latitude ?? biz.latitude,
        longitude: biz.pickup_longitude ?? biz.longitude
      },
      stats: {
        totalListings: Number(s.total_listings || 0),
        activeListings: Number(s.active_listings || 0),
        pausedListings: Number(s.paused_listings || 0),
        soldOutListings: Number(s.sold_out_listings || 0),
        archivedListings: Number(s.archived_listings || 0),
        remainingStock: Number(s.remaining_stock || 0),
        totalReservations: Number(s.total_orders || 0),
        openReservations: Number(s.open_orders || 0),
        completedPickups: Number(s.completed_pickups || 0),
        cancelledReservations: Number(s.cancelled_orders || 0),
        portionsSold: Number(s.portions_sold || 0),
        completedRevenueCents: Number(s.completed_revenue_cents || 0),
        branchesCount: Number(s.branches_count || 0),
        verifiedDocsCount: Number(s.verified_docs_count || 0),
        expiringSoonCount: expiringListings.length,
        lowStockCount: lowStockListings.length
      },
      alerts: {
        expiringListings,
        lowStockListings
      },
      topListings: topListingsRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        status: r.status,
        remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity,
        surplusPriceCents: Number(r.surplus_price_cents),
        unitsSold: Number(r.units_sold || 0),
        revenueCents: Number(r.revenue_cents || 0)
      })),
      upcomingPickups: upcomingRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        listingTitle: r.item_summary || "Surplus Order",
        customerName: r.customer_name,
        status: r.status,
        quantity: Number(r.total_units || 1),
        totalPriceCents: Number(r.subtotal_cents),
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at
      })),
      recentActivity: recentRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        listingTitle: r.item_summary || "Surplus Order",
        customerName: r.customer_name,
        quantity: Number(r.total_units || 1),
        totalPriceCents: Number(r.subtotal_cents),
        status: r.status,
        reservedAt: r.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetBusinessProfile(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    res.status(200).json({
      business: {
        id: biz.id,
        businessName: biz.business_name,
        displayName: biz.display_name,
        category: biz.category,
        description: biz.description,
        contactPhone: biz.contact_phone,
        fssaiLicenseNumber: biz.fssai_license_number,
        streetAddress: biz.street_address,
        pickupStreetAddress: biz.pickup_street_address || biz.street_address,
        neighborhood: biz.neighborhood,
        area: biz.area || biz.neighborhood,
        city: biz.city,
        district: biz.district,
        state: biz.state,
        country: biz.country,
        landmark: biz.landmark,
        postalCode: biz.postal_code,
        latitude: biz.pickup_latitude ?? biz.latitude,
        longitude: biz.pickup_longitude ?? biz.longitude,
        pickupInstructions: biz.pickup_instructions,
        googlePlaceId: biz.google_place_id,
        verificationStatus: biz.verification_status,
        approvalStatus: biz.approval_status,
        rejectionReason: biz.rejection_reason,
        isSuspended: biz.is_suspended,
        suspensionReason: biz.suspension_reason,
        isDemo: true,
        locationVerificationStatus: biz.location_verification_status || "UNVERIFIED",
        geocodeSource: biz.geocode_source || null,
        formattedAddress: biz.formatted_address || null,
        createdAt: biz.created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateBusinessProfile(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const body = req.body || {};
    const businessName = optionalTrimmedString(body.businessName, 160);
    const displayName = optionalTrimmedString(body.displayName, 160);
    const category = optionalTrimmedString(body.category, 80);
    const description = optionalTrimmedString(body.description, 600);
    const contactPhone = optionalTrimmedString(body.contactPhone, 32);
    const fssaiLicenseNumber = optionalTrimmedString(body.fssaiLicenseNumber, 14);
    const streetAddress = optionalTrimmedString(body.streetAddress, 240);
    const pickupStreetAddress = optionalTrimmedString(body.pickupStreetAddress, 240) || streetAddress;
    const area = optionalTrimmedString(body.area || body.neighborhood, 120);
    const city = optionalTrimmedString(body.city, 120);
    const district = optionalTrimmedString(body.district, 120);
    const state = optionalTrimmedString(body.state, 120);
    const country = optionalTrimmedString(body.country, 80) || biz.country || "India";
    const landmark = optionalTrimmedString(body.landmark, 160);
    const postalCode = optionalTrimmedString(body.postalCode, 24);
    const pickupInstructions = optionalTrimmedString(body.pickupInstructions, 320);
    const googlePlaceId = optionalTrimmedString(body.googlePlaceId, 120);
    let latitude = biz.latitude;
    let longitude = biz.longitude;
    if (body.latitude !== void 0 && body.latitude !== null && body.latitude !== "") {
      if (!isValidCoordinates(body.latitude, body.longitude)) {
        throw new ApiError(400, "Invalid latitude or longitude coordinates.", "INVALID_COORDINATES");
      }
      latitude = Number(body.latitude);
      longitude = Number(body.longitude);
    }
    if (!businessName || businessName.length < 2) throw new ApiError(400, "Business name must be at least 2 characters.", "INVALID_BUSINESS_NAME");
    if (!category || !streetAddress || !area || !city) throw new ApiError(400, "Category, street address, area/neighbourhood, and city are required.", "INVALID_INPUT");
    if (!isValidFssaiNumber(fssaiLicenseNumber)) throw new ApiError(400, "FSSAI number must be 14 digits when provided.", "INVALID_FSSAI");
    const upd = await queryDb(
      `UPDATE businesses
       SET business_name = $1, display_name = $2, category = $3, description = $4, contact_phone = $5,
           fssai_license_number = $6, street_address = $7, pickup_street_address = $8, neighborhood = $9,
           area = $10, city = $11, district = $12, state = $13, country = $14, landmark = $15,
           postal_code = $16, latitude = $17, longitude = $18, pickup_latitude = $17, pickup_longitude = $18,
           pickup_instructions = $19, google_place_id = $20
       WHERE id = $21 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, business_name, display_name, category, description, contact_phone, fssai_license_number,
                 street_address, pickup_street_address, neighborhood, area, city, district, state, country,
                 landmark, postal_code, latitude, longitude, pickup_instructions, google_place_id, approval_status, is_suspended`,
      [
        businessName,
        displayName,
        category,
        description,
        contactPhone,
        fssaiLicenseNumber,
        streetAddress,
        pickupStreetAddress,
        area,
        area,
        city,
        district,
        state,
        country,
        landmark,
        postalCode,
        latitude,
        longitude,
        pickupInstructions,
        googlePlaceId,
        biz.id
      ]
    );
    const row = upd.rows[0];
    res.status(200).json({
      business: {
        id: row.id,
        businessName: row.business_name,
        displayName: row.display_name,
        category: row.category,
        description: row.description,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address,
        pickupStreetAddress: row.pickup_street_address,
        neighborhood: row.neighborhood,
        area: row.area,
        city: row.city,
        district: row.district,
        state: row.state,
        country: row.country,
        landmark: row.landmark,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
        pickupInstructions: row.pickup_instructions,
        googlePlaceId: row.google_place_id,
        approvalStatus: row.approval_status,
        isSuspended: row.is_suspended
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoConfirmBusinessPickupPin(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const body = req.body || {};
    if (!isValidCoordinates(body.latitude, body.longitude)) {
      throw new ApiError(400, "Valid latitude and longitude coordinates are required to confirm pin.", "INVALID_COORDINATES");
    }
    const lat = Number(Number(body.latitude).toFixed(6));
    const lng = Number(Number(body.longitude).toFixed(6));
    const pickupStreetAddress = optionalTrimmedString(body.pickupStreetAddress, 240) || biz.pickup_street_address || biz.street_address;
    const formattedAddress = optionalTrimmedString(body.formattedAddress, 280) || pickupStreetAddress;
    const landmark = optionalTrimmedString(body.landmark, 160) ?? biz.landmark;
    const googlePlaceId = optionalTrimmedString(body.googlePlaceId, 120) ?? biz.google_place_id;
    const upd = await queryDb(
      `UPDATE businesses
       SET latitude = $1, longitude = $2, pickup_latitude = $1, pickup_longitude = $2,
           pickup_street_address = $3, formatted_address = $4, landmark = $5, google_place_id = $6,
           location_verification_status = 'OWNER_PIN_CONFIRMED', geocode_source = 'OWNER_CONFIRMED_PIN'
       WHERE id = $7 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, latitude, longitude, pickup_latitude, pickup_longitude, pickup_street_address,
                 formatted_address, landmark, google_place_id, location_verification_status, geocode_source`,
      [lat, lng, pickupStreetAddress, formattedAddress, landmark, googlePlaceId, biz.id]
    );
    const u = upd.rows[0];
    res.status(200).json({
      business: {
        id: u.id,
        latitude: Number(u.pickup_latitude ?? u.latitude),
        longitude: Number(u.pickup_longitude ?? u.longitude),
        pickupStreetAddress: u.pickup_street_address,
        formattedAddress: u.formatted_address,
        landmark: u.landmark,
        googlePlaceId: u.google_place_id,
        locationVerificationStatus: u.location_verification_status,
        geocodeSource: u.geocode_source
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoListBusinessBranches(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const rows = await queryDb(
      `SELECT * FROM business_branches WHERE business_id = $1 ORDER BY is_primary DESC, created_at ASC`,
      [biz.id]
    );
    res.status(200).json({
      items: rows.rows.map((r) => ({
        id: r.id,
        branchName: r.branch_name,
        contactPhone: r.contact_phone,
        streetAddress: r.street_address,
        area: r.area,
        city: r.city,
        district: r.district,
        state: r.state,
        country: r.country,
        postalCode: r.postal_code,
        landmark: r.landmark,
        latitude: r.latitude,
        longitude: r.longitude,
        operatingHours: r.operating_hours,
        pickupInstructions: r.pickup_instructions,
        googlePlaceId: r.google_place_id,
        isPrimary: r.is_primary,
        isActive: r.is_active,
        createdAt: r.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoCreateBusinessBranch(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const b = req.body || {};
    const branchName = optionalTrimmedString(b.branchName, 140);
    const streetAddress = optionalTrimmedString(b.streetAddress, 240);
    const area = optionalTrimmedString(b.area, 120);
    const city = optionalTrimmedString(b.city, 120);
    if (!branchName || !streetAddress || !area || !city) {
      throw new ApiError(400, "Branch name, street address, area, and city are required.", "INVALID_BRANCH");
    }
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) throw new ApiError(400, "Invalid coordinates.", "INVALID_COORDINATES");
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const isPrimary = Boolean(b.isPrimary);
    const branch = await withTransaction(async (client) => {
      if (isPrimary) await client.query(`UPDATE business_branches SET is_primary = FALSE WHERE business_id = $1`, [biz.id]);
      const ins = await client.query(
        `INSERT INTO business_branches (
           business_id, branch_name, contact_phone, street_address, area, city, district, state,
           country, postal_code, landmark, latitude, longitude, operating_hours, pickup_instructions, google_place_id, is_primary
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [
          biz.id,
          branchName,
          optionalTrimmedString(b.contactPhone, 32),
          streetAddress,
          area,
          city,
          optionalTrimmedString(b.district, 120),
          optionalTrimmedString(b.state, 120),
          optionalTrimmedString(b.country, 80) || "India",
          optionalTrimmedString(b.postalCode, 24),
          optionalTrimmedString(b.landmark, 160),
          latitude,
          longitude,
          optionalTrimmedString(b.operatingHours, 160),
          optionalTrimmedString(b.pickupInstructions, 300),
          optionalTrimmedString(b.googlePlaceId, 120),
          isPrimary
        ]
      );
      return { id: ins.rows[0].id, branchName };
    });
    res.status(201).json({ branch });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateBusinessBranch(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const branchId = req.params.id;
    if (!isValidUuid(branchId)) throw new ApiError(400, "Invalid branch ID.", "INVALID_ID");
    const b = req.body || {};
    const branchName = optionalTrimmedString(b.branchName, 140);
    const streetAddress = optionalTrimmedString(b.streetAddress, 240);
    const area = optionalTrimmedString(b.area, 120);
    const city = optionalTrimmedString(b.city, 120);
    if (!branchName || !streetAddress || !area || !city) {
      throw new ApiError(400, "Branch name, street address, area, and city are required.", "INVALID_BRANCH");
    }
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) throw new ApiError(400, "Invalid coordinates.", "INVALID_COORDINATES");
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const isPrimary = Boolean(b.isPrimary);
    await withTransaction(async (client) => {
      if (isPrimary) await client.query(`UPDATE business_branches SET is_primary = FALSE WHERE business_id = $1`, [biz.id]);
      const upd = await client.query(
        `UPDATE business_branches
         SET branch_name=$1, contact_phone=$2, street_address=$3, area=$4, city=$5, district=$6, state=$7,
             country=$8, postal_code=$9, landmark=$10, latitude=$11, longitude=$12, operating_hours=$13,
             pickup_instructions=$14, google_place_id=$15, is_primary=$16, is_active=$17
         WHERE id = $18 AND business_id = $19`,
        [
          branchName,
          optionalTrimmedString(b.contactPhone, 32),
          streetAddress,
          area,
          city,
          optionalTrimmedString(b.district, 120),
          optionalTrimmedString(b.state, 120),
          optionalTrimmedString(b.country, 80) || "India",
          optionalTrimmedString(b.postalCode, 24),
          optionalTrimmedString(b.landmark, 160),
          latitude,
          longitude,
          optionalTrimmedString(b.operatingHours, 160),
          optionalTrimmedString(b.pickupInstructions, 300),
          optionalTrimmedString(b.googlePlaceId, 120),
          isPrimary,
          b.isActive !== false,
          branchId,
          biz.id
        ]
      );
      if ((upd.rowCount || 0) === 0) throw new ApiError(404, "Branch not found.", "BRANCH_NOT_FOUND");
    });
    res.status(200).json({ updated: true, id: branchId });
  } catch (err) {
    next(err);
  }
}
async function demoDeleteBusinessBranch(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const branchId = req.params.id;
    if (!isValidUuid(branchId)) throw new ApiError(400, "Invalid branch ID.", "INVALID_ID");
    const del = await queryDb(`DELETE FROM business_branches WHERE id = $1 AND business_id = $2`, [branchId, biz.id]);
    if ((del.rowCount || 0) === 0) throw new ApiError(404, "Branch not found.", "BRANCH_NOT_FOUND");
    res.status(200).json({ deleted: true, id: branchId });
  } catch (err) {
    next(err);
  }
}
async function demoListBusinessVerificationDocs(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const docs = await queryDb(
      `SELECT id, document_type, document_number, original_filename, mime_type, file_size_bytes, status, review_notes, reviewed_at, expires_at, created_at
       FROM business_verification_documents WHERE business_id = $1 ORDER BY created_at DESC`,
      [biz.id]
    );
    res.status(200).json({
      items: docs.rows.map((d) => ({
        id: d.id,
        documentType: d.document_type,
        documentNumber: d.document_number,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        status: d.status,
        reviewNotes: d.review_notes,
        reviewedAt: d.reviewed_at,
        expiresAt: d.expires_at,
        createdAt: d.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoUploadBusinessVerificationDoc(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const body = req.body || {};
    const docType = typeof body.documentType === "string" ? body.documentType.trim().toUpperCase() : "";
    const documentNumber = optionalTrimmedString(body.documentNumber, 120);
    const originalFilename = optionalTrimmedString(body.originalFilename, 140) || "document";
    const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
    const expiresAt = body.expiresAt ? String(body.expiresAt) : null;
    if (!isValidDocType(docType)) throw new ApiError(400, "Please choose a valid verification document type.", "INVALID_DOC_TYPE");
    if (expiresAt && !isValidIsoDate(expiresAt)) throw new ApiError(400, "Invalid document expiry date.", "INVALID_EXPIRY_DATE");
    if (!dataUrl) throw new ApiError(400, "Please attach a PDF, JPEG, PNG, or WebP document file.", "MISSING_FILE");
    const stored = await storePrivateVerificationDocument({ businessId: biz.id, dataUrl, originalFilename });
    const inserted = await withTransaction(async (client) => {
      const ins = await client.query(
        `INSERT INTO business_verification_documents (
           business_id, document_type, document_number, storage_key, original_filename, mime_type, file_size_bytes, status, expires_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'UPLOADED',$8) RETURNING id, status, created_at`,
        [biz.id, docType, documentNumber, stored.storageKey, stored.originalFilename, stored.mimeType, stored.fileSizeBytes, expiresAt ? new Date(expiresAt).toISOString() : null]
      );
      await client.query(
        `UPDATE businesses SET verification_status = CASE WHEN verification_status = 'VERIFIED' THEN 'VERIFIED' ELSE 'DOCUMENTS_SUBMITTED' END WHERE id = $1`,
        [biz.id]
      );
      return ins.rows[0];
    });
    await dispatchAdminNotifications({
      eventType: "DOC_UPLOADED",
      title: `Demo verification doc uploaded by ${biz.display_name || biz.business_name}`,
      body: `${docType.replace(/_/g, " ")} was uploaded in the demo sandbox.`,
      linkPath: "/admin/businesses",
      entityType: "business",
      entityId: biz.id,
      dedupKey: `demo_admin_doc_${inserted.id}`,
      preferenceCategory: "approvalUpdates",
      isDemo: true
    });
    res.status(201).json({
      document: {
        id: inserted.id,
        documentType: docType,
        documentNumber,
        originalFilename: stored.originalFilename,
        mimeType: stored.mimeType,
        fileSizeBytes: stored.fileSizeBytes,
        status: inserted.status,
        createdAt: inserted.created_at
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoStreamBusinessVerificationDoc(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const docId = req.params.id;
    if (!isValidUuid(docId)) throw new ApiError(400, "Invalid document ID.", "INVALID_ID");
    const docRes = await queryDb(
      `SELECT business_id, storage_key, original_filename, mime_type FROM business_verification_documents WHERE id = $1 LIMIT 1`,
      [docId]
    );
    if (docRes.rows.length === 0) throw new ApiError(404, "Verification document not found.", "DOC_NOT_FOUND");
    const doc = docRes.rows[0];
    if (doc.business_id !== biz.id) throw new ApiError(403, "Forbidden.", "FORBIDDEN");
    await sendStoredPrivateFile(res, {
      storageKey: doc.storage_key,
      mimeType: doc.mime_type,
      originalFilename: doc.original_filename,
      kind: "verification_doc"
    });
  } catch (err) {
    next(err);
  }
}
async function demoDeleteBusinessVerificationDoc(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const docId = req.params.id;
    if (!isValidUuid(docId)) throw new ApiError(400, "Invalid document ID.", "INVALID_ID");
    const docRes = await queryDb(
      `SELECT id, storage_key, status FROM business_verification_documents WHERE id = $1 AND business_id = $2 LIMIT 1`,
      [docId, biz.id]
    );
    if (docRes.rows.length === 0) throw new ApiError(404, "Verification document not found.", "DOC_NOT_FOUND");
    if (docRes.rows[0].status === "VERIFIED") throw new ApiError(409, "Verified documents cannot be deleted.", "CANNOT_DELETE_VERIFIED_DOC");
    await queryDb(`DELETE FROM business_verification_documents WHERE id = $1 AND business_id = $2`, [docId, biz.id]);
    await deleteStoredPrivateFile(docRes.rows[0].storage_key, "verification_doc");
    res.status(200).json({ deleted: true, id: docId });
  } catch (err) {
    next(err);
  }
}
async function demoListBusinessListings(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 20, 50);
    const offset = (page - 1) * limit;
    const conditions = ["fl.business_id = $1", "COALESCE(fl.is_demo, FALSE) = TRUE"];
    const params = [biz.id];
    if (["ACTIVE", "DRAFT", "PAUSED", "SOLD_OUT", "ARCHIVED", "MODERATED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`fl.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(fl.title ILIKE $${idx} OR fl.category ILIKE $${idx} OR COALESCE(fl.sku, '') ILIKE $${idx} OR fl.description ILIKE $${idx})`);
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(`SELECT COUNT(*) AS total FROM food_listings fl WHERE ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT fl.*, bb.branch_name,
              (SELECT COUNT(DISTINCT o.id) FROM order_items oi JOIN orders o ON o.id = oi.order_id
               WHERE oi.listing_id = fl.id AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_order_count
       FROM food_listings fl
       LEFT JOIN business_branches bb ON bb.id = fl.branch_id
       WHERE ${whereClause}
       ORDER BY fl.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    const listingIds = rowsRes.rows.map((r) => String(r.id));
    const variantsMap = /* @__PURE__ */ new Map();
    if (listingIds.length > 0) {
      const varRes = await queryDb(
        `SELECT id, listing_id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default
         FROM product_variants WHERE listing_id = ANY($1::uuid[]) AND is_active = TRUE ORDER BY is_default DESC, created_at ASC`,
        [listingIds]
      );
      for (const v of varRes.rows) {
        const lid = String(v.listing_id);
        const arr = variantsMap.get(lid) || [];
        arr.push({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          sku: v.sku,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default
        });
        variantsMap.set(lid, arr);
      }
    }
    res.status(200).json({
      items: rowsRes.rows.map((row) => ({
        id: row.id,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        branchId: row.branch_id,
        branchName: row.branch_name,
        sku: row.sku,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        isFeatured: row.is_featured,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        moderationNote: row.moderation_note,
        activeReservations: Number(row.open_order_count || 0),
        variants: variantsMap.get(String(row.id)) || [],
        createdAt: row.created_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetBusinessListingDetail(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    await expireOverdueReservations();
    const rowRes = await queryDb(
      `SELECT * FROM food_listings WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`,
      [listingId, biz.id]
    );
    if (rowRes.rows.length === 0) throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
    const row = rowRes.rows[0];
    const [varRes, recentRes] = await Promise.all([
      queryDb(
        `SELECT id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default
         FROM product_variants WHERE listing_id = $1 AND is_active = TRUE ORDER BY is_default DESC, created_at ASC`,
        [listingId]
      ),
      queryDb(
        `SELECT o.id, o.order_number, u.full_name AS customer_name, oi.quantity, oi.line_total_cents AS total_price_cents, o.status, o.created_at AS reserved_at
         FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN users u ON u.id = o.customer_user_id
         WHERE oi.listing_id = $1 AND o.business_id = $2 AND COALESCE(o.is_demo, FALSE) = TRUE
         ORDER BY o.created_at DESC LIMIT 15`,
        [listingId, biz.id]
      )
    ]);
    res.status(200).json({
      listing: {
        id: row.id,
        title: row.title,
        category: row.category,
        categoryId: row.category_id,
        subcategoryId: row.subcategory_id,
        branchId: row.branch_id,
        sku: row.sku,
        unitOfMeasure: row.unit_of_measure,
        unitSize: row.unit_size,
        dietaryLabels: Array.isArray(row.dietary_labels) ? row.dietary_labels : [],
        storageInstructions: row.storage_instructions,
        isFeatured: row.is_featured,
        description: row.description,
        ingredients: row.ingredients,
        allergens: row.allergens,
        handlingNotes: row.handling_notes,
        preparedAt: row.prepared_at,
        useByAt: row.use_by_at,
        imageUrl: row.image_url,
        originalPriceCents: Number(row.original_price_cents),
        surplusPriceCents: Number(row.surplus_price_cents),
        totalQuantity: row.total_quantity,
        remainingQuantity: row.remaining_quantity,
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        status: row.status,
        moderationNote: row.moderation_note,
        createdAt: row.created_at,
        variants: varRes.rows.map((v) => ({
          id: v.id,
          variantLabel: v.variant_label,
          unitSize: v.unit_size,
          sku: v.sku,
          originalPriceCents: Number(v.original_price_cents),
          surplusPriceCents: Number(v.surplus_price_cents),
          totalQuantity: v.total_quantity,
          remainingQuantity: v.remaining_quantity,
          isDefault: v.is_default
        }))
      },
      reservations: recentRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        customerName: r.customer_name,
        quantity: r.quantity,
        totalPriceCents: Number(r.total_price_cents),
        status: r.status,
        reservedAt: r.reserved_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoCreateBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const body = req.body || {};
    const requestedStatus = typeof body.status === "string" && body.status.toUpperCase() === "DRAFT" ? "DRAFT" : "ACTIVE";
    if (requestedStatus === "ACTIVE") assertCanOperate2(biz);
    const title = optionalTrimmedString(body.title, 160);
    let category = optionalTrimmedString(body.category, 80);
    const categoryId = isValidUuid(body.categoryId) ? body.categoryId : null;
    const subcategoryId = isValidUuid(body.subcategoryId) ? body.subcategoryId : null;
    const branchId = isValidUuid(body.branchId) ? body.branchId : null;
    const sku = optionalTrimmedString(body.sku, 60);
    const unitOfMeasure = optionalTrimmedString(body.unitOfMeasure, 30) || "parcel";
    const unitSize = optionalTrimmedString(body.unitSize, 40);
    const dietaryLabels = sanitizeDietaryLabels(body.dietaryLabels);
    const storageInstructions = optionalTrimmedString(body.storageInstructions, 300);
    const isFeatured = Boolean(body.isFeatured);
    const description = optionalTrimmedString(body.description, 1e3);
    const ingredients = optionalTrimmedString(body.ingredients, 600);
    const allergens = optionalTrimmedString(body.allergens, 300) || "None declared";
    const handlingNotes = optionalTrimmedString(body.handlingNotes, 400);
    const imageUrl = optionalTrimmedString(body.imageUrl, 500);
    const variants = parseVariantsInput2(body.variants);
    let originalPriceCents = parsePositiveCents(body.originalPrice);
    let surplusPriceCents = parsePositiveCents(body.surplusPrice);
    let totalQuantity = Number(body.totalQuantity);
    if (variants) {
      const defVar = variants.find((v) => v.isDefault) || variants[0];
      originalPriceCents = defVar.originalPriceCents;
      surplusPriceCents = defVar.surplusPriceCents;
      totalQuantity = variants.reduce((sum, v) => sum + v.totalQuantity, 0);
    }
    if (!title || title.length < 2) throw new ApiError(400, "Food title must be at least 2 characters.", "INVALID_TITLE");
    if (categoryId && !category) {
      const catsState = await getSandboxState("categories", { categories: [], subcategories: [] });
      const matched = catsState.categories.find((c) => c.id === categoryId);
      if (matched) category = matched.name;
    }
    if (!category || !description) throw new ApiError(400, "Category and description are required.", "INVALID_INPUT");
    if (!originalPriceCents || !surplusPriceCents || surplusPriceCents > originalPriceCents) {
      throw new ApiError(400, "Surplus price must be greater than zero and not exceed the original price.", "INVALID_PRICE");
    }
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 500) {
      throw new ApiError(400, "Total quantity must be between 1 and 500.", "INVALID_QUANTITY");
    }
    if (!isValidIsoDate(body.pickupStartAt) || !isValidIsoDate(body.pickupEndAt)) {
      throw new ApiError(400, "Valid pickup start and end times are required.", "INVALID_PICKUP_WINDOW");
    }
    const startMs = Date.parse(body.pickupStartAt);
    const endMs = Date.parse(body.pickupEndAt);
    if (endMs <= startMs || endMs <= Date.now()) {
      throw new ApiError(400, "Pickup end time must be after pickup start time and in the future.", "INVALID_PICKUP_WINDOW");
    }
    const preparedAt = body.preparedAt || null;
    const useByAt = body.useByAt || null;
    if (preparedAt !== null && !isValidIsoDate(preparedAt)) throw new ApiError(400, "Invalid preparedAt.", "INVALID_PREPARED_TIME");
    if (useByAt !== null && !isValidIsoDate(useByAt)) throw new ApiError(400, "Invalid useByAt.", "INVALID_USE_BY_TIME");
    if (!isValidImageUrl(imageUrl)) throw new ApiError(400, "Image URL must use http(s), /src/assets/, or /uploads/.", "INVALID_IMAGE_URL");
    const created = await withTransaction(async (client) => {
      const ins = await client.query(
        `INSERT INTO food_listings (
           business_id, title, category, category_id, subcategory_id, branch_id, sku,
           unit_of_measure, unit_size, dietary_labels, storage_instructions, is_featured,
           description, ingredients, allergens, handling_notes, prepared_at, use_by_at,
           image_url, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity,
           pickup_start_at, pickup_end_at, status, is_demo
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::bigint,$21::bigint,$22,$22,$23,$24,$25,TRUE
         ) RETURNING id, status, created_at`,
        [
          biz.id,
          title,
          category,
          categoryId,
          subcategoryId,
          branchId,
          sku,
          unitOfMeasure,
          unitSize,
          dietaryLabels,
          storageInstructions,
          isFeatured,
          description,
          ingredients,
          allergens,
          handlingNotes,
          preparedAt ? new Date(preparedAt).toISOString() : null,
          useByAt ? new Date(useByAt).toISOString() : null,
          imageUrl,
          originalPriceCents.toString(),
          surplusPriceCents.toString(),
          totalQuantity,
          new Date(startMs).toISOString(),
          new Date(endMs).toISOString(),
          requestedStatus
        ]
      );
      if (variants) {
        for (const v of variants) {
          await client.query(
            `INSERT INTO product_variants (listing_id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default)
             VALUES ($1,$2,$3,$4,$5::bigint,$6::bigint,$7,$8,$9)`,
            [ins.rows[0].id, v.variantLabel, v.unitSize, v.sku, v.originalPriceCents.toString(), v.surplusPriceCents.toString(), v.totalQuantity, v.remainingQuantity, v.isDefault]
          );
        }
      }
      return ins.rows[0];
    });
    if (created.status === "ACTIVE") {
      void notifyFollowersOfNewListing({
        businessId: biz.id,
        businessName: biz.display_name || biz.business_name,
        listingId: created.id,
        listingTitle: title,
        surplusPriceCents,
        isDemo: true
      });
    }
    res.status(201).json({ listing: { id: created.id, title, status: created.status, createdAt: created.created_at } });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    const body = req.body || {};
    const updated = await withTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT id, business_id, total_quantity, remaining_quantity, status, pickup_start_at, pickup_end_at,
                prepared_at, use_by_at, category_id, subcategory_id, branch_id
         FROM food_listings WHERE id = $1 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [listingId]
      );
      if (existingRes.rows.length === 0) throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
      const current = existingRes.rows[0];
      if (current.business_id !== biz.id) throw new ApiError(403, "Forbidden.", "FORBIDDEN");
      if (current.status === "MODERATED") throw new ApiError(403, "Moderated listings cannot be edited.", "LISTING_MODERATED");
      const title = optionalTrimmedString(body.title, 160);
      const category = optionalTrimmedString(body.category, 80);
      const description = optionalTrimmedString(body.description, 1e3);
      const variants = parseVariantsInput2(body.variants);
      let originalPriceCents = parsePositiveCents(body.originalPrice);
      let surplusPriceCents = parsePositiveCents(body.surplusPrice);
      let nextRemaining = Number(body.remainingQuantity);
      if (variants) {
        const defVar = variants.find((v) => v.isDefault) || variants[0];
        originalPriceCents = defVar.originalPriceCents;
        surplusPriceCents = defVar.surplusPriceCents;
        nextRemaining = variants.reduce((sum, v) => sum + v.remainingQuantity, 0);
      }
      if (!title || !category || !description) throw new ApiError(400, "Title, category, and description are required.", "INVALID_INPUT");
      if (!originalPriceCents || !surplusPriceCents || surplusPriceCents > originalPriceCents) throw new ApiError(400, "Invalid prices.", "INVALID_PRICE");
      if (!Number.isInteger(nextRemaining) || nextRemaining < 0 || nextRemaining > 500) throw new ApiError(400, "Invalid quantity.", "INVALID_QUANTITY");
      const pickupStartAt = body.pickupStartAt || current.pickup_start_at;
      const pickupEndAt = body.pickupEndAt || current.pickup_end_at;
      const startMs = Date.parse(pickupStartAt);
      const endMs = Date.parse(pickupEndAt);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new ApiError(400, "Invalid pickup window.", "INVALID_PICKUP_WINDOW");
      const imageUrl = optionalTrimmedString(body.imageUrl, 500);
      if (!isValidImageUrl(imageUrl)) throw new ApiError(400, "Invalid image URL.", "INVALID_IMAGE_URL");
      const reservedSoFar = Math.max(0, current.total_quantity - current.remaining_quantity);
      const nextTotal = Math.max(current.total_quantity, reservedSoFar + nextRemaining);
      const republish = Boolean(body.republish);
      const saveAsDraft = typeof body.status === "string" && body.status.toUpperCase() === "DRAFT";
      let nextStatus = current.status;
      if (saveAsDraft && current.status === "DRAFT") {
        nextStatus = "DRAFT";
      } else if (current.status !== "ARCHIVED" && current.status !== "PAUSED" && current.status !== "DRAFT" || republish) {
        if (republish && endMs <= Date.now()) throw new ApiError(400, "Pickup end must be in the future.", "INVALID_PICKUP_WINDOW");
        if (nextRemaining === 0) nextStatus = "SOLD_OUT";
        else {
          assertCanOperate2(biz);
          nextStatus = "ACTIVE";
        }
      }
      const preparedAt = body.preparedAt !== void 0 ? body.preparedAt || null : current.prepared_at;
      const useByAt = body.useByAt !== void 0 ? body.useByAt || null : current.use_by_at;
      await client.query(
        `UPDATE food_listings
         SET title=$1, category=$2, category_id=$3, subcategory_id=$4, branch_id=$5, sku=$6,
             unit_of_measure=$7, unit_size=$8, dietary_labels=$9, storage_instructions=$10, is_featured=$11,
             description=$12, ingredients=$13, allergens=$14, handling_notes=$15, prepared_at=$16, use_by_at=$17,
             image_url=$18, original_price_cents=$19::bigint, surplus_price_cents=$20::bigint,
             total_quantity=$21, remaining_quantity=$22, pickup_start_at=$23, pickup_end_at=$24, status=$25
         WHERE id=$26`,
        [
          title,
          category,
          body.categoryId !== void 0 ? isValidUuid(body.categoryId) ? body.categoryId : null : current.category_id,
          body.subcategoryId !== void 0 ? isValidUuid(body.subcategoryId) ? body.subcategoryId : null : current.subcategory_id,
          body.branchId !== void 0 ? isValidUuid(body.branchId) ? body.branchId : null : current.branch_id,
          optionalTrimmedString(body.sku, 60),
          optionalTrimmedString(body.unitOfMeasure, 30) || "parcel",
          optionalTrimmedString(body.unitSize, 40),
          sanitizeDietaryLabels(body.dietaryLabels),
          optionalTrimmedString(body.storageInstructions, 300),
          Boolean(body.isFeatured),
          description,
          optionalTrimmedString(body.ingredients, 600),
          optionalTrimmedString(body.allergens, 300) || "None declared",
          optionalTrimmedString(body.handlingNotes, 400),
          preparedAt ? new Date(preparedAt).toISOString() : null,
          useByAt ? new Date(useByAt).toISOString() : null,
          imageUrl,
          originalPriceCents.toString(),
          surplusPriceCents.toString(),
          nextTotal,
          nextRemaining,
          new Date(startMs).toISOString(),
          new Date(endMs).toISOString(),
          nextStatus,
          listingId
        ]
      );
      if (body.variants !== void 0) {
        await client.query(`UPDATE product_variants SET is_active = FALSE WHERE listing_id = $1`, [listingId]);
        if (variants) {
          for (const v of variants) {
            if (v.id) {
              await client.query(
                `UPDATE product_variants SET variant_label=$1, unit_size=$2, sku=$3, original_price_cents=$4::bigint, surplus_price_cents=$5::bigint, total_quantity=$6, remaining_quantity=$7, is_default=$8, is_active=TRUE WHERE id=$9 AND listing_id=$10`,
                [v.variantLabel, v.unitSize, v.sku, v.originalPriceCents.toString(), v.surplusPriceCents.toString(), v.totalQuantity, v.remainingQuantity, v.isDefault, v.id, listingId]
              );
            } else {
              await client.query(
                `INSERT INTO product_variants (listing_id, variant_label, unit_size, sku, original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, is_default, is_active) VALUES ($1,$2,$3,$4,$5::bigint,$6::bigint,$7,$8,$9,TRUE)`,
                [listingId, v.variantLabel, v.unitSize, v.sku, v.originalPriceCents.toString(), v.surplusPriceCents.toString(), v.totalQuantity, v.remainingQuantity, v.isDefault]
              );
            }
          }
        }
      }
      return { id: listingId, status: nextStatus, remainingQuantity: nextRemaining };
    });
    res.status(200).json({ listing: updated });
  } catch (err) {
    next(err);
  }
}
async function demoArchiveBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    const upd = await queryDb(
      `UPDATE food_listings SET status = 'ARCHIVED' WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE AND status <> 'MODERATED' RETURNING id, status`,
      [listingId, biz.id]
    );
    if (upd.rows.length === 0) throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
    res.status(200).json({ listing: upd.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function demoPauseBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    const upd = await queryDb(
      `UPDATE food_listings SET status = 'PAUSED' WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('ACTIVE', 'SOLD_OUT') RETURNING id, status`,
      [listingId, biz.id]
    );
    if (upd.rows.length === 0) throw new ApiError(404, "Active listing not found.", "LISTING_NOT_FOUND");
    res.status(200).json({ listing: upd.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function demoUnpauseBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    assertCanOperate2(biz);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    const upd = await queryDb(
      `UPDATE food_listings SET status = CASE WHEN remaining_quantity > 0 THEN 'ACTIVE' ELSE 'SOLD_OUT' END
       WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'PAUSED' RETURNING id, status, remaining_quantity`,
      [listingId, biz.id]
    );
    if (upd.rows.length === 0) throw new ApiError(404, "Paused listing not found.", "LISTING_NOT_FOUND");
    res.status(200).json({ listing: { id: upd.rows[0].id, status: upd.rows[0].status, remainingQuantity: upd.rows[0].remaining_quantity } });
  } catch (err) {
    next(err);
  }
}
async function demoAdjustBusinessListingStock(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    const deltaRaw = req.body?.delta !== void 0 ? Number(req.body.delta) : null;
    const explicitQtyRaw = req.body?.remainingQuantity !== void 0 ? Number(req.body.remainingQuantity) : null;
    if ((deltaRaw === null || !Number.isInteger(deltaRaw)) && (explicitQtyRaw === null || !Number.isInteger(explicitQtyRaw))) {
      throw new ApiError(400, "Provide an integer delta or remainingQuantity.", "INVALID_QUANTITY");
    }
    const updated = await withTransaction(async (client) => {
      const existing = await client.query(
        `SELECT id, business_id, total_quantity, remaining_quantity, status, pickup_end_at FROM food_listings WHERE id = $1 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [listingId]
      );
      if (existing.rows.length === 0) throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
      const cur = existing.rows[0];
      if (cur.business_id !== biz.id) throw new ApiError(403, "Forbidden.", "FORBIDDEN");
      if (cur.status === "MODERATED" || cur.status === "ARCHIVED") throw new ApiError(409, "Cannot adjust stock on this listing.", "INVALID_STATUS");
      const nextRemaining = Math.max(0, Math.min(500, explicitQtyRaw !== null ? explicitQtyRaw : cur.remaining_quantity + (deltaRaw || 0)));
      const reservedSoFar = Math.max(0, cur.total_quantity - cur.remaining_quantity);
      const nextTotal = Math.max(cur.total_quantity, reservedSoFar + nextRemaining);
      let nextStatus = cur.status;
      if (cur.status !== "PAUSED") {
        if (nextRemaining === 0) nextStatus = "SOLD_OUT";
        else if (new Date(cur.pickup_end_at).getTime() > Date.now()) {
          assertCanOperate2(biz);
          nextStatus = "ACTIVE";
        }
      }
      await client.query(`UPDATE food_listings SET remaining_quantity = $1, total_quantity = $2, status = $3 WHERE id = $4`, [nextRemaining, nextTotal, nextStatus, cur.id]);
      return { id: cur.id, remainingQuantity: nextRemaining, totalQuantity: nextTotal, status: nextStatus };
    });
    res.status(200).json({ listing: updated });
  } catch (err) {
    next(err);
  }
}
async function demoDuplicateBusinessListing(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    assertCanOperate2(biz);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    const cloned = await withTransaction(async (client) => {
      const srcRes = await client.query(
        `SELECT * FROM food_listings WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`,
        [listingId, biz.id]
      );
      if (srcRes.rows.length === 0) throw new ApiError(404, "Listing not found.", "LISTING_NOT_FOUND");
      const s = srcRes.rows[0];
      const startAt = new Date(Date.now() + 15 * 60 * 1e3).toISOString();
      const endAt = new Date(Date.now() + 4 * 60 * 60 * 1e3).toISOString();
      const ins = await client.query(
        `INSERT INTO food_listings (
           business_id, title, category, category_id, subcategory_id, branch_id, sku, unit_of_measure, unit_size,
           dietary_labels, storage_instructions, description, ingredients, allergens, handling_notes, image_url,
           original_price_cents, surplus_price_cents, total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, status, is_demo
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::bigint,$18::bigint,$19,$19,$20,$21,'ACTIVE',TRUE) RETURNING id, title, status`,
        [
          biz.id,
          `${String(s.title)} (Copy)`.slice(0, 160),
          s.category,
          s.category_id,
          s.subcategory_id,
          s.branch_id,
          s.sku ? `${String(s.sku)}-COPY`.slice(0, 60) : null,
          s.unit_of_measure,
          s.unit_size,
          s.dietary_labels || [],
          s.storage_instructions,
          s.description,
          s.ingredients,
          s.allergens,
          s.handling_notes,
          s.image_url,
          s.original_price_cents,
          s.surplus_price_cents,
          s.total_quantity,
          startAt,
          endAt
        ]
      );
      return ins.rows[0];
    });
    res.status(201).json({ listing: cloned });
  } catch (err) {
    next(err);
  }
}
async function demoExportBusinessListingsCsv(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const rowsRes = await queryDb(
      `SELECT title, category, sku, unit_of_measure, unit_size, original_price_cents, surplus_price_cents,
              total_quantity, remaining_quantity, status, dietary_labels, allergens, pickup_start_at, pickup_end_at, description
       FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE ORDER BY created_at DESC`,
      [biz.id]
    );
    const esc = (v) => {
      const s = v === null || v === void 0 ? "" : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ["title", "category", "sku", "unitOfMeasure", "unitSize", "originalPrice", "surplusPrice", "totalQuantity", "remainingQuantity", "status", "dietaryLabels", "allergens", "pickupStartAt", "pickupEndAt", "description"];
    const lines = [header.join(",")];
    for (const r of rowsRes.rows) {
      lines.push([
        r.title,
        r.category,
        r.sku || "",
        r.unit_of_measure,
        r.unit_size || "",
        (Number(r.original_price_cents) / 100).toFixed(2),
        (Number(r.surplus_price_cents) / 100).toFixed(2),
        r.total_quantity,
        r.remaining_quantity,
        r.status,
        (Array.isArray(r.dietary_labels) ? r.dietary_labels : []).join("|"),
        r.allergens,
        r.pickup_start_at,
        r.pickup_end_at,
        r.description
      ].map(esc).join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="tavlo-demo-catalog.csv"');
    res.status(200).send(lines.join("\n"));
  } catch (err) {
    next(err);
  }
}
async function parseDemoCsvRows(csvText) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    const nxt = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && nxt === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') inQuotes = false;
      else cell += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && nxt === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const matrix = rows.filter((r) => r.some((c) => c.trim().length > 0));
  if (matrix.length < 2) throw new ApiError(400, "CSV must include a header row and at least one product row.", "EMPTY_CSV");
  if (matrix.length > 101) throw new ApiError(400, "Bulk import supports up to 100 products per batch.", "CSV_TOO_LARGE");
  const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ""));
  const catsState = await getSandboxState("categories", { categories: [], subcategories: [] });
  const catLookup = /* @__PURE__ */ new Map();
  for (const c of catsState.categories) {
    if (!c.isActive) continue;
    catLookup.set(c.name.toLowerCase(), { id: c.id, name: c.name });
    catLookup.set(c.slug.toLowerCase(), { id: c.id, name: c.name });
  }
  const pick = (cells, aliases) => {
    for (const a of aliases) {
      const idx = headers.indexOf(a);
      if (idx !== -1 && cells[idx] !== void 0) return cells[idx].trim();
    }
    return "";
  };
  const defStart = new Date(Date.now() + 15 * 60 * 1e3).toISOString();
  const defEnd = new Date(Date.now() + 4 * 60 * 60 * 1e3).toISOString();
  return matrix.slice(1).map((cells, i) => {
    const errors = [];
    const title = optionalTrimmedString(pick(cells, ["title", "name", "productname"]), 160);
    const rawCat = optionalTrimmedString(pick(cells, ["category", "categoryname"]), 80);
    const matched = rawCat ? catLookup.get(rawCat.toLowerCase()) || null : null;
    const category = matched?.name || rawCat;
    const originalPriceCents = parsePositiveCents(pick(cells, ["originalprice", "mrp", "retailprice"]));
    const surplusPriceCents = parsePositiveCents(pick(cells, ["surplusprice", "price", "sellingprice"]));
    const qtyRaw = Number(pick(cells, ["quantity", "totalquantity", "stock"]));
    const totalQuantity = Number.isInteger(qtyRaw) ? qtyRaw : 0;
    const rawStart = pick(cells, ["pickupstartat", "pickupstart"]);
    const rawEnd = pick(cells, ["pickupendat", "pickupend"]);
    const pickupStartAt = rawStart && isValidIsoDate(rawStart) ? new Date(rawStart).toISOString() : defStart;
    const pickupEndAt = rawEnd && isValidIsoDate(rawEnd) ? new Date(rawEnd).toISOString() : defEnd;
    if (!title || title.length < 2) errors.push("Title must be at least 2 characters.");
    if (!category) errors.push("Category is required.");
    if (!originalPriceCents) errors.push("Original price must be > 0.");
    if (!surplusPriceCents) errors.push("Surplus price must be > 0.");
    if (originalPriceCents && surplusPriceCents && surplusPriceCents > originalPriceCents) errors.push("Surplus price cannot exceed original price.");
    if (!Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 500) errors.push("Quantity must be 1-500.");
    if (Date.parse(pickupEndAt) <= Date.parse(pickupStartAt) || Date.parse(pickupEndAt) <= Date.now()) errors.push("Invalid pickup window.");
    return {
      rowNumber: i + 2,
      title,
      category,
      categoryId: matched?.id || null,
      sku: optionalTrimmedString(pick(cells, ["sku", "productcode"]), 60),
      unitOfMeasure: optionalTrimmedString(pick(cells, ["unitofmeasure", "unit"]), 30) || "parcel",
      unitSize: optionalTrimmedString(pick(cells, ["unitsize", "packsize", "weight"]), 40),
      originalPriceCents,
      surplusPriceCents,
      totalQuantity,
      dietaryLabels: sanitizeDietaryLabels(pick(cells, ["dietarylabels", "dietary"]).split(/[|,]/).map((x) => x.trim())),
      allergens: optionalTrimmedString(pick(cells, ["allergens"]), 300) || "None declared",
      description: optionalTrimmedString(pick(cells, ["description", "details"]), 1e3) || (title ? `Fresh surplus ${title} packed for pickup.` : null),
      pickupStartAt,
      pickupEndAt,
      errors
    };
  });
}
async function demoValidateBusinessListingsImport(req, res, next) {
  try {
    await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const csvText = typeof req.body?.csvText === "string" ? req.body.csvText : "";
    if (!isNonEmptyString(csvText, 5e5)) throw new ApiError(400, "Please paste or upload CSV data to validate.", "MISSING_CSV");
    const rows = await parseDemoCsvRows(csvText);
    const validCount = rows.filter((r) => r.errors.length === 0).length;
    res.status(200).json({ totalRows: rows.length, validCount, invalidCount: rows.length - validCount, rows });
  } catch (err) {
    next(err);
  }
}
async function demoCommitBusinessListingsImport(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    assertCanOperate2(biz);
    const csvText = typeof req.body?.csvText === "string" ? req.body.csvText : "";
    if (!isNonEmptyString(csvText, 5e5)) throw new ApiError(400, "CSV data is required for import.", "MISSING_CSV");
    const rows = await parseDemoCsvRows(csvText);
    const validRows = rows.filter((r) => r.errors.length === 0);
    if (validRows.length === 0) throw new ApiError(400, "No valid product rows found in CSV.", "NO_VALID_ROWS");
    const createdIds = await withTransaction(async (client) => {
      const ids = [];
      for (const r of validRows) {
        const ins = await client.query(
          `INSERT INTO food_listings (
             business_id, title, category, category_id, sku, unit_of_measure, unit_size,
             dietary_labels, description, allergens, original_price_cents, surplus_price_cents,
             total_quantity, remaining_quantity, pickup_start_at, pickup_end_at, status, is_demo
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::bigint,$12::bigint,$13,$13,$14,$15,'ACTIVE',TRUE) RETURNING id`,
          [
            biz.id,
            r.title,
            r.category,
            r.categoryId,
            r.sku,
            r.unitOfMeasure,
            r.unitSize,
            r.dietaryLabels,
            r.description,
            r.allergens,
            r.originalPriceCents.toString(),
            r.surplusPriceCents.toString(),
            r.totalQuantity,
            r.pickupStartAt,
            r.pickupEndAt
          ]
        );
        ids.push(ins.rows[0].id);
      }
      return ids;
    });
    res.status(201).json({ importedCount: createdIds.length, skippedInvalidCount: rows.length - validRows.length, listingIds: createdIds });
  } catch (err) {
    next(err);
  }
}
async function demoUploadBusinessFoodImage(req, res, next) {
  try {
    await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const dataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl : "";
    const { imageUrl } = await storePublicFoodImage({ dataUrl, prefix: "demo" });
    res.status(201).json({ imageUrl });
  } catch (err) {
    next(err);
  }
}
async function demoListBusinessOrders(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["o.business_id = $1", "COALESCE(o.is_demo, FALSE) = TRUE"];
    const params = [biz.id];
    if (["PLACED", "CONFIRMED", "READY_FOR_PICKUP", "COMPLETED", "CANCELLED", "REJECTED", "EXPIRED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    } else if (statusParam === "ACTIVE") {
      conditions.push(`o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(o.order_number ILIKE $${idx} OR cu.full_name ILIKE $${idx} OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.title_snapshot ILIKE $${idx}))`);
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(`SELECT COUNT(*) AS total FROM orders o JOIN users cu ON cu.id = o.customer_user_id WHERE ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT o.id, o.order_number, cu.full_name AS customer_name, o.status, o.payment_method, o.payment_status,
              o.subtotal_cents, o.pickup_start_at, o.pickup_end_at, bb.branch_name, o.customer_notes,
              o.rejection_reason, o.created_at, o.completed_at
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE ${whereClause}
       ORDER BY CASE WHEN o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') THEN 0 ELSE 1 END, o.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    const orderIds = rowsRes.rows.map((r) => String(r.id));
    const itemsMap = /* @__PURE__ */ new Map();
    if (orderIds.length > 0) {
      const itemsRes = await queryDb(
        `SELECT order_id, title_snapshot, variant_label_snapshot, quantity, line_total_cents FROM order_items WHERE order_id = ANY($1::uuid[])`,
        [orderIds]
      );
      for (const item of itemsRes.rows) {
        const oid = String(item.order_id);
        const arr = itemsMap.get(oid) || [];
        arr.push({ title: item.title_snapshot, variantLabel: item.variant_label_snapshot, quantity: item.quantity, lineTotalCents: Number(item.line_total_cents) });
        itemsMap.set(oid, arr);
      }
    }
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        customerName: r.customer_name,
        status: r.status,
        paymentMethod: r.payment_method,
        paymentStatus: r.payment_status,
        subtotalCents: Number(r.subtotal_cents),
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        branchName: r.branch_name,
        customerNotes: r.customer_notes,
        rejectionReason: r.rejection_reason,
        createdAt: r.created_at,
        completedAt: r.completed_at,
        items: itemsMap.get(String(r.id)) || []
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetBusinessOrderDetail(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    await expireOverdueReservations();
    const ordRes = await queryDb(
      `SELECT o.id, o.order_number, cu.full_name AS customer_name, o.status, o.payment_method, o.payment_status,
              o.subtotal_cents, o.original_total_cents, o.savings_cents, o.pickup_start_at, o.pickup_end_at,
              bb.branch_name, o.customer_notes, o.rejection_reason, o.confirmed_at, o.ready_at,
              o.completed_at, o.cancelled_at, o.rejected_at, o.created_at
       FROM orders o
       JOIN users cu ON cu.id = o.customer_user_id
       LEFT JOIN business_branches bb ON bb.id = o.branch_id
       WHERE o.id = $1 AND o.business_id = $2 AND COALESCE(o.is_demo, FALSE) = TRUE LIMIT 1`,
      [orderId, biz.id]
    );
    if (ordRes.rows.length === 0) throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
    const row = ordRes.rows[0];
    const [itemsRes, historyRes] = await Promise.all([
      queryDb(`SELECT id, listing_id, title_snapshot, variant_label_snapshot, unit_snapshot, quantity, unit_price_cents, line_total_cents FROM order_items WHERE order_id = $1 ORDER BY created_at ASC`, [orderId]),
      queryDb(`SELECT id, from_status, to_status, actor_role, note, created_at FROM order_status_history WHERE order_id = $1 ORDER BY created_at ASC`, [orderId])
    ]);
    res.status(200).json({
      order: {
        id: row.id,
        orderNumber: row.order_number,
        customerName: row.customer_name,
        status: row.status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        subtotalCents: Number(row.subtotal_cents),
        originalTotalCents: Number(row.original_total_cents),
        savingsCents: Number(row.savings_cents),
        pickupStartAt: row.pickup_start_at,
        pickupEndAt: row.pickup_end_at,
        branchName: row.branch_name,
        customerNotes: row.customer_notes,
        rejectionReason: row.rejection_reason,
        confirmedAt: row.confirmed_at,
        readyAt: row.ready_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        rejectedAt: row.rejected_at,
        createdAt: row.created_at,
        items: itemsRes.rows.map((i) => ({
          id: i.id,
          listingId: i.listing_id,
          title: i.title_snapshot,
          variantLabel: i.variant_label_snapshot,
          unit: i.unit_snapshot,
          quantity: i.quantity,
          unitPriceCents: Number(i.unit_price_cents),
          lineTotalCents: Number(i.line_total_cents)
        })),
        statusHistory: historyRes.rows.map((h) => ({
          id: h.id,
          fromStatus: h.from_status,
          toStatus: h.to_status,
          actorRole: h.actor_role,
          note: h.note,
          createdAt: h.created_at
        }))
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoConfirmBusinessOrder(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const biz = await getOwnedDemoBusiness(actor.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    const result = await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE orders SET status = 'CONFIRMED', confirmed_at = NOW()
         WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'PLACED'
         RETURNING id, order_number, customer_user_id, status`,
        [orderId, biz.id]
      );
      if (upd.rows.length === 0) throw new ApiError(409, "Only newly placed orders can be confirmed.", "INVALID_ORDER_STATE");
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, 'PLACED', 'CONFIRMED', $2, 'BUSINESS', 'Demo order accepted by store')`,
        [orderId, actor.id]
      );
      return upd.rows[0];
    });
    await dispatchNotification({
      userId: result.customer_user_id,
      role: "CUSTOMER",
      eventType: "ORDER_CONFIRMED",
      title: `Demo order ${result.order_number} confirmed`,
      body: `${biz.display_name || biz.business_name} accepted your demo order.`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: "order",
      entityId: result.id,
      dedupKey: `demo_order_confirmed_${result.id}`,
      preferenceCategory: "orderUpdates",
      isDemo: true
    });
    res.status(200).json({ order: { id: result.id, status: result.status } });
  } catch (err) {
    next(err);
  }
}
async function demoReadyBusinessOrder(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const biz = await getOwnedDemoBusiness(actor.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    const result = await withTransaction(async (client) => {
      const prevRes = await client.query(
        `SELECT status FROM orders WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [orderId, biz.id]
      );
      if (prevRes.rows.length === 0) throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
      const prevStatus = prevRes.rows[0].status;
      if (!["PLACED", "CONFIRMED"].includes(prevStatus)) throw new ApiError(409, `Order in status ${prevStatus} cannot be marked ready.`, "INVALID_ORDER_STATE");
      const upd = await client.query(
        `UPDATE orders SET status = 'READY_FOR_PICKUP', confirmed_at = COALESCE(confirmed_at, NOW()), ready_at = NOW()
         WHERE id = $1 AND business_id = $2 RETURNING id, order_number, customer_user_id, status`,
        [orderId, biz.id]
      );
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note)
         VALUES ($1, $2, 'READY_FOR_PICKUP', $3, 'BUSINESS', 'Parcel packed and ready at demo pickup counter')`,
        [orderId, prevStatus, actor.id]
      );
      return upd.rows[0];
    });
    await dispatchNotification({
      userId: result.customer_user_id,
      role: "CUSTOMER",
      eventType: "ORDER_READY",
      title: `Demo order ${result.order_number} ready for pickup`,
      body: `Head to ${biz.display_name || biz.business_name} with your demo pickup code.`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: "order",
      entityId: result.id,
      dedupKey: `demo_order_ready_${result.id}`,
      preferenceCategory: "pickupReminders",
      isDemo: true
    });
    res.status(200).json({ order: { id: result.id, status: result.status } });
  } catch (err) {
    next(err);
  }
}
async function demoRejectBusinessOrder(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const biz = await getOwnedDemoBusiness(actor.id);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    const reason = optionalTrimmedString(req.body?.reason, 300) || "Unable to fulfill demo parcel at this window.";
    const result = await withTransaction(async (client) => {
      const lockRes = await client.query(
        `SELECT id, order_number, customer_user_id, status, inventory_released_at FROM orders WHERE id = $1 AND business_id = $2 AND COALESCE(is_demo, FALSE) = TRUE FOR UPDATE`,
        [orderId, biz.id]
      );
      if (lockRes.rows.length === 0) throw new ApiError(404, "Order not found.", "ORDER_NOT_FOUND");
      const ord = lockRes.rows[0];
      if (!["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(ord.status)) throw new ApiError(409, "Order cannot be rejected.", "INVALID_ORDER_STATE");
      if (ord.inventory_released_at !== null) throw new ApiError(409, "Inventory already released.", "INVENTORY_ALREADY_RELEASED");
      await client.query(
        `UPDATE orders SET status='REJECTED', rejected_at=NOW(), rejection_reason=$1, pickup_code_invalidated_at=COALESCE(pickup_code_invalidated_at, NOW()), inventory_released_at=NOW() WHERE id=$2`,
        [reason, ord.id]
      );
      const linkedRes = await client.query(
        `UPDATE reservations SET status='CANCELLED', cancelled_at=COALESCE(cancelled_at, NOW()), inventory_released_at=COALESCE(inventory_released_at, NOW()) WHERE order_id=$1 AND status='RESERVED' RETURNING id`,
        [ord.id]
      );
      if (linkedRes.rows.length > 0) {
        await client.query(`UPDATE pickup_codes SET invalidated_at=COALESCE(invalidated_at, NOW()) WHERE reservation_id = ANY($1::uuid[]) AND consumed_at IS NULL`, [linkedRes.rows.map((r) => r.id)]);
      }
      const itemsRes = await client.query(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);
      for (const item of itemsRes.rows) await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      await client.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note) VALUES ($1, $2, 'REJECTED', $3, 'BUSINESS', $4)`,
        [ord.id, ord.status, actor.id, reason]
      );
      return ord;
    });
    await dispatchNotification({
      userId: result.customer_user_id,
      role: "CUSTOMER",
      eventType: "ORDER_REJECTED",
      title: `Demo order ${result.order_number} rejected`,
      body: `${biz.display_name || biz.business_name}: ${reason}`,
      linkPath: `/customer/orders/${result.id}`,
      entityType: "order",
      entityId: result.id,
      dedupKey: `demo_order_rejected_${result.id}`,
      preferenceCategory: "orderUpdates",
      isDemo: true
    });
    res.status(200).json({ order: { id: result.id, status: "REJECTED", reason } });
  } catch (err) {
    next(err);
  }
}
async function demoListBusinessReservations(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["r.business_id = $1", "COALESCE(r.is_demo, FALSE) = TRUE"];
    const params = [biz.id];
    if (["RESERVED", "COMPLETED", "CANCELLED", "EXPIRED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR u.full_name ILIKE $${idx})`);
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total FROM reservations r JOIN food_listings fl ON fl.id = r.listing_id JOIN users u ON u.id = r.customer_user_id WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const listRes = await queryDb(
      `SELECT r.id, r.order_id, r.listing_id, fl.title AS listing_title, u.full_name AS customer_name,
              r.quantity, r.total_price_cents, r.status, r.reserved_at, r.completed_at, fl.pickup_start_at, fl.pickup_end_at
       FROM reservations r JOIN food_listings fl ON fl.id = r.listing_id JOIN users u ON u.id = r.customer_user_id
       WHERE ${whereClause} ORDER BY r.reserved_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: listRes.rows.map((r) => ({
        id: r.id,
        orderId: r.order_id,
        listingId: r.listing_id,
        listingTitle: r.listing_title,
        customerName: r.customer_name,
        quantity: r.quantity,
        totalPriceCents: Number(r.total_price_cents),
        status: r.status,
        reservedAt: r.reserved_at,
        completedAt: r.completed_at,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoVerifyPickupCode(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const biz = await getOwnedDemoBusiness(actor.id);
    const normalizedCode = normalizePickupCode(typeof req.body?.pickupCode === "string" ? req.body.pickupCode : "");
    if (!isNonEmptyString(normalizedCode, 32)) throw new ApiError(400, "Please enter a valid pickup code.", "INVALID_CODE_INPUT");
    const codeHash = hashDemoPickupCode(biz.id, normalizedCode);
    const sandboxPointsCfg = await getSandboxState("points_config", {
      id: "demo-points-cfg",
      pointsPerCompletedOrder: 15,
      pointsPer100Inr: 10,
      referralBonusPoints: 50,
      minOrderCentsForPoints: 5e3,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    let customerNotify = null;
    const verification = await withTransaction(async (client) => {
      await expireOverdueReservations(client);
      const orderRes = await client.query(
        `SELECT o.id, o.order_number, o.customer_user_id, cu.full_name AS customer_name, o.status, o.subtotal_cents,
                o.pickup_end_at, o.pickup_code_consumed_at, o.pickup_code_invalidated_at,
                (SELECT string_agg(oi.title_snapshot || ' x' || oi.quantity::text, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o JOIN users cu ON cu.id = o.customer_user_id
         WHERE o.business_id = $1 AND o.pickup_code_hash = $2 AND COALESCE(o.is_demo, FALSE) = TRUE FOR UPDATE OF o`,
        [biz.id, codeHash]
      );
      if (orderRes.rows.length > 0) {
        const ord = orderRes.rows[0];
        if (ord.pickup_code_consumed_at !== null || ord.status === "COMPLETED") {
          await client.query(`INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,$2,$3,'ALREADY_USED',TRUE)`, [biz.id, ord.id, actor.id]);
          return { verified: false, statusCode: 409, outcome: "ALREADY_USED", message: `Pickup code for ${ord.order_number} has already been redeemed.` };
        }
        if (ord.pickup_code_invalidated_at !== null || ord.status === "CANCELLED" || ord.status === "REJECTED") {
          await client.query(`INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,$2,$3,'CANCELLED',TRUE)`, [biz.id, ord.id, actor.id]);
          return { verified: false, statusCode: 409, outcome: "CANCELLED", message: `Order ${ord.order_number} was cancelled or rejected.` };
        }
        if (ord.status === "EXPIRED" || new Date(ord.pickup_end_at).getTime() <= Date.now()) {
          await client.query(`INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,$2,$3,'EXPIRED',TRUE)`, [biz.id, ord.id, actor.id]);
          return { verified: false, statusCode: 410, outcome: "EXPIRED", message: `Pickup window for ${ord.order_number} has expired.` };
        }
        const nowRes = await client.query(
          `UPDATE orders SET status='COMPLETED', payment_status='COLLECTED', completed_at=NOW(), confirmed_at=COALESCE(confirmed_at, NOW()), ready_at=COALESCE(ready_at, NOW()), pickup_code_consumed_at=NOW(), pickup_verified_by_user_id=$1
           WHERE id=$2 AND business_id=$3 AND status IN ('PLACED','CONFIRMED','READY_FOR_PICKUP') RETURNING completed_at`,
          [actor.id, ord.id, biz.id]
        );
        if (nowRes.rows.length === 0) throw new ApiError(409, "Order state changed concurrently.", "VERIFICATION_CONFLICT");
        await client.query(`INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note) VALUES ($1,$2,'COMPLETED',$3,'BUSINESS','Verified demo counter pickup code')`, [ord.id, ord.status, actor.id]);
        await client.query(`INSERT INTO pickup_verification_logs (business_id, order_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,$2,$3,'VERIFIED',TRUE)`, [biz.id, ord.id, actor.id]);
        const pts = await creditPointsForCompletedOrder(client, {
          orderId: ord.id,
          orderNumber: ord.order_number,
          customerUserId: ord.customer_user_id,
          subtotalCents: Number(ord.subtotal_cents),
          isDemo: true,
          configOverride: sandboxPointsCfg
        });
        customerNotify = { customerUserId: ord.customer_user_id, orderId: ord.id, orderNumber: ord.order_number, pointsAwarded: pts.pointsAwarded, referralBonusAwarded: pts.referralBonusAwarded, referrerUserId: pts.referrerUserId };
        return {
          verified: true,
          statusCode: 200,
          outcome: "VERIFIED",
          pointsAwarded: pts.pointsAwarded + pts.referralBonusAwarded,
          message: `Pickup verified for demo order ${ord.order_number} and marked complete.`,
          reservation: { id: ord.id, orderId: ord.id, orderNumber: ord.order_number, listingTitle: ord.item_summary || "Surplus Order", customerName: ord.customer_name, quantity: Number(ord.total_units || 1), totalPriceCents: Number(ord.subtotal_cents), completedAt: nowRes.rows[0].completed_at }
        };
      }
      await client.query(`INSERT INTO pickup_verification_logs (business_id, reservation_id, attempted_by_user_id, outcome, is_demo) VALUES ($1,NULL,$2,'INVALID_CODE',TRUE)`, [biz.id, actor.id]);
      return { verified: false, statusCode: 404, outcome: "INVALID_CODE", message: "No matching demo order found for this pickup code." };
    });
    const verifiedNotice = customerNotify;
    if (verifiedNotice) {
      await dispatchNotification({
        userId: verifiedNotice.customerUserId,
        role: "CUSTOMER",
        eventType: "PICKUP_COMPLETED",
        title: `Demo pickup completed (${verifiedNotice.orderNumber})`,
        body: `Thank you for picking up your demo order at ${biz.display_name || biz.business_name}!`,
        linkPath: `/customer/orders/${verifiedNotice.orderId}`,
        entityType: "order",
        entityId: verifiedNotice.orderId,
        dedupKey: `demo_pickup_done_${verifiedNotice.orderId}`,
        preferenceCategory: "orderUpdates",
        isDemo: true
      });
    }
    res.status(verification.statusCode).json(verification);
  } catch (err) {
    next(err);
  }
}
async function demoListBusinessPickupLogs(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    const outcomeParam = typeof req.query.outcome === "string" ? req.query.outcome.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["pvl.business_id = $1", "COALESCE(pvl.is_demo, FALSE) = TRUE"];
    const params = [biz.id];
    if (["VERIFIED", "INVALID_CODE", "ALREADY_USED", "EXPIRED", "CANCELLED"].includes(outcomeParam)) {
      params.push(outcomeParam);
      conditions.push(`pvl.outcome = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(COALESCE(fl.title, '') ILIKE $${idx} OR COALESCE(cu.full_name, ocu.full_name, '') ILIKE $${idx} OR COALESCE(o.order_number, pvl.reservation_id::text, '') ILIKE $${idx})`);
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total FROM pickup_verification_logs pvl
       LEFT JOIN reservations r ON r.id = pvl.reservation_id LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN users cu ON cu.id = r.customer_user_id LEFT JOIN orders o ON o.id = pvl.order_id LEFT JOIN users ocu ON ocu.id = o.customer_user_id
       WHERE ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT pvl.id, pvl.reservation_id, pvl.order_id, o.order_number, pvl.outcome, pvl.created_at,
              COALESCE(fl.title, (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = pvl.order_id)) AS listing_title,
              COALESCE(cu.full_name, ocu.full_name) AS customer_name,
              COALESCE(r.quantity, (SELECT SUM(oi.quantity)::int FROM order_items oi WHERE oi.order_id = pvl.order_id)) AS quantity
       FROM pickup_verification_logs pvl
       LEFT JOIN reservations r ON r.id = pvl.reservation_id LEFT JOIN food_listings fl ON fl.id = r.listing_id
       LEFT JOIN users cu ON cu.id = r.customer_user_id LEFT JOIN orders o ON o.id = pvl.order_id LEFT JOIN users ocu ON ocu.id = o.customer_user_id
       WHERE ${whereClause} ORDER BY pvl.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        reservationId: r.reservation_id,
        orderId: r.order_id,
        orderNumber: r.order_number,
        outcome: r.outcome,
        createdAt: r.created_at,
        listingTitle: r.listing_title,
        customerName: r.customer_name,
        quantity: r.quantity
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoBusinessAnalytics(req, res, next) {
  try {
    const biz = await getOwnedDemoBusiness(resolveDemoRequestUser(req).id);
    await expireOverdueReservations();
    const [summaryRes, dailyRes, topListingsRes] = await Promise.all([
      queryDb(
        `SELECT
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'PAUSED') AS paused_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'SOLD_OUT') AS sold_out_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ARCHIVED') AS archived_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'MODERATED') AS moderated_listings,
           (SELECT COALESCE(SUM(total_quantity), 0) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS published_portions,
           (SELECT COALESCE(SUM(remaining_quantity), 0) FROM food_listings WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS remaining_portions,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE) AS total_orders,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP')) AS open_count,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_count,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status IN ('CANCELLED', 'REJECTED')) AS cancelled_count,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'EXPIRED') AS expired_count,
           (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED') AS completed_portions,
           (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS completed_revenue_cents,
           (SELECT COALESCE(SUM(savings_cents), 0) FROM orders WHERE business_id = $1 AND COALESCE(is_demo, FALSE) = TRUE AND status = 'COMPLETED') AS customer_savings_cents`,
        [biz.id]
      ),
      queryDb(
        `SELECT d::date::text AS day, COUNT(o.id) AS reservations_count,
                COUNT(o.id) FILTER (WHERE o.status = 'COMPLETED') AS completed_count,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN o.subtotal_cents ELSE 0 END), 0) AS revenue_cents
         FROM generate_series((CURRENT_DATE - INTERVAL '13 days')::date, CURRENT_DATE, INTERVAL '1 day') AS d
         LEFT JOIN orders o ON o.business_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND o.created_at >= d AND o.created_at < d + INTERVAL '1 day'
         GROUP BY d ORDER BY d ASC`,
        [biz.id]
      ),
      queryDb(
        `SELECT fl.id, fl.title, fl.category, fl.status, fl.total_quantity, fl.remaining_quantity,
                COUNT(DISTINCT oi.order_id) AS reservation_count,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.quantity ELSE 0 END), 0) AS completed_portions,
                COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN oi.line_total_cents ELSE 0 END), 0) AS revenue_cents
         FROM food_listings fl
         LEFT JOIN order_items oi ON oi.listing_id = fl.id
         LEFT JOIN orders o ON o.id = oi.order_id AND COALESCE(o.is_demo, FALSE) = TRUE
         WHERE fl.business_id = $1 AND COALESCE(fl.is_demo, FALSE) = TRUE
         GROUP BY fl.id ORDER BY revenue_cents DESC, reservation_count DESC, fl.created_at DESC LIMIT 6`,
        [biz.id]
      )
    ]);
    const s = summaryRes.rows[0] || {};
    const publishedPortions = Number(s.published_portions || 0);
    const completedPortions = Number(s.completed_portions || 0);
    const totalReservations = Number(s.total_orders || 0);
    const cancelledCount = Number(s.cancelled_count || 0);
    res.status(200).json({
      summary: {
        totalListings: Number(s.total_listings || 0),
        activeListings: Number(s.active_listings || 0),
        pausedListings: Number(s.paused_listings || 0),
        soldOutListings: Number(s.sold_out_listings || 0),
        archivedListings: Number(s.archived_listings || 0),
        moderatedListings: Number(s.moderated_listings || 0),
        publishedPortions,
        remainingPortions: Number(s.remaining_portions || 0),
        completedPortions,
        sellThroughPct: publishedPortions > 0 ? Math.round(completedPortions / publishedPortions * 100) : 0,
        totalReservations,
        reservedCount: Number(s.open_count || 0),
        completedCount: Number(s.completed_count || 0),
        cancelledCount,
        expiredCount: Number(s.expired_count || 0),
        cancellationRatePct: totalReservations > 0 ? Math.round(cancelledCount / totalReservations * 100) : 0,
        completedRevenueCents: Number(s.completed_revenue_cents || 0),
        customerSavingsCents: Number(s.customer_savings_cents || 0)
      },
      dailySeries: dailyRes.rows.map((r) => ({
        day: r.day,
        reservationsCount: Number(r.reservations_count || 0),
        completedCount: Number(r.completed_count || 0),
        revenueCents: Number(r.revenue_cents || 0)
      })),
      topListings: topListingsRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        status: r.status,
        totalQuantity: r.total_quantity,
        remainingQuantity: r.remaining_quantity,
        reservationCount: Number(r.reservation_count || 0),
        completedPortions: Number(r.completed_portions || 0),
        revenueCents: Number(r.revenue_cents || 0)
      }))
    });
  } catch (err) {
    next(err);
  }
}

// server/controllers/demo/demoAdminHandlers.ts
init_db();
import crypto12 from "crypto";
var DEFAULT_POINTS_CFG = {
  id: "demo-points-cfg",
  pointsPerCompletedOrder: 15,
  pointsPer100Inr: 10,
  referralBonusPoints: 50,
  minOrderCentsForPoints: 5e3,
  updatedAt: (/* @__PURE__ */ new Date()).toISOString()
};
async function demoAdminOverview(req, res, next) {
  try {
    await expireOverdueReservations();
    const reg = buildDemoRegionFilter(req.query, "b", 1);
    const statsRes = await queryDb(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = TRUE) AS total_customers,
         (SELECT COUNT(*) FROM businesses b WHERE ${reg.clause}) AS total_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'PENDING' AND ${reg.clause}) AS pending_approvals,
         (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND ${reg.clause}) AS approved_businesses,
         (SELECT COUNT(*) FROM businesses b WHERE b.is_suspended = TRUE AND ${reg.clause}) AS suspended_businesses,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND ${reg.clause}) AS total_listings,
         (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND fl.status = 'ACTIVE' AND fl.pickup_end_at > NOW() AND ${reg.clause}) AS active_listings,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND ${reg.clause}) AS total_orders,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS completed_pickups,
         (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status IN ('CANCELLED', 'REJECTED') AND ${reg.clause}) AS cancelled_orders,
         (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS portions_rescued,
         (SELECT COALESCE(SUM(o.savings_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS total_savings_cents,
         (SELECT COALESCE(SUM(o.subtotal_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS completed_revenue_cents,
         (SELECT COUNT(*) FROM business_verification_documents d JOIN businesses b ON b.id = d.business_id WHERE d.status = 'UPLOADED' AND ${reg.clause}) AS pending_docs_count,
         (SELECT COUNT(*) FROM support_tickets st WHERE COALESCE(st.is_demo, FALSE) = TRUE AND st.status IN ('OPEN', 'IN_PROGRESS', 'WAITING_USER')) AS open_support_tickets,
         (SELECT COUNT(*) FROM geo_locations WHERE level = 'CITY' AND is_active = TRUE) AS active_cities_count,
         (SELECT COUNT(*) FROM geo_locations WHERE level = 'AREA' AND is_active = TRUE) AS active_areas_count`,
      reg.params
    );
    const [pendingQueueRes, recentOrdersRes, auditLogsRes] = await Promise.all([
      queryDb(
        `SELECT b.id, b.business_name, b.category, b.neighborhood, b.area, b.city, b.verification_status, u.full_name AS owner_name, b.created_at
         FROM businesses b JOIN users u ON u.id = b.owner_user_id
         WHERE b.approval_status = 'PENDING' AND ${reg.clause}
         ORDER BY b.created_at ASC LIMIT 6`,
        reg.params
      ),
      queryDb(
        `SELECT o.id, o.order_number, b.business_name, u.full_name AS customer_name, o.subtotal_cents, o.status, o.created_at,
                (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
                COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
         FROM orders o JOIN businesses b ON b.id = o.business_id JOIN users u ON u.id = o.customer_user_id
         WHERE COALESCE(o.is_demo, FALSE) = TRUE AND ${reg.clause}
         ORDER BY o.created_at DESC LIMIT 6`,
        reg.params
      ),
      queryDb(
        `SELECT al.id, al.action, al.target_type, al.target_id, u.full_name AS admin_name, al.created_at
         FROM admin_audit_logs al
         JOIN users u ON u.id = al.admin_user_id
         WHERE COALESCE(u.is_demo, FALSE) = TRUE
         ORDER BY al.created_at DESC LIMIT 6`
      )
    ]);
    const s = statsRes.rows[0] || {};
    res.status(200).json({
      stats: {
        totalCustomers: Number(s.total_customers || 0),
        totalBusinesses: Number(s.total_businesses || 0),
        pendingApprovals: Number(s.pending_approvals || 0),
        approvedBusinesses: Number(s.approved_businesses || 0),
        suspendedBusinesses: Number(s.suspended_businesses || 0),
        totalListings: Number(s.total_listings || 0),
        activeListings: Number(s.active_listings || 0),
        totalReservations: Number(s.total_orders || 0),
        completedPickups: Number(s.completed_pickups || 0),
        cancelledReservations: Number(s.cancelled_orders || 0),
        portionsRescued: Number(s.portions_rescued || 0),
        totalSavingsCents: Number(s.total_savings_cents || 0),
        completedRevenueCents: Number(s.completed_revenue_cents || 0),
        pendingDocsCount: Number(s.pending_docs_count || 0),
        openSupportTickets: Number(s.open_support_tickets || 0),
        activeCitiesCount: Number(s.active_cities_count || 0),
        activeAreasCount: Number(s.active_areas_count || 0)
      },
      pendingQueue: pendingQueueRes.rows.map((r) => ({
        id: r.id,
        businessName: r.business_name,
        category: r.category,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        verificationStatus: r.verification_status,
        ownerName: r.owner_name,
        createdAt: r.created_at
      })),
      recentReservations: recentOrdersRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        listingTitle: r.item_summary || "Surplus Order",
        businessName: r.business_name,
        customerName: r.customer_name,
        quantity: Number(r.total_units || 1),
        totalPriceCents: Number(r.subtotal_cents),
        status: r.status,
        reservedAt: r.created_at
      })),
      recentAuditActivity: auditLogsRes.rows.map((a) => ({
        id: a.id,
        action: a.action,
        targetType: a.target_type,
        targetId: a.target_id,
        adminName: a.admin_name,
        createdAt: a.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoAdminAnalytics(req, res, next) {
  try {
    await expireOverdueReservations();
    const reg = buildDemoRegionFilter(req.query, "b", 1);
    const [summaryRes, dailyRes, categoriesRes] = await Promise.all([
      queryDb(
        `SELECT
           (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = TRUE) AS total_customers,
           (SELECT COUNT(*) FROM users WHERE role = 'CUSTOMER' AND COALESCE(is_demo, FALSE) = TRUE AND is_active = TRUE) AS active_customers,
           (SELECT COUNT(*) FROM businesses b WHERE ${reg.clause}) AS total_businesses,
           (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'PENDING' AND ${reg.clause}) AS pending_approvals,
           (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'APPROVED' AND b.is_suspended = FALSE AND ${reg.clause}) AS approved_businesses,
           (SELECT COUNT(*) FROM businesses b WHERE b.approval_status = 'REJECTED' AND ${reg.clause}) AS rejected_businesses,
           (SELECT COUNT(*) FROM businesses b WHERE b.is_suspended = TRUE AND ${reg.clause}) AS suspended_businesses,
           (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND ${reg.clause}) AS total_listings,
           (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND fl.status = 'ACTIVE' AND fl.pickup_end_at > NOW() AND ${reg.clause}) AS active_listings,
           (SELECT COUNT(*) FROM food_listings fl JOIN businesses b ON b.id = fl.business_id WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND fl.status = 'MODERATED' AND ${reg.clause}) AS moderated_listings,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND ${reg.clause}) AS total_orders,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status IN ('PLACED', 'CONFIRMED', 'READY_FOR_PICKUP') AND ${reg.clause}) AS open_count,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS completed_count,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status IN ('CANCELLED', 'REJECTED') AND ${reg.clause}) AS cancelled_count,
           (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'EXPIRED' AND ${reg.clause}) AS expired_count,
           (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS portions_rescued,
           (SELECT COALESCE(SUM(o.savings_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS total_savings_cents,
           (SELECT COALESCE(SUM(o.subtotal_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND ${reg.clause}) AS completed_revenue_cents`,
        reg.params
      ),
      queryDb(
        `SELECT d::date::text AS day,
                (SELECT COUNT(*) FROM users u WHERE u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = TRUE AND u.created_at >= d AND u.created_at < d + INTERVAL '1 day') AS new_customers,
                (SELECT COUNT(*) FROM businesses b WHERE b.created_at >= d AND b.created_at < d + INTERVAL '1 day' AND ${reg.clause}) AS new_businesses,
                (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.created_at >= d AND o.created_at < d + INTERVAL '1 day' AND ${reg.clause}) AS reservations_count,
                (SELECT COUNT(*) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND o.completed_at >= d AND o.completed_at < d + INTERVAL '1 day' AND ${reg.clause}) AS completed_count,
                (SELECT COALESCE(SUM(o.subtotal_cents), 0) FROM orders o JOIN businesses b ON b.id = o.business_id WHERE COALESCE(o.is_demo, FALSE) = TRUE AND o.status = 'COMPLETED' AND o.completed_at >= d AND o.completed_at < d + INTERVAL '1 day' AND ${reg.clause}) AS revenue_cents
         FROM generate_series((CURRENT_DATE - INTERVAL '13 days')::date, CURRENT_DATE, INTERVAL '1 day') AS d ORDER BY d ASC`,
        reg.params
      ),
      queryDb(
        `SELECT fl.category,
                COUNT(DISTINCT fl.id) AS listing_count,
                COALESCE(SUM(fl.total_quantity), 0) AS portions_total,
                COALESCE((
                  SELECT SUM(oi.quantity)
                  FROM order_items oi
                  JOIN orders o ON o.id = oi.order_id
                  JOIN food_listings fl2 ON fl2.id = oi.listing_id
                  JOIN businesses b2 ON b2.id = fl2.business_id
                  WHERE fl2.category = fl.category AND o.status = 'COMPLETED'
                    AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b2.is_demo, FALSE) = TRUE
                ), 0) AS completed_portions,
                COALESCE((
                  SELECT SUM(oi.line_total_cents)
                  FROM order_items oi
                  JOIN orders o ON o.id = oi.order_id
                  JOIN food_listings fl2 ON fl2.id = oi.listing_id
                  JOIN businesses b2 ON b2.id = fl2.business_id
                  WHERE fl2.category = fl.category AND o.status = 'COMPLETED'
                    AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b2.is_demo, FALSE) = TRUE
                ), 0) AS revenue_cents
         FROM food_listings fl JOIN businesses b ON b.id = fl.business_id
         WHERE COALESCE(fl.is_demo, FALSE) = TRUE AND ${reg.clause}
         GROUP BY fl.category ORDER BY listing_count DESC, fl.category ASC`,
        reg.params
      )
    ]);
    const s = summaryRes.rows[0] || {};
    res.status(200).json({
      summary: {
        totalCustomers: Number(s.total_customers || 0),
        activeCustomers: Number(s.active_customers || 0),
        totalBusinesses: Number(s.total_businesses || 0),
        pendingApprovals: Number(s.pending_approvals || 0),
        approvedBusinesses: Number(s.approved_businesses || 0),
        rejectedBusinesses: Number(s.rejected_businesses || 0),
        suspendedBusinesses: Number(s.suspended_businesses || 0),
        totalListings: Number(s.total_listings || 0),
        activeListings: Number(s.active_listings || 0),
        moderatedListings: Number(s.moderated_listings || 0),
        totalReservations: Number(s.total_orders || 0),
        reservedCount: Number(s.open_count || 0),
        completedCount: Number(s.completed_count || 0),
        cancelledCount: Number(s.cancelled_count || 0),
        expiredCount: Number(s.expired_count || 0),
        portionsRescued: Number(s.portions_rescued || 0),
        totalSavingsCents: Number(s.total_savings_cents || 0),
        completedRevenueCents: Number(s.completed_revenue_cents || 0)
      },
      dailySeries: dailyRes.rows.map((r) => ({
        day: r.day,
        newCustomers: Number(r.new_customers || 0),
        newBusinesses: Number(r.new_businesses || 0),
        reservationsCount: Number(r.reservations_count || 0),
        completedCount: Number(r.completed_count || 0),
        revenueCents: Number(r.revenue_cents || 0)
      })),
      categories: categoriesRes.rows.map((r) => ({
        category: r.category,
        listingCount: Number(r.listing_count || 0),
        portionsTotal: Number(r.portions_total || 0),
        completedPortions: Number(r.completed_portions || 0),
        revenueCents: Number(r.revenue_cents || 0)
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminBusinesses(req, res, next) {
  try {
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const reg = buildDemoRegionFilter(req.query, "b", 1);
    const conditions = [reg.clause];
    const params = [...reg.params];
    if (["PENDING", "APPROVED", "REJECTED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`b.approval_status = $${params.length}`);
    } else if (statusParam === "SUSPENDED") {
      conditions.push("b.is_suspended = TRUE");
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(b.business_name ILIKE $${idx} OR COALESCE(b.display_name, '') ILIKE $${idx} OR b.category ILIKE $${idx} OR b.neighborhood ILIKE $${idx} OR b.city ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(" AND ")}`;
    const countRes = await queryDb(`SELECT COUNT(*) AS total FROM businesses b JOIN users u ON u.id = b.owner_user_id ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT b.*, u.full_name AS owner_name, u.email AS owner_email, u.is_active AS owner_active,
              (SELECT COUNT(*) FROM food_listings fl WHERE fl.business_id = b.id) AS listing_count,
              (SELECT COUNT(*) FROM business_verification_documents d WHERE d.business_id = b.id) AS docs_count
       FROM businesses b JOIN users u ON u.id = b.owner_user_id ${whereClause}
       ORDER BY CASE WHEN b.approval_status = 'PENDING' THEN 0 ELSE 1 END, b.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        ownerUserId: r.owner_user_id,
        ownerName: r.owner_name,
        ownerEmail: r.owner_email,
        ownerActive: r.owner_active,
        businessName: r.business_name,
        displayName: r.display_name,
        category: r.category,
        contactPhone: r.contact_phone,
        fssaiLicenseNumber: r.fssai_license_number,
        streetAddress: r.street_address,
        neighborhood: r.area || r.neighborhood,
        city: r.city,
        state: r.state,
        country: r.country,
        verificationStatus: r.verification_status,
        approvalStatus: r.approval_status,
        rejectionReason: r.rejection_reason,
        reviewedAt: r.reviewed_at,
        isSuspended: r.is_suspended,
        suspensionReason: r.suspension_reason,
        suspendedAt: r.suspended_at,
        listingCount: Number(r.listing_count || 0),
        docsCount: Number(r.docs_count || 0),
        createdAt: r.created_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetAdminBusinessDetail(req, res, next) {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    const bizRes = await queryDb(
      `SELECT b.*, u.full_name AS owner_name, u.email AS owner_email, u.is_active AS owner_active
       FROM businesses b JOIN users u ON u.id = b.owner_user_id WHERE b.id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE LIMIT 1`,
      [businessId]
    );
    if (bizRes.rows.length === 0) throw new ApiError(404, "Demo business not found.", "BUSINESS_NOT_FOUND");
    const row = bizRes.rows[0];
    const [statsRes, listingsRes, docsRes] = await Promise.all([
      queryDb(
        `SELECT
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1) AS total_listings,
           (SELECT COUNT(*) FROM food_listings WHERE business_id = $1 AND status = 'ACTIVE' AND pickup_end_at > NOW()) AS active_listings,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1) AS total_reservations,
           (SELECT COUNT(*) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_pickups,
           (SELECT COALESCE(SUM(subtotal_cents), 0) FROM orders WHERE business_id = $1 AND status = 'COMPLETED') AS completed_revenue_cents`,
        [businessId]
      ),
      queryDb(`SELECT id, title, category, surplus_price_cents, remaining_quantity, total_quantity, status, pickup_end_at FROM food_listings WHERE business_id = $1 ORDER BY created_at DESC LIMIT 10`, [businessId]),
      queryDb(`SELECT id, document_type, document_number, original_filename, mime_type, file_size_bytes, status, review_notes, created_at FROM business_verification_documents WHERE business_id = $1 ORDER BY created_at DESC`, [businessId])
    ]);
    const s = statsRes.rows[0] || {};
    const mappedListings = listingsRes.rows.map((l) => ({
      id: l.id,
      title: l.title,
      category: l.category,
      surplusPriceCents: Number(l.surplus_price_cents),
      remainingQuantity: l.remaining_quantity,
      totalQuantity: l.total_quantity,
      status: l.status,
      pickupEndAt: l.pickup_end_at
    }));
    res.status(200).json({
      business: {
        id: row.id,
        ownerUserId: row.owner_user_id,
        ownerName: row.owner_name,
        ownerEmail: row.owner_email,
        ownerActive: row.owner_active,
        businessName: row.business_name,
        displayName: row.display_name,
        category: row.category,
        description: row.description,
        contactPhone: row.contact_phone,
        fssaiLicenseNumber: row.fssai_license_number,
        streetAddress: row.street_address,
        neighborhood: row.area || row.neighborhood,
        city: row.city,
        state: row.state,
        country: row.country,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
        verificationStatus: row.verification_status,
        approvalStatus: row.approval_status,
        rejectionReason: row.rejection_reason,
        reviewedAt: row.reviewed_at,
        isSuspended: row.is_suspended,
        suspensionReason: row.suspension_reason,
        suspendedAt: row.suspended_at,
        createdAt: row.created_at
      },
      stats: {
        totalListings: Number(s.total_listings || 0),
        activeListings: Number(s.active_listings || 0),
        totalReservations: Number(s.total_reservations || 0),
        completedPickups: Number(s.completed_pickups || 0),
        completedRevenueCents: Number(s.completed_revenue_cents || 0)
      },
      listings: mappedListings,
      recentListings: mappedListings,
      verificationDocuments: docsRes.rows.map((d) => ({
        id: d.id,
        documentType: d.document_type,
        documentNumber: d.document_number,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        status: d.status,
        reviewNotes: d.review_notes,
        createdAt: d.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminBusinessDocuments(req, res, next) {
  try {
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    const docs = await queryDb(
      `SELECT d.id, d.document_type, d.document_number, d.original_filename, d.mime_type, d.file_size_bytes, d.status, d.review_notes, d.reviewed_at, d.expires_at, d.created_at
       FROM business_verification_documents d JOIN businesses b ON b.id = d.business_id
       WHERE d.business_id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE ORDER BY d.created_at DESC`,
      [businessId]
    );
    res.status(200).json({
      items: docs.rows.map((d) => ({
        id: d.id,
        documentType: d.document_type,
        documentNumber: d.document_number,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        status: d.status,
        reviewNotes: d.review_notes,
        reviewedAt: d.reviewed_at,
        expiresAt: d.expires_at,
        createdAt: d.created_at
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoApproveBusiness(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    const updated = await queryDb(
      `UPDATE businesses SET approval_status = 'APPROVED', reviewed_by_admin_id = $1, reviewed_at = NOW(), rejection_reason = NULL
       WHERE id = $2 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, owner_user_id, business_name, approval_status, reviewed_at`,
      [actor.id, businessId]
    );
    if (updated.rows.length === 0) throw new ApiError(404, "Demo business not found.", "BUSINESS_NOT_FOUND");
    const row = updated.rows[0];
    await appendDemoAuditLog({ adminName: actor.fullName, action: "APPROVE_BUSINESS", targetType: "business", targetId: row.id, details: { businessName: row.business_name } });
    await dispatchNotification({
      userId: row.owner_user_id,
      role: "BUSINESS",
      eventType: "BUSINESS_APPROVED",
      title: `${row.business_name} approved in demo`,
      body: "Store approved in demo sandbox.",
      linkPath: "/business/dashboard",
      entityType: "business",
      entityId: row.id,
      dedupKey: `demo_biz_approved_${row.id}_${row.reviewed_at}`,
      preferenceCategory: "approvalUpdates",
      isDemo: true
    });
    res.status(200).json({ business: row });
  } catch (err) {
    next(err);
  }
}
async function demoRejectBusiness(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    const reason = optionalTrimmedString(req.body?.reason, 400);
    if (!reason) throw new ApiError(400, "A rejection reason is required.", "INVALID_REASON");
    const updated = await queryDb(
      `UPDATE businesses SET approval_status = 'REJECTED', reviewed_by_admin_id = $1, reviewed_at = NOW(), rejection_reason = $2
       WHERE id = $3 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, owner_user_id, business_name, approval_status, rejection_reason`,
      [actor.id, reason, businessId]
    );
    if (updated.rows.length === 0) throw new ApiError(404, "Demo business not found.", "BUSINESS_NOT_FOUND");
    const row = updated.rows[0];
    await appendDemoAuditLog({ adminName: actor.fullName, action: "REJECT_BUSINESS", targetType: "business", targetId: row.id, details: { reason } });
    await dispatchNotification({
      userId: row.owner_user_id,
      role: "BUSINESS",
      eventType: "BUSINESS_REJECTED",
      title: `Demo application update for ${row.business_name}`,
      body: reason,
      linkPath: "/business/verification",
      entityType: "business",
      entityId: row.id,
      preferenceCategory: "approvalUpdates",
      isDemo: true
    });
    res.status(200).json({ business: row });
  } catch (err) {
    next(err);
  }
}
async function demoSuspendBusiness(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    const reason = optionalTrimmedString(req.body?.reason, 400) || "Suspended in demo sandbox.";
    const updated = await queryDb(
      `UPDATE businesses SET is_suspended = TRUE, suspended_by_admin_id = $1, suspended_at = NOW(), suspension_reason = $2
       WHERE id = $3 AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, owner_user_id, business_name, is_suspended, suspension_reason`,
      [actor.id, reason, businessId]
    );
    if (updated.rows.length === 0) throw new ApiError(404, "Demo business not found.", "BUSINESS_NOT_FOUND");
    const row = updated.rows[0];
    await appendDemoAuditLog({ adminName: actor.fullName, action: "SUSPEND_BUSINESS", targetType: "business", targetId: row.id, details: { reason } });
    await dispatchNotification({
      userId: row.owner_user_id,
      role: "BUSINESS",
      eventType: "BUSINESS_SUSPENDED",
      title: `${row.business_name} suspended`,
      body: reason,
      linkPath: "/business/profile",
      entityType: "business",
      entityId: row.id,
      preferenceCategory: "approvalUpdates",
      isDemo: true
    });
    res.status(200).json({ business: row });
  } catch (err) {
    next(err);
  }
}
async function demoReinstateBusiness(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const businessId = req.params.id;
    if (!isValidUuid(businessId)) throw new ApiError(400, "Invalid business ID.", "INVALID_ID");
    const updated = await queryDb(
      `UPDATE businesses SET is_suspended = FALSE, suspended_by_admin_id = NULL, suspended_at = NULL, suspension_reason = NULL
       WHERE id = $1 AND approval_status = 'APPROVED' AND COALESCE(is_demo, FALSE) = TRUE
       RETURNING id, owner_user_id, business_name, is_suspended, approval_status`,
      [businessId]
    );
    if (updated.rows.length === 0) throw new ApiError(400, "Only approved demo businesses can be reinstated.", "CANNOT_REINSTATE");
    const row = updated.rows[0];
    await appendDemoAuditLog({ adminName: actor.fullName, action: "REINSTATE_BUSINESS", targetType: "business", targetId: row.id });
    await dispatchNotification({
      userId: row.owner_user_id,
      role: "BUSINESS",
      eventType: "BUSINESS_REINSTATED",
      title: `${row.business_name} reinstated`,
      body: "Suspension lifted in demo sandbox.",
      linkPath: "/business/dashboard",
      entityType: "business",
      entityId: row.id,
      preferenceCategory: "approvalUpdates",
      isDemo: true
    });
    res.status(200).json({ business: row });
  } catch (err) {
    next(err);
  }
}
async function demoStreamAdminVerificationDoc(req, res, next) {
  try {
    const docId = req.params.id;
    if (!isValidUuid(docId)) throw new ApiError(400, "Invalid document ID.", "INVALID_ID");
    const docRes = await queryDb(
      `SELECT d.storage_key, d.original_filename, d.mime_type
       FROM business_verification_documents d JOIN businesses b ON b.id = d.business_id
       WHERE d.id = $1 AND COALESCE(b.is_demo, FALSE) = TRUE LIMIT 1`,
      [docId]
    );
    if (docRes.rows.length === 0) throw new ApiError(404, "Verification document not found.", "DOC_NOT_FOUND");
    const doc = docRes.rows[0];
    await sendStoredPrivateFile(res, {
      storageKey: doc.storage_key,
      mimeType: doc.mime_type,
      originalFilename: doc.original_filename,
      kind: "verification_doc"
    });
  } catch (err) {
    next(err);
  }
}
async function demoReviewAdminVerificationDoc(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const docId = req.params.id;
    if (!isValidUuid(docId)) throw new ApiError(400, "Invalid document ID.", "INVALID_ID");
    const status = typeof req.body?.status === "string" ? req.body.status.trim().toUpperCase() : "";
    const notes = optionalTrimmedString(req.body?.notes || req.body?.reviewNotes, 400);
    if (!["VERIFIED", "REJECTED"].includes(status)) throw new ApiError(400, "Review status must be VERIFIED or REJECTED.", "INVALID_STATUS");
    if (status === "REJECTED" && !notes) throw new ApiError(400, "A reason/note is required when rejecting.", "MISSING_NOTES");
    const reviewInfo = await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE business_verification_documents d SET status = $1, review_notes = $2, reviewed_by_admin_id = $3, reviewed_at = NOW()
         FROM businesses b WHERE d.id = $4 AND b.id = d.business_id AND COALESCE(b.is_demo, FALSE) = TRUE
         RETURNING d.id, d.business_id, d.document_type, d.status`,
        [status, notes, actor.id, docId]
      );
      if (upd.rows.length === 0) throw new ApiError(404, "Demo verification document not found.", "DOC_NOT_FOUND");
      const doc = upd.rows[0];
      const counts = await client.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'VERIFIED') AS verified_cnt, COUNT(*) FILTER (WHERE status = 'REJECTED') AS rejected_cnt
         FROM business_verification_documents WHERE business_id = $1`,
        [doc.business_id]
      );
      const nextBizVerif = Number(counts.rows[0]?.verified_cnt || 0) > 0 ? "VERIFIED" : Number(counts.rows[0]?.rejected_cnt || 0) > 0 ? "REJECTED" : "DOCUMENTS_SUBMITTED";
      const bizRes = await client.query(
        `UPDATE businesses SET verification_status = $1 WHERE id = $2 RETURNING owner_user_id, business_name`,
        [nextBizVerif, doc.business_id]
      );
      return { doc, ownerUserId: bizRes.rows[0]?.owner_user_id, nextBizVerif };
    });
    await appendDemoAuditLog({ adminName: actor.fullName, action: `DOC_${status}`, targetType: "verification_document", targetId: docId });
    if (reviewInfo.ownerUserId) {
      await dispatchNotification({
        userId: reviewInfo.ownerUserId,
        role: "BUSINESS",
        eventType: status === "VERIFIED" ? "DOC_VERIFIED" : "DOC_REJECTED",
        title: status === "VERIFIED" ? "Demo verification document approved" : "Demo verification document requires attention",
        body: status === "VERIFIED" ? `${reviewInfo.doc.document_type.replace(/_/g, " ")} verified.` : `${reviewInfo.doc.document_type.replace(/_/g, " ")} rejected: ${notes}`,
        linkPath: "/business/verification",
        entityType: "business_verification_document",
        entityId: docId,
        dedupKey: `demo_doc_review_${docId}_${status}`,
        preferenceCategory: "approvalUpdates",
        isDemo: true
      });
    }
    res.status(200).json({ document: { id: reviewInfo.doc.id, status: reviewInfo.doc.status, reviewNotes: notes, businessVerificationStatus: reviewInfo.nextBizVerif } });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminCustomers(req, res, next) {
  try {
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["u.role = 'CUSTOMER'", "COALESCE(u.is_demo, FALSE) = TRUE"];
    const params = [];
    if (statusParam === "ACTIVE") conditions.push("u.is_active = TRUE");
    else if (statusParam === "INACTIVE") conditions.push("u.is_active = FALSE");
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(u.full_name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(cp.preferred_neighborhood, '') ILIKE $${idx} OR COALESCE(cp.city, '') ILIKE $${idx})`);
    }
    const whereClause = conditions.join(" AND ");
    const countRes = await queryDb(`SELECT COUNT(*) AS total FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id WHERE ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT u.id, u.full_name, u.email, u.is_active, cp.phone, cp.preferred_neighborhood, cp.city, cp.area, u.created_at,
              (SELECT COUNT(*) FROM orders o WHERE o.customer_user_id = u.id AND COALESCE(o.is_demo, FALSE) = TRUE) AS order_count
       FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id WHERE ${whereClause}
       ORDER BY u.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        fullName: r.full_name,
        email: r.email,
        isActive: r.is_active,
        phone: r.phone,
        preferredNeighborhood: r.area || r.preferred_neighborhood,
        city: r.city,
        reservationCount: Number(r.order_count || 0),
        createdAt: r.created_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoGetAdminCustomerDetail(req, res, next) {
  try {
    const customerId = req.params.id;
    if (!isValidUuid(customerId)) throw new ApiError(400, "Invalid customer ID.", "INVALID_ID");
    const userRes = await queryDb(
      `SELECT u.id, u.full_name, u.email, u.is_active, cp.phone, cp.preferred_neighborhood, cp.city, cp.area, cp.country, u.created_at
       FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = TRUE LIMIT 1`,
      [customerId]
    );
    if (userRes.rows.length === 0) throw new ApiError(404, "Demo customer not found.", "CUSTOMER_NOT_FOUND");
    const row = userRes.rows[0];
    const ordersRes = await queryDb(
      `SELECT o.id, o.order_number, b.business_name, o.subtotal_cents, o.status, o.created_at,
              (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
              COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_user_id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE ORDER BY o.created_at DESC LIMIT 15`,
      [customerId]
    );
    const mappedOrders = ordersRes.rows.map((r) => ({
      id: r.id,
      orderNumber: r.order_number,
      listingTitle: r.item_summary || "Surplus Order",
      businessName: r.business_name,
      quantity: Number(r.total_units || 1),
      totalPriceCents: Number(r.subtotal_cents),
      status: r.status,
      reservedAt: r.created_at
    }));
    res.status(200).json({
      customer: {
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        isActive: row.is_active,
        phone: row.phone,
        preferredNeighborhood: row.area || row.preferred_neighborhood,
        city: row.city,
        country: row.country,
        createdAt: row.created_at
      },
      reservations: mappedOrders,
      recentReservations: mappedOrders
    });
  } catch (err) {
    next(err);
  }
}
async function demoSetUserActiveStatus(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const targetUserId = req.params.id;
    if (!isValidUuid(targetUserId)) throw new ApiError(400, "Invalid user ID.", "INVALID_ID");
    const isActive = Boolean(req.body?.isActive);
    const updated = await queryDb(
      `UPDATE users SET is_active = $1 WHERE id = $2 AND role <> 'ADMIN' AND COALESCE(is_demo, FALSE) = TRUE RETURNING id, is_active, role`,
      [isActive, targetUserId]
    );
    if (updated.rows.length === 0) throw new ApiError(404, "Demo user not found.", "USER_NOT_FOUND");
    await appendDemoAuditLog({ adminName: actor.fullName, action: isActive ? "ACTIVATE_USER" : "DEACTIVATE_USER", targetType: "user", targetId: targetUserId });
    res.status(200).json({ user: updated.rows[0] });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminListings(req, res, next) {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const reg = buildDemoRegionFilter(req.query, "b", 1);
    const conditions = ["COALESCE(fl.is_demo, FALSE) = TRUE", reg.clause];
    const params = [...reg.params];
    if (["ACTIVE", "PAUSED", "SOLD_OUT", "ARCHIVED", "MODERATED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`fl.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(fl.title ILIKE $${idx} OR fl.category ILIKE $${idx} OR b.business_name ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(" AND ")}`;
    const countRes = await queryDb(`SELECT COUNT(*) AS total FROM food_listings fl JOIN businesses b ON b.id = fl.business_id ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT fl.*, b.business_name, b.city, b.area, b.neighborhood
       FROM food_listings fl JOIN businesses b ON b.id = fl.business_id ${whereClause}
       ORDER BY fl.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        category: r.category,
        description: r.description,
        ingredients: r.ingredients,
        allergens: r.allergens,
        handlingNotes: r.handling_notes,
        preparedAt: r.prepared_at,
        useByAt: r.use_by_at,
        businessId: r.business_id,
        businessName: r.business_name,
        city: r.city,
        area: r.area || r.neighborhood,
        originalPriceCents: Number(r.original_price_cents),
        surplusPriceCents: Number(r.surplus_price_cents),
        remainingQuantity: r.remaining_quantity,
        totalQuantity: r.total_quantity,
        status: r.status,
        moderationNote: r.moderation_note,
        pickupStartAt: r.pickup_start_at,
        pickupEndAt: r.pickup_end_at,
        createdAt: r.created_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoModerateListing(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const listingId = req.params.id;
    if (!isValidUuid(listingId)) throw new ApiError(400, "Invalid listing ID.", "INVALID_ID");
    const note = optionalTrimmedString(req.body?.note, 400) || "Removed by demo platform moderation.";
    const updated = await queryDb(
      `UPDATE food_listings SET status = 'MODERATED', moderated_by_admin_id = $1, moderated_at = NOW(), moderation_note = $2
       WHERE id = $3 AND COALESCE(is_demo, FALSE) = TRUE RETURNING id, business_id, title, status, moderation_note`,
      [actor.id, note, listingId]
    );
    if (updated.rows.length === 0) throw new ApiError(404, "Demo listing not found.", "LISTING_NOT_FOUND");
    const row = updated.rows[0];
    await appendDemoAuditLog({ adminName: actor.fullName, action: "MODERATE_LISTING", targetType: "listing", targetId: row.id, details: { note } });
    const ownerRes = await queryDb(`SELECT owner_user_id FROM businesses WHERE id = $1 LIMIT 1`, [row.business_id]);
    if (ownerRes.rows[0]?.owner_user_id) {
      await dispatchNotification({
        userId: ownerRes.rows[0].owner_user_id,
        role: "BUSINESS",
        eventType: "LISTING_MODERATED",
        title: `Listing moderated: ${row.title}`,
        body: note,
        linkPath: "/business/food",
        entityType: "listing",
        entityId: row.id,
        dedupKey: `demo_listing_mod_${row.id}`,
        isDemo: true
      });
    }
    res.status(200).json({ listing: row });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminOrders(req, res, next) {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const reg = buildDemoRegionFilter(req.query, "b", 1);
    const conditions = ["COALESCE(o.is_demo, FALSE) = TRUE", reg.clause];
    const params = [...reg.params];
    if (["PLACED", "CONFIRMED", "READY_FOR_PICKUP", "COMPLETED", "CANCELLED", "REJECTED", "EXPIRED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`o.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(o.order_number ILIKE $${idx} OR b.business_name ILIKE $${idx} OR cu.full_name ILIKE $${idx} OR cu.email ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(" AND ")}`;
    const countRes = await queryDb(`SELECT COUNT(*) AS total FROM orders o JOIN businesses b ON b.id = o.business_id JOIN users cu ON cu.id = o.customer_user_id ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT o.id, o.order_number, b.business_name, b.city, b.area, b.neighborhood, cu.full_name AS customer_name, cu.email AS customer_email,
              o.subtotal_cents, o.status, o.payment_status, o.created_at, o.completed_at,
              (SELECT string_agg(oi.title_snapshot || ' x' || oi.quantity::text, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = o.id) AS item_summary,
              COALESCE((SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id), 1) AS total_units
       FROM orders o JOIN businesses b ON b.id = o.business_id JOIN users cu ON cu.id = o.customer_user_id ${whereClause}
       ORDER BY o.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        orderNumber: r.order_number,
        businessName: r.business_name,
        city: r.city,
        area: r.area || r.neighborhood,
        customerName: r.customer_name,
        customerEmail: r.customer_email,
        listingTitle: r.item_summary || "Surplus Order",
        quantity: Number(r.total_units || 1),
        subtotalCents: Number(r.subtotal_cents),
        status: r.status,
        paymentStatus: r.payment_status,
        createdAt: r.created_at,
        completedAt: r.completed_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoCancelAdminOrder(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const orderId = req.params.id;
    if (!isValidUuid(orderId)) throw new ApiError(400, "Invalid order ID.", "INVALID_ID");
    const reason = optionalTrimmedString(req.body?.reason, 300) || "Cancelled by demo administration.";
    const cancelInfo = await withTransaction(async (client) => {
      const lockRes = await client.query(
        `SELECT o.id, o.order_number, o.customer_user_id, o.status, o.inventory_released_at, b.owner_user_id
         FROM orders o JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1 AND COALESCE(o.is_demo, FALSE) = TRUE AND COALESCE(b.is_demo, FALSE) = TRUE FOR UPDATE OF o`,
        [orderId]
      );
      if (lockRes.rows.length === 0) throw new ApiError(404, "Demo order not found.", "ORDER_NOT_FOUND");
      const ord = lockRes.rows[0];
      if (!["PLACED", "CONFIRMED", "READY_FOR_PICKUP"].includes(ord.status)) throw new ApiError(409, `Cannot cancel order in status ${ord.status}.`, "INVALID_ORDER_STATE");
      await client.query(`UPDATE orders SET status='CANCELLED', cancelled_at=NOW(), rejection_reason=$1, pickup_code_invalidated_at=COALESCE(pickup_code_invalidated_at, NOW()), inventory_released_at=COALESCE(inventory_released_at, NOW()) WHERE id=$2`, [reason, ord.id]);
      if (ord.inventory_released_at === null) {
        const items = await client.query(`SELECT listing_id, variant_id, quantity FROM order_items WHERE order_id = $1`, [ord.id]);
        for (const item of items.rows) await restoreListingAndVariantInventory(client, item.listing_id, item.quantity, item.variant_id);
      }
      await client.query(`INSERT INTO order_status_history (order_id, from_status, to_status, actor_user_id, actor_role, note) VALUES ($1,$2,'CANCELLED',$3,'ADMIN',$4)`, [ord.id, ord.status, actor.id, reason]);
      return ord;
    });
    await appendDemoAuditLog({ adminName: actor.fullName, action: "ADMIN_CANCEL_ORDER", targetType: "order", targetId: cancelInfo.id, details: { reason } });
    await Promise.all([
      dispatchNotification({ userId: cancelInfo.customer_user_id, role: "CUSTOMER", eventType: "ADMIN_ORDER_CANCELLED", title: `Order ${cancelInfo.order_number} cancelled`, body: reason, linkPath: `/customer/orders/${cancelInfo.id}`, entityType: "order", entityId: cancelInfo.id, dedupKey: `demo_admin_cancel_cust_${cancelInfo.id}`, isDemo: true }),
      dispatchNotification({ userId: cancelInfo.owner_user_id, role: "BUSINESS", eventType: "ADMIN_ORDER_CANCELLED", title: `Admin cancelled order ${cancelInfo.order_number}`, body: reason, linkPath: `/business/orders/${cancelInfo.id}`, entityType: "order", entityId: cancelInfo.id, dedupKey: `demo_admin_cancel_biz_${cancelInfo.id}`, isDemo: true })
    ]);
    res.status(200).json({ order: { id: cancelInfo.id, status: "CANCELLED" } });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminCategories(_req, res, next) {
  try {
    const state = await getSandboxState("categories", { categories: [], subcategories: [] });
    const subsMap = /* @__PURE__ */ new Map();
    for (const s of state.subcategories) {
      const arr = subsMap.get(s.categoryId) || [];
      arr.push(s);
      subsMap.set(s.categoryId, arr);
    }
    res.status(200).json({
      items: [...state.categories].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).map((c) => ({ ...c, subcategories: (subsMap.get(c.id) || []).sort((a, b) => a.sortOrder - b.sortOrder) }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoCreateAdminCategory(req, res, next) {
  try {
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    if (!name || name.length < 2) throw new ApiError(400, "Category name must be at least 2 characters.", "INVALID_CATEGORY");
    const created = {
      id: crypto12.randomUUID(),
      name,
      slug: slugify(b.slug ? String(b.slug) : name),
      description: optionalTrimmedString(b.description, 240),
      iconName: optionalTrimmedString(b.iconName, 40) || "parcel",
      sortOrder: Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100,
      isActive: true,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await updateSandboxState("categories", { categories: [], subcategories: [] }, (cur) => ({
      categories: [...cur.categories, created],
      subcategories: cur.subcategories
    }));
    res.status(201).json({ category: { id: created.id, name: created.name, slug: created.slug } });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateAdminCategory(req, res, next) {
  try {
    const id = req.params.id;
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    if (!name || name.length < 2) throw new ApiError(400, "Category name is required.", "INVALID_CATEGORY");
    const nextActive = b.isActive !== false;
    let found = false;
    await updateSandboxState("categories", { categories: [], subcategories: [] }, (cur) => ({
      categories: cur.categories.map((c) => {
        if (c.id !== id) return c;
        found = true;
        return {
          ...c,
          name,
          description: optionalTrimmedString(b.description, 240),
          iconName: optionalTrimmedString(b.iconName, 40) || "parcel",
          sortOrder: Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : c.sortOrder,
          isActive: nextActive
        };
      }),
      subcategories: cur.subcategories
    }));
    if (!found) throw new ApiError(404, "Category not found.", "CATEGORY_NOT_FOUND");
    res.status(200).json({ category: { id, name, is_active: nextActive } });
  } catch (err) {
    next(err);
  }
}
async function demoCreateAdminSubcategory(req, res, next) {
  try {
    const b = req.body || {};
    const categoryId = typeof b.categoryId === "string" ? b.categoryId : "";
    const name = optionalTrimmedString(b.name, 80);
    if (!categoryId || !name || name.length < 2) throw new ApiError(400, "Valid categoryId and subcategory name are required.", "INVALID_INPUT");
    const created = {
      id: crypto12.randomUUID(),
      categoryId,
      name,
      slug: slugify(name),
      sortOrder: Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : 100,
      isActive: true
    };
    await updateSandboxState("categories", { categories: [], subcategories: [] }, (cur) => ({
      categories: cur.categories,
      subcategories: [...cur.subcategories, created]
    }));
    res.status(201).json({ subcategory: { id: created.id, category_id: created.categoryId, name: created.name, slug: created.slug } });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateAdminSubcategory(req, res, next) {
  try {
    const id = req.params.id;
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 80);
    if (!name || name.length < 2) throw new ApiError(400, "Subcategory name is required.", "INVALID_INPUT");
    const nextActive = b.isActive !== false;
    let found = false;
    await updateSandboxState("categories", { categories: [], subcategories: [] }, (cur) => ({
      categories: cur.categories,
      subcategories: cur.subcategories.map((s) => {
        if (s.id !== id) return s;
        found = true;
        return { ...s, name, isActive: nextActive, sortOrder: Number.isInteger(Number(b.sortOrder)) ? Number(b.sortOrder) : s.sortOrder };
      })
    }));
    if (!found) throw new ApiError(404, "Subcategory not found.", "SUBCATEGORY_NOT_FOUND");
    res.status(200).json({ subcategory: { id, name, is_active: nextActive } });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminLocations(req, res, next) {
  try {
    const locs = await getSandboxState("locations", []);
    const levelParam = typeof req.query.level === "string" ? req.query.level.toUpperCase() : "";
    const parentId = optionalTrimmedString(req.query.parentId, 60);
    const byId = new Map(locs.map((l) => [l.id, l.name]));
    const filtered = locs.filter((l) => !["COUNTRY", "STATE", "DISTRICT", "CITY", "AREA"].includes(levelParam) || l.level === levelParam).filter((l) => !parentId || l.parentId === parentId).map((l) => ({ ...l, parentName: l.parentId ? byId.get(l.parentId) || null : null }));
    res.status(200).json({ items: filtered });
  } catch (err) {
    next(err);
  }
}
async function demoCreateAdminLocation(req, res, next) {
  try {
    const b = req.body || {};
    const level = typeof b.level === "string" ? b.level.trim().toUpperCase() : "";
    const parentId = optionalTrimmedString(b.parentId, 60);
    const name = optionalTrimmedString(b.name, 120);
    if (!["COUNTRY", "STATE", "DISTRICT", "CITY", "AREA"].includes(level)) throw new ApiError(400, "Valid location level is required.", "INVALID_LEVEL");
    if (!name || name.length < 2) throw new ApiError(400, "Location name must be at least 2 characters.", "INVALID_NAME");
    if (level !== "COUNTRY" && !parentId) throw new ApiError(400, "Parent location is required.", "INVALID_PARENT");
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) throw new ApiError(400, "Invalid coordinates.", "INVALID_COORDINATES");
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const created = {
      id: crypto12.randomUUID(),
      parentId: parentId || null,
      level,
      name,
      slug: slugify(name),
      postalCode: optionalTrimmedString(b.postalCode, 24),
      latitude,
      longitude,
      isActive: true,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await updateSandboxState("locations", [], (cur) => [...cur, created]);
    res.status(201).json({ location: { id: created.id, level: created.level, name: created.name } });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateAdminLocation(req, res, next) {
  try {
    const id = req.params.id;
    const b = req.body || {};
    const name = optionalTrimmedString(b.name, 120);
    if (!name || name.length < 2) throw new ApiError(400, "Location name is required.", "INVALID_NAME");
    let latitude = null;
    let longitude = null;
    if (b.latitude !== void 0 && b.latitude !== null && b.latitude !== "") {
      if (!isValidCoordinates(b.latitude, b.longitude)) throw new ApiError(400, "Invalid coordinates.", "INVALID_COORDINATES");
      latitude = Number(b.latitude);
      longitude = Number(b.longitude);
    }
    const isActive = b.isActive !== false;
    let found = false;
    await updateSandboxState(
      "locations",
      [],
      (cur) => cur.map((l) => {
        if (l.id !== id) return l;
        found = true;
        return { ...l, name, slug: slugify(name), postalCode: optionalTrimmedString(b.postalCode, 24), latitude, longitude, isActive };
      })
    );
    if (!found) throw new ApiError(404, "Location not found.", "LOCATION_NOT_FOUND");
    res.status(200).json({ location: { id, name, is_active: isActive } });
  } catch (err) {
    next(err);
  }
}
async function demoDeleteAdminLocation(req, res, next) {
  try {
    const id = req.params.id;
    let removed = false;
    await updateSandboxState("locations", [], (cur) => {
      const nextList = cur.filter((l) => l.id !== id);
      removed = nextList.length !== cur.length;
      return nextList;
    });
    if (!removed) throw new ApiError(404, "Location not found.", "LOCATION_NOT_FOUND");
    res.status(200).json({ deleted: true, id });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminCities(_req, res, next) {
  try {
    const cities = await getSandboxState("cities", []);
    const [bizRes, lstRes, ordRes] = await Promise.all([
      queryDb(
        `SELECT LOWER(city) AS city_lower, COUNT(*) AS total_businesses, COUNT(*) FILTER (WHERE approval_status = 'APPROVED' AND is_suspended = FALSE) AS approved_businesses
         FROM businesses WHERE COALESCE(is_demo, FALSE) = TRUE GROUP BY LOWER(city)`
      ),
      queryDb(
        `SELECT LOWER(b.city) AS city_lower, COUNT(*) AS active_listings FROM food_listings fl JOIN businesses b ON b.id = fl.business_id
         WHERE fl.status = 'ACTIVE' AND fl.remaining_quantity > 0 AND fl.pickup_end_at > NOW() AND COALESCE(fl.is_demo, FALSE) = TRUE GROUP BY LOWER(b.city)`
      ),
      queryDb(
        `SELECT LOWER(b.city) AS city_lower, COUNT(*) AS total_orders FROM orders o JOIN businesses b ON b.id = o.business_id
         WHERE COALESCE(o.is_demo, FALSE) = TRUE GROUP BY LOWER(b.city)`
      )
    ]);
    const bizMap = new Map(bizRes.rows.map((r) => [r.city_lower, r]));
    const lstMap = new Map(lstRes.rows.map((r) => [r.city_lower, Number(r.active_listings || 0)]));
    const ordMap = new Map(ordRes.rows.map((r) => [r.city_lower, Number(r.total_orders || 0)]));
    res.status(200).json({
      items: cities.map((c) => {
        const terms = Array.from(/* @__PURE__ */ new Set([c.cityName.toLowerCase(), c.canonicalSlug.toLowerCase(), ...c.aliases.map((a) => a.toLowerCase())]));
        let totalBusinesses = 0, approvedBusinesses = 0, activeListings = 0, totalOrders = 0;
        for (const t of terms) {
          const b = bizMap.get(t);
          if (b) {
            totalBusinesses += Number(b.total_businesses || 0);
            approvedBusinesses += Number(b.approved_businesses || 0);
          }
          activeListings += lstMap.get(t) || 0;
          totalOrders += ordMap.get(t) || 0;
        }
        return { ...c, metrics: { totalBusinesses, approvedBusinesses, activeListings, totalOrders } };
      })
    });
  } catch (err) {
    next(err);
  }
}
async function demoCreateAdminCity(req, res, next) {
  try {
    const b = req.body || {};
    const state = optionalTrimmedString(b.state, 80);
    const cityName = optionalTrimmedString(b.cityName, 120);
    if (!state || !cityName || cityName.length < 2) throw new ApiError(400, "State and city name are required.", "INVALID_CITY");
    const lat = Number(b.latitude);
    const lng = Number(b.longitude);
    if (!isValidCoordinates(lat, lng)) throw new ApiError(400, "Valid latitude and longitude are required.", "INVALID_COORDINATES");
    const rawAliases = Array.isArray(b.aliases) ? b.aliases : typeof b.aliases === "string" ? b.aliases.split(",") : [];
    const created = {
      id: crypto12.randomUUID(),
      country: optionalTrimmedString(b.country, 80) || "India",
      state,
      district: optionalTrimmedString(b.district, 80),
      cityName,
      canonicalSlug: slugify(cityName),
      aliases: Array.from(/* @__PURE__ */ new Set([cityName, ...rawAliases.map((a) => String(a || "").trim()).filter((a) => a.length >= 2)])).slice(0, 10),
      latitude: lat,
      longitude: lng,
      defaultRadiusKm: Number.isInteger(Number(b.defaultRadiusKm)) ? Math.max(1, Math.min(100, Number(b.defaultRadiusKm))) : 15,
      currencyCode: "INR",
      isOperational: Boolean(b.isOperational),
      launchedAt: b.isOperational ? (/* @__PURE__ */ new Date()).toISOString() : null,
      notes: optionalTrimmedString(b.notes, 300)
    };
    await updateSandboxState("cities", [], (cur) => [...cur, created]);
    res.status(201).json({ city: { id: created.id, cityName: created.cityName, isOperational: created.isOperational } });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateAdminCity(req, res, next) {
  try {
    const id = req.params.id;
    const b = req.body || {};
    let updatedCity = null;
    await updateSandboxState(
      "cities",
      [],
      (cur) => cur.map((c2) => {
        if (c2.id !== id) return c2;
        const isOp = typeof b.isOperational === "boolean" ? b.isOperational : c2.isOperational;
        const nextCity = {
          ...c2,
          isOperational: isOp,
          defaultRadiusKm: b.defaultRadiusKm !== void 0 && Number.isInteger(Number(b.defaultRadiusKm)) ? Math.max(1, Math.min(100, Number(b.defaultRadiusKm))) : c2.defaultRadiusKm,
          notes: b.notes !== void 0 ? optionalTrimmedString(b.notes, 300) : c2.notes,
          launchedAt: isOp ? c2.launchedAt || (/* @__PURE__ */ new Date()).toISOString() : c2.launchedAt
        };
        updatedCity = nextCity;
        return nextCity;
      })
    );
    if (!updatedCity) throw new ApiError(404, "City coverage record not found.", "CITY_NOT_FOUND");
    const c = updatedCity;
    res.status(200).json({ city: { id: c.id, cityName: c.cityName, isOperational: c.isOperational, defaultRadiusKm: c.defaultRadiusKm, launchedAt: c.launchedAt } });
  } catch (err) {
    next(err);
  }
}
async function demoAddAdminCityArea(req, res, next) {
  try {
    const cityId = req.params.id;
    const b = req.body || {};
    const areaName = optionalTrimmedString(b.name, 120);
    if (!areaName || areaName.length < 2) throw new ApiError(400, "Area name must be at least 2 characters.", "INVALID_AREA_NAME");
    const cities = await getSandboxState("cities", []);
    const cityRow = cities.find((c) => c.id === cityId);
    if (!cityRow) throw new ApiError(404, "City not found.", "CITY_NOT_FOUND");
    let geoCityId = null;
    await updateSandboxState("locations", [], (locs) => {
      const nextLocs = [...locs];
      let cityLoc = nextLocs.find((l) => l.level === "CITY" && l.slug === cityRow.canonicalSlug);
      if (!cityLoc) {
        cityLoc = { id: crypto12.randomUUID(), parentId: null, level: "CITY", name: cityRow.cityName, slug: cityRow.canonicalSlug, postalCode: null, latitude: cityRow.latitude, longitude: cityRow.longitude, isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString() };
        nextLocs.push(cityLoc);
      }
      geoCityId = cityLoc.id;
      return nextLocs;
    });
    const newArea = {
      id: crypto12.randomUUID(),
      parentId: geoCityId,
      level: "AREA",
      name: areaName,
      slug: slugify(areaName),
      postalCode: optionalTrimmedString(b.postalCode, 24),
      latitude: isValidCoordinates(b.latitude, b.longitude) ? Number(b.latitude) : null,
      longitude: isValidCoordinates(b.latitude, b.longitude) ? Number(b.longitude) : null,
      isActive: true,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await updateSandboxState("locations", [], (locs) => [...locs, newArea]);
    res.status(201).json({ area: { id: newArea.id, name: newArea.name, slug: newArea.slug, postal_code: newArea.postalCode } });
  } catch (err) {
    next(err);
  }
}
async function demoDeleteAdminCityArea(req, res, next) {
  try {
    const areaId = req.params.id;
    let removed = false;
    await updateSandboxState("locations", [], (locs) => {
      const next2 = locs.filter((l) => !(l.id === areaId && l.level === "AREA"));
      removed = next2.length !== locs.length;
      return next2;
    });
    if (!removed) throw new ApiError(404, "Area not found.", "AREA_NOT_FOUND");
    res.status(200).json({ deleted: true, id: areaId });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminDirectoryEntries(req, res, next) {
  try {
    const entries = await getSandboxState("directory", []);
    const city = optionalTrimmedString(req.query.city, 120);
    const status = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const locStatus = typeof req.query.locationStatus === "string" ? req.query.locationStatus.toUpperCase() : "ALL";
    const items = entries.filter((e) => {
      if (city && city !== "All" && e.city.toLowerCase() !== city.toLowerCase()) return false;
      if (status && status !== "ALL" && e.directoryStatus !== status) return false;
      if (locStatus && locStatus !== "ALL" && e.locationVerificationStatus !== locStatus) return false;
      return true;
    });
    res.status(200).json({ items });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateAdminDirectoryEntry(req, res, next) {
  try {
    const id = req.params.id;
    const b = req.body || {};
    let updated = null;
    await updateSandboxState(
      "directory",
      [],
      (entries) => entries.map((e) => {
        if (e.id !== id) return e;
        const nextEntry = {
          ...e,
          directoryStatus: typeof b.directoryStatus === "string" ? b.directoryStatus : e.directoryStatus,
          locationVerificationStatus: typeof b.locationVerificationStatus === "string" ? b.locationVerificationStatus : e.locationVerificationStatus,
          streetAddress: optionalTrimmedString(b.streetAddress || b.addressLine, 280) || e.streetAddress,
          area: optionalTrimmedString(b.area, 120) || e.area,
          sourceEvidenceNote: b.sourceEvidenceNote !== void 0 ? optionalTrimmedString(b.sourceEvidenceNote, 1e3) : e.sourceEvidenceNote,
          displayPhonePublic: b.displayPhonePublic !== void 0 ? optionalTrimmedString(b.displayPhonePublic, 40) : e.displayPhonePublic,
          latitude: isValidCoordinates(b.latitude, b.longitude) ? Number(Number(b.latitude).toFixed(6)) : e.latitude,
          longitude: isValidCoordinates(b.latitude, b.longitude) ? Number(Number(b.longitude).toFixed(6)) : e.longitude,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        updated = nextEntry;
        return nextEntry;
      })
    );
    if (!updated) throw new ApiError(404, "Directory entry not found.", "NOT_FOUND");
    const r = updated;
    res.status(200).json({
      entry: {
        id: r.id,
        businessName: r.businessName,
        directoryStatus: r.directoryStatus,
        locationVerificationStatus: r.locationVerificationStatus,
        latitude: r.latitude,
        longitude: r.longitude,
        placeId: r.placeId,
        formattedAddress: r.formattedAddress,
        sourceEvidenceNote: r.sourceEvidenceNote
      }
    });
  } catch (err) {
    next(err);
  }
}
async function demoRegeocodeAdminDirectoryEntry(req, res, next) {
  try {
    const id = req.params.id;
    const entries = await getSandboxState("directory", []);
    const row = entries.find((e) => e.id === id);
    if (!row) throw new ApiError(404, "Directory entry not found.", "NOT_FOUND");
    const queryStr = optionalTrimmedString(req.body?.addressQuery, 300) || `${row.businessName}, ${row.streetAddress}, ${row.area}, ${row.city}, ${row.state} ${row.postalCode || ""}, India`;
    const geoResults = await forwardGeocodeAddress(queryStr, "IN");
    const geo = Array.isArray(geoResults) ? geoResults.find((g) => g.latitude !== null && g.longitude !== null) || geoResults[0] : null;
    if (!geo || geo.latitude === null || geo.longitude === null) throw new ApiError(422, "No geocoding match found.", "GEOCODE_NO_MATCH");
    const nextLocStatus = row.locationVerificationStatus === "NEEDS_REVIEW" ? "NEEDS_REVIEW" : "ADDRESS_GEOCODED";
    await updateSandboxState(
      "directory",
      [],
      (cur) => cur.map((e) => e.id === id ? { ...e, latitude: geo.latitude, longitude: geo.longitude, formattedAddress: geo.formattedAddress, placeId: geo.placeId, locationVerificationStatus: nextLocStatus, geocodeSource: "GOOGLE_GEOCODING_V4" } : e)
    );
    res.status(200).json({ entry: { id, latitude: geo.latitude, longitude: geo.longitude, formattedAddress: geo.formattedAddress, placeId: geo.placeId, locationVerificationStatus: nextLocStatus, geocodeSource: "GOOGLE_GEOCODING_V4" } });
  } catch (err) {
    next(err);
  }
}
async function demoAdminResetDemoData(_req, res, next) {
  try {
    const result = await resetDemoEnvironment();
    res.status(200).json({ reset: true, ...result });
  } catch (err) {
    next(err);
  }
}
async function demoGetAdminPointsOverview(req, res, next) {
  try {
    const q = optionalTrimmedString(req.query.q, 80);
    const [config, auditLogs, ledgerRes, customersRes] = await Promise.all([
      getSandboxState("points_config", DEFAULT_POINTS_CFG),
      getSandboxState("audit_logs", []),
      queryDb(
        `SELECT pl.id, pl.user_id, u.full_name AS user_name, u.email AS user_email, pl.delta, pl.event_type, pl.order_id, pl.note, pl.created_at
         FROM points_ledger pl JOIN users u ON u.id = pl.user_id
         WHERE COALESCE(u.is_demo, FALSE) = TRUE AND COALESCE(pl.is_demo, FALSE) = TRUE
         ORDER BY pl.created_at DESC LIMIT 30`
      ),
      queryDb(
        `SELECT u.id, u.full_name, u.email,
                COALESCE((SELECT SUM(pl.delta) FROM points_ledger pl WHERE pl.user_id = u.id AND COALESCE(pl.is_demo, FALSE) = TRUE), 0) AS balance,
                (SELECT COUNT(*) FROM orders o WHERE o.customer_user_id = u.id AND o.status = 'COMPLETED' AND COALESCE(o.is_demo, FALSE) = TRUE) AS completed_orders
         FROM users u
         WHERE u.role = 'CUSTOMER' AND COALESCE(u.is_demo, FALSE) = TRUE
           AND ($1::text IS NULL OR u.full_name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%')
         ORDER BY balance DESC, u.created_at DESC LIMIT 15`,
        [q]
      )
    ]);
    res.status(200).json({
      config,
      recentLedger: ledgerRes.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userName: r.user_name,
        userEmail: r.user_email,
        delta: Number(r.delta),
        eventType: r.event_type,
        orderId: r.order_id,
        note: r.note,
        createdAt: r.created_at
      })),
      auditLogs,
      customers: customersRes.rows.map((c) => ({
        id: c.id,
        fullName: c.full_name,
        email: c.email,
        pointsBalance: Number(c.balance || 0),
        completedOrders: Number(c.completed_orders || 0)
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoUpdateAdminPointsConfig(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const b = req.body || {};
    const pointsPerCompletedOrder = Number(b.pointsPerCompletedOrder);
    const pointsPer100Inr = Number(b.pointsPer100Inr);
    const referralBonusPoints = Number(b.referralBonusPoints);
    const minOrderCentsForPoints = Number(b.minOrderCentsForPoints);
    if (!Number.isInteger(pointsPerCompletedOrder) || pointsPerCompletedOrder < 0 || pointsPerCompletedOrder > 500 || !Number.isInteger(pointsPer100Inr) || pointsPer100Inr < 0 || pointsPer100Inr > 500 || !Number.isInteger(referralBonusPoints) || referralBonusPoints < 0 || referralBonusPoints > 1e3 || !Number.isInteger(minOrderCentsForPoints) || minOrderCentsForPoints < 0 || minOrderCentsForPoints > 5e5) {
      throw new ApiError(400, "All points configuration parameters must be valid non-negative integers.", "INVALID_POINTS_CONFIG");
    }
    const updated = {
      id: "demo-points-cfg",
      pointsPerCompletedOrder,
      pointsPer100Inr,
      referralBonusPoints,
      minOrderCentsForPoints,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await updateSandboxState("points_config", DEFAULT_POINTS_CFG, () => updated);
    await appendDemoAuditLog({ adminName: actor.fullName, action: "UPDATE_POINTS_CONFIG", targetType: "points_config", targetId: updated.id, details: updated });
    res.status(200).json({ config: updated });
  } catch (err) {
    next(err);
  }
}
async function demoAdjustAdminCustomerPoints(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const targetUserId = typeof req.body?.userId === "string" ? req.body.userId.trim() : "";
    const delta = Number(req.body?.delta);
    const note = optionalTrimmedString(req.body?.note || req.body?.reason, 240);
    if (!isValidUuid(targetUserId)) throw new ApiError(400, "Valid customer user ID is required.", "INVALID_USER_ID");
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 5e4) throw new ApiError(400, "Points delta must be non-zero integer (-50000 to 50000).", "INVALID_POINTS_DELTA");
    if (!note || note.length < 4) throw new ApiError(400, "Audit note of at least 4 characters is required.", "MISSING_AUDIT_NOTE");
    const adjustment = await withTransaction(async (client) => {
      const userRes = await client.query(
        `SELECT id, full_name FROM users WHERE id = $1 AND COALESCE(is_demo, FALSE) = TRUE LIMIT 1`,
        [targetUserId]
      );
      if (userRes.rows.length === 0) throw new ApiError(404, "Demo user not found.", "USER_NOT_FOUND");
      const balRes = await client.query(
        `SELECT COALESCE(SUM(delta), 0) AS balance FROM points_ledger WHERE user_id = $1 AND COALESCE(is_demo, FALSE) = TRUE`,
        [targetUserId]
      );
      const currentBalance = Number(balRes.rows[0]?.balance || 0);
      if (currentBalance + delta < 0) throw new ApiError(409, `Adjustment would drop balance below zero (current: ${currentBalance} pts).`, "NEGATIVE_BALANCE_DISALLOWED");
      const ledgerIns = await client.query(
        `INSERT INTO points_ledger (user_id, delta, event_type, note, created_by_admin_id, is_demo) VALUES ($1,$2,'ADMIN_ADJUSTMENT',$3,$4,TRUE) RETURNING id, created_at`,
        [targetUserId, delta, note, actor.id]
      );
      return {
        ledgerEntryId: ledgerIns.rows[0].id,
        userId: targetUserId,
        userName: userRes.rows[0].full_name,
        delta,
        newBalance: currentBalance + delta,
        note,
        createdAt: ledgerIns.rows[0].created_at
      };
    });
    await appendDemoAuditLog({ adminName: actor.fullName, action: "ADJUST_USER_POINTS", targetType: "user", targetId: targetUserId, details: { delta, newBalance: adjustment.newBalance, note } });
    await dispatchNotification({
      userId: targetUserId,
      role: "CUSTOMER",
      eventType: "POINTS_ADJUSTED",
      title: delta > 0 ? `+${delta} TAVLO Points credited` : `${delta} TAVLO Points adjusted`,
      body: `${note} (Current demo balance: ${adjustment.newBalance} pts)`,
      linkPath: "/customer/points",
      entityType: "points_ledger",
      entityId: adjustment.ledgerEntryId,
      dedupKey: `demo_pts_adj_${adjustment.ledgerEntryId}`,
      preferenceCategory: "orderUpdates",
      isDemo: true
    });
    res.status(201).json({ adjustment });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminWaitlistRequests(_req, res, next) {
  try {
    const entries = await getSandboxState("waitlist", []);
    const grouped = /* @__PURE__ */ new Map();
    for (const w of entries) {
      const k = w.cityName.toLowerCase();
      const prev = grouped.get(k);
      if (!prev) grouped.set(k, { cityName: w.cityName, stateName: w.stateName, requestCount: 1, latestAt: w.createdAt });
      else {
        prev.requestCount += 1;
        if (w.createdAt > prev.latestAt) prev.latestAt = w.createdAt;
      }
    }
    res.status(200).json({
      summary: Array.from(grouped.values()).sort((a, b) => b.requestCount - a.requestCount),
      requests: entries.slice(0, 40)
    });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminAnnouncements(_req, res, next) {
  try {
    const rowsRes = await queryDb(
      `SELECT pa.*, u.full_name AS author_name FROM platform_announcements pa JOIN users u ON u.id = pa.created_by_admin_id
       WHERE COALESCE(pa.is_demo, FALSE) = TRUE ORDER BY pa.created_at DESC LIMIT 30`
    );
    res.status(200).json({
      items: rowsRes.rows.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        targetRole: a.target_role,
        targetCountry: a.target_country,
        targetState: a.target_state,
        targetCity: a.target_city,
        targetArea: a.target_area,
        expiresAt: a.expires_at,
        createdAt: a.created_at,
        authorName: a.author_name
      }))
    });
  } catch (err) {
    next(err);
  }
}
async function demoCreateAdminAnnouncement(req, res, next) {
  try {
    const actor = resolveDemoRequestUser(req);
    const b = req.body || {};
    const title = optionalTrimmedString(b.title, 160);
    const bodyText = optionalTrimmedString(b.body, 800);
    const targetRole = typeof b.targetRole === "string" && ["ALL", "CUSTOMER", "BUSINESS"].includes(b.targetRole.toUpperCase()) ? b.targetRole.toUpperCase() : "ALL";
    if (!isNonEmptyString(title, 160) || title.length < 2 || !isNonEmptyString(bodyText, 800)) {
      throw new ApiError(400, "Announcement title and message are required.", "INVALID_ANNOUNCEMENT");
    }
    const targetCountry = optionalTrimmedString(b.targetCountry, 80);
    const targetState = optionalTrimmedString(b.targetState, 80);
    const targetCity = optionalTrimmedString(b.targetCity, 120);
    const targetArea = optionalTrimmedString(b.targetArea, 120);
    const ins = await queryDb(
      `INSERT INTO platform_announcements (created_by_admin_id, title, body, target_role, target_country, target_state, target_city, target_area, is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE) RETURNING id, created_at`,
      [actor.id, title, bodyText, targetRole, targetCountry, targetState, targetCity, targetArea]
    );
    const announcementId = ins.rows[0].id;
    const recipients = await queryDb(
      `SELECT DISTINCT u.id, u.role FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id LEFT JOIN businesses b ON b.owner_user_id = u.id
       WHERE u.is_active = TRUE AND COALESCE(u.is_demo, FALSE) = TRUE AND u.role IN ('CUSTOMER', 'BUSINESS')
         AND ($1 = 'ALL' OR u.role = $1)
         AND ($2::text IS NULL OR LOWER(COALESCE(cp.country, b.country, '')) = LOWER($2))
         AND ($3::text IS NULL OR LOWER(COALESCE(cp.state, b.state, '')) = LOWER($3))
         AND ($4::text IS NULL OR LOWER(COALESCE(cp.city, b.city, '')) = LOWER($4))
         AND ($5::text IS NULL OR LOWER(COALESCE(cp.area, cp.preferred_neighborhood, b.area, b.neighborhood, '')) = LOWER($5))
       LIMIT 100`,
      [targetRole, targetCountry, targetState, targetCity, targetArea]
    );
    await Promise.all(
      recipients.rows.map(
        (u) => dispatchNotification({
          userId: u.id,
          role: u.role,
          eventType: "PLATFORM_ANNOUNCEMENT",
          title,
          body: bodyText,
          linkPath: u.role === "BUSINESS" ? "/business/dashboard" : "/customer/dashboard",
          entityType: "announcement",
          entityId: announcementId,
          dedupKey: `demo_announce_${announcementId}`,
          preferenceCategory: "announcements",
          isDemo: true
        })
      )
    );
    res.status(201).json({ announcement: { id: announcementId, title, body: bodyText, targetRole, recipientCount: recipients.rows.length, createdAt: ins.rows[0].created_at } });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminReservations(req, res, next) {
  try {
    await expireOverdueReservations();
    const statusParam = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["COALESCE(r.is_demo, FALSE) = TRUE", "COALESCE(b.is_demo, FALSE) = TRUE"];
    const params = [];
    if (["RESERVED", "COMPLETED", "CANCELLED", "EXPIRED"].includes(statusParam)) {
      params.push(statusParam);
      conditions.push(`r.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(r.id::text ILIKE $${idx} OR fl.title ILIKE $${idx} OR b.business_name ILIKE $${idx} OR u.full_name ILIKE $${idx} OR u.email ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(" AND ")}`;
    const countRes = await queryDb(`SELECT COUNT(*) AS total FROM reservations r JOIN food_listings fl ON fl.id = r.listing_id JOIN businesses b ON b.id = r.business_id JOIN users u ON u.id = r.customer_user_id ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT r.id, fl.title AS listing_title, b.business_name, u.full_name AS customer_name, u.email AS customer_email,
              r.quantity, r.total_price_cents, r.status, r.reserved_at, r.completed_at
       FROM reservations r JOIN food_listings fl ON fl.id = r.listing_id JOIN businesses b ON b.id = r.business_id JOIN users u ON u.id = r.customer_user_id
       ${whereClause} ORDER BY r.reserved_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        listingTitle: r.listing_title,
        businessName: r.business_name,
        customerName: r.customer_name,
        customerEmail: r.customer_email,
        quantity: r.quantity,
        totalPriceCents: Number(r.total_price_cents),
        status: r.status,
        reservedAt: r.reserved_at,
        completedAt: r.completed_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}
async function demoListAdminPickupLogs(req, res, next) {
  try {
    const outcomeParam = typeof req.query.outcome === "string" ? req.query.outcome.toUpperCase() : "ALL";
    const search = optionalTrimmedString(req.query.q, 120);
    const page = parsePositiveInt(req.query.page, 1, 1e3);
    const limit = parsePositiveInt(req.query.limit, 25, 50);
    const offset = (page - 1) * limit;
    const conditions = ["COALESCE(b.is_demo, FALSE) = TRUE", "COALESCE(pvl.is_demo, FALSE) = TRUE"];
    const params = [];
    if (["VERIFIED", "INVALID_CODE", "ALREADY_USED", "EXPIRED", "CANCELLED"].includes(outcomeParam)) {
      params.push(outcomeParam);
      conditions.push(`pvl.outcome = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      conditions.push(`(b.business_name ILIKE $${idx} OR au.email ILIKE $${idx} OR COALESCE(fl.title, '') ILIKE $${idx} OR COALESCE(o.order_number, pvl.reservation_id::text, '') ILIKE $${idx})`);
    }
    const whereClause = `WHERE ${conditions.join(" AND ")}`;
    const countRes = await queryDb(
      `SELECT COUNT(*) AS total FROM pickup_verification_logs pvl JOIN businesses b ON b.id = pvl.business_id JOIN users au ON au.id = pvl.attempted_by_user_id
       LEFT JOIN reservations r ON r.id = pvl.reservation_id LEFT JOIN food_listings fl ON fl.id = r.listing_id LEFT JOIN orders o ON o.id = pvl.order_id ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const rowsRes = await queryDb(
      `SELECT pvl.id, b.business_name, au.email AS actor_email, pvl.reservation_id, pvl.order_id, o.order_number,
              COALESCE(fl.title, (SELECT string_agg(oi.title_snapshot, ', ' ORDER BY oi.created_at) FROM order_items oi WHERE oi.order_id = pvl.order_id)) AS listing_title,
              pvl.outcome, pvl.created_at
       FROM pickup_verification_logs pvl JOIN businesses b ON b.id = pvl.business_id JOIN users au ON au.id = pvl.attempted_by_user_id
       LEFT JOIN reservations r ON r.id = pvl.reservation_id LEFT JOIN food_listings fl ON fl.id = r.listing_id LEFT JOIN orders o ON o.id = pvl.order_id
       ${whereClause} ORDER BY pvl.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.status(200).json({
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        businessName: r.business_name,
        actorEmail: r.actor_email,
        reservationId: r.reservation_id,
        orderId: r.order_id,
        orderNumber: r.order_number,
        listingTitle: r.listing_title,
        outcome: r.outcome,
        createdAt: r.created_at
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    next(err);
  }
}

// server/controllers/demoParityController.ts
var demoProxyRouter = Router12();
demoProxyRouter.use(attachDemoActor);
demoProxyRouter.get("/public/impact", demoPublicImpact);
demoProxyRouter.get("/listings", demoListFood);
demoProxyRouter.get("/listings/suggestions", demoSearchSuggestions);
demoProxyRouter.get("/listings/:id", demoFoodDetail);
demoProxyRouter.get("/geo/coverage", demoGeoCoverage);
demoProxyRouter.get("/geo/check-city", demoGeoCheckCity);
demoProxyRouter.post("/geo/waitlist", demoGeoWaitlist);
demoProxyRouter.get("/geo/hierarchy", demoGeoHierarchy);
demoProxyRouter.get("/geo/categories", demoGeoCategories);
demoProxyRouter.get("/geo/directory", demoGeoDirectory);
demoProxyRouter.get("/geo/catalogue", demoGeoCatalogue);
demoProxyRouter.get("/geo/stores", demoGeoNearbyStores);
demoProxyRouter.get("/geo/stores/:id", demoGeoStoreDetail);
demoProxyRouter.get("/geo/nearby-stores", demoGeoNearbyStores);
demoProxyRouter.post("/geo/geocode", demoGeoGeocode);
demoProxyRouter.post("/geo/reverse", demoGeoReverse);
demoProxyRouter.get("/notifications", demoListNotifications);
demoProxyRouter.get("/notifications/unread-count", demoUnreadNotificationCount);
demoProxyRouter.get("/notifications/preferences", demoGetNotificationPrefs);
demoProxyRouter.put("/notifications/preferences", demoUpdateNotificationPrefs);
demoProxyRouter.post("/notifications/read-all", demoMarkAllNotificationsRead);
demoProxyRouter.patch("/notifications/:id/read", demoMarkNotificationRead);
demoProxyRouter.patch("/notifications/:id/archive", demoArchiveNotification);
demoProxyRouter.delete("/notifications/:id", demoDeleteNotification);
demoProxyRouter.get("/support/tickets", demoListSupportTickets);
demoProxyRouter.post("/support/tickets", demoCreateSupportTicket);
demoProxyRouter.get("/support/tickets/:id", demoGetSupportTicketDetail);
demoProxyRouter.post("/support/tickets/:id/messages", demoReplySupportTicket);
demoProxyRouter.patch("/support/tickets/:id", requireDemoRole(USER_ROLES.ADMIN), demoUpdateSupportTicketStatus);
demoProxyRouter.get("/support/attachments/:id/file", demoStreamSupportAttachment);
var custGuard = requireDemoRole(USER_ROLES.CUSTOMER);
demoProxyRouter.get("/customer/dashboard", custGuard, demoCustomerDashboard);
demoProxyRouter.get("/customer/profile", custGuard, demoGetCustomerProfile);
demoProxyRouter.put("/customer/profile", custGuard, demoUpdateCustomerProfile);
demoProxyRouter.get("/customer/points", custGuard, demoGetCustomerPoints);
demoProxyRouter.post("/customer/points/referral", custGuard, demoApplyCustomerReferral);
demoProxyRouter.get("/customer/followed-businesses", custGuard, demoListFollowedBusinesses);
demoProxyRouter.post("/customer/followed-businesses/:businessId", custGuard, demoFollowBusiness);
demoProxyRouter.delete("/customer/followed-businesses/:businessId", custGuard, demoUnfollowBusiness);
demoProxyRouter.get("/customer/recently-viewed", custGuard, demoListRecentlyViewed);
demoProxyRouter.post("/customer/recently-viewed/:listingId", custGuard, demoRecordRecentlyViewed);
demoProxyRouter.get("/customer/reservations", custGuard, demoListReservations);
demoProxyRouter.get("/customer/orders", custGuard, demoListCustomerOrders);
demoProxyRouter.get("/customer/orders/:id", custGuard, demoGetCustomerOrderDetail);
demoProxyRouter.post("/customer/orders/:id/cancel", custGuard, demoCancelCustomerOrder);
demoProxyRouter.post("/customer/orders/:id/reorder", custGuard, demoReorderCustomerOrder);
demoProxyRouter.get("/customer/saved", custGuard, demoListSavedListings);
demoProxyRouter.post("/customer/saved/:listingId", custGuard, demoSaveListing);
demoProxyRouter.delete("/customer/saved/:listingId", custGuard, demoUnsaveListing);
demoProxyRouter.get("/cart", custGuard, demoGetCart);
demoProxyRouter.post("/cart/items", custGuard, demoAddCartItem);
demoProxyRouter.patch("/cart/items/:id", custGuard, demoUpdateCartItem);
demoProxyRouter.delete("/cart/items/:id", custGuard, demoRemoveCartItem);
demoProxyRouter.delete("/cart", custGuard, demoClearCart);
demoProxyRouter.post("/checkout", custGuard, demoCheckoutCart);
demoProxyRouter.get("/orders", custGuard, demoListCustomerOrders);
demoProxyRouter.get("/orders/:id", custGuard, demoGetCustomerOrderDetail);
demoProxyRouter.post("/orders/:id/cancel", custGuard, demoCancelCustomerOrder);
demoProxyRouter.post("/orders/:id/reorder", custGuard, demoReorderCustomerOrder);
demoProxyRouter.get("/reservations", custGuard, demoListReservations);
demoProxyRouter.post("/reservations", custGuard, demoCreateReservation);
demoProxyRouter.get(
  "/reservations/:id",
  requireDemoRole(USER_ROLES.CUSTOMER, USER_ROLES.BUSINESS, USER_ROLES.ADMIN),
  demoGetReservationDetail
);
demoProxyRouter.post("/reservations/:id/cancel", custGuard, demoCancelReservation);
var bizGuard = requireDemoRole(USER_ROLES.BUSINESS);
demoProxyRouter.get("/business/dashboard", bizGuard, demoBusinessOverview);
demoProxyRouter.get("/business/overview", bizGuard, demoBusinessOverview);
demoProxyRouter.get("/business/analytics", bizGuard, demoBusinessAnalytics);
demoProxyRouter.get("/business/profile", bizGuard, demoGetBusinessProfile);
demoProxyRouter.put("/business/profile", bizGuard, demoUpdateBusinessProfile);
demoProxyRouter.post("/business/profile/confirm-pin", bizGuard, demoConfirmBusinessPickupPin);
demoProxyRouter.get("/business/branches", bizGuard, demoListBusinessBranches);
demoProxyRouter.post("/business/branches", bizGuard, demoCreateBusinessBranch);
demoProxyRouter.put("/business/branches/:id", bizGuard, demoUpdateBusinessBranch);
demoProxyRouter.delete("/business/branches/:id", bizGuard, demoDeleteBusinessBranch);
demoProxyRouter.get("/business/verification-docs", bizGuard, demoListBusinessVerificationDocs);
demoProxyRouter.post("/business/verification-docs", bizGuard, demoUploadBusinessVerificationDoc);
demoProxyRouter.get("/business/verification-docs/:id/file", bizGuard, demoStreamBusinessVerificationDoc);
demoProxyRouter.delete("/business/verification-docs/:id", bizGuard, demoDeleteBusinessVerificationDoc);
demoProxyRouter.get("/business/listings", bizGuard, demoListBusinessListings);
demoProxyRouter.get("/business/listings/export.csv", bizGuard, demoExportBusinessListingsCsv);
demoProxyRouter.post("/business/listings/import/validate", bizGuard, demoValidateBusinessListingsImport);
demoProxyRouter.post("/business/listings/import/commit", bizGuard, demoCommitBusinessListingsImport);
demoProxyRouter.get("/business/listings/:id", bizGuard, demoGetBusinessListingDetail);
demoProxyRouter.post("/business/listings", bizGuard, demoCreateBusinessListing);
demoProxyRouter.put("/business/listings/:id", bizGuard, demoUpdateBusinessListing);
demoProxyRouter.patch("/business/listings/:id/archive", bizGuard, demoArchiveBusinessListing);
demoProxyRouter.patch("/business/listings/:id/pause", bizGuard, demoPauseBusinessListing);
demoProxyRouter.patch("/business/listings/:id/unpause", bizGuard, demoUnpauseBusinessListing);
demoProxyRouter.patch("/business/listings/:id/stock", bizGuard, demoAdjustBusinessListingStock);
demoProxyRouter.post("/business/listings/:id/duplicate", bizGuard, demoDuplicateBusinessListing);
demoProxyRouter.post("/business/uploads", bizGuard, demoUploadBusinessFoodImage);
demoProxyRouter.get("/business/orders", bizGuard, demoListBusinessOrders);
demoProxyRouter.get("/business/orders/:id", bizGuard, demoGetBusinessOrderDetail);
demoProxyRouter.patch("/business/orders/:id/confirm", bizGuard, demoConfirmBusinessOrder);
demoProxyRouter.patch("/business/orders/:id/ready", bizGuard, demoReadyBusinessOrder);
demoProxyRouter.patch("/business/orders/:id/reject", bizGuard, demoRejectBusinessOrder);
demoProxyRouter.get("/business/reservations", bizGuard, demoListBusinessReservations);
demoProxyRouter.post("/business/pickup/verify", bizGuard, demoVerifyPickupCode);
demoProxyRouter.get("/business/pickup-logs", bizGuard, demoListBusinessPickupLogs);
var adminGuard = requireDemoRole(USER_ROLES.ADMIN);
demoProxyRouter.get("/admin/dashboard", adminGuard, demoAdminOverview);
demoProxyRouter.get("/admin/overview", adminGuard, demoAdminOverview);
demoProxyRouter.get("/admin/analytics", adminGuard, demoAdminAnalytics);
demoProxyRouter.get("/admin/businesses", adminGuard, demoListAdminBusinesses);
demoProxyRouter.get("/admin/businesses/:id", adminGuard, demoGetAdminBusinessDetail);
demoProxyRouter.get("/admin/businesses/:id/documents", adminGuard, demoListAdminBusinessDocuments);
demoProxyRouter.patch("/admin/businesses/:id/approve", adminGuard, demoApproveBusiness);
demoProxyRouter.patch("/admin/businesses/:id/reject", adminGuard, demoRejectBusiness);
demoProxyRouter.patch("/admin/businesses/:id/suspend", adminGuard, demoSuspendBusiness);
demoProxyRouter.patch("/admin/businesses/:id/reinstate", adminGuard, demoReinstateBusiness);
demoProxyRouter.get("/admin/directory", adminGuard, demoListAdminDirectoryEntries);
demoProxyRouter.patch("/admin/directory/:id", adminGuard, demoUpdateAdminDirectoryEntry);
demoProxyRouter.post("/admin/directory/:id/geocode", adminGuard, demoRegeocodeAdminDirectoryEntry);
demoProxyRouter.post("/admin/demo/reset", adminGuard, demoAdminResetDemoData);
demoProxyRouter.get("/admin/verification-docs/:id/file", adminGuard, demoStreamAdminVerificationDoc);
demoProxyRouter.patch("/admin/verification-docs/:id/review", adminGuard, demoReviewAdminVerificationDoc);
demoProxyRouter.get("/admin/customers", adminGuard, demoListAdminCustomers);
demoProxyRouter.get("/admin/customers/:id", adminGuard, demoGetAdminCustomerDetail);
demoProxyRouter.patch("/admin/users/:id/status", adminGuard, demoSetUserActiveStatus);
demoProxyRouter.get("/admin/listings", adminGuard, demoListAdminListings);
demoProxyRouter.patch("/admin/listings/:id/moderate", adminGuard, demoModerateListing);
demoProxyRouter.get("/admin/orders", adminGuard, demoListAdminOrders);
demoProxyRouter.patch("/admin/orders/:id/cancel", adminGuard, demoCancelAdminOrder);
demoProxyRouter.get("/admin/categories", adminGuard, demoListAdminCategories);
demoProxyRouter.post("/admin/categories", adminGuard, demoCreateAdminCategory);
demoProxyRouter.put("/admin/categories/:id", adminGuard, demoUpdateAdminCategory);
demoProxyRouter.post("/admin/subcategories", adminGuard, demoCreateAdminSubcategory);
demoProxyRouter.put("/admin/subcategories/:id", adminGuard, demoUpdateAdminSubcategory);
demoProxyRouter.get("/admin/locations", adminGuard, demoListAdminLocations);
demoProxyRouter.post("/admin/locations", adminGuard, demoCreateAdminLocation);
demoProxyRouter.put("/admin/locations/:id", adminGuard, demoUpdateAdminLocation);
demoProxyRouter.delete("/admin/locations/:id", adminGuard, demoDeleteAdminLocation);
demoProxyRouter.get("/admin/cities", adminGuard, demoListAdminCities);
demoProxyRouter.post("/admin/cities", adminGuard, demoCreateAdminCity);
demoProxyRouter.patch("/admin/cities/:id", adminGuard, demoUpdateAdminCity);
demoProxyRouter.post("/admin/cities/:id/areas", adminGuard, demoAddAdminCityArea);
demoProxyRouter.delete("/admin/areas/:id", adminGuard, demoDeleteAdminCityArea);
demoProxyRouter.get("/admin/waitlist", adminGuard, demoListAdminWaitlistRequests);
demoProxyRouter.get("/admin/points", adminGuard, demoGetAdminPointsOverview);
demoProxyRouter.put("/admin/points/config", adminGuard, demoUpdateAdminPointsConfig);
demoProxyRouter.post("/admin/points/adjust", adminGuard, demoAdjustAdminCustomerPoints);
demoProxyRouter.get("/admin/announcements", adminGuard, demoListAdminAnnouncements);
demoProxyRouter.post("/admin/announcements", adminGuard, demoCreateAdminAnnouncement);
demoProxyRouter.get("/admin/reservations", adminGuard, demoListAdminReservations);
demoProxyRouter.get("/admin/pickup-logs", adminGuard, demoListAdminPickupLogs);
var demoParityController_default = demoProxyRouter;

// server/routes/demoRoutes.ts
var router11 = Router13();
router11.use(requireDatabaseConfigured);
router11.get("/me", getDemoSessionMe);
router11.post("/session", startDemoSession);
router11.post("/exit", exitDemoSession);
router11.get("/status", getPublicDemoStatus);
router11.post("/reset", resetPublicDemo);
router11.use("/proxy", demoParityController_default);
var demoRoutes_default = router11;

// server/routes/index.ts
var apiRouter = Router14();
apiRouter.use("/health", healthRoutes_default);
apiRouter.get("/public/impact", getPublicImpactStats);
apiRouter.post("/_internal/migrate", runOneTimeMigration);
apiRouter.use("/auth", authRoutes_default);
apiRouter.use("/geo", geoRoutes_default);
apiRouter.use("/listings", listingsRoutes_default);
apiRouter.use("/customer", customerRoutes_default);
apiRouter.use("/cart", cartRouter);
apiRouter.use("/checkout", checkoutRouter);
apiRouter.use("/orders", ordersRouter);
apiRouter.use("/notifications", notificationsRoutes_default);
apiRouter.use("/reservations", reservationsRoutes_default);
apiRouter.use("/business", businessRoutes_default);
apiRouter.use("/admin", adminRoutes_default);
apiRouter.use("/support", supportRoutes_default);
apiRouter.use("/demo", demoRoutes_default);
apiRouter.use(apiNotFoundHandler);
var routes_default = apiRouter;

// server/app.ts
function createApiApp(options = {}) {
  const { enableLocalUploads = false, attachErrorHandler = false } = options;
  const app2 = express();
  app2.set("trust proxy", 1);
  app2.disable("x-powered-by");
  app2.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=()");
    next();
  });
  app2.use(express.json({ limit: "8mb" }));
  app2.use(express.urlencoded({ extended: true, limit: "2mb" }));
  if (enableLocalUploads) {
    const uploadsDir = path3.resolve(process.cwd(), "uploads");
    fs3.mkdirSync(uploadsDir, { recursive: true });
    app2.use(
      "/uploads",
      express.static(uploadsDir, {
        index: false,
        fallthrough: false,
        setHeaders: (res) => {
          res.setHeader("X-Content-Type-Options", "nosniff");
        }
      })
    );
  }
  app2.use("/api", routes_default);
  if (attachErrorHandler) {
    app2.use(errorHandler);
  }
  return app2;
}

// server/vercelHandler.ts
var app = createApiApp({
  enableLocalUploads: false,
  attachErrorHandler: true
});
var vercelHandler_default = app;
export {
  vercelHandler_default as default
};
