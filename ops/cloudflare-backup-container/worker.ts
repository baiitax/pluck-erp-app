/**
 * pluck-backup Worker — cron trigger for the pg_dump backup container.
 *
 * Every 6 hours the scheduled handler wakes the single BackupContainer
 * instance; container start runs backup.sh once (see Dockerfile CMD), which
 * dumps PostgreSQL, encrypts with age, uploads `.dump.age` + `.sha256` to
 * the ERP_BACKUPS_BUCKET R2 bucket, verifies via TOC-filtered restore, and
 * writes BackupArchiveRecord / RestoreDrillRun rows. The GitHub Actions
 * twin (.github/workflows/cloudflare-r2-encrypted-backup.yml) runs the
 * identical script for teams that prefer zero Container billing.
 *
 * Structural types only: this folder is excluded from the app tsconfig.
 */

interface ContainerLike {
  running: boolean;
  start(options?: { enableInternet?: boolean }): void | Promise<void>;
}

interface DurableObjectStateLike {
  container?: ContainerLike;
}

interface DurableObjectStubLike {
  fetch(input: Request | string): Promise<Response>;
}

interface BackupEnv {
  BACKUP: {
    idFromName(name: string): unknown;
    get(id: never): DurableObjectStubLike;
    getByName(name: string): DurableObjectStubLike;
  };
}

export class BackupContainer {
  constructor(
    private state: DurableObjectStateLike,
    private env: BackupEnv,
  ) {}

  async fetch(_request: Request): Promise<Response> {
    const container = this.state.container;
    if (!container) return new Response('container API unavailable', { status: 500 });
    if (!container.running) await container.start({ enableInternet: true });
    return new Response(`pluck-backup container ${container.running ? 'running' : 'starting'}`, { status: 202 });
  }
}

export default {
  async scheduled(_event: unknown, env: BackupEnv, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(
      (async () => {
        const stub = env.BACKUP.getByName('pluck-backup');
        await stub.fetch('https://backup-container/run');
      })(),
    );
  },
  async fetch(): Promise<Response> {
    return new Response('pluck-backup: cron-only worker (pg_dump runs in the container)', { status: 200 });
  },
};
