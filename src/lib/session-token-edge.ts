/**
 * ============================================================================
 *  SESSION TOKEN — Edge-runtime verification (Web Crypto)
 *  ---------------------------------------------------------------------------
 *  Twin of `verifySessionToken` in `@/lib/session-token` for the Edge
 *  runtime (Cloudflare Workers via OpenNext), where `node:crypto` and
 *  `Buffer` are unavailable to the request proxy.
 *
 *  The wire format is IDENTICAL — `base64url(payload).base64url(HMAC-SHA256(
 *  payloadB64, AUTH_SECRET))` — so tokens minted by the Node sign path
 *  verify here byte-for-byte, and vice versa. `crypto.subtle.verify`
 *  performs the HMAC comparison in constant time.
 *
 *  Signing stays in `@/lib/session-token` (Server Actions / Node runtime);
 *  this module only verifies, for the request proxy.
 * ============================================================================
 */

import type { SessionPayload } from '@/lib/session-token';

function edgeSecret(): string | null {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 16) return null;
  return s;
}

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4;
  const padded = pad ? b64 + '='.repeat(4 - pad) : b64;
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function hmacSha256Verify(
  secret: string,
  data: string,
  sigB64: string,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const sig = b64urlToBytes(sigB64) as BufferSource;
  return crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(data));
}

/**
 * Verify a `pluck_session` token on the Edge runtime.
 * Mirrors `verifySessionToken` exactly: malformed, forged, or expired
 * tokens (and any crypto failure) yield `null` — never a throw — so the
 * proxy can treat every failure as "unauthenticated".
 */
export async function verifySessionTokenEdge(
  token: string | undefined | null,
): Promise<SessionPayload | null> {
  if (!token) return null;
  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) return null;

  const secret = edgeSecret();
  if (!secret) return null;

  try {
    const ok = await hmacSha256Verify(secret, payloadB64, sig);
    if (!ok) return null;

    const json = new TextDecoder().decode(b64urlToBytes(payloadB64));
    const payload = JSON.parse(json) as SessionPayload;
    if (!payload?.userId || !payload?.role) return null;
    if (payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
