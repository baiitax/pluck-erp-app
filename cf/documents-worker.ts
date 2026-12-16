/**
 * Pluck Agro ERP — document snapshot service.
 *
 * Deliberately a SEPARATE Worker from the ERP container (cf/worker.ts):
 *
 *  • Share links keep working while the ERP container is asleep or redeploying,
 *    because serving them never touches the app, Postgres or a session cookie.
 *  • R2 bindings only exist inside a Worker, so this is where the bucket lives.
 *  • It can run on the Workers Free plan: no containers, no durable objects.
 *
 * Routes
 *   POST /_internal/documents   archive a rendered document (secret required)
 *   GET  /d/:token              serve the archived snapshot (public, unguessable)
 *   GET  /health                liveness + bucket reachability
 *   (cron)                      keep the Neon compute warm without waking the app
 *
 * A snapshot is immutable by design: the payload is hashed at archive time, the
 * URL never changes, and it is served with long-lived cache headers. Deleting
 * the object revokes the link.
 */

type Env = {
  DOCUMENTS: R2BucketLike;
  /** Shared secret with the app; set with `wrangler secret put ARCHIVE_SECRET`. */
  ARCHIVE_SECRET?: string;
  /** Neon pooled connection string, used only by the warm cron. */
  DATABASE_URL?: string;
  /** Public origin used to build share links; defaults to the request origin. */
  PUBLIC_BASE_URL?: string;
};

type R2ObjectBodyLike = {
  body: ReadableStream;
  httpEtag?: string;
  customMetadata?: Record<string, string>;
  size?: number;
  writeHttpMetadata(headers: Headers): void;
};

type R2BucketLike = {
  put(
    key: string,
    value: string | ArrayBuffer | ReadableStream,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBodyLike | null>;
  delete(key: string): Promise<void>;
  head(key: string): Promise<{ customMetadata?: Record<string, string>; size?: number } | null>;
};

const MAX_BYTES = 8 * 1024 * 1024;
const TOKEN_ALPHABET = 'abcdefghijkmnopqrstuvwxyz23456789'; // no 0/1/l/o ambiguity

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** 26 characters from a 32-symbol alphabet ≈ 128 bits of entropy. */
function newToken(): string {
  const bytes = new Uint8Array(26);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const byte of bytes) out += TOKEN_ALPHABET[byte % TOKEN_ALPHABET.length];
  return out;
}

async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function unauthorized(): Response {
  return json({ ok: false, error: 'UNAUTHORIZED' }, 401);
}

async function handleArchive(request: Request, env: Env): Promise<Response> {
  const expected = env.ARCHIVE_SECRET?.trim();
  const presented = request.headers.get('x-archive-secret')?.trim() ?? '';
  if (!expected) return json({ ok: false, error: 'ARCHIVE_SECRET_NOT_CONFIGURED' }, 503);
  if (!constantTimeEqual(expected, presented)) return unauthorized();

  const url = new URL(request.url);
  const type = (url.searchParams.get('type') ?? '').trim();
  const ref = (url.searchParams.get('ref') ?? '').trim();
  const title = (url.searchParams.get('title') ?? '').trim();
  const archivedBy = (url.searchParams.get('by') ?? '').trim();
  if (!type || !ref) return json({ ok: false, error: 'TYPE_AND_REF_REQUIRED' }, 400);

  const body = await request.arrayBuffer();
  if (body.byteLength === 0) return json({ ok: false, error: 'EMPTY_BODY' }, 400);
  if (body.byteLength > MAX_BYTES) return json({ ok: false, error: 'TOO_LARGE', max: MAX_BYTES }, 413);

  const hash = await sha256(body);
  const token = newToken();
  const key = `documents/${token}.html`;
  const createdAt = new Date().toISOString();

  await env.DOCUMENTS.put(key, body, {
    httpMetadata: { contentType: 'text/html; charset=utf-8' },
    customMetadata: {
      type,
      ref,
      title: title.slice(0, 200),
      archivedBy: archivedBy.slice(0, 200),
      createdAt,
      sha256: hash,
      bytes: String(body.byteLength),
    },
  });

  const base = (env.PUBLIC_BASE_URL?.trim() || url.origin).replace(/\/$/, '');
  return json({ ok: true, token, url: `${base}/d/${token}`, sha256: hash, bytes: body.byteLength, createdAt }, 201);
}

async function handleServe(request: Request, env: Env, token: string): Promise<Response> {
  if (!/^[a-z2-9]{26}$/.test(token)) return notFoundPage();

  const object = await env.DOCUMENTS.get(`documents/${token}.html`);
  if (!object) return notFoundPage();

  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    // Immutable snapshot at an unguessable URL: cache it hard at the edge.
    'cache-control': 'public, max-age=31536000, immutable',
    'x-robots-tag': 'noindex, nofollow, noarchive',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    // The snapshot is self-contained: inline styles only, no scripts, no network.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'",
  });
  if (object.httpEtag) headers.set('etag', object.httpEtag);

  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(object.body, { status: 200, headers });
}

function notFoundPage(): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Document not found</title>
<style>body{font-family:ui-sans-serif,system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:28rem;padding:2rem;text-align:center}h1{font-size:1.1rem;margin:0 0 .5rem}p{color:#64748b;font-size:.9rem;line-height:1.5}</style>
</head><body><main><h1>This link is not available</h1>
<p>The document was never archived, or the link has been revoked. Ask the sender for a new one.</p></main></body></html>`,
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } },
  );
}

/**
 * Warm cron: one `SELECT 1` over Neon's HTTP driver — no TCP socket, no app, no
 * container. Keeps the Neon compute resident so nobody pays the resume latency,
 * and costs nothing in container time.
 */
async function warmDatabase(env: Env): Promise<Response> {
  const connectionString = env.DATABASE_URL?.trim();
  if (!connectionString) return json({ ok: false, error: 'DATABASE_URL_NOT_CONFIGURED' }, 503);
  const url: string = connectionString;

  const startedAt = Date.now();
  try {
    const { neon } = await import('@neondatabase/serverless');
    const sql = neon(url);
    await sql`SELECT 1`;
    return json({ ok: true, latencyMs: Date.now() - startedAt });
  } catch (error) {
    return json({ ok: false, error: error instanceof Error ? error.message : 'WARM_FAILED' }, 503);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/health') {
      // Touch the bucket so the check proves the binding, not just the Worker.
      const probe = await env.DOCUMENTS.head('documents/__healthprobe');
      return json({ ok: true, bucket: 'pluck-erp-documents', probe: probe === null ? 'empty' : 'present' });
    }
    if (pathname === '/_internal/warm') return warmDatabase(env);
    if (pathname === '/_internal/documents') {
      if (request.method !== 'POST') return json({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
      return handleArchive(request, env);
    }
    const share = pathname.match(/^\/d\/([A-Za-z0-9]+)\/?$/);
    if (share) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
      return handleServe(request, env, share[1] ?? '');
    }
    if (pathname === '/') {
      return json({ ok: true, service: 'pluck-documents', routes: ['/d/:token', '/health'] });
    }
    return json({ ok: false, error: 'NOT_FOUND' }, 404);
  },

  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(
      warmDatabase(env).then((response) => {
        if (!response.ok) console.error('[warm] failed', response.status);
      }),
    );
  },
};
