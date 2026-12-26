import React, { useEffect, useRef, useState } from 'react';
import { useMembers } from '../../contexts/MembersContext';
import apiService from '../../services/apiService';
import BulkActionShell from '../shared/BulkActionShell';
import BulkProgressDisplay from '../shared/BulkProgressDisplay';
import { Field, MonoLabel, Segmented, Select, TextInput, refusalWords } from '../shared/ui';
import { stoppedRunWords, useBulkProgress } from '../../hooks/useBulkProgress';
import { useBulkActionFlow } from '../../hooks/useBulkActionFlow';
import type { User } from '../../types';

interface Props {
    selectedUsers: User[];
    onClose: () => void;
}

/** Members per send: the server takes at most MAX_IMPORT_BATCH_SIZE (100) a call (api/actions/admin.ts). */
export const CLEARANCE_BATCH = 100;
/** The reason's length, as the record's Clearance block and the server's vettingReasonOf (OUTCOME_REASON_MAX). */
const REASON_MAX = 500;

type LevelChoice = 'leave' | 'none' | `${number}`;
type MarkerMode = 'add' | 'replace';

/**
 * The roster's Set clearance (admin:user:manage_clearance; owner concern 5): one level and one marker change for every
 * selected member, through admin:bulk_update_user_clearances, 100 a send. The level is left alone, removed, or one the
 * record's Clearance block offers; a grant files a vetting case per member on the server, and the held level with a reason
 * renews it. The markers are added to each member's or replace them. The server's whole-batch refusals are judged for
 * every send first (check: true, nothing written), so one is said inside the dialog before anything is written; the
 * finished run says "Updated N of M", since the server skips the granter's own row and any member whose write fails.
 */
const BulkSetClearanceModal: React.FC<Props> = ({ selectedUsers, onClose }) => {
    const { securityClearances, limitingMarkers } = useMembers();
    const [level, setLevel] = useState<LevelChoice>('leave');
    const [picked, setPicked] = useState<Set<number>>(() => new Set());
    const [mode, setMode] = useState<MarkerMode>('add');
    const [reason, setReason] = useState('');
    const [refusal, setRefusal] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);
    const levelRef = useRef<HTMLSelectElement>(null);
    const bulk = useBulkProgress<number>({ chunkSize: CLEARANCE_BATCH });

    useBulkActionFlow({
        state: bulk.state,
        aggregate: bulk.aggregate,
        total: bulk.total,
        onClose,
        summary: (a, total) => `Updated ${a.updated} of ${total}`,
        processed: bulk.processed,
    });

    const granting = level !== 'leave' && level !== 'none';
    const levelId = granting ? Number(level) : null;
    const why = reason.trim();
    // Who already reads the chosen level: without a reason theirs is left as it is (a reason renews it).
    const holding = levelId === null ? 0 : selectedUsers.filter((u) => u.clearanceLevel?.id === levelId).length;
    const changes = level !== 'leave' || picked.size > 0 || mode === 'replace';

    const toggle = (id: number) => setPicked((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const onConfirm = async () => {
        if (!changes) return;
        setRefusal(null);
        const payload = {
            markerIds: [...picked],
            markerMode: mode,
            // Leave sends no level at all (the server leaves each member's alone); No clearance sends null.
            ...(level === 'leave' ? {} : { levelId }),
            ...(granting && why ? { reason: why } : {}),
        };
        const ids = selectedUsers.map((u) => u.id);
        // Every send judged before the first write; a member any send would refuse updates nobody.
        setChecking(true);
        try {
            for (let i = 0; i < ids.length; i += CLEARANCE_BATCH) {
                await apiService.rpc('admin:bulk_update_user_clearances', { targetUserIds: ids.slice(i, i + CLEARANCE_BATCH), ...payload, check: true });
            }
        } catch (e) {
            setRefusal(refusalWords(e, 'Not saved. Try again.'));
            setChecking(false);
            return;
        }
        setChecking(false);
        let sent = 0;
        void bulk.run(ids, async (chunk) => {
            try {
                const res = await apiService.rpc('admin:bulk_update_user_clearances', { targetUserIds: chunk, ...payload });
                sent += chunk.length;
                const out = (res?.data ?? res) as { updated?: number; total?: number } | undefined;
                const updated = typeof out?.updated === 'number' ? out.updated : 0;
                const total = typeof out?.total === 'number' ? out.total : chunk.length;
                return { updated, skipped: Math.max(0, total - updated) };
            } catch (e) {
                // After a send went through, the fallback must not say nothing was saved: the status line says what was.
                setRefusal(refusalWords(e, sent === 0 ? 'Not saved. Try again.' : 'The next batch did not go through.'));
                throw e;
            }
        });
    };

    const isRunning = bulk.state === 'running';
    // A refusal before any member was written (the server refuses the whole send first) leaves the form to change and send
    // again; one after a send went through shows what was done and how many were not sent.
    const refusedFirst = bulk.state === 'error' && bulk.processed === 0;
    const isFinished = (bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error') && !refusedFirst;
    const formShown = !isRunning && !isFinished;
    // The form back after a refusal: the keyboard goes to its first field (the footer was gone while the send ran).
    useEffect(() => {
        if (refusal && formShown && !checking) levelRef.current?.focus();
    }, [refusal, formShown, checking]);
    const levels = [...securityClearances].sort((a, b) => a.level - b.level);

    return (
        <BulkActionShell
            title="Set clearance"
            subtitle="Each grant files a vetting case on the member's record."
            selectedUsers={selectedUsers}
            onClose={onClose}
            onConfirm={() => { void onConfirm(); }}
            confirmLabel="Apply"
            confirmDisabled={!changes}
            busy={isRunning || checking}
            hideFooter={isRunning || isFinished}
            refusal={refusal}
        >
            {formShown && (
                <>
                    <Field label="Level">
                        <Select ref={levelRef} value={level} onChange={(e) => { setLevel(e.target.value as LevelChoice); setRefusal(null); }}>
                            <option value="leave">Leave unchanged</option>
                            <option value="none">No clearance</option>
                            {levels.map((c) => <option key={c.id} value={String(c.id)}>{`L${c.level} · ${c.name}`}</option>)}
                        </Select>
                    </Field>
                    {granting && (
                        <Field
                            label="Reason"
                            hint={holding > 0 ? `${holding === 1 ? '1 already holds' : `${holding} already hold`} this level. A reason renews it.` : undefined}
                        >
                            <TextInput value={reason} maxLength={REASON_MAX} onChange={(e) => setReason(e.target.value)} />
                        </Field>
                    )}
                    {limitingMarkers.length > 0 && (
                        <fieldset className="min-w-0 flex flex-col gap-2">
                            <legend className="mb-1.5"><MonoLabel size="xs" tone="dim">Limiting markers</MonoLabel></legend>
                            <Segmented
                                label="How the markers apply"
                                size="sm"
                                value={mode}
                                onChange={(v) => { setMode(v as MarkerMode); setRefusal(null); }}
                                options={[{ value: 'add', label: 'Add to theirs' }, { value: 'replace', label: 'Replace theirs' }]}
                                className="self-start"
                            />
                            <div className="flex flex-wrap gap-1.5">
                                {limitingMarkers.map((m) => {
                                    const on = picked.has(m.id);
                                    return (
                                        <button
                                            key={m.id}
                                            type="button"
                                            aria-pressed={on}
                                            title={m.description || m.name}
                                            onClick={() => { toggle(m.id); setRefusal(null); }}
                                            className={`min-h-8 rounded-md border px-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:min-h-11 ${on ? 'border-warn/40 bg-warn/10' : 'border-line bg-well'}`}
                                        >
                                            <MonoLabel size="xs" tone={on ? 'warn' : 'mute'}>{m.code}</MonoLabel>
                                        </button>
                                    );
                                })}
                            </div>
                            {mode === 'replace' && picked.size === 0 && (
                                <p className="text-[12px] text-warn" data-testid="bulk-clearance-clears">Clears their limiting markers.</p>
                            )}
                        </fieldset>
                    )}
                </>
            )}
            {(isRunning || isFinished) && (
                <BulkProgressDisplay
                    state={bulk.state}
                    processed={bulk.processed}
                    total={bulk.total}
                    aggregate={bulk.aggregate}
                    onCancel={bulk.cancel}
                    batch={CLEARANCE_BATCH}
                    stopped={bulk.state === 'error' ? stoppedRunWords('Updated', bulk.aggregate.updated, bulk.processed, bulk.total) : undefined}
                />
            )}
        </BulkActionShell>
    );
};

export default BulkSetClearanceModal;
