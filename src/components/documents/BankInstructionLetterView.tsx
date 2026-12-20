import PluckLetterheadWebSheet from '@/components/documents/PluckLetterheadWebSheet';
import { FONT_STACK } from '@/lib/typography';
import type { BankInstructionDocumentModel } from '@/lib/documents/bank-instruction';
import { BRAND_COLORS as C } from '@/lib/brand';

/**
 * The formal bank instruction letter on the corporate letterhead.
 *
 * ONE renderer for every surface that shows the letter: the treasury drawer,
 * `/treasury/bank-instructions/[id]/print`, `/api/reports/bank-mandate-letter/pdf`
 * (react-pdf twin) and the `/share/[token]` portal. Pure and synchronous — the
 * page and the shared link render through this same component.
 */
const BANK_CSS = `
  .bi-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; }
  .bi-pill {
    display: inline-block; padding: 3px 10px; border-radius: 999px;
    background: ${C.forest800}; color: #fff; font-size: 8.5px; font-weight: 700;
    letter-spacing: .14em; text-transform: uppercase;
  }
  .bi-status { font-size: 8.5px; font-weight: 700; letter-spacing: .06em; padding: 3px 9px; border-radius: 999px; border: 1px solid ${C.forest800}; color: ${C.forest800}; }
  .bi-ref { font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums; font-weight: 700; font-size: 13px; color: ${C.canopy950}; margin: 6px 0 0; }
  .bi-date { font-size: 10px; color: #5F6B57; margin: 2px 0 0; }
  .bi-addr { margin-top: 26px; font-size: 10.5px; line-height: 1.5; }
  .bi-addr-head { font-size: 9px; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; color: #5F6B57; margin: 0 0 4px; }
  .bi-addr-name { font-weight: 700; font-size: 11px; color: ${C.canopy950}; margin: 0; text-transform: uppercase; }
  .bi-addr-line { margin: 0; color: #1F2937; font-family: ${FONT_STACK.mono}; font-size: 9.5px; font-variant-numeric: tabular-nums; }
  .bi-subject { margin: 26px 0 8px; font-size: 11.5px; font-weight: 700; letter-spacing: .02em; }
  .bi-para { margin: 0 0 10px; font-size: 10.5px; line-height: 1.55; color: #1F2937; }
  .bi-sage { width: 100%; border-collapse: collapse; margin: 14px 0 10px; }
  .bi-sage th { width: 38%; text-align: left; padding: 7px 9px; background: ${C.watermark}; border: 1px solid #DDE3DA; font-size: 9px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: ${C.forest800}; }
  .bi-sage td { padding: 7px 9px; border: 1px solid #DDE3DA; font-size: 10px; color: #111827; }
  .bi-sage td.num { font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums; }
  .bi-figures { display: flex; gap: 14px; align-items: flex-start; padding: 10px 12px; border: 1.5px solid ${C.forest800}; background: ${C.surfaceSubtle}; margin: 12px 0 10px; }
  .bi-figures dt { font-size: 8.5px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; color: ${C.forest800}; margin: 0 0 3px; }
  .bi-figures dd { margin: 0; font-size: 11px; color: ${C.canopy950}; }
  .bi-figures .fig { font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums; font-size: 16px; font-weight: 700; }
  .bi-figures .words { font-size: 10px; letter-spacing: .04em; font-weight: 600; }
  .bi-fx { font-size: 9.5px; color: #5F6B57; margin: 0 0 10px; font-family: ${FONT_STACK.mono}; }
  .bi-sign-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 26px; margin-top: 30px; }
  .bi-sign-rule { border-top: 1.5px solid ${C.canopy950}; margin-top: 40px; }
  .bi-sign-role { margin: 6px 0 0; font-size: 9.5px; font-weight: 700; color: ${C.canopy950}; }
  .bi-sign-name { margin: 2px 0 0; font-size: 9.5px; color: #1F2937; }
  .bi-sign-cap { margin: 2px 0 0; font-size: 8.5px; color: #5F6B57; }
  .bi-stamp { margin-top: 22px; border: 1.5px dashed ${C.emerald600}; border-radius: 6px; padding: 8px 12px; font-size: 9px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; color: ${C.emerald600}; }
  .bi-prov { margin-top: 12px; font-size: 8px; color: #8B948B; letter-spacing: .03em; }
  @media print { .bi-sage tr, .bi-sign-grid { break-inside: avoid; } }
`;

export default function BankInstructionLetterView({ model }: { model: BankInstructionDocumentModel }) {
  return (
    <PluckLetterheadWebSheet
      docType={model.docType}
      reference={model.reference}
      date={model.date}
      footerNote="Treasury · Bank Mandate"
      diagonalWatermark={model.watermark}
    >
      <style>{BANK_CSS}</style>

      <div className="bi-top">
        <div>
          <span className="bi-pill">OFFICIAL BANK MANDATE</span>
          <p className="bi-ref">{model.reference}</p>
          <p className="bi-date">Date: {model.date}</p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <span className="bi-status">{model.status.replaceAll('_', ' ')}</span>
        </div>
      </div>

      <section className="bi-addr">
        <p className="bi-addr-head">{model.addresseeHeading}</p>
        {model.addresseeLines.length > 0 ? (
          <>
            <p className="bi-addr-name">{model.addresseeLines[0]}</p>
            {model.addresseeLines.slice(1).map((line, i) => (
              <p key={i} className="bi-addr-line">{line}</p>
            ))}
          </>
        ) : (
          <p className="bi-addr-line">Our bankers — corporate branch</p>
        )}
      </section>

      <h2 className="bi-subject">{model.subject}</h2>
      <p className="bi-para">{model.salutation}</p>
      <p className="bi-para">{model.opening}</p>

      <table className="bi-sage">
        <tbody>
          {model.coordinates.map((row) => (
            <tr key={row.label}>
              <th>{row.label}</th>
              <td className={/amount|account|rate|debit/i.test(row.label) ? 'num' : undefined}>{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <dl className="bi-figures">
        <div style={{ flex: '1 1 38%' }}>
          <dt>Amount in figures</dt>
          <dd className="fig">{model.figures}</dd>
        </div>
        <div style={{ flex: '1 1 62%' }}>
          <dt>Amount in words</dt>
          <dd className="words">{model.words}</dd>
        </div>
      </dl>
      {model.fxLine ? <p className="bi-fx">{model.fxLine}</p> : null}

      <p className="bi-para">{model.closing}</p>

      <section className="bi-sign-grid">
        {model.signatories.map((sig) => (
          <div key={sig.role}>
            <div className="bi-sign-rule" />
            <p className="bi-sign-role">{sig.role}</p>
            <p className="bi-sign-name">Name: {sig.name}</p>
            <p className="bi-sign-cap">{sig.caption}</p>
          </div>
        ))}
      </section>

      {model.stamp ? <div className="bi-stamp">{model.stamp}</div> : null}
      <p className="bi-prov">{model.provenance}</p>
    </PluckLetterheadWebSheet>
  );
}
