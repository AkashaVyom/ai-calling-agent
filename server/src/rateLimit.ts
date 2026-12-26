import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: { windowMs: number; maxRequests: number; what: string }) {
  const buckets = new Map<string, Bucket>();

  function check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    if (buckets.size > 5000) {
      for (const [k, bucket] of buckets) if (now >= bucket.resetAt) buckets.delete(k);
    }
    const existing = buckets.get(key);
    if (!existing || now >= existing.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (existing.count >= options.maxRequests) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) };
    }
    existing.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }

  function middleware(keyOf: (req: Request) => string = (req) => req.ip ?? 'unknown') {
    return (req: Request, res: Response, next: NextFunction): void => {
      const result = check(keyOf(req));
      if (result.allowed) {
        next();
        return;
      }
      const minutes = Math.ceil(result.retryAfterSec / 60);
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: `Too many ${options.what}. Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      });
    };
  }

  return { check, middleware };
}
