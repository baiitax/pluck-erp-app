import Link from 'next/link';
import { LuArrowRight } from 'react-icons/lu';

import { moneyNGN } from '@/lib/money';
import type { ControlCenterData } from '@/lib/queries/control-center';

/**
 * The Farm Valuation, on the Executive and CFO dashboards.
 *
 * One figure — the carrying value of the poultry farm — built from three
 * ledgers and added into enterprise value through the bridge step of the same
 * name:
 *
 *   Biological assets (IAS 41)  live flocks at carrying value, net of amortisation
 *   Egg room stock   (IAS 2)   eggs at moving-average transferred cost
 *   Feed & vet store (IAS 2)   inputs at moving-average cost
 *               = Farm Valuation
 *
 * It is shown on BOTH dashboards in the consolidated view — a Director should
 * not have to switch the division control to POULTRY_FARM to find out what the
 * farm is worth, and the farm must not be a footnote on the group's EV.
 *
 * Fail-safe: if the farm tables could not be read the card says so plainly and
 * never prints ₦0.00 as though the farm were worth nothing.
 */
export default function FarmValuationCard({
  data,
  season,
  year,
  href,
}: {
  data: ControlCenterData;
  season: string;
  year: number;
  href: string;
}) {
  const fv = data.farmValuation;
  const money = (v: string) => moneyNGN(v, { code: false });

  return (
    <section
      aria-label="Farm valuation"
      className="min-w-0 rounded-2xl border border-[#DDE3DA] bg-white p-5 shadow-[0_2px_14px_rgba(15,23,42,0.04)] print:break-inside-avoid print:rounded-none print:border-slate-400 print:shadow-none"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#0C8838]">Farm valuation · Poultry Farm division</p>
          <h2 className="mt-1 text-lg font-bold text-[#14200D]">What the farm is worth on the books</h2>
        </div>
        <Link
          href={href}
          className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-[#DDE3DA] px-3 text-xs font-bold text-[#0C8838] hover:bg-[#F0F8F4] print:hidden"
        >
          Open Farm House financial pack <LuArrowRight aria-hidden />
        </Link>
      </div>

      {fv.unavailable ? (
        <p role="status" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12px] leading-5 text-amber-950">
          The farm valuation could not be read for this period, so it is <b>not</b> shown as a figure and it is
          excluded from enterprise value rather than counted as nil. Retry, or open the Farm House pack to see which
          ledger is unavailable.
        </p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-end gap-x-6 gap-y-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5F6B57]">Farm Valuation</p>
              <p className="num mt-1 text-[26px] font-bold leading-8 tracking-[-0.02em] text-[#14200D]">
                {money(fv.farmValuationNgn)}
              </p>
            </div>
            <p className="max-w-sm text-[11px] leading-4 text-[#5F6B57]">
              {fv.shareOfAssetsPct}% of total assets. Added into enterprise value through the
              {' '}<b>Farm Valuation (Poultry)</b> bridge step.
            </p>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[#DDE3DA] bg-[#F5F7F4] p-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5F6B57]">Biological assets (IAS 41)</p>
              <p className="num mt-1.5 break-words text-[15px] font-bold text-[#14200D]">{money(fv.biologicalAssetsNgn)}</p>
              <p className="mt-1 text-[10.5px] leading-4 text-[#5F6B57]">Live flocks at carrying value, net of amortisation</p>
            </div>
            <div className="rounded-xl border border-[#DDE3DA] bg-[#F5F7F4] p-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5F6B57]">Egg room stock (IAS 2)</p>
              <p className="num mt-1.5 break-words text-[15px] font-bold text-[#14200D]">{money(fv.eggRoomStockNgn)}</p>
              <p className="mt-1 text-[10.5px] leading-4 text-[#5F6B57]">Eggs at moving-average transferred cost</p>
            </div>
            <div className="rounded-xl border border-[#DDE3DA] bg-[#F5F7F4] p-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5F6B57]">Feed &amp; vet store (IAS 2)</p>
              <p className="num mt-1.5 break-words text-[15px] font-bold text-[#14200D]">{money(fv.feedVetStoreNgn)}</p>
              <p className="mt-1 text-[10.5px] leading-4 text-[#5F6B57]">Inputs at moving-average cost</p>
            </div>
          </div>

          <p className="mt-3 text-[10.5px] leading-snug text-[#5F6B57]">
            Farm valuation = biological assets + farm inventories (egg room + feed &amp; vet store). It is one of the
            asset lines in the enterprise-value bridge, so it moves EV by exactly this amount.
            {' '}
            <Link href={`${href}?season=${season}&year=${year}`} className="font-semibold text-[#0C8838] hover:underline print:hidden">
              See the underlying pack →
            </Link>
          </p>
        </>
      )}
    </section>
  );
}
