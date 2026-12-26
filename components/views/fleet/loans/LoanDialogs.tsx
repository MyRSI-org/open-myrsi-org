import React, { useMemo, useState } from 'react';
import type { FleetHull, FleetHullRecordView, FleetLoanView } from '../../../../types';
import { useMembers } from '../../../../contexts/MembersContext';
import { useData } from '../../../../contexts/DataContext';
import { LOAN_NOTE_MAX } from '../../../../lib/fleet/loans';
import { ActionButton, Field, Modal, Segmented, Select, TextArea, TextInput } from '../../../shared/ui';
import { MemberPick } from '../../government/justice/justicePickers';
import { useFleetRead } from '../useFleetRead';
import { berthLabel, landBerths } from '../fleetReads';
import { conditionWord, hullTitle } from '../fleetModel';
import { heldWords } from '../../logistics/logisticsModel';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { dueAtOf, dueBounds, returnSentence, usePersonName, weekOn, type BackAs } from './loanModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * The loan's dialogs, each a kit Modal with the one write it makes, the server's refusal in its own words, said in the dialog
 * (`refusal`). None is offered to a viewer the server would refuse: the read's `can` decides (hidden, never greyed), and every id they
 * send is checked again on the server.
 *
 *   ReturnDialog        How did it come back (As it left, Needs work, Did not), Back to which berth (pre-filled), 1j's
 *                       sentence for the choice fleet:return_loan ExtendDialog a new due date, 30 days at most
 *                       fleet:extend_loan LendDialog the borrower, the due date, Went out (the recorded condition,
 *                       shown, never sent), Aboard (21l: the record's own read, hidden with it), the handover note
 *                       fleet:lend NameBorrowerDialog a carried loan's "who has this, and when is it due?"
 *                       fleet:name_borrower
 */
export interface LoanDialogBase {
    busy: boolean;
    onClose: () => void;
    /** Runs the write and the read's refresh; resolves true when it went through (the dialog closes). */
    run: (action: string, payload: Record<string, unknown>, done: string) => Promise<boolean>;
    /** Why the last act did not go through, in the server's words (said in the dialog: a toast is inert under it). */
    refusal?: string | null;
}

function DueField({ value, onChange, nowMs, label = 'Due back' }: { value: string; onChange: (v: string) => void; nowMs: number; label?: string }) {
    const { min, max } = dueBounds(nowMs);
    return (
        <Field label={label} required hint="30 days at most.">
            <TextInput type="date" value={value} min={min} max={max} onChange={(e) => onChange(e.target.value)} data-testid="loan-due" />
        </Field>
    );
}

const footer = (busy: boolean, onClose: () => void, primary: string, testId: string, ready: boolean) => (
    <>
        <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
        <ActionButton type="submit" variant="primary" loading={busy} disabled={!ready} data-testid={testId}>{primary}</ActionButton>
    </>
);

// ── Record the return ───────────────────────────────────────────────────────────────────────────────────────

export function ReturnDialog({ loan, hull, busy, onClose, run, refusal }: LoanDialogBase & { loan: FleetLoanView; hull: FleetHull }) {
    const discardQuestion = useDiscardQuestion();
    const [back, setBack] = useState<BackAs>('as_left');
    const berths = useFleetRead('fleet_berths', landBerths);
    const [openedBerth] = useState<string>(hull.berthId === null ? '' : String(hull.berthId));
    const [berth, setBerth] = useState<string>(openedBerth);
    const borrower = usePersonName(loan.borrowerId);
    const name = hullTitle(hull);
    const rows = berths.state.status === 'ok' && berths.state.data.berths.status === 'ok' ? berths.state.data.berths.rows : null;
    const done = back === 'as_left' ? `${name} is back.` : back === 'needs_work' ? `${name} is back, needing work.` : `${name} is recorded as not back.`;
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Record the return of ${name}`} size="standard" dirty={back !== 'as_left' || berth !== openedBerth} confirmDiscard={discardQuestion}
            onSubmit={() => {
                const payload: Record<string, unknown> = { loanId: loan.id, outcome: back };
                if (rows && berth !== '') payload.berthId = Number(berth);
                void run('fleet:return_loan', payload, done).then((ok) => ok && onClose());
            }}
            footer={footer(busy, onClose, 'Record the return', 'return-save', true)}>
            <div className="flex flex-col gap-4">
                <Field label="How did it come back" control={false}>
                    <Segmented label="How did it come back" value={back} onChange={(v) => setBack(v as BackAs)} data-testid="return-how"
                        options={[
                            { value: 'as_left', label: 'As it left', icon: <i className="fa-solid fa-check text-ok" aria-hidden="true" /> },
                            { value: 'needs_work', label: 'Needs work', icon: <i className="fa-solid fa-wrench text-warn" aria-hidden="true" /> },
                            { value: 'did_not', label: 'Did not', icon: <i className="fa-solid fa-explosion text-risk" aria-hidden="true" /> },
                        ]} />
                </Field>
                {berths.state.status === 'loading' ? <BlockSkeleton rows={1} label="Loading the berths" />
                    : rows === null ? <Unavailable what="the berths" onRetry={berths.reload} />
                        : (
                            <Field label="Back to which berth">
                                <Select value={berth} onChange={(e) => setBerth(e.target.value)} data-testid="return-berth">
                                    {hull.berthId === null && <option value="">Somewhere else</option>}
                                    {rows.map((b) => <option key={b.id} value={String(b.id)}>{berthLabel(b)}</option>)}
                                </Select>
                            </Field>
                        )}
                <p className="border-t border-line-2 pt-3 text-[12.5px] leading-[1.55] text-mute" aria-live="polite" data-testid="return-sentence">
                    <span key={back} className="sf-enter block">{returnSentence(back, borrower)}</span>
                </p>
            </div>
        </Modal>
    );
}

// ── Extend ──────────────────────────────────────────────────────────────────────────────────────────────────

export function ExtendDialog({ loan, hull, busy, onClose, run, refusal }: LoanDialogBase & { loan: FleetLoanView; hull: FleetHull }) {
    const discardQuestion = useDiscardQuestion();
    const [nowMs] = useState(() => Date.now());
    const [openedDay] = useState(() => weekOn(loan.dueAt ? Date.parse(loan.dueAt) : nowMs, nowMs));
    const [day, setDay] = useState(openedDay);
    const dueAt = dueAtOf(day, nowMs);
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Extend the loan of ${hullTitle(hull)}`} size="confirm" dirty={day !== openedDay} confirmDiscard={discardQuestion}
            onSubmit={() => { if (dueAt) void run('fleet:extend_loan', { loanId: loan.id, dueAt }, 'Extended.').then((ok) => ok && onClose()); }}
            footer={footer(busy, onClose, 'Extend the loan', 'extend-save', dueAt !== null)}>
            <DueField value={day} onChange={setDay} nowMs={nowMs} label="New due date" />
        </Modal>
    );
}

// ── Lend it, and name a carried loan's borrower ─────────────────────────────────────────────────────────────

/**
 * Members who may borrow, as the page holds them: the org's directory (MembersContext: never a Client by the Client ROLE
 * ID, never a departed member, checked again here), never the hull's owner. Whether they keep a hangar, or are suspended
 * from borrowing, is the server's answer, in its words.
 */
function useBorrowers(ownerId: number | null) {
    const { members, usersMeta } = useMembers();
    const { orgMeta } = useData();
    const clientRoleId = orgMeta?.clientRoleId;
    const pool = useMemo(() => members.filter((u) => !u.departedAt && (typeof clientRoleId !== 'number' || u.roleId !== clientRoleId) && u.id !== ownerId), [members, clientRoleId, ownerId]);
    return { pool, mayBeCut: !usersMeta || usersMeta.saturated };
}

export function LendDialog({ hull, aboard, onRetryAboard, busy, onClose, run, refusal }: LoanDialogBase & { hull: FleetHull; aboard?: FleetHullRecordView['aboard']; onRetryAboard?: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const [nowMs] = useState(() => Date.now());
    const [borrower, setBorrower] = useState<number | null>(null);
    const [day, setDay] = useState(() => weekOn(nowMs, nowMs));
    const [note, setNote] = useState('');
    const { pool, mayBeCut } = useBorrowers(hull.orgOwned ? null : hull.ownerId);
    const dueAt = dueAtOf(day, nowMs);
    const name = hullTitle(hull);
    const ready = borrower !== null && dueAt !== null && note.length <= LOAN_NOTE_MAX;
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Lend ${name}`} size="standard" dirty={borrower !== null || day !== weekOn(nowMs, nowMs) || note !== ''} confirmDiscard={discardQuestion}
            onSubmit={() => {
                if (!ready) return;
                const payload: Record<string, unknown> = { userShipId: hull.id, borrowerId: borrower, dueAt };
                if (note.trim()) payload.note = note.trim();
                void run('fleet:lend', payload, `${name} is lent.`).then((ok) => ok && onClose());
            }}
            footer={footer(busy, onClose, 'Lend it', 'lend-save', ready)}>
            <div className="flex flex-col gap-4">
                                    <MemberPick members={pool} mayBeCut={mayBeCut} exclude={[]} value={borrower} onPick={setBorrower} label="Who borrows it" name="lend-borrower" testId="lend-borrower" />
                <DueField value={day} onChange={setDay} nowMs={nowMs} />
                <div>
                    <p className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-faint">Went out</p>
                    <p className="mt-1 text-[13.5px] font-semibold text-ink" data-testid="lend-went-out">{conditionWord(hull.condition)}</p>
                </div>
                {aboard && (aboard.status !== 'ok' || aboard.places > 0) && (
                    <div>
                        <p className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-faint">Aboard</p>
                        <p className="mt-1 text-[13.5px] text-ink-2" data-testid="lend-aboard">
                            {aboard.status !== 'ok' ? 'Unavailable' : aboard.lines.length > 0 ? heldWords(aboard.lines, aboard.more) : 'Nothing'}
                            {aboard.status !== 'ok' && onRetryAboard && <ActionButton variant="link" size="sm" className="ml-2 max-md:min-h-11" onClick={onRetryAboard}>Try again</ActionButton>}
                        </p>
                    </div>
                )}
                <Field label="Handover note">
                    <TextArea rows={3} maxLength={LOAN_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} data-testid="lend-note" />
                </Field>
            </div>
        </Modal>
    );
}

export function NameBorrowerDialog({ loan, hull, busy, onClose, run, refusal }: LoanDialogBase & { loan: FleetLoanView; hull: FleetHull }) {
    const discardQuestion = useDiscardQuestion();
    const [nowMs] = useState(() => Date.now());
    const [borrower, setBorrower] = useState<number | null>(null);
    const [day, setDay] = useState(() => weekOn(nowMs, nowMs));
    const { pool, mayBeCut } = useBorrowers(hull.orgOwned ? null : hull.ownerId);
    const dueAt = dueAtOf(day, nowMs);
    const ready = borrower !== null && dueAt !== null;
    return (
        <Modal open onClose={onClose} refusal={refusal} title="Who has this, and when is it due?" size="standard" dirty={borrower !== null || day !== weekOn(nowMs, nowMs)} confirmDiscard={discardQuestion}
            onSubmit={() => { if (ready) void run('fleet:name_borrower', { loanId: loan.id, borrowerId: borrower, dueAt }, 'Recorded.').then((ok) => ok && onClose()); }}
            footer={footer(busy, onClose, 'Name them', 'name-save', ready)}>
            <div className="flex flex-col gap-4">
                <MemberPick members={pool} mayBeCut={mayBeCut} exclude={[]} value={borrower} onPick={setBorrower} label="Who has it" name="name-borrower" testId="name-borrower" />
                <DueField value={day} onChange={setDay} nowMs={nowMs} />
            </div>
        </Modal>
    );
}
