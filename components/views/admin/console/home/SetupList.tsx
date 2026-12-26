import React, { useState } from 'react';
import type { ConsoleBlock, SetupRowState, SetupSummary } from '../../../../../types';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { permissionSatisfied } from '../../../../../lib/permissionImplications';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';
import {
    setupDecision, setupRowNow, type SetupDecision, type SetupDecisionKey, type SetupFactsByKey,
} from '../../../../../lib/adminConsole/setupDecisions';
import { ActionButton, MonoLabel, Panel, StatusChip } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage from '../shell/ConsolePage';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { grouped } from '../shell/consoleNav';

/**
 * The owner's set-up list (Broadcasts 1j "Day one, for an owner"). Every row already has a safe answer in
 * place, so nothing here is urgent and nothing expires: a row says what the decision is, what it is doing NOW
 * (counted by the server from the org's own data) and who it touches, in people. "Keep it" is the one stored
 * answer (`admin:answer_setup`, which needs admin:config:features and the row's own permission — the control
 * is drawn only for a holder of both); "Change it" opens the page where it is changed, when the viewer can
 * open it.
 *
 * A row whose facts could not be read says so ("Couldn't read this."), never a zero — and offers no "Keep it",
 * which would record that the owner had looked at a state the page could not show.
 */
interface RowView {
    state: SetupRowState;
    decision: SetupDecision;
    word: string | null;
    detail: string | null;
    touches: string | null;
}

function viewOf(state: SetupRowState): RowView {
    const decision = setupDecision(state.key);
    if (state.facts.state !== 'ok') return { state, decision, word: state.answered ? 'Answered' : null, detail: null, touches: null };
    const facts = state.facts.data as SetupFactsByKey[SetupDecisionKey];
    const now = setupRowNow(decision as SetupDecision<SetupDecisionKey>, facts as never, state.answered);
    return { state, decision, word: now.word, detail: now.detail, touches: decision.touches(facts as never) };
}

/** "16.0" → "v16" (the release line's major, as 1j's eyebrow says it). */
const releaseWord = (release: string): string => `v${release.split('.')[0]}`;

export default function SetupList({ setup, orgName, canOpen, onOpen, onBack, onRetry }: {
    setup: ConsoleBlock<SetupSummary> | undefined;
    orgName: string;
    canOpen: (page: ConsolePageId) => boolean;
    onOpen: (page: ConsolePageId, item?: string) => void;
    onBack: () => void;
    onRetry: () => Promise<void>;
}) {
    const { currentUser } = useAuth();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    const held = currentUser?.permissions ?? [];
    const mayKeep = (d: SetupDecision) => permissionSatisfied(held, 'admin:config:features') && permissionSatisfied(held, d.permission);
    // "Change it" leads where the change is made, so it needs the page AND the row's own permission: Duty shifts sits on
    // Modules, but its switch is drawn there only for admin:config:branding — a Modules opener without it would arrive at
    // nothing to change.
    const mayChange = (d: SetupDecision) => canOpen(d.link) && permissionSatisfied(held, d.permission);

    const keep = async (key: SetupDecisionKey) => {
        if (busy !== null) return;
        setBusy(key);
        try {
            await rpcAction('admin:answer_setup', { key });
            await onRetry();
        } catch (err) {
            addToast('That answer was not kept', null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setBusy(null);
        }
    };

    const back = (
        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onBack} icon={<i className="fa-solid fa-arrow-left text-[11px]" aria-hidden="true" />}>Home</ActionButton>
    );

    if (setup === undefined) {
        return <ConsolePage page="home" title="Finish setting up" crumbs={['Console', 'Set-up list']} actions={back} footnote={false}><ConsoleSkeleton rows={5} /></ConsolePage>;
    }
    if (setup.state === 'unavailable') {
        return <ConsolePage page="home" title="Finish setting up" crumbs={['Console', 'Set-up list']} actions={back} footnote={false}><ConsoleUnavailable onRetry={onRetry} /></ConsolePage>;
    }

    const s = setup.data;
    const rows = s.rows.map(viewOf);
    const open = rows.filter((r) => !r.state.answered);
    const first = open[0] ?? null;
    // 1j: the decision to start with is the START HERE card, and the table lists the rest — never the same row twice.
    const listed = rows.filter((r) => r !== first);
    const pct = s.total === 0 ? 0 : Math.round((s.answered / s.total) * 100);
    const version = releaseWord(s.release);

    const actionsFor = (r: RowView, size: 'sm' | 'md') => (
        <>
            {mayChange(r.decision) && (
                <ActionButton variant={size === 'md' ? 'primary' : 'ghost'} size={size} onClick={() => onOpen(r.decision.link, r.decision.linkItem)} className="max-md:min-h-11">Change it</ActionButton>
            )}
            {/* "Keep it" records that the owner looked at what the row is doing: never for a row that could not say. */}
            {!r.state.answered && r.state.facts.state === 'ok' && mayKeep(r.decision) && (
                <ActionButton variant={size === 'md' ? 'ghost' : 'link'} size={size} loading={busy === r.state.key} onClick={() => { void keep(r.state.key); }} className="max-md:min-h-11">Keep it</ActionButton>
            )}
        </>
    );

    return (
        <ConsolePage page="home" title={`Setting up ${version}`} crumbs={['Console', 'Set-up list']} actions={back} footnote={false}>
            <Panel as="section" padding="none" aria-label={`Setting up ${version}`}>
                {/* 1j's heading is a thin strip over the count, not a tall header band. */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-6 py-3.5 border-b border-line-2">
                    <i className="fa-solid fa-list-check text-[12px] text-accent" aria-hidden="true" />
                    <MonoLabel as="h2" size="sm" tone="accent" weight="bold" className="tracking-[0.18em]">{`Setting up ${version} · ${orgName}`}</MonoLabel>
                    <span className="flex-1" />
                    <MonoLabel size="xs" tone="faint">Resumable · nothing expires</MonoLabel>
                </div>
                <div className="px-6 py-5 flex flex-wrap items-end gap-x-8 gap-y-4 border-b border-line-2">
                    <div className="flex-1 min-w-[240px]">
                        <p className="text-[20px] leading-[1.2] font-semibold text-ink" data-testid="setup-answered">{`${grouped(s.answered)} of ${grouped(s.total)} answered`}</p>
                        <p className="mt-1.5 text-[13px] leading-[1.5] text-mute">
                            {open.length === 0
                                ? 'Every decision has been looked at.'
                                : 'Each one already has a safe answer, so nothing breaks while you decide.'}
                        </p>
                    </div>
                    <div className="w-full sm:w-[220px] flex flex-col items-stretch sm:items-end gap-2">
                        <div className="h-1.5 w-full rounded-full bg-well overflow-hidden" role="progressbar" aria-label="Answered" aria-valuemin={0} aria-valuemax={s.total} aria-valuenow={s.answered}>
                            <div className="h-full rounded-full bg-accent transition-[width] duration-700" style={{ width: `${pct}%` }} />
                        </div>
                        <MonoLabel size="xs" tone="faint">Take as long as you like</MonoLabel>
                    </div>
                </div>

                {first !== null && (
                    <div className="px-6 py-5 border-b border-line-2">
                        <div
                            className="rounded-[11px] border border-accent-line bg-accent-soft px-5 py-4 flex items-start gap-4"
                            data-testid="setup-start-here"
                            data-setup-row={first.state.key}
                        >
                            <span className="flex-none size-7 rounded-full bg-accent text-on-accent font-mono text-[12px] font-bold inline-flex items-center justify-center" aria-hidden="true">
                                {rows.indexOf(first) + 1}
                            </span>
                            <div className="min-w-0 flex-1">
                                {/* 1j's eyebrow carries the row's qualifier ("START HERE · AFFECTS EVERY OTHER ANSWER"): here what the
                                    table would have said — who it touches, and its NOW word — since the row is not repeated there. */}
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                    <MonoLabel size="xs" tone="accent" weight="bold">{first.touches !== null ? `Start here · ${first.touches}` : 'Start here'}</MonoLabel>
                                    {first.word !== null && <StatusChip word={first.word} size="sm" />}
                                </div>
                                <p className="mt-1 text-[15px] font-semibold text-ink">{first.decision.title}</p>
                                {first.detail !== null
                                    ? <p className="mt-1 text-[13px] leading-[1.5] text-ink-2">{first.detail}</p>
                                    : first.state.facts.state === 'unavailable' && <ConsoleUnavailable compact onRetry={onRetry} />}
                                <div className="mt-3 flex flex-wrap gap-2">{actionsFor(first, 'md')}</div>
                            </div>
                        </div>
                    </div>
                )}

                <div role="table" aria-label="Decisions">
                    <div role="row" className="hidden md:grid grid-cols-[minmax(0,1fr)_140px_140px_150px] gap-4 px-6 py-2.5 border-b border-line-2">
                        <MonoLabel role="columnheader" size="xs" tone="faint">Decision</MonoLabel>
                        <MonoLabel role="columnheader" size="xs" tone="faint">Now</MonoLabel>
                        <MonoLabel role="columnheader" size="xs" tone="faint">Who it touches</MonoLabel>
                        <span role="columnheader" className="sr-only">Actions</span>
                    </div>
                    {listed.map((r) => (
                        <div
                            key={r.state.key}
                            role="row"
                            data-setup-row={r.state.key}
                            className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_140px_140px_150px] gap-x-4 gap-y-2 px-6 py-4 border-b border-line-2 last:border-b-0 items-center"
                        >
                            <div role="cell" className="flex items-start gap-3 min-w-0">
                                <i
                                    className={cx('mt-[3px] text-[13px]', r.state.answered ? 'fa-solid fa-circle-check text-ok' : 'fa-regular fa-circle text-dim')}
                                    aria-label={r.state.answered ? 'Answered' : 'Open'}
                                    role="img"
                                />
                                <div className="min-w-0">
                                    <p className="text-[13.5px] font-semibold text-ink">{r.decision.title}</p>
                                    {r.detail !== null
                                        ? <p className="mt-0.5 text-[12.5px] leading-[1.45] text-mute">{r.detail}</p>
                                        : r.state.facts.state === 'unavailable' && <ConsoleUnavailable compact onRetry={onRetry} />}
                                </div>
                            </div>
                            {/* On a phone a row with no word says nothing in this cell rather than a dash on its own line. */}
                            <div role="cell" className={cx('md:pl-0 pl-7', r.word === null && 'max-md:hidden')}>
                                {r.word !== null ? <StatusChip word={r.word} size="sm" /> : <span className="font-mono text-[11px] text-faint">·</span>}
                            </div>
                            {/* 1j: who it touches carries the row's weight — the rose of a row that is too wide, dim once answered. */}
                            <div
                                role="cell"
                                className={cx(
                                    'md:pl-0 pl-7 font-mono text-[11px] uppercase tracking-[0.1em]',
                                    r.state.answered ? 'text-faint' : r.word === 'Too wide' ? 'text-risk' : 'text-ink-2',
                                    // Like the NOW cell: on a phone an empty cell is not a dash on a line of its own.
                                    r.touches === null && 'max-md:hidden',
                                )}
                            >
                                {r.touches ?? '·'}
                            </div>
                            <div role="cell" className="md:pl-0 pl-7 flex flex-wrap items-center gap-2 md:justify-end">
                                {actionsFor(r, 'sm')}
                            </div>
                        </div>
                    ))}
                </div>
            </Panel>
        </ConsolePage>
    );
}
