/** Server-rendered preference: malformed or missing cookies default expanded. */
export function readSidebarRail(value: string | undefined): boolean {
  return value === 'true';
}

/** Preserve normal editing shortcuts in form fields and rich-text editors. */
export function isSidebarShortcut(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>, editing: boolean): boolean {
  return !editing && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'b';
}

export function sidebarCookie(value: boolean, secure: boolean): string {
  return `pluck_sidebar_rail=${value}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}
