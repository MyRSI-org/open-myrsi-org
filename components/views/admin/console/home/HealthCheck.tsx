import React, { useEffect, useState } from 'react';
import { useData } from '../../../../../contexts/DataContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { ActionButton, Banner, Modal, StatusChip, refusalWords } from '../../../../shared/ui';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { grouped } from '../shell/consoleNav';
import { healthSummary, healthWord, type HealthRow } from './homeModel';

/**
 * Home's Health check: the database check (`admin:db:check`) in a dialog, and its repair
 * (`admin:db:repair`) when a check says something can be repaired. Both sit on admin:config:roles; the
 * home draws the button only for holders. A failed check says so — it never shows an empty "all fine".
 *
 * A line the server could not check is "Couldn't check" with no count, and the summary over the lines is "Healthy"
 * only when every one passed — never while one could not run (homeModel healthSummary).
 */
const landRows = (raw: unknown): HealthRow[] | null => {
    if (!Array.isArray(raw)) return null;
    const rows: HealthRow[] = [];
    for (const r of raw) {
        if (!r || typeof r !== 'object') return null;
        const x = r as Record<string, unknown>;
        if (typeof x.check !== 'string' || typeof x.status !== 'string') return null;
        rows.push({ check: x.check, status: x.status, count: typeof x.count === 'number' ? x.count : null, action: typeof x.action === 'string' ? x.action : undefined });
    }
    return rows;
};

export default function HealthCheck({ onClose }: { onClose: () => void }) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const [rows, setRows] = useState<HealthRow[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [repairing, setRepairing] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    // A Repair that went through with something left over: said over the check it runs again, until the next Repair.
    const [left, setLeft] = useState<{ title: string; words: string | null } | null>(null);
    const [run, setRun] = useState(0);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            setFailed(false);
            setRows(null);
            try {
                const out = landRows(await rpcAction('admin:db:check', {}));
                if (cancelled) return;
                // No lines at all is a check that did not run, never an "all fine".
                if (out === null || out.length === 0) setFailed(true);
                else setRows(out);
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();
        return () => { cancelled = true; };
    }, [rpcAction, run]);

    const repairable = (rows ?? []).some((r) => r.status === 'WARNING' && r.action === 'Repairable');
    const summary = rows === null ? null : healthSummary(rows);
    const again = () => setRun((n) => n + 1);

    const repair = async () => {
        const ok = await confirm({
            title: 'Repair these records?',
            message: 'Members with no permission set get one, and the Admin set gets any permission it is missing. Nothing is deleted.',
            confirmText: 'Repair',
            variant: 'warning',
        });
        if (!ok) return;
        setRepairing(true);
        setRefusal(null);
        setLeft(null);
        try {
            const res = await rpcAction('admin:db:repair', {}) as { success?: unknown; message?: unknown; clientRoleUnplaced?: unknown; adminUnchecked?: unknown; noAdmin?: unknown; setsUnchecked?: unknown; leftForAdmin?: unknown; stepsFailed?: unknown } | null;
            const words = typeof res?.message === 'string' && res.message.trim() !== '' ? res.message : null;
            // The dialog stays open (the check runs again), so anything short of a clean repair is said in it: a toast would sit
            // under its backdrop. A Repair that stopped (a re-seed that failed) did not go through, and is never titled as repaired.
            const short = res?.success === false ? null
                : res?.clientRoleUnplaced === true ? 'Repaired, but the Client set is not identified'
                : res?.adminUnchecked === true ? 'Repaired, but the Admin check did not run'
                    : res?.noAdmin === true ? 'Repaired, but nobody holds the Admin role'
                        : res?.setsUnchecked === true ? 'Repaired, but the permission sets were not checked'
                            : res?.leftForAdmin === true ? 'Repaired, but some fixes need an Admin'
                                : res?.stepsFailed === true ? 'Repaired, but some fixes did not go through' : null;
            if (res?.success === false) setRefusal(words !== null ? `Repair stopped. ${words}` : 'Repair stopped. Run Repair again.');
            else if (short !== null) setLeft({ title: short, words });
            else addToast('Repaired', null, '', { variant: 'success', description: words ?? undefined });
            again();
        } catch (err) {
            setRefusal(refusalWords(err, 'The repair did not run. Try again.'));
        } finally {
            setRepairing(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="Health check"
            consequence="What this org's records look like right now."
            busy={repairing}
            refusal={refusal}
            footer={(
                <>
                    {repairable && <ActionButton variant="ghost" onClick={() => { void repair(); }} loading={repairing}>Repair</ActionButton>}
                    <ActionButton variant="primary" onClick={onClose} disabled={repairing}>Done</ActionButton>
                </>
            )}
        >
            {left && (
                <Banner tone="warn" variant="boxed" title={left.title} className="mb-3" data-testid="health-repair-left">{left.words}</Banner>
            )}
            {failed ? (
                <div role="status" className="flex flex-wrap items-center gap-3 text-[13px] text-mute">
                    The check did not run.
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={again}>Try again</ActionButton>
                </div>
            ) : rows === null || summary === null ? (
                <ConsoleSkeleton rows={4} />
            ) : (
                <>
                    <div role="status" className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 pb-3 border-b border-line-2" data-testid="health-summary">
                        <StatusChip word={summary.word} />
                        <span className="text-[13px] leading-[1.45] text-ink-2">{summary.sentence}</span>
                        {summary.couldNotRun > 0 && (
                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={again}>Try again</ActionButton>
                        )}
                    </div>
                    <ul className="divide-y divide-line-2 -mb-2" aria-label="Checks">
                        {rows.map((r) => (
                            <li key={r.check} className="flex items-center gap-3 py-3">
                                <span className="flex-1 min-w-0 text-[13px] text-ink">{r.check}</span>
                                {r.count !== null && <span className="font-mono text-[12px] tabular-nums text-mute">{grouped(r.count)}</span>}
                                <StatusChip word={healthWord(r.status)} size="sm" />
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </Modal>
    );
}
