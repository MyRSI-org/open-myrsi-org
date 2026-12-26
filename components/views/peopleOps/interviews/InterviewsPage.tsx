import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActionButton, FilterBar, MonoLabel, Pager, Segmented, SkeletonRows, useCursorPages, usePageSize } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { cx } from '../../../shared/ui/surface/cx';
import type { PeopleInterviewRow } from '../../../../lib/peopleOpsReads';
import { HIDDEN_WHILE_RECUSED, SEAT_RECUSED_WORDS } from '../../../../lib/recusalWords';
import { recusalReasonWords } from '../withheldRecusal';
import type { InterviewEntry, InterviewSheetView, InterviewsRead } from '../peopleOpsClient';
import { ReadFailed } from '../ReadFailed';
import { slotWords } from '../recruitment/recruitmentModel';
import { bandsOf, isSeated, panelLine, sittingIds, sittingWords, tonightWord, untilWords } from './interviewsModel';
import InterviewProtocol from './InterviewProtocol';
import { SittingNames } from './SittingNames';

/**
 * Interviews: one list where v15 had two tabs, Mine (the interviews the viewer leads or sits on,
 * `people_interviews?scope=mine`) and All (`scope=all`, `hr:recruiter`; a withheld interview kept in place as its time).
 * Today's band says it is tonight. A seated row's Conduct opens the protocol inline (InterviewProtocol: per-question
 * autosave, the parallel panel line, Score 1 to 5, the verdict). A caseworker reads a row's combined sheet through View. The
 * candidate is never offered the protocol, nor its name. Schedule, Reschedule (opened on the row's sheet) and Delete are the
 * kept writers, each on its own permission, hidden without it.
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

export interface InterviewsPageProps {
    load: (scope: 'mine' | 'all', limit: number, after: string | null) => Promise<InterviewsRead>;
    loadSheet: (id: string) => Promise<InterviewSheetView>;
    act: Act;
    viewerId: number;
    can: (permission: string) => boolean;
    now: number;
    timeZone?: string;
    /** The protocol's name and question count (the org's templates), or null. */
    protocolOf: (templateId: number | null) => { name: string; questions: number } | null;
    nameOf: (userId: number) => string;
    onSchedule?: () => void;
    /** Reschedule (hr:recruiter, an open interview the row says they may write): the caller reads the row's sheet and opens the dialog on it. */
    onReschedule: (row: PeopleInterviewRow) => void;
    /** Delete (hr:manager, confirmed by the caller, on a row they may write); absent, hidden. */
    onDelete?: (interviewId: string) => Promise<boolean>;
    refreshSignal?: number;
}

const RECRUITER = 'hr:recruiter';

/** The slot: a readable row's, or a withheld one's (its slot is all it keeps, so it reads as an open one). */
function TimeCell({ row, now, timeZone }: { row: { scheduledAt: string | null; completedAt?: string | null }; now: number; timeZone?: string }) {
    const when = row.completedAt ?? row.scheduledAt;
    if (!when) return <span className="font-mono text-[11px] text-mute">No slot yet</span>;
    // slotWords: "Tonight 20:30", "Sat 19:00", "12 Oct 19:00": the day, then the time.
    const words = slotWords(when, now, timeZone);
    const cut = words.lastIndexOf(' ');
    const day = cut > 0 ? words.slice(0, cut) : words;
    const time = cut > 0 ? words.slice(cut + 1) : '';
    const today = day === 'Today' || day === 'Tonight';
    return (
        <span className="flex flex-col">
            <span className="font-mono text-[13px] font-bold tabular-nums text-ink">{row.completedAt ? day : time}</span>
            <span className="font-mono text-[10.5px] text-mute">{row.completedAt ? 'done' : today ? untilWords(row.scheduledAt, now) : day}</span>
        </span>
    );
}

export default function InterviewsPage(p: InterviewsPageProps) {
    const { load, loadSheet, act, viewerId, can, now, timeZone, protocolOf, nameOf, refreshSignal = 0 } = p;
    const recruiter = can(RECRUITER);
    const [scope, setScope] = useState<'mine' | 'all'>('mine');
    const [openId, setOpenId] = useState<string | null>(null);
    const [size, setSize] = usePageSize('people-interviews');
    const headRef = useRef<HTMLHeadingElement>(null);
    /** The protocol is the seat's to work and a caseworker's to read; never anyone else's (the candidate). */
    // A caseworker opens a row the server says they read at full; a row read at `row` offers no View the sheet would refuse.
    const mayOpenRow = (row: PeopleInterviewRow) => isSeated(row, viewerId) || (recruiter && row.mayView);
    const mayOpen = mayOpenRow;
    const read = useCallback(async (cursor: string | null) => {
        const r = await load(scope, size, cursor);
        return { rows: r.rows, next: r.next, unsure: r.unsure };
    }, [load, scope, size]);
    const pages = useCursorPages<InterviewEntry, string>(read, `${scope}|${size}`);
    const { refresh } = pages;
    const seenRef = useRef(refreshSignal);
    useEffect(() => {
        if (seenRef.current === refreshSignal) return;
        seenRef.current = refreshSignal;
        refresh();
    }, [refreshSignal, refresh]);

    // v15's Manage interviews searched its list; this read takes no query, so the box narrows the page on screen and says so.
    const [query, setQuery] = useState('');
    const needle = query.trim().toLowerCase();
    const matches = (e: InterviewEntry) => {
        if (!needle) return true;
        if (e.withheld) return false;
        const protocol = mayOpenRow(e) ? protocolOf(e.templateId)?.name ?? '' : '';
        return [e.candidateName, protocol, mayOpenRow(e) ? sittingWords(e, viewerId, nameOf) : ''].some((t) => t.toLowerCase().includes(needle));
    };
    const shownRows = pages.rows.filter(matches);
    const bands = bandsOf(shownRows, now, timeZone);

    const rowOf = (row: PeopleInterviewRow) => {
        const seated = isSeated(row, viewerId);
        const open = openId === row.id;
        const protocol = mayOpen(row) ? protocolOf(row.templateId) : null;
        const words = [
            protocol ? protocol.name : null,
            protocol ? `${protocol.questions} ${protocol.questions === 1 ? 'question' : 'questions'}` : null,
        ].filter(Boolean).join(' · ');
        const sits = mayOpen(row) && sittingIds(row, viewerId).length > 0;
        const verb = !mayOpen(row) ? null : (seated && !row.completedAt ? 'Conduct' : 'View');
        return (
            <li key={row.id} className={cx('min-w-0 border-b border-line-2 last:border-b-0', open && 'bg-panel-2')} data-interview-row={row.id}>
                <div className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-2 px-4 py-3 md:grid-cols-[4.5rem_minmax(0,1fr)_auto]">
                    <TimeCell row={row} now={now} timeZone={timeZone} />
                    <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[13.5px] font-semibold text-ink">{row.candidateName || 'Unnamed candidate'}</span>
                        {(words || sits) && (
                            <span className="truncate text-[11.5px] text-mute" data-interview-line="">
                                {words}{words && sits && ' · '}{sits && <SittingNames row={row} viewerId={viewerId} nameOf={nameOf} now={now} />}
                            </span>
                        )}
                    </span>
                    <span className="col-span-2 flex flex-wrap items-center justify-end gap-2 md:col-span-1">
                        {row.completedAt && <MonoLabel size="xs" tone="ok">Complete</MonoLabel>}
                        {!row.completedAt && seated && !open && <MonoLabel size="xs" tone="ok" className="md:hidden">Yours</MonoLabel>}
                        {recruiter && !row.completedAt && row.mayWrite && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => p.onReschedule(row)} data-verb="reschedule">Reschedule</ActionButton>
                        )}
                        {p.onDelete && row.mayWrite && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { void p.onDelete?.(row.id).then((done) => { if (done) refresh(); }); }} data-verb="delete">Delete</ActionButton>
                        )}
                        {verb && (
                            <ActionButton
                                variant={verb === 'Conduct' ? 'primary' : 'ghost'}
                                size="sm"
                                className="max-md:min-h-11"
                                aria-expanded={open}
                                onClick={() => setOpenId(open ? null : row.id)}
                                data-verb={verb.toLowerCase()}
                            >
                                {open ? 'Close' : verb}
                            </ActionButton>
                        )}
                    </span>
                </div>
                {open && verb && (
                    <InterviewProtocol
                        interviewId={row.id}
                        viewerId={viewerId}
                        load={loadSheet}
                        act={act}
                        nameOf={nameOf}
                        panel={seated ? panelLine(row, viewerId, nameOf) : null}
                        onCompleted={() => { setOpenId(null); refresh(); }}
                    />
                )}
            </li>
        );
    };

    const band = (key: string, title: string, rows: PeopleInterviewRow[], accent = false) => rows.length === 0 ? null : (
        <section key={key} aria-label={title} data-interview-band={key}>
            <h3 className={cx('flex items-center gap-2 border-b border-line-2 px-4 py-2', accent && 'text-info')}>
                {accent && <span aria-hidden="true" className="size-1.5 rounded-full bg-info" />}
                <MonoLabel size="xs" tone={accent ? 'info' : 'dim'} weight="bold">{title}</MonoLabel>
            </h3>
            <ul className="flex min-w-0 flex-col">{rows.map(rowOf)}</ul>
        </section>
    );

    const empty = pages.rows.length === 0;
    return (
        <section aria-labelledby="interviews-head" className="flex min-w-0 flex-col gap-4" data-interviews="">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
                <h2 id="interviews-head" ref={headRef} tabIndex={-1} className="text-[14px] font-semibold text-ink">Interviews</h2>
                {recruiter && (
                    <Segmented
                        label="Interviews shown"
                        size="sm"
                        options={[{ value: 'mine', label: 'Mine' }, { value: 'all', label: 'All' }]}
                        value={scope}
                        onChange={(v) => { setOpenId(null); setScope(v as 'mine' | 'all'); }}
                    />
                )}
                {p.onSchedule && (
                    <ActionButton variant="ghost" size="sm" className="ml-auto max-md:min-h-11" onClick={p.onSchedule} data-verb="schedule">Schedule</ActionButton>
                )}
            </div>
            {!empty && (
                <FilterBar
                    label="Search interviews"
                    search={{ value: query, onChange: setQuery, placeholder: 'Search this page: name, protocol or panel' }}
                    count={{ shown: shownRows.length, total: pages.rows.length, noun: 'interviews', nounOne: 'interview', order: 'tonight first', narrowedOnly: true }}
                    onClearAll={() => setQuery('')}
                />
            )}
            {pages.status === 'error' && empty ? (
                <ReadFailed what="the interviews" onRetry={pages.retry} />
            ) : pages.status === 'loading' && empty ? (
                <SkeletonRows rows={4} bar="h-14 rounded-lg" label="Reading the interviews" delay={SKELETON_DELAY_MS} className="py-8" />
            ) : empty ? (
                <p className="py-8 text-[13px] text-mute">{scope === 'mine' ? "You aren't on any interview." : 'No interviews yet.'}</p>
            ) : (
                <>
                    {shownRows.length === 0 && <p className="text-[13px] text-mute">No interview on this page matches.</p>}
                    <div className={cx('min-w-0 overflow-hidden rounded-[12px] border border-line bg-panel', shownRows.length === 0 && 'hidden')}>
                        {band('tonight', tonightWord(bands.tonight, timeZone), bands.tonight, true)}
                        {band('upcoming', 'Upcoming', bands.upcoming)}
                        {bands.withheld.length > 0 && (
                            <section aria-label="Withheld" data-interview-band="withheld">
                                <ul className="flex min-w-0 flex-col">
                                    {bands.withheld.map((w) => {
                                        // Laid out as the rows around it (the slot, then where the candidate would be); who is
                                        // never here. The viewer the override would lift on its case reads why under it.
                                        const rec = w.withheld ? w.recusal ?? null : null;
                                        return (
                                            <li key={w.withheld ? w.handle : w.id} className="min-w-0 border-b border-line-2 last:border-b-0" data-interview-withheld="">
                                                <div className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-2 px-4 py-3 md:grid-cols-[4.5rem_minmax(0,1fr)_auto]">
                                                    <TimeCell row={{ scheduledAt: w.scheduledAt }} now={now} timeZone={timeZone} />
                                                    <span className="flex min-w-0 flex-col">
                                                        <span className="flex min-w-0 items-center gap-1.5 text-faint">
                                                            <i className="fa-solid fa-lock shrink-0 text-[10px] text-alert" aria-hidden="true" />
                                                            <span className="truncate text-[13px] font-medium" data-interview-seat-recused={w.withheld && w.seatRecused ? '' : undefined}>
                                                                {w.withheld && w.seatRecused ? SEAT_RECUSED_WORDS : rec ? HIDDEN_WHILE_RECUSED : "An interview you can't read"}
                                                            </span>
                                                        </span>
                                                        {rec && <span className="truncate text-[11.5px] text-mute" data-interview-why="" data-capture="classified">{recusalReasonWords(rec.why)}</span>}
                                                    </span>
                                                </div>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </section>
                        )}
                        {band('completed', 'Completed', bands.completed)}
                    </div>
                    {pages.status === 'error' && <ReadFailed what="the next page" onRetry={pages.retry} />}
                    <Pager
                        page={pages.page}
                        pages={null}
                        hasNext={pages.hasOlder}
                        unsure={pages.unsure}
                        busy={pages.status === 'loading'}
                        noun="interviews"
                        nounOne="interview"
                        onPage={(n) => (n > pages.page ? pages.older() : pages.newer())}
                        size={size}
                        onSize={setSize}
                        focusRef={headRef}
                        label="Interview pages"
                    />
                </>
            )}
        </section>
    );
}
