/**
 * ============================================================================
 *  SAME-ORIGIN CHECK FOR ROUTE HANDLERS
 *  ---------------------------------------------------------------------------
 *  Server Actions get CSRF protection from Next.js (origin vs host is compared
 *  for every action request). Plain Route Handlers do NOT, so a handler that
 *  changes state on the strength of the session cookie must verify the caller
 *  came from this site. `POST /api/documents/[type]/[id]/share` mints an
 *  UNAUTHENTICATED public link to a financial document and had no such check;
 *  this is the shared form of the guard the two /api/director routes already
 *  carry (both were refactored onto it).
 * ============================================================================
 */

/** TRUE when the request's Origin header names the host we are serving. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (!origin || !host || host.includes(',')) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** TRUE when the request carries no Origin (same-origin GET / server-to-server). */
export function sameOriginOrAbsent(request: Request): boolean {
  if (!request.headers.get('origin')) return true;
  return sameOrigin(request);
}
