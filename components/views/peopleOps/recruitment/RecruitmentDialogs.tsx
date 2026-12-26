import React, { useEffect, useState } from 'react';
import { ActionButton, Field, Modal, Select, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import type { CaseSource } from '../../../../lib/peopleOps';
import type { CaseDecideFacts } from '../../../../lib/hireFollowUps';
import { answerDataOf, codeOf, wordsOf } from '../peopleOpsClient';
import { ADD_SOURCES, SOURCE_WORDS, capacityWords, cooldownWords } from './recruitmentModel';
import { AcceptFields, AcceptOutcome, DeclineFields, type DecideRead } from './DecideParts';
import {
    NO_PLACEMENT, acceptAnswerOf, acceptMissedWords, acceptPayloadOf, acceptToastWords, declinePayloadOf, declineToastWords, firstNameOf, placementPermsOf,
    offeredLists, offeredPlacement, type AcceptAnswer, type PlacementChoice, placementNames, type PlacementLists,
} from './decideModel';

/**
 * Recruitment's dialogs. Each says what it does before the click: the Decline dialog the date they may apply again, the
 * Accept dialog the seat it takes and, for a member moving, the position they leave and that the backfill is asked, never
 * published. A refusal is the server's own words. Accept and Decline are the case file's Decide box in a dialog: the same
 * form parts, payload and words (DecideParts, decideModel), the placement, the org's onboarding, the sponsor and what the
 * accept did not do included.
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;
const NOTES_MAX = 4000;
const count = (n: number, max: number) => `${n.toLocaleString('en-GB')} / ${max.toLocaleString('en-GB')}`;
const Refusal = ({ words }: { words: string | null }) =>
    words ? <p role="alert" className="text-[12.5px] text-risk" data-testid="recruitment-dialog-refusal">{words}</p> : null;

/** Who a dialog is about, as the card holds them. */
export interface DialogApplicant {
    caseId: string;
    name: string;
    /** The stage the decider saw (the compare-and-set's base). */
    stageId: string | null;
}

// ── Decline ────────────────────────────────────────────────────────────────────────

export interface DeclineDialogProps {
    open: boolean;
    applicant: DialogApplicant | null;
    /** The org's cooldown in days, or null when it is not this viewer's to read (the date is said after). */
    cooldownDays: number | null;
    now: number;
    act: Act;
    onDone: (words: string) => void;
    onClose: () => void;
}

export function DeclineDialog({ open, applicant, cooldownDays, now, act, onDone, onClose }: DeclineDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [shown, setShown] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const short = reason.trim().length < 1;
    const close = () => { setReason(''); setShown(''); setRefusal(null); onClose(); };
    const submit = async () => {
        if (!applicant || short || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            const res = answerDataOf(await act('hr:decline_application', declinePayloadOf(applicant, reason, shown)));
            setReason('');
            setShown('');
            onDone(declineToastWords(res));
        } catch (err) {
            setRefusal(wordsOf(err, "That wasn't declined. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open && applicant !== null} onClose={close} size="standard" tone="warn"
            title={applicant ? `Decline ${applicant.name}?` : 'Decline'}
            consequence="It closes. You write the line they read; the reason stays with staff."
            dirty={(reason !== '' || shown !== '') && !busy} confirmDiscard={discardQuestion} onSubmit={() => { void submit(); }} data-testid="decline-dialog"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="danger" type="submit" loading={busy} disabled={short} data-testid="decline-dialog-submit">{applicant ? `Decline ${firstNameOf(applicant.name)}` : 'Decline'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-3">
                <DeclineFields ids="decline-dialog" reason={reason} onReason={setReason} shown={shown} onShown={setShown} cooldown={cooldownWords(cooldownDays, now)} />
                <Refusal words={refusal} />
            </div>
        </Modal>
    );
}

// ── Accept ─────────────────────────────────────────────────────────────────────────

export interface HeldPosition { id: number; name: string }
export interface AcceptDialogProps {
    open: boolean;
    applicant: (DialogApplicant & { internal: boolean; hasAccount: boolean; positions: readonly HeldPosition[] }) | null;
    /** The org's members and limit (orgMeta), for the seat line. */
    memberCount: number | null | undefined;
    memberLimit: number | null | undefined;
    act: Act;
    /** Post a vacancy for the position left (the backfill's one route); absent: the question has no button. */
    onAdvertise?: () => void;
    onDone: (words: string) => void;
    onClose: () => void;
    /** The viewer holds this permission: the placement's parts are offered only to those who set them. Absent: none. */
    can?: (permission: string) => boolean;
    /** The org's units, ranks and clearance levels, for the placement. */
    lists?: PlacementLists;
    /** The Decide box's facts (people_case's `decide`): the org's onboarding and the sponsor. Absent: not said. */
    loadDecide?: (caseId: string) => Promise<CaseDecideFacts | null>;
    /** Opens the org's onboarding settings (hr:admin's). */
    onChangeOnboarding?: () => void;
    now?: number;
}

interface Backfill { positionId: number; positionName: string | null }
const NO_LISTS: PlacementLists = { units: [], ranks: [], clearances: [] };
const NO_ONE = () => false;

export function AcceptDialog({ open, applicant, memberCount, memberLimit, act, onAdvertise, onDone, onClose, can = NO_ONE, lists = NO_LISTS, loadDecide, onChangeOnboarding, now }: AcceptDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const [vacate, setVacate] = useState('');
    const [placement, setPlacement] = useState<PlacementChoice>(NO_PLACEMENT);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [backfill, setBackfill] = useState<Backfill | null>(null);
    const [result, setResult] = useState<{ answer: AcceptAnswer; names: ReturnType<typeof placementNames>; sponsorName: string | null } | null>(null);
    const [decideNonce, setDecideNonce] = useState(0);
    const [decideRead, setDecideRead] = useState<{ key: string; read: DecideRead } | null>(null);
    const [stamp] = useState(() => Date.now());
    const caseId = open ? applicant?.caseId ?? null : null;
    // The Decide box's facts, read when the dialog opens on an applicant (never while it is shut); keyed, so a read for
    // another applicant or an earlier try is never shown as this one's.
    const decideKey = caseId && loadDecide ? `${caseId}:${decideNonce}` : null;
    useEffect(() => {
        if (!decideKey || !caseId || !loadDecide) return undefined;
        let live = true;
        loadDecide(caseId).then(
            (facts) => { if (live) setDecideRead({ key: decideKey, read: { status: 'ready', facts } }); },
            () => { if (live) setDecideRead({ key: decideKey, read: { status: 'failed' } }); },
        );
        return () => { live = false; };
    }, [decideKey, caseId, loadDecide]);
    const decide: DecideRead | null = !decideKey ? null : decideRead && decideRead.key === decideKey ? decideRead.read : { status: 'loading' };
    const close = () => { setVacate(''); setPlacement(NO_PLACEMENT); setRefusal(null); setBackfill(null); setResult(null); onClose(); };
    const internal = applicant?.internal === true;
    const perms = placementPermsOf(can);
    // Accept waits for the facts it says (the probation, the sponsor) while they are read; a failed read says so, with Try again.
    const reading = decide?.status === 'loading';
    // Only what the viewer may place is offered (the clearance up to the facts' ceiling), and only that is sent.
    const offered = offeredLists(lists, decide?.status === 'ready' ? decide.facts : null);
    const submit = async () => {
        if (!applicant || busy || reading) return;
        setBusy(true);
        setRefusal(null);
        try {
            const sent = offeredPlacement(offered, placement);
            const answer = acceptAnswerOf(answerDataOf(await act('hr:accept_application', acceptPayloadOf(applicant, { vacate, placement: sent, perms }))));
            const names = placementNames(offered, sent, perms);
            const sponsorName = decide?.status === 'ready' && decide.facts?.sponsor?.userId === answer.sponsorUserId ? decide.facts.sponsor.name : null;
            // What did not land, and a part that was already so, are said where the accept was made (never a toast alone).
            const missed = acceptMissedWords(answer).length > 0 || answer.unchanged.length > 0;
            onDone(acceptToastWords(answer));
            if (answer.backfill) {
                // The position left is vacant now; the question is asked here, and nothing is published for the org.
                setBackfill(answer.backfill);
                if (missed) setResult({ answer, names, sponsorName });
            } else if (missed) {
                // What did not land is said in words where the accept was made, never in a toast alone.
                setResult({ answer, names, sponsorName });
            } else {
                setVacate('');
                setPlacement(NO_PLACEMENT);
                onClose();
            }
        } catch (err) {
            const code = codeOf(err);
            setRefusal(wordsOf(err, code === 'HIRE_AT_CAP' ? 'The organisation is at its member limit.' : "That wasn't accepted. Try again."));
        } finally {
            setBusy(false);
        }
    };

    if (backfill) {
        const name = backfill.positionName ?? 'The position they left';
        return (
            <Modal
                open={open} onClose={close} size="standard" title={`${name} is vacant now`}
                consequence="Nothing has been advertised. Post a vacancy if you want it filled."
                data-testid="accept-backfill"
                footer={(
                    <>
                        <ActionButton variant="ghost" onClick={close} data-testid="accept-backfill-later">Not now</ActionButton>
                        {onAdvertise && <ActionButton variant="primary" onClick={() => { close(); onAdvertise(); }} data-testid="accept-backfill-advertise">Post a vacancy</ActionButton>}
                    </>
                )}
            >
                <div className="flex flex-col gap-3">
                    {result && <AcceptOutcome ids="accept-dialog" answer={result.answer} names={result.names} sponsorName={result.sponsorName} />}
                    <p className="text-[13px] text-ink-2">Advertise the backfill?</p>
                </div>
            </Modal>
        );
    }

    if (result) {
        return (
            <Modal
                open={open} onClose={close} size="standard" title="Accepted"
                consequence="The decision stands. What did not happen is listed here."
                data-testid="accept-result-dialog"
                footer={<ActionButton variant="primary" onClick={close} data-testid="accept-result-done">Done</ActionButton>}
            >
                <AcceptOutcome ids="accept-dialog" answer={result.answer} names={result.names} sponsorName={result.sponsorName} />
            </Modal>
        );
    }

    const name = applicant ? firstNameOf(applicant.name) : 'them';
    return (
        <Modal
            open={open && applicant !== null} onClose={close} size="standard"
            title={applicant ? `Accept ${applicant.name}?` : 'Accept'}
            dirty={vacate !== '' || placement.unitId !== '' || placement.rankId !== '' || placement.clearanceId !== ''}
            confirmDiscard={discardQuestion}
            consequence={internal ? 'They move into the opening, and the application closes as accepted.' : 'They join as a member, and the application closes as accepted.'}
            onSubmit={() => { void submit(); }} data-testid="accept-dialog"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={reading} data-testid="accept-dialog-submit">{applicant ? `Accept ${name}` : 'Accept'}</ActionButton>
                </>
            )}
        >
            {applicant && (
                <div className="flex flex-col gap-3">
                    <AcceptFields
                        ids="accept-dialog" name={name} subject={applicant}
                        capacity={capacityWords({ internal, hasAccount: applicant.hasAccount, count: memberCount, limit: memberLimit })}
                        positions={applicant.positions} vacate={vacate} onVacate={setVacate}
                        perms={perms} lists={lists} placement={placement} onPlacement={setPlacement}
                        decide={decide} onRetryDecide={() => setDecideNonce((n) => n + 1)} onChangeOnboarding={onChangeOnboarding} now={now ?? stamp}
                    />
                    <Refusal words={refusal} />
                </div>
            )}
        </Modal>
    );
}

// ── Add applicant ──────────────────────────────────────────────────────────────────

export interface AddApplicantSheetProps {
    open: boolean;
    /** The open vacancies an applicant may be filed against. */
    openings: ReadonlyArray<{ id: string; title: string }>;
    act: Act;
    onDone: () => void;
    onClose: () => void;
}

export function AddApplicantSheet({ open, openings, act, onDone, onClose }: AddApplicantSheetProps) {
    const discardQuestion = useDiscardQuestion();
    const [name, setName] = useState('');
    const [handle, setHandle] = useState('');
    const [source, setSource] = useState<CaseSource>('discord');
    const [vacancyId, setVacancyId] = useState('');
    const [statement, setStatement] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const dirty = name !== '' || handle !== '' || statement !== '' || source !== 'discord' || vacancyId !== '';
    const reset = () => { setName(''); setHandle(''); setSource('discord'); setVacancyId(''); setStatement(''); setRefusal(null); };
    const close = () => { reset(); onClose(); };
    const missing = name.trim() === '' || handle.trim() === '';
    const submit = async () => {
        if (missing || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            await act('hr:add_applicant', {
                name: name.trim(), rsiHandle: handle.trim(), source, vacancyId: vacancyId || null, statement: statement.trim() || undefined,
            });
            reset();
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "They weren't added. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open} onClose={close} size="standard" title="Add applicant"
            consequence="They start on the first stage, with you as their recruiter."
            dirty={dirty && !busy} confirmDiscard={discardQuestion} onSubmit={() => { void submit(); }} data-testid="add-applicant"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={missing} data-testid="add-applicant-submit">Add applicant</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-3">
                <Field label="Name" required>
                    <TextInput value={name} maxLength={100} onChange={(e) => setName(e.target.value)} data-testid="add-applicant-name" />
                </Field>
                <Field label="RSI handle" required hint="Their exact handle. An account with it is linked.">
                    <TextInput value={handle} maxLength={60} onChange={(e) => setHandle(e.target.value)} data-testid="add-applicant-handle" />
                </Field>
                <Field label="Where they came from">
                    <Select value={source} onChange={(e) => setSource(e.target.value as CaseSource)} data-testid="add-applicant-source">
                        {ADD_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_WORDS[s]}</option>)}
                    </Select>
                </Field>
                {openings.length > 0 && (
                    <Field label="Opening">
                        <Select value={vacancyId} onChange={(e) => setVacancyId(e.target.value)} data-testid="add-applicant-opening">
                            <option value="">No opening</option>
                            {openings.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                        </Select>
                    </Field>
                )}
                <Field label="Notes" aside={count(statement.length, NOTES_MAX)}>
                    <TextArea rows={3} value={statement} maxLength={NOTES_MAX} onChange={(e) => setStatement(e.target.value)} data-testid="add-applicant-notes" />
                </Field>
                <Refusal words={refusal} />
            </div>
        </Modal>
    );
}
