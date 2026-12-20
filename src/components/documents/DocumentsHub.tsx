'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BsArrowRight, BsChevronLeft, BsFileEarmarkText, BsSearch, BsXCircle,
} from 'react-icons/bs';

import {
  defaultActiveType, filterHubDocuments, filterHubRecords, hubGroupsFor,
  type HubDocument, type HubRecord,
} from '@/lib/documents/hub';

/**
 * Documents hub — "pick a paper, pick a record, open it".
 *
 * Replaces the old wall of every document × every record: one search box, one
 * group filter, one selected document and a compact record picker. Everything
 * is client-side over data the server already loaded, so a keystroke never
 * makes a request. Record links are real `<Link>`s so Next prefetches them on
 * hover/viewport and the document opens instantly.
 *
 * Layout: two panes from `lg` (document list → record picker); below `lg` the
 * list collapses into a single column and the selected document's records
 * replace it, with a Back control — a phone gets one screen of content, not
 * two scroll-stacked panes.
 *
 * Deep links: a sidebar item like `/documents#logistics` lands with that group
 * already selected; the hash is read on mount and on hashchange.
 */
export default function DocumentsHub({ documents }: { documents: HubDocument[] }) {
  const [query, setQuery] = useState('');
  const [recordQuery, setRecordQuery] = useState('');
  const [group, setGroup] = useState<string>('all');
  const [activeType, setActiveType] = useState<string | null>(() => defaultActiveType(documents));
  /** Below `lg`, whether the record picker is showing instead of the list. */
  const [pane, setPane] = useState<'list' | 'records'>('list');
  const searchRef = useRef<HTMLInputElement>(null);

  const groups = useMemo(() => hubGroupsFor(documents), [documents]);
  const filteredDocs = useMemo(() => filterHubDocuments(documents, { query, group }), [documents, query, group]);
  const activeDoc = useMemo(
    () => documents.find((doc) => doc.type === activeType) ?? filteredDocs[0] ?? null,
    [documents, activeType, filteredDocs],
  );
  const activeRecords: HubRecord[] = useMemo(
    () => (activeDoc ? filterHubRecords(activeDoc, { query, recordQuery }) : []),
    [activeDoc, query, recordQuery],
  );

  // Group deep links: /documents#logistics selects the Logistics group.
  useEffect(() => {
    const applyHash = () => {
      const hash = window.location.hash.replace(/^#/, '');
      if (!hash) return;
      setGroup(groups.some((g) => g.id === hash) ? hash : 'all');
    };
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, [groups]);

  // `/` focuses search, Escape clears it — the two shortcuts people reach for.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (event.key === '/' && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === 'Escape' && document.activeElement === searchRef.current && query !== '') {
        setQuery('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [query]);

  function selectDocument(type: string) {
    setActiveType(type);
    setRecordQuery('');
    setPane('records');
  }

  const totalRecords = useMemo(() => filteredDocs.reduce((sum, doc) => sum + doc.records.length, 0), [filteredDocs]);

  return (
    <div className="space-y-4">
      {/* ---- Toolbar: search + group filter ------------------------------- */}
      <div className="surface overflow-hidden">
        <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
          <label className="relative min-w-0 flex-1">
            <BsSearch className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={13} aria-hidden />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => { setQuery(event.target.value); setPane('list'); }}
              placeholder="Search a document or a reference — PO number, waybill, date, supplier…"
              aria-label="Search documents and records"
              className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-9 text-[13px] text-slate-800 outline-none transition placeholder:text-slate-400 focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/25"
            />
            {query !== '' && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 transition-colors duration-150 hover:text-slate-700"
              >
                <BsXCircle size={14} aria-hidden />
              </button>
            )}
          </label>
          <p className="shrink-0 text-[11.5px] text-slate-500" aria-live="polite">
            <span className="num font-semibold text-slate-700">{filteredDocs.length}</span> document
            {filteredDocs.length === 1 ? '' : 's'} · <span className="num font-semibold text-slate-700">{totalRecords}</span> record
            {totalRecords === 1 ? '' : 's'}
          </p>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto border-t border-slate-200/70 px-3 py-2" role="group" aria-label="Filter by document group">
          <button
            type="button"
            onClick={() => { setGroup('all'); setPane('list'); }}
            aria-pressed={group === 'all'}
            className={`shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition-colors duration-150 ${group === 'all' ? 'bg-[#111C09] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
          >
            All documents
          </button>
          {groups.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => { setGroup(item.id); setPane('list'); }}
              aria-pressed={group === item.id}
              className={`shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition-colors duration-150 ${group === item.id ? 'bg-[#111C09] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              {item.label} <span className="num opacity-70">{item.count}</span>
            </button>
          ))}
        </div>
      </div>

      {filteredDocs.length === 0 ? (
        <div className="surface px-6 py-14 text-center">
          <p className="text-[13px] font-medium text-slate-600">No document matches “{query}”.</p>
          <button
            type="button"
            onClick={() => { setQuery(''); setGroup('all'); }}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-[11.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50"
          >
            <BsXCircle size={11} aria-hidden /> Clear filters
          </button>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          {/* ---- Pane 1: the document list ------------------------------ */}
          <ul className={`space-y-1.5 ${pane === 'records' ? 'hidden lg:block' : ''}`}>
            {filteredDocs.map((doc) => {
              const active = activeDoc?.type === doc.type;
              const records = filterHubRecords(doc, { query, recordQuery: '' });
              return (
                <li key={doc.type}>
                  <button
                    type="button"
                    onClick={() => selectDocument(doc.type)}
                    aria-current={active ? 'true' : undefined} /* the selected document in the list */
                    className={`w-full rounded-xl border px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30 ${
                      active
                        ? 'border-[#0C8838]/50 bg-[#0C8838]/[0.06]'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60'
                    }`}
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`text-[12.5px] font-semibold ${active ? 'text-[#0A6B2C]' : 'text-slate-900'}`}>{doc.label}</span>
                      <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold num ${records.length > 0 ? 'bg-slate-100 text-slate-600' : 'bg-slate-100 text-slate-400'}`}>
                        {records.length}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">{doc.blurb}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          {/* ---- Pane 2: record picker for the selected document -------- */}
          <section
            aria-label="Records"
            className={`surface overflow-hidden ${pane === 'list' && activeDoc ? 'hidden lg:block' : ''}`}
          >
            {activeDoc ? (
              <>
                <header className="border-b border-slate-200/80 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setPane('list')}
                    className="mb-2 inline-flex items-center gap-1 text-[11.5px] font-semibold text-slate-500 transition-colors duration-150 hover:text-slate-900 lg:hidden"
                  >
                    <BsChevronLeft size={11} aria-hidden /> All documents
                  </button>
                  <h3 className="text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">{activeDoc.label}</h3>
                  <p className="mt-0.5 max-w-2xl text-[11.5px] leading-relaxed text-slate-500">{activeDoc.blurb}</p>
                  <label className="relative mt-2.5 block">
                    <BsSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={11} aria-hidden />
                    <input
                      value={recordQuery}
                      onChange={(event) => setRecordQuery(event.target.value)}
                      placeholder={`Filter ${activeDoc.records.length} record${activeDoc.records.length === 1 ? '' : 's'}…`}
                      aria-label={`Filter records for ${activeDoc.label}`}
                      className="h-8 w-full rounded-lg border border-slate-200 bg-white pl-7 pr-2.5 text-[12px] text-slate-800 outline-none transition placeholder:text-slate-400 focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/25"
                    />
                  </label>
                </header>

                {activeRecords.length === 0 ? (
                  <div className="px-4 py-10 text-center">
                    <BsFileEarmarkText size={22} className="mx-auto text-slate-300" aria-hidden />
                    <p className="mt-2 text-[12.5px] font-medium text-slate-600">
                      {activeDoc.records.length === 0 ? 'No records available yet.' : `No record matches “${recordQuery}”.`}
                    </p>
                  </div>
                ) : (
                  <ul className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto">
                    {activeRecords.map((record) => (
                      <li key={record.id}>
                        <Link
                          href={`/documents/${activeDoc.type}/${encodeURIComponent(record.id)}`}
                          className="group flex items-center justify-between gap-3 px-4 py-2.5 transition-colors duration-150 hover:bg-[#0C8838]/[0.05]"
                        >
                          <span className="min-w-0">
                            <span className="num block truncate text-[12.5px] font-semibold text-slate-800 group-hover:text-[#0A6B2C]">{record.label}</span>
                            <span className="block truncate text-[10.5px] text-slate-400">{record.hint}</span>
                          </span>
                          <BsArrowRight size={13} className="shrink-0 text-slate-300 transition-colors duration-150 group-hover:text-[#0C8838]" aria-hidden />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <div className="px-4 py-12 text-center text-[12.5px] text-slate-500">
                Select a document to see the records you can issue it for.
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
