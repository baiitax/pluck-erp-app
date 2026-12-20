'use client';

import { useState } from 'react';
import { BsShare } from 'react-icons/bs';

import ShareDocumentDialog from '@/components/documents/ShareDocumentDialog';

/**
 * "Share document" — opens the branded share studio for one document.
 *
 * The studio (minted link, expiry / PDF / PIN options, active links, revoke) is
 * `ShareDocumentDialog`; this wrapper is only the trigger and the mount point,
 * so any page that knows a `(kind, sourceId)` can drop in one button and get
 * the whole sharing flow without holding dialog state itself.
 */
export default function ShareDocumentButton({
  kind,
  sourceId,
  title,
  label = 'Share document',
  className,
}: {
  kind: string;
  sourceId: string;
  title: string;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          className ??
          'doc-no-print inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50'
        }
      >
        <BsShare size={12} aria-hidden />
        {label}
      </button>
      {open && (
        <ShareDocumentDialog
          open={open}
          onClose={() => setOpen(false)}
          kind={kind}
          sourceId={sourceId}
          title={title}
        />
      )}
    </>
  );
}
