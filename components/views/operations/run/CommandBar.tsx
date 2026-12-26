import React, { useState, type ReactNode } from 'react';
import type { HydratedOperation, OperationOrderSection } from '../../../../types';
import { ActionButton, Field, Modal, MonoLabel, Popover, Select, TextArea } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { OPERATION_TEXT_LIMITS, ORDER_SECTIONS } from '../../../../lib/operations/phase';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { EAM_SEND_PERMISSION } from '../../../../lib/eam';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import EamComposer from '../../../eam/EamComposer';
import { announceDetailChanged } from '../debrief/debriefClient';
import { inServerWords } from '../plan/inPlaceWrite';
import { ORDER_SECTION_WORDS } from '../plan/planModel';
import type { OpAbilities } from '../shell/shellModel';
import { usePhone } from '../board/usePhone';
import BroadcastDialog from './BroadcastDialog';
import { NudgeAllDialog } from './CommanderWall';
import type { WallFacts } from './useWall';
import LiveStatusPicker from './LiveStatusPicker';
import { isLiveStatusWord, LIVE_STATUS_TEXT } from './liveStatus';
import { activePhaseOf, nextPhaseOf } from './runModel';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** What the Command bar opens in Live's body rather than over it (a page's worth is never a dialog). */
export type LivePanel = 'seat' | 'ledger';

/**
 * The Command bar: under the tabs, for the run staff only (the host's `operations:manage` staff or the owner, and the live RUN
 * deputies). The phase and its advance, the op status, Close (the header's control, moved here on Live), then the acts: issue an
 * order, broadcast, the emergency message (its own send permission), seat someone, nudge everyone not ready, and the ledger on
 * an operation that tracks aUEC. On a phone it wraps under the tabs, the op status one tap away. The op status shows at the
 * press and stands until the detail read; the phase advance is never painted (it names no phase, so a press on a button already
 * repainted would move two).
 */
export default function CommandBar({ operation, abilities, wall, close, panel, onPanel }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    wall: WallFacts;
    /** Close (the shell's command control), when the viewer may move the status. */
    close?: ReactNode;
    panel: LivePanel | null;
    onPanel: (panel: LivePanel | null) => void;
}) {
    const { hasPermission } = useAuth();
    const { advancePhase } = useOperations();
    const { rpcAction } = useData();
    const phone = usePhone();
    const [dialog, setDialog] = useState<'order' | 'broadcast' | 'nudge-all' | 'eam' | null>(null);
    const [advancing, setAdvancing] = useState(false);
    const [statusOpen, setStatusOpen] = useState(false);
    const [notice, setNotice] = useState<{ tone: 'ok' | 'risk'; text: string } | null>(null);
    const phase = activePhaseOf(operation);
    const next = nextPhaseOf(operation);
    const canEam = hasPermission(EAM_SEND_PERMISSION);
    const opPaint = usePendingAct<string>({ slice: operation.viewer, send: inServerWords(rpcAction) });
    const opKey = `${operation.id}:op`;
    const opStatus = opPaint.shown(opKey, operation.liveStatus);
    const opWord = opStatus && isLiveStatusWord(opStatus) ? opStatus : null;
    const closeDialog = () => setDialog(null);

    const advance = async () => {
        setAdvancing(true);
        setNotice(null);
        try {
            await advancePhase(operation.id);
        } catch (e) {
            setNotice({ tone: 'risk', text: opRefusalOf(e).message });
        } finally {
            setAdvancing(false);
            announceDetailChanged(operation.id);
        }
    };
    const setOpStatus = async (liveStatus: string) => {
        setStatusOpen(false);
        if (liveStatus === opStatus) return;
        setNotice(null);
        const res = await opPaint.act({
            key: opKey, paint: liveStatus, action: 'operation:update_live_status', payload: { operationId: operation.id, liveStatus },
            reconcile: () => announceDetailChanged(operation.id),
        });
        if (!res.ok) setNotice({ tone: 'risk', text: res.words });
    };

    const statusPicker = phone ? (
        <Popover
            open={statusOpen}
            onOpenChange={setStatusOpen}
            label="Operation status"
            placement="bottom-start"
            className="w-[min(320px,calc(100vw-32px))]"
            trigger={(p) => (
                <button {...p} type="button" data-testid="command-op-status-open"
                    className={cx('inline-flex min-h-11 items-center gap-2 rounded-lg border border-line bg-ground px-3 text-[12px] font-semibold text-ink-2 hover:border-line-strong hover:text-ink', FOCUS)}>
                    Op status
                    <span className={opWord ? LIVE_STATUS_TEXT[opWord] : 'text-mute'}>· {opWord ?? 'None'}</span>
                    <i className="fa-solid fa-chevron-down text-[9px] text-dim" aria-hidden="true" />
                </button>
            )}
        >
            <div className="@container p-1">
                <LiveStatusPicker variant="grid" label="Operation status" value={opStatus} onChange={(s) => { if (s) void setOpStatus(s); }} />
            </div>
        </Popover>
    ) : (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5" data-testid="live-op-status">
            <MonoLabel size="xs" tone="faint" className="tracking-[0.14em]">Op status</MonoLabel>
            <LiveStatusPicker variant="row" words="full" label="Operation status" value={opStatus} onChange={(s) => { if (s) void setOpStatus(s); }} />
        </span>
    );

    return (
        <section aria-labelledby="command-bar" data-testid="command-bar" data-op-home="wall" data-look={phone ? 'compact' : 'bar'}
            className="shrink-0 rounded-[13px] border border-accent-line bg-chrome">
            {/* One row where the width holds it (the Desk keeps the height); it wraps where it does not. */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
                <MonoLabel as="h2" id="command-bar" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Command</MonoLabel>
                {(phase || next) && (
                    // The phase and its advance stay together when the bar wraps.
                    <span className="flex min-w-0 items-center gap-3" data-testid="live-phase">
                        {phase && (
                            <span className="min-w-0">
                                <MonoLabel as="span" size="xs" tone="accent" className="block tracking-[0.14em]">Phase {phase.index} of {phase.total}</MonoLabel>
                                <span className="block max-w-[16rem] truncate text-[13px] font-semibold text-ink">{phase.phase.name}</span>
                            </span>
                        )}
                        {next && (
                            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-forward-step" />} loading={advancing}
                                onClick={() => { void advance(); }} data-testid="live-advance">
                                {phase ? `Advance to ${next.index}` : `Start phase ${next.index}`}
                            </ActionButton>
                        )}
                    </span>
                )}
                {statusPicker}
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Command acts">
                <ActionButton size="sm" icon={<i className="fa-solid fa-bullhorn" />} onClick={() => setDialog('order')} data-testid="command-order">Issue an order</ActionButton>
                <ActionButton variant="danger" size="sm" icon={<i className="fa-solid fa-tower-broadcast" />} onClick={() => setDialog('broadcast')}>Broadcast</ActionButton>
                {canEam && (
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-triangle-exclamation" />} onClick={() => setDialog('eam')} data-testid="wall-eam">Emergency message</ActionButton>
                )}
                <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-chair" />} aria-expanded={panel === 'seat'}
                    onClick={() => onPanel(panel === 'seat' ? null : 'seat')} data-testid="wall-seat">Seat someone</ActionButton>
                {wall.targets.length > 0 && (
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-bell" />} onClick={() => setDialog('nudge-all')} data-testid="nudge-all">
                        Nudge {wall.targets.length} not ready
                    </ActionButton>
                )}
                {operation.tracksUec && (
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-coins" />} aria-expanded={panel === 'ledger'}
                        onClick={() => onPanel(panel === 'ledger' ? null : 'ledger')} data-testid="command-ledger" data-op-home="ledger">
                        {panel === 'ledger' ? 'Close the ledger' : 'Open the ledger'}
                    </ActionButton>
                )}
                </div>
                <span className="flex-1" aria-hidden="true" />
                {close && <span className="flex shrink-0" data-testid="command-close">{close}</span>}
            </div>
            {notice && <p role={notice.tone === 'risk' ? 'alert' : 'status'} className={cx('border-t border-line-2 px-4 py-2 text-[12px]', notice.tone === 'risk' ? 'text-risk' : 'text-ok')}>{notice.text}</p>}

            {dialog === 'order' && <OrderDialog operationId={operation.id} onClose={closeDialog} onIssued={() => setNotice({ tone: 'ok', text: 'Order logged.' })} />}
            {dialog === 'broadcast' && <BroadcastDialog operation={operation} onClose={closeDialog} />}
            {dialog === 'nudge-all' && (
                <NudgeAllDialog operation={operation} rows={wall.targets} onClose={closeDialog} onDone={(text) => setNotice({ tone: 'ok', text })} />
            )}
            {canEam && <EamComposer open={dialog === 'eam'} onClose={closeDialog} operationId={operation.id} />}
        </section>
    );
}

/** Issue an order (`operation:issue_order`, RUN_SCOPE): under one of the five headings of the order, into the ops log. */
function OrderDialog({ operationId, onClose, onIssued }: { operationId: string; onClose: () => void; onIssued: () => void }) {
    const { issueOrder } = useOperations();
    const [text, setText] = useState('');
    const [section, setSection] = useState<OperationOrderSection>('execution');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const issue = async () => {
        const body = text.trim();
        if (!body) { setError('Write the order.'); return; }
        setBusy(true);
        setError(null);
        try {
            await issueOrder(operationId, section, body);
            announceDetailChanged(operationId);
            onIssued();
            onClose();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            onClose={onClose}
            title="Issue an order"
            consequence="Everyone on the operation reads it in the ops log."
            onSubmit={() => { void issue(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" icon={<i className="fa-solid fa-bullhorn" />} loading={busy}>Issue the order</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4" data-testid="issue-order">
                <Field label="The order" error={error} hint={`${text.length} of ${OPERATION_TEXT_LIMITS.order}`}>
                    <TextArea value={text} onChange={(e) => { setText(e.target.value); setError(null); }} maxLength={OPERATION_TEXT_LIMITS.order} rows={3} className="min-h-[72px]" autoFocus />
                </Field>
                <Field label="Under">
                    <Select value={section} onChange={(e) => setSection(e.target.value as OperationOrderSection)}>
                        {ORDER_SECTIONS.map((s) => <option key={s} value={s}>{ORDER_SECTION_WORDS[s]}</option>)}
                    </Select>
                </Field>
            </div>
        </Modal>
    );
}
