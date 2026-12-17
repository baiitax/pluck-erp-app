import Link from 'next/link';
import { LuArrowRight } from 'react-icons/lu';

import { moneyNGN } from '@/lib/money';
import type { ControlCenterData } from '@/lib/queries/control-center';

/**
 * Poultry division summary shown on `/` and `/dashboard/executive` when the
 * division segmented control is set to `POULTRY_FARM`. Every figure comes from
 * the same `getFarmHousePack` rollup that feeds `/finance/farm-house`.
 */
export default function FarmDivisionBand({ data, season, year, href }: { data: ControlCenterData; season: string; year: number; href: string }) {
  const f = data.farmDivision;
  const money = (v: string) => moneyNGN(v, { code: false });
  const tiles: Array<{ label: string; value: string; tone?: string }> = [
    { label: 'Poultry revenue', value: money(f.revenueNgn) },
    { label: 'Feed + vet COGS', value: money(f.feedVetCostNgn) },
    { label: 'Gross margin', value: money(f.grossMarginNgn), tone: Number(f.grossMarginNgn) >= 0 ? 'text-emerald-700' : 'text-rose-700' },
    { label: 'Biological assets (IAS 41)', value: money(f.biologicalAssetsNgn) },
    { label: 'Egg room stock (IAS 2)', value: money(f.farmInventoriesNgn) },
    { label: 'Live birds', value: f.liveBirds.toLocaleString(), tone: '' },
  ];
  return (
    <section className="min-w-0 rounded-2xl border border-[#DDE3DA] bg-white p-5 shadow-[0_2px_14px_rgba(15,23,42,0.04)] print:rounded-none print:border-slate-400 print:shadow-none">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#0C8838]">Poultry Farm division</p>
          <h2 className="mt-1 text-lg font-bold text-[#14200D]">{f.hasData ? 'Division performance' : 'No poultry postings in this period'}</h2>
        </div>
        <Link href={`/finance/farm-house?season=${season}&year=${year}`} className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-[#DDE3DA] px-3 text-xs font-bold text-[#0C8838] hover:bg-[#F0F8F4] print:hidden">
          Open Farm House financial pack <LuArrowRight aria-hidden />
        </Link>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-xl border border-[#DDE3DA] bg-[#F5F7F4] p-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5F6B57]">{t.label}</p>
            <p className={`num mt-1.5 break-words text-[15px] font-bold ${t.tone ?? 'text-[#14200D]'}`}>{t.value}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[10.5px] leading-snug text-[#5F6B57]">
        Consolidated view adds these lines into the enterprise value bridge (Biological Assets · Farm Inventories). The export-side statements above are unchanged.
      </p>
    </section>
  );
}
