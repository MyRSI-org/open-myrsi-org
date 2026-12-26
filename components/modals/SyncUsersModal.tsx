import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../contexts/DataContext';
import { ActionButton, Modal, MonoLabel, ReadFailed, refusalWords } from '../shared/ui';
import { MEMBER_SYNC_POLL_MS, MEMBER_SYNC_STATE_WORDS, isMemberSyncGoing, memberSyncViewOf, type MemberSyncView } from './syncUsersModel';

interface SyncUsersModalProps {
    isOpen: boolean;
    onClose: () => void;
}

/**
 * Sync members from Discord (Admin console › Connections › Discord). The run is the server's (admin:sync_all_member_roles,
 * one per org): Start sync starts it, the dialog reads its counts every MEMBER_SYNC_POLL_MS while it runs, and closing the
 * dialog (or the tab) leaves it running. Stop asks the run to end before its next member.
 */
const SyncUsersModal: React.FC<SyncUsersModalProps> = ({ isOpen, onClose }) => {
    const { rpcAction } = useData();
    // The latest call, so a new function from the context never starts a new read on its own.
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const [status, setStatus] = useState<MemberSyncView | null>(null);
    const [unread, setUnread] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [starting, setStarting] = useState(false);
    const [stopping, setStopping] = useState(false);
    /** Bumped to read the status once more. */
    const [readNo, setReadNo] = useState(0);
    /** Bumped each time an answer (or a failed read) lands: while the run goes, the next read is due MEMBER_SYNC_POLL_MS later. */
    const [landed, setLanded] = useState(0);
    /** Try again's read: settled when it lands (Try again is held meanwhile), and focus is put back in the dialog after it. */
    const retryRef = useRef<(() => void) | null>(null);
    const refocusRef = useRef(false);
    const bodyRef = useRef<HTMLDivElement>(null);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const land = useCallback((raw: unknown): void => {
        if (!mountedRef.current) return;
        const view = memberSyncViewOf(raw);
        setStatus(view);
        setUnread(view === null);
        if (view?.state !== 'running') setStopping(false);
        setLanded((n) => n + 1);
    }, []);

    useEffect(() => {
        let live = true;
        void (async () => {
            try {
                const raw: unknown = await callRef.current('admin:member_sync_status', {});
                if (live) land(raw);
            } catch {
                // A read that failed keeps the last counts on screen; while the run goes it is tried again.
                if (!live) return;
                setUnread(true);
                setLanded((n) => n + 1);
            } finally {
                if (live) { retryRef.current?.(); retryRef.current = null; }
            }
        })();
        return () => { live = false; };
    }, [readNo, land]);

    /** Try again on a status it could not read: one more read, Try again held until it lands. */
    const retry = () => new Promise<void>((settle) => {
        retryRef.current = settle;
        refocusRef.current = true;
        setReadNo((n) => n + 1);
    });

    // Try again went with the failed line once the status read: focus comes back to the counts, never to the page.
    useEffect(() => {
        if (!refocusRef.current || status === null) return;
        refocusRef.current = false;
        const active = document.activeElement;
        if (!active || active === document.body || !active.isConnected) bodyRef.current?.focus();
    }, [status]);

    const running = status?.state === 'running';
    // A run held elsewhere is read on too, so the dialog offers Start sync once it ends.
    const elsewhere = status?.state === 'elsewhere';
    const going = isMemberSyncGoing(status?.state);
    useEffect(() => {
        if (!going) return undefined;
        const timer = setTimeout(() => setReadNo((n) => n + 1), MEMBER_SYNC_POLL_MS);
        return () => clearTimeout(timer);
    }, [landed, going]);

    const start = async () => {
        setRefusal(null);
        setStarting(true);
        try {
            land(await callRef.current('admin:sync_all_member_roles', {}));
        } catch (err) {
            if (mountedRef.current) {
                setRefusal(refusalWords(err, 'The sync could not be started.'));
                // A run going elsewhere (409) is read, so the dialog shows it running, never "Ready to start".
                setReadNo((n) => n + 1);
            }
        } finally {
            if (mountedRef.current) setStarting(false);
        }
    };

    const stop = async () => {
        setRefusal(null);
        setStopping(true);
        try {
            land(await callRef.current('admin:stop_member_sync', {}));
        } catch (err) {
            if (mountedRef.current) {
                setStopping(false);
                setRefusal(refusalWords(err, 'The sync could not be stopped.'));
            }
        }
    };

    const total = status?.total ?? null;
    const processed = status ? status.done + status.failed + status.notInServer : 0;
    const progress = total !== null && total > 0 ? Math.min(100, (processed / total) * 100) : 0;

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={starting}
            size="wide"
            title="Sync members from Discord"
            consequence="Updates the display name, avatar and rank of every member from Discord. It carries on if you close this."
            refusal={refusal}
            footer={elsewhere ? (
                <ActionButton variant="ghost" onClick={onClose}>Close</ActionButton>
            ) : running ? (
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Close</ActionButton>
                    {stopping
                        ? <ActionButton loading disabled>Stopping</ActionButton>
                        : <ActionButton variant="ghost" onClick={() => { void stop(); }}>Stop</ActionButton>}
                </>
            ) : (
                <>
                    <ActionButton variant="ghost" onClick={onClose}>{status && status.state !== 'idle' ? 'Close' : 'Cancel'}</ActionButton>
                    {!(unread && status === null) && (
                        <ActionButton onClick={() => { void start(); }} loading={starting} disabled={starting || status === null}>Start sync</ActionButton>
                    )}
                </>
            )}
        >
            {unread && status === null ? (
                <ReadFailed what="the sync" onRetry={retry} data-testid="sync-unread" />
            ) : (
                <div ref={bodyRef} tabIndex={-1} className="flex flex-col gap-3 outline-hidden">
                    <div
                        className="h-2 w-full overflow-hidden rounded-full border border-line bg-well"
                        role="progressbar"
                        aria-label="Members processed"
                        aria-valuemin={0}
                        aria-valuemax={total ?? undefined}
                        aria-valuenow={total === null ? undefined : processed}
                    >
                        <div className="h-full bg-accent transition-[width] duration-300 ease-out" style={{ width: `${progress}%` }} />
                    </div>
                    {total !== null && (
                        <p className="m-0 text-right font-mono text-[11.5px] tabular-nums text-mute">{processed} / {total} processed</p>
                    )}
                    {status && status.state !== 'idle' && !elsewhere && (
                        <dl className="m-0 grid grid-cols-3 gap-2 rounded-lg border border-line bg-well p-3" aria-label="Sync counts">
                            {([['Synced', status.done], ['Not in the server', status.notInServer], ['Failed', status.failed]] as const).map(([label, n]) => (
                                <div key={label} className="flex flex-col gap-0.5">
                                    <MonoLabel as="dt" size="md">{label}</MonoLabel>
                                    <dd className="m-0 font-mono text-[15px] tabular-nums text-ink">{n}</dd>
                                </div>
                            ))}
                        </dl>
                    )}
                    {status && (
                        <p className={`m-0 text-[13px] ${going ? 'text-accent motion-safe:animate-pulse' : 'text-ink-2'}`} role="status">
                            {MEMBER_SYNC_STATE_WORDS[status.state]}
                        </p>
                    )}
                    {status?.cut && total !== null && (
                        <p className="m-0 text-[13px] text-mute">More members than one sync takes: the first {total} are synced.</p>
                    )}
                </div>
            )}
        </Modal>
    );
};

export default SyncUsersModal;
