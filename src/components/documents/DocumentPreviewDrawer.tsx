'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BsBoxArrowUpRight, BsCheck2, BsDownload, BsFileEarmarkPdf, BsPrinter, BsShare, BsXLg } from 'react-icons/bs';

/**
 * Document preview studio.
 *
 * The screen already renders the A4 sheet; this puts it back under a dark
 * surround at true paper proportions — the way it will look printed or handed
 * to a buyer — and adds a PDF tab that streams the branded file from the
 * server, so what you approve is what gets sent.
 *
 * Both tabs show the SAME render: the preview is the server-rendered page
 * passed in as children (no second implementation to drift), and the PDF is the
 * one endpoint the Download button uses.
 *
 * Accessibility follows SlideOverDrawer: `role="dialog"` + `aria-modal`, focus
 * moves in and is restored on close, Esc closes, Tab is trapped, and nothing
 * animates longer than 150ms. On a phone the share button uses the native
 * share sheet instead of a download, because a downloads folder is not
 * reachable from an iOS home-screen session.
 */
export default function DocumentPreviewDrawer({
  title,
  reference,
  preview,
  pdfHref,
  pageHref,
}: {
  title: string;
  reference: string;
  /** The server-rendered A4 sheet, passed through as children. */
  preview: ReactNode;
  /** Streamed PDF endpoint for this exact document. */
  pdfHref: string;
  /** The document page URL (what the share sheet sends). */
  pageHref: string;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'paper' | 'pdf'>('paper');
  const [copied, setCopied] = useState(false);
  const [pdfLoaded, setPdfLoaded] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== 'Tab' || !panel.current) return;
      const focusable = panel.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      // The trigger is the only sensible place for focus to land: `activeElement`
      // is not guaranteed to have been the button (a click by keyboard, or a
      // programmatic open, leaves it elsewhere).
      trigger.current?.focus();
    };
  }, [open, close]);

  async function copyReference() {
    try {
      await navigator.clipboard.writeText(reference);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  async function share() {
    const url = `${window.location.origin}${pageHref}`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: `${title} · ${reference}`, url });
        return;
      } catch {
        // The user dismissed the sheet, or the platform refused it: fall back
        // to the clipboard rather than doing nothing.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  const drawer = open ? (
    <div className="fixed inset-0 z-[130] print:hidden" role="presentation">
      <button
        type="button"
        aria-label="Close preview"
        onClick={close}
        tabIndex={-1}
        className="absolute inset-0 h-full w-full cursor-default bg-[#111C09]/70 backdrop-blur-[2px]"
      />

      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={`${title} preview`}
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 mx-auto flex h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl bg-[#111C09] shadow-2xl outline-none sm:inset-y-0 sm:my-auto sm:h-[92vh] sm:rounded-2xl"
      >
        {/* Header: identity + actions */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#7FC49B]">Preview</p>
            <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-white">{title}</h2>
            <p className="num mt-0.5 truncate text-[11px] text-white/50">{reference}</p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={copyReference}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 px-2.5 text-[11.5px] font-semibold text-white/80 transition-colors duration-150 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00BC60]/50"
            >
              {copied ? <BsCheck2 size={12} aria-hidden /> : <BsFileEarmarkPdf size={12} aria-hidden />}
              {copied ? 'Copied' : 'Copy ref'}
            </button>
            <a
              href={pdfHref}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden h-8 items-center gap-1.5 rounded-lg bg-[#00BC60] px-3 text-[11.5px] font-bold text-[#0D1607] transition-colors duration-150 hover:bg-[#33C97C] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 sm:inline-flex"
            >
              <BsDownload size={12} aria-hidden /> Download PDF
            </a>
            <button
              type="button"
              onClick={share}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-white/70 transition-colors duration-150 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00BC60]/50 sm:hidden"
              aria-label="Share this document"
            >
              <BsShare size={13} aria-hidden />
            </button>
            <button
              type="button"
              onClick={close}
              aria-label="Close preview (Esc)"
              className="grid h-8 w-8 place-items-center rounded-lg text-white/60 transition-colors duration-150 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00BC60]/50"
            >
              <BsXLg size={13} aria-hidden />
            </button>
          </div>
        </header>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-white/10 px-4 sm:px-5" role="tablist" aria-label="Preview mode">
          {([
            ['paper', 'A4 sheet'],
            ['pdf', 'PDF'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={`preview-tab-${key}`}
              aria-selected={tab === key}
              aria-controls={`preview-panel-${key}`}
              onClick={() => setTab(key)}
              className={[
                'relative h-10 px-2.5 text-[12px] font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00BC60]/50',
                tab === key ? 'text-white' : 'text-white/45 hover:text-white/75',
              ].join(' ')}
            >
              {label}
              {tab === key && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-[#00BC60]" aria-hidden />}
            </button>
          ))}
          <span className="ml-auto hidden py-2 text-[10.5px] text-white/35 sm:block">
            A4 · 210 × 297 mm
          </span>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-hidden bg-[#111C09]">
          {tab === 'paper' ? (
            <div
              id="preview-panel-paper"
              role="tabpanel"
              aria-labelledby="preview-tab-paper"
              className="cfo-scrollbar h-full overflow-y-auto px-3 py-4 sm:px-6 sm:py-6"
            >
              {/* The sheet is laid out at its natural width and scaled down to
                  fit on a phone, so the proportions stay A4 rather than the
                  text reflowing into a different document. */}
              <div className="mx-auto w-full max-w-[820px] origin-top scale-[0.94] sm:scale-100">
                <div className="overflow-hidden rounded-md bg-white shadow-[0_18px_50px_rgba(0,0,0,0.45)]">
                  {preview}
                </div>
              </div>
            </div>
          ) : (
            <div
              id="preview-panel-pdf"
              role="tabpanel"
              aria-labelledby="preview-tab-pdf"
              className="relative h-full w-full bg-[#0D1607]"
            >
              {!pdfLoaded && (
                <p className="absolute inset-0 grid place-items-center text-[11.5px] text-white/45">
                  Loading the PDF…
                </p>
              )}
              {/* Same-origin frame: next.config.ts relaxes frame-ancestors to
                  'self' for /api/pdf/** only, so the dashboard can show the very
                  file the download button serves — never a second renderer. */}
              <iframe
                key="pdf"
                src={pdfHref}
                title={`${title} PDF`}
                onLoad={() => setPdfLoaded(true)}
                className="h-full w-full border-0"
              />
            </div>
          )}
        </div>

        {/* Footer: phone-first actions */}
        <footer className="flex items-center gap-2 border-t border-white/10 px-4 py-2.5 sm:px-5">
          <a
            href={pdfHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#00BC60] text-[12.5px] font-bold text-[#0D1607] transition-colors duration-150 hover:bg-[#33C97C] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 sm:hidden"
          >
            <BsDownload size={13} aria-hidden /> Download PDF
          </a>
          <button
            type="button"
            onClick={() => window.print()}
            className="hidden h-9 items-center gap-1.5 rounded-lg border border-white/15 px-3 text-[12px] font-semibold text-white/80 transition-colors duration-150 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00BC60]/50 sm:inline-flex"
          >
            <BsPrinter size={12} aria-hidden /> Print
          </button>
          <a
            href={pageHref}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-semibold text-white/60 transition-colors duration-150 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00BC60]/50 sm:ml-auto"
          >
            Open full page <BsBoxArrowUpRight size={11} aria-hidden />
          </a>
        </footer>
      </div>
    </div>
  ) : null;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(true)}
        className="doc-no-print inline-flex h-9 items-center gap-2 rounded-lg border border-[#2C4418]/25 bg-white px-3.5 text-[12.5px] font-semibold text-[#1E3110] transition-colors duration-150 hover:border-[#2C4418]/50 hover:bg-[#EFF3ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
      >
        <BsFileEarmarkPdf size={13} aria-hidden /> Preview
      </button>
      {open && typeof document !== 'undefined' ? createPortal(drawer, document.body) : null}
    </>
  );
}
