import ExportLetterhead from '@/components/documents/ExportLetterhead';
import type {
  ExportParty,
  ExportSheet,
  InvoiceSheet,
  PackingSlipSheet,
  ShipmentAcknowledgmentSheet,
  WireTransferSheet,
} from '@/lib/documents/export-sheet';

/**
 * Renderers for the four customer-facing export documents. Each one lays its
 * sheet out on the shared letterhead; the body is a pure function of the data
 * object the loader built.
 */

const SHEET_CSS = `
  .x-party-name { font-weight: 700; text-transform: uppercase; font-size: 10.5pt; margin: 0; }
  .x-party-line { margin: 0; font-size: 10pt; }
  .x-kv { display: flex; justify-content: space-between; gap: 16px; padding: 2.5px 0; font-size: 10pt; }
  .x-kv dt { font-weight: 700; margin: 0; }
  .x-kv dd { margin: 0; text-align: right; }
  .x-invoice-table { width: 100%; border-collapse: collapse; margin-top: 30px; font-size: 10pt; table-layout: fixed; }
  .x-invoice-table th { border: 1px solid #111827; padding: 7px 8px; font-weight: 700; text-align: left; background: #fff; }
  .x-invoice-table th.num, .x-invoice-table td.num { text-align: center; }
  .x-invoice-table td { border: 1px solid #111827; padding: 8px; vertical-align: middle; }
  .x-invoice-table td.desc { padding: 12px 8px; }
  .x-totals { width: 45%; margin-left: auto; border-collapse: collapse; font-size: 10pt; table-layout: fixed; }
  .x-totals td { border: 1px solid #111827; padding: 7px 8px; font-weight: 700; }
  .x-totals td.num { text-align: right; }
  .x-totals tr.grand td { background: #1E3110; color: #fff; }
  .x-terms { margin: 40px 0 0; padding: 0; list-style: none; font-size: 10pt; }
  .x-terms li { margin: 0 0 4px; }
  .x-terms-head { font-weight: 700; margin: 0 0 8px; font-size: 10.5pt; }
  .x-consignee-head { font-weight: 700; text-transform: uppercase; font-size: 9.5pt; margin: 0 0 6px; letter-spacing: .02em; }
  .x-narrative { margin: 20px 0 16px; font-size: 10.5pt; }
  .x-pack-table { width: 100%; border-collapse: collapse; font-size: 10pt; table-layout: fixed; }
  .x-pack-table th { background: #1F2937; color: #fff; padding: 8px 10px; text-align: left; font-weight: 700; font-size: 9pt; letter-spacing: .03em; }
  .x-pack-table th.num, .x-pack-table td.num { text-align: center; }
  .x-pack-table td { border: 1px solid #1F2937; padding: 9px 10px; }
  .x-pack-table tr.tonnage td { background: #F3F4F6; font-weight: 700; text-transform: uppercase; font-size: 9.5pt; }
  .x-coord-table { width: 100%; border-collapse: collapse; font-size: 10pt; margin: 16px 0 4px; }
  .x-coord-table th { width: 40%; text-align: left; padding: 9px 10px; border: 1px solid #111827; text-transform: uppercase; font-size: 9.5pt; font-weight: 700; }
  .x-coord-table td { padding: 9px 10px; border: 1px solid #111827; }
  .x-page-footer { text-align: center; font-size: 8.5pt; font-style: italic; color: #6B7280; margin-top: 26px; }
  .x-doc-list { list-style: none; padding: 0; margin: 0 0 16px; font-size: 10.5pt; }
  .x-doc-list li { margin: 0 0 3px; }
  .x-doc-head { font-weight: 700; text-transform: uppercase; margin: 0 0 6px; font-size: 10pt; }
  .x-band { background: #F3F4F6; padding: 10px 12px; font-weight: 700; font-size: 11pt; margin: 0 0 18px; }
  .x-layout-3 { display: grid; grid-template-columns: 1.1fr 1fr 1.15fr; gap: 22px; margin-top: 26px; }
  .x-layout-2 { display: grid; grid-template-columns: 1.1fr 1fr; gap: 40px; margin-top: 30px; }
  .x-sign-block { margin-top: 26px; }
  .x-dateline { text-align: right; font-size: 10pt; }
  .x-dateline p { margin: 0 0 2px; }
  .x-addressee { margin-top: 28px; }
  @media print { .x-invoice-table tr, .x-pack-table tr { break-inside: avoid; } }
`;

function PartyBlock({ party, heading }: { party: ExportParty; heading: string }) {
  return (
    <div>
      <p className="x-consignee-head">{heading}</p>
      <p className="x-party-name">{party.name}</p>
      {party.lines.map((line, i) => (
        <p key={i} className="x-party-line">{line}</p>
      ))}
    </div>
  );
}

function Signatory({
  forLine,
  name,
  role,
}: {
  forLine: string;
  name: string;
  role: string;
}) {
  return (
    <div className="xl-sign x-sign-block">
      <p className="xl-sign-for">{forLine}</p>
      <div className="xl-sign-rule" />
      <p className="xl-sign-name">{name}</p>
      <p className="xl-sign-role">{role}</p>
    </div>
  );
}

function InvoiceBody({ sheet }: { sheet: InvoiceSheet }) {
  return (
    <>
      <p className="xl-heading">{sheet.heading}</p>
      <div className="x-layout-3">
        <PartyBlock party={sheet.billTo} heading="BILL TO:" />
        <PartyBlock party={sheet.shipTo} heading="SHIP TO:" />
        <div>
          <p className="x-consignee-head">INVOICE DETAILS</p>
          <dl>
            {sheet.details.map((d) => (
              <div key={d.label} className="x-kv">
                <dt>{d.label}</dt>
                <dd>{d.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <table className="x-invoice-table">
        <thead>
          <tr>
            <th style={{ width: '44%' }}>Description</th>
            <th className="num" style={{ width: '18%' }}>Quantity</th>
            <th className="num" style={{ width: '18%' }}>Unit Price</th>
            <th className="num" style={{ width: '20%' }}>Amount (USD)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="desc">
              {sheet.line.description.map((line, i) => (
                <p key={i} style={{ margin: 0, fontWeight: i === 0 ? 700 : 400 }}>{line}</p>
              ))}
            </td>
            <td className="num">{sheet.line.quantity}</td>
            <td className="num">{sheet.line.unitPrice}</td>
            <td className="num">{sheet.line.amount}</td>
          </tr>
        </tbody>
      </table>

      <table className="x-totals">
        <tbody>
          {sheet.totals.map((t) => (
            <tr key={t.label} className={t.emphasis === 'grand' ? 'grand' : undefined}>
              <td>{t.label}</td>
              <td className="num">{t.value}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="x-terms-head" style={{ marginTop: 40 }}>Terms &amp; Conditions:</p>
      <ol className="x-terms">
        {sheet.terms.map((term, i) => (
          <li key={i}>{i + 1}. {term}</li>
        ))}
      </ol>

      <Signatory {...sheet.signatory} />
    </>
  );
}

function PackingSlipBody({ sheet }: { sheet: PackingSlipSheet }) {
  return (
    <>
      <p className="xl-heading">{sheet.heading}</p>
      <p className="xl-ref">Ref: {sheet.reference}</p>

      <div className="x-layout-2">
        <PartyBlock party={sheet.consignee} heading="CONSIGNEE / BUYER:" />
        <div>
          <p className="x-consignee-head">LOGISTICS SUMMARY:</p>
          <dl>
            {sheet.summary.map((s) => (
              <div key={s.label} className="x-kv">
                <dt>{s.label}</dt>
                <dd>{s.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <p className="x-consignee-head" style={{ marginTop: 34 }}>CONSIGNMENT DESCRIPTION:</p>
      <p className="x-narrative">{sheet.narrative}</p>

      <table className="x-pack-table">
        <thead>
          <tr>
            {sheet.columns.map((column, i) => (
              <th key={column} className={i >= 2 ? 'num' : undefined}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c} className={c >= 2 ? 'num' : undefined}>{cell}</td>
              ))}
            </tr>
          ))}
          <tr className="tonnage">
            <td colSpan={2}>{sheet.tonnageTotals.label}</td>
            <td className="num">{sheet.tonnageTotals.net}</td>
            <td className="num">{sheet.tonnageTotals.gross}</td>
          </tr>
        </tbody>
      </table>

      <div style={{ marginTop: 34 }}>
        <Signatory {...sheet.signatory} />
      </div>
    </>
  );
}

function WireTransferBody({ sheet }: { sheet: WireTransferSheet }) {
  return (
    <>
      <div className="x-dateline">
        {sheet.dateline.map((d) => (
          <p key={d.label}>{d.label}: {d.value}</p>
        ))}
      </div>

      <div className="x-addressee">
        <p className="x-party-name">{sheet.addressee.name}</p>
        {sheet.addressee.lines.map((line, i) => (
          <p key={i} className="x-party-line">{line}</p>
        ))}
      </div>

      <p className="xl-subject" style={{ marginTop: 40 }}>{sheet.subject}</p>
      <p className="xl-paragraph">{sheet.salutation}</p>
      {sheet.paragraphs.map((p, i) => (
        <p key={i} className="xl-paragraph">{p}</p>
      ))}

      <table className="x-coord-table">
        <tbody>
          {sheet.coordinates.map((c) => (
            <tr key={c.label}>
              <th>{c.label}</th>
              <td>{c.value}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <Signatory {...sheet.signatory} />
    </>
  );
}

function ShipmentAcknowledgmentBody({ sheet }: { sheet: ShipmentAcknowledgmentSheet }) {
  return (
    <>
      <div className="x-dateline">
        <p>Date: {sheet.dateLine}</p>
      </div>

      <div className="x-addressee">
        <p className="x-consignee-head">CONSIGNEE / SHIP TO:</p>
        <p className="x-party-name">{sheet.consignee.name}</p>
        {sheet.consignee.lines.map((line, i) => (
          <p key={i} className="x-party-line">{line}</p>
        ))}
      </div>

      <div className="x-band" style={{ marginTop: 35 }}>{sheet.subject}</div>
      <p className="xl-paragraph">{sheet.salutation}</p>
      {sheet.paragraphs.slice(0, 1).map((p, i) => (
        <p key={i} className="xl-paragraph">{p}</p>
      ))}

      <p className="x-doc-head">DOCUMENTATION ENCLOSED:</p>
      <ol className="x-doc-list">
        {sheet.documents.map((doc, i) => (
          <li key={i}>{i + 1}. {doc}</li>
        ))}
      </ol>

      {sheet.paragraphs.slice(1).map((p, i) => (
        <p key={i} className="xl-paragraph">{p}</p>
      ))}

      <Signatory {...sheet.signatory} />
      <p className="x-page-footer">{sheet.pageFooter}</p>
    </>
  );
}

export default function ExportSheetView({ sheet, qrDataUrl }: { sheet: ExportSheet; qrDataUrl?: string }) {
  // Header badge, reference and date for the shared letterhead, derived from
  // the sheet itself so the banner cannot disagree with the body.
  const badge =
    sheet.kind === 'invoice' ? 'COMMERCIAL INVOICE'
      : sheet.kind === 'packing-slip' ? 'PACKING SLIP'
        : sheet.kind === 'wire-transfer' ? 'WIRE INSTRUCTIONS'
          : 'SHIPMENT ACKNOWLEDGMENT';
  const reference =
    sheet.kind === 'invoice' ? (sheet.details[0]?.value ?? 'PLC')
      : sheet.kind === 'packing-slip' ? sheet.reference
        : sheet.kind === 'wire-transfer' ? (sheet.dateline.find((d) => d.label.toLowerCase().startsWith('ref'))?.value ?? 'PLC/BANK')
          : sheet.subject;
  const date =
    sheet.kind === 'invoice' ? (sheet.details.find((d) => d.label.toLowerCase().includes('date'))?.value ?? '')
      : sheet.kind === 'wire-transfer' ? (sheet.dateline.find((d) => d.label.toLowerCase().startsWith('date'))?.value ?? '')
        : sheet.kind === 'export-order' ? sheet.dateLine
          : '';
  return (
    <ExportLetterhead docType={badge} reference={reference} date={date} qrDataUrl={qrDataUrl}>
      <style>{SHEET_CSS}</style>
      {sheet.kind === 'invoice' && <InvoiceBody sheet={sheet} />}
      {sheet.kind === 'packing-slip' && <PackingSlipBody sheet={sheet} />}
      {sheet.kind === 'wire-transfer' && <WireTransferBody sheet={sheet} />}
      {sheet.kind === 'export-order' && <ShipmentAcknowledgmentBody sheet={sheet} />}
    </ExportLetterhead>
  );
}
