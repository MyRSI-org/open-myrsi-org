import React, { useMemo, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { toChipData } from '../../../../lib/memberChip';
import { ActionButton, Banner, Field, MemberChip, Modal, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * Seating a member in an office by hand (`gov:appoint_holder`), from the office record and the Overview's vacant-seat row.
 * Whoever opens it holds the act (gov:manage, and gov:admin for a seat that carries power: the caller's gate,
 * `canHandSeat`); the server decides again. What the page can know before the click is never offered: a full office opens
 * no dialog, and the list is the org's directory (MembersContext `members`: no Client by the Client ROLE ID, no departed
 * member) less whoever is already in the chair. The directory is the roster's window, so when that window may be cut (its
 * list meta saturated, or not known) the dialog says so, never a confident "nobody". What only the database knows (one seat
 * per chamber, a seat filled in between, an office that names a permission your role does not hold) comes back in the
 * server's own words, here, with the dialog left open.
 */
export interface AppointDialogProps {
    office: { id: number; name: string };
    /** Who holds a live seat in it now (left out of the list). */
    holderIds: readonly number[];
    onClose: () => void;
    /** Called once the server seated them. */
    onDone: () => void;
}

const SHOWN = 20;
const messageOf = (err: unknown): string => (err instanceof Error && err.message ? err.message : "That didn't go through. Try again.");

export default function AppointDialog({ office, holderIds, onClose, onDone }: AppointDialogProps) {
    const { rpcAction } = useData();
    const { members, usersMeta } = useMembers();
    // The roster window may not hold everyone: saturated, or not known to be complete.
    const mayBeCut = !usersMeta || usersMeta.saturated;
    const discardQuestion = useDiscardQuestion();
    const [q, setQ] = useState('');
    const [picked, setPicked] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const eligible = useMemo(() => {
        const held = new Set(holderIds);
        return members.filter((u) => !held.has(u.id));
    }, [members, holderIds]);
    const needle = q.trim().toLowerCase();
    const matched = useMemo(() => (needle === ''
        ? eligible
        : eligible.filter((u) => u.name.toLowerCase().includes(needle) || (u.rsiHandle ?? '').toLowerCase().includes(needle))), [eligible, needle]);
    const shown = matched.slice(0, SHOWN);
    const chosen = eligible.find((u) => u.id === picked) ?? null;

    const submit = async () => {
        if (!chosen || busy) return;
        setBusy(true);
        setError(null);
        try {
            await rpcAction('gov:appoint_holder', { positionId: office.id, targetUserId: chosen.id });
            onDone();
        } catch (err) {
            setError(messageOf(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={`Appoint to ${office.name}`}
            dirty={picked !== null}
            confirmDiscard={discardQuestion}
            consequence="They take the seat now. The record names you as the one who appointed them."
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" disabled={!chosen || busy} data-testid="appoint-submit">
                        {busy ? 'Appointing' : chosen ? `Appoint ${chosen.name}` : 'Appoint'}
                    </ActionButton>
                </>
            )}
            data-testid="appoint-dialog"
        >
            <div className="flex flex-col gap-3">
                {error && (
                    <Banner tone="risk" variant="boxed" icon={<i className="fa-solid fa-circle-exclamation" />} title="Not appointed" data-testid="appoint-error">
                        {error}
                    </Banner>
                )}
                <Field label="Find a member">
                    <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or handle" maxLength={80} autoComplete="off" data-testid="appoint-search" />
                </Field>
                {shown.length === 0 ? (
                    <p className="py-3 text-[13px] text-mute" data-testid="appoint-none">
                        {needle
                            ? mayBeCut ? 'Nobody listed here matches that.' : 'Nobody matches that.'
                            : mayBeCut ? 'Nobody else is listed here.' : 'There is nobody else to appoint.'}
                    </p>
                ) : (
                    <ul className="flex max-h-[min(50vh,360px)] flex-col overflow-y-auto rounded-lg border border-line" role="radiogroup" aria-label="Members">
                        {shown.map((u) => (
                            <li key={u.id} className="border-b border-line-2 last:border-b-0">
                                <label className={cx('flex cursor-pointer items-center gap-3 px-3 py-2.5 min-h-11 hover:bg-panel-2', picked === u.id && 'bg-accent-soft')}>
                                    <input type="radio" name="appoint-member" value={u.id} checked={picked === u.id} onChange={() => setPicked(u.id)} className="accent-accent" />
                                    <MemberChip userId={u.id} person={toChipData(u)} density="row" link="none" peek={false} className="min-w-0 flex-1" />
                                </label>
                            </li>
                        ))}
                    </ul>
                )}
                {matched.length > shown.length && (
                    <p className="text-[12px] text-mute">{`Showing ${shown.length} of ${matched.length}. Type more of a name to narrow it.`}</p>
                )}
                {mayBeCut && (
                    <p className="text-[12px] text-mute" data-testid="appoint-cut">This list may not include every member.</p>
                )}
            </div>
        </Modal>
    );
}
