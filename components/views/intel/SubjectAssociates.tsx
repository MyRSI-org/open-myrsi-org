import React, { useCallback, useRef, useState } from 'react';
import { ActionButton, MonoLabel, Pager, Panel, useCursorPages, usePageSize } from '../../shared/ui';
import type { IntelAssociate, IntelNamedOrg } from '../../../lib/intelReads';
import type { IntelSubjectKind } from '../../../lib/intelVocab';
import SubjectChip from '../../shared/ui/surface/SubjectChip';
import IntelSubjectChip from './IntelSubjectChip';
import { associateMeta, landAssociatesPage } from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import { readIntel, useIntelRefresh } from './intelClient';

/**
 * The file's Associates (v15's Known Members on an org and Affiliations on a person): the subjects our accepted records the reader clears put together, as the server read
 * them for THIS reader (`intel_subject_associates`). One SubjectChip row each (its one word, the peek, a link by uuid), most records first, with a quiet rule of its weight
 * against the page's strongest (the Intelligence directions, 1 Dec: read-only, no new read); what the reader may not open is an org's count, never a name (a person's has
 * none, its names say it all); a failed read says so and never draws an empty. A person's other orgs, named on their records with no file this reader can open, are listed by
 * name under them. `onAdd` (a member who may file) opens File a report on the link itself: an affiliation is a report's, so it shows here once an officer accepts it.
 */
export default function SubjectAssociates({ id, kind, onAdd = null }: { id: string; kind: IntelSubjectKind; onAdd?: (() => void) | null }) {
    const [size, setSize] = usePageSize('intel-subject-associates');
    // A page move hands the focus to the section (named by its heading): the kit label takes no ref.
    const headRef = useRef<HTMLElement | null>(null);
    const [counts, setCounts] = useState<{ total: number; withheld: number; named: IntelNamedOrg[]; namedMore: number } | null>(null);
    const load = useCallback(async (cursor: string | null) => {
        const page = landAssociatesPage(await readIntel(`intel_subject_associates&id=${encodeURIComponent(id)}&limit=${size}${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`));
        if (!page) throw new Error('bad associates page');
        if (cursor === null) setCounts({ total: page.total, withheld: page.withheld, named: page.named, namedMore: page.namedMore });
        return { rows: page.rows, next: page.next };
    }, [id, size]);
    const pages = useCursorPages<IntelAssociate, string>(load, `${id}|${size}`);
    useIntelRefresh(pages.refresh, 'intel');

    const title = kind === 'org' ? 'Known members' : 'Affiliations';
    const withheld = counts?.withheld ?? 0;
    const named = counts?.named ?? [];
    // With no row the reader may open, the withheld count is the whole answer: never a "nothing" beside it, never "more".
    const none = counts?.total === 0;
    // Each row's weight (records named together) against the strongest on this page, drawn as a quiet rule: the list is
    // ranked by it, so the rule lets the eye see where the ties thin out.
    const strongest = Math.max(1, ...pages.rows.map((a) => a.records));
    return (
        <section ref={headRef} tabIndex={-1} aria-labelledby="associates-head" className="flex max-w-[60rem] flex-col gap-3" data-testid="subject-associates">
            <Panel padding="none" className="px-3.5 py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <MonoLabel as="h3" id="associates-head" size="xs" tone="accent" weight="semibold">{title}</MonoLabel>
                    <span className="ml-auto flex items-center gap-3">
                        {counts !== null && counts.total > 0 && (
                            <MonoLabel size="sm" tone="faint" className="tracking-[0.08em]" data-testid="associates-total">
                                {`${counts.total.toLocaleString('en-GB')} you can open`}
                            </MonoLabel>
                        )}
                        {onAdd && (
                            <ActionButton size="sm" variant="ghost" onClick={onAdd} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} data-testid="associates-add">
                                {kind === 'org' ? 'Add a member' : 'Add an affiliation'}
                            </ActionButton>
                        )}
                    </span>
                </div>
                {pages.status === 'loading' && pages.rows.length === 0 && <IntelSkeleton rows={3} label="Reading the associates" className="mt-2" />}
                {pages.status === 'error' && <IntelUnavailable what={pages.rows.length > 0 ? 'the next page' : 'the associates'} onRetry={pages.retry} className="mt-2" testId="associates-unavailable" />}
                {pages.status === 'ready' && pages.rows.length === 0 && pages.page === 1 && withheld === 0 && named.length === 0 && (
                    <p className="mt-2 text-[12.5px] text-mute" data-testid="associates-empty">
                        {kind === 'org' ? 'No accepted record you can read names a member of this org.' : 'No accepted record you can read names an org they belong to.'}
                    </p>
                )}
                {pages.rows.length > 0 && (
                    <ul key={pages.page} aria-label={title} className="sf-stagger mt-1.5 flex flex-col" data-testid="associates-list">
                        {pages.rows.map((a) => (
                            <li key={a.subject.id} className="grid grid-cols-1 items-center gap-x-4 border-b border-line-2 py-2 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_8rem]" data-associate={a.subject.id}>
                                <IntelSubjectChip subject={{ id: a.subject.id, handle: a.subject.handle, kind: a.subject.kind, standing: a.word, meta: associateMeta(a.records) }} density="row" />
                                <span aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-line-2 max-sm:hidden">
                                    <span className="block h-full rounded-full bg-line-strong" data-associate-weight={a.records} style={{ width: `${Math.round((a.records / strongest) * 100)}%` }} />
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                {named.length > 0 && pages.status !== 'error' && (
                    <div className={pages.rows.length > 0 ? 'mt-2 border-t border-line-2 pt-2' : 'mt-2'} data-testid="associates-named">
                        <p className="text-[11.5px] text-mute">Named on their records, with no file you can open</p>
                        <ul aria-label="Orgs named on their records" className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                            {named.map((n) => (
                                <li key={n.handle} className="flex items-center gap-2">
                                    <SubjectChip subject={{ id: null, handle: n.handle, kind: 'org' }} density="inline" peek={false} />
                                    <span className="text-[11.5px] text-faint">{`${n.records.toLocaleString('en-GB')} ${n.records === 1 ? 'record' : 'records'}`}</span>
                                </li>
                            ))}
                            {(counts?.namedMore ?? 0) > 0 && <li className="text-[11.5px] text-mute">{`and ${(counts?.namedMore ?? 0).toLocaleString('en-GB')} more`}</li>}
                        </ul>
                    </div>
                )}
                {withheld > 0 && (
                    <p className={none ? 'mt-2 text-[12.5px] text-mute' : 'mt-2 border-t border-line-2 pt-2 text-[11.5px] text-mute'} data-testid="associates-withheld">
                        {none
                            ? `${withheld.toLocaleString('en-GB')} ${withheld === 1 ? 'associate is' : 'associates are'} withheld from you.`
                            : `${withheld.toLocaleString('en-GB')} more ${withheld === 1 ? 'is' : 'are'} withheld from you.`}
                    </p>
                )}
            </Panel>
            {(pages.rows.length > 0 || pages.page > 1) && pages.status !== 'error' && (
                <Pager
                    page={pages.page}
                    pages={null}
                    total={counts?.total ?? null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="associates"
                    nounOne="associate"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="Associate pages"
                />
            )}
        </section>
    );
}
