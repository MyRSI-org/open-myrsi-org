import React, { useCallback, useMemo, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useGovernment } from '../../../contexts/GovernmentContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNow } from '../../../hooks/useNow';
import { governmentTypeLabel } from '../../../lib/governmentTemplates';
import type { GovBlock, GovDecided, GovOverview, GovOwedVote } from '../../../lib/governmentReads';
import { ActionButton, FigureCard, MonoLabel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import GovernmentBranchCard from './GovernmentBranchCard';
import CallElectionDialog from './elections/CallElectionDialog';
import { mayCallElection } from './elections/electionsListModel';
import AppointDialog from './office/AppointDialog';
import {
    attentionOf, constitutionOpening, floorCasesOf, landOverview, landOwedVotes, leadsWithYourVotes, listWords, officesById, owedVoteSub, structureFacts,
    type AttentionRow, type AttentionTone, type AttentionVerb, type OverviewCan,
} from './overview/overviewModel';
import { BlockSkeleton, Unavailable } from './shell/states';
import { decidedLine, decidedTarget, decidedWords, officeTarget, owedTarget, type GovTarget } from './shell/govTargets';
import { useGovRead } from './shell/useGovRead';

/**
 * The Government Overview, read from the strict `gov_overview` (never the bundle): for whoever can act it leads with what
 * is broken (the attention list, warn-washed, worst first, each row one the viewer can act on), then the structure as
 * columns (each branch, each office with whoever sits in it, an empty chair with its days), and what is on the floor (three
 * counts that open their pages), what was decided lately, and the founding document. From xl those three sit on a rail
 * beside; below it the floor is one row under the attention list. Every block stands on its own read: one that failed says
 * "Couldn't check" in its place and never empties the others, never a 0 or a confident empty. Every row opens its record; a
 * verb shows only to whoever holds the act (overviewModel.ts), hidden never greyed. Rows and cards rise in on a short
 * stagger (both reduce rules fold it); results appear, nothing counts up. A viewer with nothing in the attention list is
 * led by Your votes instead, the votes they can cast and have not, from `gov_citizen` (the home strip's read), read only
 * then.
 */
export interface GovernmentOverviewProps {
    /** Opens a Government record or page (the shell's navigation). */
    onOpen: (target: GovTarget) => void;
    /** The constitution's document (the government bundle carries it): its opening words make the founding card. */
    constitution?: unknown;
}

type Dialog = { kind: 'appoint'; officeId: number } | { kind: 'call'; electionKind: 'election' | 'by-election'; officeId: number } | null;

const TONE_TEXT: Readonly<Record<AttentionTone, string>> = { risk: 'text-risk', warn: 'text-warn', ok: 'text-ok', mute: 'text-mute' };
const DOT: Readonly<Record<'ok' | 'risk' | 'mute', string>> = { ok: 'bg-ok', risk: 'bg-risk', mute: 'bg-line-strong' };
/** A list's entrance stagger: 22 ms a row, the tenth and later together. */
const stagger = (i: number): React.CSSProperties => ({ '--sf-stagger': `${Math.min(i, 10) * 22}ms` } as React.CSSProperties);

export default function GovernmentOverview({ onOpen, constitution }: GovernmentOverviewProps) {
    const { state, reload } = useGovRead<GovOverview>('gov_overview', landOverview);
    const { currentUser, hasPermission } = useAuth();
    const { governmentConfig, governmentPositions, governmentPositionHolders } = useGovernment();
    const { openConsole } = useNavActions();
    const fmt = useFormatDate();
    const nowMs = useNow(60_000).getTime();
    const [dialog, setDialog] = useState<Dialog>(null);

    const can: OverviewCan = useMemo(() => ({
        manage: hasPermission('gov:manage'),
        admin: hasPermission('gov:admin'),
        officer: hasPermission('gov:electoral_officer'),
        call: mayCallElection(currentUser?.id, hasPermission('gov:electoral_officer'), governmentPositions, governmentPositionHolders, nowMs),
    }), [hasPermission, currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    const day = useCallback((iso: string) => fmt.date(iso), [fmt]);

    if (state.status === 'loading' || state.status === 'gone') {
        return <BlockSkeleton rows={9} label="Loading the government" className="py-2" />;
    }
    if (state.status === 'error') {
        return (
            <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="overview-unavailable">
                <Unavailable words="The government couldn't be read." onRetry={() => { void reload(); }} />
            </div>
        );
    }

    const o = state.data;
    const { rows, gaps } = attentionOf(o, can, nowMs, day);
    const offices = officesById(o.structure);
    const act = (verb: AttentionVerb) => {
        if (verb.kind === 'open') onOpen(verb.target);
        else if (verb.kind === 'appoint') setDialog({ kind: 'appoint', officeId: verb.officeId });
        else setDialog({ kind: 'call', electionKind: verb.electionKind, officeId: verb.officeId });
    };
    const dialogOffice = dialog ? offices?.get(dialog.officeId) ?? null : null;
    const opening = constitutionOpening(constitution);
    // The government's own words: the strict read's, or (when that block failed) the bundle's, never nothing.
    const identity = o.structure.state === 'ok'
        ? o.structure.data.government
        : governmentConfig
            ? { name: governmentConfig.name ?? null, description: governmentConfig.description ?? null, type: governmentConfig.governmentType ?? null, foundedAt: governmentConfig.createdAt ?? null }
            : null;

    return (
        <div className="flex flex-col gap-5" data-testid="gov-overview">
            <Identity government={identity} day={day} />
            {/* Below xl one column (the attention list, the floor as one row, the structure, decided, the founding
                document); from xl the main column and a rail. The two wrappers fold away below xl (display: contents) so
                the blocks take their order from their order classes. */}
            <div className="flex flex-col gap-5 xl:grid xl:grid-cols-[minmax(0,1fr)_300px] xl:items-start">
                <div className="contents xl:flex xl:min-w-0 xl:flex-col xl:gap-5">
                    {/* attentionOf gives a viewer who holds no Government act only the court's work, or that it couldn't be checked. */}
                    {leadsWithYourVotes(rows, gaps) ? (
                        <div className="order-1 min-w-0"><YourVotes nowMs={nowMs} onOpen={onOpen} /></div>
                    ) : (
                        <div className="order-1 min-w-0">
                            <Attention rows={rows} unread={gaps.unread} cut={gaps.cut} onOpen={onOpen} onAct={act} />
                        </div>
                    )}
                    <div className="order-3 min-w-0">
                        <Structure
                            overview={o}
                            nowMs={nowMs}
                            day={day}
                            onOpenOffice={(id) => onOpen(officeTarget(id))}
                            onSetUp={can.admin ? () => openConsole('structure.government', 'offices') : undefined}
                        />
                    </div>
                </div>
                <aside className="contents xl:flex xl:min-w-0 xl:flex-col xl:gap-5" aria-label="On the floor and decided">
                    <div className="order-2 min-w-0"><Floor overview={o} onOpen={onOpen} /></div>
                    <div className="order-4 min-w-0"><Decided decided={o.decided} day={day} onOpen={onOpen} /></div>
                    {opening && (
                        <section className="order-5 rounded-xl border border-line bg-panel px-4 py-4" data-testid="gov-founding">
                            <MonoLabel as="h3" size="sm" tone="accent" weight="bold">The founding document</MonoLabel>
                            <p className="mt-2 font-serif text-[16px] leading-[1.45] text-ink">{`“${opening}”`}</p>
                            <ActionButton variant="link" size="sm" className="mt-2 max-md:min-h-11" onClick={() => onOpen({ page: 'constitution', record: null })}>Read the constitution</ActionButton>
                        </section>
                    )}
                </aside>
            </div>

            {dialog?.kind === 'appoint' && dialogOffice && (
                <AppointDialog
                    office={{ id: dialogOffice.id, name: dialogOffice.name }}
                    holderIds={dialogOffice.holders.flatMap((h) => (h.person ? [h.person.id] : []))}
                    onClose={() => setDialog(null)}
                    onDone={() => { setDialog(null); void reload(); }}
                />
            )}
            {dialog?.kind === 'call' && (
                <CallElectionDialog kind={dialog.electionKind} positionId={dialog.officeId} onClose={() => setDialog(null)} onCalled={() => { setDialog(null); void reload(); }} />
            )}
        </div>
    );
}

function Identity({ government: g, day }: { government: { name: string | null; description: string | null; type: string | null; foundedAt: string | null } | null; day: (iso: string) => string }) {
    if (!g || (!g.name && !g.description && !g.foundedAt)) return null;
    const facts = [g.type ? governmentTypeLabel(g.type) : null, g.foundedAt ? `Founded ${day(g.foundedAt)}` : null].filter(Boolean).join(' · ');
    return (
        <div data-testid="government-identity">
            {g.name && <h2 className="text-[19px] font-semibold leading-tight text-ink">{g.name}</h2>}
            {facts && <p className="mt-1 text-[12.5px] text-mute">{facts}</p>}
            {g.description && <p className="mt-1.5 max-w-2xl text-[13.5px] leading-[1.5] text-ink-2">{g.description}</p>}
        </div>
    );
}

function Attention({ rows, unread, cut, onOpen, onAct }: {
    rows: AttentionRow[];
    unread: string[];
    cut: boolean;
    onOpen: (t: GovTarget) => void;
    onAct: (v: AttentionVerb) => void;
}) {
    const firstVerb = rows.findIndex((r) => r.verb !== null);
    return (
        <section className="overflow-hidden rounded-xl border border-warn/35 bg-warn/5" aria-labelledby="gov-attention" data-testid="gov-attention">
            <h3 id="gov-attention" className="flex items-center gap-2 border-b border-warn/25 px-4 py-2.5 text-[13px] font-semibold text-warn">
                <i className="fa-solid fa-hand text-[12px]" aria-hidden="true" />
                <span>{"Needs the government's attention"}</span>
                {rows.length > 0 && <span className="ml-auto rounded-full bg-warn/(--sf-second-wash) px-2 py-0.5 text-[11px] font-semibold tabular-nums" data-testid="gov-attention-count">{rows.length}</span>}
            </h3>
            {rows.length > 0 && (
                // One grid for every row (subgrid), so the state words and the verbs line up down the list.
                <ul className="divide-y divide-line-2 sm:grid sm:grid-cols-[minmax(0,1fr)_7rem_max-content]">
                    {rows.map((r, i) => (
                        <li key={r.key} className="sf-enter flex flex-col gap-1.5 px-4 py-3 sm:col-span-3 sm:grid sm:grid-cols-subgrid sm:items-center sm:gap-x-4" style={stagger(i)} data-attention={r.key}>
                            <RowTitle r={r} onOpen={onOpen} />
                            {/* On a phone the state word and the verb share one line under the title (the verb at its end). */}
                            <span className="flex min-w-0 items-center justify-between gap-3 pl-7 sm:contents">
                                <span className={cx('flex-none text-[12px] font-semibold', TONE_TEXT[r.state.tone])} data-testid="attention-state">{r.state.words}</span>
                                <span className="flex-none sm:flex sm:justify-end">
                                    {r.verb && (
                                        <ActionButton
                                            variant={i === firstVerb ? 'primary' : 'ghost'}
                                            size="sm"
                                            className="max-md:min-h-11"
                                            onClick={() => { if (r.verb) onAct(r.verb); }}
                                            data-testid="attention-verb"
                                        >
                                            {r.verb.label}
                                        </ActionButton>
                                    )}
                                </span>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {(unread.length > 0 || cut) && (
                <div className="border-t border-warn/25 px-4 py-2.5">
                    {unread.length > 0 && <Unavailable words={`Couldn't check the ${listWords(unread)}.`} data-testid="gov-attention-unread" />}
                    {cut && <p className="text-[12px] text-mute">Only the first of each kind are listed. Some may be missing.</p>}
                </div>
            )}
        </section>
    );
}

/**
 * The votes this member can cast and has not (soonest to close first), each opening its record with Vote; none said in
 * words only from a read that succeeded; a failed read says so with Try again.
 */
function YourVotes({ nowMs, onOpen }: { nowMs: number; onOpen: (t: GovTarget) => void }) {
    const { state, reload } = useGovRead<GovBlock<GovOwedVote[]>>('gov_citizen', landOwedVotes);
    const votes = state.status === 'ok' && state.data.state === 'ok' ? state.data.data : null;
    const failed = state.status === 'error' || state.status === 'gone' || (state.status === 'ok' && state.data.state !== 'ok');
    return (
        <section className="overflow-hidden rounded-xl border border-line bg-panel" aria-labelledby="gov-your-votes" data-testid="gov-your-votes">
            <div className="flex items-baseline justify-between gap-3 border-b border-line-2 px-4 py-2.5">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id="gov-your-votes">Your votes</MonoLabel>
                {votes && votes.length > 0 && <span className="text-[12px] text-mute tabular-nums" data-testid="gov-your-votes-count">{`${votes.length.toLocaleString('en-GB')} waiting`}</span>}
            </div>
            {state.status === 'loading' && <BlockSkeleton rows={2} label="Checking your votes" className="px-4 py-3" />}
            {failed && <div className="px-4 py-3"><Unavailable words="Couldn't check your votes." onRetry={() => { void reload(); }} data-testid="gov-your-votes-unread" /></div>}
            {votes && votes.length === 0 && <p className="px-4 py-3 text-[13px] text-mute" data-testid="gov-your-votes-none">Nothing is waiting for your vote.</p>}
            {votes && votes.length > 0 && (
                <ul className="divide-y divide-line-2">
                    {votes.map((v, i) => (
                        <li key={`${v.kind}-${v.id}`} className="sf-enter flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3" style={stagger(i)} data-owed={v.kind}>
                            <button type="button" className="flex min-w-0 flex-1 items-start gap-3 text-left" onClick={() => onOpen(owedTarget(v))}>
                                <i className="fa-solid fa-check-to-slot mt-0.5 w-4 text-center text-[13px] text-accent" aria-hidden="true" />
                                <span className="min-w-0">
                                    <span className="block text-[13.5px] font-semibold text-ink hover:underline">{v.title}</span>
                                    <span className="mt-0.5 block text-[12px] text-mute">{owedVoteSub(v, nowMs)}</span>
                                </span>
                            </button>
                            <ActionButton variant={i === 0 ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11" onClick={() => onOpen(owedTarget(v))} data-testid="gov-your-votes-vote">Vote</ActionButton>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

/** A row's title opens its record; a court act whose judgment this viewer may not read opens nothing: text. */
function RowTitle({ r, onOpen }: { r: AttentionRow; onOpen: (t: GovTarget) => void }) {
    const body = (
        <>
            <i className={cx('fa-solid', r.icon, 'mt-0.5 w-4 text-center text-[13px]', TONE_TEXT[r.state.tone])} aria-hidden="true" />
            <span className="min-w-0">
                <span className={cx('block text-[13.5px] font-semibold text-ink', r.target && 'hover:underline')}>{r.title}</span>
                {r.sub && <span className="mt-0.5 block text-[12px] text-mute">{r.sub}</span>}
            </span>
        </>
    );
    const target = r.target;
    return target
        ? <button type="button" className="flex min-w-0 flex-1 items-start gap-3 text-left" onClick={() => onOpen(target)}>{body}</button>
        : <span className="flex min-w-0 flex-1 items-start gap-3">{body}</span>;
}

function Structure({ overview, nowMs, day, onOpenOffice, onSetUp }: {
    overview: GovOverview;
    nowMs: number;
    day: (iso: string) => string;
    onOpenOffice: (id: number) => void;
    /** gov:admin's way forward when no office is set up (the console's Government page). */
    onSetUp?: () => void;
}) {
    const s = overview.structure;
    return (
        <section aria-labelledby="gov-structure" className="flex flex-col gap-3" data-testid="gov-structure">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id="gov-structure">The structure</MonoLabel>
                {s.state === 'ok' && <span className="text-[12px] text-mute" data-testid="gov-structure-facts">{structureFacts(s.data)}</span>}
            </div>
            {s.state !== 'ok' ? (
                <div className="rounded-xl border border-line bg-panel px-4 py-3"><Unavailable words="Couldn't check the offices and who holds them." /></div>
            ) : s.data.branches.length === 0 && s.data.unbranched.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-panel px-4 py-3" data-testid="gov-structure-empty">
                    <p className="text-[13px] text-mute">No offices are set up.</p>
                    {onSetUp && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-plus text-[11px]" aria-hidden="true" />} onClick={onSetUp} data-testid="gov-set-up">
                            Set up offices
                        </ActionButton>
                    )}
                </div>
            ) : (
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {s.data.branches.map((b, i) => (
                        <GovernmentBranchCard key={b.id} title={b.name} icon={b.icon} branchType={b.branchType} offices={b.offices} vacancies={overview.vacancies} nowMs={nowMs} fmt={day} onOpenOffice={onOpenOffice} enterIndex={i} />
                    ))}
                    {s.data.unbranched.length > 0 && (
                        <GovernmentBranchCard title="Other offices" icon="fa-solid fa-chair" offices={s.data.unbranched} vacancies={overview.vacancies} nowMs={nowMs} fmt={day} onOpenOffice={onOpenOffice} enterIndex={s.data.branches.length} />
                    )}
                </div>
            )}
        </section>
    );
}

function Floor({ overview, onOpen }: { overview: GovOverview; onOpen: (t: GovTarget) => void }) {
    const stalled = overview.stalledBills.state === 'ok' ? overview.stalledBills.data.rows.length : null;
    // The bills in passage are the floor's focal figure: lit while there are any; the other two stay quiet. Below xl
    // the three sit in one row, compact.
    const compact = 'max-xl:px-3 max-xl:py-3';
    const figure = (b: GovBlock<number>, label: string, sub: string, target: GovTarget, testId: string, i: number, focal = false) => (
        b.state === 'ok'
            ? <FigureCard label={label} count={b.data} sub={sub} tone={focal && b.data > 0 ? 'accent' : 'neutral'} focal={focal} onSelect={() => onOpen(target)} className={compact} style={stagger(i)} data-testid={testId} />
            : <FigureCard label={label} figure={<span className="text-[13px] font-semibold text-mute">{"Couldn't check"}</span>} sub={sub} onSelect={() => onOpen(target)} className={compact} style={stagger(i)} data-testid={testId} />
    );
    // The cases being heard that this viewer may read, only while Justice is on (a failed read says so, never 0).
    const cases = floorCasesOf(overview);
    return (
        <section aria-labelledby="gov-floor" className="flex flex-col gap-2.5" data-testid="gov-floor">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id="gov-floor">On the floor</MonoLabel>
            <div className={cx('grid gap-2.5 xl:grid-cols-1', cases ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3')}>
                {figure(overview.floor.bills, 'Bills', stalled ? `In passage · ${stalled} stalled` : 'In passage', { page: 'bills', record: null }, 'floor-bills', 0, true)}
                {figure(overview.floor.motions, 'Motions', 'Raised or at the vote', { page: 'motions', record: null }, 'floor-motions', 1)}
                {figure(overview.floor.orders, 'Orders', 'In force', { page: 'orders', record: null }, 'floor-orders', 2)}
                {cases && figure(cases, 'Open cases', 'Being heard', { page: 'cases', record: null }, 'floor-cases', 3)}
            </div>
        </section>
    );
}

function Decided({ decided, day, onOpen }: { decided: GovBlock<GovDecided[]>; day: (iso: string) => string; onOpen: (t: GovTarget) => void }) {
    return (
        <section aria-labelledby="gov-decided" className="flex flex-col gap-2" data-testid="gov-decided">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id="gov-decided">Recently decided</MonoLabel>
            {decided.state !== 'ok' ? (
                <Unavailable words="Couldn't check what was decided." />
            ) : decided.data.length === 0 ? (
                <p className="text-[13px] text-mute">Nothing has been decided yet.</p>
            ) : (
                <ul className="flex flex-col">
                    {decided.data.map((d, i) => {
                        const words = decidedWords(d);
                        const target = decidedTarget(d);
                        const body = (
                            <>
                                <span aria-hidden="true" className={cx('mt-1.5 size-2 flex-none rounded-full', DOT[words.tone])} />
                                <span className="min-w-0">
                                    <span className="block text-[13px] text-ink">{decidedLine(d)}</span>
                                    <span className="block text-[11.5px] text-mute">{day(d.at)}</span>
                                </span>
                            </>
                        );
                        return (
                            <li key={`${d.kind}-${d.id}-${d.outcome}`} className="sf-enter" style={stagger(i)}>
                                {target
                                    ? <button type="button" className="flex w-full min-h-11 items-start gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-panel-2" onClick={() => onOpen(target)} data-decided={d.kind}>{body}</button>
                                    : <div className="flex items-start gap-2.5 px-1.5 py-1.5">{body}</div>}
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
