import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createTransferAction, createPowderMillingAction } from '@/actions/factory';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat, pct } from '@/lib/money';

export const metadata: Metadata = { title: 'Grade Transfers' };

async function getPageData() {
  const [transfers, powders, products] = await Promise.all([
    db.cleanProductTransfer.findMany({
      orderBy: [{ transferDate: 'desc' }, { createdAt: 'desc' }],
      take: 120,
      select: { id: true, transferRef: true, transferDate: true, qtyKg: true, reason: true, fromProduct: { select: { legacyCode: true, name: true } }, toProduct: { select: { legacyCode: true, name: true } }, createdBy: { select: { fullName: true } } },
    }),
    db.powderMillingLog.findMany({
      orderBy: [{ millingDate: 'desc' }, { createdAt: 'desc' }],
      take: 120,
      select: { id: true, millingRef: true, millingDate: true, inputKg: true, outputKg: true, lossKg: true, fromProduct: { select: { legacyCode: true, name: true } }, toProduct: { select: { legacyCode: true, name: true } }, recordedBy: { select: { fullName: true } } },
    }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true, grade: true } }),
  ]);
  return { transfers, powders, products };
}

export default async function TransfersPage() {
  const session = await requirePermissionOrRedirect('transfers.read');
  const canCapture = sessionCan(session, 'transfers.capture');
  const res = await runQuery(getPageData, 'Transfers');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Grade Transfers & Powder Milling"
        description="CLEAN-to-CLEAN reclassification (e.g. GR-II → GR-II Special) and powder milling (PP output with loss). Both move stock at the same clean cost base; the engine surfaces deficits rather than clamping."
      />
      {!res.ok ? (
        <DataUnavailable message="Transfers could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (t) => <span className="font-mono text-[11px] font-semibold">{t.transferRef}</span> },
              { key: 'date', header: 'Date', render: (t) => t.transferDate.toLocaleDateString('en-GB') },
              { key: 'from', header: 'From', render: (t) => `${t.fromProduct.legacyCode} · ${t.fromProduct.name}` },
              { key: 'to', header: 'To', render: (t) => `${t.toProduct.legacyCode} · ${t.toProduct.name}` },
              { key: 'qty', header: 'Qty', num: true, render: (t) => <span className="font-semibold">{kgFormat(t.qtyKg)}</span> },
              { key: 'reason', header: 'Reason', render: (t) => <span className="text-[11px] text-cfo-muted">{t.reason ?? '—'}</span> },
              { key: 'by', header: 'By', render: (t) => t.createdBy.fullName },
            ]}
            rows={res.data.transfers}
            rowKey={(t) => t.id}
            empty="No grade transfers recorded."
          />

          {canCapture && (
            <Section title="Record Grade Transfer">
              <FormShell action={createTransferAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="From product">
                  <Select name="fromProductId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="To product">
                  <Select name="toProductId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Quantity (kg)"><TextInput name="qtyKg" type="number" step="0.001" min="0.001" required /></Field>
                <Field label="Transfer date"><TextInput name="transferDate" type="date" defaultValue={today} required /></Field>
                <Field label="Reason"><TextArea name="reason" placeholder="Upgrade to GR-II Special, customer spec…" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Transfer</SubmitButton></div>
              </FormShell>
            </Section>
          )}

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.millingRef}</span> },
              { key: 'date', header: 'Date', render: (p) => p.millingDate.toLocaleDateString('en-GB') },
              { key: 'from', header: 'Input', render: (p) => `${p.fromProduct.legacyCode} · ${p.fromProduct.name}` },
              { key: 'to', header: 'Output', render: (p) => `${p.toProduct.legacyCode} · ${p.toProduct.name}` },
              { key: 'in', header: 'Input kg', num: true, render: (p) => kgFormat(p.inputKg) },
              { key: 'out', header: 'Output kg', num: true, render: (p) => kgFormat(p.outputKg) },
              { key: 'loss', header: 'Loss kg', num: true, render: (p) => <span className="text-cfo-red">{kgFormat(p.lossKg)}</span> },
              { key: 'rate', header: 'Recovery', num: true, render: (p) => pct(p.outputKg, p.inputKg, 1) },
            ]}
            rows={res.data.powders}
            rowKey={(p) => p.id}
            empty="No powder milling logs yet."
          />

          {canCapture && (
            <Section
              title="Record Powder Milling"
              description="Loss = input − output — mill loss, not a by-product. It leaves CLEAN stock (input out, output in) and is NOT posted to the Powder waste grade, which is only the powder separated by a cleaning run."
            >
              <FormShell action={createPowderMillingAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <Field label="From product (input)">
                  <Select name="fromProductId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="To product (output)">
                  <Select name="toProductId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Input (kg)"><TextInput name="inputKg" type="number" step="0.001" min="0.001" required /></Field>
                <Field label="Output (kg)"><TextInput name="outputKg" type="number" step="0.001" min="0" required /></Field>
                <Field label="Milling date"><TextInput name="millingDate" type="date" defaultValue={today} required /></Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Milling</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
