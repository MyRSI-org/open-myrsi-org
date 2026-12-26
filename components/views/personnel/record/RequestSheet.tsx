import React, { useMemo, useState } from 'react';
import { ActionButton, Field, MonoLabel, Select, TextArea } from '../../../shared/ui';
import { useAuth } from '../../../../contexts/AuthContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { OUTCOME_REASON_MAX, TRANSFER_REASON_MAX } from '../../../../lib/peopleOps';
import { CLEARANCE_REVIEWED_LEVEL } from '../../../../lib/clearanceLapse';
import { peopleOpsAct, wordsOf } from '../../peopleOps/peopleOpsClient';

/**
 * 1c's request sheet, docked beside your requests ("one flow for all three"); it takes what varies (the unit, or the
 * level) and why, and nothing else, and files the v16 request in ONE server write; `hr:request_transfer` (your unit is
 * read live by the server; the gaining and losing leads read the why) or `hr:request_clearance` (a self-filed vetting
 * case). A refusal comes back in the writer's words and the sheet stays.
 */
export type RequestSheetKind = 'transfer' | 'clearance';

interface RequestSheetProps {
    kind: RequestSheetKind;
    onClose: () => void;
    onFiled: () => void;
}

const WORDS: Readonly<Record<RequestSheetKind, { head: string; to: string; choose: string; why: string; note: string; max: number }>> = Object.freeze({
    transfer: {
        head: 'Request a transfer', to: 'To', choose: 'Choose a unit', why: 'Why (seen by both unit leads)',
        note: 'Your unit lead sees this first. You can withdraw at any stage.', max: TRANSFER_REASON_MAX,
    },
    clearance: {
        head: 'Request clearance', to: 'Level', choose: 'Choose a level', why: 'Why (seen by People Ops)',
        note: 'People Ops vets it. You may be asked for a statement.', max: OUTCOME_REASON_MAX,
    },
});

/** A member with no unit: no losing stage, so the lead of the unit they pick answers first and is the one lead who reads why. */
const NO_UNIT_TRANSFER = Object.freeze({
    ...WORDS.transfer,
    why: "Why (seen by that unit's lead)",
    note: 'The lead of the unit you pick sees this first. You can withdraw at any stage.',
});

export default function RequestSheet({ kind, onClose, onFiled }: RequestSheetProps) {
    const { currentUser } = useAuth();
    const { units, securityClearances } = useMembers();
    const [target, setTarget] = useState('');
    const [why, setWhy] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const w = kind === 'transfer' && typeof currentUser?.unit?.id !== 'number' ? NO_UNIT_TRANSFER : WORDS[kind];

    const options = useMemo(() => {
        if (kind === 'transfer') {
            const mine = currentUser?.unit?.id ?? null;
            return [...(units ?? [])].filter((u) => u.id !== mine).sort((a, b) => a.name.localeCompare(b.name)).map((u) => ({ id: u.id, label: u.name }));
        }
        const held = currentUser?.clearanceLevel?.level ?? 0;
        const renews = (level: number) => level === held && held >= CLEARANCE_REVIEWED_LEVEL;
        return [...(securityClearances ?? [])].filter((c) => c.level > held || renews(c.level)).sort((a, b) => a.level - b.level)
            .map((c) => ({ id: c.id, label: `L${c.level} ${c.name}${renews(c.level) ? ' (renewal)' : ''}` }));
    }, [kind, currentUser, units, securityClearances]);

    const ready = target !== '' && why.trim().length > 0 && !busy;
    const submit = async () => {
        if (!ready) return;
        setBusy(true);
        setRefusal(null);
        try {
            if (kind === 'transfer') await peopleOpsAct('hr:request_transfer', { targetUnitId: Number(target), reason: why.trim() });
            else await peopleOpsAct('hr:request_clearance', { levelId: Number(target), reason: why.trim() });
            onFiled();
        } catch (err) {
            setRefusal(wordsOf(err, 'Your request was not sent. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <form
            className="flex flex-col rounded-[13px] border border-line bg-panel min-w-0"
            aria-label={w.head}
            data-testid="request-sheet"
            data-request-sheet={kind}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
        >
            <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="border-b border-line-2 px-4 py-3">{w.head}</MonoLabel>
            <div className="flex flex-col gap-3 px-4 py-3.5">
                <Field label={w.to} required>
                    <Select value={target} onChange={(e) => setTarget(e.target.value)} data-testid="request-sheet-target">
                        <option value="">{w.choose}</option>
                        {options.map((o) => <option key={o.id} value={String(o.id)}>{o.label}</option>)}
                    </Select>
                </Field>
                <Field label={w.why} required aside={`${why.length} / ${w.max}`}>
                    <TextArea rows={3} value={why} maxLength={w.max} onChange={(e) => setWhy(e.target.value)} data-testid="request-sheet-why" />
                </Field>
                <p className="flex items-start gap-2 border-t border-line-2 pt-3 text-[12px] text-mute">
                    <i className="fa-solid fa-circle-info mt-0.5 text-[11px]" aria-hidden="true" />{w.note}
                </p>
                {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="request-sheet-refusal">{refusal}</p>}
                <div className="flex flex-wrap justify-end gap-2">
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="sm" type="submit" className="max-md:min-h-11" loading={busy} disabled={!ready} data-testid="request-sheet-submit">Submit request</ActionButton>
                </div>
            </div>
        </form>
    );
}
