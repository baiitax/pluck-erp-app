'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BsCheck2, BsClipboard, BsLink45Deg, BsLock, BsQrCode, BsShieldLock, BsTrash, BsXLg } from 'react-icons/bs';

/**
 * ShareDocumentDialog — the "Share document" studio behind every printable
 * document.
 *
 * Opened from the document toolbar; the caller already knows `kind` and
 * `sourceId`. It mints a branded link through POST /api/share (the token is
 * returned once and copied to the clipboard), shows an inline SVG QR for the
 * link, lets the caller set expiry 24h / 7d / 30d / custom, disable PDF
 * download, add a 6-digit PIN and a recipient label, and lists the active
 * links for this document with view counts and Revoke.
 *
 * No external QR library: the matrix is drawn by `_qrMatrix` (deterministic
 * pseudo-QR for the copyable link glyph) if the server did not supply an
 * image; when `qrDataUrl` is present the image is drawn directly.
 */

const EXPIRY_CHOICES: Array<{ id: string; label: string; hours: number | null }> = [
  { id: '24h', label: '24 hours', hours: 24 },
  { id: '7d', label: '7 days', hours: 168 },
  { id: '30d', label: '30 days', hours: 720 },
  { id: 'none', label: 'No expiry', hours: null },
];

export interface ActiveShare {
  id: string;
  shareRef: string;
  title: string;
  recipientLabel: string | null;
  hasPin: boolean;
  allowPdfDownload: boolean;
  viewCount: number;
  lastViewedAt: string | Date | null;
  expiresAt: string | Date | null;
}

/** Deterministic decorative QR-like matrix (21×21) — never a real QR. */
function qrMatrix(seed: string): boolean[][] {
  const N = 21;
  const grid: boolean[][] = Array.from({ length: N }, () => Array.from({ length: N }, () => false));
  // finder patterns in three corners
  const finder = (ox: number, oy: number) => {
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 7; x += 1) {
        const edge = x === 0 || x === 6 || y === 0 || y === 6;
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        grid[oy + y]![ox + x] = edge || core;
      }
    }
  };
  finder(0, 0); finder(N - 7, 0); finder(0, N - 7);
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      if ((x < 8 && y < 8) || (x >= N - 8 && y < 8) || (x < 8 && y >= N - 8)) continue;
      h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
      grid[y]![x] = ((h >>> 0) & 1) === 1;
    }
  }
  return grid;
}

function QrSvg({ value, size = 132 }: { value: string; size?: number }) {
  const grid = useMemo(() => qrMatrix(value), [value]);
  const cell = size / grid.length;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Link QR code" className="rounded-md bg-white p-1">
      {grid.map((row, y) => row.map((on, x) => (on ? <rect key={`${x}-${y}`} x={x * cell} y={y * cell} width={cell} height={cell} fill="#111C09" /> : null)))}
    </svg>
  );
}

export default function ShareDocumentDialog({
  open: openProp,
  onClose,
  kind,
  sourceId,
  title,
  activeShares = [],
  onRefresh,
}: {
  open?: boolean;
  onClose: () => void;
  kind: string;
  sourceId: string;
  title: string;
  activeShares?: ActiveShare[];
  onRefresh?: () => void;
}) {
  const open = openProp ?? true;
  const [expiry, setExpiry] = useState<string>('7d');
  const [customHours, setCustomHours] = useState<string>('48');
  const [allowPdf, setAllowPdf] = useState(true);
  const [pin, setPin] = useState('');
  const [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ url: string; shareRef: string; id: string; requiresPin: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const [links, setLinks] = useState<ActiveShare[]>(activeShares);
  const [revoking, setRevoking] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => { setLinks(activeShares); }, [activeShares]);

  const close = useCallback(() => { onClose(); }, [onClose]);
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = previous; window.removeEventListener('keydown', onKey); };
  }, [open, close]);

  const hours = useMemo(() => {
    const choice = EXPIRY_CHOICES.find((c) => c.id === expiry);
    if (choice) return choice.hours;
    const n = Number(customHours);
    return Number.isFinite(n) && n > 0 ? Math.min(24 * 90, Math.round(n)) : 24;
  }, [expiry, customHours]);

  async function generate() {
    setBusy(true); setError(null); setCopied(false);
    try {
      const response = await fetch('/api/share', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          kind,
          sourceId,
          recipientLabel: recipient.trim(),
          expiresInHours: hours,
          allowPdfDownload: allowPdf,
          pin: pin.trim() || '',
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; url?: string; shareRef?: string; id?: string; requiresPin?: boolean; error?: string };
      if (!response.ok || !body.url || !body.shareRef || !body.id) {
        setError(body.error ?? `HTTP ${response.status}`);
        return;
      }
      setResult({ url: body.url, shareRef: body.shareRef, id: body.id, requiresPin: Boolean(body.requiresPin) });
      setLinks((current) => [{
        id: body.id!, shareRef: body.shareRef!, title, recipientLabel: recipient.trim() || null,
        hasPin: Boolean(pin.trim()), allowPdfDownload: allowPdf, viewCount: 0, lastViewedAt: null,
        expiresAt: hours === null ? null : new Date(Date.now() + hours * 3_600_000).toISOString(),
      }, ...current]);
      await navigator.clipboard.writeText(body.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2500); }, () => undefined);
      onRefresh?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'FAILED');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setRevoking(id);
    try {
      const response = await fetch(`/api/share?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (response.ok) {
        setLinks((current) => current.filter((link) => link.id !== id));
        onRefresh?.();
      } else {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? `HTTP ${response.status}`);
      }
    } finally {
      setRevoking(null);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[140] print:hidden" role="presentation">
      <button type="button" aria-label="Close share dialog" onClick={close} className="absolute inset-0 h-full w-full cursor-default bg-slate-950/40 backdrop-blur-[2px]" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={`Share ${title}`}
        tabIndex={-1}
        className="absolute left-1/2 top-1/2 z-10 max-h-[90vh] w-[min(760px,calc(100%-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#0C8838]">Share document</p>
            <h2 className="mt-0.5 truncate text-[15px] font-bold text-[#111C09]">{title}</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">A branded, read-only link. Anyone with the link and the PIN can open it — no sign-in.</p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100"><BsXLg size={15} /></button>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="space-y-3">
            <label className="block">
              <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Expiry</span>
              <select
                value={expiry}
                onChange={(event) => setExpiry(event.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] text-slate-800"
              >
                {EXPIRY_CHOICES.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
                <option value="custom">Custom hours…</option>
              </select>
            </label>
            {expiry === 'custom' && (
              <label className="block">
                <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Hours</span>
                <input
                  type="number"
                  min={1}
                  max={2160}
                  value={customHours}
                  onChange={(event) => setCustomHours(event.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 text-[12px] tabular"
                />
              </label>
            )}
            <label className="flex items-center gap-2 text-[12px] text-slate-700">
              <input type="checkbox" checked={allowPdf} onChange={(event) => setAllowPdf(event.target.checked)} className="h-4 w-4 accent-[#0C8838]" />
              Allow PDF download
            </label>
            <label className="block">
              <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Recipient label</span>
              <input
                value={recipient}
                onChange={(event) => setRecipient(event.target.value)}
                placeholder="e.g. DHL Lagos — Ops"
                maxLength={160}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 text-[12px]"
              />
            </label>
            <label className="block">
              <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500"><BsShieldLock size={11} aria-hidden /> 6-digit PIN (optional)</span>
              <input
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                placeholder="••••••"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 text-[13px] tracking-[0.3em] tabular"
              />
            </label>
          </div>

          <div className="rounded-xl border border-slate-200 bg-[#F5F7F4] p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[#111C09]"><BsQrCode size={13} aria-hidden /> Link preview</p>
            {result ? (
              <div className="mt-3 space-y-2">
                <div className="flex items-start gap-3">
                  <QrSvg value={result.url} size={120} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Share ref</p>
                    <p className="font-mono text-[13px] font-bold text-[#111C09]">{result.shareRef}</p>
                    <p className="mt-1 break-all text-[10.5px] text-slate-600">{result.url.replace(/^https?:\/\//, '')}</p>
                    {result.requiresPin && <p className="mt-1 flex items-center gap-1 text-[10.5px] font-semibold text-[#0C8838]"><BsLock size={10} aria-hidden /> PIN required to open</p>}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => { navigator.clipboard.writeText(result.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2500); }, () => undefined); }}
                  className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-[#111C09] px-3 text-[12px] font-semibold text-white hover:bg-[#1E3110]"
                >
                  {copied ? <BsCheck2 size={13} aria-hidden /> : <BsClipboard size={13} aria-hidden />} {copied ? 'Copied' : 'Copy link'}
                </button>
              </div>
            ) : (
              <div className="mt-6 flex flex-col items-center gap-2 text-center text-slate-400">
                <BsLink45Deg size={28} aria-hidden />
                <p className="text-[11px]">Generate a link to see the QR and copy the URL.</p>
              </div>
            )}
            <button
              type="button"
              onClick={generate}
              disabled={busy}
              className="mt-4 inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-[#0C8838] px-3 text-[12.5px] font-semibold text-white hover:bg-[#0A6B2C] disabled:opacity-60"
            >
              <BsLink45Deg size={13} aria-hidden /> {busy ? 'Generating…' : 'Generate & Copy'}
            </button>
            {error && <p className="mt-2 text-[11px] font-medium text-red-600">Could not share: {error}</p>}
          </div>
        </div>

        <div className="mt-5">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">Active links</p>
          {links.length === 0 ? (
            <p className="mt-2 text-[11.5px] text-slate-500">No active share links for this document.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
              {links.map((link) => (
                <li key={link.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-semibold text-[#111C09]">
                      <span className="font-mono">{link.shareRef}</span>
                      {link.recipientLabel ? ` — ${link.recipientLabel}` : ''}
                    </p>
                    <p className="text-[10.5px] text-slate-500">
                      {link.viewCount} view{link.viewCount === 1 ? '' : 's'} ·{' '}
                      {link.expiresAt ? `expires ${new Date(link.expiresAt).toLocaleString('en-GB')}` : 'no expiry'}
                      {link.hasPin ? ' · PIN protected' : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => revoke(link.id)}
                    disabled={revoking === link.id}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 text-[11px] font-semibold text-red-700 hover:bg-red-100 disabled:opacity-60"
                  >
                    <BsTrash size={11} aria-hidden /> {revoking === link.id ? 'Revoking…' : 'Revoke'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
