import React, { useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel, Popover } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { notReadyWords } from '../../../../lib/operations/checklist';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import type { OpTab } from '../../../../lib/addressable';
import { announceDetailChanged } from '../debrief/debriefClient';
import {
    CHECKLIST_HOME, MOVE_CONFIRM, MOVE_TO, commandMovesOf, moveLabel, planChecklistOf, type CommandMove, type OpAbilities,
} from './shellModel';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/**
 * The header's ONE command control (the Operations rework): Publish, Go live, Close or Reopen, whichever the status
 * and the viewer allow (shellModel commandMovesOf: the staff all of them, a deputy Go live and Close, nobody else
 * any). Before go-live the checklist sits in its popover, each missing line with the way to fix it; a press with
 * gaps names them instead of sending. The server refuses on the same list and its words are shown here.
 */
export default function CommandControl({ operation, abilities, nowMs, onMoved, onFix }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    nowMs: number;
    /** A status move landed: the shell follows the operation to its new tab. */
    onMoved: () => void;
    /** Go to where a checklist line is fixed (a tab, or the order's details dialog). */
    onFix: (where: OpTab | 'details') => void;
}) {
    const { updateOperationStatus } = useOperations();
    const { confirm } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    // A refusal speaks for the order as it was: once a line of it is fixed, the words go (never a stale "no seat").
    const orderLines = planChecklistOf(operation, 'publish').gaps.join(',');
    const [refusedOn, setRefusedOn] = useState(orderLines);
    if (refusedOn !== orderLines) {
        setRefusedOn(orderLines);
        setRefusal(null);
    }
    const moves = commandMovesOf(operation, abilities, nowMs);
    if (moves.length === 0) return null;
    const [primary, ...more] = moves;
    // The checklist the primary move is held to (publish from a draft, go live once published).
    const checklist = primary.purpose ? planChecklistOf(operation, primary.purpose) : null;
    const gapsOf = (m: CommandMove) => (m.purpose ? planChecklistOf(operation, m.purpose).gaps : []);
    const gaps = checklist?.gaps ?? [];

    const run = async (m: CommandMove) => {
        setOpen(false);
        const blocking = gapsOf(m);
        if (blocking.length > 0 && m.purpose) {
            setRefusal(notReadyWords(m.purpose, blocking));
            setOpen(true);
            return;
        }
        const ask = MOVE_CONFIRM[m.move];
        if (ask && !(await confirm({ ...ask, variant: 'warning' }))) return;
        setBusy(m.move);
        setRefusal(null);
        try {
            await updateOperationStatus(operation.id, MOVE_TO[m.move]);
            announceDetailChanged(operation.id);
            onMoved();
        } catch (e) {
            setRefusal(opRefusalOf(e).message);
        } finally {
            setBusy(null);
        }
    };

    const withPanel = !!checklist || more.length > 0;
    return (
        <div className="flex min-w-0 flex-col items-end gap-1.5" data-testid="op-command-control">
            <div className="flex items-stretch">
                <ActionButton
                    size="sm"
                    variant={primary.move === 'close' || primary.move === 'reopen' ? 'ghost' : 'primary'}
                    icon={<i className={cx('fa-solid', primary.icon)} />}
                    loading={busy === primary.move}
                    disabled={busy !== null && busy !== primary.move}
                    onClick={() => { void run(primary); }}
                    className={cx('min-h-9', withPanel && 'rounded-r-none')}
                    data-testid="op-move"
                    data-move={primary.move}
                >
                    {moveLabel(primary, operation.status)}
                </ActionButton>
                {withPanel && (
                    <Popover
                        open={open}
                        onOpenChange={setOpen}
                        placement="bottom-end"
                        label={checklist ? (primary.move === 'publish' ? 'Ready to publish?' : 'Ready to go live?') : 'More'}
                        className="w-[min(320px,calc(100vw-32px))]"
                        trigger={(p) => (
                            <button
                                {...p}
                                type="button"
                                aria-label={gaps.length > 0 ? `Checklist, ${gaps.length} missing` : 'Checklist and more'}
                                data-testid="op-command-more"
                                className={cx(
                                    'inline-flex min-h-9 items-center gap-1.5 rounded-r-lg border-l px-2.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em]',
                                    'motion-safe:transition-[filter,background-color] duration-150',
                                    primary.move === 'close' || primary.move === 'reopen'
                                        ? 'border border-line bg-ghost text-mute hover:text-ink'
                                        : 'border-on-brand/25 bg-linear-to-br from-brand-2 to-brand-deep text-on-brand hover:brightness-110',
                                    FOCUS,
                                )}
                            >
                                {gaps.length > 0 && <span className="rounded bg-chrome px-1.5 py-0.5 tabular-nums text-risk leading-none shadow-[inset_0_0_0_1px_var(--color-risk)]" data-testid="op-command-gaps">{gaps.length}</span>}
                                <i className={cx('fa-solid fa-chevron-down text-[9px] motion-safe:transition-transform duration-200', open && 'rotate-180')} aria-hidden="true" />
                            </button>
                        )}
                    >
                        <div className="flex flex-col gap-3 p-2" data-testid="op-checklist-panel">
                            {checklist && (
                                <div>
                                    <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">
                                        {primary.move === 'publish' ? 'Ready to publish?' : 'Ready to go live?'}
                                    </MonoLabel>
                                    <ul className="mt-2.5 flex flex-col gap-1.5" data-testid="op-checklist">
                                        {checklist.items.map((item) => {
                                            const missing = !item.done && !item.unknown && item.blocking;
                                            const where = CHECKLIST_HOME[item.key];
                                            // The pencil is the staff's; a deputy is not sent to a dialog they cannot open.
                                            const canFix = missing && (where !== 'details' || abilities.editOrder);
                                            return (
                                                <li key={item.key} className="flex items-center gap-2.5 text-[12.5px]" data-done={item.done ? '' : undefined}>
                                                    <i className={cx('fa-solid w-3.5 shrink-0 text-center text-[11px]',
                                                        item.done ? 'fa-circle-check text-ok' : item.unknown ? 'fa-circle-question text-warn' : item.blocking ? 'fa-circle-exclamation text-risk' : 'fa-circle-minus text-faint')} aria-hidden="true" />
                                                    <span className={cx('min-w-0 flex-1', item.done ? 'text-ink-2' : item.blocking ? 'font-semibold text-ink' : 'text-dim')}>{item.label}</span>
                                                    {canFix ? (
                                                        <button type="button" onClick={() => { setOpen(false); onFix(where); }}
                                                            className={cx('rounded-md px-1.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-accent hover:bg-accent-soft', FOCUS)}>
                                                            Fix<span className="sr-only">: {item.label}</span>
                                                        </button>
                                                    ) : !item.done ? (
                                                        <MonoLabel size="xs" tone={item.unknown ? 'warn' : item.blocking ? 'risk' : 'faint'}>{item.unknown ? "Couldn't read" : item.blocking ? 'Missing' : 'Optional'}</MonoLabel>
                                                    ) : null}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </div>
                            )}
                            {more.length > 0 && (
                                <div className={cx('flex flex-col gap-1', checklist && 'border-t border-line-2 pt-2.5')}>
                                    {more.map((m) => (
                                        <button key={m.move} type="button" onClick={() => { void run(m); }} data-testid={`op-move-${m.move}`}
                                            className={cx('flex items-center gap-2.5 rounded-md px-2 py-2 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink', FOCUS)}>
                                            <i className={cx('fa-solid w-3.5 text-center text-[11px] text-mute', m.icon)} aria-hidden="true" />
                                            <span className="flex-1">{moveLabel(m, operation.status)}</span>
                                            {gapsOf(m).length > 0 && <MonoLabel size="xs" tone="risk">{gapsOf(m).length} missing</MonoLabel>}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </Popover>
                )}
            </div>
            {refusal && (
                <p key={refusal} role="alert" data-testid="op-command-refusal"
                    className="max-w-[320px] text-right text-[12px] leading-snug text-risk motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0">
                    {refusal}
                </p>
            )}
        </div>
    );
}
