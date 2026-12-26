import React, { useCallback, useEffect, useId, useState } from 'react';
import { ActionButton } from '../../../../shared/ui';
import Field, { Select, TextArea } from '../../../../shared/ui/surface/Field';
import MemberChip from '../../../../shared/ui/surface/MemberChip';
import StateRail from '../../../../shared/ui/surface/StateRail';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleRead } from '../shell/useConsoleRead';
import type { ConsolePageRenderProps } from '../registry/types';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { formatRelativeTime } from '../../../../../lib/time';
import { SUPPORT_LANES, SUPPORT_STATE_WORDS_MAX, type SupportLane } from '../../../../../lib/support/vocabulary';
import { SUPPORT_ENVELOPE_LINES, type SupportEnvelope } from '../../../../../lib/support/envelope';
import type { ReportFrameView } from '../../../../../lib/support/frames';
import ReportPicture from '../../../../help/report/ReportPicture';
import type { LandedTriage, TriageLaneRow } from '../../../../../lib/support/triageLanes';
import { screenLabelOf } from '../../../../help/report/screenLabel';
import { ENVELOPE_LINE_LABEL, envelopeLineWords } from '../../../../help/report/envelopeParts';
import {
    TRIAGE_QUERY, answerReport, declineReport, landTriage, mergeReport, moveReport, readEnvelope,
    readLanePage, triageRefusal, type EnvelopeWithheld,
} from './triageClient';

/**
 * Admin Console › Server › Member reports, on `support:triage` (the registry; absent for anyone without it, and for the system
 * Client ROLE ID, who opens no console page).
 *
 * Three lanes, because there are three answers: Ours to answer, Looks like the app, Feature asks. Everything needed to sort a
 * row is on the row (the words, the reporter, the screen, the age, the console line, a help answer for the screen, the
 * witnesses); opening it adds the envelope lines and the acts. A report passed up on this page stays in its lane reading With
 * the platform, with no acts; the lanes' read no longer holds it, so it is gone on the next visit.
 *
 * Read on open and again when a notice names the viewer (`app:realtime:notification-update`; no event of its own). A read that
 * failed says Couldn't read with Try again and never draws an empty lane; a lane with more behind it says so.
 */
const MY_NOTICES = 'app:realtime:notification-update';

interface LaneDress { title: string; icon: string; iconTone: string; empty: string }
const LANE_DRESS: Record<SupportLane, LaneDress> = {
    ours: { title: 'Ours to answer', icon: 'fa-hand', iconTone: 'text-accent', empty: 'Nothing to answer.' },
    app: { title: 'Looks like the app', icon: 'fa-arrow-up-right-from-square', iconTone: 'text-risk', empty: 'Nothing that looks like the app.' },
    ask: { title: 'Feature asks', icon: 'fa-lightbulb', iconTone: 'text-info', empty: 'No feature asks.' },
};

const byFiling = (a: TriageLaneRow, b: TriageLaneRow) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const TAG = 'inline-flex items-center gap-1.5 rounded-[5px] border px-1.5 py-[3px] font-mono text-[9px] font-semibold uppercase leading-none tracking-[0.08em]';

/** The lane's head: the accent head every card wears, the lane's own glyph, and how many are in it. */
export function LaneHead({ lane, count, more }: { lane: SupportLane; count: number | null; more?: boolean }) {
    const d = LANE_DRESS[lane];
    return (
        <div className="flex items-center gap-2.5 border-b border-line-2 bg-accent-soft px-4 py-3" data-lane-head={lane}>
            <i className={cx('fa-solid text-[10px]', d.icon, d.iconTone)} aria-hidden="true" />
            <h2 className="m-0 font-mono text-[9.5px] font-bold uppercase leading-none tracking-[0.14em] text-accent">{d.title}</h2>
            <span className="flex-1" />
            {count !== null && <span className="font-mono text-[9.5px] font-bold tabular-nums text-accent" data-lane-count="">{more ? `${count}+` : count}</span>}
        </div>
    );
}

function Reporter({ row }: { row: TriageLaneRow }) {
    // The members among the witnesses, less the reporter (a reporter who left is counted among none of them).
    const others = Math.max(0, row.witnessMembers - (row.reporterId === null ? 0 : 1));
    return (
        <span className="inline-flex min-w-0 items-center gap-1">
            {row.reporterId === null
                ? <span className="text-faint">A member who left</span>
                : <MemberChip userId={row.reporterId} person={row.reporter ?? null} density="inline" />}
            {others > 0 && <span className="whitespace-nowrap text-mute">{`+ ${plural(others, 'other', 'others')}`}</span>}
        </span>
    );
}

/** The envelope as stored, every line read-only; a struck line says so. */
function EnvelopeReadout({ reportId }: { reportId: string }) {
    const [read, setRead] = useState<{ status: 'loading' } | { status: 'ok'; envelope: SupportEnvelope | null; frame: ReportFrameView | null; withheld: EnvelopeWithheld | null } | { status: 'error' }>({ status: 'loading' });
    const [tick, setTick] = useState(0);
    useEffect(() => {
        let gone = false;
        void (async () => {
            await Promise.resolve();
            if (gone) return;
            setRead({ status: 'loading' });
            try {
                const opened = await readEnvelope(reportId);
                if (!gone) setRead({ status: 'ok', ...opened });
            } catch {
                if (!gone) setRead({ status: 'error' });
            }
        })();
        return () => { gone = true; };
    }, [reportId, tick]);
    const head = <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.14em] text-accent">Attached automatically</span>;
    if (read.status === 'error') return <div>{head}<ConsoleUnavailable compact onRetry={() => setTick((t) => t + 1)} /></div>;
    if (read.status === 'loading') return <div aria-busy="true" className="flex flex-col gap-1.5">{head}<div className="h-16 rounded-md bg-well" /></div>;
    const env = read.envelope;
    const struck = new Set(env?.struck ?? []);
    // The clicks and console lines the server withheld from this reader (the reporter's reach is wider than theirs).
    const withheld = read.withheld;
    const heldBack = (line: string): boolean => withheld !== null && (withheld.lines as readonly string[]).includes(line);
    return (
        <>
            {read.frame !== null && (
                <section aria-label="Picture" className="flex flex-col gap-1.5" data-report-frame="">
                    <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.14em] text-accent">Picture</span>
                    <ReportPicture frame={read.frame} />
                </section>
            )}
            <section aria-label="Attached automatically" className="flex flex-col gap-1.5" data-envelope-readout="">
                {head}
                {env === null ? <p className="m-0 text-[11.5px] text-mute">Nothing was attached.</p> : (
                    <dl className="m-0 grid grid-cols-[64px_minmax(0,1fr)] gap-x-2.5 gap-y-1">
                        {SUPPORT_ENVELOPE_LINES.map((line) => {
                            const off = struck.has(line);
                            const list = line === 'clicks' ? env.clicks : line === 'console' ? env.console : null;
                            const words = off ? 'Struck out by the reporter'
                                : heldBack(line) && withheld ? withheld.words
                                : line === 'clicks' ? (list && list.length > 0 ? list.join(' › ') : 'None')
                                    : line === 'console' ? (list && list.length > 0 ? null : 'No errors')
                                        : envelopeLineWords(line, env, (v) => screenLabelOf(v, false)) ?? 'Not known';
                            return (
                                <React.Fragment key={line}>
                                    <dt className={cx('font-mono text-[9px] font-medium uppercase leading-[1.5] tracking-[0.06em]', line === 'console' && !off && list && list.length > 0 ? 'text-risk' : 'text-faint')} data-envelope-line={line}>
                                        {line === 'console' ? 'Console' : ENVELOPE_LINE_LABEL[line]}
                                    </dt>
                                    <dd className={cx('m-0 min-w-0 text-[11.5px] leading-[1.45] break-words', off ? 'text-faint italic' : 'text-ink-2')}>
                                        {words}
                                        {!off && line === 'console' && list && list.length > 0 && (
                                            <code className="block whitespace-pre-wrap break-words rounded-md bg-well px-2 py-1.5 font-mono text-[10px] leading-[1.5]">{list.join('\n')}</code>
                                        )}
                                    </dd>
                                </React.Fragment>
                            );
                        })}
                    </dl>
                )}
            </section>
        </>
    );
}

type Mode = null | 'answer' | 'decline' | 'merge';

interface ActsProps {
    row: TriageLaneRow;
    peers: readonly TriageLaneRow[];
    onSettled: () => void;
}

/** What the org can do with an open report. Every one is support:triage on the server, as the page itself is. */
function Acts({ row, peers, onSettled }: ActsProps) {
    const { addToast } = useNotification();
    const [mode, setMode] = useState<Mode>(null);
    const [words, setWords] = useState('');
    const [into, setInto] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const fieldId = useId();
    const isAsk = row.kind === 'ask';
    const otherLane: SupportLane = row.lane === 'ours' ? 'app' : 'ours';

    const open = (m: Mode) => { setMode(m); setWords(''); setInto(''); setError(null); };

    const run = async (send: () => Promise<unknown>, done: string) => {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            await send();
            addToast(done, null, '', { variant: 'success' });
            onSettled();
        } catch (e) {
            const refused = triageRefusal(e);
            if (refused.code === 'SUPPORT_REPORT_MERGED' || refused.code === 'SUPPORT_REPORT_CLOSED' || refused.code === 'SUPPORT_REPORT_CHANGED') {
                addToast(refused.words, null, '', { variant: 'error' });
                onSettled();
            } else {
                setError(refused.words);
            }
        } finally {
            setBusy(false);
        }
    };

    const sendWords = () => {
        const w = words.trim();
        if (w === '') { setError('Say a few words to the reporter first.'); return; }
        if (mode === 'answer') void run(() => answerReport(row.id, w), 'Answered and closed');
        else void run(() => declineReport(row.id, w), 'Declined');
    };
    const merge = () => {
        if (into === '') { setError('Choose the report to merge it into.'); return; }
        void run(() => mergeReport(row.id, into), 'Merged');
    };

    const errorLine = error && <p role="alert" className="m-0 text-[12px] text-risk" data-act-error="">{error}</p>;

    if (mode === 'answer' || mode === 'decline') {
        return (
            <div className="flex flex-col gap-2.5" data-act-form={mode}>
                <Field label={mode === 'answer' ? 'Your answer' : 'Why not'} hint="The reporter reads this." error={error} id={fieldId} required>
                    <TextArea id={fieldId} rows={3} maxLength={SUPPORT_STATE_WORDS_MAX} value={words} onChange={(e) => { setWords(e.target.value); setError(null); }} autoFocus />
                </Field>
                <div className="flex flex-wrap gap-2">
                    <ActionButton size="sm" loading={busy} onClick={sendWords}>{mode === 'answer' ? 'Send and close' : 'Send'}</ActionButton>
                    <ActionButton size="sm" variant="ghost" onClick={() => open(null)}>Cancel</ActionButton>
                </div>
            </div>
        );
    }
    if (mode === 'merge') {
        return (
            <div className="flex flex-col gap-2.5" data-act-form="merge">
                <Field label="Merge into" hint="Its reporter becomes a witness on that report." error={error} id={fieldId} required>
                    <Select id={fieldId} value={into} onChange={(e) => { setInto(e.target.value); setError(null); }}>
                        <option value="">Choose a report</option>
                        {peers.map((p) => <option key={p.id} value={p.id}>{p.words.length > 80 ? `${p.words.slice(0, 79)}…` : p.words}</option>)}
                    </Select>
                </Field>
                <div className="flex flex-wrap gap-2">
                    <ActionButton size="sm" loading={busy} onClick={merge}>Merge</ActionButton>
                    <ActionButton size="sm" variant="ghost" onClick={() => open(null)}>Cancel</ActionButton>
                </div>
            </div>
        );
    }
    return (
        <div className="flex flex-col gap-2" data-acts="">
            {errorLine}
            <div className="flex flex-wrap gap-2">
                {isAsk ? (
                    <>
                        <ActionButton size="sm" onClick={() => open('answer')}>Answer and close</ActionButton>
                        <ActionButton size="sm" variant="ghost" onClick={() => open('decline')}>Not for us</ActionButton>
                    </>
                ) : (
                    <>
                        <ActionButton size="sm" onClick={() => open('answer')}>Answer and close</ActionButton>
                        <ActionButton size="sm" variant="ghost" loading={busy} onClick={() => void run(() => moveReport(row.id, otherLane), `Moved to ${LANE_DRESS[otherLane].title}`)}>
                            {`Move to ${LANE_DRESS[otherLane].title}`}
                        </ActionButton>
                    </>
                )}
                {peers.length > 0 && <ActionButton size="sm" variant="ghost" onClick={() => open('merge')}>Merge into another</ActionButton>}
            </div>
        </div>
    );
}

interface ReportItemProps {
    row: TriageLaneRow;
    expanded: boolean;
    onToggle: () => void;
    peers: readonly TriageLaneRow[];
    onSettled: () => void;
}

function ReportItem({ row, expanded, onToggle, peers, onSettled }: ReportItemProps) {
    const bodyId = useId();
    const screen = row.screen ? screenLabelOf(row.screen, false) : null;
    return (
        <li className={cx('border-b border-line-2 last:border-b-0', expanded && 'bg-well/40')} data-triage-report={row.id} data-kind={row.kind}>
            <div className="flex flex-col gap-2 px-4 py-[13px]">
                <div className="flex items-start gap-3">
                    <span aria-hidden="true" className="mt-px flex size-[26px] flex-none items-center justify-center rounded-[7px] bg-accent-soft text-accent">
                        <i className={cx('fa-solid text-[11px]', row.kind === 'bug' ? 'fa-bug' : 'fa-lightbulb')} />
                    </span>
                    <div className="min-w-0 flex-1">
                            <button
                                type="button"
                                onClick={onToggle}
                                aria-expanded={expanded}
                                aria-controls={expanded ? bodyId : undefined}
                                className={cx('block w-full rounded-sm text-left text-[12px] font-semibold leading-[1.35] text-ink outline-hidden hover:text-accent focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line', !expanded && 'line-clamp-2')}
                            >
                                {row.words}
                            </button>
                        <div className="mt-[3px] flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-[1.4]">
                            <Reporter row={row} />
                            {screen && <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-mute">{`· ${screen}`}</span>}
                            <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-mute">{`· ${formatRelativeTime(row.createdAt)}`}</span>
                        </div>
                    </div>
                </div>
                {(row.blocking || row.helpAnswerId) && (
                    <div className="flex flex-wrap gap-1.5 pl-[38px]">
                        {row.blocking && <span className={cx(TAG, 'border-warn/35 bg-warn/5 text-warn')}>Stopping them working</span>}
                        {row.helpAnswerId && <span className={cx(TAG, 'border-info/35 bg-info/5 text-info')} data-help-answer={row.helpAnswerId}>Help has an answer for this</span>}

                    </div>
                )}
                <div className="flex items-center gap-2.5 pl-[38px]">
                    <span className="whitespace-nowrap text-[10.5px] font-semibold leading-none text-ink-2" data-triage-state="">
                        {row.untouched ? 'Nobody has opened it yet' : 'With your org'}
                    </span>
                    <StateRail reached={1} label="With your org" className="max-w-[140px]" />
                </div>
            </div>
            {expanded && (
                <div id={bodyId} className="flex flex-col gap-3.5 px-4 pb-4 pl-[54px]" data-triage-body="">
                    {row.kind === 'ask' && row.whatInstead && (
                        <p className="m-0 text-[11.5px] leading-[1.5] text-ink-2"><span className="font-semibold text-ink">Instead, today: </span>{row.whatInstead}</p>
                    )}
                    {row.consoleLine && (
                        <div className="rounded-md border border-risk/30 bg-risk/5 px-2.5 py-2">
                            <code className="block whitespace-pre-wrap break-words font-mono text-[9.5px] leading-[1.45] text-risk">{row.consoleLine}</code>
                        </div>
                    )}
                    {row.witnesses > 1 && (
                        <div className="flex flex-col gap-1.5" data-witnesses={row.witnesses}>
                            <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.14em] text-accent">
                                {`${plural(row.witnesses, 'witness', 'witnesses')} · ${plural(row.witnessMembers, 'member', 'members')}`}
                            </span>
                            <span className="flex flex-wrap gap-x-3 gap-y-1">
                                {row.witnessIds.map((id) => <MemberChip key={id} userId={id} density="inline" />)}
                            </span>
                        </div>
                    )}
                    <EnvelopeReadout reportId={row.id} />
                    <Acts row={row} peers={peers} onSettled={onSettled} />
                </div>
            )}
        </li>
    );
}

interface MoreState { rows: TriageLaneRow[]; next: string | null; status: 'idle' | 'loading' | 'error' }

export default function MemberReportsPage({ page }: ConsolePageRenderProps) {
    const { read, retry } = useConsoleRead<LandedTriage>(TRIAGE_QUERY, landTriage);
    const data = read.status === 'ok' ? read.data : null;
    // Later pages of a lane, for the read they follow: a new read starts each lane again from its first page.
    const [more, setMore] = useState<{ base: LandedTriage | null; lanes: Partial<Record<SupportLane, MoreState>> }>({ base: null, lanes: {} });
    const [openId, setOpenId] = useState<string | null>(null);

    useEffect(() => {
        const again = () => { void retry(); };
        window.addEventListener(MY_NOTICES, again);
        return () => window.removeEventListener(MY_NOTICES, again);
    }, [retry]);

    const settled = useCallback(() => { void retry(); }, [retry]);
    const extraOf = (lane: SupportLane): MoreState | undefined => (more.base === data ? more.lanes[lane] : undefined);
    const openRows = (lane: SupportLane): TriageLaneRow[] => {
        if (!data) return [];
        const base = data[lane];
        return [...(base?.rows ?? []), ...(extraOf(lane)?.rows ?? [])];
    };

    const loadMore = async (lane: SupportLane) => {
        if (!data) return;
        const extra = extraOf(lane);
        const after = extra ? extra.next : data[lane]?.next ?? null;
        if (after === null || extra?.status === 'loading') return;
        const base = data;
        const prevRows = extra?.rows ?? [];
        setMore((m) => ({ base, lanes: { ...(m.base === base ? m.lanes : {}), [lane]: { rows: prevRows, next: after, status: 'loading' } } }));
        try {
            const pageRead = await readLanePage(lane, after);
            setMore((m) => (m.base !== base ? m : { base, lanes: { ...m.lanes, [lane]: { rows: [...prevRows, ...pageRead.rows], next: pageRead.next, status: 'idle' } } }));
        } catch {
            setMore((m) => (m.base !== base ? m : { base, lanes: { ...m.lanes, [lane]: { rows: prevRows, next: after, status: 'error' } } }));
        }
    };

    let body: React.ReactNode;
    if (read.status === 'error') body = <ConsoleUnavailable onRetry={retry} />;
    else if (data === null) body = <ConsoleSkeleton rows={4} />;
    else {
        const all = SUPPORT_LANES.flatMap(openRows);
        body = (
            <div className="grid overflow-hidden rounded-[12px] border border-line bg-panel lg:grid-cols-3" data-member-reports="">
                {SUPPORT_LANES.map((lane) => {
                    const rows = openRows(lane);
                    const extra = extraOf(lane);
                    const next = extra ? extra.next : data[lane]?.next ?? null;
                    const shown = [...rows].sort(byFiling);
                    return (
                        <section key={lane} aria-label={LANE_DRESS[lane].title} className="flex min-w-0 flex-col border-line-2 max-lg:border-b max-lg:last:border-b-0 lg:border-r lg:last:border-r-0" data-lane={lane}>
                            <LaneHead lane={lane} count={rows.length} more={next !== null} />
                            {shown.length === 0 ? (
                                <p className="m-0 px-4 py-5 text-[12px] text-mute" data-lane-empty="">{LANE_DRESS[lane].empty}</p>
                            ) : (
                                <ul className="m-0 list-none p-0">
                                    {shown.map((row) => (
                                        <ReportItem
                                            key={row.id}
                                            row={row}
                                            expanded={openId === row.id}
                                            onToggle={() => setOpenId((id) => (id === row.id ? null : row.id))}
                                            peers={all.filter((p) => p.id !== row.id && p.kind === row.kind)}
                                            onSettled={settled}
                                        />
                                    ))}
                                </ul>
                            )}
                            {next !== null && (
                                <div className="flex flex-wrap items-center gap-3 border-t border-line-2 px-4 py-2.5">
                                    {extra?.status === 'error' && <span role="alert" className="text-[12px] text-risk">{"Couldn't read more."}</span>}
                                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" loading={extra?.status === 'loading'} onClick={() => { void loadMore(lane); }}>
                                        {extra?.status === 'error' ? 'Try again' : 'Show more'}
                                    </ActionButton>
                                </div>
                            )}
                        </section>
                    );
                })}
            </div>
        );
    }
    return (
        <ConsolePage page={page} explainer="What members reported, and your answers to it.">
            {body}
        </ConsolePage>
    );
}
