import React, { useState } from 'react';
import { ActionButton, Banner, MemberChip, Modal, MonoLabel, StatusChip } from '../../../shared/ui';
import Field, { TextArea } from '../../../shared/ui/surface/Field';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { withViewTransition } from '../../../../lib/motion';
import type { QmUnitAskQueue, QmUnitAskRow } from '../../../../types';
import { refusalBody, refusalCode } from '../../admin/console/people/refusal';
import { PanelUnavailable } from '../../logistics/HubPanel';
import { TOOL_BUTTON } from '../../logistics/LogisticsFrame';
import { daysSince, grouped } from '../../logistics/logisticsModel';
import type { ReadState } from '../../logistics/useRead';
import { DECLINE_REASON_MAX, declineProblem, unitAskAvailability, unitAskMembers, unitAskWhat, waitWords } from '../qmModel';
import { RecordBlock } from '../record/QRecordBody';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/** WHO & WHAT · WHY · THEIR RECORD · AVAILABLE · DECIDE (1g), a table from 56rem, a card per ask below it. */
export const NEEDS_GRID = '@min-[56rem]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,0.95fr)_minmax(0,0.9fr)_12rem]';

interface Suspended { memberId: number; name: string; endsAt: string }

/** The members a MEMBERS_SUSPENDED refusal names, kept only as the server's shape. */
function suspendedOf(err: unknown): Suspended[] | null {
    if (refusalCode(err) !== 'MEMBERS_SUSPENDED') return null;
    const raw = refusalBody(err)?.suspended;
    if (!Array.isArray(raw)) return null;
    return raw.filter((s): s is Suspended => typeof s === 'object' && s !== null
        && typeof (s as Suspended).memberId === 'number' && typeof (s as Suspended).name === 'string' && typeof (s as Suspended).endsAt === 'string');
}

const unitOf = (ask: QmUnitAskRow) => ask.unitName ?? 'A unit';

/**
 * 21g, 1g: a unit's kit ask, on a block of its own above Needs you (its own read, `qm_unit_asks`, qm:manage, never rows
 * mixed into the queue's pages). The members now, what the press takes, the reason, "Unit request, no single record",
 * "Enough for all 4" or the short line, ISSUE ALL or DECLINE. The figures are the read's; the press checks them all again in
 * one transaction, so what a stale row promises can only be refused, in the server's words. A failed read says Unavailable
 * and an answer with nothing open draws no block: an empty card here would read as the queue's own "nothing".
 */
export default function UnitAskBlock({ state, now, onRetry, onChanged }: {
    state: ReadState<QmUnitAskQueue>;
    now: number;
    onRetry: () => void;
    /** An ask moved: read the page again. */
    onChanged: () => void;
}) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [pressing, setPressing] = useState<string | null>(null);
    const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
    const [suspended, setSuspended] = useState<{ ask: QmUnitAskRow; members: Suspended[] } | null>(null);
    const [declining, setDeclining] = useState<QmUnitAskRow | null>(null);

    /** Issue all. Named suspended members stop it once; `rest` is the second press, a flag and never a list (the server decides who). */
    const issue = async (ask: QmUnitAskRow, rest: boolean) => {
        setPressing(ask.id);
        try {
            const res = await rpcAction('qm:issue_unit_ask', rest ? { askId: ask.id, excludeSuspended: true } : { askId: ask.id }) as { issued?: number; skipped?: number } | null;
            setGone((s) => new Set(s).add(ask.id));
            setSuspended(null);
            const issued = res?.issued ?? 0;
            const left = res?.skipped ?? 0;
            addToast('Issued', null, '', {
                variant: 'success',
                description: [`${unitOf(ask)} · ${issued === 1 ? '1 member' : `${grouped(issued)} members`}`, left > 0 ? `${grouped(left)} suspended left out` : null].filter(Boolean).join(', '),
            });
            withViewTransition(onChanged);
        } catch (err) {
            const named = suspendedOf(err);
            if (named && named.length > 0) {
                setSuspended({ ask, members: named });
            } else {
                setSuspended(null);
                addToast("Couldn't issue it", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
                // The row was out of date (short now, unit changed, someone decided first): read what is true.
                onChanged();
            }
        } finally {
            setPressing(null);
        }
    };

    if (state.status === 'loading') return null;
    if (state.status === 'unavailable') {
        return (
            <RecordBlock title="Unit requests" testId="unit-asks">
                <PanelUnavailable what="the unit requests" onRetry={onRetry} />
            </RecordBlock>
        );
    }
    const { rows, meta } = state.data;
    if (rows.length === 0) return null;
    return (
        <RecordBlock
            title="Unit requests"
            testId="unit-asks"
            className="@container"
            right={<MonoLabel size="xs" tone="faint" className="tabular-nums">{meta.saturated ? `Oldest ${grouped(rows.length)}` : `${grouped(rows.length)} waiting`}</MonoLabel>}
        >
            <div aria-hidden="true" className={cx('hidden @min-[56rem]:grid gap-4 px-5 py-2.5 border-b border-line-2 font-mono text-[10px] uppercase tracking-[0.14em] text-faint', NEEDS_GRID)}>
                <span>Who and what</span><span>Why</span><span>Their record</span><span>Available</span><span className="text-right">Decide</span>
            </div>
            <ul className="divide-y divide-line-2">
                {rows.map((ask, i) => (
                    <UnitAskRow key={ask.id} ask={ask} index={i} now={now} busy={pressing === ask.id} leaving={gone.has(ask.id)}
                        onIssue={() => { void issue(ask, false); }} onDecline={() => setDeclining(ask)} />
                ))}
            </ul>
            {suspended && (
                <SuspendedDialog ask={suspended.ask} members={suspended.members} busy={pressing === suspended.ask.id}
                    onRest={() => { void issue(suspended.ask, true); }} onClose={() => setSuspended(null)} />
            )}
            {declining && <DeclineUnitAskDialog ask={declining} onClose={() => setDeclining(null)} onDone={onChanged} />}
        </RecordBlock>
    );
}

function UnitAskRow({ ask, index, now, busy, leaving, onIssue, onDecline }: {
    ask: QmUnitAskRow;
    index: number;
    now: number;
    busy: boolean;
    leaving: boolean;
    onIssue: () => void;
    onDecline: () => void;
}) {
    const unit = unitOf(ask);
    const avail = unitAskAvailability(ask);
    const waited = daysSince(ask.createdAt, now);
    const asker = ask.requestedBy;
    return (
        <li
            className={cx('lg-rise grid grid-cols-2 gap-x-4 gap-y-3 px-5 py-4 items-center', NEEDS_GRID, leaving && 'sf-leave')}
            style={{ '--i': Math.min(index, 12), viewTransitionName: `qm-unit-ask-${ask.id}` } as React.CSSProperties}
            data-testid={`unit-ask-${ask.id}`}
        >
            <div className="min-w-0 col-span-2 @min-[56rem]:col-span-1">
                <p className="text-[14px] font-semibold text-ink">{unit}<span className="font-normal text-dim">, {unitAskMembers(ask.members)}</span></p>
                {ask.lines.length > 0 && <p className="text-[12.5px] text-ink-2">{unitAskWhat(ask.lines)}</p>}
                <p className={cx('mt-1 font-mono text-[11px] tabular-nums', waited !== null && waited >= 2 ? 'text-warn' : 'text-dim')}>{waitWords(waited)}</p>
            </div>
            <div className="min-w-0 col-span-2 @min-[56rem]:col-span-1 text-[13px]">
                <p className="text-ink-2 line-clamp-2">{ask.reason}</p>
                {ask.operationWithheld && <p className="text-[12px] text-mute">A restricted operation</p>}
                {asker && (
                    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[12px] text-dim">
                        Asked by <MemberChip userId={asker.id} person={asker} density="inline" className="text-[12px]" />
                    </p>
                )}
            </div>
            <p className="min-w-0 text-[12px] leading-snug text-dim">Unit request, no single record</p>
            <div className="min-w-0 text-[13px]" data-testid="unit-ask-available">
                {avail.words !== null
                    ? <p className={cx(avail.tone === 'risk' ? 'text-risk' : avail.tone === 'mute' ? 'text-mute' : 'text-ink')}>{avail.words}</p>
                    : <p className="flex items-center gap-2 text-[12px] text-mute"><StatusChip word="Unavailable" size="sm" />Shelf</p>}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 @min-[56rem]:justify-end col-span-2 @min-[56rem]:col-span-1 @max-[30rem]:[&>*]:flex-1">
                {avail.canIssue && (
                    <ActionButton variant="primary" size="sm" onClick={onIssue} loading={busy} disabled={leaving} aria-label={`Issue all to ${unit}`} className={TOOL_BUTTON}>Issue all</ActionButton>
                )}
                <ActionButton variant="ghost" size="sm" onClick={onDecline} disabled={leaving || busy} aria-label={`Decline ${unit}'s request`} className={TOOL_BUTTON}>Decline</ActionButton>
            </div>
        </li>
    );
}

/** The press stopped: who is under a kit suspension and until when, named before the rest go. */
function SuspendedDialog({ ask, members, busy, onRest, onClose }: {
    ask: QmUnitAskRow;
    members: Suspended[];
    busy: boolean;
    onRest: () => void;
    onClose: () => void;
}) {
    const fmt = useFormatDate();
    return (
        <Modal
            open
            onClose={onClose}
            size="confirm"
            tone="warn"
            title="Issue to the rest?"
            eyebrow={unitOf(ask)}
            consequence={members.length === 1 ? 'This member is under a kit suspension and gets nothing.' : 'These members are under a kit suspension and get nothing.'}
            data-testid="unit-ask-suspended"
            footer={(
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="sm" onClick={onRest} loading={busy}>Issue to the rest</ActionButton>
                </div>
            )}
        >
            <ul className="divide-y divide-line-2 rounded-[10px] border border-line">
                {members.map((m) => (
                    <li key={m.memberId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2.5">
                        <MemberChip userId={m.memberId} person={{ id: m.memberId, name: m.name }} density="inline" className="text-[13px] font-semibold" />
                        <span className="font-mono text-[11px] tabular-nums text-warn">Until {fmt.date(m.endsAt)}</span>
                    </li>
                ))}
            </ul>
        </Modal>
    );
}

/** Decline (`qm:decline_unit_ask`, qm:manage): the reason is required and whoever asked reads it. `applied:false`: someone decided first. */
export function DeclineUnitAskDialog({ ask, onClose, onDone }: { ask: QmUnitAskRow; onClose: () => void; onDone: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [reason, setReason] = useState('');
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const problem = declineProblem(reason);
    const unit = unitOf(ask);
    const asker = ask.requestedBy?.name ?? 'Whoever asked';

    const submit = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await rpcAction('qm:decline_unit_ask', { askId: ask.id, reason: reason.trim() }) as { applied?: boolean } | null;
            if (res && res.applied === false) addToast('Already decided', null, '', { variant: 'info', description: unit });
            else addToast('Request declined', null, '', { variant: 'success', description: unit });
            onDone();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request was not declined.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            size="confirm"
            title="Decline this request"
            eyebrow={unit}
            consequence={`${asker} reads the reason.`}
            dirty={reason.trim() !== ''}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => {
                e.preventDefault();
                setTried(true);
                if (!problem) void submit();
            }}
            data-testid="unit-ask-decline"
            footer={(
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="danger" size="sm" type="submit" loading={busy}>Decline</ActionButton>
                </div>
            )}
        >
            <div className="flex flex-col gap-4">
                {error && <Banner tone="risk" variant="boxed" title="Not declined" role="alert">{error}</Banner>}
                <Field label="Reason" required error={tried && problem ? problem : undefined} hint={`${reason.trim().length} of ${DECLINE_REASON_MAX}`}>
                    <TextArea rows={3} maxLength={DECLINE_REASON_MAX + 50} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="unit-ask-decline-reason" autoFocus />
                </Field>
            </div>
        </Modal>
    );
}
