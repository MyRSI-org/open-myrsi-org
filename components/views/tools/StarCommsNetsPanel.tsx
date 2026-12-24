import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useData } from '../../../contexts/DataContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { StarCommsAlertType, StarCommsNet, StarCommsOperator, StarCommsStatus } from '../../../types';
import { STAR_COMMS_FAILURE_COPY, rosterFailureCopy } from './starCommsCopy';

const POLL_MS = 15_000;
/** The Owner API's own limit. The server enforces it too. */
const MAX_ALERT_CHARS = 280;
const TOAST_OK = 'bg-emerald-500/10 text-emerald-400 border-emerald-500/50';
const TOAST_ERR = 'bg-red-500/10 text-red-400 border-red-500/50';
const HEADER_BUTTON = 'text-[10px] font-bold uppercase tracking-widest px-2.5 py-1.5 rounded-sm border transition-colors disabled:opacity-50';

const ALERT_TYPES: Array<{ value: StarCommsAlertType; label: string }> = [
    { value: 'non-emergency', label: 'Routine' },
    { value: 'emergency', label: 'Emergency' },
    { value: 'critical', label: 'Critical' },
];

type LiveStatus = Extract<StarCommsStatus, { state: 'live' }>;

const OperatorChip: React.FC<{ op: StarCommsOperator; selected: boolean; onSelect: (userId: number) => void }> = ({ op, selected, onSelect }) => {
    const look = op.transmitting ? 'bg-amber-500/20 text-amber-200 border-amber-500/40' : 'bg-slate-800/60 text-slate-300 border-slate-700/50';
    const base = `inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-sm font-bold border ${look}`;
    const body = <>
        {op.transmitting && <><i className="fa-solid fa-microphone text-[8px]" aria-hidden /><span className="sr-only">Transmitting: </span></>}
        {op.service && <i className="fa-solid fa-robot text-[8px]" title="Recorder or bridge" aria-label="Recorder or bridge" />}
        {op.name}
    </>;
    const { userId } = op;
    // Only a member can be managed: the server finds their Star Comms identity from the member id.
    if (userId === undefined) return <span className={base} title={op.service ? undefined : 'Not matched to a member here'}>{body}</span>;
    return (
        <button type="button" onClick={() => onSelect(userId)} aria-expanded={selected} className={`${base} cursor-pointer hover:border-amber-500/60 ${selected ? 'ring-1 ring-amber-400' : ''}`}>
            {body}
        </button>
    );
};

const Notice: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">{children}</p>
);

type Assign = (op: StarCommsOperator, netUid: string, mode: 'assign' | 'unassign') => void;

/** Add or remove one member. Sits in the row that was clicked, so it opens where the person is looking. */
const OperatorControls: React.FC<{ op: StarCommsOperator; nets: StarCommsNet[]; busy: boolean; onAssign: Assign; onClose: () => void }> = ({ op, nets, busy, onAssign, onClose }) => {
    const [targetUid, setTargetUid] = useState('');
    const joinable = nets.filter(n => !op.netUids.includes(n.uid));
    const target = joinable.some(n => n.uid === targetUid) ? targetUid : (joinable[0]?.uid ?? '');
    return (
        <div role="group" aria-label={`Manage ${op.name}`} className="mt-3 flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-slate-950/60 border border-amber-500/30 text-xs text-slate-300">
            <strong className="text-white mr-1">{op.name}</strong>
            {joinable.length > 0 && <>
                <select aria-label={`Net to add ${op.name} to`} value={target} onChange={e => setTargetUid(e.target.value)} disabled={busy} className="max-w-full bg-slate-800 border border-slate-700 rounded-sm px-2 py-1 text-xs text-white">
                    {joinable.map(n => <option key={n.uid} value={n.uid}>{n.name}</option>)}
                </select>
                <button type="button" disabled={busy} onClick={() => onAssign(op, target, 'assign')} className={`${HEADER_BUTTON} text-amber-200 bg-amber-500/10 border-amber-500/30 hover:bg-amber-500/20`}>Add to net</button>
            </>}
            {nets.filter(n => op.netUids.includes(n.uid)).map(n => (
                <button key={n.uid} type="button" disabled={busy} onClick={() => onAssign(op, n.uid, 'unassign')} className={`${HEADER_BUTTON} text-slate-300 bg-slate-800/60 border-slate-700 hover:border-red-500/40`}>Remove from {n.name}</button>
            ))}
            <button type="button" onClick={onClose} className="ml-auto text-slate-400 hover:text-white" aria-label="Close operator controls"><i className="fa-solid fa-xmark" aria-hidden /></button>
        </div>
    );
};

const NetsBoard: React.FC<{ status: LiveStatus; busy: boolean; onAssign: Assign }> = ({ status, busy, onAssign }) => {
    const [selected, setSelected] = useState<{ row: string; userId: number } | null>(null);
    const { nets, operators } = status;

    const rows = useMemo(() => {
        // Two people who are not members here can share a name, so the position keeps their keys apart.
        const all = (operators ?? []).map((op, n) => ({ op, key: op.userId === undefined ? `${n}:${op.name}` : String(op.userId) }));
        const offBoard = all.filter(({ op }) => op.netUids.length === 0);
        return [
            ...nets.map(net => ({ id: `net:${net.uid}`, name: net.name, listed: true, occupancy: net.occupancy, ops: all.filter(({ op }) => op.netUids.includes(net.uid)) })),
            { id: 'unlisted', name: 'On a net not listed here', listed: false, occupancy: null, ops: offBoard.filter(({ op }) => op.onUnlistedNet) },
            { id: 'none', name: 'Connected, no net', listed: false, occupancy: null, ops: offBoard.filter(({ op }) => !op.onUnlistedNet) },
        ].filter(row => row.listed || row.ops.length > 0);
    }, [nets, operators]);

    if (rows.length === 0) {
        return <p className="text-xs text-slate-500 py-6 text-center">This shard has no nets yet. Nets are set up in Star Comms.</p>;
    }
    return (
        <div className="space-y-2">
            {rows.map(row => {
                // Read from the latest poll, so the controls close by themselves if the operator leaves the row.
                const chosen = selected?.row === row.id ? row.ops.find(({ op }) => op.userId === selected.userId)?.op : undefined;
                return (
                    <div key={row.id} className={`p-3 rounded-sm border-l-4 border-y border-r border-slate-800 ${row.listed ? 'border-l-amber-500/50 bg-slate-900/60' : 'border-l-slate-600 bg-slate-900/40'}`}>
                        <div className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-4">
                            <h4 className={`sm:w-40 shrink-0 font-bold text-sm ${row.listed ? 'text-white truncate' : 'text-slate-300'}`} title={row.name}>{row.name}</h4>
                            <div className="flex-1 flex flex-wrap gap-1.5 items-center min-h-6">
                                {row.ops.map(({ op, key }) => (
                                    <OperatorChip key={key} op={op} selected={chosen === op} onSelect={userId => setSelected(chosen === op ? null : { row: row.id, userId })} />
                                ))}
                                {row.ops.length === 0 && operators && <span className="text-[10px] text-slate-600">Nobody on this net</span>}
                            </div>
                            {row.listed && <span className="text-[10px] font-mono text-slate-500 shrink-0">{row.occupancy === null ? '—' : `${row.occupancy} on net`}</span>}
                        </div>
                        {chosen && <OperatorControls op={chosen} nets={nets} busy={busy} onAssign={onAssign} onClose={() => setSelected(null)} />}
                    </div>
                );
            })}
        </div>
    );
};

const AlertDialog: React.FC<{ busy: boolean; error: string | null; onClose: () => void; onSend: (text: string, alertType: StarCommsAlertType) => void }> = ({ busy, error, onClose, onSend }) => {
    const [text, setText] = useState('');
    const [alertType, setAlertType] = useState<StarCommsAlertType>('non-emergency');
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    // In a portal: the operations view scrolls and animates its panels, which would trap a fixed overlay.
    return createPortal(
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs flex items-center justify-center z-200 p-4">
            <form
                role="dialog" aria-modal="true" aria-labelledby="starcomms-alert-title"
                onSubmit={e => { e.preventDefault(); onSend(text.trim(), alertType); }}
                className="bg-slate-900 border border-amber-500/40 rounded-xl shadow-2xl w-full max-w-md"
            >
                <div className="p-5 space-y-4">
                    <div>
                        <h2 id="starcomms-alert-title" className="text-base font-bold text-white">Send an ACARS alert</h2>
                        <p className="text-xs text-slate-400 mt-1">Shown on the overlay of everyone connected to the shard, with your name on it.</p>
                    </div>
                    <div>
                        <label htmlFor="starcomms-alert-text" className="block text-[10px] text-slate-500 uppercase font-black mb-1.5 tracking-widest">Message</label>
                        <textarea id="starcomms-alert-text" value={text} onChange={e => setText(e.target.value)} maxLength={MAX_ALERT_CHARS} autoFocus placeholder="Briefing in 5 minutes on Command." className="w-full bg-slate-900/60 border border-slate-700 rounded-lg p-3 text-white text-sm focus:border-amber-500/40 focus:ring-1 focus:ring-amber-500/30 outline-hidden h-24 resize-none" />
                        <p className="text-[10px] text-slate-500 text-right font-mono">{text.length}/{MAX_ALERT_CHARS}</p>
                    </div>
                    <div>
                        <label htmlFor="starcomms-alert-type" className="block text-[10px] text-slate-500 uppercase font-black mb-1.5 tracking-widest">Alert type</label>
                        <select id="starcomms-alert-type" value={alertType} onChange={e => setAlertType(e.target.value as StarCommsAlertType)} className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white">
                            {ALERT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                        </select>
                    </div>
                </div>
                {/* Here and not in a toast: the overlay would cover it. */}
                {error && <p role="alert" className="mx-5 mb-4 text-xs text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</p>}
                <div className="p-4 bg-slate-950/60 border-t border-white/5 flex justify-end gap-3 rounded-b-xl">
                    <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-bold uppercase tracking-widest text-slate-400 hover:text-white">Cancel</button>
                    <button type="submit" disabled={busy || !text.trim()} className="px-5 py-2.5 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-bold uppercase tracking-widest disabled:opacity-50">{busy ? 'Sending…' : 'Send alert'}</button>
                </div>
            </form>
        </div>,
        document.body,
    );
};

const NetsPanel: React.FC<{ onHide?: () => void }> = ({ onHide }) => {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const [status, setStatus] = useState<StarCommsStatus | null>(null);
    const [refreshFailed, setRefreshFailed] = useState<string | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [busy, setBusy] = useState(false);
    const [alertOpen, setAlertOpen] = useState(false);
    const [alertError, setAlertError] = useState<string | null>(null);
    // Only the newest request may write state: a slow poll must not undo what a later refresh showed.
    const latestRef = useRef(0);

    const refresh = useCallback(async () => {
        const mine = ++latestRef.current;
        setRefreshing(true);
        try {
            const next = await rpcAction('starcomms:status', {}) as StarCommsStatus;
            if (mine !== latestRef.current) return;
            setStatus(next);
            setRefreshFailed(null);
        } catch (e) {
            if (mine === latestRef.current) setRefreshFailed(e instanceof Error ? e.message : 'Couldn’t refresh.');
        } finally {
            if (mine === latestRef.current) setRefreshing(false);
        }
    }, [rpcAction]);

    // Poll only while someone is looking.
    useEffect(() => {
        const tick = () => { if (document.visibilityState === 'visible') void refresh(); };
        tick();
        const timer = setInterval(tick, POLL_MS);
        document.addEventListener('visibilitychange', tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', tick);
            latestRef.current += 1; // drop whatever is still in flight
        };
    }, [refresh]);

    /** Run a command and say it worked. Returns why it failed, or null. */
    const act = async (action: string, payload: Record<string, unknown>, done: string): Promise<string | null> => {
        setBusy(true);
        try {
            await rpcAction(action, payload);
            addToast(done, <i className="fa-solid fa-satellite-dish"></i>, TOAST_OK);
            return null;
        } catch (e) {
            return e instanceof Error ? e.message : 'That didn’t work. Try again in a moment.';
        } finally {
            setBusy(false);
            void refresh();
        }
    };

    const toastFailure = (failure: string | null) => {
        if (failure) addToast('Star Comms', <i className="fa-solid fa-xmark"></i>, TOAST_ERR, { description: failure });
    };

    const setOperation = async (open: boolean) => {
        const ok = await confirm({
            title: open ? 'Open the Star Comms operation?' : 'Close the Star Comms operation?',
            message: open ? 'Operators will be able to connect to the shard.' : 'No one else will be able to connect until it is opened again.',
            confirmText: open ? 'Open' : 'Close',
            variant: open ? 'info' : 'warning',
        });
        if (ok) toastFailure(await act('starcomms:operation', { open }, open ? 'Operation Opened' : 'Operation Closed'));
    };

    const assign: Assign = async (op, netUid, mode) => {
        toastFailure(await act('starcomms:assign', { targetUserId: op.userId, netUid, mode }, mode === 'assign' ? `${op.name} added` : `${op.name} removed`));
    };

    const closeAlert = useCallback(() => { setAlertOpen(false); setAlertError(null); }, []);
    const sendAlert = async (text: string, alertType: StarCommsAlertType) => {
        setAlertError(null);
        const failure = await act('starcomms:acars', { text, alertType }, 'Alert Sent');
        if (failure) setAlertError(failure);
        else closeAlert();
    };

    const live = status?.state === 'live' ? status : null;
    return (
        <section aria-label="Star Comms nets" className="bg-slate-950/40 border border-amber-500/20 rounded-xl overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-amber-500/5 border-b border-amber-500/15">
                <div className="flex items-center gap-2.5">
                    <i className="fa-solid fa-satellite-dish text-amber-300 text-sm" aria-hidden />
                    <h3 className="text-xs font-black uppercase tracking-widest text-amber-200">Star Comms Nets</h3>
                    {live && live.operationOpen !== null && (
                        <span className={`text-[10px] font-bold ${live.operationOpen ? 'text-emerald-400' : 'text-slate-500'}`}>{live.operationOpen ? 'Operation open' : 'Operation closed'}</span>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {live?.operators && <span className="text-[10px] font-mono text-slate-500 mr-1">{live.operators.length} connected</span>}
                    {live && live.operationOpen !== null && (
                        <button type="button" onClick={() => setOperation(!live.operationOpen)} disabled={busy} className={`${HEADER_BUTTON} text-slate-300 bg-slate-800/60 border-slate-700 hover:border-amber-500/40`}>
                            {live.operationOpen ? 'Close operation' : 'Open operation'}
                        </button>
                    )}
                    {live?.acarsEnabled && (
                        <button type="button" onClick={() => setAlertOpen(true)} disabled={busy} className={`${HEADER_BUTTON} text-amber-200 bg-amber-500/10 border-amber-500/30 hover:bg-amber-500/20`}>Send alert</button>
                    )}
                    <button type="button" onClick={() => void refresh()} disabled={refreshing} className="p-1.5 text-slate-500 hover:text-amber-300 transition-colors" aria-label="Refresh Star Comms">
                        <i className={`fa-solid fa-rotate ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
                    </button>
                    {onHide && <button type="button" onClick={onHide} aria-expanded className={`${HEADER_BUTTON} text-slate-300 bg-slate-800/60 border-slate-700 hover:border-amber-500/40`}>Hide</button>}
                </div>
            </div>
            <div className="p-4 space-y-3">
                {refreshFailed && <Notice>{live ? `Couldn’t refresh. Showing the nets as of ${new Date(live.asOf).toLocaleTimeString()}.` : refreshFailed}</Notice>}
                {!status && !refreshFailed && <p className="text-xs text-slate-500 py-6 text-center">Connecting to the shard…</p>}
                {status?.state === 'unconfigured' && <p className="text-xs text-slate-400">Star Comms is on, but no shard key is saved. An Admin can add one in Admin → Optional Features.</p>}
                {status?.state === 'unavailable' && <Notice>{STAR_COMMS_FAILURE_COPY[status.reason]}</Notice>}
                {live && <>
                    {!live.operators && <Notice>{rosterFailureCopy(live.rosterReason)}</Notice>}
                    {live.operators && !live.membersMatched && <Notice>Couldn’t match operators to members just now, so they can’t be managed until the next refresh.</Notice>}
                    <NetsBoard status={live} busy={busy} onAssign={assign} />
                </>}
            </div>
            {alertOpen && <AlertDialog busy={busy} error={alertError} onClose={closeAlert} onSend={sendAlert} />}
        </section>
    );
};

/**
 * Star Comms nets for radio managers. Renders nothing unless the feature is on and the viewer holds
 * radio:manage, so it can be placed anywhere. The server checks both again on every call.
 *
 * `startHidden` is for a view that has no room to spare: it shows one line, and neither reads the
 * shard nor takes any height from its neighbours until it is opened.
 */
const StarCommsNetsPanel: React.FC<{ startHidden?: boolean }> = ({ startHidden = false }) => {
    const { orgMeta } = useData();
    const { hasPermission } = useAuth();
    const [hidden, setHidden] = useState(startHidden);
    if (!orgMeta?.features?.starcomms?.enabled || !hasPermission('radio:manage')) return null;
    if (hidden) {
        return (
            <button type="button" onClick={() => setHidden(false)} aria-expanded={false} className="w-full flex items-center gap-2.5 text-xs font-bold text-amber-200 hover:text-amber-100">
                <i className="fa-solid fa-satellite-dish text-amber-300" aria-hidden /> Show Star Comms nets
            </button>
        );
    }
    return <NetsPanel onHide={startHidden ? () => setHidden(true) : undefined} />;
};

export default StarCommsNetsPanel;
