import { describe, expect, it } from 'vitest';

import { classifyClientError } from '@/lib/client-error-kind';

/**
 * A tab left open across a deployment throws when it submits a Server Action
 * whose id belonged to the previous build. That is a stale page, not a ledger
 * fault, and the dashboard boundary must not label it "SOURCE QUERY FAILED".
 */
describe('classifyClientError', () => {
  it('recognises the Next "Server Action was not found on the server" error', () => {
    const err = new Error(
      'Server Action "60136402a8c9e87dcf7e96f504fc384f3d2d7ab304" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action',
    );
    const v = classifyClientError(err);
    expect(v.kind).toBe('STALE_ACTION');
    expect(v.reload).toBe(true);
    expect(v.summary).toMatch(/opened before the app was updated/i);
    expect(v.remedy).toMatch(/reload/i);
  });

  it('recognises the UnrecognizedActionError name even without the message text', () => {
    const err = Object.assign(new Error('nope'), { name: 'UnrecognizedActionError' });
    expect(classifyClientError(err).kind).toBe('STALE_ACTION');
  });

  it('recognises a failed lazy chunk / css load as a stale asset', () => {
    expect(classifyClientError(new Error('Loading chunk 4521 failed.')).kind).toBe('STALE_ASSET');
    const chunkErr = Object.assign(new Error('Loading CSS chunk 7 failed'), { name: 'ChunkLoadError' });
    expect(classifyClientError(chunkErr).kind).toBe('STALE_ASSET');
    expect(classifyClientError(new Error('Failed to fetch dynamically imported module: /_next/x.js')).kind).toBe('STALE_ASSET');
  });

  it('treats a genuine database/query failure as a data fault', () => {
    const v = classifyClientError(new Error('Can\'t reach database server at db.example.com:5432'));
    expect(v.kind).toBe('OTHER');
    expect(v.reload).toBe(false);
    expect(v.summary).toMatch(/no figures are shown/i);
  });

  it('never throws on odd inputs', () => {
    expect(classifyClientError(undefined).kind).toBe('OTHER');
    expect(classifyClientError(null).kind).toBe('OTHER');
    expect(classifyClientError('Server Action "x" was not found on the server').kind).toBe('STALE_ACTION');
  });
});
