/**
 * ============================================================================
 *  REQUEST GUARD (Edge middleware)
 *  ---------------------------------------------------------------------------
 *  Runs on the Edge runtime for every request that is not a static asset.
 *  NOTE: this file is deliberately named `middleware.ts`, not Next 16's
 *  `proxy.ts` — `proxy.ts` is pinned to the Node.js runtime, which the
 *  OpenNext/Cloudflare Workers deployment cannot package. Legacy
 *  `middleware.ts` still executes on the Edge runtime in Next 16, and
 *  token verification therefore uses the Web Crypto twin in
 *  `@/lib/session-token-edge` (identical wire format to the Node signer
 *  in `@/lib/session-token`).
 *
 *  Responsibilities (Module A edge guard):
 *    1. Unauthenticated request to a protected route
 *         → 302 /login?callbackUrl=<original path + query>
 *    2. `must_change_password` account anywhere outside /profile
 *         → 302 /profile?forcePasswordReset=1
 *    3. HOD / OPERATIONS_STAFF requesting `/` or another finance-only route
 *         → 302 /dashboard/stock   (their operational landing page)
 *    4. Authenticated user opening /login (or another auth page)
 *         → 302 their role landing page
 *
 *  The middleware only verifies the SIGNED cookie (HMAC, no DB round-trip). The
 *  (dashboard) layout re-checks the database row on every render via
 *  `requireUserOrRedirect`, so a deactivated or re-roled user loses access
 *  immediately even while an old cookie is still valid.
 * ============================================================================
 */

import { NextResponse, type NextRequest } from 'next/server';

import { verifySessionTokenEdge } from '@/lib/session-token-edge';
import {
  decideAuthenticatedRoute,
  isBypassPath,
  isPublicPath,
  loginRedirectFor,
} from '@/lib/route-access';

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;

  if (isBypassPath(pathname)) return NextResponse.next();

  const token = request.cookies.get('pluck_session')?.value;
  const session = await verifySessionTokenEdge(token);

  // A stale or deactivated cookie must never trap a user in a login/landing
  // redirect loop. The login page remains available for reauthentication.
  if (isPublicPath(pathname)) return NextResponse.next();

  // ---- 2. Everything else requires a session --------------------------------
  if (!session) {
    const res = NextResponse.redirect(new URL(loginRedirectFor(pathname, search), request.url));
    res.headers.set('x-pluck-auth', 'unauthenticated');
    return res;
  }

  // ---- 3. Role & password-rotation policy -----------------------------------
  const decision = decideAuthenticatedRoute(
    { role: session.role, mustChangePassword: session.mustChangePassword === true },
    pathname,
  );
  if (decision.action === 'REDIRECT' && decision.to) {
    const res = NextResponse.redirect(new URL(decision.to, request.url));
    res.headers.set('x-pluck-auth', 'redirected');
    return res;
  }

  return NextResponse.next();
}

export const config = {
  // Run on everything except Next internals and static files.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
