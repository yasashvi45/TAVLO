const cacheStore = new Map();

export function getCachedValue(key) {
  const entry = cacheStore.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cacheStore.delete(key);
    return null;
  }
  return entry.data;
}

export function setCachedValue(key, data, ttlMs = 15000) {
  cacheStore.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
  return data;
}

export function invalidateCachePrefix(prefix) {
  if (!prefix) {
    cacheStore.clear();
    return;
  }
  for (const key of cacheStore.keys()) {
    if (key.startsWith(prefix)) {
      cacheStore.delete(key);
    }
  }
}

export async function fetchWithCache(key, fetcher, {ttlMs = 15000, force = false} = {}) {
  if (!force) {
    const hit = getCachedValue(key);
    if (hit !== null) {
      return hit;
    }
  }
  const value = await fetcher();
  return setCachedValue(key, value, ttlMs);
}
