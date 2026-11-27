import type { MiddlewareHandler } from 'hono';

export const SECURITY_RESPONSE_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['X-Frame-Options', 'DENY'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'],
  ['X-DNS-Prefetch-Control', 'off'],
  ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()'],
];

export function applySecurityHeaders(headers: Headers): void {
  for (const [name, value] of SECURITY_RESPONSE_HEADERS) {
    headers.set(name, value);
  }
}

/**
 * Applies strict security response headers to all API responses.
 */
export function createSecurityHeadersMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    for (const [name, value] of SECURITY_RESPONSE_HEADERS) {
      c.header(name, value);
    }
    await next();
    applySecurityHeaders(c.res.headers);
  };
}
