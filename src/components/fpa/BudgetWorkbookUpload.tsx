'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { toast } from '@/components/ui/ToastViewport';

/**
 * Budget workbook upload — attaches an .xlsx to a DRAFT budget header and posts
 * it to /api/accounting/budgets/import. A "Validate" pass hits the same endpoint
 * with `?dryRun=1` so an accountant can see row-level errors before committing.
 */
export default function BudgetWorkbookUpload({
  budgetHeaderId,
  compact = false,
}: {
  budgetHeaderId: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [fileName, setFileName] = useState('');

  const post = (dryRun: boolean) => {
    const file = inputRef.current?.files?.[0];
    if (!file) {
      toast({ message: 'No file selected', detail: 'Choose a budget .xlsx workbook first.', tone: 'info' });
      return;
    }
    startTransition(async () => {
      const body = new FormData();
      body.set('budgetHeaderId', budgetHeaderId);
      body.set('file', file);
      const res = await fetch(`/api/accounting/budgets/import?budgetHeaderId=${encodeURIComponent(budgetHeaderId)}${dryRun ? '&dryRun=1' : ''}`, {
        method: 'POST',
        body,
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean; error?: string; written?: string; rows?: number; errors?: Array<{ excelRow: number; message: string }>;
      };
      if (!res.ok || json.ok === false) {
        const firstErr = json.errors?.[0];
        toast({
          message: dryRun ? 'Validation failed' : 'Import failed',
          detail: json.error ?? (firstErr ? `Excel row ${firstErr.excelRow}: ${firstErr.message}` : 'The workbook could not be imported.'),
          tone: 'error',
        });
        return;
      }
      if (dryRun) {
        toast({ message: 'Workbook validates', detail: `${json.rows ?? 0} budget row${json.rows === 1 ? '' : 's'} ready to import.`, tone: 'success' });
        return;
      }
      toast({ message: 'Budget imported', detail: json.written ?? 'The workbook was written into the draft budget.', tone: 'success' });
      router.refresh();
    });
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${compact ? '' : 'rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2'}`}>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(e) => setFileName(e.target.files?.[0]?.name ?? '')}
        className="max-w-[200px] text-[11px] text-cfo-muted file:mr-2 file:rounded-md file:border file:border-cfo-line file:bg-white file:px-2 file:py-1 file:text-[11px] file:font-semibold file:text-cfo-ink"
      />
      <button
        type="button"
        onClick={() => post(true)}
        disabled={pending || !fileName}
        className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-semibold text-cfo-ink hover:bg-cfo-surface-2 disabled:opacity-50"
      >
        Validate
      </button>
      <button
        type="button"
        onClick={() => post(false)}
        disabled={pending || !fileName}
        className="rounded-lg bg-[#0C8838] px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
      >
        {pending ? 'Uploading…' : 'Import workbook'}
      </button>
      <a
        href={`/api/accounting/budgets/template?budgetHeaderId=${encodeURIComponent(budgetHeaderId)}`}
        className="text-[11px] font-semibold text-[#0C8838] underline-offset-2 hover:underline"
      >
        Download template
      </a>
    </div>
  );
}
