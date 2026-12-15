import { describe, expect, it } from 'vitest';
import { isSidebarShortcut, readSidebarRail, sidebarCookie } from '@/lib/sidebar-preference';

describe('sidebar preference', () => {
  it('renders the same explicit cookie preference on the server', () => {
    expect(readSidebarRail('true')).toBe(true);
    expect(readSidebarRail('false')).toBe(false);
    expect(readSidebarRail(undefined)).toBe(false);
    expect(readSidebarRail('invalid')).toBe(false);
  });
  it('uses a secure, same-site persistent cookie on HTTPS', () => {
    expect(sidebarCookie(true, true)).toContain('pluck_sidebar_rail=true; Path=/; Max-Age=31536000; SameSite=Lax; Secure');
    expect(sidebarCookie(false, false)).not.toContain('Secure');
  });
  it('supports Ctrl/Command B without hijacking editing or Alt combinations', () => {
    expect(isSidebarShortcut({ key: 'b', ctrlKey: true, metaKey: false, altKey: false }, false)).toBe(true);
    expect(isSidebarShortcut({ key: 'B', ctrlKey: false, metaKey: true, altKey: false }, false)).toBe(true);
    expect(isSidebarShortcut({ key: 'b', ctrlKey: true, metaKey: false, altKey: false }, true)).toBe(false);
    expect(isSidebarShortcut({ key: 'b', ctrlKey: true, metaKey: false, altKey: true }, false)).toBe(false);
  });
});
