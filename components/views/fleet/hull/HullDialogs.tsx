import React, { useState } from 'react';
import type { FleetHull, FleetHullCan } from '../../../../types';
import { HULL_CONDITIONS, type HullCondition } from '../../../../lib/fleet/condition';
import { CLAIM_LEVELS, type ClaimLevel } from '../../../../lib/fleet/claim';
import { REPAIR_REPORT_MAX } from '../../../../lib/fleet/repairs';
import { ActionButton, ChoiceCard, Field, Modal, Select, TextArea, TextInput, TypedPhraseField, useTypedPhrase } from '../../../shared/ui';
import { useFleetRead } from '../useFleetRead';
import { berthLabel, landBerths } from '../fleetReads';
import { conditionWord, hullTitle, retireConfirmName, RUNG } from '../fleetModel';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { useFleetTime } from '../fleetTime';
import { useUpcomingOperations } from '../useUpcomingOperations';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { FOCUS_TO_HEADING } from '../../../shared/focusHome';

/**
 * The hull record's actions (1d's rail), each a kit Modal on a native dialog with the one write it makes. A refusal is the
 * server's words in the dialog (`refusal`); a berth over size or capacity saves and warns. None of these is offered to a
 * viewer the server would refuse: the record's `can` decides (hidden, never greyed). The name, notes, star and cover left
 * these dialogs for the record itself; the claim, condition and berth dialogs close as their act paints (the screen's
 * `run`), the decisions and creates wait for their answer.
 */
export type HullDialogKind = 'claim' | 'condition' | 'berth' | 'reserve' | 'request' | 'book' | 'ask' | 'retire' | 'repair';

export interface DialogProps {
    hull: FleetHull;
    /** The bookings and requests that stand on the hull now (the claim and retire dialogs say so); null when they could not be read. */
    standing: number | null;
    busy: boolean;
    onClose: () => void;
    /** Runs the write; resolves true when it went through (the dialog closes). */
    run: (action: string, payload: Record<string, unknown>, done: string) => Promise<boolean>;
    /**
     * The read's per-choice flags (absent or false: the choice is hidden, never greyed). Flyable over a live repair and
     * the Private rung while one stands are refused by the server (REPAIR_OPEN); the current one stays drawn.
     */
    can?: Pick<FleetHullCan, 'markFlyable' | 'setPrivate'>;
    /** Why the last act did not go through, in the server's words (said in the dialog: a toast is inert under it). */
    refusal?: string | null;
    /** A repair is live on it, which is why the condition dialog offers no Flyable. */
    repairOpen?: boolean;
}

/** `ready` false holds the act until the dialog's own check passes (the typed name), as every typed-phrase adopter does. */
const footer = (busy: boolean, onClose: () => void, primary: string, testId: string, tone: 'primary' | 'danger' = 'primary', ready = true) => (
    <>
        <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
        <ActionButton type="submit" variant={tone} loading={busy} disabled={!ready} data-testid={testId}>{primary}</ActionButton>
    </>
);

export function ClaimDialog({ hull, standing, busy, onClose, run, can, refusal }: DialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [level, setLevel] = useState<ClaimLevel>(hull.claimLevel);
    const name = hullTitle(hull);
    const levels = CLAIM_LEVELS.filter((l) => l !== 'private' || l === hull.claimLevel || can?.setPrivate === true);
    return (
        <Modal open onClose={onClose} refusal={refusal} title="Visibility" size="wide" dirty={level !== hull.claimLevel} confirmDiscard={discardQuestion}
            onSubmit={() => { void run('fleet:set_claim_level', { userShipId: hull.id, level }, `${name} is now ${RUNG[level].label}.`).then((ok) => ok && onClose()); }}
            footer={footer(busy, onClose, 'Save', 'claim-save')}>
            <ChoiceCard name="hull-claim" legend="Visibility" hideLegend columns={levels.length === 3 ? 3 : 4} density="compact" value={level} onChange={setLevel}
                options={levels.map((l) => ({ value: l, title: RUNG[l].label, icon: RUNG[l].icon, badge: l === hull.claimLevel ? 'Now' : undefined }))} />
            <p className="mt-3 rounded-lg border-l-2 border-accent bg-accent-soft px-4 py-3 text-[13px] leading-[1.55] text-ink" aria-live="polite">
                {/* Keyed on the rung: the note crossfades as the choice changes. */}
                <span key={level} className="sf-enter block"><span className="font-semibold">{RUNG[level].label}.</span> {RUNG[level].line}</span>
            </p>
            {level !== hull.claimLevel && standing !== 0 && (
                <p className="mt-2.5 text-[12.5px] text-mute" data-testid="claim-standing">
                    {standing === null ? 'Existing bookings are kept.' : standing === 1 ? '1 booking is kept.' : `${standing} bookings are kept.`}
                </p>
            )}
        </Modal>
    );
}

export function ConditionDialog({ hull, busy, onClose, run, can, refusal, repairOpen }: DialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [opened] = useState<HullCondition>(hull.condition === 'flyable' ? 'needs_work' : hull.condition);
    const [condition, setCondition] = useState<HullCondition>(opened);
    const name = hullTitle(hull);
    const conditions = HULL_CONDITIONS.filter((c) => c !== 'flyable' || c === hull.condition || can?.markFlyable === true);
    return (
        <Modal open onClose={onClose} refusal={refusal} title={hull.condition === 'flyable' ? 'Report damage' : 'Set condition'} size="standard" dirty={condition !== opened} confirmDiscard={discardQuestion}
            onSubmit={() => { void run('fleet:set_condition', { userShipId: hull.id, condition }, `${name} is ${conditionWord(condition).toLowerCase()}.`).then((ok) => ok && onClose()); }}
            footer={footer(busy, onClose, 'Save', 'condition-save')}>
            <ChoiceCard name="hull-condition" legend="Condition" hideLegend columns={2} value={condition} onChange={setCondition}
                options={conditions.map((c) => ({ value: c, title: conditionWord(c), badge: c === hull.condition ? 'Now' : undefined, sentence: CONDITION_LINE[c] }))} />
            {repairOpen && !conditions.includes('flyable') && <p className="mt-2.5 text-[12.5px] text-mute" data-testid="condition-repair">Close the open repair to mark it flyable.</p>}
        </Modal>
    );
}

/**
 * Report damage (the owner, the open loan's borrower) or Raise a repair (fleet staff): what is wrong, in 500
 * characters at most, raised as a repair job (fleet:raise_repair). Offered only on the read's `can.raiseRepair`.
 */
export function RaiseRepairDialog({ hull, busy, onClose, run, staff, refusal }: DialogProps & { staff: boolean }) {
    const discardQuestion = useDiscardQuestion();
    const [report, setReport] = useState('');
    const text = report.trim();
    return (
        <Modal open onClose={onClose} refusal={refusal} title={staff ? 'Raise repair' : 'Report damage'} size="standard" dirty={text.length > 0} confirmDiscard={discardQuestion}
            onSubmit={() => { if (text) void run('fleet:raise_repair', { userShipId: hull.id, report: text }, staff ? 'Repair raised.' : 'Damage reported.').then((ok) => ok && onClose()); }}
            footer={footer(busy, onClose, staff ? 'Raise' : 'Report', 'repair-raise', 'primary', text.length > 0)}>
            <Field label="Fault">
                <TextArea rows={4} maxLength={REPAIR_REPORT_MAX} value={report} onChange={(e) => setReport(e.target.value)} data-testid="repair-report" />
            </Field>
        </Modal>
    );
}

/** What a condition does beyond its name; one that does nothing more says nothing. */
const CONDITION_LINE: Partial<Record<HullCondition, string>> = {
    needs_work: 'Still bookable.',
    destroyed: 'Opens an insurance claim.',
};

export function BerthDialog({ hull, busy, onClose, run, refusal }: DialogProps) {
    const discardQuestion = useDiscardQuestion();
    const berths = useFleetRead('fleet_berths', landBerths);
    const [opened] = useState<string | null>(hull.berthId === null ? 'none' : String(hull.berthId));
    const [berth, setBerth] = useState<string | null>(opened);
    const rows = berths.state.status === 'ok' && berths.state.data.berths.status === 'ok' ? berths.state.data.berths.rows : null;
    return (
        <Modal open onClose={onClose} refusal={refusal} title="Move berth" size="standard" dirty={berth !== opened} confirmDiscard={discardQuestion}
            onSubmit={() => { void run('fleet:move_berth', { userShipId: hull.id, berthId: berth && berth !== 'none' ? Number(berth) : null }, 'Moved.').then((ok) => ok && onClose()); }}
            footer={rows ? footer(busy, onClose, 'Move', 'berth-save') : <ActionButton type="button" variant="ghost" onClick={onClose}>Close</ActionButton>}>
            {berths.state.status === 'loading' ? <BlockSkeleton rows={2} label="Loading berths" /> : rows === null ? <Unavailable what="berths" onRetry={berths.reload} /> : (
                <ChoiceCard name="hull-berth" legend="Berth" hideLegend variant="chip" chipCase="sentence" value={berth} onChange={setBerth}
                    options={[
                        ...rows.map((b) => ({ value: String(b.id), title: `${berthLabel(b)} · ${b.occupants} of ${b.capacity}` })),
                        { value: 'none', title: 'Unassigned', dashed: true },
                    ]} />
            )}
        </Modal>
    );
}

/** A datetime-local value for an instant (the reader's own zone). */
const localValue = (ms: number) => {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function ReserveDialog({ hull, busy, onClose, run, refusal }: DialogProps) {
    const discardQuestion = useDiscardQuestion();
    // The next whole hour, for three hours.
    const [opened] = useState(() => {
        const hour = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
        return { from: localValue(hour), to: localValue(hour + 3 * 3_600_000) };
    });
    const [from, setFrom] = useState(opened.from);
    const [to, setTo] = useState(opened.to);
    return (
        <Modal open onClose={onClose} refusal={refusal} title="Reserve" size="standard" dirty={from !== opened.from || to !== opened.to} confirmDiscard={discardQuestion}
            onSubmit={() => {
                void run('fleet:book', { userShipId: hull.id, holderKind: 'owner_reserved', startsAt: new Date(from).toISOString(), endsAt: new Date(to).toISOString() }, 'Reserved.').then((ok) => ok && onClose());
            }}
            footer={footer(busy, onClose, 'Reserve', 'reserve-save')}>
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="From" required><TextInput type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
                <Field label="To" required><TextInput type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            </div>
        </Modal>
    );
}


/**
 * The operation to ask or book for. With `day`, the operations that overlap that day come first, under its name; each
 * option carries its start so two of one name are told apart.
 */
export function OperationPick({ value, onChange, day = null, label = 'Operation' }: { value: string; onChange: (v: string) => void; day?: { startMs: number; endMs: number; name: string } | null; label?: string }) {
    const { ops, state, retry } = useUpcomingOperations();
    const time = useFleetTime();
    // Withheld is not a failure: the viewer is sent no operations, so there is nothing to pick and nothing to try again.
    if (state === 'withheld') return <p className="text-[13px] text-mute" data-testid="ops-withheld">{"You don't have access to Operations."}</p>;
    if (state === 'unavailable' && ops.length === 0) return <Unavailable what="operations" onRetry={retry} />;
    if (ops.length === 0 && state === 'loading') return <BlockSkeleton rows={1} label="Loading operations" />;
    if (ops.length === 0) return <p className="text-[13px] text-mute">No scheduled operations</p>;
    const overlaps = (o: (typeof ops)[number]) => !!day && Date.parse(o.scheduledStart as string) < day.endMs && Date.parse(o.scheduledEnd as string) > day.startMs;
    const first = ops.filter(overlaps);
    const rest = ops.filter((o) => !overlaps(o));
    const option = (o: (typeof ops)[number]) => <option key={o.id} value={o.id}>{`${o.name} · ${time.short(o.scheduledStart as string)}`}</option>;
    return (
        <Field label={label} required>
            <Select value={value} onChange={(e) => onChange(e.target.value)}>
                <option value="">Select an operation</option>
                {first.length > 0 ? (
                    <>
                        <optgroup label={day?.name ?? ''}>{first.map(option)}</optgroup>
                        {rest.length > 0 && <optgroup label="Other operations">{rest.map(option)}</optgroup>}
                    </>
                ) : rest.map(option)}
            </Select>
            {/* A refresh that failed over a list on hand keeps the list and says so. */}
            {state === 'unavailable' && (
                <div ref={FOCUS_TO_HEADING} role="status" className="mt-1 flex flex-wrap items-center gap-x-3" data-testid="ops-refresh-failed">
                    <span className="text-[12px] text-warn">{"Couldn't refresh."}</span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={retry}>Try again</ActionButton>
                </div>
            )}
        </Field>
    );
}

export function RequestDialog({ hull, busy, onClose, run, refusal }: DialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [op, setOp] = useState('');
    const name = hullTitle(hull);
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Request ${name}`} consequence="Needs the owner's approval." size="standard" dirty={op !== ''} confirmDiscard={discardQuestion}
            onSubmit={() => { if (op) void run('fleet:request_booking', { userShipId: hull.id, operationId: op }, 'Requested.').then((ok) => ok && onClose()); }}
            footer={footer(busy, onClose, 'Request', 'request-save')}>
            <OperationPick value={op} onChange={setOp} />
        </Modal>
    );
}

export function BookDialog({ hull, busy, onClose, run, refusal }: DialogProps) {
    const discardQuestion = useDiscardQuestion();
    const { ops } = useUpcomingOperations();
    const [op, setOp] = useState('');
    const chosen = ops.find((o) => o.id === op);
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Book ${hullTitle(hull)}`} size="standard" dirty={op !== ''} confirmDiscard={discardQuestion}
            onSubmit={() => {
                if (!chosen?.scheduledStart || !chosen.scheduledEnd) return;
                void run('fleet:book', { userShipId: hull.id, holderKind: 'operation', operationId: chosen.id, startsAt: chosen.scheduledStart, endsAt: chosen.scheduledEnd }, 'Booked.').then((ok) => ok && onClose());
            }}
            footer={footer(busy, onClose, 'Book', 'book-save')}>
            <OperationPick value={op} onChange={setOp} />
        </Modal>
    );
}

export function AskDialog({ hull, busy, onClose, run, refusal }: DialogProps) {
    return (
        <Modal open onClose={onClose} refusal={refusal} title="Request pledge" size="confirm"
            onSubmit={() => { void run('fleet:ask_claim', { userShipId: hull.id }, 'Requested.').then((ok) => ok && onClose()); }}
            footer={footer(busy, onClose, 'Request', 'ask-save')}>
            <p className="text-[13.5px] text-ink-2">{hullTitle(hull)}</p>
        </Modal>
    );
}

export function RetireDialog({ hull, standing, busy, onClose, run, refusal }: DialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState<string | null>(null);
    // The words the server checks (hullLabelOf), so the typed name is never refused for a hull with no model. The kit's
    // typed-phrase part arms on the server's own rule (the space and the case ignored); Retire it waits for it.
    const name = retireConfirmName(hull);
    const phrase = useTypedPhrase(name, { match: 'caseless' });
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Retire ${hullTitle(hull)}`} eyebrow="Irreversible" tone="danger" persistent size="standard" dirty={reason !== null} confirmDiscard={discardQuestion}
            consequence={`Removed from all counts. History is kept.${standing === null ? ' Any bookings are cancelled and their bookers notified.' : standing > 0 ? ` ${standing === 1 ? '1 booking is' : `${standing} bookings are`} cancelled and the ${standing === 1 ? 'booker' : 'bookers'} notified.` : ''}`}
            onSubmit={() => { if (reason) void phrase.act(() => run('fleet:retire_hull', { userShipId: hull.id, reason, confirmName: phrase.value }, 'Retired.').then((ok) => ok && onClose())); }}
            footer={footer(busy, onClose, 'Retire ship', 'retire-save', 'danger', phrase.armed)}>
            <div className="flex flex-col gap-4">
                <ChoiceCard name="hull-retire" legend="Reason" legendStyle="label" variant="chip" value={reason} onChange={setReason} required
                    options={[{ value: 'sold', title: 'Sold' }, { value: 'destroyed', title: 'Destroyed' }]} />
                <TypedPhraseField state={phrase} label={`Type ${name} to confirm`} required inputTestId="retire-confirm" />
            </div>
        </Modal>
    );
}
