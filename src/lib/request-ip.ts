/**
 * ============================================================================
 *  CLIENT IP & EDGE ATTRIBUTION — Cloudflare-first, spoof-resistant
 * ----------------------------------------------------------------------------
 *  Behind Cloudflare, `CF-Connecting-IP` is set by Cloudflare itself and
 *  cannot be forged by the client; `cf-ipcountry` and `cf-ray` ride along on
 *  every request. `x-forwarded-for` / `x-real-ip` are client-controlled
 *  wherever they are not stripped by a trusted proxy, so they are honoured
 *  ONLY in local development (NODE_ENV !== 'production'). In production an
 *  absent CF header yields 'unknown' rather than a spoofable guess — the
 *  rate limiter then keys on 'unknown' like every other unattributed caller,
 *  and the origin should be firewalled so only Cloudflare can reach it.
 *
 *  Attribution flows into:
 *    • `audit_logs.ip_address` + `request_id` (= cf-ray) + `country_code`
 *    • `security_events` rows written by edge-security-kv
 * ============================================================================
 */

export interface RequestAttribution {
  /** Sanitised client IP, or 'unknown'. */
  ipAddress: string;
  /** Client country (cf-ipcountry), upper-case ISO-2, or null. */
  countryCode: string | null;
  /** Cloudflare Ray ID (cf-ray), or null outside Cloudflare. */
  cfRay: string | null;
  /** Audit correlation id: the cf-ray when present, else null. */
  requestId: string | null;
}

/** Forwarded headers are trustworthy only on a developer machine. */
export function isLocalDevEnvironment(): boolean {
  return process.env.NODE_ENV !== 'production';
}

/** Keep only plausible IP characters; anything else is not an address. */
function sanitizeIp(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().slice(0, 64);
  if (!/^[0-9a-fA-F:.]+$/.test(trimmed)) return null;
  return trimmed || null;
}

function sanitizeCountry(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(trimmed) ? trimmed : null;
}

function sanitizeRay(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/\s+/g, '').slice(0, 80);
  return trimmed || null;
}

/**
 * The authoritative client IP for this request:
 *   1. `cf-connecting-ip` (Cloudflare-set, unforgeable through the zone)
 *   2. local dev only: `x-real-ip`, then the first `x-forwarded-for` hop
 *   3. 'unknown'
 */
export function getClientIp(headers: Headers): string {
  const cfConnecting = sanitizeIp(headers.get('cf-connecting-ip'));
  if (cfConnecting) return cfConnecting;

  if (isLocalDevEnvironment()) {
    const realIp = sanitizeIp(headers.get('x-real-ip'));
    if (realIp) return realIp;
    const forwarded = headers.get('x-forwarded-for');
    if (forwarded) {
      const first = sanitizeIp(forwarded.split(',')[0]);
      if (first) return first;
    }
  }
  return 'unknown';
}

/** Full edge attribution for audit/security records. */
export function getRequestAttribution(headers: Headers): RequestAttribution {
  const cfRay = sanitizeRay(headers.get('cf-ray'));
  return {
    ipAddress: getClientIp(headers),
    countryCode: sanitizeCountry(headers.get('cf-ipcountry')),
    cfRay,
    requestId: cfRay,
  };
}

/** Back-compat alias used by older call sites. */
export const clientIpFromHeaders = getClientIp;
