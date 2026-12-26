import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Field, Modal, MonoLabel, Segmented, Select, Switch, TextArea, TextInput, type MonoLabelTone, type SegmentedOptions } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { MemberPick, type ChipMember } from '../../../shared/MemberPick';
import { useRosterWindow } from '../../../shared/useRosterWindow';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import SanctionList from '../../../shared/ui/surface/SanctionList';
import { hrSanctionLines, shownSanctionLines } from '../../../shared/ui/surface/sanctionListMeasure';
import { CASE_TIERS, OUTCOME_REASON_MAX, OUTCOME_SHOWN_MAX, isTierRaise, type CaseTier } from '../../../../lib/peopleOps';
import { CONDUCT_SANCTION_TYPES, SUSPENDABLE_PRIVILEGES, SUSPENSION_MAX_DAYS, SUSPENSION_PRIVILEGE_WORDS } from '../../../../lib/sanctions';
import { wordsOf } from '../peopleOpsClient';
import { RECUSAL_WORDS, type AccessListView, type CaseFileView, type RecusedView } from './caseFileModel';

/**
 * The case file's dialogs. Each says what it does before the click and shows the server's words when it refuses; nothing
 * here decides anything the server does not decide again.
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;
export interface Picked { id: number; name: string }

const count = (n: number, max: number) => `${n.toLocaleString('en-GB')} / ${max.toLocaleString('en-GB')}`;
const Refusal = ({ words }: { words: string | null }) =>
    words ? <p role="alert" className="text-[12.5px] text-risk" data-testid="case-dialog-refusal">{words}</p> : null;

// ── A reason, and one act ──────────────────────────────────────────────────────────

export interface ReasonDialogProps {
    open: boolean;
    title: string;
    consequence: string;
    label: string;
    submitLabel: string;
    /** Needed, and its least length (the break glass field counts to 20). */
    required: boolean;
    min?: number;
    max: number;
    tone?: 'danger' | 'warn';
    run: (reason: string) => Promise<unknown>;
    onDone: () => void;
    onClose: () => void;
    testId: string;
}

export function ReasonDialog({ open, title, consequence, label, submitLabel, required, min = 1, max, tone, run, onDone, onClose, testId }: ReasonDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const trimmed = reason.trim();
    const short = required && trimmed.length < min;
    const submit = async () => {
        if (short || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            await run(trimmed);
            setReason('');
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "That wasn't done. Try again."));
        } finally {
            setBusy(false);
        }
    };
    const hint = min > 1 ? (trimmed.length < min ? `${min - trimmed.length} more characters needed` : 'Long enough') : undefined;
    return (
        <Modal
            open={open} onClose={onClose} title={title} consequence={consequence} size="standard" tone={tone}
            dirty={reason !== '' && !busy} confirmDiscard={discardQuestion} onSubmit={() => { void submit(); }} data-testid={testId}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant={tone === 'danger' ? 'danger' : 'primary'} type="submit" loading={busy} disabled={short} data-testid={`${testId}-submit`}>{submitLabel}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-3">
                <Field label={label} required={required} hint={hint} aside={count(reason.length, max)}>
                    <TextArea rows={4} value={reason} maxLength={max} onChange={(e) => setReason(e.target.value)} data-testid={`${testId}-reason`} />
                </Field>
                <Refusal words={refusal} />
            </div>
        </Modal>
    );
}

// ── The finding (conduct), over the kit SanctionList ───────────────────────────────

const FINDING_CHOICES = [
    { value: 'upheld', label: 'Upheld', consequence: 'Writes an entry on their conduct record. Sanctions may go with it.' },
    { value: 'upheld_no_sanction', label: 'Upheld, no sanction', consequence: 'Writes an entry on their conduct record, and nothing more.' },
    { value: 'not_upheld', label: 'Not upheld', consequence: 'Nothing is written to their record. The case closes.' },
] as const;
type FindingChoice = typeof FINDING_CHOICES[number]['value'];

const PRIVILEGES = SUSPENDABLE_PRIVILEGES.map((value) => ({ value, label: SUSPENSION_PRIVILEGE_WORDS[value] }));

export interface FindingDialogProps {
    open: boolean;
    file: CaseFileView;
    /** The stage the decider saw when the dialog opened: the finding's compare-and-set base, never a later re-read's. */
    baseStage: string;
    can: (permission: string) => boolean;
    finances: boolean;
    government: boolean;
    ranks: readonly Picked[];
    units: readonly Picked[];
    /** The subject's live seats (gov_member_seats), read when the dialog opens; null when the decider cannot read them. */
    readSeats?: () => Promise<Picked[]>;
    /** The org's treasury accounts (finance:list_accounts); null when the decider cannot read them. */
    readAccounts?: () => Promise<Picked[]>;
    act: Act;
    findingActions?: React.ReactNode;
    onDone: () => void;
    onClose: () => void;
}

interface Params { type: string; amount: string; accountId: string; privilege: string; days: string; holderId: string; toRankId: string; toUnitId: string }
const NO_PARAMS: Params = { type: 'Warning', amount: '', accountId: '', privilege: 'kit', days: '7', holderId: '', toRankId: '', toUnitId: '' };

export function FindingDialog({ open, file, baseStage, can, finances, government, ranks, units, readSeats, readAccounts, act, findingActions, onDone, onClose }: FindingDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [choice, setChoice] = useState<FindingChoice>('upheld');
    const [reason, setReason] = useState('');
    const [shown, setShown] = useState('');
    const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(['conduct']));
    const [p, setP] = useState<Params>(NO_PARAMS);
    const [seats, setSeats] = useState<Picked[] | null>(null);
    const [accounts, setAccounts] = useState<Picked[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const sanctions = choice === 'upheld' && can('hr:manager');

    // The seat and fine lines need a read the decider may not have: each is read when the dialog opens, and a line whose
    // read is not theirs (or found nothing) is not drawn.
    useEffect(() => {
        if (!open || !sanctions) return undefined;
        let live = true;
        if (readSeats && government) readSeats().then((s) => { if (live) setSeats(s); }, () => { if (live) setSeats([]); });
        if (readAccounts && finances) readAccounts().then((a) => { if (live) setAccounts(a); }, () => { if (live) setAccounts([]); });
        return () => { live = false; };
    }, [open, sanctions, readSeats, readAccounts, government, finances]);

    const set = (k: keyof Params) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setP((x) => ({ ...x, [k]: e.target.value }));
    const lines = useMemo(() => {
        const base = shownSanctionLines(hrSanctionLines({ rankApplies: can('admin:user:update') }), { finances, government })
            .filter((l) => (l.kind === 'seat_removal' ? (seats?.length ?? 0) > 0 : true))
            .filter((l) => (l.kind === 'fine' ? (accounts?.length ?? 0) > 0 : true))
            .filter((l) => (l.kind === 'rank_demotion' ? ranks.length > 0 : l.kind === 'unit_transfer' ? units.length > 0 : true));
        return base.map((l) => {
            const detail = (() => {
                switch (l.kind) {
                    case 'conduct': return (
                        <Field label="Entry type"><Select value={p.type} onChange={set('type')} data-testid="finding-conduct-type">{CONDUCT_SANCTION_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</Select></Field>
                    );
                    case 'fine': return (
                        <div className="grid gap-2 sm:grid-cols-2">
                            <Field label="Amount (aUEC)"><TextInput inputMode="numeric" value={p.amount} onChange={set('amount')} data-testid="finding-fine-amount" /></Field>
                            <Field label="Owed to"><Select value={p.accountId} onChange={set('accountId')} data-testid="finding-fine-account"><option value="">Choose an account</option>{(accounts ?? []).map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}</Select></Field>
                        </div>
                    );
                    case 'suspension': return (
                        <div className="grid gap-2 sm:grid-cols-2">
                            <Field label="Privilege"><Select value={p.privilege} onChange={set('privilege')}>{PRIVILEGES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</Select></Field>
                            <Field label={`Days (1 to ${SUSPENSION_MAX_DAYS})`}><TextInput inputMode="numeric" value={p.days} onChange={set('days')} data-testid="finding-suspension-days" /></Field>
                        </div>
                    );
                    case 'seat_removal': return (
                        <Field label="Office"><Select value={p.holderId} onChange={set('holderId')}><option value="">Choose a seat</option>{(seats ?? []).map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}</Select></Field>
                    );
                    case 'rank_demotion': return (
                        <Field label="To rank"><Select value={p.toRankId} onChange={set('toRankId')}><option value="">Choose a rank</option>{ranks.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}</Select></Field>
                    );
                    case 'unit_transfer': return (
                        <Field label="To unit"><Select value={p.toUnitId} onChange={set('toUnitId')}><option value="">Choose a unit</option>{units.map((u) => <option key={u.id} value={String(u.id)}>{u.name}</option>)}</Select></Field>
                    );
                    default: return undefined;
                }
            })();
            return { ...l, locked: l.kind === 'conduct', detail };
        });
    }, [can, finances, government, seats, accounts, ranks, units, p]);

    const numberOf = (s: string) => (/^[1-9][0-9]{0,9}$/.test(s.trim()) ? Number(s.trim()) : null);
    const items = (): Array<{ kind: string; params: Record<string, unknown> }> | null => {
        if (!sanctions) return [];
        const out: Array<{ kind: string; params: Record<string, unknown> }> = [];
        for (const l of lines) {
            if (!chosen.has(l.key) && !l.locked) continue;
            switch (l.kind) {
                case 'conduct': out.push({ kind: 'conduct', params: { type: p.type } }); break;
                case 'fine': { const amount = numberOf(p.amount); const accountId = numberOf(p.accountId); if (!amount || !accountId) return null; out.push({ kind: 'fine', params: { amount, accountId } }); break; }
                case 'suspension': { const days = numberOf(p.days); if (!days || days > SUSPENSION_MAX_DAYS) return null; out.push({ kind: 'suspension', params: { privilege: p.privilege, days } }); break; }
                case 'seat_removal': { const holderId = numberOf(p.holderId); if (!holderId) return null; out.push({ kind: 'seat_removal', params: { holderId } }); break; }
                case 'rank_demotion': { const toRankId = numberOf(p.toRankId); if (!toRankId) return null; out.push({ kind: 'rank_demotion', params: { toRankId } }); break; }
                case 'unit_transfer': { const toUnitId = numberOf(p.toUnitId); if (!toUnitId) return null; out.push({ kind: 'unit_transfer', params: { toUnitId } }); break; }
                default: out.push({ kind: l.kind, params: {} });
            }
        }
        return out;
    };
    const picked = items();
    const ready = reason.trim().length > 0 && picked !== null;

    const submit = async () => {
        if (!ready || busy || picked === null) return;
        setBusy(true);
        setRefusal(null);
        try {
            await act('hr:record_finding', {
                caseId: file.id, outcome: choice, reason: reason.trim(), shown: shown.trim(), baseStage,
                ...(picked.length > 0 ? { sanctions: picked } : {}),
            });
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "The finding wasn't recorded. Try again."));
        } finally {
            setBusy(false);
        }
    };
    const changed = reason !== '' || shown !== '' || choice !== 'upheld' || JSON.stringify(p) !== JSON.stringify(NO_PARAMS) || chosen.size !== 1 || !chosen.has('conduct');
    const said = FINDING_CHOICES.find((c) => c.value === choice)?.consequence ?? '';
    return (
        <Modal
            open={open} onClose={onClose} title="Record a finding" consequence="The finding is the decision on this case. It cannot be undone here."
            size="wide" dirty={changed && !busy} confirmDiscard={discardQuestion} onSubmit={() => { void submit(); }} data-testid="case-finding"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready} data-testid="case-finding-submit">Record the finding</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                    <Segmented label="Finding" options={[FINDING_CHOICES[0], FINDING_CHOICES[1], FINDING_CHOICES[2]]} value={choice} onChange={(v) => setChoice(v as FindingChoice)} />
                    <p className="text-[12.5px] text-mute" data-testid="case-finding-consequence">{said}</p>
                </div>
                <Field label="Reasons" required hint="On the file for those who read it." aside={count(reason.length, OUTCOME_REASON_MAX)}>
                    <TextArea rows={4} value={reason} maxLength={OUTCOME_REASON_MAX} onChange={(e) => setReason(e.target.value)} data-testid="case-finding-reason" />
                </Field>
                <Field label="What they read" hint="The one line the subject is shown. Leave it empty to show the finding alone." aside={count(shown.length, OUTCOME_SHOWN_MAX)}>
                    <TextInput value={shown} maxLength={OUTCOME_SHOWN_MAX} onChange={(e) => setShown(e.target.value)} />
                </Field>
                {sanctions && (
                    <SanctionList
                        lines={lines}
                        finances={finances}
                        government={government}
                        chosen={chosen}
                        onToggle={(key, next) => setChosen((s) => { const n = new Set(s); if (next) n.add(key); else n.delete(key); return n; })}
                        label="Sanctions"
                    />
                )}
                {findingActions}
                <Refusal words={refusal} />
            </div>
        </Modal>
    );
}

// ── Vetting ──────────────────────────────────────────────────────────────────

export interface VettingDialogProps {
    open: boolean;
    decision: 'granted' | 'refused';
    file: CaseFileView;
    /** The decider writes clearances (admin:user:manage_clearance): a grant is written, else owed. */
    writesClearance: boolean;
    clearances: readonly Picked[];
    act: Act;
    onDone: () => void;
    onClose: () => void;
}

export function VettingDialog({ open, decision, file, writesClearance, clearances, act, onDone, onClose }: VettingDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [level, setLevel] = useState('');
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const grant = decision === 'granted';
    const ready = grant || reason.trim().length > 0;
    const submit = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            await act('hr:decide_vetting', { caseId: file.id, decision, ...(grant && level ? { levelId: Number(level) } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) });
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "That decision wasn't recorded. Try again."));
        } finally {
            setBusy(false);
        }
    };
    const consequence = grant
        ? (writesClearance ? 'Their clearance is written now, at this level.' : "You don't write clearances: the grant is recorded and the clearance is owed to those who do.")
        : 'Their clearance stays as it is. The reason is on the file.';
    return (
        <Modal
            open={open} onClose={onClose} title={grant ? 'Grant the clearance' : 'Refuse the clearance'} consequence={consequence} size="standard"
            tone={grant ? undefined : 'warn'} dirty={(reason !== '' || level !== '') && !busy} confirmDiscard={discardQuestion} onSubmit={() => { void submit(); }} data-testid="case-vetting"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant={grant ? 'primary' : 'danger'} type="submit" loading={busy} disabled={!ready} data-testid="case-vetting-submit">{grant ? 'Grant' : 'Refuse'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-3">
                {grant && (
                    <Field label="Level">
                        <Select value={level} onChange={(e) => setLevel(e.target.value)} data-testid="case-vetting-level">
                            <option value="">The level asked for</option>
                            {clearances.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                        </Select>
                    </Field>
                )}
                <Field label="Reason" required={!grant} aside={count(reason.length, OUTCOME_REASON_MAX)}>
                    <TextArea rows={3} value={reason} maxLength={OUTCOME_REASON_MAX} onChange={(e) => setReason(e.target.value)} data-testid="case-vetting-reason" />
                </Field>
                <Refusal words={refusal} />
            </div>
        </Modal>
    );
}

// ── A ban appeal: uphold or decline, for admin:user:ban ──────────────────────

/** The decline's reason, as the ban wall shows it (lib/db/banAppealCases.ts DECLINE_REASON_MAX). */
const APPEAL_SHOWN_MAX = 280;

export interface AppealDialogProps {
    open: boolean;
    decision: 'upheld' | 'declined';
    appealId: number | null;
    act: Act;
    onDone: () => void;
    onClose: () => void;
}

export function AppealDialog({ open, decision, appealId, act, onDone, onClose }: AppealDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const uphold = decision === 'upheld';
    const ready = appealId !== null && (uphold || reason.trim().length > 0);
    const submit = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            await act('ban:decide_appeal', { appealId, decision, ...(reason.trim() ? { reason: reason.trim() } : {}) });
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "That decision wasn't recorded. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open} onClose={onClose} title={uphold ? 'Uphold the appeal' : 'Decline the appeal'} size="standard" tone={uphold ? undefined : 'warn'}
            consequence={uphold ? 'The ban is lifted now, and they may come back.' : 'The ban stands. Their ban notice shows the reason you give here.'}
            dirty={reason !== '' && !busy} confirmDiscard={discardQuestion} onSubmit={() => { void submit(); }} data-testid="case-appeal"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant={uphold ? 'primary' : 'danger'} type="submit" loading={busy} disabled={!ready} data-testid="case-appeal-submit">{uphold ? 'Uphold and lift the ban' : 'Decline'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-3">
                <Field label={uphold ? 'Reason' : 'The reason their notice shows'} required={!uphold} aside={count(reason.length, APPEAL_SHOWN_MAX)}>
                    <TextArea rows={3} value={reason} maxLength={APPEAL_SHOWN_MAX} onChange={(e) => setReason(e.target.value)} data-testid="case-appeal-reason" />
                </Field>
                <Refusal words={refusal} />
            </div>
        </Modal>
    );
}

// ── Manage access (1h) ─────────────────────────────────────────────────────────────

const TIER_WORDS: Readonly<Record<CaseTier, { label: string; says: string; icon: string; tone: string }>> = Object.freeze({
    routine: { label: 'Routine', says: 'Any caseworker opens it.', icon: 'fa-solid fa-folder-open', tone: 'text-ok' },
    restricted: { label: 'Restricted', says: 'Seen in the register as a row: kind, age, owner. The file needs you on the access list.', icon: 'fa-solid fa-user-group', tone: 'text-warn' },
    sealed: { label: 'Sealed', says: 'One row saying a case exists. Everyone not kept on the list leaves it.', icon: 'fa-solid fa-lock', tone: 'text-risk' },
});

/** Each tier's tone on the kit MonoLabel (the summary card), the same hue as its TIER_WORDS class. */
const TIER_TONE: Readonly<Record<CaseTier, MonoLabelTone>> = Object.freeze({ routine: 'ok', restricted: 'warn', sealed: 'risk' });

/** 1h's recusal rules, as the people they apply to read them. */
const RECUSAL_RULES: readonly string[] = [
    'You are the subject.',
    'You are the complainant, gave a statement, or are named in one.',
    "The subject is in your chain of command, either direction: you lead their unit or one above it, or they lead yours.",
    'On a ban appeal: you placed the ban.',
];

/** The tiers a case may rise to, as the Segmented's two or three options (drawn only when there is a higher one). */
function tierOptions(tiers: readonly CaseTier[]): SegmentedOptions {
    const o = tiers.map((t) => ({ value: t, label: TIER_WORDS[t].label }));
    return o.length >= 3 ? [o[0], o[1], o[2]] : [o[0], o[1]];
}

/** Someone added to the list, painted until the read after the write. */
export interface AddingRow { userId: number; canWrite: boolean; addedReason: string }

export interface CaseAccessProps {
    file: CaseFileView;
    canWrite: boolean;
    can: (permission: string) => boolean;
    accessList: readonly AccessListView[];
    recused: readonly RecusedView[];
    recusedComplete: boolean;
    members: readonly ChipMember[];
    act: Act;
    /** The dialog is open (the header's Manage access or the card's Manage opens it). */
    open: boolean;
    onOpen: () => void;
    onClose: () => void;
    /** Rows added and not yet read back: drawn at once, marked as being added. */
    adding: readonly AddingRow[];
    /** Adds someone (hr:add_to_access), painted at once: resolves with the server's words on a refusal, null when it went. */
    add: (row: AddingRow) => Promise<string | null>;
    /** After the tier rises: the case is read again. */
    onChanged: () => void;
}

/**
 * Who can open this case: a card in the dossier (the tier, how many are on the list and how many are recused, and Manage) over
 * a wide dialog that holds the rest. Shown to whoever the file in full is shown to; its acts through the same writers
 * (hr:raise_sensitivity, hr:add_to_access, hr:remove_from_access) under the same gates (a caseworker raises the tier; a
 * caseworker who may write adds and removes). Someone added shows on the list at once and goes back with the server's words on
 * a refusal, with the pick and the reason while the form is empty (a next add begun while it was out is kept, and the words
 * name who was not added); a refusal landing while the dialog is closed opens it. The card lives across re-reads and holds the
 * form, so a closed dialog keeps what was typed.
 */
export function CaseAccessSection({ file, canWrite, can, accessList, recused, recusedComplete, members, act, open, onOpen, onClose, adding, add, onChanged }: CaseAccessProps) {
    const [tier, setTier] = useState<CaseTier>(file.tier);
    // The section lives across re-reads: a tier raised by a colleague is the one drawn, unless the pick here still rises over it.
    const [seenTier, setSeenTier] = useState<CaseTier>(file.tier);
    if (file.tier !== seenTier) {
        setSeenTier(file.tier);
        if (!isTierRaise(file.tier, tier)) setTier(file.tier);
    }
    const [reason, setReason] = useState('');
    // Sealed keeps everyone on the list as it now reads (and anyone being added) but the ones unticked: the section lives
    // across re-reads, so it holds what was unticked, never a set seeded from the first read.
    const [dropped, setDropped] = useState<ReadonlySet<number>>(() => new Set());
    const [pick, setPick] = useState('');
    const [addWrite, setAddWrite] = useState(false);
    const [addReason, setAddReason] = useState('');
    // What the add form holds now, for a refusal landing after the next add was begun.
    const formRef = useRef<{ pick: string; write: boolean; reason: string }>({ pick: '', write: false, reason: '' });
    const fillForm = (f: { pick: string; write: boolean; reason: string }) => {
        formRef.current = f;
        setPick(f.pick); setAddWrite(f.write); setAddReason(f.reason);
    };
    const [raising, setRaising] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    // Adds refused while the next add was being written: who, through their chip, and the server's words.
    const [notAdded, setNotAdded] = useState<ReadonlyArray<{ userId: number; words: string }>>([]);
    // The member being taken off the list (hr:remove_from_access), one at a time.
    const [removing, setRemoving] = useState<number | null>(null);
    const caseworker = can('hr:recruiter');
    const rising = tier !== file.tier && isTierRaise(file.tier, tier);
    const higher = CASE_TIERS.filter((t) => t === file.tier || isTierRaise(file.tier, t));
    const onList = new Set([...accessList.map((a) => a.userId), ...adding.map((a) => a.userId), ...recused.map((r) => r.userId)]);
    const addable = members.filter((m) => !onList.has(m.id));
    const roster = useRosterWindow(members.length);
    // Who is on the list (or being added, or recused) is not offered, but a pick held over a refusal stays in sight.
    const notOffered = [...onList].filter((id) => String(id) !== pick);
    const pendingAdds = adding.filter((a) => !accessList.some((x) => x.userId === a.userId));
    const listed = accessList.length + pendingAdds.length;
    const keepable = [...accessList.map((a) => a.userId), ...pendingAdds.map((a) => a.userId)];

    const raise = async () => {
        if (raising) return;
        setRaising(true);
        setRefusal(null);
        setNotAdded([]);
        try {
            const keepUserIds = keepable.filter((id) => !dropped.has(id));
            await act('hr:raise_sensitivity', { caseId: file.id, tier, reason: reason.trim(), ...(tier === 'sealed' ? { keepUserIds } : {}) });
            setReason('');
            setDropped(new Set());
            onChanged();
        } catch (err) {
            setRefusal(wordsOf(err, "That wasn't done. Try again."));
        } finally {
            setRaising(false);
        }
    };
    const submitAdd = async () => {
        const row: AddingRow = { userId: Number(pick), canWrite: addWrite, addedReason: addReason.trim() };
        // On the list at once; the pick and the reason go with it, and come back with the server's words on a refusal.
        setRefusal(null);
        setNotAdded([]);
        fillForm({ pick: '', write: false, reason: '' });
        const words = await add(row);
        if (words === null) return;
        const now = formRef.current;
        if (now.pick === '' && !now.write && now.reason.trim() === '') {
            fillForm({ pick: String(row.userId), write: row.canWrite, reason: row.addedReason });
            setRefusal(words);
            return;
        }
        // The next add is being written: it stays, and the words say who was not added.
        setNotAdded((shown) => [...shown, { userId: row.userId, words }]);
    };
    const remove = async (userId: number) => {
        if (removing !== null) return;
        setRemoving(userId);
        setRefusal(null);
        setNotAdded([]);
        try {
            await act('hr:remove_from_access', { caseId: file.id, memberId: userId });
            onChanged();
        } catch (err) {
            setRefusal(wordsOf(err, "They weren't taken off the list. Try again."));
        } finally {
            setRemoving(null);
        }
    };
    const nameOf = (userId: number) => members.find((m) => m.id === userId)?.name ?? 'Someone';

    // An act in flight holds the dialog open (Esc and the backdrop keep it) so its answer is said in it.
    const busy = raising || removing !== null;
    const refusalLine = notAdded.length === 0
        ? (refusal ? <span data-testid="case-dialog-refusal">{refusal}</span> : null)
        : (
            <span className="flex flex-col gap-1" data-testid="case-dialog-refusal">
                {refusal && <span>{refusal}</span>}
                {notAdded.map((n) => (
                    <span key={n.userId} className="flex flex-wrap items-center gap-x-1">
                        <MemberChip userId={n.userId} person={{ id: n.userId, name: nameOf(n.userId) }} density="inline" link="none" shift={null} />
                        <span>{` was not added. ${n.words}`}</span>
                    </span>
                ))}
            </span>
        );
    const shownTier = TIER_WORDS[file.tier];

    return (
        <section aria-labelledby="case-access-title" className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-panel p-4" data-testid="case-access">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="case-access-title" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-accent">
                    {`Who can open this case · ${listed}`}
                </h2>
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" aria-haspopup="dialog" onClick={onOpen} data-testid="case-access-manage">
                    Manage
                </ActionButton>
            </div>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-mute" data-testid="case-access-summary">
                <MonoLabel size="md" tone={TIER_TONE[file.tier]} weight="bold" className="inline-flex items-center gap-1.5">
                    <i className={`${shownTier.icon} text-[11px]`} aria-hidden="true" />
                    {shownTier.label}
                </MonoLabel>
                <span>{`${listed} on the list`}</span>
                {recused.length > 0 && <span>{`· ${recused.length} recused`}</span>}
            </p>
            <Modal
                open={open} onClose={onClose} title="Who can open this case" consequence="Every change here is on the case's log, with who made it."
                size="wide" busy={busy} refusal={refusalLine} data-testid="case-access-dialog"
                footer={<ActionButton variant="ghost" onClick={onClose} disabled={busy} data-testid="case-access-done">Done</ActionButton>}
            >
                <div id="case-access-body" className="flex flex-col gap-5">
                    {/* The three tiers, always: what each means and which this case is. Only a caseworker raises it. */}
                    <section aria-label="Tier" className="flex flex-col gap-2" data-testid="case-access-tier">
                        <ul className="grid gap-2 sm:grid-cols-3" data-testid="case-access-tiers">
                            {CASE_TIERS.map((t) => (
                                <li key={t} data-tier={t} data-current={t === file.tier ? '' : undefined} aria-current={t === file.tier ? 'true' : undefined}
                                    className={`rounded-lg border p-3 ${t === file.tier ? 'border-accent-line bg-accent-soft' : 'border-line bg-well'}`}>
                                    <p className={`flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] ${TIER_WORDS[t].tone}`}>
                                        <i className={`${TIER_WORDS[t].icon} text-[11px]`} aria-hidden="true" />
                                        {TIER_WORDS[t].label}
                                        {t === file.tier && <span className="ml-auto text-ink">This case</span>}
                                    </p>
                                    <p className="mt-1 text-[12px] leading-[1.45] text-mute">{TIER_WORDS[t].says}</p>
                                </li>
                            ))}
                        </ul>
                    </section>
                    {caseworker && higher.length > 1 && (
                        <section aria-label="Raise the tier" className="flex flex-col gap-2" data-testid="case-access-raise-tier">
                            <Segmented label="Tier" options={tierOptions(higher)} value={tier} onChange={(v) => setTier(v as CaseTier)} />
                            <p className="text-[12.5px] text-mute">{TIER_WORDS[tier].says} A tier only rises.</p>
                            {rising && (
                                <>
                                    {tier === 'sealed' && keepable.length > 0 && (
                                        <fieldset className="flex flex-col gap-1.5" data-testid="case-access-keep">
                                            <legend className="mb-1 text-[12px] font-semibold text-ink">Kept on the list</legend>
                                            {keepable.map((userId) => (
                                                <label key={userId} className="flex min-h-11 items-center gap-2 text-[13px] md:min-h-0">
                                                    <input type="checkbox" checked={!dropped.has(userId)} onChange={(e) => setDropped((s) => { const n = new Set(s); if (e.target.checked) n.delete(userId); else n.add(userId); return n; })} />
                                                    <MemberChip userId={userId} density="inline" link="none" shift={null} />
                                                </label>
                                            ))}
                                        </fieldset>
                                    )}
                                    <Field label="Why it rises" required aside={count(reason.length, OUTCOME_REASON_MAX)}>
                                        <TextArea rows={2} value={reason} maxLength={OUTCOME_REASON_MAX} onChange={(e) => setReason(e.target.value)} data-testid="case-access-tier-reason" />
                                    </Field>
                                    <div>
                                        <ActionButton variant="primary" size="sm" loading={raising} disabled={reason.trim() === ''} data-testid="case-access-raise" onClick={() => { void raise(); }}>
                                            {`Raise to ${TIER_WORDS[tier].label}`}
                                        </ActionButton>
                                    </div>
                                </>
                            )}
                        </section>
                    )}
    
                    <section aria-labelledby="case-access-list" className="flex flex-col gap-2">
                        <h3 id="case-access-list" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">{`On the list · ${listed}`}</h3>
                        {listed === 0
                            ? <p className="text-[12.5px] text-mute">Nobody is on the list. {file.tier === 'routine' ? 'Any caseworker opens a Routine case.' : ''}</p>
                            : (
                                <ul className="flex flex-col gap-1.5" data-testid="case-access-rows">
                                    {adding.filter((a) => !accessList.some((x) => x.userId === a.userId)).map((a) => (
                                        <li key={`adding-${a.userId}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-accent-line bg-well px-3 py-2" data-adding="">
                                            <MemberChip userId={a.userId} density="row" link="none" shift={null} meta={a.addedReason} />
                                            <span role="status" className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-mute">Adding</span>
                                        </li>
                                    ))}
                                    {accessList.map((a) => (
                                        <li key={a.userId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-well px-3 py-2">
                                            <MemberChip userId={a.userId} density="row" link="none" shift={null} meta={a.addedReason ?? undefined} />
                                            <span className="flex items-center gap-3">
                                                <span className={`font-mono text-[11px] font-semibold uppercase tracking-[0.12em] ${a.canWrite ? 'text-ok' : 'text-mute'}`}>{a.canWrite ? 'Read · Write' : 'Read'}</span>
                                                {/* A break-glass opener stays on the list (the server refuses their removal): no Remove. */}
                                                {caseworker && canWrite && !a.brokeGlass && (
                                                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" loading={removing === a.userId} data-testid="case-access-remove" onClick={() => { void remove(a.userId); }}>
                                                        Remove
                                                    </ActionButton>
                                                )}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        {caseworker && canWrite && (addable.length > 0 || pick !== '') && (
                            <div className="mt-1 flex flex-col gap-2 rounded-lg border border-dashed border-line p-3" data-testid="case-access-add">
                                <p className="text-[12.5px] text-mute">Add someone. They are told they were added, and by whom.</p>
                                <MemberPick
                                    label="Member to add" name="case-access-add-member" testId="case-access-add-member"
                                    members={members} mayBeCut={roster.mayBeCut} unread={roster.unread} exclude={notOffered}
                                    value={pick === '' ? null : Number(pick)} onPick={(id) => { formRef.current = { ...formRef.current, pick: String(id) }; setPick(String(id)); }}
                                />
                                <Switch label="May write" checked={addWrite} onChange={(v) => { formRef.current = { ...formRef.current, write: v }; setAddWrite(v); }} />
                                <TextInput value={addReason} maxLength={OUTCOME_REASON_MAX} placeholder="Why they need it" aria-label="Why they need it" onChange={(e) => { formRef.current = { ...formRef.current, reason: e.target.value }; setAddReason(e.target.value); }} />
                                <div>
                                    <ActionButton variant="primary" size="sm" disabled={pick === '' || addReason.trim() === ''} data-testid="case-access-add-submit" onClick={() => { void submitAdd(); }}>
                                        Add to the list
                                    </ActionButton>
                                </div>
                            </div>
                        )}
                    </section>
    
                    <section aria-labelledby="case-access-recused" className="flex flex-col gap-2">
                        <h3 id="case-access-recused" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-risk">{`Automatically recused · ${recused.length}`}</h3>
                        {recused.length === 0
                            ? <p className="text-[12.5px] text-mute">Nobody is recused.</p>
                            : (
                                <ul className="flex flex-col gap-1.5" data-testid="case-access-recused-rows">
                                    {recused.map((r) => (
                                        <li key={r.userId} className="flex items-start gap-2 rounded-lg border border-risk/30 bg-risk/5 px-3 py-2">
                                            <i className="fa-solid fa-ban mt-1 text-[11px] text-risk" aria-hidden="true" />
                                            <span className="flex min-w-0 flex-col gap-0.5">
                                                <MemberChip userId={r.userId} density="inline" link="none" shift={null} />
                                                <span className="text-[12px] text-mute">{r.reasons.map((c) => RECUSAL_WORDS[c] ?? 'Recused.').join(' ')}</span>
                                                {r.overridden && <span className="text-[12px] font-semibold text-warn">Overrode this, with a reason on the log.</span>}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        {!recusedComplete && <p className="text-[12px] text-warn" data-testid="case-access-recused-partial">More people could read this case than the list weighs, so it may not name everyone.</p>}
                    </section>
    
                    <section aria-labelledby="case-access-rules" className="flex flex-col gap-2 rounded-lg border border-line bg-well p-3" data-testid="case-access-rules">
                        <h3 id="case-access-rules" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">The recusal rules</h3>
                        <ul className="flex flex-col gap-1.5">
                            {RECUSAL_RULES.map((r) => (
                                <li key={r} className="flex gap-2 text-[12.5px] text-ink"><i className="fa-solid fa-chevron-right mt-1 text-[9px] text-risk" aria-hidden="true" />{r}</li>
                            ))}
                            <li className="flex gap-2 text-[12.5px] text-mute"><i className="fa-solid fa-chevron-right mt-1 text-[9px]" aria-hidden="true" />Whoever holds the override can work a case despite these, with a reason on its log.</li>
                        </ul>
                    </section>
                </div>
            </Modal>
        </section>
    );
}
