import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlusCircle } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import DataTable, { type Column } from '@/components/ui/DataTable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import RecordActions from '@/components/ui/RecordActions';
import Section from '@/components/ui/Section';
import {
  createFarmInputItemAction,
  createFarmSiteAction,
  createPoultryHouseAction,
} from '@/actions/crud';
import { toFormValues } from '@/lib/crud/spec';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';

export const metadata: Metadata = { title: 'Farm Records — Director CRUD' };
export const maxDuration = 30;

/**
 * `/dashboard/executive/farm-records` — the Director's CRUD console for the
 * poultry division, reached from the Executive Dashboard.
 *
 * Two halves:
 *
 *   • MASTER DATA — farm sites, poultry houses, feed & vet items. Create with
 *     the "+ New" forms at the bottom; edit in place; deactivate (never
 *     delete) from the row menu.
 *   • FARM TRANSACTIONS — flocks, pen logs, egg collections, gate sales. The
 *     same `RecordActions` drawer every export ledger uses: edit the fields
 *     the record's status still allows, and cancel a PENDING document. A
 *     posted document keeps its money and is reversed at the approver, never
 *     deleted here.
 *
 * Every write re-checks its permission server-side (`lib/crud/service.ts`);
 * this page merely reflects what the Director/CFO can do. A view without
 * `farm.manage` sees master data read-only, without the create forms.
 */
export default async function FarmRecordsPage() {
  const session = await requireFinanceOrRedirect();
  const canManage = sessionCan(session, 'farm.manage');
  const canCapture = sessionCan(session, 'farm.capture');

  const [sites, houses, items, flocks, logs, eggs, sales] = await Promise.all([
    db.farmSite.findMany({ orderBy: { siteCode: 'asc' } }),
    db.poultryHouse.findMany({ include: { farmSite: { select: { siteCode: true } } }, orderBy: [{ farmSiteId: 'asc' }, { houseCode: 'asc' }] }),
    db.farmInputItem.findMany({ include: { farmSite: { select: { siteCode: true } } }, orderBy: [{ category: 'asc' }, { itemCode: 'asc' }], take: 200 }),
    db.flockBatch.findMany({ include: { farmSite: { select: { siteCode: true } }, poultryHouse: { select: { name: true } } }, orderBy: { intakeDate: 'desc' }, take: 100 }),
    db.dailyFlockLog.findMany({ include: { flockBatch: { select: { batchRef: true } } }, orderBy: { logDate: 'desc' }, take: 100 }),
    db.dailyEggCollection.findMany({ include: { flockBatch: { select: { batchRef: true } } }, orderBy: { collectionDate: 'desc' }, take: 100 }),
    db.farmSaleOrder.findMany({ include: { farmSite: { select: { siteCode: true } } }, orderBy: { saleDate: 'desc' }, take: 100 }),
  ]);

  const siteOptions = sites.map((s) => ({ value: s.id, label: `${s.siteCode} — ${s.name}` }));

  const siteCols: Column<(typeof sites)[number]>[] = [
    { key: 'siteCode', header: 'Code', render: (s) => <span className="font-mono text-[11px] font-semibold">{s.siteCode}</span> },
    { key: 'name', header: 'Name', render: (s) => s.name },
    { key: 'location', header: 'Location', render: (s) => s.location },
    { key: 'float', header: 'Imprest limit', num: true, render: (s) => moneyNGN(s.imprestFloatLimitNgn, { code: false }) },
    { key: 'status', header: 'Status', render: (s) => <Pill status={s.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
    ...(canManage ? [{
      key: 'actions', header: '', className: 'w-10',
      render: (s: (typeof sites)[number]) => (
        <RecordActions
          entity="farmSite"
          id={s.id}
          reference={s.siteCode}
          status={s.isActive ? 'ACTIVE' : 'INACTIVE'}
          active={s.isActive}
          values={toFormValues('farmSite', s as never)}
        />
      ),
    }] : []),
  ];

  const houseCols: Column<(typeof houses)[number]>[] = [
    { key: 'houseCode', header: 'Code', render: (h) => <span className="font-mono text-[11px] font-semibold">{h.houseCode}</span> },
    { key: 'name', header: 'Name', render: (h) => h.name },
    { key: 'site', header: 'Site', render: (h) => h.farmSite.siteCode },
    { key: 'type', header: 'Type', render: (h) => <span className="cfo-pill cfo-pill-slate">{h.houseType}</span> },
    { key: 'capacity', header: 'Capacity', num: true, render: (h) => h.birdCapacity.toLocaleString() },
    { key: 'live', header: 'Live', num: true, render: (h) => h.currentBirdCount.toLocaleString() },
    { key: 'bio', header: 'Biosecurity', render: (h) => h.biosecurityStatus },
    { key: 'status', header: 'Status', render: (h) => <Pill status={h.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
    ...(canManage ? [{
      key: 'actions', header: '', className: 'w-10',
      render: (h: (typeof houses)[number]) => (
        <RecordActions
          entity="poultryHouse"
          id={h.id}
          reference={h.houseCode}
          status={h.isActive ? 'ACTIVE' : 'INACTIVE'}
          active={h.isActive}
          values={toFormValues('poultryHouse', h as never)}
        />
      ),
    }] : []),
  ];

  const itemCols: Column<(typeof items)[number]>[] = [
    { key: 'itemCode', header: 'Code', render: (i) => <span className="font-mono text-[11px] font-semibold">{i.itemCode}</span> },
    { key: 'name', header: 'Name', render: (i) => i.name },
    { key: 'category', header: 'Category', render: (i) => <span className="cfo-pill cfo-pill-slate">{i.category}</span> },
    { key: 'uom', header: 'Unit', render: (i) => i.unitOfMeasure },
    { key: 'site', header: 'Site', render: (i) => i.farmSite.siteCode },
    { key: 'qty', header: 'On hand', num: true, render: (i) => toDecimal(i.currentQty).toFixed(2) },
    { key: 'carrying', header: 'Carrying (₦)', num: true, render: (i) => moneyNGN(i.carryingValueNgn, { code: false }) },
    { key: 'status', header: 'Status', render: (i) => <Pill status={i.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
    ...(canManage ? [{
      key: 'actions', header: '', className: 'w-10',
      render: (i: (typeof items)[number]) => (
        <RecordActions
          entity="farmInputItem"
          id={i.id}
          reference={i.itemCode}
          status={i.isActive ? 'ACTIVE' : 'INACTIVE'}
          active={i.isActive}
          values={toFormValues('farmInputItem', i as never)}
        />
      ),
    }] : []),
  ];

  const flockCols: Column<(typeof flocks)[number]>[] = [
    { key: 'batchRef', header: 'Batch', render: (f) => <span className="font-mono text-[11px] font-semibold">{f.batchRef}</span> },
    { key: 'site', header: 'Site', render: (f) => f.farmSite.siteCode },
    { key: 'house', header: 'House', render: (f) => f.poultryHouse.name },
    { key: 'breed', header: 'Breed', render: (f) => f.breedName },
    { key: 'intake', header: 'Intake', render: (f) => f.intakeDate.toLocaleDateString('en-GB') },
    { key: 'initial', header: 'Initial', num: true, render: (f) => f.initialBirdCount.toLocaleString() },
    { key: 'live', header: 'Live', num: true, render: (f) => f.currentLiveBirds.toLocaleString() },
    { key: 'carrying', header: 'Carrying (IAS 41)', num: true, render: (f) => moneyNGN(f.carryingBiologicalValueNgn, { code: false }) },
    { key: 'status', header: 'Status', render: (f) => <Pill status={String(f.status)} /> },
    ...(canCapture ? [{
      key: 'actions', header: '', className: 'w-10',
      render: (f: (typeof flocks)[number]) => (
        <RecordActions
          entity="flockBatch"
          id={f.id}
          reference={f.batchRef}
          status={String(f.status)}
          values={toFormValues('flockBatch', f as never)}
        />
      ),
    }] : []),
  ];

  const logCols: Column<(typeof logs)[number]>[] = [
    { key: 'logRef', header: 'Log', render: (l) => <span className="font-mono text-[11px] font-semibold">{l.logRef}</span> },
    { key: 'batch', header: 'Batch', render: (l) => <span className="font-mono text-[11px]">{l.flockBatch.batchRef}</span> },
    { key: 'date', header: 'Date', render: (l) => l.logDate.toLocaleDateString('en-GB') },
    { key: 'opening', header: 'Opening', num: true, render: (l) => l.openingBirds.toLocaleString() },
    { key: 'mortality', header: 'Mortality', num: true, render: (l) => l.mortalityCount.toLocaleString() },
    { key: 'closing', header: 'Closing', num: true, render: (l) => l.closingBirds.toLocaleString() },
    { key: 'abnormal', header: 'Flag', render: (l) => l.isAbnormalMortality ? <span className="cfo-pill cfo-pill-red">Abnormal</span> : <span className="text-[11px] text-cfo-muted">normal</span> },
    { key: 'status', header: 'Status', render: (l) => <Pill status={String(l.status)} /> },
    ...(canCapture ? [{
      key: 'actions', header: '', className: 'w-10',
      render: (l: (typeof logs)[number]) => (
        <RecordActions
          entity="dailyFlockLog"
          id={l.id}
          reference={l.logRef}
          status={String(l.status)}
          values={toFormValues('dailyFlockLog', l as never)}
        />
      ),
    }] : []),
  ];

  const eggCols: Column<(typeof eggs)[number]>[] = [
    { key: 'ref', header: 'Collection', render: (e) => <span className="font-mono text-[11px] font-semibold">{e.collectionRef}</span> },
    { key: 'batch', header: 'Batch', render: (e) => <span className="font-mono text-[11px]">{e.flockBatch.batchRef}</span> },
    { key: 'date', header: 'Date', render: (e) => e.collectionDate.toLocaleDateString('en-GB') },
    { key: 'eggs', header: 'Eggs', num: true, render: (e) => e.totalEggsCollected.toLocaleString() },
    { key: 'good', header: 'Good', num: true, render: (e) => e.goodSalableEggs.toLocaleString() },
    { key: 'henDay', header: 'Hen-day %', num: true, render: (e) => `${toDecimal(e.henDayProductionPct).toFixed(2)}%` },
    { key: 'status', header: 'Status', render: (e) => <Pill status={String(e.status)} /> },
    ...(canCapture ? [{
      key: 'actions', header: '', className: 'w-10',
      render: (e: (typeof eggs)[number]) => (
        <RecordActions
          entity="eggCollection"
          id={e.id}
          reference={e.collectionRef}
          status={String(e.status)}
          values={toFormValues('eggCollection', e as never)}
        />
      ),
    }] : []),
  ];

  const saleCols: Column<(typeof sales)[number]>[] = [
    { key: 'saleRef', header: 'Sale', render: (s) => <span className="font-mono text-[11px] font-semibold">{s.saleRef}</span> },
    { key: 'date', header: 'Date', render: (s) => s.saleDate.toLocaleDateString('en-GB') },
    { key: 'site', header: 'Site', render: (s) => s.farmSite.siteCode },
    { key: 'buyer', header: 'Buyer', render: (s) => s.buyerName },
    { key: 'total', header: 'Total', num: true, render: (s) => moneyNGN(s.totalAmountNgn, { code: false }) },
    { key: 'method', header: 'Payment', render: (s) => s.paymentMethod.replaceAll('_', ' ') },
    { key: 'approval', header: 'Approval', render: (s) => <Pill status={String(s.approvalStatus)} /> },
    ...(canCapture ? [{
      key: 'actions', header: '', className: 'w-10',
      render: (s: (typeof sales)[number]) => (
        <RecordActions
          entity="farmSaleOrder"
          id={s.id}
          reference={s.saleRef}
          status={String(s.approvalStatus)}
          values={toFormValues('farmSaleOrder', s as never)}
        />
      ),
    }] : []),
  ];

  return (
    <div className="space-y-5 text-[#14200D]">
      <PageHeader
        eyebrow="Executive Analytics · Poultry Farm Division"
        title="Farm Records — Create, Edit, Retire"
        description="The Director's CRUD console for the poultry division: master data (sites, houses, feed & vet items) and the farm transaction ledgers. Nothing is ever deleted — masters deactivate, pending documents cancel, posted documents keep their money and are reversed at the approver."
        actions={
          <Link href="/dashboard/executive?division=POULTRY_FARM" className="inline-flex items-center gap-1 rounded-lg border border-[#DDE3DA] bg-white px-3 py-2 text-[11.5px] font-bold text-[#0C8838] hover:bg-[#F0F8F4]">
            ← Executive Dashboard
          </Link>
        }
      />

      <Section title="Farm sites" description="The physical farms. Deactivating a site stops it appearing in pickers; its history stays.">
        <DataTable columns={siteCols} rows={sites} rowKey={(s) => s.id} empty="No farm sites." />
      </Section>

      <Section title="Poultry houses" description="Capacity and biosecurity per house.">
        <DataTable columns={houseCols} rows={houses} rowKey={(h) => h.id} empty="No houses recorded." />
      </Section>

      <Section title="Feed &amp; vet store catalogue" description="The item masters. Quantity and carrying value belong to the store ledger, not to this drawer.">
        <DataTable columns={itemCols} rows={items} rowKey={(i) => i.id} empty="No input items." />
      </Section>

      <Section title="Flock batches (IAS 41)" description="A PENDING intake can be corrected or rejected; once capitalised only the prose, mortality cap and notes stay open.">
        <DataTable columns={flockCols} rows={flocks} rowKey={(f) => f.id} empty="No flocks." />
      </Section>

      <Section title="Daily pen logs" description="Opening, mortality, closing. A pending log can be cancelled; a posted one keeps its numbers.">
        <DataTable columns={logCols} rows={logs} rowKey={(l) => l.id} empty="No pen logs." />
      </Section>

      <Section title="Egg collections" description="Eggs are always counts; the money is posted at approval.">
        <DataTable columns={eggCols} rows={eggs} rowKey={(e) => e.id} empty="No egg collections." />
      </Section>

      <Section title="Farm gate sales" description="A pending sale can be corrected or cancelled; an approved one is ledgered.">
        <DataTable columns={saleCols} rows={sales} rowKey={(s) => s.id} empty="No farm gate sales." />
      </Section>

      {/* ---- Create forms (master data) ---- */}
      {canManage && (
        <>
          <Section title="+ New farm site" description="Creates a site. A site code is unique.">
            <FormShell action={createFarmSiteAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Site code"><TextInput name="siteCode" required placeholder="FRM-KANO-02" /></Field>
              <Field label="Name"><TextInput name="name" required placeholder="Kano Farm 2" /></Field>
              <Field label="Location"><TextInput name="location" required placeholder="Kano State" /></Field>
              <Field label="Imprest float limit (₦)"><TextInput name="imprestFloatLimitNgn" type="number" min={0} step="0.01" defaultValue="0" /></Field>
              <div className="sm:col-span-2 lg:col-span-4">
                <SubmitButton><BsPlusCircle size={13} aria-hidden /> Create site</SubmitButton>
              </div>
            </FormShell>
          </Section>

          <Section title="+ New poultry house" description="Needs a site. The house code is unique within a site.">
            <FormShell action={createPoultryHouseAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Farm site">
                <Select name="farmSiteId" required defaultValue="">
                  <option value="" disabled>Select site…</option>
                  {siteOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              </Field>
              <Field label="House code"><TextInput name="houseCode" required placeholder="H-KANO-02" /></Field>
              <Field label="Name"><TextInput name="name" required placeholder="Layer Pen 2" /></Field>
              <Field label="House type">
                <Select name="houseType" required defaultValue="LAYER_PEN">
                  {['BROODER', 'LAYER_PEN', 'BROILER_PEN', 'BREEDER_PEN', 'ISOLATION'].map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
              </Field>
              <Field label="Bird capacity"><TextInput name="birdCapacity" type="number" min={1} step={1} required placeholder="10000" /></Field>
              <div className="sm:col-span-2 lg:col-span-3">
                <Field label="Notes"><TextArea name="notes" rows={1} /></Field>
              </div>
              <div className="sm:col-span-2 lg:col-span-4">
                <SubmitButton><BsPlusCircle size={13} aria-hidden /> Create house</SubmitButton>
              </div>
            </FormShell>
          </Section>

          <Section title="+ New feed & vet item" description="Creates a catalogue item with zero stock — receipts add the quantity.">
            <FormShell action={createFarmInputItemAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Farm site">
                <Select name="farmSiteId" required defaultValue="">
                  <option value="" disabled>Select site…</option>
                  {siteOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              </Field>
              <Field label="Item code"><TextInput name="itemCode" required placeholder="FEED-LAYER-02" /></Field>
              <Field label="Name"><TextInput name="name" required placeholder="Layer Mash 25kg" /></Field>
              <Field label="Category">
                <Select name="category" required defaultValue="FINISHED_FEED">
                  {['FINISHED_FEED', 'RAW_FEED_INGREDIENT', 'VACCINE', 'MEDICATION', 'DISINFECTANT', 'PACKAGING_CRATES', 'BEDDING_LITTER'].map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
              </Field>
              <Field label="Unit of measure"><TextInput name="unitOfMeasure" required placeholder="kg" /></Field>
              <Field label="Bag size (kg)"><TextInput name="bagSizeKg" type="number" min={0} step="0.001" /></Field>
              <Field label="Reorder level"><TextInput name="reorderLevel" type="number" min={0} step="0.001" /></Field>
              <Field label="Default withdrawal days"><TextInput name="defaultWithdrawalDays" type="number" min={0} step={1} defaultValue="0" /></Field>
              <div className="sm:col-span-2 lg:col-span-4">
                <SubmitButton><BsPlusCircle size={13} aria-hidden /> Create item</SubmitButton>
              </div>
            </FormShell>
          </Section>
        </>
      )}

      <p className="text-[11px] leading-5 text-[#5F6B57]">
        Every edit and retirement is written to the audit trail with the before and after value. The create forms and
        master edits require <span className="font-mono">farm.manage</span> (DIRECTOR / CFO); transaction edits require
        <span className="font-mono"> farm.capture</span>. A record can never be deleted from this console — a posted
        financial amount is reversed at the approver, not typed over.
      </p>
    </div>
  );
}
