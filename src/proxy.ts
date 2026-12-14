/**
 * ============================================================================
 *  REQUEST PROXY (Next.js 16 `proxy.ts` — the middleware successor)
 *  ---------------------------------------------------------------------------
 *  Runs on the Node.js runtime for every request that is not a static asset.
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
 *  The proxy only verifies the SIGNED cookie (HMAC, no DB round-trip). The
 *  (dashboard) layout re-checks the database row on every render via
 *  `requireUserOrRedirect`, so a deactivated or re-roled user loses access
 *  immediately even while an old cookie is still valid.
 * ============================================================================
 */

import { NextResponse, type NextRequest } from 'next/server';

import { verifySessionToken } from '@/lib/session-token';
import {
  ROLE_LANDING,
  decideAuthenticatedRoute,
  isBypassPath,
  isPublicPath,
  loginRedirectFor,
} from '@/lib/route-access';

export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;

  if (isBypassPath(pathname)) return NextResponse.next();

  const token = request.cookies.get('pluck_session')?.value;
  const session = verifySessionToken(token);

  // ---- 1. Public auth pages -------------------------------------------------
  if (isPublicPath(pathname)) {
    if (session && pathname === '/login') {
      const target = session.mustChangePassword === true
        ? '/profile?forcePasswordReset=1'
        : ROLE_LANDING[session.role];
      return NextResponse.redirect(new URL(target, request.url));
    }
    return NextResponse.next();
  }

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
