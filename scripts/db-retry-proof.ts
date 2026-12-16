/**
 * End-to-end proof that the read-retry layer turns ONE connection attempt into
 * three, against the real driver and a real TCP endpoint.
 *
 * A local TCP sink accepts and immediately drops every connection — the same
 * symptom as a Neon compute that is still resuming (P1001 / "Connection
 * terminated"). Two Prisma clients point at it:
 *
 *   plain     — PrismaClient as-is            → 1 connection attempt, then fails
 *   resilient — wrapped by `withReadRetry`,   → 3 connection attempts
 *               exactly what `db` exports
 *
 * The recovery-on-success half (attempt 3 lands on a live connection and the
 * query returns) is covered deterministically by `tests/db-resilience.test.ts`,
 * because a loopback proxy cannot terminate Neon's TLS with a matching server
 * name and would only add a certificate error to the experiment.
 *
 *   npx tsx --env-file=.env scripts/db-retry-proof.ts
 */
import net from 'node:net';

import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '@/generated/prisma/client';
import { withReadRetry } from '@/lib/db';

/** Sink: accepts, counts, and drops every connection. */
async function startSink(): Promise<{ port: number; accepted: () => number; reset: () => void; close: () => Promise<void> }> {
  let accepted = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (typeof address === 'string' || address === null) throw new Error('sink did not bind');

  return {
    port: address.port,
    accepted: () => accepted,
    reset: () => { accepted = 0; },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

function clientAt(port: number): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: `postgresql://proof:proof@127.0.0.1:${port}/proof`,
      max: 1,
      connectionTimeoutMillis: 3_000,
      idleTimeoutMillis: 0,
    }),
  });
}

async function main() {
  const sink = await startSink();

  const plain = clientAt(sink.port);
  let plainError = 'no error';
  try {
    await plain.purchaseOrder.count();
  } catch (error) {
    plainError = (error as { code?: string }).code ?? (error as Error).name;
  }
  const plainAttempts = sink.accepted();
  await plain.$disconnect().catch(() => undefined);

  sink.reset();
  const resilient = withReadRetry(clientAt(sink.port));
  let resilientError = 'no error';
  try {
    await resilient.purchaseOrder.count();
  } catch (error) {
    resilientError = (error as { code?: string }).code ?? (error as Error).name;
  }
  const resilientAttempts = sink.accepted();
  await resilient.$disconnect().catch(() => undefined);
  await sink.close();

  const pass = plainAttempts === 1 && resilientAttempts === 3;
  console.log(JSON.stringify({
    plain: { connectionAttempts: plainAttempts, error: plainError },
    resilient: { connectionAttempts: resilientAttempts, error: resilientError },
    verdict: pass ? 'PASS — a dead connection is retried three times before surfacing' : 'FAIL',
  }, null, 2));
  process.exit(pass ? 0 : 1);
}

void main().catch((error) => {
  console.error('proof failed to run:', error);
  process.exit(1);
});
