/**
 * Export compliance pills.
 *
 * A container is only export-ready when the document vault holds the four
 * mandatory instruments. Presence is read straight off `export_documents`
 * (`document_type`) — an absent type renders as MISSING, never as a blank.
 *
 *   BILL_OF_LADING        BL     — title to the goods
 *   FORM_NXP              NXP    — CBN Form NXP / e-Form (export proceeds)
 *   PHYTOSANITARY         PHYTO  — plant health certificate
 *   CERTIFICATE_OF_ORIGIN COO    — origin / preference
 *   COMMERCIAL_INVOICE    INV    — optional at capture, required at bank
 *   PACKING_LIST          P/L    — optional at capture, required at bank
 */
export const COMPLIANCE_DOCS = [
  { type: 'BILL_OF_LADING', short: 'BL', label: 'Bill of Lading', required: true },
  { type: 'FORM_NXP', short: 'NXP', label: 'Form NXP / e-Form', required: true },
  { type: 'PHYTOSANITARY', short: 'PHYTO', label: 'Phytosanitary certificate', required: true },
  { type: 'CERTIFICATE_OF_ORIGIN', short: 'COO', label: 'Certificate of origin', required: true },
  { type: 'COMMERCIAL_INVOICE', short: 'INV', label: 'Commercial invoice', required: false },
  { type: 'PACKING_LIST', short: 'P/L', label: 'Packing list', required: false },
] as const;

export interface ComplianceDoc {
  id: string;
  documentType: string;
  documentNo: string | null;
  fileUrl: string | null;
}

/** Number of mandatory instruments present (0–4). */
export function requiredOnFile(documents: ComplianceDoc[]): number {
  return COMPLIANCE_DOCS.filter((doc) => doc.required && documents.some((d) => d.documentType === doc.type)).length;
}

export default function CompliancePills({ documents }: { documents: ComplianceDoc[] }) {
  const onFile = requiredOnFile(documents);
  const totalRequired = COMPLIANCE_DOCS.filter((d) => d.required).length;

  return (
    <div className="min-w-[150px] space-y-1">
      <div className="flex flex-wrap gap-1">
        {COMPLIANCE_DOCS.map((doc) => {
          const match = documents.find((d) => d.documentType === doc.type);
          if (!match) {
            return (
              <span
                key={doc.type}
                title={`${doc.label} — ${doc.required ? 'REQUIRED, missing' : 'not filed'}`}
                className={`cfo-pill ${doc.required ? 'border border-dashed border-rose-300 bg-rose-50/60 text-rose-600' : 'border border-dashed border-slate-300 text-slate-400'}`}
              >
                {doc.short} −
              </span>
            );
          }
          const body = (
            <>
              {doc.short} ✓{match.documentNo ? <span className="ml-1 font-normal opacity-70">{match.documentNo}</span> : null}
            </>
          );
          return match.fileUrl ? (
            <a
              key={doc.type}
              href={match.fileUrl}
              target="_blank"
              rel="noreferrer"
              title={`${doc.label} ${match.documentNo ?? ''}`}
              className="cfo-pill cfo-pill-green hover:underline"
            >
              {body}
            </a>
          ) : (
            <span key={doc.type} title={`${doc.label} ${match.documentNo ?? ''} (recorded, no file)`} className="cfo-pill cfo-pill-blue">
              {body}
            </span>
          );
        })}
      </div>
      <p className={`text-[9.5px] font-semibold ${onFile === totalRequired ? 'text-emerald-600' : 'text-rose-600'}`}>
        {onFile}/{totalRequired} mandatory on file
      </p>
    </div>
  );
}
