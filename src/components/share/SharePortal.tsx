'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BsCheck2, BsClipboard, BsDownload, BsLink45Deg, BsLock, BsMoonStars, BsPrinter, BsShieldCheck, BsSun, BsShare, BsXLg,
} from 'react-icons/bs';

/**
 * SharePortal — the recipient-side viewer for a branded /share/[token] link.
 *
 * Client-side chrome over a server-rendered A4 sheet (passed in as children),
 * so the recipient sees exactly the paper the sender filed. Features:
 *
 *   · sticky dark canopy bar (bg-[#111C09]/95) with the share ref, recipient
 *     label and the dossier tabs;
 *   · zoom 75–150 % + Fit Width;
 *   · dark / paper-toggle backdrop;
 *   · Verify Authenticity drawer;
 *   · Copy Link, Print A4, Download PDF (when the link allows it), native Share;
 *   · below the `md` breakpoint the sheet flips between "Smart Mobile View"
 *     and "Official A4 Letterhead" — the latter scales by ResizeObserver to
 *     `(viewportWidth - 24) / 794` so the sheet fits the phone.
 */

const A4_WIDTH = 794;

export interface SharePortalProps {
  shareRef: string;
  title: string;
  recipientLabel: string | null;
  allowPdfDownload: boolean;
  pdfHref: string;
  expiresAtIso: string | null;
  createdAtIso: string;
  viewCount: number;
  /** Verification facts for the Authenticity drawer. */
  authenticity: {
    documentRef: string;
    issuedBy: string;
    documentKind: string;
    sourceEntityType: string;
    sourceEntityId: string;
    tokenFingerprint: string;
    contentHash: string;
  };
  /** The server-rendered A4 sheet. */
  children: ReactNode;
}

type ZoomMode = 'FIT' | number;

export default function SharePortal({
  shareRef, title, recipientLabel, allowPdfDownload, pdfHref, expiresAtIso, createdAtIso, viewCount, authenticity, children,
}: SharePortalProps) {
  const [zoom, setZoom] = useState<ZoomMode>('FIT');
  const [dark, setDark] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mobileAsA4, setMobileAsA4] = useState(false);
  const [fitScale, setFitScale] = useState(1);
  const paperWrap = useRef<HTMLDivElement>(null);
  const mobileWrap = useRef<HTMLDivElement>(null);

  // Fit the A4 sheet (794 px) into the content column. Onward of 794 px the
  // scale is 1; below that it shrinks to the container width.
  useEffect(() => {
    const el = paperWrap.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const width = el.clientWidth;
      setFitScale(Math.min(1, Math.max(0.5, width / A4_WIDTH)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // On the smart-mobile view the sheet is scaled to (viewportWidth - 24) / 794.
  const [mobileScale, setMobileScale] = useState(1);
  useEffect(() => {
    if (!mobileAsA4) return;
    const resize = () => setMobileScale(Math.max(0.4, (window.innerWidth - 24) / A4_WIDTH));
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [mobileAsA4]);

  const scale = zoom === 'FIT' ? fitScale : zoom / 100;
  const zoomPct = zoom === 'FIT' ? Math.round(fitScale * 100) : zoom;

  const expiresLabel = useMemo(() => (expiresAtIso ? new Date(expiresAtIso).toLocaleString('en-GB') : 'No expiry'), [expiresAtIso]);

  async function copyLink() {
    await navigator.clipboard.writeText(window.location.href).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), 2200); },
      () => undefined,
    );
  }

  async function share() {
    const payload = { title, text: `${title} — ${authenticity.documentRef} (ref ${shareRef})`, url: window.location.href };
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try { await navigator.share(payload); return; } catch { /* fall through to copy */ }
    }
    await copyLink();
  }

  return (
    <div className={dark ? 'min-h-screen bg-[#0E150A] text-slate-100' : 'min-h-screen bg-[#F5F7F4] text-slate-900'} data-share-portal="true">
      <style>{`
        @media print {
          @page { size: A4; margin: 0; }
          .sp-no-print { display: none !important; }
          body { background: #FFFFFF !important; }
          .sp-paper { transform: none !important; width: ${A4_WIDTH}px !important; }
          .sp-grid { display: block !important; }
        }
      `}</style>

      {/* ---- sticky canopy bar ---------------------------------------------- */}
      <header className="sp-no-print sticky top-0 z-40 flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#111C09]/95 px-3 py-2.5 text-white backdrop-blur-md sm:gap-3 sm:px-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[10px] font-bold uppercase tracking-[0.18em] text-[#7FD79A]">Pluck Agro Allied Limited</p>
          <p className="truncate text-[13px] font-bold leading-tight">{title}</p>
          <p className="truncate font-mono text-[10px] text-slate-400">{shareRef}{recipientLabel ? ` · ${recipientLabel}` : ''} · {expiresLabel}</p>
        </div>

        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => setZoom((z) => (z === 'FIT' ? 100 : typeof z === 'number' ? Math.max(75, z - 25) : 75))} className="sp-no-print h-8 rounded-lg border border-white/15 px-2 text-[11px] font-semibold text-slate-200 hover:bg-white/10" aria-label="Zoom out">−</button>
          <span className="w-12 text-center font-mono text-[11px] text-slate-300">{zoomPct}%</span>
          <button type="button" onClick={() => setZoom((z) => (z === 'FIT' ? 100 : typeof z === 'number' ? Math.min(150, z + 25) : 125))} className="sp-no-print h-8 rounded-lg border border-white/15 px-2 text-[11px] font-semibold text-slate-200 hover:bg-white/10" aria-label="Zoom in">+</button>
          <button type="button" onClick={() => setZoom('FIT')} className={`sp-no-print h-8 rounded-lg border px-2 text-[11px] font-semibold ${zoom === 'FIT' ? 'border-[#0C8838] bg-[#0C8838]/25 text-white' : 'border-white/15 text-slate-200 hover:bg-white/10'}`}>Fit Width</button>
        </div>

        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => setDark((v) => !v)} className="sp-no-print grid h-8 w-8 place-items-center rounded-lg border border-white/15 text-slate-200 hover:bg-white/10" aria-label={dark ? 'Switch to paper' : 'Switch to dark'} title={dark ? 'Paper' : 'Dark'}>
            {dark ? <BsSun size={13} /> : <BsMoonStars size={13} />}
          </button>
          <button type="button" onClick={() => setVerifyOpen(true)} className="sp-no-print inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 px-2.5 text-[11px] font-semibold text-slate-200 hover:bg-white/10">
            <BsShieldCheck size={12} aria-hidden /> Verify
          </button>
          <button type="button" onClick={copyLink} className="sp-no-print inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 px-2.5 text-[11px] font-semibold text-slate-200 hover:bg-white/10">
            {copied ? <BsCheck2 size={12} aria-hidden /> : <BsClipboard size={12} aria-hidden />} {copied ? 'Copied' : 'Copy Link'}
          </button>
          <button type="button" onClick={() => window.print()} className="sp-no-print inline-flex h-8 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-[11px] font-semibold text-white hover:bg-white/20">
            <BsPrinter size={12} aria-hidden /> Print A4
          </button>
          {allowPdfDownload ? (
            <a href={pdfHref} className="sp-no-print inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#0C8838] px-2.5 text-[11px] font-semibold text-white hover:bg-[#0A6B2C]">
              <BsDownload size={12} aria-hidden /> Download PDF
            </a>
          ) : null}
          <button type="button" onClick={share} className="sp-no-print grid h-8 w-8 place-items-center rounded-lg border border-white/15 text-slate-200 hover:bg-white/10" aria-label="Share link" title="Share">
            <BsShare size={13} />
          </button>
        </div>
      </header>

      {/* ---- mobile view toggle (< md) -------------------------------------- */}
      <div className="sp-no-print flex justify-center gap-2 px-3 py-2 md:hidden">
        <button
          type="button"
          onClick={() => setMobileAsA4(false)}
          className={`h-8 rounded-full px-3 text-[11px] font-semibold ${!mobileAsA4 ? 'bg-[#111C09] text-white' : 'border border-slate-300 bg-white text-slate-600'}`}
        >
          Smart Mobile View
        </button>
        <button
          type="button"
          onClick={() => setMobileAsA4(true)}
          className={`h-8 rounded-full px-3 text-[11px] font-semibold ${mobileAsA4 ? 'bg-[#111C09] text-white' : 'border border-slate-300 bg-white text-slate-600'}`}
        >
          Official A4 Letterhead
        </button>
      </div>

      {/* ---- the document ---------------------------------------------------- */}
      <main className="sp-no-print-none px-3 py-4 sm:px-6">
        {/* Desktop / fit-width paper */}
        <div ref={paperWrap} className="hidden justify-center md:flex" style={{ overflow: 'hidden' }}>
          <div
            className="sp-paper origin-top"
            style={{ transform: `scale(${scale})`, transformOrigin: 'top center', width: `${A4_WIDTH}px`, marginBottom: `${Math.max(0, (scale - 1) * 1123)}px`, boxShadow: dark ? '0 10px 40px rgba(0,0,0,.45)' : '0 8px 30px rgba(17,28,9,.12)' }}
          >
            {children}
          </div>
        </div>

        {/* Smart mobile view: a single readable column, then A4 on request */}
        <div className="md:hidden">
          {!mobileAsA4 ? (
            <div className="mx-auto w-full max-w-[520px] rounded-2xl bg-white p-1 shadow-[0_8px_24px_rgba(17,28,9,.10)]">
              <div ref={mobileWrap} style={{ overflow: 'hidden' }}>
                <div style={{ transform: `scale(${mobileScale})`, transformOrigin: 'top left', width: `${A4_WIDTH}px` }}>
                  {children}
                </div>
              </div>
            </div>
          ) : (
            <div className="mx-auto w-full" ref={paperWrap}>
              <div
                className="sp-paper origin-top"
                style={{ transform: `scale(${Math.max(0.4, (typeof window !== 'undefined' ? window.innerWidth - 24 : 360) / A4_WIDTH)})`, transformOrigin: 'top left', width: `${A4_WIDTH}px` }}
              >
                {children}
              </div>
            </div>
          )}
        </div>
      </main>

      {/* ---- footer ---------------------------------------------------------- */}
      <footer className="sp-no-print px-3 pb-6 pt-2 text-center text-[10.5px] text-slate-500">
        <p>Official ERP document · Pluck Agro Allied Limited · contact us at: hello@pluckagroallied.com</p>
        <p className="mt-0.5">Issued {new Date(createdAtIso).toLocaleString('en-GB')} · {viewCount} view{viewCount === 1 ? '' : 's'} · ref {shareRef}</p>
      </footer>

      {/* ---- Verify Authenticity drawer -------------------------------------- */}
      {verifyOpen && (
        <div className="sp-no-print fixed inset-0 z-[150]" role="presentation">
          <button type="button" aria-label="Close verification" onClick={() => setVerifyOpen(false)} className="absolute inset-0 h-full w-full cursor-default bg-slate-950/40 backdrop-blur-[2px]" />
          <aside role="dialog" aria-modal="true" aria-label="Verify authenticity" className="absolute right-0 top-0 flex h-full w-[min(380px,90vw)] flex-col overflow-y-auto bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#0C8838]">Verify authenticity</p>
                <h2 className="mt-0.5 text-[15px] font-bold text-[#111C09]">{shareRef}</h2>
              </div>
              <button type="button" onClick={() => setVerifyOpen(false)} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100"><BsXLg size={15} /></button>
            </div>
            <p className="mt-3 text-[11.5px] leading-relaxed text-slate-600">
              This document was issued by Pluck Agro Allied Limited through its ERP. The reference below can be matched against the company register without revealing the link secret.
            </p>
            <dl className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200 text-[11.5px]">
              {[
                ['Document reference', authenticity.documentRef],
                ['Document kind', authenticity.documentKind],
                ['Source entity', `${authenticity.sourceEntityType} · ${authenticity.sourceEntityId}`],
                ['Issued by', authenticity.issuedBy],
                ['Token fingerprint', authenticity.tokenFingerprint],
                ['Content hash', authenticity.contentHash],
                ['Expires', expiresLabel],
              ].map(([label, value]) => (
                <div key={label} className="flex items-baseline justify-between gap-3 px-3 py-2">
                  <dt className="text-slate-500">{label}</dt>
                  <dd className="max-w-[60%] break-all text-right font-mono text-[10.5px] text-[#111C09]">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 flex items-start gap-2 rounded-lg bg-[#F0F8F4] p-3 text-[10.5px] leading-relaxed text-[#1E3110]">
              <BsLock size={12} className="mt-0.5 shrink-0" aria-hidden />
              The token fingerprint is the first 12 characters of the SHA-256 of the link token. A changed fingerprint means a different link.
            </p>
          </aside>
        </div>
      )}
    </div>
  );
}
