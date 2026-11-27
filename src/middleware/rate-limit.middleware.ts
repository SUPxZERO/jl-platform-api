import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '../lib/errors.js';
import { extractClientIp } from './auth.middleware.js';

export interface RateLimitRule {
  bucket: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitStore {
  consume: (key: string, limit: number, windowMs: number, nowMs?: number) => {
    allowed: boolean;
    limit: number;
    remaining: number;
    resetAtMs: number;
    retryAfterSeconds: number;
  };
  reset: () => void;
}

/**
 * Sliding-window rate limiter store scoped per app instance (or shared if desired).
 */
export function createInMemoryRateLimitStore(): RateLimitStore {
  const buckets = new Map<string, number[]>();
  let opsSincePrune = 0;

  return {
    consume(key: string, limit: number, windowMs: number, nowMs = Date.now()) {
      const windowStart = nowMs - windowMs;
      const existing = buckets.get(key) ?? [];
      const active = existing.filter((ts) => ts > windowStart);

      opsSincePrune += 1;
      if (opsSincePrune >= 500) {
        opsSincePrune = 0;
        for (const [k, list] of buckets.entries()) {
          if (list.length === 0 || (list[list.length - 1] ?? 0) <= nowMs - 300_000) {
            buckets.delete(k);
          }
        }
      }

      if (active.length >= limit) {
        const oldest = active[0] ?? nowMs;
        const resetAtMs = oldest + windowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
        buckets.set(key, active);
        return {
          allowed: false,
          limit,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds,
        };
      }

      active.push(nowMs);
      buckets.set(key, active);
      const oldest = active[0] ?? nowMs;
      const resetAtMs = oldest + windowMs;
      return {
        allowed: true,
        limit,
        remaining: Math.max(0, limit - active.length),
        resetAtMs,
        retryAfterSeconds: 0,
      };
    },
    reset() {
      buckets.clear();
    },
  };
}

function resolveClientKey(c: Context): string {
  return extractClientIp(c) ?? c.req.header('cf-connecting-ip') ?? 'local-client';
}

export function createRateLimitMiddleware(
  store: RateLimitStore,
  rule: RateLimitRule,
): MiddlewareHandler {
  return async (c, next) => {
    const clientKey = resolveClientKey(c);
    const result = store.consume(`${rule.bucket}:${clientKey}`, rule.limit, rule.windowMs);

    c.header('X-RateLimit-Limit', String(result.limit));
    c.header('X-RateLimit-Remaining', String(result.remaining));
    c.header('X-RateLimit-Reset', String(Math.ceil(result.resetAtMs / 1000)));

    if (!result.allowed) {
      c.header('Retry-After', String(result.retryAfterSeconds));
      throw new AppError(
        'RATE_LIMITED',
        `Too many requests to ${rule.bucket}. Retry in ${result.retryAfterSeconds}s.`,
        {
          bucket: rule.bucket,
          limit: result.limit,
          window_ms: rule.windowMs,
          retry_after_seconds: result.retryAfterSeconds,
        },
      );
    }

    await next();
  };
}
