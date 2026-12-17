import type { Metadata } from 'next';

import { FarmHero, FarmStat, FarmSubnav } from '@/components/farm/FarmNav';
import { completeVaccinationAction } from '@/actions/farm';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import Pill from '@/components/ui/Pill';
import { db } from '@/lib/db';
import { requireFarmOrRedirect, sessionCan } from '@/lib/session';
import { resolveFarmScope } from '@/lib/farm-scope';

export const metadata: Metadata = { title: 'Health & Biosecurity' };

export default async function HealthPage() {
  const session = await requireFarmOrRedirect();
  const scope = await resolveFarmScope(session);
  const canCapture = sessionCan(session, 'farm.capture');
  const siteWhere = scope.allSites ? {} : { farmSiteId: { in: scope.siteIds } };

  const [flocks, houses, vaccinations] = await Promise.all([
    db.flockBatch.findMany({ where: siteWhere, include: { farmSite: { select: { siteCode: true } } }, orderBy: { intakeDate: 'desc' } }),
    db.poultryHouse.findMany({ where: scope.allSites ? { isActive: true } : { farmSiteId: { in: scope.siteIds }, isActive: true }, include: { farmSite: { select: { siteCode: true } } }, orderBy: [{ farmSiteId: 'asc' }, { houseCode: 'asc' }] }),
    db.vaccinationSchedule.findMany({
      where: { flockBatch: siteWhere },
      include: { flockBatch: { select: { batchRef: true, withdrawalUntilDate: true } } },
      orderBy: { scheduledDate: 'asc' },
      take: 200,
    }),
  ]);

  const lockedFlocks = flocks.filter((f) => f.withdrawalUntilDate && f.withdrawalUntilDate >= new Date());
  const today = new Date();
  const upcoming = vaccinations.filter((v) => String(v.status) === 'UPCOMING').length;
  const overdue = vaccinations.filter((v) => String(v.status) === 'UPCOMING' && v.scheduledDate < today).length;
  const quarantineHouses = houses.filter((h) => String(h.biosecurityStatus) === 'QUARANTINE').length;

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Health & Biosecurity"
        subtitle="Vaccination schedule, withdrawal locks and house biosecurity state. Completing a vaccination with a withdrawal window pushes the flock’s lock forward and blocks commercial bird and medicated-egg sales until it elapses."
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6"><FarmSubnav current="/farm/health" /></div>
      </FarmHero>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="Vaccinations scheduled" value={String(vaccinations.length)} />
        <FarmStat label="Upcoming / overdue" value={`${upcoming} / ${overdue}`} tone={overdue > 0 ? 'warn' : 'neutral'} />
        <FarmStat label="Withdrawal locks active" value={String(lockedFlocks.length)} tone={lockedFlocks.length > 0 ? 'warn' : 'neutral'} />
        <FarmStat label="Houses in quarantine" value={String(quarantineHouses)} tone={quarantineHouses > 0 ? 'bad' : 'neutral'} />
      </section>

      {/* Withdrawal locks */}
      {lockedFlocks.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-amber-300 bg-amber-50">
          <header className="border-b border-amber-200 px-4 py-2.5"><h2 className="text-[13px] font-bold text-amber-900">Active withdrawal locks</h2></header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Batch</th><th>Site</th><th>Locked until</th><th className="text-right">Days remaining</th></tr></thead>
              <tbody>
                {lockedFlocks.map((f) => {
                  const until = f.withdrawalUntilDate!;
                  const days = Math.ceil((until.getTime() - today.getTime()) / 86_400_000);
                  return (
                    <tr key={f.id}>
                      <td className="font-mono text-[11px] font-semibold">{f.batchRef}</td>
                      <td>{f.farmSite.siteCode}</td>
                      <td>{until.toLocaleDateString('en-GB')}</td>
                      <td className="cfo-num">{Math.max(0, days)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Vaccination schedule */}
      <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
        <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Vaccination schedule</h2></header>
        {vaccinations.length === 0 ? <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No vaccination records yet.</p> : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Batch</th><th>Vaccine</th><th className="text-right">Target age (days)</th><th>Scheduled</th><th className="text-right">Withdrawal days</th><th>Status</th>{canCapture && <th>Action</th>}</tr></thead>
              <tbody>
                {vaccinations.map((v) => (
                  <tr key={v.id}>
                    <td className="font-mono text-[11px]">{v.flockBatch.batchRef}</td>
                    <td>{v.vaccineName}</td>
                    <td className="cfo-num">{v.targetAgeDays}</td>
                    <td>{v.scheduledDate.toLocaleDateString('en-GB')}</td>
                    <td className="cfo-num">{v.withdrawalDaysApplied}</td>
                    <td><Pill status={String(v.status)} /></td>
                    {canCapture && (
                      <td>
                        {String(v.status) === 'UPCOMING' ? (
                          <FormShell action={completeVaccinationAction} className="flex items-end gap-1.5">
                            <input type="hidden" name="vaccinationId" value={v.id} />
                            <input type="hidden" name="dosesAdministered" value={v.flockBatch ? 0 : 0} />
                            <Field label="Done"><TextInput name="completedDate" type="date" required defaultValue={new Date().toISOString().slice(0, 10)} className="w-28" /></Field>
                            <Field label="Withdraw d"><TextInput name="withdrawalDaysApplied" type="number" min={0} step={1} defaultValue={v.withdrawalDaysApplied} className="w-16" /></Field>
                            <SubmitButton>Complete</SubmitButton>
                          </FormShell>
                        ) : <span className="text-[11px] text-[#5F6B57]">Done</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* House biosecurity */}
      <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
        <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">House biosecurity state</h2></header>
        {houses.length === 0 ? <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No houses registered.</p> : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Site</th><th>House</th><th>Type</th><th className="text-right">Capacity</th><th className="text-right">Current birds</th><th>Biosecurity</th></tr></thead>
              <tbody>
                {houses.map((h) => (
                  <tr key={h.id}>
                    <td>{h.farmSite.siteCode}</td>
                    <td className="font-mono text-[11px]">{h.houseCode} — {h.name}</td>
                    <td className="text-[11.5px]">{String(h.houseType).replaceAll('_', ' ')}</td>
                    <td className="cfo-num">{h.birdCapacity.toLocaleString()}</td>
                    <td className="cfo-num">{h.currentBirdCount.toLocaleString()}</td>
                    <td><Pill status={String(h.biosecurityStatus)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
