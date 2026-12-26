import React, { useState } from 'react';
import { PhaseStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, MemberChip, Modal, MonoLabel, Pager, Reach, StatusChip, usePagedRows, usePageSize } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { announceDetailChanged } from '../debrief/debriefClient';
import LiveStatusPicker from './LiveStatusPicker';
import { isLiveStatusWord, LIVE_STATUS_CARD, LIVE_STATUS_TEXT } from './liveStatus';
import NominateControl from './NominateControl';
import type { WallFacts } from './useWall';
import { useHeadingRef } from '../opsLists';
import {
    formationOf, mayNominateOn, sequentialPhases, type ReadinessRow,
} from './runModel';

const PANEL = 'rounded-[13px] border border-line bg-panel';

/**
 * The commander's side of Live, for the operation's staff and its RUN deputies. Their acts sit in the Command bar
 * (CommandBar.tsx); what those acts read sits in the Desk: readiness worst first with a nudge on each row, and the elements'
 * live status in its first column, the phases in its middle one. No score anywhere: readiness is a state right now, not a
 * record about a person.
 */
// ── Readiness, worst first ───────────────────────────────────────────────────────────────────────

export function ReadinessLedger({ operation, wall, meId, className }: {
    operation: HydratedOperation;
    wall: WallFacts;
    /** The viewer: their own row carries no nudge. */
    meId: number | null;
    className?: string;
}) {
    const { rows, summary, canNominate, clientIds, nominated, markNominated } = wall;
    const { nudge, resetOperationReadiness } = useOperations();
    const { confirm } = useNotification();
    const [busy, setBusy] = useState<number | 'reset' | null>(null);
    const [notice, setNotice] = useState<{ tone: 'ok' | 'risk'; text: string } | null>(null);
    // The kit Pager: a roster can hold 500, and the order is worst first, so page 1 is who command is waiting on.
    // The page holds while people ready up (rows move between pages, the page does not).
    const [pageSize, setPageSize] = usePageSize('ops.readiness');
    const paged = usePagedRows(rows, pageSize);
    const headRef = useHeadingRef('readiness');
    const nudgeOne = async (row: ReadinessRow) => {
        setBusy(row.userId);
        setNotice(null);
        try {
            await nudge(operation.id, [row.userId]);
            setNotice({ tone: 'ok', text: `Nudged ${row.name}.` });
        } catch (e) {
            setNotice({ tone: 'risk', text: opRefusalOf(e).message });
        } finally {
            setBusy(null);
        }
    };
    const reset = async () => {
        const ok = await confirm({ title: 'Reset everyone’s ready flag?', message: 'Everyone on the roster reads Not ready until they say so again.', confirmText: 'Reset', variant: 'warning' });
        if (!ok) return;
        setBusy('reset');
        setNotice(null);
        try {
            await resetOperationReadiness(operation.id);
        } catch (e) {
            setNotice({ tone: 'risk', text: opRefusalOf(e).message });
        } finally {
            setBusy(null);
            announceDetailChanged(operation.id);
        }
    };
    return (
        <section aria-labelledby="readiness" className={cx(PANEL, '@container/ready flex min-w-0 flex-col', className)} data-testid="wall-readiness">
            <div className="shrink-0 px-4 pt-4 pb-3.5 border-b border-line-2">
                <div className="flex items-baseline gap-2">
                    <MonoLabel as="h3" id="readiness" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Readiness · worst first</MonoLabel>
                    <span className="flex-1" aria-hidden="true" />
                    <span className="font-mono text-[15px] font-bold tabular-nums text-ok">{summary.pct}%</span>
                    <span className="font-mono text-[11px] tabular-nums text-dim">{summary.ready} / {summary.total}</span>
                </div>
                <span className="mt-2.5 block h-1.5 rounded-full bg-well overflow-hidden" aria-hidden="true">
                    <span className="block h-full rounded-full bg-ok motion-safe:transition-[width] duration-500" style={{ width: `${summary.pct}%` }} />
                </span>
                {/* Nudge everyone not ready is the Command bar's (direction B); Reset stays with the flags it clears. */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                    <MonoLabel size="xs" tone={summary.notReady > 0 ? 'warn' : 'ok'} className="tracking-[0.12em] mr-auto">
                        {summary.notReady > 0 ? `${summary.notReady} not ready` : 'Everyone is ready'}
                    </MonoLabel>
                    <ActionButton variant="ghost" size="sm" loading={busy === 'reset'} onClick={() => { void reset(); }}>Reset</ActionButton>
                </div>
                {notice && <p role={notice.tone === 'risk' ? 'alert' : 'status'} className={cx('mt-2 text-[12px]', notice.tone === 'risk' ? 'text-risk' : 'text-ok')}>{notice.text}</p>}
            </div>
            {rows.length === 0 ? (
                <p className="px-4 py-6 text-[12.5px] text-dim">Nobody is on the roster.</p>
            ) : (
                <>
                <ol key={paged.page} aria-label="Readiness, worst first" className="flex flex-col motion-safe:animate-rise">
                    {paged.rows.map((r) => (
                        <li key={r.userId} data-testid="readiness-row" data-word={r.word}
                            className={cx('grid grid-cols-[6px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 border-b border-line-2 last:border-b-0 @min-[21rem]/ready:grid-cols-[6px_minmax(0,1fr)_auto]', r.word === 'Not ready' || r.word === 'Lapsed' ? 'bg-risk/4' : r.word === 'Ready' ? '' : 'bg-warn/4')}>
                            <span className={cx('size-1.5 rounded-full', r.word === 'Ready' ? 'bg-ok' : 'bg-line-strong')} aria-hidden="true" />
                            {/* Who, where they sit and their own status; the state and the nudge on the right, or under the
                                   name in a column too narrow for both, so a name is never squeezed to a letter.  */}
                            <span className="min-w-0">
                                <MemberChip userId={r.userId} person={{ id: r.userId, name: r.name, avatarUrl: r.avatarUrl }} density="inline" />
                                <span className="mt-1 flex min-w-0 items-baseline gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.08em]">
                                    <span className={cx('min-w-0 truncate', r.seatWords ? 'text-dim' : 'text-faint')}>{r.seatWords ?? (operation.seatsUnavailable ? 'Seat unknown' : 'No seat')}</span>
                                    {r.liveStatus && isLiveStatusWord(r.liveStatus) && (
                                        <span className={cx('shrink-0 font-semibold', LIVE_STATUS_TEXT[r.liveStatus])}>· {r.liveStatus}</span>
                                    )}
                                </span>
                                {r.sub && <span className="mt-0.5 block text-[11px] leading-snug text-dim">{r.sub}</span>}
                            </span>
                            <span className="col-start-2 flex flex-wrap items-center gap-2 @min-[21rem]/ready:col-start-auto @min-[21rem]/ready:flex-nowrap @min-[21rem]/ready:justify-self-end">
                                <StatusChip word={r.word} size="sm" />
                                {r.nudgeable && r.userId !== meId && (
                                    <ActionButton size="sm" loading={busy === r.userId} onClick={() => { void nudgeOne(r); }} aria-label={`Nudge ${r.name}`}>Nudge</ActionButton>
                                )}
                                {canNominate && mayNominateOn(r.userId, meId) && !clientIds.has(r.userId) && (
                                    <NominateControl operationId={operation.id} memberId={r.userId} name={r.name} nominated={nominated.has(r.userId)} onNominated={markNominated} look="square" />
                                )}
                            </span>
                        </li>
                    ))}
                </ol>
                <Pager docked
                    page={paged.page}
                    pages={paged.pages}
                    total={paged.total}
                    noun="members"
                    nounOne="member"
                    order="worst first"
                    onPage={paged.setPage}
                    size={pageSize}
                    onSize={setPageSize}
                    focusRef={headRef}
                    label="Readiness pages"
                />
                </>
            )}
            <p className="mt-auto flex shrink-0 items-start gap-2 border-t border-line-2 px-4 py-3 text-[11.5px] leading-relaxed text-dim">
                <i className="fa-solid fa-circle-info mt-[3px] text-[10px]" aria-hidden="true" />
                A nudge lights up one member&apos;s screen and phone: &ldquo;Command is waiting on you.&rdquo;
            </p>
        </section>
    );
}

export function NudgeAllDialog({ operation, rows, onClose, onDone }: { operation: HydratedOperation; rows: ReadinessRow[]; onClose: () => void; onDone: (text: string) => void }) {
    const { nudge } = useOperations();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = async () => {
        setBusy(true);
        setError(null);
        let nudged = 0;
        try {
            // The server takes at most 50 at a time.
            for (let i = 0; i < rows.length; i += OPERATION_TEXT_LIMITS.nudgeTargets) {
                const chunk = rows.slice(i, i + OPERATION_TEXT_LIMITS.nudgeTargets).map((r) => r.userId);
                const r = await nudge(operation.id, chunk);
                nudged += r?.nudged?.length ?? 0;
            }
            onDone(nudged === rows.length ? `Nudged ${nudged}.` : `Nudged ${nudged}; the others were nudged a moment ago.`);
            onClose();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal open onClose={onClose} title="Nudge everyone not ready" consequence="Each of them gets “Command is waiting on you”, once." footer={<ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>}>
            <div className="flex flex-col gap-3">
                <Reach
                    total={rows.length}
                    audience="Not ready, or a lapsed shift"
                    channels={[{ key: 'app', label: 'In the app', count: rows.length }]}
                    unreachable={{ count: 0 }}
                    send={{ label: `Nudge ${rows.length}`, onSend: () => { void send(); } }}
                    busy={busy}
                />
                {error && <p role="alert" className="text-[12.5px] text-risk">{error}</p>}
            </div>
        </Modal>
    );
}

// ── The elements (ORBAT · live status) ─────────────────────────────────────────────────────────────

export function Elements({ operation, className }: { operation: HydratedOperation; className?: string }) {
    const { setElementStatus } = useOperations();
    const [busy, setBusy] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const rows = formationOf(operation);
    const set = async (slotId: number, s: string | null) => {
        setBusy(slotId);
        setError(null);
        try {
            await setElementStatus(operation.id, slotId, s);
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(null);
            announceDetailChanged(operation.id);
        }
    };
    return (
        <section aria-labelledby="wall-elements" data-op-home="elements" className={cx(PANEL, 'min-w-0 px-4 py-4', className)} data-testid="wall-elements">
            <div className="flex items-baseline gap-2">
                <MonoLabel as="h3" id="wall-elements" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Elements · live status</MonoLabel>
                <span className="flex-1" aria-hidden="true" />
                <MonoLabel size="xs" tone="faint" className="tracking-[0.1em]">Tap a state to set it</MonoLabel>
            </div>
            {error && <p role="alert" className="mt-2 text-[12px] text-risk">{error}</p>}
            {operation.seatsUnavailable ? (
                <p className="mt-3 text-[12.5px] text-dim">Couldn&apos;t read the elements.</p>
            ) : rows.length === 0 ? (
                <p className="mt-3 text-[12.5px] text-dim">No elements on this operation.</p>
            ) : (
                <ul className="mt-3 flex flex-col gap-2">
                    {rows.map((f) => (
                        <li key={f.element.id} data-status={f.liveStatus ?? undefined}
                            className={cx('flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-[11px] border px-3.5 py-3 motion-safe:transition-colors duration-200', f.liveStatus && isLiveStatusWord(f.liveStatus) ? LIVE_STATUS_CARD[f.liveStatus] : 'border-line bg-ground')}>
                            <span className="flex min-w-0 flex-1 basis-[180px] flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                                <span className="flex items-center gap-2 min-w-0">
                                    <span className={cx('size-2 shrink-0 rounded-full', f.liveStatus && isLiveStatusWord(f.liveStatus) ? `bg-current ${LIVE_STATUS_TEXT[f.liveStatus]}` : 'bg-line-strong')} aria-hidden="true" />
                                    <span className="truncate text-[13.5px] font-bold text-ink">{f.element.label}</span>
                                </span>
                                <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-dim">{f.pax} aboard · {f.ready} ready</span>
                            </span>
                            <LiveStatusPicker variant="row" clearable label={`${f.element.label}: status`} value={f.liveStatus} busy={busy === f.element.id} onChange={(s) => { void set(f.element.id, s); }} />
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

// ── The phases, in order (the Command bar advances them and closes the operation) ──────────────────────

export function Phases({ operation }: { operation: HydratedOperation }) {
    const phases = sequentialPhases(operation);
    return (
        <section aria-labelledby="wall-phases" className={cx(PANEL, 'px-4 py-4')} data-testid="wall-phases">
            <MonoLabel as="h3" id="wall-phases" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Phases</MonoLabel>
            {phases.length === 0 ? (
                <p className="mt-3 text-[12.5px] text-dim">No phases in the order.</p>
            ) : (
                <ol className="relative mt-3 flex flex-col gap-3 before:absolute before:left-[4.5px] before:top-2 before:bottom-2 before:w-px before:bg-line-2" aria-label="Phases, in order">
                    {phases.map((p, i) => {
                        const state = p.status === PhaseStatus.Active ? 'Running' : p.status === PhaseStatus.Completed ? 'Done' : p.status === PhaseStatus.Skipped ? 'Skipped' : null;
                        return (
                            <li key={p.id} className="flex items-start gap-3 min-w-0" data-state={p.status}>
                                <span className={cx('relative mt-1 size-2.5 shrink-0 rounded-full border-2', p.status === PhaseStatus.Active ? 'border-accent bg-accent shadow-[0_0_0_4px_var(--color-accent-soft)]' : p.status === PhaseStatus.Completed ? 'border-ok bg-ok' : 'border-line-strong bg-panel')} aria-hidden="true" />
                                <span className="min-w-0">
                                    <span className="block text-[13px] font-semibold text-ink break-words">{i + 1} · {p.name}</span>
                                    {state && <span className={cx('mt-0.5 block font-mono text-[9.5px] uppercase tracking-[0.1em]', p.status === PhaseStatus.Active ? 'text-accent' : 'text-faint')}>{state}</span>}
                                </span>
                            </li>
                        );
                    })}
                </ol>
            )}
        </section>
    );
}
