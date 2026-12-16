/**
 * Cloudflare Worker that fronts the Pluck Agro ERP container.
 *
 * The Next.js app runs as an ordinary Node server inside a Cloudflare Container.
 * This Worker owns routing and lifecycle only: every request — pages, server
 * actions, document downloads — goes to one named instance, so a signed-in
 * session always lands on the same process.
 *
 * Deploy: `npm run cf:deploy` (needs Docker running; Wrangler builds and pushes
 * the image from ./Dockerfile). Secrets are set on the Worker and handed to the
 * container at start-up — see docs/CLOUDFLARE.md.
 */

const APP_PORT = 3000;
/** After this long with no traffic the container is suspended; the next request boots it. */
const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
const INSTANCE_NAME = 'pluck-erp';
const READY_PATH = '/login';

type Env = {
  PLUCK_APP: DurableObjectNamespaceLike;
  PLUCK_DATABASE_URL?: string;
  DIRECT_DATABASE_URL?: string;
  AUTH_SECRET?: string;
  SESSION_TTL_SECONDS?: string;
  CRON_SECRET?: string;
  NEXT_PUBLIC_FUNCTIONAL_CURRENCY?: string;
  FX_FALLBACK_NGN_PER_USD?: string;
};

/** The subset of the Containers Durable Object API used below. */
type ContainerState = {
  running: boolean;
  images: Record<string, unknown>;
  start(options: {
    image: unknown;
    instance?: string;
    enableInternet?: boolean;
    env?: Record<string, string>;
  }): void;
  getTcpPort(port: number): { fetch(input: Request): Promise<Response> };
  setInactivityTimeout(ms: number): Promise<void>;
  monitor(): Promise<void>;
};

type DurableObjectStateLike = {
  container?: ContainerState;
  waitUntil(promise: Promise<unknown>): void;
  blockConcurrencyWhile?<T>(fn: () => Promise<T>): Promise<T>;
};

type DurableObjectIdLike = { toString(): string };

type DurableObjectStubLike = { fetch(request: Request): Promise<Response> };

type DurableObjectNamespaceLike = {
  idFromName(name: string): DurableObjectIdLike;
  get(id: DurableObjectIdLike): DurableObjectStubLike;
  getByName?(name: string): DurableObjectStubLike;
};

/** Everything the Next.js server needs at runtime, taken from the Worker's secrets/vars. */
function containerEnv(env: Env, instanceId: string): Record<string, string> {
  const passthrough: Record<string, string> = {
    NODE_ENV: 'production',
    PORT: String(APP_PORT),
    HOSTNAME: '0.0.0.0',
    INSTANCE_ID: instanceId,
  };
  const keys: Array<keyof Env> = [
    'PLUCK_DATABASE_URL',
    'DIRECT_DATABASE_URL',
    'AUTH_SECRET',
    'SESSION_TTL_SECONDS',
    'CRON_SECRET',
    'NEXT_PUBLIC_FUNCTIONAL_CURRENCY',
    'FX_FALLBACK_NGN_PER_USD',
  ];
  for (const key of keys) {
    const value = env[key];
    if (typeof value === 'string' && value.length > 0) passthrough[key] = value;
  }
  return passthrough;
}

export class PluckApp {
  private readonly ctx: DurableObjectStateLike;
  private readonly env: Env;
  private starting: Promise<void> | undefined;
  private monitoring: Promise<void> | undefined;

  constructor(ctx: DurableObjectStateLike, env: Env) {
    this.ctx = ctx;
    this.env = env;
    // The Durable Object can restart while its container keeps running; restore
    // the suspension timer and exit monitoring in that case.
    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile?.(() => ctx.container!.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
      this.observeExit();
    }
  }

  async fetch(request: Request): Promise<Response> {
    const container = this.ctx.container;
    if (!container) return new Response('container binding missing', { status: 500 });

    // Share one start-up across concurrent requests, retrying after a failure.
    this.starting ??= this.startAndWaitForServer(container).finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    const url = new URL(request.url);
    url.protocol = 'http:';
    url.host = 'container';
    const forwarded = new Request(url, request);
    forwarded.headers.delete('host');
    return container.getTcpPort(APP_PORT).fetch(forwarded);
  }

  private async startAndWaitForServer(container: ContainerState): Promise<void> {
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: 'standard-1',
        // The container must reach Neon over TLS.
        enableInternet: true,
        env: containerEnv(this.env, this.ctx.toString?.() ?? INSTANCE_NAME),
      });
    }
    this.observeExit();
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    const port = container.getTcpPort(APP_PORT);
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        const response = await port.fetch(new Request(`http://container${READY_PATH}`, { method: 'GET' }));
        const body = response.body;
        if (body) await body.cancel().catch(() => {});
        if (response.ok || response.status < 500) return;
      } catch {
        // Port not listening yet — keep polling.
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`ERP container did not answer on port ${APP_PORT} within 30s`);
  }

  private observeExit(): void {
    if (this.monitoring || !this.ctx.container) return;
    this.monitoring = this.ctx.container
      .monitor()
      .then(() => console.log('[container] exited cleanly'))
      .catch((error: unknown) => console.error('[container] exited with error', error))
      .finally(() => {
        this.monitoring = undefined;
      });
    this.ctx.waitUntil(this.monitoring);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const id = env.PLUCK_APP.idFromName(INSTANCE_NAME);
    return env.PLUCK_APP.get(id).fetch(request);
  },
};
