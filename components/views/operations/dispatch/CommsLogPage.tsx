import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
    ActionButton, Chip, FilterBar, MonoLabel, PageBar, Pager, Panel, SkeletonRows, StatusChip, useCursorPages, type BarFacet,
} from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { canOpenView } from '../../../../lib/viewGates';
import { withViewTransition } from '../../../../lib/motion';
import { COMMS_LOG_RETENTION_DAYS, type CommsLogCursor, type CommsLogLineView, type CommsLogReader } from '../../../../lib/commsLogShapes';
import apiService from '../../../../services/apiService';
import {
    NOTHING_NAMED, WHEN_OPTIONS, WHO_READS, addNamed, logQuery, memberIdsOf, netOptions, parseCommsLogAnswer,
    type LogFilters, type LogWhen, type NamedSoFar,
} from './commsLogModel';
import { LogLines } from './CommsLogLine';
import PageBody from '../../../shared/ui/surface/PageBody';

/*
 * What happened on the nets, not what was said: joins, moves, orders, calls and lapses, newest first, as the server lets this
 * viewer read them (comms and dispatch everything, a lead their units' nets, a member their own lines: lib/db/commsLog.ts
 * getCommsLog). Every filter runs in SQL there, so the Pager is the server's (Newer / Older over useCursorPages). Beside it, the
 * no-audio card with its three reasons and who can read the log, the viewer's own reach marked. A Client has no page
 * (canOpenView refuses the key; the server refuses the read by role id). Reached from the comms board (staff) and from the dock
 * (a member, their own lines).
 */

type Cursor = CommsLogCursor;

/** A read the page could not land is an error, never an empty day. */
async function readPage(filters: LogFilters, cursor: Cursor | null): Promise<{ reader: CommsLogReader; lines: CommsLogLineView[]; next: Cursor | null }> {
    const page = parseCommsLogAnswer(await apiService.getCommsLog(logQuery(filters, cursor)));
    if (page === null) throw new Error('The comms log answer could not be read.');
    return page;
}

export default function CommsLogPage() {
    const fmt = useFormatDate();
    const { setActiveView } = useNavActions();
    const gate = useViewGateContext();
    const { memberById } = useMembers();
    const [filters, setFilters] = useState<LogFilters>(() => ({ when: 'all', pickedAt: Date.now(), net: null, member: null }));
    const [pickedNet, setPickedNet] = useState<{ key: string; name: string } | null>(null);
    // Who the server read this viewer as, from the first page's answer (the card marks it; the Member filter needs more than one).
    const [reader, setReader] = useState<CommsLogReader | null>(null);
    // Every net and person the pages read on this visit named: the Net and Member choices, so a pick never narrows them to itself.
    const [named, setNamed] = useState<NamedSoFar>(NOTHING_NAMED);
    const headingRef = useRef<HTMLHeadingElement>(null);

    const load = useCallback(async (cursor: Cursor | null) => {
        const page = await readPage(filters, cursor);
        setReader(page.reader);
        setNamed((prev) => addNamed(prev, page.lines));
        return { rows: page.lines, next: page.next };
    }, [filters]);
    const resetKey = `${filters.when}|${filters.pickedAt}|${filters.net ?? ''}|${filters.member ?? ''}`;
    const pages = useCursorPages<CommsLogLineView, Cursor>(load, resetKey);
    const ready = pages.status === 'ready' || pages.rows.length > 0;
    const narrowed = filters.when !== 'all' || filters.net !== null || filters.member !== null;

    const set = (patch: Partial<LogFilters>) => withViewTransition(() => setFilters((f) => ({ ...f, ...patch })));
    const clearAll = () => withViewTransition(() => {
        setPickedNet(null);
        setFilters({ when: 'all', pickedAt: Date.now(), net: null, member: null });
    });

    const nets = useMemo(() => netOptions(named.nets, pickedNet), [named.nets, pickedNet]);
    const memberOptions = useMemo(() => memberIdsOf(named.ids.map((id) => ({ actorId: id, subjectId: null })), filters.member)
        .map((id) => ({ value: id, label: memberById.get(id)?.name ?? null }))
        .filter((o): o is { value: number; label: string } => o.label !== null)
        .sort((a, b) => a.label.localeCompare(b.label)), [named.ids, filters.member, memberById]);

    const facets: BarFacet[] = [];
    if (nets.length > 1 || filters.net !== null) {
        facets.push({
            key: 'net', name: 'Net', anyLabel: 'Every net', value: filters.net,
            options: nets.map((n) => ({ value: n.key, label: n.label })),
            onChange: (v: string | number | null) => {
                const key = v === null ? null : String(v);
                setPickedNet(key === null ? null : { key, name: nets.find((n) => n.key === key)?.label ?? key });
                set({ net: key });
            },
        });
    }
    // A member reads only lines naming them: a Member filter is for a reader who sees more than their own.
    if (reader !== null && reader !== 'own' && (memberOptions.length > 1 || filters.member !== null)) {
        facets.push({
            key: 'member', name: 'Member', anyLabel: 'Everyone', value: filters.member,
            options: memberOptions,
            onChange: (v: string | number | null) => set({ member: v === null ? null : Number(v) }),
        });
    }

    const crumbs = canOpenView('dispatch', gate)
        ? [{ label: 'Dispatch console', onClick: () => setActiveView('dispatch'), hideNarrow: true }, { label: 'Comms log' }]
        : [{ label: 'Comms log' }];

    return (
        <div className="flex h-full min-h-0 flex-col" data-testid="comms-log-page">
            <PageBar icon="fa-list-ul" crumbs={crumbs} meta={`Kept ${COMMS_LOG_RETENTION_DAYS} days`} pageGutter />
            {/* The page scrolls as one column at any width; nothing in it is wider than the phone it is on. */}
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar" data-testid="comms-log-scroll">
                <PageBody className="grid grid-cols-1 items-start gap-5 py-5 lg:grid-cols-[minmax(0,1fr)_340px]">
                    <div className="flex min-w-0 flex-col gap-4">
                        <FilterBar
                            label="Filter the comms log"
                            quick={{
                                label: 'When',
                                options: WHEN_OPTIONS.map((o) => ({ key: o.key, label: o.label, count: null })),
                                value: filters.when,
                                defaultValue: 'all',
                                onChange: (k) => set({ when: k as LogWhen, pickedAt: Date.now() }),
                            }}
                            facets={facets}
                            onClearAll={clearAll}
                        />
                        {pages.status === 'loading' && pages.rows.length === 0 && <LogLoading />}
                        {pages.status === 'error' && (
                            <Panel padding="md" data-testid="comms-log-unavailable">
                                <p role="status" className="flex flex-wrap items-center gap-2 text-[12.5px] text-mute">
                                    <StatusChip word="Unavailable" size="sm" />
                                    {pages.page > 1 || pages.rows.length > 0 ? 'Couldn\'t read the older lines.' : 'Couldn\'t read the comms log.'}
                                    <ActionButton variant="link" size="sm" onClick={pages.retry}>Try again</ActionButton>
                                </p>
                            </Panel>
                        )}
                        {ready && pages.status !== 'error' && (
                            <div className="flex min-w-0 flex-col">
                            <section aria-label="Comms log" className="overflow-hidden rounded-[13px] border border-line bg-panel" data-testid="comms-log-lines">
                                <h2 ref={headingRef} tabIndex={-1} className="sr-only">{`Comms log, page ${pages.page}`}</h2>
                                {pages.rows.length === 0 ? (
                                    <p className="px-4 py-5 text-[13px] text-mute md:px-5" data-testid="comms-log-empty">
                                        {narrowed ? 'Nothing matches.' : reader === 'own' ? 'Nothing on the nets names you yet.' : 'Nothing on the nets yet.'}
                                    </p>
                                ) : (
                                    <LogLines lines={pages.rows} fmt={fmt} />
                                )}
                            </section>
                            <Pager className="mt-3"
                                page={pages.page}
                                pages={pages.hasOlder ? null : pages.page}
                                hasNext={pages.hasOlder}
                                words="time"
                                noun="lines"
                                nounOne="line"
                                order="newest first"
                                busy={pages.status === 'loading'}
                                focusRef={headingRef}
                                label="Comms log pages"
                                onPage={(n) => withViewTransition(() => (n > pages.page ? pages.older() : pages.newer()))}
                            />
                            </div>
                        )}
                    </div>
                    <NoAudioCard reader={reader} />
                </PageBody>
            </div>
        </div>
    );
}

function LogLoading() {
    return (
        <SkeletonRows rows={4} bar="h-6 rounded-md" label="Reading the log" delay={SKELETON_DELAY_MS} className="rounded-[13px] border border-line bg-panel p-4" data-testid="comms-log-loading" />
    );
}

/** Canon 1k "what we don't keep": the paragraph where somebody would go looking for a recording, then who can read the log. */
function NoAudioCard({ reader }: { reader: CommsLogReader | null }) {
    return (
        <aside aria-label="No audio, and why" data-testid="comms-log-no-audio" className="min-w-0 overflow-hidden rounded-[13px] border border-line bg-panel">
            <div className="flex h-11 items-center gap-2.5 border-b border-line-2 bg-chrome px-4">
                <i className="fa-solid fa-microphone-slash text-[11px] text-accent" aria-hidden="true" />
                <MonoLabel as="h2" size="sm" weight="bold" tone="accent" className="tracking-[0.1em]">No audio, and why</MonoLabel>
            </div>
            <div className="flex flex-col gap-3 px-4 py-4">
                <p className="rounded-[10px] border border-line bg-panel-2 p-3 text-[12.5px] leading-[1.6] text-ink-2" data-testid="no-audio">
                    <b className="font-semibold text-ink">We don&apos;t record voice.</b>
                    {' The log keeps who was on which net and when, who was moved and by whom, and any written call. What was said out loud stays between the people who said it.'}
                </p>
                <div className="flex flex-col gap-2" data-testid="no-audio-reasons">
                    <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.14em]">Why</MonoLabel>
                    <ol className="flex flex-col gap-1.5 text-[12px] leading-[1.55] text-mute">
                        <li><b className="font-semibold text-ink-2">Consent.</b> Joining a net is agreeing to be heard, not archived.</li>
                        <li><b className="font-semibold text-ink-2">Liability.</b> A stored argument is something an org will one day use against one of its own.</li>
                        <li><b className="font-semibold text-ink-2">Cost.</b> Keeping audio is the fastest way to a bill nobody approved.</li>
                    </ol>
                </div>
                <div className="flex flex-col gap-2 border-t border-line-2 pt-3" data-testid="who-reads">
                    <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.14em]">Who can read it</MonoLabel>
                    <ul className="flex flex-col gap-2">
                        {WHO_READS.map((w) => {
                            const yours = w.reader === reader;
                            return (
                                <li key={w.reader} data-reader={w.reader} aria-current={yours ? 'true' : undefined} className="flex items-start gap-2.5">
                                    <i className={cx('fa-solid mt-[3px] w-3 text-[10px]', w.icon, w.reader === 'debrief' || yours ? 'text-accent' : 'text-dim')} aria-hidden="true" />
                                    <span className={cx('min-w-0 flex-1 text-[12px] leading-[1.5]', yours ? 'text-ink' : 'text-mute')}>{w.words}</span>
                                    {yours && <Chip size="sm" tone="accent" className="shrink-0">You</Chip>}
                                </li>
                            );
                        })}
                    </ul>
                </div>
            </div>
        </aside>
    );
}
