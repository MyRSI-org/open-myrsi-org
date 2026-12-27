import React, { useMemo, useState } from 'react';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import type { User } from '../../../../../types';
import { useMembers } from '../../../../../contexts/MembersContext';
import MemberPickEmpty from '../../../../shared/MemberPickEmpty';
import { rosterUnread } from '../../../../shared/rosterUnread';
import { ActionButton, MemberChip, Modal, TextInput } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { useMounted } from './useStillHere';
import { grouped, plural, refusalWords } from './structureModel';

/**
 * 2b's "Move members here": pick members from the roster and post them to this unit — the roster's own bulk move
 * (`admin:bulk_assign_unit`, admin:user:update; the page draws the button only for its holders). Each moved member's
 * record shows the move and they are told (lib/db/users.ts recordBulkMoves). Sent 100 at a time (the action's cap).
 */
const CHUNK = 100;

export default function MoveMembersDialog({ unitId, unitName, members, onClose, onMove }: {
    unitId: number;
    unitName: string;
    /** Directory members (Clients and departed out). */
    members: readonly User[];
    onClose: () => void;
    /** One chunk: answers what the server moved. */
    /** `there`: this dialog is still open to say a refusal itself. */
    onMove: (ids: number[], there: () => boolean) => Promise<{ updated: number; skipped: number }>;
}) {
    const { rosterState } = useMembers();
    const noRoster = rosterUnread(rosterState, members.length);
    const mounted = useMounted();
    const [query, setQuery] = useState('');
    const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<{ updated: number; skipped: number } | null>(null);
    const discardQuestion = useDiscardQuestion();

    const candidates = useMemo(() => members
        .filter((m) => m.unit?.id !== unitId)
        .sort((a, b) => a.name.localeCompare(b.name)), [members, unitId]);
    const q = query.trim().toLowerCase();
    const listed = q ? candidates.filter((m) => m.name.toLowerCase().includes(q)) : candidates;

    const toggle = (id: number) => setPicked((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const move = async () => {
        const ids = [...picked];
        if (ids.length === 0) return;
        setBusy(true);
        setError(null);
        let updated = 0;
        let skipped = 0;
        try {
            for (let i = 0; i < ids.length; i += CHUNK) {
                const r = await onMove(ids.slice(i, i + CHUNK), mounted);
                updated += r.updated;
                skipped += r.skipped;
            }
            setResult({ updated, skipped });
        } catch (err) {
            // Some chunks may have gone: say what is known, never a confident total.
            setError(`${updated > 0 ? `${plural(updated, 'member was', 'members were')} moved before the error. ` : ''}${refusalWords(err, 'Move failed. Try again.')}`);
        } finally {
            setBusy(false);
        }
    };

    if (result) {
        return (
            <Modal open onClose={onClose} title={`Moved to ${unitName}`} size="confirm" footer={<ActionButton onClick={onClose}>Done</ActionButton>}>
                <p className="text-[13px] leading-[1.55] text-ink-2" role="status">
                    {`${plural(result.updated, 'member is', 'members are')} posted to ${unitName}.`}
                    {result.skipped > 0 ? ` ${plural(result.skipped, 'was', 'were')} not moved: already there or not on the roster.` : ''}
                </p>
            </Modal>
        );
    }

    return (
        <Modal
            open
            onClose={onClose}
            dirty={picked.size > 0 && !busy}
            confirmDiscard={discardQuestion}
            title={`Move members to ${unitName}`}
            consequence="Replaces their current unit. Recorded and notified."
            size="standard"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void move(); }} loading={busy} disabled={picked.size === 0}>
                        {picked.size === 0 ? 'Move' : `Move ${grouped(picked.size)}`}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-3" data-testid="move-members">
                {error && <p role="alert" className="rounded-lg border border-risk/30 bg-risk/7 px-3 py-2 text-[12.5px] text-risk">{error}</p>}
                <TextInput type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search members" aria-label="Search members" autoComplete="off" />
                <ul className="flex max-h-[360px] flex-col overflow-y-auto rounded-lg border border-line" aria-label="Members">
                    {noRoster ? <li className="px-3 py-3"><MemberPickEmpty testId="move-unread" /></li> : listed.length === 0 && <li className="px-3 py-4 text-[12.5px] text-mute">{q ? 'No results' : 'All members are already here'}</li>}
                    {listed.map((m) => {
                        const on = picked.has(m.id);
                        return (
                            <li key={m.id} className="border-b border-line-2 last:border-b-0">
                                <label className={cx('flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2', on ? 'bg-accent-soft' : 'hover:bg-ghost')}>
                                    <input type="checkbox" checked={on} onChange={() => toggle(m.id)} className="size-4 accent-accent" aria-label={`Move ${m.name}`} />
                                    <MemberChip userId={m.id} person={{ id: m.id, name: m.name }} density="row" link="none" meta={m.unit ? `now in ${m.unit.name}` : 'no unit'} />
                                </label>
                            </li>
                        );
                    })}
                </ul>
            </div>
        </Modal>
    );
}
