import React, { useEffect, useRef, useState } from 'react';
import apiService from '../../services/apiService';
import BulkActionShell from '../shared/BulkActionShell';
import BulkProgressDisplay from '../shared/BulkProgressDisplay';
import { Field, Select, refusalWords } from '../shared/ui';
import { stoppedRunWords, useBulkProgress } from '../../hooks/useBulkProgress';
import { useBulkActionFlow } from '../../hooks/useBulkActionFlow';
import type { User } from '../../types';

interface Props {
    selectedUsers: User[];
    /** The member sets (never the Client set: that is Demote to client), as the roster's Permission set filter lists them. */
    sets: ReadonlyArray<{ id: number; name: string }>;
    onClose: () => void;
}

/** Members per send: the roster's bulk acts send 25 a call (the server takes at most 100). */
export const SET_ROLE_BATCH = 25;
/** Members per check: the server's most a call, since a check writes nothing. */
export const SET_ROLE_CHECK_BATCH = 100;

/**
 * The roster's Change permission set: one member set for every selected member, through admin:bulk_set_role, 25 a send. The
 * server refuses a whole send before writing (the Client set, a client selected, a member at or above the viewer, a set above
 * them), so every send is checked first (check: true, nothing written): a refusal is said inside the dialog with nothing
 * moved and the form kept to change. A send refused or failed after others went through (a change meanwhile) says what was
 * moved and how many were not sent. The finished run says "Moved N of M": a member already on the set, or moved meanwhile, is
 * not moved.
 */
const BulkSetRoleModal: React.FC<Props> = ({ selectedUsers, sets, onClose }) => {
    const [roleId, setRoleId] = useState('');
    const [refusal, setRefusal] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);
    const setRef = useRef<HTMLSelectElement>(null);
    const bulk = useBulkProgress<number>({ chunkSize: SET_ROLE_BATCH });

    useBulkActionFlow({
        state: bulk.state,
        aggregate: bulk.aggregate,
        total: bulk.total,
        onClose,
        summary: (a, total) => `Moved ${a.updated} of ${total}`,
        processed: bulk.processed,
    });

    const chosen = sets.find((s) => String(s.id) === roleId) ?? null;
    const holding = chosen ? selectedUsers.filter((u) => u.roleId === chosen.id).length : 0;

    const onConfirm = async () => {
        if (!chosen) return;
        setRefusal(null);
        const ids = selectedUsers.map((u) => u.id);
        // Every send judged before the first write: a member any send would refuse moves nobody.
        setChecking(true);
        try {
            for (let i = 0; i < ids.length; i += SET_ROLE_CHECK_BATCH) {
                await apiService.rpc('admin:bulk_set_role', { targetUserIds: ids.slice(i, i + SET_ROLE_CHECK_BATCH), roleId: chosen.id, check: true });
            }
        } catch (e) {
            setRefusal(refusalWords(e, 'Not moved. Try again.'));
            setChecking(false);
            return;
        }
        setChecking(false);
        let sent = 0;
        void bulk.run(ids, async (chunk) => {
            try {
                const res = await apiService.rpc('admin:bulk_set_role', { targetUserIds: chunk, roleId: chosen.id });
                sent += chunk.length;
                const out = (res?.data ?? res) as { updated?: number; total?: number } | undefined;
                const updated = typeof out?.updated === 'number' ? out.updated : 0;
                const total = typeof out?.total === 'number' ? out.total : chunk.length;
                return { updated, skipped: Math.max(0, total - updated) };
            } catch (e) {
                // After a send went through, the fallback must not say nothing moved: the status line says what did.
                setRefusal(refusalWords(e, sent === 0 ? 'Not moved. Try again.' : 'The next batch did not go through.'));
                throw e;
            }
        });
    };

    const isRunning = bulk.state === 'running';
    // A refusal of the first send wrote nothing: the form stays to change and send again.
    const refusedFirst = bulk.state === 'error' && bulk.processed === 0;
    const isFinished = (bulk.state === 'done' || bulk.state === 'cancelled' || bulk.state === 'error') && !refusedFirst;
    const formShown = !isRunning && !isFinished;
    // A refusal that keeps the form puts the keyboard back on its field (the footer was busy or gone while it ran).
    useEffect(() => {
        if (refusal && formShown && !checking) setRef.current?.focus();
    }, [refusal, formShown, checking]);

    return (
        <BulkActionShell
            title="Change permission set"
            subtitle="What they can do changes at once. Rank, unit and records stay."
            selectedUsers={selectedUsers}
            onClose={onClose}
            onConfirm={() => { void onConfirm(); }}
            confirmLabel={chosen ? `Move ${selectedUsers.length} to ${chosen.name}` : 'Move'}
            confirmDisabled={!chosen}
            busy={isRunning || checking}
            hideFooter={isRunning || isFinished}
            refusal={refusal}
        >
            {formShown && (
                <Field
                    label="Permission set"
                    hint={holding > 0 ? `${holding === 1 ? '1 already holds' : `${holding} already hold`} ${chosen?.name}.` : undefined}
                >
                    <Select ref={setRef} value={roleId} disabled={checking} onChange={(e) => { setRoleId(e.target.value); setRefusal(null); }}>
                        <option value="" disabled>Choose a set</option>
                        {sets.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
                    </Select>
                </Field>
            )}
            {(isRunning || isFinished) && (
                <BulkProgressDisplay
                    state={bulk.state}
                    processed={bulk.processed}
                    total={bulk.total}
                    aggregate={bulk.aggregate}
                    onCancel={bulk.cancel}
                    batch={SET_ROLE_BATCH}
                    stopped={bulk.state === 'error' ? stoppedRunWords('Moved', bulk.aggregate.updated, bulk.processed, bulk.total) : undefined}
                />
            )}
        </BulkActionShell>
    );
};

export default BulkSetRoleModal;
