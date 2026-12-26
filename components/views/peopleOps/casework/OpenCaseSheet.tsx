import React, { useMemo, useState } from 'react';
import { ActionButton, Field, Modal, MonoLabel, Segmented, Select, Switch, TextArea, type SegmentedOptions } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { MemberPick, type ChipMember } from '../../../shared/MemberPick';
import { useRosterWindow } from '../../../shared/useRosterWindow';
import { CLEARANCE_REVIEWED_LEVEL } from '../../../../lib/clearanceLapse';
import { OUTCOME_REASON_MAX, TRANSFER_REASON_MAX } from '../../../../lib/peopleOps';
import { answerDataOf, peopleOpsAct, wordsOf } from '../peopleOpsClient';

/**
 * Open a case (HR Redesign 1g's "+ Open a case"). The kind comes first, and only the kinds this viewer can use are
 * offered.
 *   - Conduct (`hr:open_case`): a member subject; a complainant with the withhold toggle; the tier from the org's
 *     default, or raised (never lowered: the writer refuses below the default in words); the first statement.
 *   - Vetting (`hr:open_vetting`, offered with the org's clearance levels): a member, the level under consideration (the
 *     writer judges it again), and why, the case's first entry, internal.
 *   - Transfer (`hr:propose_transfer`, offered to hr:manager with the units): a member, the unit, and why, the record's
 *     Propose a transfer.
 * The opener owns a conduct case unless it recuses them; a recused opener is refused a vetting case in words. The writer's
 * words come back as they are on a refusal.
 */
export const OPEN_CASE_STATEMENT_MAX = 4000;

export interface OpenCaseLevel { id: number; level: number; name: string }
export interface OpenCaseUnit { id: number; name: string }

export interface OpenCaseSheetProps {
    open: boolean;
    onClose: () => void;
    /** The members who may be named (the roster, the viewer and Clients already left out), searched by name or handle. */
    members: readonly ChipMember[];
    onOpened: (caseId: string) => void;
    /** Opened from a member's record, the subject is that member (still changeable). */
    initialSubjectId?: number;
    /** Vetting is offered with the org's clearance levels (hr:recruiter, as the sheet is); hidden without them. */
    levels?: readonly OpenCaseLevel[];
    /** Transfer is offered with the org's units: passed only for hr:manager; hidden without them. */
    units?: readonly OpenCaseUnit[];
}

type Kind = 'conduct' | 'vetting' | 'transfer';
type TierChoice = 'default' | 'restricted' | 'sealed';

const KIND_WORDS: Readonly<Record<Kind, { label: string; consequence: string; submit: string; refused: string }>> = Object.freeze({
    conduct: { label: 'Conduct', consequence: 'A conduct case about a member. You own it.', submit: 'Open the case', refused: "The case wasn't opened. Try again." },
    vetting: { label: 'Vetting', consequence: "A vetting case about a member's clearance. You own it.", submit: 'Open the case', refused: "The case wasn't opened. Try again." },
    transfer: { label: 'Transfer', consequence: "Each unit's lead answers, then People Ops posts or declines it. They can see it on their record.", submit: 'Propose the transfer', refused: 'The transfer was not proposed. Try again.' },
});

/** The level a member holds, where the roster carries it (null: not shown to this viewer). */
const heldOf = (m: ChipMember | undefined): number | null => {
    const level = (m as { clearanceLevel?: { level?: unknown } | null } | undefined)?.clearanceLevel?.level;
    return typeof level === 'number' ? level : null;
};
const unitOf = (m: ChipMember | undefined): number | null => {
    const id = (m as { unit?: { id?: unknown } | null } | undefined)?.unit?.id;
    return typeof id === 'number' ? id : null;
};

export default function OpenCaseSheet({ open, onClose, members, onOpened, initialSubjectId, levels = [], units = [] }: OpenCaseSheetProps) {
    const discardQuestion = useDiscardQuestion();
    const initial = initialSubjectId !== undefined ? String(initialSubjectId) : '';
    const kinds = useMemo<Kind[]>(() => ['conduct', ...(levels.length > 0 ? ['vetting' as const] : []), ...(units.length > 0 ? ['transfer' as const] : [])], [levels, units]);
    const [kind, setKind] = useState<Kind>('conduct');
    const [subject, setSubject] = useState(initial);
    const [complainant, setComplainant] = useState('');
    const [withhold, setWithhold] = useState(false);
    const [tier, setTier] = useState<TierChoice>('default');
    const [statement, setStatement] = useState('');
    const [target, setTarget] = useState('');
    const [why, setWhy] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const sorted = useMemo(() => [...members].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')), [members]);
    const roster = useRosterWindow(members.length);
    const subjectId = subject === '' ? null : Number(subject);
    const picked = subjectId === null ? undefined : members.find((m) => m.id === subjectId);
    const words = KIND_WORDS[kind];

    // Every level when theirs is not shown here.
    const levelChoices = useMemo(() => {
        const held = heldOf(picked);
        const renews = (level: number) => held !== null && level === held && held >= CLEARANCE_REVIEWED_LEVEL;
        return [...levels].filter((c) => held === null || c.level > held || renews(c.level)).sort((a, b) => a.level - b.level)
            .map((c) => ({ id: c.id, label: `L${c.level} ${c.name}${renews(c.level) ? ' (renewal)' : ''}` }));
    }, [levels, picked]);
    const unitChoices = useMemo(() => {
        const current = unitOf(picked);
        return [...units].filter((u) => u.id !== current).sort((a, b) => a.name.localeCompare(b.name));
    }, [units, picked]);

    const ready = !busy && subject !== '' && (kind === 'conduct' ? statement.trim().length > 0 : target !== '' && why.trim().length > 0);
    const dirty = subject !== initial || complainant !== '' || statement.trim() !== '' || tier !== 'default' || target !== '' || why.trim() !== '';

    const reset = () => {
        setKind('conduct'); setSubject(initial); setComplainant(''); setWithhold(false); setTier('default'); setStatement('');
        setTarget(''); setWhy(''); setRefusal(null);
    };
    const close = () => { reset(); onClose(); };
    const chooseKind = (next: Kind) => { setKind(next); setTarget(''); setWhy(''); setRefusal(null); };
    const pickSubject = (id: number) => {
        setSubject(String(id));
        if (String(id) === complainant) setComplainant('');
        // A level or unit chosen for someone else may not be theirs to choose.
        setTarget('');
    };

    const send = (): Promise<unknown> => {
        if (kind === 'vetting') return peopleOpsAct('hr:open_vetting', { subjectUserId: Number(subject), levelId: Number(target), reason: why.trim() });
        if (kind === 'transfer') return peopleOpsAct('hr:propose_transfer', { memberId: Number(subject), toUnitId: Number(target), reason: why.trim() });
        return peopleOpsAct('hr:open_case', {
            kind: 'conduct',
            subjectUserId: Number(subject),
            ...(complainant ? { complainantUserId: Number(complainant), complainantWithheld: withhold } : {}),
            ...(tier !== 'default' ? { tier } : {}),
            statement: statement.trim(),
        });
    };
    const submit = async () => {
        if (!ready) return;
        setBusy(true);
        setRefusal(null);
        try {
            // Each opener answers { caseId } inside the dispatcher's envelope.
            const opened = answerDataOf(await send()) as { caseId?: unknown } | undefined;
            const caseId = typeof opened?.caseId === 'string' ? opened.caseId : '';
            reset();
            onOpened(caseId);
        } catch (err) {
            setRefusal(wordsOf(err, words.refused));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={close}
            title="Open a case"
            consequence={words.consequence}
            size="standard"
            dirty={dirty && !busy}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void submit(); }}
            data-testid="people-open-case"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready} data-testid="people-open-case-submit">{words.submit}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                {/* Two or three kinds here: one is said, not chosen. */}
                {kinds.length > 1 ? (
                    <div className="flex flex-col gap-1.5" data-testid="people-open-case-kind">
                        <MonoLabel size="md" tone="faint" tracking="narrow" className="block">Kind</MonoLabel>
                        <Segmented label="Kind" options={kinds.map((k) => ({ value: k, label: KIND_WORDS[k].label })) as unknown as SegmentedOptions} value={kind} onChange={(v) => chooseKind(v as Kind)} />
                    </div>
                ) : (
                    <Field label="Kind" control={false}>
                        <p className="text-[13px] font-semibold text-ink" data-open-case-kind="">Conduct</p>
                    </Field>
                )}
                {/* The sheet stays mounted while shut (the kit dialog): its member rows are drawn only while it is open. */}
                {open && (
                    <MemberPick
                        label={kind === 'conduct' ? 'Subject' : 'Member'} required name="open-case-subject" testId="people-open-case-subject"
                        members={sorted} mayBeCut={roster.mayBeCut} unread={roster.unread} exclude={[]} value={subjectId}
                        onPick={pickSubject}
                    />
                )}
                {kind === 'conduct' && (
                    <>
                        {open && (
                            <MemberPick
                                label="Complainant" hint="Leave it as nobody when the org raises it itself." name="open-case-complainant" testId="people-open-case-complainant"
                                members={sorted} mayBeCut={roster.mayBeCut} unread={roster.unread} exclude={subjectId === null ? [] : [subjectId]}
                                value={complainant === '' ? null : Number(complainant)} onPick={(id) => setComplainant(String(id))}
                                nobody={{ label: 'Nobody', onPick: () => setComplainant('') }}
                            />
                        )}
                        {complainant !== '' && (
                            <Switch
                                label="Withhold their name from the subject"
                                checked={withhold}
                                onChange={setWithhold}
                                consequence={withhold ? 'The subject never sees who complained.' : 'The subject sees who complained when they are asked to respond.'}
                            />
                        )}
                        <div className="flex flex-col gap-1.5">
                            <span className="block font-mono font-medium text-[10.5px] tracking-[0.14em] uppercase text-faint" id="open-case-tier">Tier</span>
                            <Segmented
                                label="Tier"
                                options={[{ value: 'default', label: "Org's default" }, { value: 'restricted', label: 'Restricted' }, { value: 'sealed', label: 'Sealed' }]}
                                value={tier}
                                onChange={(v) => setTier(v as TierChoice)}
                            />
                            <p className="text-[12px] text-mute">A tier only rises once the case is open.</p>
                        </div>
                        <Field label="First statement" required aside={`${statement.length.toLocaleString('en-GB')} / ${OPEN_CASE_STATEMENT_MAX.toLocaleString('en-GB')}`}>
                            <TextArea rows={5} value={statement} maxLength={OPEN_CASE_STATEMENT_MAX} onChange={(e) => setStatement(e.target.value)} data-capture="classified" data-testid="people-open-case-statement" />
                        </Field>
                    </>
                )}
                {kind === 'vetting' && (
                    <>
                        <Field label="Level under consideration" required>
                            <Select value={target} onChange={(e) => setTarget(e.target.value)} data-capture="classified" data-testid="people-open-case-level">
                                <option value="">{levelChoices.length > 0 ? 'Choose a level' : 'No level above theirs'}</option>
                                {levelChoices.map((c) => <option key={c.id} value={String(c.id)}>{c.label}</option>)}
                            </Select>
                        </Field>
                        <Field label="Why" required hint="The case's first entry. Internal: they don't see it." aside={`${why.length.toLocaleString('en-GB')} / ${OUTCOME_REASON_MAX.toLocaleString('en-GB')}`}>
                            <TextArea rows={3} value={why} maxLength={OUTCOME_REASON_MAX} onChange={(e) => setWhy(e.target.value)} data-capture="classified" data-testid="people-open-case-why" />
                        </Field>
                    </>
                )}
                {kind === 'transfer' && (
                    <>
                        <Field label="To" required>
                            <Select value={target} onChange={(e) => setTarget(e.target.value)} data-testid="people-open-case-unit">
                                <option value="">Choose a unit</option>
                                {unitChoices.map((u) => <option key={u.id} value={String(u.id)}>{u.name}</option>)}
                            </Select>
                        </Field>
                        <Field label="Why" required hint="Both units' leads read it." aside={`${why.length.toLocaleString('en-GB')} / ${TRANSFER_REASON_MAX.toLocaleString('en-GB')}`}>
                            <TextArea rows={3} value={why} maxLength={TRANSFER_REASON_MAX} onChange={(e) => setWhy(e.target.value)} data-capture="classified" data-testid="people-open-case-why" />
                        </Field>
                    </>
                )}
                {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="people-open-case-refusal">{refusal}</p>}
            </div>
        </Modal>
    );
}
