import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import SettingsCard from '../personnel/settings/SettingsCard';
import ActionButton from '../../shared/ui/surface/ActionButton';
import Pager from '../../shared/ui/surface/Pager';
import StateRail from '../../shared/ui/surface/StateRail';
import MemberChip from '../../shared/ui/surface/MemberChip';
import { useMemberChipRoster } from '../../shared/ui/surface/memberChipRoster';
import { useCursorPages } from '../../shared/ui/surface/useCursorPages';
import { formatRelativeTime } from '../../../lib/time';
import type { MyReportRow } from '../../../lib/support/myReports';
import { readMyReportsPage, readReportFrame, type MyReportsLoader } from '../../help/report/supportClient';
import ReportPicture from '../../help/report/ReportPicture';
import { FRAME_WORDS, type ReportFrameView } from '../../../lib/support/frames';
import { useReportSheet } from '../../help/report/reportSheetContext';
import { screenLabelOf } from '../../help/report/screenLabel';
import { reportStateNote, reportStateView, type ReportTone } from './reportStates';

/**
 * Everything the member has reported, both kinds, one list, by last movement (`support_mine`, their own rows whoever they
 * are, a Client included). Every row says where it is and who has it now, and "Nobody has opened it yet" is a state worth
 * showing. The four-segment rail beside the words, never a percentage. No counts and no badges.
 *
 * A read that fails says Couldn't read with Try again and never draws an empty list; a row the browser could not read fails
 * the page the same way. On My account (members, SettingsTab) and a Client's My account (ClientAccountView).
 *
 * "Answered by" the member who closed it (MemberChip), the words the org gave, With the platform, and the seven-day offer.
 * Read again on a notice naming the viewer.
 *
 * The credit: the reporter names themselves on the changelog, or stops, on any report that may still ship or did
 * (`support:set_credit`); "You're named on the entry" once a credited report's fix or ship names its line. What they
 * backed: "You've voiced 4 things" with each card's state, off the first page's read.
 */
const MY_NOTICES = 'app:realtime:notification-update';
const TONE_TEXT: Record<ReportTone, string> = { ok: 'text-ok', warn: 'text-warn', info: 'text-info', mute: 'text-ink-2' };
const TONE_TILE: Record<ReportTone, string> = { ok: 'bg-ok/15 text-ok', warn: 'bg-warn/15 text-warn', info: 'bg-info/15 text-info', mute: 'bg-accent-soft text-accent' };

/**
 * The seven-day valve. Nobody at the org has picked it up, so the reporter may send it to the platform themselves
 * (`support:go_direct`), once, after saying yes to it. A refusal says why in the server's words; a sent one reads again.
 */
function PictureOf({ row }: { row: MyReportRow }) {
    const [open, setOpen] = useState(false);
    const [read, setRead] = useState<{ status: 'loading' } | { status: 'ok'; frame: ReportFrameView | null } | { status: 'error' }>({ status: 'loading' });
    const [tick, setTick] = useState(0);
    useEffect(() => {
        if (!open) return undefined;
        let gone = false;
        void (async () => {
            await Promise.resolve();
            if (gone) return;
            setRead({ status: 'loading' });
            try {
                const frame = await readReportFrame(row.id);
                if (!gone) setRead({ status: 'ok', frame });
            } catch {
                if (!gone) setRead({ status: 'error' });
            }
        })();
        return () => { gone = true; };
    }, [open, row.id, tick]);
    return (
        <div className="flex flex-col gap-2" data-my-report-picture={row.id}>
            <ActionButton variant="link" size="sm" className="self-start" aria-expanded={open} icon={<i className="fa-solid fa-image text-[10px]" aria-hidden="true" />} onClick={() => setOpen((o) => !o)}>
                {open ? 'Hide the picture' : 'Picture'}
            </ActionButton>
            {open && (read.status === 'loading' ? <div aria-busy="true" className="h-24 rounded-md bg-well" />
                : read.status === 'error' ? (
                    <p role="alert" className="m-0 flex items-center gap-3 text-[12px] text-mute">
                        {FRAME_WORDS.unavailable}
                        <ActionButton variant="ghost" size="sm" onClick={() => setTick((t) => t + 1)}>Try again</ActionButton>
                    </p>
                ) : read.frame === null ? <p className="m-0 text-[11.5px] text-mute">{FRAME_WORDS.gone}</p>
                    : <ReportPicture frame={read.frame} />)}
        </div>
    );
}

function ClosedBy({ row, words }: { row: MyReportRow; words: string }) {
    const roster = useMemberChipRoster();
    if (row.closedBy === null || row.state !== 'answered') return <>{words}</>;
    if (!roster.byId.has(row.closedBy)) return <>Answered by your org</>;
    return (
        <span className="inline-flex flex-wrap items-center gap-1">
            Answered by <MemberChip userId={row.closedBy} density="inline" />
        </span>
    );
}

/**
 * What they wrote: one line, and Read it all opens the whole of it in place, its line breaks kept. The button is offered only
 * where the line is cut short or holds a break, as the row's own width decides (read again as it changes).
 */
function ReportWords({ row }: { row: MyReportRow }) {
    const id = useId();
    const lineRef = useRef<HTMLSpanElement>(null);
    const [open, setOpen] = useState(false);
    const [cut, setCut] = useState(false);
    useEffect(() => {
        const el = lineRef.current;
        if (open || !el || typeof ResizeObserver === 'undefined') return undefined;
        const watch = new ResizeObserver(() => setCut(el.scrollWidth > el.clientWidth));
        watch.observe(el);
        return () => watch.disconnect();
    }, [open, row.words]);
    return (
        <>
            <span ref={lineRef} id={id} className={`block text-[12.5px] font-semibold leading-[1.35] text-ink ${open ? 'whitespace-pre-wrap wrap-break-word' : 'truncate'}`}>{row.words}</span>
            {(open || cut || row.words.trim().includes('\n')) && (
                <ActionButton variant="link" size="sm" className="my-1 max-md:min-h-11" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
                    {open ? 'Show less' : 'Read it all'}
                </ActionButton>
            )}
        </>
    );
}

function ReportRow({ row, isClient }: { row: MyReportRow; isClient: boolean }) {
    const state = reportStateView(row);
    const note = reportStateNote(row);
    const quoted = row.stateWords && note === row.stateWords.trim();
    const meta = [row.screen ? screenLabelOf(row.screen, isClient) : null, row.build, `Reported ${formatRelativeTime(row.createdAt)}`].filter(Boolean).join(' · ');
    return (
        <li className={`flex flex-col gap-2.5 px-4 py-[11px] ${state.tone === 'warn' ? 'bg-warn/5' : ''}`} data-my-report={row.id} data-kind={row.kind}>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 md:flex-nowrap">
                <span aria-hidden="true" className={`flex size-[26px] flex-none items-center justify-center rounded-[7px] ${TONE_TILE[state.tone]}`}>
                    <i className={`fa-solid ${row.kind === 'bug' ? 'fa-bug' : 'fa-lightbulb'} text-[11px]`} />
                </span>
                <span className="min-w-0 flex-1">
                    <span className="sr-only">{row.kind === 'bug' ? 'Problem: ' : 'Feature: '}</span>
                    <ReportWords row={row} />
                    <span className="mt-[3px] block truncate font-mono text-[10.5px] uppercase leading-[1.3] tracking-[0.04em] text-mute">{meta}</span>
                </span>
                <span className="flex w-full flex-col gap-[5px] md:w-[210px] md:flex-none">
                    <span className={`text-[11px] font-semibold leading-none ${TONE_TEXT[state.tone]}`} data-report-state={row.state}><ClosedBy row={row} words={state.words} /></span>
                    {note && <span className="text-[10.5px] leading-[1.3] text-mute">{quoted ? `“${note}”` : note}</span>}
                    <StateRail reached={state.reached} settled={state.settled} label={state.words} className="mt-0.5" />
                </span>
            </div>
            {row.hasFrame && <PictureOf row={row} />}
        </li>
    );
}

export interface MyReportsProps {
    isClient: boolean;
    /** The page read; the real `support_mine` unless a caller stands in for it. */
    load?: MyReportsLoader;
}

export default function MyReports({ isClient, load = readMyReportsPage }: MyReportsProps) {
    // What the member backed rides on the first page's read; a later page leaves it as it is.
    const paged = useCursorPages(load);
    const sheet = useReportSheet();
    const headRef = useRef<HTMLHeadingElement>(null);
    // A filing sent from anywhere (this card's buttons, Alt+B) reads the list again: page 1 in place, a later page from page 1.
    const filed = sheet?.filed ?? 0;
    const seenFiledRef = useRef(filed);
    const { page, refresh, reload } = paged;
    useEffect(() => {
        if (seenFiledRef.current === filed) return;
        seenFiledRef.current = filed;
        if (page === 1) refresh();
        else reload();
    }, [filed, page, refresh, reload]);
    // A notice naming the viewer (answered, passed up, declined, the seven-day offer) reads it again; no event of its own.
    const again = useCallback(() => { if (page === 1) refresh(); else reload(); }, [page, refresh, reload]);
    useEffect(() => {
        window.addEventListener(MY_NOTICES, again);
        return () => window.removeEventListener(MY_NOTICES, again);
    }, [again]);
    const failedFirst = paged.status === 'error' && paged.rows.length === 0;
    return (
        <SettingsCard title="Things I've reported" data-testid="my-reports">
            <div className="-mt-1 mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h3 ref={headRef} tabIndex={-1} className="m-0 font-mono text-[10px] font-normal uppercase tracking-[0.08em] text-faint outline-hidden">Sorted by last movement</h3>
                {sheet && (
                    <span className="flex flex-wrap gap-2">
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-report-door="" icon={<i className="fa-solid fa-bug text-[10px]" aria-hidden="true" />} onClick={() => sheet.openReport('bug')}>Report a problem</ActionButton>
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" data-report-door="" icon={<i className="fa-solid fa-lightbulb text-[10px]" aria-hidden="true" />} onClick={() => sheet.openReport('ask')}>Ask for a feature</ActionButton>
                    </span>
                )}
            </div>
            {failedFirst ? (
                <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-mute" data-my-reports-failed="">
                    <span role="alert">{"Couldn't read your reports."}</span>
                    <ActionButton variant="ghost" size="sm" onClick={paged.retry}>Try again</ActionButton>
                </div>
            ) : paged.status === 'loading' && paged.rows.length === 0 ? (
                <div className="space-y-2" aria-busy="true" data-my-reports-loading="">
                    <div className="h-14 rounded-md bg-well" />
                    <div className="h-14 rounded-md bg-well" />
                </div>
            ) : paged.rows.length === 0 ? (
                <p className="m-0 text-[12.5px] text-mute" data-my-reports-empty="">{"You haven't reported anything yet."}</p>
            ) : (
                <ul className="m-0 flex list-none flex-col divide-y divide-line-2 overflow-hidden rounded-[10px] border border-line p-0" aria-label="Things I've reported">
                    {paged.rows.map((row) => <ReportRow key={row.id} row={row} isClient={isClient} />)}
                </ul>
            )}
            {paged.status === 'error' && paged.rows.length > 0 && (
                <p role="alert" className="m-0 mt-2 flex items-center gap-3 text-[12px] text-risk">
                    {"Couldn't read the next page."}
                    <ActionButton variant="ghost" size="sm" onClick={paged.retry}>Try again</ActionButton>
                </p>
            )}
            {(paged.hasOlder || paged.hasNewer) && (
                <Pager docked page={paged.page} pages={null} hasNext={paged.hasOlder} noun="reports" nounOne="report" words="time" onPage={(p) => (p > paged.page ? paged.older() : paged.newer())} busy={paged.status === 'loading'} focusRef={headRef} label="Your reports" />
            )}
        </SettingsCard>
    );
}
