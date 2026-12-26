import React, { useMemo, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import type { QmIssuance, QmUserRef } from '../../../types';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, Field, MemberChip, Modal, Segmented, Select, TextArea, TextInput, refusalWords } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

type ReturnOutcome = 'returned_on_time' | 'returned_late' | 'returned_damaged';

interface Props {
    /** The member every line is on issue to; null when the lines are several members' (On issue's Return selected): each line names its own. */
    member: QmUserRef | null;
    /** Active issuances to offer for return (callers should pre-filter to status === 'active'). */
    issuances: QmIssuance[];
    onClose: () => void;
    onSubmitted: () => void;
}

interface Line {
    issuanceId: number;
    selected: boolean;
    returnedQty: string;
    outcome: ReturnOutcome;
}

const OUTCOMES = [
    { value: 'returned_on_time', label: 'On time' },
    { value: 'returned_late', label: 'Late' },
    { value: 'returned_damaged', label: 'Damaged' },
] as const;

export default function ReturnManyModal({ member, issuances, onClose, onSubmitted }: Props) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();

    const [defaultOutcome, setDefaultOutcome] = useState<ReturnOutcome>('returned_on_time');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    // Initial state: all active issuances selected, full qty, outcome defaulted per-line.
    const [lines, setLines] = useState<Line[]>(() =>
        issuances.map(iss => ({
            issuanceId: iss.id,
            selected: true,
            returnedQty: String(iss.quantity),
            outcome: iss.isOverdue ? 'returned_late' : 'returned_on_time',
        })),
    );

    const byId = useMemo(() => {
        const m = new Map<number, QmIssuance>();
        for (const iss of issuances) m.set(iss.id, iss);
        return m;
    }, [issuances]);

    const selectedCount = lines.filter(l => l.selected).length;
    // Every chosen line in range, not just one: the server refuses the whole batch over a single bad line.
    const chosen = lines.filter(l => l.selected);
    const valid = chosen.length > 0 && chosen.every(l => {
        const iss = byId.get(l.issuanceId);
        const qty = Math.trunc(Number(l.returnedQty));
        return !!iss && Number.isFinite(qty) && qty >= 0 && qty <= iss.quantity;
    });

    const setLine = (idx: number, patch: Partial<Line>) => {
        setLines(prev => prev.map((l, i) => i === idx ? { ...l, ...patch } : l));
    };
    const selectAll = (on: boolean) => setLines(prev => prev.map(l => ({ ...l, selected: on })));
    const applyOutcomeToSelected = (outcome: ReturnOutcome) => {
        setDefaultOutcome(outcome);
        setLines(prev => prev.map(l => l.selected ? { ...l, outcome } : l));
    };

    const submit = async () => {
        if (!valid || submitting) return;
        setSubmitting(true);
        setRefusal(null);

        const notesClean = notes.trim() || undefined;
        const toSubmit = lines.filter(l => l.selected);
        const payload = toSubmit.map(l => ({
            issuanceId: l.issuanceId,
            returnedQuantity: Math.trunc(Number(l.returnedQty)),
            outcome: l.outcome,
        }));

        try {
            const res = await rpcAction('qm:return_bulk', {
                lines: payload,
                notes: notesClean,
            });
            const closed = Number(res?.closed ?? payload.length);
            addToast(
                `Closed ${closed} ${closed === 1 ? 'issuance' : 'issuances'}`,
                <i className="fa-solid fa-check" />,
                'bg-ok/10 text-ok border-ok/50',
            );
            onSubmitted();
        } catch (err: any) {
            setRefusal(`No issuances closed. ${refusalWords(err, 'The batch was rolled back.')}`);
            setSubmitting(false);
        }
    };

    const allSelected = lines.every(l => l.selected);
    const someSelected = lines.some(l => l.selected);

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = notes.trim() !== '';

    return (
        <Modal
            open
            onClose={onClose}
            busy={submitting}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            size="wide"
            eyebrow={`${issuances.length} active ${issuances.length === 1 ? 'issuance' : 'issuances'}`}
            title={member ? `Return from ${member.name}` : `Return ${issuances.length} ${issuances.length === 1 ? 'line' : 'lines'}`}
            footer={(
                <>
                    <p className="mr-auto self-center font-mono text-[11px] uppercase tracking-[0.12em] text-mute" aria-live="polite">
                        {selectedCount} of {lines.length} selected
                    </p>
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void submit(); }} loading={submitting} disabled={!someSelected || !valid || submitting}>
                        {selectedCount > 1 ? `Close ${selectedCount}` : 'Close issuance'}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Outcome for the selected lines" control={false}>
                    <Segmented
                        label="Outcome for the selected lines"
                        options={OUTCOMES}
                        value={defaultOutcome}
                        onChange={(v) => applyOutcomeToSelected(v as ReturnOutcome)}
                    />
                </Field>

                <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-[12.5px] text-ink-2">
                    <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={(e) => selectAll(e.target.checked)}
                        className="size-4 accent-accent"
                    />
                    {allSelected ? 'Deselect all' : 'Select all'}
                </label>

                <ul className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Issuances">
                    {lines.map((line, idx) => {
                        const iss = byId.get(line.issuanceId);
                        if (!iss) return null;
                        const name = iss.inventory?.catalog?.name || iss.inventory?.customName || `Item #${iss.inventoryId}`;
                        const qty = Math.trunc(Number(line.returnedQty));
                        const invalid = line.selected && (!Number.isFinite(qty) || qty < 0 || qty > iss.quantity);
                        const partial = line.selected && !invalid && qty < iss.quantity;
                        return (
                            <li key={iss.id} className={cx('border-b border-line-2 px-3 py-2 last:border-b-0', !line.selected && 'opacity-60', invalid && 'bg-risk/5')}>
                                <div className="flex flex-wrap items-center gap-2">
                                    <input
                                        type="checkbox"
                                        checked={line.selected}
                                        onChange={(e) => setLine(idx, { selected: e.target.checked })}
                                        className="size-4 shrink-0 accent-accent"
                                        aria-label={`Return ${name}`}
                                    />
                                    <div className="min-w-0 flex-1">
                                        <div className="truncate text-[13px] font-semibold text-ink">
                                            {iss.quantity}× {name}
                                            {iss.isOverdue && <span className="ml-2 font-mono text-[10px] uppercase tracking-[0.12em] text-risk">Overdue</span>}
                                        </div>
                                        {!member && (
                                            <MemberChip userId={iss.issuedToUserId} person={{ id: iss.issuedToUserId, name: iss.issuedTo?.name ?? 'A member' }} density="inline" link="none" className="text-[12.5px]" />
                                        )}
                                        <div className="truncate font-mono text-[11px] text-mute">
                                            {iss.inventory?.catalog?.category || 'custom'}
                                            {iss.notes && ` · ${iss.notes}`}
                                        </div>
                                    </div>
                                    <TextInput
                                        type="number"
                                        inputMode="numeric"
                                        min={0}
                                        max={iss.quantity}
                                        disabled={!line.selected}
                                        value={line.returnedQty}
                                        onChange={(e) => setLine(idx, { returnedQty: e.target.value })}
                                        className="w-20 py-1.5 text-right font-mono"
                                        aria-label={`Returned quantity of ${name}`}
                                        aria-invalid={invalid || undefined}
                                    />
                                    <Select
                                        value={line.outcome}
                                        disabled={!line.selected}
                                        onChange={(e) => setLine(idx, { outcome: e.target.value as ReturnOutcome })}
                                        className="w-auto py-1.5"
                                        aria-label={`Outcome for ${name}`}
                                    >
                                        {OUTCOMES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                                    </Select>
                                </div>
                                {invalid && <p className="ml-6 mt-1 font-mono text-[11px] text-risk">Between 0 and {iss.quantity}.</p>}
                                {partial && (
                                    <p className="ml-6 mt-1 font-mono text-[11px] text-warn">
                                        Partial: {iss.quantity - qty} of {iss.quantity} not returned
                                    </p>
                                )}
                            </li>
                        );
                    })}
                </ul>

                <Field label="Notes">
                    <TextArea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        rows={2}
                        maxLength={400}
                        placeholder="Applied to each returned line"
                        className="resize-none"
                    />
                </Field>
            </div>
        </Modal>
    );
}
