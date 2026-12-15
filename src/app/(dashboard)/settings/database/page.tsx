import type { Metadata } from 'next';
import { BsCloudDownload, BsDatabaseLock, BsExclamationTriangle, BsFileEarmarkSpreadsheet, BsShieldLock } from 'react-icons/bs';
import PageHeader from '@/components/ui/PageHeader';
import { requireRoleOrRedirect } from '@/lib/session';
import { EXPORT_DATASETS } from '@/lib/database-export-format';
import { backupConfigured } from '@/lib/database-backup';

export const metadata: Metadata = { title: 'Database & Data Exports' };
export const dynamic = 'force-dynamic';

export default async function DatabaseSettingsPage() {
  await requireRoleOrRedirect(['DIRECTOR']);
  const configured = backupConfigured();
  return (
    <div className="space-y-6 pb-10">
      <PageHeader eyebrow="Director · Data governance" title="Database & data exports" description="Manage sensitive company data with care. Exports are restricted to directors and recorded in the audit log." />
      <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm leading-6 text-amber-950" role="status">
        <div className="flex items-center gap-2 font-bold"><BsExclamationTriangle aria-hidden /> Reset remains blocked</div>
        <p className="mt-1">A full backup must be independently restored and verified before any reset. JSON and CSV exports cover selected datasets only; they cannot restore the database.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="cfo-card p-5 lg:col-span-2">
          <div className="flex items-start gap-3"><div className="rounded-xl bg-emerald-50 p-3 text-emerald-700"><BsFileEarmarkSpreadsheet size={20} aria-hidden /></div><div><p className="text-[10px] font-bold uppercase tracking-widest text-emerald-700">Available now</p><h3 className="mt-1 text-lg font-bold text-cfo-ink">Download business data</h3><p className="mt-1 text-sm leading-6 text-cfo-muted">Download one dataset at a time in JSON or spreadsheet-safe CSV. Files may contain confidential customer, supplier and financial information.</p></div></div>
          <form action="/api/director/database-export" method="post" className="mt-6 grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <label className="text-xs font-bold text-cfo-ink">Dataset<select name="dataset" className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal" defaultValue="products">{Object.entries(EXPORT_DATASETS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <label className="text-xs font-bold text-cfo-ink">Format<select name="format" className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal" defaultValue="json"><option value="json">JSON</option><option value="csv">CSV</option></select></label>
            <button type="submit" className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-800 px-5 py-3 text-xs font-bold text-white hover:bg-emerald-900"><BsCloudDownload aria-hidden /> Download</button>
          </form>
          <p className="mt-4 text-xs leading-5 text-cfo-muted">Maximum 10,000 rows or 8 MB per file. User profiles, password hashes, reset tokens and audit history are excluded. CSV cells that resemble spreadsheet formulas are prefixed for safety.</p>
        </section>
        <section className="cfo-card p-5"><div className="inline-flex rounded-xl bg-slate-100 p-3 text-slate-700"><BsShieldLock size={20} aria-hidden /></div><p className="mt-4 text-[10px] font-bold uppercase tracking-widest text-slate-500">Director only</p><h3 className="mt-1 text-lg font-bold text-cfo-ink">Handle with care</h3><p className="mt-2 text-sm leading-6 text-cfo-muted">Keep downloaded files private and delete local copies when no longer needed. Every successful export is logged.</p></section>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <section className="cfo-card p-5"><div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-bold text-cfo-ink"><BsDatabaseLock aria-hidden /> PostgreSQL backup</h3><span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600">{configured ? 'CONFIGURED' : 'SETUP REQUIRED'}</span></div><p className="mt-3 text-sm leading-6 text-cfo-muted">Download a PostgreSQL custom-format archive. It contains sensitive account and business data and is not verified until independently restored. Maximum 3 MB; larger backups require a dedicated service.</p>{configured ? <form action="/api/director/database-backup" method="post" className="mt-4 space-y-3"><label className="block text-xs font-bold text-cfo-ink">Confirm your password<input type="password" name="password" autoComplete="current-password" required maxLength={1024} className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal" /></label><button type="submit" className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-900"><BsCloudDownload aria-hidden /> Download backup</button></form> : <p className="mt-3 text-xs font-medium text-amber-800">Administrator setup: configure a verified direct database URL, enable backup downloads and install compatible pg_dump in the runtime.</p>}</section>
        <section className="cfo-card p-5"><div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-bold text-cfo-ink"><BsExclamationTriangle aria-hidden /> Reset business data</h3><span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-bold text-amber-800">BLOCKED</span></div><p className="mt-3 text-sm leading-6 text-cfo-muted">Reset is unavailable until a full backup has passed an isolated restore test. The intended scope preserves users, reset tokens and audit history. No data is deleted from this page.</p></section>
      </div>
    </div>
  );
}
