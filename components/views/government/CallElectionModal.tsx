import React, { useMemo, useState } from 'react';
import { ActionButton, ChoiceCard, Field, Modal, MonoLabel, Select, TextInput } from '../../shared/ui';
import type { GovernmentPosition, GovernmentPositionHolder } from '../../../types';
import ScheduleFields from './ScheduleFields';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import { vacantSeatsOf } from './elections/electionsListModel';
import { Unavailable } from './shell/states';
import {
    ELECTION_TYPE_LABELS, EMPTY_SCHEDULE, WINDOW_KEYS, draftToIso, scheduleProblems,
    type ScheduleDraft, type WindowKey, type WindowProblems,
} from './electionView';

/** What `gov:create_election` takes as `electionData`. A window left blank is not sent. */
export interface NewElection {
    positionId: number;
    title: string;
    electionType: string;
    maxWinners: number;
    minCandidates: number;
    allowRunoff: boolean;
    minVoterTurnoutPct: number | null;
    minVoteThresholdPct: number | null;
    candidacyStart?: string;
    candidacyEnd?: string;
    votingStart?: string;
    votingEnd?: string;
}

/** A regular election fills the office (its holders' seats end at certify); a by-election fills a vacant seat and ends nobody. */
export type ElectionKind = 'election' | 'by-election';

interface CallElectionModalProps {
    /** Every position; only the elected ones are offered. */
    positions: readonly GovernmentPosition[];
    /** Every seat row: the vacant elected offices, for a by-election, are read from these (live seats only). */
    holders?: readonly Pick<GovernmentPositionHolder, 'positionId' | 'endedAt' | 'termEndsAt'>[];
    /** The offices could not be read (the bundle has not landed): none offered is not "no office is filled by election". */
    officesUnread?: boolean;
    /** Read the offices again. */
    onRetryOffices?: () => void;
    /** The clock the live-seat test reads. */
    nowMs?: number;
    /** What the dialog opens on (a vacant office's "Call a by-election" opens on a by-election for it). */
    initialKind?: ElectionKind;
    initialPositionId?: number;
    onClose: () => void;
    /** Creates it. Throws with the server's words on a refusal. */
    onSubmit: (data: NewElection, kind: ElectionKind) => Promise<void>;
}


type FormProblems = WindowProblems & Partial<Record<'title' | 'position' | 'maxWinners' | 'minCandidates' | 'turnout' | 'threshold', string>>;

const CHECKBOX = 'size-4 rounded-sm accent-accent cursor-pointer outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const wholeNumber = (v: string): number | null => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : null);
const percent = (v: string): number | null | 'bad' => {
    if (!v.trim()) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 'bad';
};

/**
 * Call an election, with its schedule. Each window it is given, the clock runs on time; a
 * blank one waits for an electoral officer. Winners cannot exceed the position's seats, and
 * the windows must be in the future and in order: the server refuses the same things.
 */
const CallElectionModal: React.FC<CallElectionModalProps> = ({ positions, holders = [], officesUnread = false, onRetryOffices, nowMs, initialKind = 'election', initialPositionId, onClose, onSubmit }) => {
    const discardQuestion = useDiscardQuestion();
    const [openedAt] = useState(() => nowMs ?? Date.now());
    const vacant = useMemo(() => vacantSeatsOf(positions, holders, nowMs ?? openedAt), [positions, holders, nowMs, openedAt]);
    const [kind, setKind] = useState<ElectionKind>(initialKind);
    const byElection = kind === 'by-election';
    // A by-election offers only the elected offices with an empty seat; a regular election every elected office.
    const elected = useMemo(() => positions.filter((p) => p.fillMethod === 'Elected' && (!byElection || vacant.has(p.id))), [positions, byElection, vacant]);
    const [title, setTitle] = useState('');
    const [openedPosition] = useState<number | ''>(() => (initialPositionId && positions.some((p) => p.id === initialPositionId) ? initialPositionId : ''));
    const [positionId, setPositionId] = useState<number | ''>(openedPosition);
    const [electionType, setElectionType] = useState('SimpleMajority');
    const [maxWinners, setMaxWinners] = useState('1');
    const [minCandidates, setMinCandidates] = useState('2');
    const [allowRunoff, setAllowRunoff] = useState(false);
    const [turnout, setTurnout] = useState('');
    const [threshold, setThreshold] = useState('');
    const [schedule, setSchedule] = useState<ScheduleDraft>(EMPTY_SCHEDULE);
    const [problems, setProblems] = useState<FormProblems>({});
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const dirty = kind !== initialKind || title !== '' || positionId !== openedPosition || electionType !== 'SimpleMajority' || maxWinners !== '1'
        || minCandidates !== '2' || allowRunoff || turnout !== '' || threshold !== '' || WINDOW_KEYS.some((k) => schedule[k] !== EMPTY_SCHEDULE[k]);

    const position = elected.find((p) => p.id === positionId);

    const clear = (key: keyof FormProblems) => setProblems((p) => {
        if (!p[key]) return p;
        const next = { ...p };
        delete next[key];
        return next;
    });

    const submit = async () => {
        const found: FormProblems = {};
        if (!title.trim()) found.title = 'Give it a title.';
        if (!position) found.position = 'Pick an office.';
        const winners = wholeNumber(maxWinners);
        if (winners === null || winners < 1) found.maxWinners = 'At least 1.';
        else if (position && winners > position.maxHolders) {
            found.maxWinners = `${position.name} has ${position.maxHolders} seat${position.maxHolders === 1 ? '' : 's'}.`;
        } else if (position && byElection && winners > (vacant.get(position.id) ?? 0)) {
            const empty = vacant.get(position.id) ?? 0;
            found.maxWinners = `${position.name} has ${empty} empty seat${empty === 1 ? '' : 's'}.`;
        }
        const minimum = wholeNumber(minCandidates);
        if (minimum === null || minimum < 1) found.minCandidates = 'At least 1.';
        const turnoutPct = percent(turnout);
        if (turnoutPct === 'bad') found.turnout = 'Between 0 and 100.';
        const thresholdPct = percent(threshold);
        if (thresholdPct === 'bad') found.threshold = 'Between 0 and 100.';
        const iso = draftToIso(schedule);
        const set = new Set<WindowKey>(WINDOW_KEYS.filter((k) => iso[k] !== null));
        Object.assign(found, scheduleProblems(iso, set, Date.now()));
        setProblems(found);
        if (Object.keys(found).length > 0 || !position || winners === null || minimum === null || turnoutPct === 'bad' || thresholdPct === 'bad') return;

        const data: NewElection = {
            positionId: position.id,
            title: title.trim(),
            electionType,
            maxWinners: winners,
            minCandidates: minimum,
            allowRunoff,
            minVoterTurnoutPct: turnoutPct,
            minVoteThresholdPct: thresholdPct,
        };
        for (const key of set) {
            const at = iso[key];
            if (at) data[key] = at;
        }
        setBusy(true);
        setError(null);
        try {
            await onSubmit(data, kind);
            onClose();
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : 'The election was not created. Try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={byElection ? 'Call a by-election' : 'Call an election'}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy} disabled={elected.length === 0}>{byElection ? 'Call by-election' : 'Call election'}</ActionButton>
                </>
            )}
        >
            <div className="space-y-4">
                {(vacant.size > 0 || initialKind === 'by-election') && (
                    <ChoiceCard<ElectionKind>
                        name="election-kind"
                        legend="What it fills"
                        legendStyle="label"
                        value={kind}
                        onChange={(k) => { setKind(k); setPositionId(''); clear('position'); clear('maxWinners'); }}
                        options={[
                            { value: 'election', title: 'The office', sentence: 'Every seat it wins replaces a holder when it is certified.' },
                            { value: 'by-election', title: 'A vacant seat', sentence: "A by-election fills an empty seat for the rest of its term. Nobody's seat ends." },
                        ]}
                    />
                )}
                <Field label="Title" required error={problems.title}>
                    <TextInput
                        value={title}
                        maxLength={200}
                        autoComplete="off"
                        onChange={(e) => { setTitle(e.target.value); clear('title'); }}
                        disabled={busy}
                    />
                </Field>
                <Field
                    label="Office"
                    required
                    error={problems.position}
                    hint={elected.length === 0 && !officesUnread ? (byElection ? 'No elected office has an empty seat.' : 'No office is filled by election yet.') : undefined}
                >
                    <Select
                        value={positionId === '' ? '' : String(positionId)}
                        onChange={(e) => { setPositionId(e.target.value ? Number(e.target.value) : ''); clear('position'); clear('maxWinners'); }}
                        disabled={busy || elected.length === 0}
                    >
                        <option value="">Select an office</option>
                        {elected.map((p) => {
                            const empty = vacant.get(p.id) ?? 0;
                            return (
                                <option key={p.id} value={p.id}>
                                    {byElection
                                        ? `${p.name} (${empty} empty seat${empty === 1 ? '' : 's'})`
                                        : `${p.name} (${p.maxHolders} seat${p.maxHolders === 1 ? '' : 's'})`}
                                </option>
                            );
                        })}
                    </Select>
                </Field>
                {officesUnread && <Unavailable what="the offices" onRetry={onRetryOffices} className="-mt-2" data-testid="call-offices-unread" />}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Field label="Method">
                        <Select value={electionType} onChange={(e) => setElectionType(e.target.value)} disabled={busy}>
                            {Object.entries(ELECTION_TYPE_LABELS).map(([value, label]) => (
                                <option key={value} value={value}>{label}</option>
                            ))}
                        </Select>
                    </Field>
                    <Field label="Winners" error={problems.maxWinners}>
                        <TextInput
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={position?.maxHolders}
                            value={maxWinners}
                            onChange={(e) => { setMaxWinners(e.target.value); clear('maxWinners'); }}
                            disabled={busy}
                        />
                    </Field>
                    <Field label="Minimum candidates" error={problems.minCandidates}>
                        <TextInput
                            type="number"
                            inputMode="numeric"
                            min={1}
                            value={minCandidates}
                            onChange={(e) => { setMinCandidates(e.target.value); clear('minCandidates'); }}
                            disabled={busy}
                        />
                    </Field>
                    <Field label="Minimum turnout %" error={problems.turnout} hint="Optional">
                        <TextInput
                            type="number"
                            inputMode="decimal"
                            min={0}
                            max={100}
                            step={0.1}
                            value={turnout}
                            onChange={(e) => { setTurnout(e.target.value); clear('turnout'); }}
                            disabled={busy}
                        />
                    </Field>
                    <Field label="Winning threshold %" error={problems.threshold} hint="Optional">
                        <TextInput
                            type="number"
                            inputMode="decimal"
                            min={0}
                            max={100}
                            step={0.1}
                            value={threshold}
                            onChange={(e) => { setThreshold(e.target.value); clear('threshold'); }}
                            disabled={busy}
                        />
                    </Field>
                    <label className="flex items-center gap-2.5 self-end min-h-[44px] text-[13px] text-ink-2 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={allowRunoff}
                            onChange={(e) => setAllowRunoff(e.target.checked)}
                            disabled={busy}
                            className={CHECKBOX}
                        />
                        Allow a runoff
                    </label>
                </div>
                <div className="pt-2 border-t border-line-2 space-y-3">
                    <div>
                        <MonoLabel as="h3" size="sm" tone="accent" weight="bold">Schedule</MonoLabel>
                        <p className="mt-1 text-[12px] text-mute">Blank steps wait for an electoral officer.</p>
                    </div>
                    <ScheduleFields
                        keys={WINDOW_KEYS}
                        values={schedule}
                        onChange={(key, value) => { setSchedule((s) => ({ ...s, [key]: value })); clear(key); }}
                        problems={problems}
                        disabled={busy}
                    />
                </div>
                {error && (
                    <p role="alert" className="flex items-start gap-1.5 text-[12px] text-risk">
                        <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                        <span>{error}</span>
                    </p>
                )}
            </div>
        </Modal>
    );
};

export default CallElectionModal;
