import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { FarmHero, FarmStat, FarmSubnav } from '@/components/farm/FarmNav';
import FarmDocPreview from '@/components/farm/FarmDocPreview';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import ActionButton from '@/components/ui/ActionButton';
import { approveFlockIntakeAction, transferToPointOfLayAction } from '@/actions/farm';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { sessionCan, requireFarmOrRedirect } from '@/lib/session';
import { resolveFarmScope, scopeIncludes } from '@/lib/farm-scope';
import { eggsToCrates } from '@/services/poultry-engine';

export const metadata: Metadata = { title: 'Flock Batch' };

export default async function FlockDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireFarmOrRedirect();
  const { id } = await params;
  const scope = await resolveFarmScope(session);

  const flock = await db.flockBatch.findUnique({
    where: { id },
    include: {
      farmSite: { select: { siteCode: true, name: true } },
      poultryHouse: { select: { name: true, houseCode: true } },
      createdBy: { select: { fullName: true } },
      approvedBy: { select: { fullName: true } },
      dailyLogs: { orderBy: { logDate: 'desc' }, take: 30 },
      eggCollections: { orderBy: { collectionDate: 'desc' }, take: 30 },
      vaccinations: { orderBy: { scheduledDate: 'asc' } },
    },
  });
  if (!flock) notFound();
  if (!scopeIncludes(scope, flock.farmSiteId)) notFound();

  const canApprove = sessionCan(session, 'farm.approve');
  const totalEggs = flock.eggCollections.reduce((a, e) => a + e.totalEggsCollected, 0);
  const crates = eggsToCrates(totalEggs);
  const feedKg = flock.dailyLogs.reduce((a, l) => a.plus(toDecimal(l.feedConsumedKg)), toDecimal(0));
  const mortalityPct = flock.initialBirdCount > 0
    ? toDecimal(flock.cumulativeMortality + flock.cumulativeCulled).div(flock.initialBirdCount).times(100).toFixed(2)
    : '0.00';
  const residualFloor = moneyNGN(toDecimal(flock.residualValuePerBirdNgn).times(flock.currentLiveBirds), { code: false });

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title={`Flock ${flock.batchRef}`}
        subtitle={`${flock.breedName} · ${flock.flockType} · ${flock.poultryHouse.name} (${flock.farmSite.name}) · intake ${flock.intakeDate.toLocaleDateString('en-GB')}`}
        badge={<span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white ring-1 ring-inset ring-white/20">{String(flock.status).replaceAll('_', ' ')}</span>}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-5 py-3 sm:px-6">
          <FarmSubnav current="/farm/flocks" />
          <FarmDocPreview type="flock-batch-lifecycle" id={flock.id} can={sessionCan(session, 'farm.read')} />
        </div>
      </FarmHero>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="Live birds" value={flock.currentLiveBirds.toLocaleString()} sub={`of ${flock.initialBirdCount.toLocaleString()} placed`} tone="good" />
        <FarmStat label="Mortality + culled" value={`${mortalityPct}%`} sub={`${flock.cumulativeMortality} died · ${flock.cumulativeCulled} culled`} />
        <FarmStat label="Carrying value (IAS 41)" value={moneyNGN(flock.carryingBiologicalValueNgn, { code: false })} sub={`Residual floor: ${residualFloor}`} />
        <FarmStat label="Eggs to date" value={`${totalEggs.toLocaleString()} eggs`} sub={`${crates.crates} crates${crates.loose ? ` + ${crates.loose} loose` : ''}`} />
      </section>

      {/* Capitalised cost build-up */}
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="rounded-xl border border-[#DDE3DA] bg-white p-4 lg:col-span-2">
          <h2 className="text-[13px] font-bold">Capitalised cost build-up</h2>
          <dl className="mt-3 space-y-2 text-[12.5px]">
            {[
              ['Acquisition (DOC) total', moneyNGN(flock.initialAcquisitionTotalNgn)],
              ['Feed capitalised', moneyNGN(flock.capitalizedFeedCostNgn)],
              ['Vet / medication capitalised', moneyNGN(flock.capitalizedVetDirectCostNgn)],
              ['Frozen point-of-lay total', moneyNGN(flock.capitalizedPointOfLayTotalNgn)],
              ['Accumulated amortization', moneyNGN(flock.accumulatedAmortizationNgn)],
              ['Abnormal mortality written off', moneyNGN(flock.abnormalMortalityWriteOffNgn)],
              ['Carrying biological value', moneyNGN(flock.carryingBiologicalValueNgn)],
            ].map(([label, value], i) => (
              <div key={label} className={`flex flex-wrap justify-between gap-2 border-b border-[#DDE3DA] pb-2 ${i === 6 ? 'border-b-0 pt-1 font-bold' : ''}`}>
                <dt className="text-[#5F6B57]">{label}</dt>
                <dd className="num">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-[11px] leading-5 text-[#5F6B57]">
            Residual value per bird: {moneyNGN(flock.residualValuePerBirdNgn)} · expected laying months: {flock.expectedLayingMonths ?? '—'} · daily normal mortality cap: {toDecimal(flock.dailyNormalMortalityCapPct).toFixed(2)}%.
            {flock.withdrawalUntilDate && <> <strong className="text-[#C68A12]">Withdrawal lock active until {flock.withdrawalUntilDate.toLocaleDateString('en-GB')}.</strong></>}
          </p>
        </section>

        <section className="rounded-xl border border-[#DDE3DA] bg-white p-4">
          <h2 className="text-[13px] font-bold">Lifecycle actions</h2>
          {!canApprove ? (
            <p className="mt-3 text-[12px] text-[#5F6B57]">Only the Director or CFO can capitalise an intake or move a flock to point of lay.</p>
          ) : (
            <div className="mt-3 space-y-4">
              {String(flock.status) === 'PENDING_APPROVAL' && (
                <div>
                  <p className="mb-2 text-[12px] text-[#5F6B57]">Capitalise the DOC cost into 1550 (Dr 1550 / Cr 2110) and start brooding.</p>
                  <ActionButton
                    action={approveFlockIntakeAction}
                    id={flock.id}
                    selfCaptured={flock.createdById === session.userId}
                    label={`Approve intake and capitalise ${flock.batchRef}`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-3.5 py-2 text-[12px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60"
                    pendingLabel="Capitalising…"
                  >
                    Approve intake &amp; capitalise
                  </ActionButton>
                </div>
              )}
              {(String(flock.status) === 'BROODING' || String(flock.status) === 'GROWING') && (
                <FormShell action={transferToPointOfLayAction} className="space-y-3">
                  <input type="hidden" name="flockBatchId" value={flock.id} />
                  <Field label="Point-of-lay date"><TextInput name="pointOfLayDate" type="date" required defaultValue={new Date().toISOString().slice(0, 10)} /></Field>
                  <Field label="Expected laying months"><Select name="expectedLayingMonths" defaultValue="12">{[8, 10, 12, 14, 16, 18].map((m) => <option key={m} value={m}>{m} months</option>)}</Select></Field>
                  <SubmitButton>Move to point of lay (1550 → 1560)</SubmitButton>
                </FormShell>
              )}
              {String(flock.status) === 'LAYING' && <p className="text-[12px] text-[#5F6B57]">This flock is in lay. Monthly amortization is posted from the farm-house console.</p>}
            </div>
          )}
        </section>
      </div>

      {/* Pen log + egg history */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Recent pen logs</h2></header>
          {flock.dailyLogs.length === 0 ? <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No pen logs yet.</p> : (
            <div className="overflow-x-auto print:overflow-visible">
              <table className="cfo-table">
                <thead><tr><th>Date</th><th className="text-right">Opening</th><th className="text-right">Mortality</th><th className="text-right">Closing</th><th className="text-right">Feed kg</th></tr></thead>
                <tbody>
                  {flock.dailyLogs.map((l) => (
                    <tr key={l.id}>
                      <td>{l.logDate.toLocaleDateString('en-GB')}</td>
                      <td className="cfo-num">{l.openingBirds.toLocaleString()}</td>
                      <td className="cfo-num">{l.mortalityCount}</td>
                      <td className="cfo-num">{l.closingBirds.toLocaleString()}</td>
                      <td className="cfo-num">{toDecimal(l.feedConsumedKg).toFixed(3)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Recent egg collections</h2></header>
          {flock.eggCollections.length === 0 ? <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No egg collections yet.</p> : (
            <div className="overflow-x-auto print:overflow-visible">
              <table className="cfo-table">
                <thead><tr><th>Date</th><th className="text-right">Total eggs</th><th className="text-right">Good salable</th><th className="text-right">Hen-day %</th></tr></thead>
                <tbody>
                  {flock.eggCollections.map((e) => (
                    <tr key={e.id}>
                      <td>{e.collectionDate.toLocaleDateString('en-GB')}</td>
                      <td className="cfo-num">{e.totalEggsCollected.toLocaleString()}</td>
                      <td className="cfo-num">{e.goodSalableEggs.toLocaleString()}</td>
                      <td className="cfo-num">{toDecimal(e.henDayProductionPct).toFixed(2)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <p className="text-[11px] text-[#5F6B57]">Feed consumed to date on this flock: {feedKg.toFixed(3)} kg · <Link href="/farm/eggs" className="font-semibold text-[#0C8838] hover:underline">Record an egg collection →</Link></p>
    </div>
  );
}
