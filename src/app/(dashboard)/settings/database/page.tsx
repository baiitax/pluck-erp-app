import type { Metadata } from 'next';
import { BsCloudDownload, BsDatabaseLock, BsExclamationTriangle, BsFileEarmarkSpreadsheet, BsShieldLock } from 'react-icons/bs';
import PageHeader from '@/components/ui/PageHeader';
import { requireRoleOrRedirect } from '@/lib/session';
import { EXPORT_DATASETS } from '@/lib/database-export-format';
import { backupConfigured } from '@/lib/database-backup';
import { getEdgeDatabaseHealth } from '@/lib/db-health';
import { isCloudflareRuntime } from '@/lib/cloudflare';
import { listBackupObjects } from '@/lib/storage/r2-storage';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Database & Data Exports' };
export const dynamic = 'force-dynamic';

export default async function DatabaseSettingsPage({ searchParams }: { searchParams: Promise<{ backup?: string }> }) {
  await requireRoleOrRedirect(['DIRECTOR']);
  const configured = backupConfigured();
  const onCloudflare = isCloudflareRuntime();
  const edge = await getEdgeDatabaseHealth().catch(() => null);
  const backupNotice = (await searchParams).backup;
  let backupRecords: Array<{ id: string; r2Key: string; sha256: string; sizeBytes: bigint; status: string; createdAt: Date }> = [];
  try {
    backupRecords = await db.backupArchiveRecord.findMany({ orderBy: { createdAt: 'desc' }, take: 20 });
  } catch {
    backupRecords = [];
  }
  const r2BackupObjects = await listBackupObjects().catch(() => []);
  return (
    <div className="space-y-6 pb-10">
      <PageHeader eyebrow="Director · Data governance" title="Database & data exports" description="Manage sensitive company data with care. Exports are restricted to directors and recorded in the audit log." />
      {backupNotice ? <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm font-bold text-emerald-950" role="status">{backupNotice === 'triggered' ? 'Backup requested — the pg_dump container/GH workflow will encrypt and upload to R2; the ledger below updates when the archive lands.' : backupNotice === 'unconfigured' ? 'Manual trigger is not configured (BACKUP_TRIGGER_WEBHOOK_URL / CRON_SECRET). Scheduled backups still run every 6 hours.' : backupNotice === 'password-failed' ? 'Password verification failed. The attempt was recorded in the audit log.' : 'Backup trigger could not be completed. Scheduled backups are unaffected.'}</div> : null}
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
      <div className="grid gap-4 md:grid-cols-2">
        <section className="cfo-card p-5"><div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-bold text-cfo-ink"><BsDatabaseLock aria-hidden /> Cloudflare edge runtime</h3><span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600">{onCloudflare ? 'WORKERS + HYPERDRIVE' : 'NODE RUNTIME'}</span></div>
        {edge ? (
          <dl className="mt-3 space-y-1.5 text-sm leading-6 text-cfo-muted">
            <div className="flex justify-between gap-4"><dt>PostgreSQL (SELECT 1)</dt><dd className="font-bold text-cfo-ink">{edge.latencyMs === null ? 'UNREACHABLE' : `${edge.latencyMs} ms`}{edge.database ? ` · ${edge.database}` : ''}</dd></div>
            <div className="flex justify-between gap-4"><dt>Hyperdrive binding</dt><dd className="font-bold text-cfo-ink">{edge.hyperdriveBound ? 'BOUND (caching disabled)' : 'NOT BOUND'}</dd></div>
            <div className="flex justify-between gap-4"><dt>Visible connections / blocked locks</dt><dd className="font-bold text-cfo-ink">{edge.visibleConnections ?? '—'} / {edge.blockedLocks ?? '—'}</dd></div>
            <div className="flex justify-between gap-4"><dt>Quarantined IPs (active)</dt><dd className="font-bold text-cfo-ink">{edge.quarantinedIps ?? '—'}</dd></div>
            <div className="flex justify-between gap-4"><dt>Critical triggers</dt><dd className="font-bold text-cfo-ink">{edge.triggersPresent.length ? edge.triggersPresent.join(', ') : '—'}</dd></div>
            <div className="flex justify-between gap-4"><dt>Worst dead tuples</dt><dd className="font-bold text-cfo-ink">{edge.bloatTop[0] ? `${edge.bloatTop[0].table}: ${edge.bloatTop[0].deadTuples.toLocaleString()}` : '—'}</dd></div>
          </dl>
        ) : <p className="mt-3 text-sm leading-6 text-cfo-muted">Edge health probes unavailable.</p>}
        <p className="mt-3 text-xs leading-5 text-cfo-muted">Workers have no writable disk and no local vault file: connection strings live in the Hyperdrive binding and rotate with <code>wrangler hyperdrive update &lt;id&gt; --origin-connection-string … --caching-disabled</code>; secrets rotate with <code>wrangler secret put</code>. Probes refresh on every page load ({edge?.checkedAt ?? '—'}).</p></section>
        <section className="cfo-card p-5"><div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-bold text-cfo-ink"><BsShieldLock aria-hidden /> Encrypted R2 backup ledger</h3><span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-600">{r2BackupObjects.length} OBJECT{r2BackupObjects.length === 1 ? '' : 'S'} IN R2</span></div>
        <p className="mt-3 text-sm leading-6 text-cfo-muted">pg_dump archives encrypted with age (<code>.dump.age</code> + sha256) in the backups bucket, written by the backup container / GitHub workflow every 6 hours and verified by isolated restore drills. The in-app pg_dump download above is unavailable on Workers by design.</p>
        {backupRecords.length ? (
          <ul className="mt-3 space-y-1.5 text-xs leading-5 text-cfo-muted">{backupRecords.map((rec) => <li key={rec.id} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-1.5"><span className="font-mono">{rec.r2Key}</span><span>{rec.status} · {rec.sizeBytes.toString()} B · sha256 {rec.sha256.slice(0, 12)}… · {rec.createdAt.toISOString().slice(0, 19).replace('T', ' ')}</span></li>)}</ul>
        ) : <p className="mt-3 text-xs font-medium text-amber-800">No archives recorded yet. The first scheduled run (or a manual trigger) writes the first ledger row here.</p>}
        <form action="/api/director/backup-trigger" method="post" className="mt-4 space-y-3"><label className="block text-xs font-bold text-cfo-ink">Confirm your password to trigger a backup now<input type="password" name="password" autoComplete="current-password" required maxLength={1024} className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal" /></label><button type="submit" className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-900"><BsCloudDownload aria-hidden /> Trigger encrypted backup</button></form></section>
      </div>
    </div>
  );
}
