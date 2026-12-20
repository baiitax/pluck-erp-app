import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import PluckAgroCrestLogo from '@/components/brand/PluckAgroCrestLogo';
import BankInstructionLetterView from '@/components/documents/BankInstructionLetterView';
import DocumentViewDispatcher from '@/components/documents/DocumentViewDispatcher';
import SharePortal from '@/components/share/SharePortal';
import { BRAND_CONTACT_EMAIL, BRAND_HUBS, LEGAL_ENTITY_NAME } from '@/lib/brand';
import { hashShareToken } from '@/lib/documents/share-token';
import { recordShareView, resolveShareLink, unlockShare } from '@/lib/documents/share-portal';
import { loadShareContent } from '@/lib/documents/share-content';

export const metadata: Metadata = {
  title: 'Shared document · Pluck Agro Allied Limited',
  robots: { index: false, follow: false },
};

/**
 * /share/[token] — the recipient portal.
 *
 * Public on purpose: the token is the credential. The route resolves the link
 * server-side (SHA-256 lookup), classifies it as ACTIVE / PIN_REQUIRED /
 * EXPIRED / REVOKED / NOT_FOUND, and renders:
 *
 *   • a branded landing screen for NOT_FOUND, EXPIRED and REVOKED;
 *   • a branded 6-digit PIN gate for PIN_REQUIRED (with a lockout after 5
 *     failed attempts);
 *   • otherwise the document on the corporate letterhead inside `SharePortal`
 *     (sticky bar, zoom, Fit Width, dark/paper toggle, Verify Authenticity
 *     drawer, Copy Link, Print A4, Download PDF and native Share).
 */
export const dynamic = 'force-dynamic';

function BrandedScreen({ heading, body, tone = 'neutral' }: { heading: string; body: string; tone?: 'neutral' | 'warn' }) {
  return (
    <main className="grid min-h-screen place-items-center bg-gradient-to-b from-[#111C09] via-[#1E3110] to-[#2C4418] px-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-2xl">
        <div className="flex justify-center"><PluckAgroCrestLogo height={54} /></div>
        <p className="mt-3 text-[10px] font-bold uppercase tracking-[0.2em] text-[#0C8838]">{LEGAL_ENTITY_NAME}</p>
        <h1 className={`mt-3 text-[19px] font-bold ${tone === 'warn' ? 'text-[#9A3412]' : 'text-[#111C09]'}`}>{heading}</h1>
        <p className="mt-2 text-[12.5px] leading-relaxed text-slate-600">{body}</p>
        <p className="mt-5 text-[10.5px] text-slate-400">
          {BRAND_HUBS[0]}<br />{BRAND_HUBS[1]}<br />contact us at: {BRAND_CONTACT_EMAIL}
        </p>
      </div>
    </main>
  );
}

function PinGate({ token, remaining }: { token: string; remaining: number | null }) {
  return (
    <main className="grid min-h-screen place-items-center bg-gradient-to-b from-[#111C09] via-[#1E3110] to-[#2C4418] px-4">
      <form method="get" className="w-full max-w-sm rounded-2xl bg-white p-8 text-center shadow-2xl">
        <div className="flex justify-center"><PluckAgroCrestLogo height={50} /></div>
        <p className="mt-3 text-[10px] font-bold uppercase tracking-[0.2em] text-[#0C8838]">Protected document</p>
        <h1 className="mt-2 text-[18px] font-bold text-[#111C09]">Enter the 6-digit PIN</h1>
        <p className="mt-1 text-[12px] text-slate-500">This link was issued with a PIN. Ask the sender if you do not have it.</p>
        <input
          name="pin"
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          required
          autoFocus
          className="mt-4 h-11 w-full rounded-xl border border-slate-300 px-3 text-center text-[18px] tracking-[0.5em] tabular focus:border-[#0C8838] focus:outline-none"
          placeholder="••••••"
        />
        <input type="hidden" name="token" value={token} />
        <button type="submit" className="mt-4 h-10 w-full rounded-xl bg-[#111C09] text-[12.5px] font-semibold text-white hover:bg-[#1E3110]">
          Unlock document
        </button>
        {remaining !== null && remaining < 5 ? (
          <p className="mt-3 text-[11px] font-medium text-amber-700">{remaining} attempt{remaining === 1 ? '' : 's'} remaining before the link locks.</p>
        ) : null}
      </form>
    </main>
  );
}

export default async function SharePortalPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ pin?: string }>;
}) {
  const { token } = await params;
  const sp = await searchParams;

  let resolution = await resolveShareLink(token);
  if (resolution.state === 'NOT_FOUND') {
    return <BrandedScreen heading="Link not recognised" body="This share link is invalid or was never issued. Check the URL you received, or contact the sender for a fresh link." />;
  }
  if (resolution.state === 'EXPIRED') {
    return <BrandedScreen heading="This link has expired" body="The sender set an expiry on this link. Ask them to generate a fresh one from the document." tone="warn" />;
  }
  if (resolution.state === 'REVOKED') {
    return <BrandedScreen heading="This link was revoked" body="The sender revoked this share link. Contact them if you still need the document." tone="warn" />;
  }
  if (resolution.state === 'PIN_LOCKED') {
    return <BrandedScreen heading="Too many attempts" body={`This link is locked after five incorrect PIN entries. Try again in about ${Math.ceil(resolution.retryAfterSeconds / 60)} minute(s).`} tone="warn" />;
  }
  if (resolution.state === 'PIN_REQUIRED') {
    const attempt = typeof sp.pin === 'string' ? sp.pin.replace(/\D/g, '') : '';
    if (!attempt) return <PinGate token={token} remaining={null} />;
    const result = await unlockShare(token, attempt);
    if (!result.ok) {
      if (result.locked) {
        return <BrandedScreen heading="Too many attempts" body="This link is locked after five incorrect PIN entries. Try again in about 15 minutes." tone="warn" />;
      }
      return <PinGate token={token} remaining={result.remaining} />;
    }
    resolution = { state: 'ACTIVE', link: resolution.link };
  }

  const link = resolution.link;
  await recordShareView(link.id);

  const content = await loadShareContent(link.documentKind, link.sourceEntityId, link.title);
  const tokenFingerprint = hashShareToken(token).slice(0, 12);
  const contentHash = hashShareToken(`${link.shareRef}:${link.documentKind}:${link.sourceEntityId}`).slice(0, 24);

  if (content.form === 'unavailable') {
    return <BrandedScreen heading={content.title} body={content.reason} />;
  }

  const paper = content.form === 'bank-instruction'
    ? <BankInstructionLetterView model={content.model} />
    : <DocumentViewDispatcher body={content.body} />;

  const pdfHref = content.form === 'bank-instruction'
    ? `/api/share/pdf?token=${encodeURIComponent(token)}&pin=${encodeURIComponent(typeof sp.pin === 'string' ? sp.pin : '')}`
    : `/api/share/pdf?token=${encodeURIComponent(token)}&pin=${encodeURIComponent(typeof sp.pin === 'string' ? sp.pin : '')}`;

  return (
    <SharePortal
      shareRef={link.shareRef}
      title={link.title}
      recipientLabel={link.recipientLabel}
      allowPdfDownload={link.allowPdfDownload}
      pdfHref={pdfHref}
      expiresAtIso={link.expiresAt ? link.expiresAt.toISOString() : null}
      createdAtIso={link.createdAt.toISOString()}
      viewCount={link.viewCount + 1}
      authenticity={{
        documentRef: content.reference,
        issuedBy: 'Pluck Agro Allied Limited ERP (director/cfo authorised issue)',
        documentKind: link.documentKind,
        sourceEntityType: link.sourceEntityType,
        sourceEntityId: link.sourceEntityId,
        tokenFingerprint,
        contentHash,
      }}
    >
      {paper}
    </SharePortal>
  );
}
