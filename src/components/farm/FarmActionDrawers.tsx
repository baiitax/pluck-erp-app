'use client';

import { useState } from 'react';
import { BsPlusCircle } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import SlideOverDrawer from '@/components/ui/SlideOverDrawer';
import {
  createDailyLogAction,
  createEggCollectionAction,
  createFlockBatchAction,
  createInputTxAction,
  createFarmSaleAction,
  createMillingRunAction,
  type FarmActionState,
} from '@/actions/farm';

// ---------------------------------------------------------------------------
//  Shared shells
// ---------------------------------------------------------------------------

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-[12px] font-bold text-[#2C4418] shadow-sm ring-1 ring-white/20 hover:bg-[#EFF3ED]"
    >
      <BsPlusCircle size={14} aria-hidden /> {label}
    </button>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
//  New flock batch
// ---------------------------------------------------------------------------

export function NewFlockDrawer({
  sites, houses,
}: {
  sites: Array<{ id: string; siteCode: string; name: string }>;
  houses: Array<{ id: string; name: string; houseCode: string; farmSiteId: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [siteId, setSiteId] = useState(sites[0]?.id ?? '');
  const visibleHouses = houses.filter((h) => h.farmSiteId === siteId);
  return (
    <>
      <AddButton label="New Flock Batch" onClick={() => setOpen(true)} />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="New Flock Batch" subtitle="Day-old chicks entering the biological-asset register (IAS 41)." width="xl">
        <FormShell action={createFlockBatchAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Farm site">
            <Select name="farmSiteId" required value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}
            </Select>
          </Field>
          <Field label="Poultry house">
            <Select name="poultryHouseId" required defaultValue="">
              <option value="" disabled>Select house…</option>
              {visibleHouses.map((h) => <option key={h.id} value={h.id}>{h.houseCode} — {h.name}</option>)}
            </Select>
          </Field>
          <Field label="Flock type">
            <Select name="flockType" required defaultValue="PULLET">
              {['PULLET', 'LAYER', 'BROILER', 'COCKEREL', 'BREEDER'].map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Breed">
            <TextInput name="breedName" required placeholder="e.g. ISA Brown" />
          </Field>
          <Field label="Intake date">
            <TextInput name="intakeDate" type="date" required defaultValue={today()} />
          </Field>
          <Field label="Intake headcount — day-old chicks received (heads)" hint="The number of birds that actually arrived and went into the house. This is the flock's opening population.">
            <TextInput name="initialBirdCount" type="number" min={1} step={1} required defaultValue="10000" />
          </Field>
          <Field label="Unit acquisition cost (₦ per bird)">
            <TextInput name="unitAcquisitionCostNgn" type="number" min={0} step="0.0001" required defaultValue="850.0000" />
          </Field>
          <Field label="Residual value per bird (₦)">
            <TextInput name="residualValuePerBirdNgn" type="number" min={0} step="0.0001" defaultValue="1500" />
          </Field>
          <Field label="Expected laying months">
            <TextInput name="expectedLayingMonths" type="number" min={1} max={36} step={1} defaultValue="12" />
          </Field>
          <Field label="Daily normal mortality cap (%)">
            <TextInput name="dailyNormalMortalityCapPct" type="number" min={0} max={100} step="0.01" defaultValue="0.50" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Notes">
              <TextArea name="notes" rows={2} placeholder="Optional context for the CFO's capitalisation review" />
            </Field>
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <SubmitButton>Submit flock for capitalisation</SubmitButton>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  New daily pen log
// ---------------------------------------------------------------------------

export function NewPenLogDrawer({
  flocks,
}: {
  flocks: Array<{ id: string; batchRef: string; poultryHouseId: string; currentLiveBirds: number }>;
}) {
  const [open, setOpen] = useState(false);
  const [flockId, setFlockId] = useState(flocks[0]?.id ?? '');
  const selected = flocks.find((f) => f.id === flockId);
  const [opening, setOpening] = useState(String(selected?.currentLiveBirds ?? 0));
  return (
    <>
      <AddButton label="New Pen Log" onClick={() => setOpen(true)} />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="Daily Pen Log" subtitle="Headcount roll-forward: closing = opening − mortality − culled. Abnormal mortality is flagged and escalated." width="xl">
        <FormShell action={createDailyLogAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Flock batch">
            <Select
              name="flockBatchId"
              required
              value={flockId}
              onChange={(e) => { setFlockId(e.target.value); const f = flocks.find((x) => x.id === e.target.value); if (f) setOpening(String(f.currentLiveBirds)); }}
            >
              {flocks.map((f) => <option key={f.id} value={f.id}>{f.batchRef} — {f.currentLiveBirds.toLocaleString()} live</option>)}
            </Select>
          </Field>
          <Field label="Log date">
            <TextInput name="logDate" type="date" required defaultValue={today()} />
          </Field>
          <input type="hidden" name="poultryHouseId" value={selected?.poultryHouseId ?? ''} />
          <Field label="Opening birds (heads)">
            <TextInput name="openingBirds" type="number" min={0} step={1} required value={opening} onChange={(e) => setOpening(e.target.value)} />
          </Field>
          <Field label="Mortality (heads)">
            <TextInput name="mortalityCount" type="number" min={0} step={1} required defaultValue="0" />
          </Field>
          <Field label="Culled (heads)">
            <TextInput name="culledCount" type="number" min={0} step={1} defaultValue="0" />
          </Field>
          <Field label="Mortality cause">
            <TextInput name="mortalityCause" placeholder="e.g. Heat stress, coccidiosis" />
          </Field>
          <Field label="Feed consumed (kg)">
            <TextInput name="feedConsumedKg" type="number" min={0} step="0.001" required defaultValue="0.000" />
          </Field>
          <Field label="Feed cost (₦)">
            <TextInput name="feedCostNgn" type="number" min={0} step="0.01" required defaultValue="0.00" />
          </Field>
          <Field label="Water consumed (litres)">
            <TextInput name="waterConsumedLiters" type="number" min={0} step="0.01" defaultValue="0.00" />
          </Field>
          <Field label="Avg sample weight (grams)">
            <TextInput name="avgSampleWeightGrams" type="number" min={0} step="0.01" placeholder="Optional" />
          </Field>
          <Field label="Medication used (qty)">
            <TextInput name="medicationQtyUsed" type="number" min={0} step="0.001" defaultValue="0.000" />
          </Field>
          <Field label="Medication cost (₦)">
            <TextInput name="medicationCostNgn" type="number" min={0} step="0.01" defaultValue="0.00" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Notes">
              <TextArea name="notes" rows={2} placeholder="Optional" />
            </Field>
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <SubmitButton>Submit pen log</SubmitButton>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  New egg collection
// ---------------------------------------------------------------------------

export function NewEggCollectionDrawer({
  flocks, sites,
}: {
  flocks: Array<{ id: string; batchRef: string; farmSiteId: string; currentLiveBirds: number }>;
  sites: Array<{ id: string; siteCode: string; name: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [siteId, setSiteId] = useState(sites[0]?.id ?? '');
  const [flockId, setFlockId] = useState(flocks[0]?.id ?? '');
  const siteFlocks = flocks.filter((f) => f.farmSiteId === siteId);
  const henDefault = flocks.find((f) => f.id === flockId)?.currentLiveBirds ?? 0;

  const [morning, setMorning] = useState('0');
  const [midday, setMidday] = useState('0');
  const [evening, setEvening] = useState('0');
  const total = Number(morning || 0) + Number(midday || 0) + Number(evening || 0);
  const crates = Math.floor(total / 30);
  const loose = total % 30;

  // Grade breakdown must sum exactly to the day's total (PostgreSQL CHECK
  // chk_eggs_grade_sum enforces it too; catching it here gives the user a
  // readable message instead of a driver error).
  const [jumbo, setJumbo] = useState('0');
  const [medium, setMedium] = useState('0');
  const [small, setSmall] = useState('0');
  const [cracked, setCracked] = useState('0');
  const [broken, setBroken] = useState('0');
  const gradeSum = Number(jumbo || 0) + Number(medium || 0) + Number(small || 0) + Number(cracked || 0) + Number(broken || 0);
  const gradeGap = total - gradeSum;
  const gradeOk = gradeGap === 0;
  const goodSalable = total - Number(broken || 0);

  return (
    <>
      <AddButton label="Log Egg Collection" onClick={() => setOpen(true)} />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="Egg Collection" subtitle="Shifts must equal the total; grades must equal the total; broken/spoiled are written off at cost." width="xl">
        <FormShell action={createEggCollectionAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Farm site">
            <Select name="farmSiteId" required value={siteId} onChange={(e) => { setSiteId(e.target.value); const f = flocks.find((x) => x.farmSiteId === e.target.value); if (f) setFlockId(f.id); }}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}
            </Select>
          </Field>
          <Field label="Flock batch">
            <Select name="flockBatchId" required value={flockId} onChange={(e) => setFlockId(e.target.value)}>
              {siteFlocks.map((f) => <option key={f.id} value={f.id}>{f.batchRef}</option>)}
            </Select>
          </Field>
          <Field label="Collection date">
            <TextInput name="collectionDate" type="date" required defaultValue={today()} />
          </Field>
          <Field label="Opening live hens">
            <TextInput name="openingLiveHens" type="number" min={1} step={1} required defaultValue={String(henDefault)} />
          </Field>
          <Field label="Morning eggs">
            <TextInput name="morningEggs" type="number" min={0} step={1} required value={morning} onChange={(e) => setMorning(e.target.value)} />
          </Field>
          <Field label="Midday eggs">
            <TextInput name="middayEggs" type="number" min={0} step={1} required value={midday} onChange={(e) => setMidday(e.target.value)} />
          </Field>
          <Field label="Evening eggs">
            <TextInput name="eveningEggs" type="number" min={0} step={1} required value={evening} onChange={(e) => setEvening(e.target.value)} />
          </Field>
          <div className="rounded-lg bg-[#EFF3ED] px-3 py-2 text-[12px] font-semibold text-[#2C4418] sm:col-span-2">
            Total collected: <span className="num">{total.toLocaleString()}</span> eggs = <span className="num">{crates}</span> crates{loose > 0 ? <> + <span className="num">{loose}</span> loose</> : null}
          </div>
          <Field label="Jumbo / large eggs">
            <TextInput name="jumboLargeEggs" type="number" min={0} step={1} required value={jumbo} onChange={(e) => setJumbo(e.target.value)} />
          </Field>
          <Field label="Medium eggs">
            <TextInput name="mediumEggs" type="number" min={0} step={1} required value={medium} onChange={(e) => setMedium(e.target.value)} />
          </Field>
          <Field label="Small / pullet eggs">
            <TextInput name="smallPulletEggs" type="number" min={0} step={1} required value={small} onChange={(e) => setSmall(e.target.value)} />
          </Field>
          <Field label="Cracked eggs">
            <TextInput name="crackedEggs" type="number" min={0} step={1} required value={cracked} onChange={(e) => setCracked(e.target.value)} />
          </Field>
          <Field label="Broken / spoiled eggs">
            <TextInput name="brokenSpoiledEggs" type="number" min={0} step={1} required value={broken} onChange={(e) => setBroken(e.target.value)} />
          </Field>
          <div className={`sm:col-span-2 rounded-lg px-3 py-2 text-[12px] font-semibold ${gradeOk ? 'bg-[#F0F8F4] text-[#0C8838]' : 'bg-amber-50 text-amber-800'}`}>
            Graded <span className="num">{gradeSum.toLocaleString()}</span> of <span className="num">{total.toLocaleString()}</span>
            {gradeOk
              ? <> — matches. Good salable <span className="num">{goodSalable.toLocaleString()}</span> eggs.</>
              : <> — {gradeGap > 0 ? <><span className="num">{gradeGap.toLocaleString()}</span> egg(s) still to grade</> : <><span className="num">{Math.abs(gradeGap).toLocaleString()}</span> over the total</>}. Grades must equal the day’s total before you can submit.</>}
          </div>
          <Field label="Daily laying cost to transfer (₦)">
            <TextInput name="dailyLayingCostNgn" type="number" min={0} step="0.01" defaultValue="0.00" />
          </Field>
          <div className="sm:col-span-2 flex justify-end">
            <SubmitButton disabled={!gradeOk}>Record collection</SubmitButton>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  Farm input receipt
// ---------------------------------------------------------------------------

export function NewInputTxDrawer({ items }: { items: Array<{ id: string; itemCode: string; name: string; category: string; unitOfMeasure: string }> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <AddButton label="Record Input Receipt" onClick={() => setOpen(true)} />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="Farm Input Transaction" subtitle="Feed, grain, vaccine or medication entering the farm store. AVCO is maintained on the item." width="xl">
        <FormShell action={createInputTxAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Item">
            <Select name="itemId" required defaultValue="">
              <option value="" disabled>Select item…</option>
              {items.map((i) => <option key={i.id} value={i.id}>{i.itemCode} — {i.name} ({i.unitOfMeasure})</option>)}
            </Select>
          </Field>
          <Field label="Movement type">
            <Select name="txType" required defaultValue="PURCHASE_RECEIPT">
              <option value="PURCHASE_RECEIPT">Purchase receipt</option>
              <option value="SPOILAGE_WRITEOFF">Spoilage write-off</option>
              <option value="RECONCILIATION_ADJUSTMENT">Reconciliation adjustment</option>
            </Select>
          </Field>
          <Field label="Date">
            <TextInput name="txDate" type="date" required defaultValue={today()} />
          </Field>
          <Field label="Quantity delta (signed; receipt positive)">
            <TextInput name="qtyDelta" type="number" step="0.001" required placeholder="e.g. 500.000" />
          </Field>
          <Field label="Unit cost (₦)">
            <TextInput name="unitCostNgn" type="number" min={0} step="0.0001" required />
          </Field>
          <Field label="Batch / lot number">
            <TextInput name="batchLotNo" placeholder="Optional" />
          </Field>
          <Field label="Expiry date">
            <TextInput name="expiryDate" type="date" />
          </Field>
          <Field label="Payment source">
            <Select name="paymentSource" defaultValue="">
              <option value="">—</option>
              <option value="CASH_IMPREST">Cash imprest</option>
              <option value="BANK_TRANSFER">Bank transfer</option>
              <option value="SUPPLIER_CREDIT">Supplier credit</option>
            </Select>
          </Field>
          <div className="sm:col-span-2 flex justify-end">
            <SubmitButton>Record input</SubmitButton>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  New feed milling run (a draft — nothing moves until approval)
// ---------------------------------------------------------------------------

export function NewMillingRunDrawer({
  sites,
  items,
}: {
  sites: Array<{ id: string; siteCode: string; name: string }>;
  items: Array<{ id: string; itemCode: string; name: string; category: string; unitOfMeasure: string; farmSiteId: string; currentQty: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [siteId, setSiteId] = useState(sites[0]?.id ?? '');
  const [rows, setRows] = useState<Array<{ itemId: string; qtyKg: string }>>([{ itemId: '', qtyKg: '' }]);
  const siteItems = items.filter((i) => i.farmSiteId === siteId && i.unitOfMeasure.trim().toUpperCase() === 'KG');
  const ingredients = siteItems.filter((i) => i.category !== 'FINISHED_FEED');
  const outputs = siteItems.filter((i) => i.category === 'FINISHED_FEED');
  const totalIn = rows.reduce((a, r) => a + (Number(r.qtyKg) || 0), 0);
  const close = () => { setOpen(false); setRows([{ itemId: '', qtyKg: '' }]); };

  return (
    <>
      <AddButton label="New Milling Run" onClick={() => setOpen(true)} />
      <SlideOverDrawer open={open} onClose={close} title="New Feed Milling Run" subtitle="Raw ingredients issued into finished mash. Nothing leaves the store until the CFO or Director approves the run." width="xl">
        <FormShell action={createMillingRunAction} onSuccess={close} className="grid grid-cols-1 gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Farm site">
              <Select name="farmSiteId" required value={siteId} onChange={(e) => { setSiteId(e.target.value); setRows([{ itemId: '', qtyKg: '' }]); }}>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}
              </Select>
            </Field>
            <Field label="Milling date">
              <TextInput name="millingDate" type="date" required defaultValue={today()} />
            </Field>
            <Field label="Finished-feed item produced">
              <Select name="outputFeedItemId" required defaultValue="">
                <option value="" disabled>Select finished feed…</option>
                {outputs.map((i) => <option key={i.id} value={i.id}>{i.itemCode} — {i.name} (on hand {Number(i.currentQty).toFixed(0)} kg)</option>)}
              </Select>
            </Field>
            <Field label="Direct milling cost (₦)">
              <TextInput name="directMillingCostNgn" type="number" min={0} step="0.01" defaultValue="0" />
            </Field>
          </div>

          <div>
            <p className="mb-1.5 text-[11.5px] font-bold text-[#3B4A32]">Ingredients issued into the mill</p>
            <div className="space-y-2">
              {rows.map((row, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_7rem_auto] items-end gap-2">
                  <Field label={idx === 0 ? 'Ingredient' : ''}>
                    <Select
                      name="ingredientItemId"
                      value={row.itemId}
                      onChange={(e) => setRows((rs) => rs.map((r, i) => (i === idx ? { ...r, itemId: e.target.value } : r)))}
                    >
                      <option value="">— select —</option>
                      {ingredients.map((i) => <option key={i.id} value={i.id}>{i.itemCode} — {i.name} (on hand {Number(i.currentQty).toFixed(0)} kg)</option>)}
                    </Select>
                  </Field>
                  <Field label={idx === 0 ? 'Qty (kg)' : ''}>
                    <TextInput
                      name="ingredientQtyKg"
                      type="number"
                      min={0}
                      step="0.001"
                      value={row.qtyKg}
                      onChange={(e) => setRows((rs) => rs.map((r, i) => (i === idx ? { ...r, qtyKg: e.target.value } : r)))}
                    />
                  </Field>
                  <button
                    type="button"
                    onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, i) => i !== idx) : rs))}
                    className="mb-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold text-[#8A2B1F] hover:bg-[#FBEDEA]"
                    aria-label={`Remove ingredient line ${idx + 1}`}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setRows((rs) => [...rs, { itemId: '', qtyKg: '' }])}
              className="mt-2 rounded-lg px-2.5 py-1 text-[11.5px] font-bold text-[#2C4418] ring-1 ring-[#C9D2C0] hover:bg-[#EFF3ED]"
            >
              + Add ingredient
            </button>
            <p className="mt-2 text-[11px] text-[#5F6B57]">Total ingredients in: <span className="font-mono font-semibold">{totalIn.toFixed(3)} kg</span></p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Expected finished feed out (kg)">
              <TextInput name="outputKg" type="number" min={0} step="0.001" required placeholder="e.g. 950.000" />
            </Field>
            <Field label="Notes">
              <TextArea name="notes" rows={2} placeholder="Optional — recipe or reason" />
            </Field>
          </div>
          <div className="flex justify-end">
            <SubmitButton>Queue milling run</SubmitButton>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  Farm gate sale
// ---------------------------------------------------------------------------

export function NewFarmSaleDrawer({
  sites, flocks, eggStock,
}: {
  sites: Array<{ id: string; siteCode: string; name: string }>;
  flocks: Array<{ id: string; batchRef: string; farmSiteId: string }>;
  eggStock: Array<{ farmSiteId: string; eggGrade: string; availableEggs: number; movingAvgCostPerEggNgn: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [lineType, setLineType] = useState('EGG_CRATES');
  const [crates, setCrates] = useState('1');
  const [loose, setLoose] = useState('0');
  const [price, setPrice] = useState('0');
  const totalEggs = Number(crates || 0) * 30 + Number(loose || 0);
  const lineTotal = (lineType === 'EGG_CRATES' ? totalEggs * Number(price || 0) : Number(price || 0)).toFixed(2);

  return (
    <>
      <AddButton label="New Farm Gate Sale" onClick={() => setOpen(true)} />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="Farm Gate Sale" subtitle="Eggs, live/dressed birds, spent layers or by-products. A withdrawal lock blocks bird and medicated-egg sales until the window passes." width="xl">
        <FormShell action={createFarmSaleAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Farm site">
            <Select name="farmSiteId" required defaultValue={sites[0]?.id ?? ''}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}
            </Select>
          </Field>
          <Field label="Sale date">
            <TextInput name="saleDate" type="date" required defaultValue={today()} />
          </Field>
          <Field label="Buyer name">
            <TextInput name="buyerName" required placeholder="Buyer / trader" />
          </Field>
          <Field label="Buyer phone">
            <TextInput name="buyerPhone" placeholder="Optional" />
          </Field>
          <Field label="Payment method">
            <Select name="paymentMethod" required defaultValue="CASH_IMPREST">
              <option value="CASH_IMPREST">Cash / imprest</option>
              <option value="BANK_TRANSFER">Bank transfer</option>
              <option value="CREDIT_INVOICE">Credit invoice</option>
            </Select>
          </Field>
          <Field label="Discount (₦)">
            <TextInput name="discountNgn" type="number" min={0} step="0.01" defaultValue="0.00" />
          </Field>
          <Field label="Amount paid (₦)">
            <TextInput name="amountPaidNgn" type="number" min={0} step="0.01" defaultValue="0.00" />
          </Field>
          <Field label="Gate pass / waybill no">
            <TextInput name="gatePassWaybillNo" placeholder="Optional" />
          </Field>

          <div className="sm:col-span-2 rounded-xl border border-[#DDE3DA] bg-[#F5F7F4] p-3">
            <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#5F6B57]">Sale line</p>
            <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Line type">
                <Select value={lineType} onChange={(e) => setLineType(e.target.value)}>
                  {['EGG_CRATES', 'LIVE_BIRDS', 'DRESSED_BIRDS', 'SPENT_LAYERS', 'POULTRY_MANURE', 'EMPTY_FEED_SACKS'].map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}
                </Select>
              </Field>
              <Field label="Crates (30 eggs)">
                <TextInput type="number" min={0} step={1} value={crates} onChange={(e) => setCrates(e.target.value)} />
              </Field>
              <Field label="Loose eggs">
                <TextInput type="number" min={0} step={1} value={loose} onChange={(e) => setLoose(e.target.value)} />
              </Field>
              <Field label="Unit price (₦ per egg / per bird)">
                <TextInput type="number" min={0} step="0.0001" value={price} onChange={(e) => setPrice(e.target.value)} />
              </Field>
              <Field label="Flock batch (optional)">
                <Select defaultValue="">
                  <option value="">—</option>
                  {flocks.map((f) => <option key={f.id} value={f.id}>{f.batchRef}</option>)}
                </Select>
              </Field>
              <div className="flex items-end">
                <p className="num text-[13px] font-bold text-[#2C4418]">Line total ₦{Number(lineTotal).toLocaleString('en-GB', { minimumFractionDigits: 2 })}</p>
              </div>
            </div>
            <input
              type="hidden"
              name="lines"
              value={JSON.stringify([{ lineType, cratesCount: Number(crates || 0), looseEggsCount: Number(loose || 0), unitPriceNgn: price, eggGrade: 'JUMBO_LARGE' }])}
            />
            <p className="mt-2 text-[11px] text-[#5F6B57]">Egg room on hand: {eggStock.length === 0 ? 'no stock recorded' : eggStock.map((s) => `${s.eggGrade}: ${s.availableEggs.toLocaleString()} eggs @ ₦${s.movingAvgCostPerEggNgn}`).join(' · ')}</p>
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <SubmitButton>Raise sale for approval</SubmitButton>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

/** A generic inline decision form (approve / reject) used on farm lists. */
export function ApproveButton({ action, id, label = 'Approve' }: { action: (fd: FormData) => Promise<void>; id: string; label?: string }) {
  const [pending, setPending] = useState(false);
  return (
    <form
      action={async (fd) => { setPending(true); try { await action(fd); } finally { setPending(false); } }}
      className="inline"
    >
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={pending} className="rounded-lg bg-[#0C8838] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60">
        {pending ? '…' : label}
      </button>
    </form>
  );
}
