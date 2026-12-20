import type { DocType } from '@/lib/documents/loaders';
import type { DocDefinition } from '@/lib/documents/registry';

/**
 * ============================================================================
 *  DOCUMENTS HUB — the model behind /documents
 *  ---------------------------------------------------------------------------
 *  The hub is a "pick a document, pick a record" studio, not a wall of links.
 *  This module is the pure half: it maps a group name to a URL-safe id, builds
 *  the group filter counts, and does the searching. The server page loads the
 *  records and hands plain JSON to the client component; the client calls these
 *  functions on every keystroke. Everything here is synchronous and I/O-free,
 *  so the search behaviour can be unit-tested without a DOM.
 * ============================================================================
 */

/** One row in a document's record picker. */
export interface HubRecord {
  /** The value that goes into `/documents/<type>/<id>`. */
  id: string;
  /** The display label, e.g. `PO-26-12897` or `2026-12-15`. */
  label: string;
  /** Secondary line, e.g. buyer · date · status. */
  hint: string;
}

/** A document type in the catalogue, with the records it can be issued for. */
export interface HubDocument {
  type: DocType;
  label: string;
  blurb: string;
  /** The group as it appears on the registry, e.g. "Ledgers & reports". */
  group: string;
  /** URL-safe group id, e.g. "ledgers-reports". Also the nav anchor. */
  groupId: string;
  records: HubRecord[];
  /** Rows available for this kind, which may exceed `records.length`. */
  total: number;
}

/** One filter chip above the document list. */
export interface HubGroup {
  id: string;
  label: string;
  /** How many document types sit in this group. */
  count: number;
}

/** "Ledgers & reports" → "ledgers-reports". Same slugs the sidebar anchors use. */
export function hubGroupId(group: DocDefinition['group'] | string): string {
  return group.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

/** Group filter chips, in first-seen order, with document-type counts. */
export function hubGroupsFor(documents: readonly HubDocument[]): HubGroup[] {
  const order: string[] = [];
  const label = new Map<string, string>();
  const count = new Map<string, number>();
  for (const doc of documents) {
    if (!count.has(doc.groupId)) {
      order.push(doc.groupId);
      label.set(doc.groupId, doc.group);
      count.set(doc.groupId, 0);
    }
    count.set(doc.groupId, (count.get(doc.groupId) ?? 0) + 1);
  }
  return order.map((id) => ({ id, label: label.get(id) ?? id, count: count.get(id) ?? 0 }));
}

/** TRUE when the document's own title or blurb contains the query. */
function documentMatchesText(doc: HubDocument, needle: string): boolean {
  if (needle === '') return true;
  return doc.label.toLowerCase().includes(needle) || doc.blurb.toLowerCase().includes(needle);
}

/** TRUE when any record of the document matches the query (label or hint). */
function documentMatchesRecords(doc: HubDocument, needle: string): boolean {
  if (needle === '') return true;
  return doc.records.some(
    (record) => record.label.toLowerCase().includes(needle) || record.hint.toLowerCase().includes(needle),
  );
}

/**
 * Filter the document list by group and free text.
 *
 * A query matches a document if its label, its blurb, OR any of its records
 * matches — so typing a PO number finds the "Commercial invoice" card without
 * the user having to know which document type carries that PO.
 */
export function filterHubDocuments(
  documents: readonly HubDocument[],
  options: { query?: string; group?: string | null },
): HubDocument[] {
  const needle = (options.query ?? '').trim().toLowerCase();
  const group = options.group && options.group !== 'all' ? options.group : null;
  return documents.filter((doc) => {
    if (group && doc.groupId !== group) return false;
    if (needle === '') return true;
    return documentMatchesText(doc, needle) || documentMatchesRecords(doc, needle);
  });
}

/**
 * Filter the record picker for one document.
 *
 * `pageQuery` is the hub-level search box, applied to the records ONLY when it
 * did not already match the document itself — otherwise selecting "Waybill"
 * while "waybill" is typed in the hub search would hide every waybill.
 */
export function filterHubRecords(
  doc: HubDocument,
  options: { query?: string; recordQuery?: string },
): HubRecord[] {
  const page = (options.query ?? '').trim().toLowerCase();
  const local = (options.recordQuery ?? '').trim().toLowerCase();
  const pageAppliesToRecords = page !== '' && !documentMatchesText(doc, page);
  return doc.records.filter((record) => {
    const label = record.label.toLowerCase();
    const hint = record.hint.toLowerCase();
    if (pageAppliesToRecords && !label.includes(page) && !hint.includes(page)) return false;
    if (local !== '' && !label.includes(local) && !hint.includes(local)) return false;
    return true;
  });
}

/** The document type to open on first paint: the first one that has records. */
export function defaultActiveType(documents: readonly HubDocument[]): string | null {
  return documents.find((doc) => doc.records.length > 0)?.type ?? documents[0]?.type ?? null;
}
