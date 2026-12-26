import React, { useCallback, useMemo, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { StarCommsOperator, StarCommsNet, StarCommsRosterRead, StarCommsStatusRead } from '../../../types';
import { ActionButton, CarrierUnavailable, Field, Freshness, Modal, MonoLabel, Segmented, SkeletonRows, TextArea, refusalWords } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { cx } from '../../shared/ui/surface/cx';
import { isTransportFailure } from '../../shared/ui/surface/refusalWords';
import {
    STAR_COMMS_POLL_MS,
    STAR_COMMS_STALE_MS,
    parseStarCommsRosterRead,
    parseStarCommsStatusRead,
    type LiveRead,
    type VoiceView,
} from '../../../lib/occupancy';
import { useVoiceOccupancy } from '../../../hooks/useVoiceOccupancy';
import {
    STARCOMMS_ACARS_MAX_CHARS, STARCOMMS_DEFAULT_ALERT_TYPE, STARCOMMS_UNCONFIRMED, isStarCommsAlertType, type StarCommsAlertType,
} from '../../../lib/starCommsAlerts';

// Star Comms net surface. Reads (status/roster) poll the comms:manage-gated,
// org-scoped RPCs; Phase-2 controls (operation open/close, ACARS, operator move) are
// also comms:manage-gated + audited + rate-limited server-side and are only rendered
// for managers. Voice runs in the Star Comms desktop client; this is
// monitor/dispatch only. Renders only when feature+provider+config are set (parent
// gates). Mounted twice: the Dispatch comms board and an operation's live tab.
//
// Honest results: the two reads poll independently (one failing never takes the other's
// answer with it), each one request at a time, pausing while the tab is hidden. Star Comms
// is polled, so the panel always reads "as of" its time, never live. If either read is
// unavailable — the shard, its settings, or our own call — the panel says so in one line
// naming Star Comms and shows no nets, no counts and no controls that act on a reading it
// does not have. It never blanks. A 401/403 (the permission or the module went away) hides
// it. outline-hidden zeroes --tw-outline-style, so the ring must restore it with
// outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
/** The board's small mono control. */
const MINI = cx('inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[5px] border font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] leading-none transition-[color,background-color,border-color] duration-150 disabled:opacity-50', FOCUS);

type LiveStatus = LiveRead<StarCommsStatusRead>;
type LiveRoster = LiveRead<StarCommsRosterRead>;

/** What the panel may claim, from the two reads together. */
type PanelState =
    | { kind: 'hidden' }
    | { kind: 'loading' }
    | { kind: 'unconfigured' }
    | { kind: 'unavailable'; sentence: string }
    | { kind: 'reading'; receivedAt: number; status: LiveStatus; roster: LiveRoster };

function panelOf(status: VoiceView<StarCommsStatusRead>, roster: VoiceView<StarCommsRosterRead>): PanelState {
    if (status.kind === 'hidden' || roster.kind === 'hidden') return { kind: 'hidden' };
    if (status.kind === 'unconfigured' || roster.kind === 'unconfigured') return { kind: 'unconfigured' };
    // Nets without names, or names without nets, would be half an answer drawn as a whole one.
    if (status.kind === 'unavailable') return { kind: 'unavailable', sentence: status.sentence };
    if (roster.kind === 'unavailable') {
        // The same key read the nets, so it works: a refusal on the roster alone is a scope it was not given.
        const missingScope = roster.code === 'refused' && status.kind === 'reading';
        return { kind: 'unavailable', sentence: missingScope ? ROSTER_SCOPE_SENTENCE : roster.sentence };
    }
    if (status.kind !== 'reading' || roster.kind !== 'reading') return { kind: 'loading' };
    // One line speaks for both answers, so it gives the older one — as THIS tab received it, the
    // clock its age is measured on (never the shard's or the server's).
    const receivedAt = Math.min(status.receivedAt, roster.receivedAt);
    return { kind: 'reading', receivedAt, status: status.read, roster: roster.read };
}

const ROSTER_SCOPE_SENTENCE = "The saved Star Comms Owner API Key can't read who is connected. An admin can save one with the read:roster scope in the Admin console, under Connections.";

/** Our own call dropped, so what the server did with it is not known here. */
const isDropped = (e: unknown): boolean => e instanceof Error && isTransportFailure(e.message);
/** It may have been done, whether the shard or MyRSI went quiet: never told as "it did not happen". */
const isUnconfirmed = (e: unknown): boolean => isDropped(e) || (e as { code?: unknown } | null)?.code === STARCOMMS_UNCONFIRMED;
const noAnswerTitle = (e: unknown): string => (isDropped(e) ? 'MyRSI did not answer' : 'Star Comms did not answer');
const failureWords = (e: unknown): string => refusalWords(e, isDropped(e) ? 'It may have gone through. Check the board before you try again.' : 'Try again.');

/** The roster already has them on this net, by its uid or its slot. */
const isOnNet = (op: StarCommsOperator, net: StarCommsNet): boolean => op.nets.includes(net.uid) || (net.slot !== null && op.slots.includes(net.slot));

const NO_OPERATORS: StarCommsOperator[] = [];
const NO_NETS: StarCommsNet[] = [];

// --- Operator chip with an optional "move to net" menu (managers + members only). Under a net it moves them off that
// net; from Other there is no listed net to leave, so it only adds, and says so. ---
const OperatorChip: React.FC<{
    op: StarCommsOperator;
    currentNetUid: string | null;
    nets: StarCommsNet[];
    canManage: boolean;
    disabled: boolean;
    onAssign: (op: StarCommsOperator, to: StarCommsNet, fromNetUid: string | null) => void;
}> = React.memo(({ op, currentNetUid, nets, canManage, disabled, onAssign }) => {
    const [menuOpen, setMenuOpen] = useState(false);
    // Movable only when the operator resolved to an in-org member (has a MyRSI userId).
    const movable = canManage && typeof op.userId === 'number';
    const targets = nets.filter(n => n.uid !== currentNetUid);
    const look = cx(
        'inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-[5px] font-mono text-[10px] font-medium uppercase tracking-[0.06em] leading-none transition-colors',
        op.transmitting ? 'border-transparent bg-accent text-on-accent' : 'border-line bg-panel-2 text-ink-2',
    );

    // Hide, don't disable: an operator nobody here may move is a name, not a greyed button.
    if (!movable) {
        return (
            <span className={look} title={op.service ? 'A bot, not a person' : canManage ? 'Not a member of this org, so not movable from here' : undefined} data-testid="starcomms-operator">
                {op.service && <i className="fa-solid fa-robot text-[8px]" role="img" aria-label="Bot" />}
                {op.transmitting && <i className="fa-solid fa-microphone text-[8px]" aria-hidden="true" />}
                {op.name}
            </span>
        );
    }

    return (
        <span className="relative">
            <button
                type="button"
                disabled={disabled}
                onClick={() => setMenuOpen(o => !o)}
                title={currentNetUid === null ? 'Add operator to a net' : 'Move operator to another net'}
                aria-expanded={menuOpen}
                data-testid="starcomms-operator"
                className={cx(look, disabled ? 'cursor-default' : 'cursor-pointer hover:border-accent-line', FOCUS)}
            >
                {op.transmitting && <i className="fa-solid fa-microphone text-[8px]" aria-hidden="true" />}
                {op.name}
                <i className="fa-solid fa-ellipsis-vertical text-[8px] opacity-60" aria-hidden="true" />
            </button>
            {menuOpen && (
                <div className="absolute top-full left-0 mt-1 z-50 w-44 max-h-48 overflow-y-auto custom-scrollbar rounded-[10px] border border-line-strong bg-panel py-1 shadow-lift">
                    <MonoLabel as="p" size="xs" tone="faint" className="px-3 py-1">{currentNetUid === null ? 'Add to net' : 'Move to net'}</MonoLabel>
                    {targets.length ? targets.map(n => (
                        <button
                            key={n.uid}
                            type="button"
                            onClick={() => { setMenuOpen(false); onAssign(op, n, currentNetUid); }}
                            className={cx('w-full truncate px-3 py-1.5 text-left text-[12px] font-semibold text-ink-2 hover:bg-ghost hover:text-ink', FOCUS)}
                        >
                            {n.name || n.uid}
                        </button>
                    )) : <p className="px-3 py-2 text-[11px] text-faint">No other nets</p>}
                </div>
            )}
        </span>
    );
});
OperatorChip.displayName = 'OperatorChip';

const StarCommsNetsPanel: React.FC = () => {
    const { rpcAction } = useData();
    const { hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { addToast, confirm } = useNotification();
    const canManage = hasPermission('comms:manage');

    const statusPoll = useVoiceOccupancy({
        action: 'starcomms:status',
        rpc: rpcAction,
        parse: parseStarCommsStatusRead,
        carrier: 'starcomms',
        intervalMs: STAR_COMMS_POLL_MS,
        staleAfterMs: STAR_COMMS_STALE_MS,
        enabled: true,
        pauseWhenHidden: true,
    });
    const rosterPoll = useVoiceOccupancy({
        action: 'starcomms:roster',
        rpc: rpcAction,
        parse: parseStarCommsRosterRead,
        carrier: 'starcomms',
        intervalMs: STAR_COMMS_POLL_MS,
        staleAfterMs: STAR_COMMS_STALE_MS,
        enabled: true,
        pauseWhenHidden: true,
    });
    const refreshStatus = statusPoll.refresh;
    const refreshRoster = rosterPoll.refresh;
    const refreshing = statusPoll.refreshing || rosterPoll.refreshing;
    const refresh = useCallback(() => {
        refreshStatus();
        refreshRoster();
    }, [refreshStatus, refreshRoster]);

    const panel = useMemo(() => panelOf(statusPoll.view, rosterPoll.view), [statusPoll.view, rosterPoll.view]);
    const status = panel.kind === 'reading' ? panel.status : null;
    const operators = panel.kind === 'reading' ? panel.roster.operators : NO_OPERATORS;
    const nets = status?.nets ?? NO_NETS;

    const [acting, setActing] = useState(false);
    const [acarsOpen, setAcarsOpen] = useState(false);
    // Why the broadcast did not go out, said in its dialog (a toast is under the backdrop); cleared on the next try.
    const [acarsRefusal, setAcarsRefusal] = useState<string | null>(null);
    const [acarsText, setAcarsText] = useState('');
    const [acarsType, setAcarsType] = useState<StarCommsAlertType>(STARCOMMS_DEFAULT_ALERT_TYPE);

    // Who is on which net. The roster names a net by its slot or its uid; a person on a net the status answer does not list, or
    // on none, is in Other. Each connection is its own entry: two people may share a name, so nothing here is keyed by it.
    const { operatorsByNet, otherOps } = useMemo(() => {
        const uids = new Set(nets.map(n => n.uid));
        const uidOfSlot = new Map<number, string>();
        for (const n of nets) if (n.slot !== null) uidOfSlot.set(n.slot, n.uid);
        const byNet = new Map<string, StarCommsOperator[]>();
        const other: StarCommsOperator[] = [];
        for (const op of operators) {
            const refs = [...op.nets.map(uid => (uids.has(uid) ? uid : null)), ...op.slots.map(slot => uidOfSlot.get(slot) ?? null)];
            for (const uid of new Set(refs)) {
                if (uid !== null) byNet.set(uid, [...(byNet.get(uid) ?? []), op]);
            }
            if (refs.length === 0 || refs.includes(null)) other.push(op);
        }
        return { operatorsByNet: byNet, otherOps: other };
    }, [operators, nets]);
    /** The people connected: a bot's connection is drawn, never counted as one. */
    const people = operators.filter(op => !op.service).length;
    const otherPeople = otherOps.filter(op => !op.service).length;

    // --- Control actions (manager-only; server re-gates + audits + rate-limits) ---
    // Rendered only with a reading: an Open/Closed label from no answer would be a claim.
    const handleToggleOperation = async () => {
        if (!canManage || acting || status === null) return;
        const open = !status.operationOpen;
        const ok = await confirm({
            title: open ? 'Open Operation' : 'Close Operation',
            message: open ? 'Open the Star Comms operation so operators can join nets?' : 'Close the Star Comms operation? Operators may be disconnected from nets.',
            confirmText: open ? 'Open' : 'Close',
            variant: open ? 'info' : 'warning',
        });
        if (!ok) return;
        setActing(true);
        try {
            await rpcAction('starcomms:operation', { open });
            addToast(open ? 'Operation opened' : 'Operation closed', null, '', { variant: 'success' });
        } catch (e: unknown) {
            const title = isUnconfirmed(e) ? noAnswerTitle(e) : open ? 'The operation was not opened' : 'The operation was not closed';
            addToast(title, null, '', { variant: 'error', description: failureWords(e) });
        } finally {
            setActing(false);
            setTimeout(refresh, 600);
        }
    };

    const handleSendAcars = async () => {
        const text = acarsText.trim();
        if (!text || acting) return;
        setActing(true);
        setAcarsRefusal(null);
        try {
            await rpcAction('starcomms:acars', { text, alertType: acarsType });
            setAcarsText('');
            setAcarsOpen(false);
            addToast('ACARS sent', null, '', { variant: 'success' });
        } catch (e: unknown) {
            setAcarsRefusal(refusalWords(e, isDropped(e)
                ? 'MyRSI did not answer, so the alert may already be out. Check with someone on the shard before you send it again.'
                : 'ACARS was not sent. Try again.'));
        } finally {
            setActing(false);
        }
    };

    const handleAssign = useCallback(async (op: StarCommsOperator, to: StarCommsNet, fromNetUid: string | null) => {
        if (typeof op.userId !== 'number') return;
        const toName = to.name || to.uid;
        const from = nets.find(n => n.uid === fromNetUid);
        const fromName = from?.name || fromNetUid;
        setActing(true);
        try {
            if (fromNetUid === null) {
                await rpcAction('starcomms:assign', { targetUserId: op.userId, netUid: to.uid, action: 'assign' });
                addToast(`Added ${op.name} to ${toName}`, null, '', { variant: 'success' });
            } else if (isOnNet(op, to)) {
                // On both already (a move half done, or by choice): only the old net is left. A shard may refuse to put
                // somebody on a net twice, and a move that began there could never finish.
                await rpcAction('starcomms:assign', { targetUserId: op.userId, netUid: fromNetUid, action: 'unassign' });
                addToast(`Moved ${op.name} to ${toName}`, null, '', { variant: 'success' });
            } else {
                const res = await rpcAction('starcomms:assign', { targetUserId: op.userId, netUid: to.uid, fromNetUid, action: 'move' }) as { oldNet?: unknown } | null;
                if (res?.oldNet === 'left') {
                    addToast(`Moved ${op.name} to ${toName}`, null, '', { variant: 'success' });
                } else {
                    // On the new net, and the old one did not let go (or did not say). They may have left it themselves, so the
                    // board is what says whether they are on both.
                    addToast(`${op.name} is on ${toName}`, null, '', {
                        variant: 'warning',
                        description: res?.oldNet === 'refused'
                            ? `Star Comms did not take them off ${fromName}. If the board still shows them there, move them again.`
                            : `Star Comms did not confirm taking them off ${fromName}. Refresh to check.`,
                    });
                }
            }
        } catch (e: unknown) {
            const title = isUnconfirmed(e) ? noAnswerTitle(e) : fromNetUid === null ? `${op.name} was not added` : `${op.name} was not moved`;
            addToast(title, null, '', { variant: 'error', description: failureWords(e) });
        } finally {
            setActing(false);
            setTimeout(refresh, 600);
        }
    }, [rpcAction, addToast, refresh, nets]);

    const renderOps = (ops: StarCommsOperator[], currentNetUid: string | null) => {
        // Member operators carry a unique userId; non-member operators can share a
        // display name with no userId, so the base key can collide within one net.
        // Disambiguate identical base keys with a per-render occurrence counter (NOT
        // the array index) — distinct operators keep a stable identity across the
        // roster poll, and same-named unresolved ones never share a key.
        const keySeen = new Map<string, number>();
        return ops.map((op) => {
            const base = `${op.name}-${op.userId ?? 'x'}`;
            const seen = keySeen.get(base) ?? 0;
            keySeen.set(base, seen + 1);
            return (
                <OperatorChip
                    key={seen === 0 ? base : `${base}#${seen}`}
                    op={op}
                    currentNetUid={currentNetUid}
                    nets={nets}
                    canManage={canManage}
                    disabled={acting}
                    onAssign={handleAssign}
                />
            );
        });
    };

    // The permission or the module went away mid-session: nothing of it stays on screen.
    if (panel.kind === 'hidden') return null;

    return (
        <div className="flex flex-col gap-2" data-testid="starcomms-panel">
            {/* The group's header and its controls. */}
            <div className="flex flex-wrap items-center gap-2 px-1">
                <i className="fa-solid fa-satellite-dish text-[11px] text-accent" aria-hidden="true" />
                <MonoLabel as="h4" size="sm" tone="accent">Star Comms</MonoLabel>
                <span className="flex-1" />
                {canManage && status && (
                    <>
                        <button
                            type="button"
                            onClick={handleToggleOperation}
                            disabled={acting}
                            className={cx(MINI, status.operationOpen ? 'border-ok/40 bg-ok/8 text-ok hover:bg-ok/15' : 'border-line bg-ghost text-mute hover:text-ink')}
                            title={status.operationOpen ? 'Close operation' : 'Open operation'}
                            data-testid="starcomms-operation"
                        >
                            <i className={`fa-solid ${status.operationOpen ? 'fa-lock-open' : 'fa-lock'}`} aria-hidden="true" />
                            {status.operationOpen ? 'Open' : 'Closed'}
                        </button>
                        <button
                            type="button"
                            onClick={() => { setAcarsRefusal(null); setAcarsType(STARCOMMS_DEFAULT_ALERT_TYPE); setAcarsOpen(true); }}
                            disabled={acting}
                            className={cx(MINI, 'border-accent-line bg-accent-soft text-accent hover:bg-accent-soft/70')}
                            title="Broadcast ACARS alert"
                        >
                            <i className="fa-solid fa-tower-broadcast" aria-hidden="true" />ACARS
                        </button>
                    </>
                )}
                {!canManage && status && (
                    <MonoLabel size="xs" tone={status.operationOpen ? 'ok' : 'faint'}>
                        {status.operationOpen ? 'Operation Open' : 'Operation Closed'}
                    </MonoLabel>
                )}
                {/* Never disabled while a poll runs: a click then queues one more ask of each
                    read, and keyboard focus stays on the button. */}
                {panel.kind !== 'unconfigured' && (
                    <button type="button" onClick={refresh} className={cx('size-7 inline-flex items-center justify-center rounded-md text-faint hover:text-accent', FOCUS)} title="Refresh" aria-label="Refresh Star Comms">
                        <i className={`fa-solid fa-rotate text-[11px] ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
                    </button>
                )}
            </div>

            {/* The freshness line: as of the reading's time (Star Comms is polled, never
                   live), or unavailable with Star Comms named — one line, and never a figure it lacks.  */}
            {(panel.kind === 'reading' || panel.kind === 'unavailable') && (
                <div data-testid="starcomms-freshness" className="px-1 flex items-center min-h-[28px] min-w-0">
                    {panel.kind === 'reading' ? (
                        <Freshness
                            state="as-of"
                            value={`${people} ${people === 1 ? 'operator' : 'operators'}`}
                            at={panel.receivedAt}
                            source="polled every 8s"
                            prefs={fmt.prefs}
                            compact
                            className="min-w-0"
                        />
                    ) : (
                        <CarrierUnavailable sentence={panel.sentence} data-testid="starcomms-unavailable" />
                    )}
                </div>
            )}

            {panel.kind !== 'unavailable' && (
                <div>
                    {panel.kind === 'loading' ? (
                        <SkeletonRows rows={2} bar="h-14 rounded-[11px]" label="Checking Star Comms" delay={SKELETON_DELAY_MS} className="px-1 py-3" />
                    ) : panel.kind === 'unconfigured' ? (
                        <p className="px-1 text-[12px] leading-[1.55] text-mute">
                            Star Comms isn't set up. An admin can add the Shard Base URL and Owner API Key in the Admin console, under Connections.
                        </p>
                    ) : nets.length === 0 && otherOps.length === 0 ? (
                        <MonoLabel as="p" size="xs" tone="faint" className="px-1 py-3">No active nets</MonoLabel>
                    ) : (
                        <div className="flex flex-col gap-2">
                            {nets.map(net => {
                                const ops = operatorsByNet.get(net.uid) ?? NO_OPERATORS;
                                return (
                                    <div key={net.uid} data-testid="starcomms-net" className="rounded-[11px] border border-line bg-panel px-[13px] py-[11px] flex flex-col gap-2 min-w-0">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span aria-hidden="true" className="w-[3px] h-[22px] shrink-0 rounded-[2px] bg-line-strong" />
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-[13px] font-semibold text-ink">{net.name || net.uid}</span>
                                                <span className="block truncate font-mono text-[10px] text-faint">{net.uid}</span>
                                            </span>
                                            {/* The shard's count; a dash when it did not say, and for its 0: Star Comms is polled,
                                                   so every reading is "as of", and an as-of reading never claims an empty net
                                                   (the board's LiveKit rule — a zero, or "nobody on it", only from a LIVE
                                                   reading). */}
                                            <MonoLabel size="xs" tone="faint" className="shrink-0" data-testid="net-occupancy">
                                                {net.occupancy === null || net.occupancy === 0 ? <span role="img" aria-label="not known">·</span> : net.occupancy} ●
                                            </MonoLabel>
                                        </div>
                                        <div className="flex flex-wrap gap-1.5 items-center min-w-0">
                                            {ops.length > 0 ? renderOps(ops, net.uid) : null}
                                        </div>
                                    </div>
                                );
                            })}
                            {otherOps.length > 0 && (
                                <div className="rounded-[11px] border border-dashed border-line px-[13px] py-[11px] flex flex-col gap-2 min-w-0">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[13px] font-semibold text-ink-2">Other / unassigned</span>
                                            <span className="block truncate font-mono text-[10px] text-faint">not in net list</span>
                                        </span>
                                        {otherPeople > 0 && <MonoLabel size="xs" tone="faint" className="shrink-0">{otherPeople} ●</MonoLabel>}
                                    </div>
                                    <div className="flex flex-wrap gap-1.5 items-center min-w-0">
                                        {renderOps(otherOps, null)}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* ACARS: the shard's own broadcast to its operator overlays (a later step makes it the transport
                of an all-stations call; until then it stays the panel's). The kit dialog, a sheet on a phone. */}
            {acarsOpen && (
                <Modal
                    open
                    onClose={() => setAcarsOpen(false)}
                    title="ACARS broadcast"
                    consequence="Goes to every operator overlay connected to Star Comms, sent as you."
                    busy={acting}
                    refusal={acarsRefusal}
                    footer={<>
                        <ActionButton variant="ghost" onClick={() => setAcarsOpen(false)} disabled={acting}>Cancel</ActionButton>
                        <ActionButton onClick={() => { void handleSendAcars(); }} disabled={!acarsText.trim()} loading={acting}>Send</ActionButton>
                    </>}
                >
                    <Field label="Alert type" control={false}>
                        <Segmented
                            label="Alert type"
                            value={acarsType}
                            onChange={(v) => { if (isStarCommsAlertType(v)) setAcarsType(v); }}
                            options={[
                                { value: 'non-emergency', label: 'Non-emergency' },
                                { value: 'emergency', label: 'Emergency' },
                                { value: 'critical', label: 'Critical' },
                            ]}
                        />
                    </Field>
                    <Field label="Message" hint={`${acarsText.length} / ${STARCOMMS_ACARS_MAX_CHARS}`}>
                        <TextArea
                            value={acarsText}
                            onChange={e => setAcarsText(e.target.value)}
                            maxLength={STARCOMMS_ACARS_MAX_CHARS}
                            placeholder="Briefing in 5, form up on Command."
                        />
                    </Field>
                </Modal>
            )}
        </div>
    );
};

export default StarCommsNetsPanel;
