import type {NextFunction, Request, Response} from 'express';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string;
  keyFn?: (req: Request) => string;
}

export function createRateLimiter(options: RateLimiterOptions) {
  const store = new Map<string, RateLimitEntry>();
  const {windowMs, maxRequests, keyPrefix, message, keyFn} = options;

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (store.size > 5000) {
      for (const [key, entry] of store.entries()) {
        if (entry.resetAt <= now) {
          store.delete(key);
        }
      }
    }

    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const customPart = keyFn ? keyFn(req) : '';
    const storeKey = `${keyPrefix}:${clientIp}:${customPart}`;

    const existing = store.get(storeKey);
    if (!existing || existing.resetAt <= now) {
      store.set(storeKey, {count: 1, resetAt: now + windowMs});
      next();
      return;
    }

    if (existing.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: message || 'Too many requests. Please wait a moment before trying again.',
        code: 'RATE_LIMITED',
      });
      return;
    }

    existing.count += 1;
    next();
  };
}
