'use client';

import { useState } from 'react';
import { BsCheck2, BsCloudArrowUp, BsCopy } from 'react-icons/bs';

/**
 * "Create share link" — archives this exact render in R2 and copies the link.
 *
 * The live page link needs the recipient to hold a session; the snapshot does
 * not, which is the point: a buyer or a bank can open it with no account, and it
 * keeps working while the app container is asleep or redeploying.
 */
export default function ShareSnapshotButton({ type, id }: { type: string; id: string }) {
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/documents/${encodeURIComponent(type)}/${encodeURIComponent(id)}/share`,
        { method: 'POST', headers: { accept: 'application/json' } },
      );
      const body = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!response.ok || !body.url) {
        setError(body.error ?? `HTTP ${response.status}`);
        return;
      }
      setUrl(body.url);
      await navigator.clipboard.writeText(body.url).then(
        () => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2500);
        },
        () => undefined,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'FAILED');
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!url) return;
    await navigator.clipboard.writeText(url).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      },
      () => undefined,
    );
  }

  return (
    <div className="doc-no-print flex flex-col items-end gap-2">
      <button
        type="button"
        onClick={create}
        disabled={busy}
        className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50 disabled:opacity-60"
      >
        <BsCloudArrowUp size={13} aria-hidden />
        {busy ? 'Filing snapshot…' : 'Create share link'}
      </button>

      {url ? (
        <div className="flex max-w-[22rem] items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5">
          <a href={url} target="_blank" rel="noreferrer" className="truncate text-[11.5px] font-medium text-emerald-900 underline decoration-emerald-400 underline-offset-2">
            {url.replace(/^https?:\/\//, '')}
          </a>
          <button type="button" onClick={copy} aria-label="Copy share link" className="text-emerald-800 hover:text-emerald-950">
            {copied ? <BsCheck2 size={12} aria-hidden /> : <BsCopy size={12} aria-hidden />}
          </button>
        </div>
      ) : null}

      {url ? (
        <p className="max-w-[22rem] text-right text-[10.5px] leading-relaxed text-slate-500">
          Read-only snapshot, filed {new Date().toLocaleString('en-NG')}. No sign-in needed; a new link is a new snapshot.
        </p>
      ) : null}

      {error ? (
        <p className="max-w-[22rem] text-right text-[10.5px] font-medium text-red-600">Could not file: {error}</p>
      ) : null}
    </div>
  );
}
