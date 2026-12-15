import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/db', () => ({ db: new Proxy({}, { get() { throw new Error('Recovery must not query the database'); } }) }));
vi.mock('@/lib/auth', () => ({}));
vi.mock('@/lib/session', () => ({}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { requestPasswordResetAction, resetPasswordAction } from '@/actions/auth-actions';

describe('disabled password recovery', () => {
  it('returns the same response without issuing tokens for any identifier', async () => {
    const results = await Promise.all(['existing@example.test', 'unknown@example.test', ''].map(async (email) => {
      const form = new FormData(); form.set('email', email);
      return requestPasswordResetAction({}, form);
    }));
    expect(results).toEqual(Array(3).fill({ error: 'Self-service recovery is unavailable. Contact your administrator for assistance.' }));
  });
  it('rejects all previously issued tokens without attempting redemption', async () => {
    const form = new FormData(); form.set('token', 'f'.repeat(64));
    form.set('password', 'example-password'); form.set('confirmPassword', 'example-password');
    expect(await resetPasswordAction({}, form)).toEqual({ error: 'Self-service recovery is unavailable. Contact your administrator for assistance.' });
  });
});
