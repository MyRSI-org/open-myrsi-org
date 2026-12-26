import React, { useEffect, useMemo, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import {
    ActionButton, Banner, Field, MemberAvatar, MemberPeek, Modal, MonoLabel, PageBar, SignedLine, StatusChip, StepRail, TextArea, type PageCrumb,
} from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { formatOpTime } from '../../../../lib/time';
import type { GovElectionCandidate, GovElectionProjection, GovElectionRecord } from '../../../../lib/governmentReads';
import { ElectionStatus } from '../../../../types';
import { useMinWidth } from '../../fleet/useMinWidth';
import VotingBooth from '../VotingBooth';
import ElectionReasonModal, { type ReasonMode } from '../ElectionReasonModal';
import ElectionCertifyModal from '../ElectionCertifyModal';
import {
    FLAG_TITLE, WINDOW_KEYS, WINDOW_LABELS, advanceStep, earlyByMs, editableWindows, entryZoneLabel, flagWords, pendingWindow, pollsHeld, scheduledFor, spanWords,
    standingFlag, zonedTime,
    type WindowKey,
} from '../electionView';
import {
    COUNTED_STATUSES, FORMER_MEMBER, METHOD_WORDS, asElection, boothOf, firstCountDrawn, officerOf, passageOf, rankedCandidates, recordLines, termWords,
} from './electionRecordModel';
import { useElectionRecord } from './useElectionRecord';
import ElectionTurnout from './ElectionTurnout';
import ElectionCount from './ElectionCount';
import ScheduleWindowField from './ScheduleWindowField';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { useOwnActHold } from '../shell/useOwnActHold';

/**
 * The election's record page: ONE page for every gov:view holder (1f's console, 1g's booth, 1h's count), read from
 * the strict `gov_election` (never the bundle, which cannot tell a failed read from a gone record). Each control is
 * on its own permission and the record's own facts, hidden never greyed.
 *   - the booth for a voter (gov:participate) while the polls are open; Change opens a blank ballot until they close,
 *     and is absent once the ballot is sealed (said why) or closed;
 *   - declare and withdraw for gov:participate during Candidacy;
 *   - the officer's controls (gov:electoral_officer): advance, the schedule, cancel, certify, void, never certify,
 *     void or cancel on a contest the officer stands in.
 *   - "If it closed now" only where the server says `me.mayProject`, behind a reveal that seals the officer's ballot;
 *   - the seat-rule blocker before Certify, with Void as the way out (the read's `certifyBlocker`, an officer's alone).
 * A re-read that fails after a write keeps the record and says so; a cast stands as cast until a read confirms it. A
 * Client never reaches Government (the shell refuses one by the Client ROLE ID), and the server refuses every read.
 */
export interface ElectionRecordPageProps {
    electionId: number;
    /** The crumbs before the election's own (Government, Elections). */
    crumbs: readonly PageCrumb[];
    icon: string;
    /** The server's ONE 404: the shell leaves for the list and says so. */
    onGone: () => void;
    /** Opens another election's record (its runoff, or the one it came from). */
    onOpenElection: (id: number) => void;
    /** The page's body column (the shell's one centred column). */
    bodyClassName: string;
}

const messageOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);
const TRY_AGAIN = 'Try again.';
const pct = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;

/** From here the rail stands beside the record (lg); below it the certification moves up into the count. */
const RAIL_BESIDE_PX = 1024;

type Dialog = 'certify' | 'declare' | ReasonMode | null;

export default function ElectionRecordPage({ electionId, crumbs, icon, onGone, onOpenElection, bodyClassName }: ElectionRecordPageProps) {
    const { state, reloading, stale, reload } = useElectionRecord(electionId);

    useEffect(() => { if (state.status === 'gone') onGone(); }, [state.status, onGone]);

    const record = state.status === 'ok' ? state.record : null;
    const word = record?.election.status ?? null;
    const status = word ? <StatusChip word={word} size="sm" dot live={word === 'Voting'} data-testid="government-record-status" /> : null;
    // An act re-reads this record alone; the bundle follows its own government_update signal.
    const after = reload;

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-page="elections" data-gov-record="election">
            <PageBar
                icon={icon}
                crumbs={[...crumbs, { label: record?.election.title ?? 'Election' }]}
                meta={(reloading && record) || status ? (
                    <span className="flex items-center gap-2.5">
                        {status}
                        {reloading && record && <span className="text-[12px] text-mute">Syncing</span>}
                    </span>
                ) : undefined}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={`${bodyClassName} px-4 py-4 md:px-8 md:py-5`} data-gov-body="">
                    {state.status === 'loading' && <BlockSkeleton rows={8} label="Loading the election" className="py-2" />}
                    {state.status === 'error' && (
                        <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="election-unavailable">
                            <Unavailable words="This election couldn't be read." onRetry={() => { void reload(); }} />
                        </div>
                    )}
                    {/* A re-read that failed (after a write, or a relay): the record stays, and says it may be out of date. */}
                    {record && stale && !reloading && (
                        <Banner tone="warn" variant="boxed" className="mb-4" data-testid="election-stale" icon={<i className="fa-solid fa-circle-exclamation" />}
                            title={"Couldn't refresh this election. What you see may be out of date."}
                            action={<ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void reload(); }}>Try again</ActionButton>} />
                    )}
                    {record && <ElectionConsole record={record} onChanged={after} onOpenElection={onOpenElection} />}
                </div>
            </div>
        </div>
    );
}

function ElectionConsole({ record, onChanged, onOpenElection }: { record: GovElectionRecord; onChanged: () => Promise<void>; onOpenElection: (id: number) => void }) {
    const { currentUser, hasPermission } = useAuth();
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const fmt = useFormatDate();
    const nowMs = useNow(30_000).getTime();
    const wide = useMinWidth(RAIL_BESIDE_PX);
    const e = record.election;
    const legacy = asElection(e);
    const when = (iso: string | null | undefined) => zonedTime(iso ?? undefined, fmt.prefs);
    const clock = (iso: string) => formatOpTime(iso, fmt.prefs);

    const [dialog, setDialog] = useState<Dialog>(null);
    const [busy, setBusy] = useState(false);
    const [changing, setChanging] = useState(false);
    const [boothKey, setBoothKey] = useState(0);
    const [projection, setProjection] = useState<GovElectionProjection | null>(null);
    const [statement, setStatement] = useState('');
    const [declareError, setDeclareError] = useState<string | null>(null);
    const discardQuestion = useDiscardQuestion();
    // The record a cast was made on. Until a read lands after it (a new record), the page holds the cast as made, so a
    // re-read that failed never hands the voter a blank ballot again right after "Your vote is in".
    const [castOn, setCastOn] = useState<GovElectionRecord | null>(null);
    const me = castOn === record && !record.me.hasVoted ? { ...record.me, hasVoted: true } : record.me;

    const isOfficer = hasPermission('gov:electoral_officer');
    const canVote = hasPermission('gov:participate');
    const officer = officerOf(record, { id: currentUser?.id, isOfficer });
    const booth = boothOf(me === record.me ? record : { ...record, me }, { canVote }, nowMs);
    const cands = record.candidates.state === 'ok' ? record.candidates.data : null;
    const standingSelf = cands ? cands.some((c) => c.person?.id === currentUser?.id) : false;
    const counted = COUNTED_STATUSES.has(e.status);
    const turnout = record.turnout?.state === 'ok' ? record.turnout.data : null;
    const passage = passageOf(e, { stood: cands ? cands.length : null, turnout, when: (iso) => when(iso), nowMs });
    // Below gov:admin the polls are not closed by hand while the electorate's window runs (hidden, never greyed).
    const step = pollsHeld(legacy, hasPermission('gov:admin'), nowMs) ? null : advanceStep(legacy);
    const reschedule = isOfficer && editableWindows(legacy).length > 0;
    const flag = standingFlag(legacy);
    const flagText = flag ? flagWords(flag, legacy) : null;
    const lines = useMemo(() => recordLines(e), [e]);
    const nominationsOpen = e.status === ElectionStatus.Candidacy && !e.parentElectionId && !e.nominationsClosedAt
        && (!e.candidacyEnd || Date.parse(e.candidacyEnd) > nowMs);
    const blocker = record.certifyBlocker;
    const blocked = blocker?.state === 'ok' && blocker.data ? blocker.data : null;
    const winners = cands ? rankedCandidates(cands).filter((c) => c.isWinner).map((c) => c.person?.name || FORMER_MEMBER) : [];
    // The projection rides the ballot's bars only while the poll it projected is still open.
    const shownProjection = projection && e.status === ElectionStatus.Voting ? projection : null;
    const boothOpen = (booth === 'ballot' || (changing && booth === 'done')) && cands !== null;
    // Once the first count is drawn it is the one list of who stood (names, statements, votes): no second list under it.
    const countList = counted && firstCountDrawn(record);
    // Below lg the certification (and the runoff) sit inside the count, after the tests: the verdict and the officer's one
    // act come before the first count, never under the whole page.
    const certifyInCount = counted && !wide;

    // Your own candidacy, painted over the record until a read that began after the answer lands: your line alone (who stands,
    // how many and the passage are the read's), and neither act is offered again before it.
    const own = usePendingAct<'withdrawn' | 'standing'>({ slice: record, send: rpcAction, fallback: TRY_AGAIN });
    const candidacy = own.pending.get('candidacy') ?? null;
    // The next step waits for the officer's own withdrawal: nominations closed first would leave them on the ballot. (Cancel is
    // not offered in a contest they stand in.)
    const withdrawal = useOwnActHold(onChanged);

    // The record re-reads and shows the result (the status, the passage, the ballot). The control is held to that read:
    // `gov:advance_election` names no stage, so a second press before it would move two.
    const run = async (fn: () => Promise<unknown>, fail: string) => {
        setBusy(true);
        try {
            await fn();
            await onChanged();
        } catch (err) {
            addToast('Nothing changed', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: messageOf(err, fail) });
        } finally {
            setBusy(false);
        }
    };

    const advance = async () => {
        if (!step) return;
        const ahead = earlyByMs(scheduledFor(legacy), new Date().toISOString());
        const votingStartMs = e.votingStart ? Date.parse(e.votingStart) : NaN;
        const opensVotingToo = e.status === ElectionStatus.Candidacy && !e.nominationsClosedAt && !(Number.isFinite(votingStartMs) && votingStartMs > Date.now());
        const onRecord = ahead !== null ? `${spanWords(ahead)} early. Your name goes on the record.` : 'Your name goes on the record.';
        const message = !step.attributed ? 'The ballots are counted again from the start.' : opensVotingToo ? `Voting opens now. ${onRecord}` : onRecord;
        const ok = await confirm({ title: step.title, message, confirmText: step.verb, variant: ahead !== null ? 'warning' : 'info' });
        if (!ok) return;
        await run(() => rpcAction('gov:advance_election', { electionId: e.id }), 'The election did not move on. Try again.');
    };

    const withdraw = async () => {
        const ok = await confirm({ title: 'Withdraw your candidacy?', message: 'Your name comes off the ballot.', confirmText: 'Withdraw', variant: 'warning' });
        if (!ok) return;
        const res = await withdrawal.hold((reconcile) => own.act({
            key: 'candidacy', paint: 'withdrawn', action: 'gov:withdraw_candidacy', payload: { electionId: e.id }, reconcile,
        }));
        if (!res.ok) {
            addToast('Nothing changed', <i className="fa-solid fa-circle-exclamation" />, '', {
                variant: 'error', description: res.words === TRY_AGAIN ? 'Your candidacy was not withdrawn. Try again.' : res.words,
            });
        }
    };

    const declare = async () => {
        setBusy(true);
        setDeclareError(null);
        const res = await own.act({
            key: 'candidacy', paint: 'standing', action: 'gov:declare_candidacy', payload: { electionId: e.id, statement: statement.trim() || null }, reconcile: onChanged,
        });
        setBusy(false);
        if (!res.ok) { setDeclareError(res.words === TRY_AGAIN ? 'Your candidacy was not declared. Try again.' : res.words); return; }
        setDialog(null);
        setStatement('');
    };

    // The schedule in place: one window's write; the record re-reads without the field waiting on it.
    const sendWindow = async (key: WindowKey, iso: string | null) => {
        await rpcAction('gov:update_election', { electionId: e.id, updates: { [key]: iso } });
        void onChanged();
    };

    const ballotWhy = booth === 'sealed'
        ? "Your ballot is sealed because you read the running count, so it can't be changed."
        : null;

    const certification = (
        <Certification
            record={record}
            officer={officer}
            blocked={blocked}
            blockerUnread={blocker?.state === 'unavailable'}
            signer={currentUser?.name ?? ''}
            when={when}
            onCertify={() => setDialog('certify')}
            onVoid={() => setDialog('void')}
            busy={busy}
        />
    );
    const runoffCard = e.runoff ? (
        <section className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="election-runoff">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold">The runoff</MonoLabel>
            <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13.5px]">
                <span className="font-semibold text-ink">{e.runoff.title}</span>
                <span className="text-[12.5px] text-mute" data-testid="election-runoff-status">{e.runoff.status}</span>
            </p>
            {isOfficer && e.runoff.status === ElectionStatus.Draft && (
                <p className="mt-1.5 text-[12.5px] text-mute">Set when its candidacy opens, or open it by hand, on its page.</p>
            )}
            <ActionButton variant="ghost" size="sm" className="mt-3 max-md:min-h-11" trailing={<i className="fa-solid fa-arrow-right text-[11px]" aria-hidden="true" />} onClick={() => onOpenElection(e.runoff?.id ?? 0)}>
                Open the runoff
            </ActionButton>
        </section>
    ) : null;

    return (
        <div className="flex flex-col gap-5" data-testid="election-console" data-election-status={e.status}>
            {/* The record leads with its name, in the serif (as a bill, a motion and an order do); then where it came
                   from and what it is for. The office is named once, in the rules.  */}
            <div className="flex flex-col gap-1.5" data-testid="election-head">
                <p className="font-serif text-[21px] font-semibold leading-snug text-ink sm:text-[23px]" data-testid="election-title">{e.title}</p>
                {e.parent && (
                    <p className="text-[13px] text-mute">
                        {'Runoff for '}
                        <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => onOpenElection(e.parent?.id ?? 0)}>{e.parent.title}</button>
                    </p>
                )}
                {e.description && <p className="max-w-3xl text-[13.5px] leading-[1.55] text-ink-2">{e.description}</p>}
            </div>

            {flagText && (
                <Banner tone="warn" variant="boxed" icon={<i className="fa-solid fa-triangle-exclamation" />} title={FLAG_TITLE} data-testid="election-flag">
                    {isOfficer ? `${flagText.reason} ${flagText.clears}` : flagText.reason}
                </Banner>
            )}

            {/* On a phone: the work (booth, console, count with its certification), then the rail (the officer's controls, the
                rules), then the record. From lg the rail stands beside both. */}
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_1fr] lg:items-start">
                <div className="flex min-w-0 flex-col gap-5 lg:col-start-1 lg:row-start-1">
                    {/* The voter's booth comes first on a phone: what they came to do. */}
                    {(booth === 'ballot' || (changing && booth === 'done')) && cands && (
                        <VotingBooth
                            key={boothKey}
                            electionId={e.id}
                            electionType={e.electionType}
                            officeName={e.office?.name ?? e.title}
                            seats={e.maxWinners}
                            candidates={cands}
                            votingEnd={e.votingEnd}
                            nowMs={nowMs}
                            changing={changing}
                            onCast={() => {
                                setChanging(false);
                                setCastOn(record);
                                void onChanged();
                            }}
                            onKeep={() => setChanging(false)}
                            onPollsClosed={() => { setChanging(false); void onChanged(); }}
                        />
                    )}
                    {((booth === 'done' && !changing) || booth === 'sealed') && (
                        <Banner tone="ok" variant="boxed" className="sf-enter" data-testid="booth-done" role={undefined} icon={<i className="fa-solid fa-circle-check" />}
                            title="Your vote is in"
                            action={booth === 'done' ? (
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { setBoothKey((k) => k + 1); setChanging(true); }} data-testid="booth-change">
                                    Change
                                </ActionButton>
                            ) : undefined}>
                            <p className="m-0" data-testid="booth-done-line">
                                {ballotWhy ?? (e.votingEnd ? `Change it any time before ${when(e.votingEnd)}. After that it's sealed.` : "You can change it until the polls close. After that it's sealed.")}
                            </p>
                        </Banner>
                    )}
                    {booth === 'closed' && (
                        <p className="rounded-xl border border-line bg-panel px-4 py-3.5 text-[13px] text-ink-2" data-testid="booth-closed">
                            {me.hasVoted ? 'Your vote is in. Voting has closed, so it can no longer be changed.' : 'Voting has closed.'}
                        </p>
                    )}
                    {booth === 'unavailable' && (
                        <p className="rounded-xl border border-line bg-panel px-4 py-3.5 text-[13px] text-ink-2" data-testid="booth-unavailable">
                            {"The candidates couldn't be read, so the ballot can't be shown. Try again in a moment."}
                        </p>
                    )}

                    <div className="overflow-hidden rounded-xl border border-line bg-panel">
                        {/* The passage: four stages, the current one in warn with what it measures. */}
                        {e.status !== ElectionStatus.Cancelled && (
                            <div className="border-b border-line-2 px-4 py-4 sm:px-5" data-testid="election-passage">
                                <StepRail variant="passage" label="Where this election stands" steps={passage.steps} current={passage.current} done={passage.done} />
                            </div>
                        )}

                        {record.turnout && (
                            <ElectionTurnout
                                electionId={e.id}
                                turnout={record.turnout}
                                mayProject={record.me.mayProject && e.status === ElectionStatus.Voting}
                                hasVoted={me.hasVoted}
                                sealed={me.sealed}
                                candidates={cands ?? []}
                                thresholdPct={e.minVoteThresholdPct}
                                onProjection={setProjection}
                                onSealed={() => { void onChanged(); }}
                                clock={clock}
                            />
                        )}

                        {counted && <ElectionCount record={record} between={certifyInCount ? <>{certification}{runoffCard}</> : undefined} />}

                        {!boothOpen && !countList && <BallotList
                            record={record}
                            projection={shownProjection}
                            showCounts={counted}
                            declare={nominationsOpen && canVote && !standingSelf && cands !== null && candidacy === null ? () => setDialog('declare') : null}
                            // An electoral officer's filled button is the rail's (Close nominations): standing is their quiet act.
                            declareQuiet={isOfficer}
                            withdraw={e.status === ElectionStatus.Candidacy && standingSelf && canVote && candidacy === null ? () => { void withdraw(); } : null}
                            withdrawn={candidacy === 'withdrawn' ? currentUser?.id ?? null : null}
                            busy={busy}
                        />}
                    </div>

                </div>

                {/* The rail: certification, the officer's controls, the rules as set, what happens if it falls short. */}
                <aside className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1" aria-label="About this election">
                    {!certifyInCount && certification}

                    {isOfficer && (step || officer.cancel || (officer.conflict && !COUNTED_STATUSES.has(e.status))) && (
                        <section aria-labelledby={`run-${e.id}`} className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="election-officer">
                            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`run-${e.id}`}>Run this election</MonoLabel>
                            {step && (
                                <div className="mt-3 flex flex-wrap gap-2">
                                    <ActionButton size="sm" className="max-md:min-h-11" disabled={busy || withdrawal.held} icon={<i className="fa-solid fa-forward text-[11px]" aria-hidden="true" />} onClick={() => { void advance(); }}>
                                        {step.verb}
                                    </ActionButton>
                                </div>
                            )}
                            {/* The danger act stands apart, under a hairline: never beside the next step, never wrapped in after it. */}
                            {officer.cancel && (
                                <div className={cx(step && 'mt-3.5 border-t border-line-2 pt-3', !step && 'mt-3')}>
                                    <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={busy} icon={<i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />} onClick={() => setDialog('cancel')}>
                                        Cancel election
                                    </ActionButton>
                                </div>
                            )}
                            {officer.conflict && !COUNTED_STATUSES.has(e.status) && <p className="mt-3 text-[12.5px] text-mute" data-testid="officer-conflict">{officer.conflict}</p>}
                        </section>
                    )}

                    <Rules record={record} when={when} schedule={reschedule ? { keys: editableWindows(legacy), clears: flag ? pendingWindow(legacy) : null, send: sendWindow } : null} />

                    {!certifyInCount && runoffCard}
                </aside>
                    {lines.length > 0 && (
                        <section aria-labelledby={`record-${e.id}`} className="min-w-0 rounded-xl border border-line bg-panel px-4 py-4 sm:px-5 lg:col-start-1 lg:row-start-2" data-testid="election-record-lines">
                            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`record-${e.id}`}>Record</MonoLabel>
                            <ol className="mt-2.5 flex flex-col gap-1.5">
                                {lines.map((l) => (
                                    <li key={l.key} className="flex flex-col gap-0.5 text-[12.5px] sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                                        <span className="text-ink-2">{l.text}</span>
                                        {l.at && <time dateTime={l.at} className="shrink-0 font-mono text-[11px] text-mute">{when(l.at)}</time>}
                                    </li>
                                ))}
                            </ol>
                        </section>
                    )}
            </div>

            {(dialog === 'cancel' || dialog === 'void') && (
                <ElectionReasonModal
                    mode={dialog}
                    onClose={() => setDialog(null)}
                    onSubmit={async (reason) => {
                        await rpcAction(dialog === 'cancel' ? 'gov:cancel_election' : 'gov:void_election', { electionId: e.id, reason });
                        await onChanged();
                    }}
                />
            )}
            {dialog === 'certify' && (
                <ElectionCertifyModal
                    winners={winners}
                    stampOnly={e.status === ElectionStatus.Concluded}
                    signer={currentUser?.name ?? ''}
                    onClose={() => setDialog(null)}
                    onSubmit={async () => {
                        await rpcAction('gov:certify_results', { electionId: e.id });
                        await onChanged();
                    }}
                />
            )}
            <Modal
                open={dialog === 'declare'}
                onClose={() => { if (!busy) { setDialog(null); setStatement(''); } }}
                title="Stand in this election"
                dirty={statement !== ''}
                confirmDiscard={discardQuestion}
                consequence="Your name goes on the ballot. You can withdraw until nominations close."
                onSubmit={() => { void declare(); }}
                footer={(
                    <>
                        <ActionButton variant="ghost" onClick={() => setDialog(null)} disabled={busy}>Not now</ActionButton>
                        <ActionButton type="submit" loading={busy}>Stand</ActionButton>
                    </>
                )}
            >
                <Field label="Your statement" hint="Optional. Voters read it on the ballot, in your words." error={declareError}>
                    <TextArea value={statement} maxLength={500} rows={4} onChange={(ev) => setStatement(ev.target.value)} disabled={busy} />
                </Field>
            </Modal>
        </div>
    );
}

/**
 * On the ballot: who stands and what they said, before the count (once counted, the first count is the list). While
 * voting no running total shows, except the officer's projection once revealed (bars on these cards).
 */
function BallotList({ record, projection, showCounts, declare, declareQuiet, withdraw, withdrawn, busy }: {
    record: GovElectionRecord;
    projection: GovElectionProjection | null;
    showCounts: boolean;
    declare: (() => void) | null;
    declareQuiet: boolean;
    withdraw: (() => void) | null;
    /** The viewer, whose own withdrawal no read has shown yet: their line says so. */
    withdrawn: number | null;
    busy: boolean;
}) {
    const e = record.election;
    const projected = new Map((projection?.results ?? []).map((r) => [r.candidateId, r.percent]));
    const list: GovElectionCandidate[] | null = record.candidates.state === 'ok'
        ? (showCounts ? rankedCandidates(record.candidates.data) : record.candidates.data)
        : null;
    const voting = e.status === ElectionStatus.Voting;
    return (
        <section aria-labelledby={`ballot-${e.id}`} className="flex flex-col gap-3 px-4 py-5 sm:px-5" data-testid="election-ballot">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`ballot-${e.id}`}>
                    {`${showCounts ? 'Who stood' : 'On the ballot'}${list ? ` · ${list.length}` : ''}`}
                </MonoLabel>
                {voting && <MonoLabel size="xs" tone="faint">{projection ? 'Running totals: you alone see them' : 'Running totals stay hidden until the polls close'}</MonoLabel>}
                {declare && (
                    <ActionButton variant={declareQuiet ? 'ghost' : 'primary'} size="sm" className="max-md:min-h-11" disabled={busy} icon={<i className="fa-solid fa-hand text-[11px]" aria-hidden="true" />} onClick={declare} data-testid="declare">
                        Stand in it
                    </ActionButton>
                )}
                {withdraw && (
                    <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={busy} onClick={withdraw} data-testid="withdraw">
                        Withdraw
                    </ActionButton>
                )}
            </div>
            {!list && <p className="text-[13px] text-mute" data-testid="ballot-unavailable">{"Couldn't read who is standing."}</p>}
            {list && list.length === 0 && <p className="text-[13px] text-mute">Nobody is standing yet.</p>}
            {list && list.length > 0 && (
                <ul className="flex flex-col gap-2.5">
                    {list.map((c) => {
                        const share = showCounts ? null : projected.get(c.id) ?? null;
                        const gone = withdrawn !== null && c.person?.id === withdrawn;
                        const won = c.isWinner === true && (e.status === ElectionStatus.Counted || e.status === ElectionStatus.Concluded);
                        return (
                            <li key={c.id} data-testid="candidate" data-winner={won || undefined} className={cx('grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 rounded-[11px] border px-3.5 py-3 sm:grid-cols-[auto_minmax(0,1fr)_minmax(9rem,30%)]', won ? 'border-ok/30 bg-ok/5' : 'border-line bg-panel-2', gone && 'opacity-60')}>
                                {c.person ? <MemberPeek userId={c.person.id}><MemberAvatar person={c.person} size={36} /></MemberPeek> : <span aria-hidden="true" className="inline-block size-9 rounded-full bg-well" />}
                                <div className="min-w-0">
                                    <p className="flex flex-wrap items-center gap-x-2 text-[14px] font-semibold text-ink">
                                        {c.person?.name || FORMER_MEMBER}
                                        {gone && <span className="font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-mute" data-testid="candidacy-withdrawn">Withdrawn</span>}
                                        {won && <span className="font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-ok">{e.status === ElectionStatus.Concluded ? 'Elected' : 'Won the count'}</span>}
                                    </p>
                                    {c.statement
                                        ? <p className="mt-0.5 font-serif text-[15px] leading-[1.45] text-ink-2">{`"${c.statement}"`}</p>
                                        : <p className="mt-0.5 text-[12.5px] text-faint">No statement given</p>}
                                </div>
                                {share !== null && (
                                    <div className="col-span-2 flex items-center gap-3 sm:col-span-1" data-testid="candidate-count">
                                        <span className="w-12 text-right font-mono text-[13px] font-semibold tabular-nums text-ink">{pct(share)}</span>
                                        <span aria-hidden="true" className="relative block h-1.5 flex-1 overflow-hidden rounded-full bg-well">
                                            <span className={cx('absolute inset-y-0 left-0 rounded-full', won ? 'bg-ok' : 'bg-accent')} style={{ width: `${Math.min(100, share)}%` }} />
                                        </span>
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}

/** A signed act: the name in the frame, the time in the mono foot under it (one line each, never a date broken in two). */
function Signed({ verb, name, at }: { verb: string; name: string; at: string | null }) {
    return (
        <div className="mt-3 flex flex-col gap-1.5">
            <SignedLine variant="framed" verb={verb} name={name} />
            {at && <MonoLabel size="xs" tone="mute" className="tabular-nums" data-testid="signed-at">{at}</MonoLabel>}
        </div>
    );
}

/** Certification (1h's rail): the oath and the signed line, the blocker with Void, or what was signed. */
function Certification({ record, officer, blocked, blockerUnread, signer, when, onCertify, onVoid, busy }: {
    record: GovElectionRecord;
    officer: ReturnType<typeof officerOf>;
    blocked: { code: string; words: string } | null;
    blockerUnread: boolean;
    signer: string;
    when: (iso: string | null | undefined) => string;
    onCertify: () => void;
    onVoid: () => void;
    busy: boolean;
}) {
    const e = record.election;
    const certifiedBy = e.certifiedBy?.name || (e.certifiedAt ? FORMER_MEMBER : null);
    const endedBy = e.actors.ended?.by === 'person' ? (e.actors.ended.person?.name || FORMER_MEMBER) : null;
    const voidButton = (
        <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={busy} icon={<i className="fa-solid fa-ban text-[11px]" aria-hidden="true" />} onClick={onVoid} data-testid="void">
            Void the result
        </ActionButton>
    );

    if (e.status === ElectionStatus.Concluded && e.certifiedAt) {
        return (
            <section className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="election-certified">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold">Certification</MonoLabel>
                <Signed verb="Certified by" name={certifiedBy ?? FORMER_MEMBER} at={when(e.certifiedAt)} />
                <p className="mt-3 text-[12.5px] text-mute">{"A certified result can't be un-certified. A motion is the way to challenge it."}</p>
            </section>
        );
    }
    if ((e.status === ElectionStatus.Void || e.status === ElectionStatus.Cancelled) && (endedBy || e.conclusionReason)) {
        const voided = e.status === ElectionStatus.Void;
        return (
            <section className="rounded-xl border border-risk/30 bg-risk/5 px-4 py-4" data-testid={voided ? 'election-void' : 'election-cancelled'}>
                <MonoLabel as="h3" size="sm" tone="risk" weight="bold">{voided ? 'Void: nobody is seated' : 'Cancelled'}</MonoLabel>
                {endedBy && <Signed verb={voided ? 'Voided by' : 'Cancelled by'} name={endedBy} at={e.concludedAt ? when(e.concludedAt) : null} />}
                {e.conclusionReason && <p className="mt-3 font-serif text-[15px] leading-[1.45] text-ink-2" data-testid="election-reason">{`"${e.conclusionReason}"`}</p>}
            </section>
        );
    }
    if (e.status === ElectionStatus.Concluded && !e.certifiedAt && !e.countedAt && officer.certify) {
        return (
            <section className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="election-certification">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold">Certification</MonoLabel>
                <p className="mt-2 text-[12.5px] text-ink-2">This result was seated when it closed. Certifying it now is a stamp that seats nobody.</p>
                <ActionButton className="mt-3 w-full max-md:min-h-11" disabled={busy} onClick={onCertify}>Certify the result</ActionButton>
            </section>
        );
    }
    if (e.status !== ElectionStatus.Counted) {
        return officer.conflict && e.status === ElectionStatus.Concluded
            ? <p className="text-[12.5px] text-mute" data-testid="certify-conflict">{officer.conflict}</p>
            : null;
    }
    return (
        <section className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="election-certification">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold">Certification</MonoLabel>
            {!officer.officer && <p className="mt-2 text-[13px] text-ink-2" data-testid="certify-waiting">Counted. Waiting for an electoral officer to certify it.</p>}
            {officer.conflict && <p className="mt-2 text-[13px] text-ink-2" data-testid="certify-conflict">{officer.conflict}</p>}
            {/* Blocked: the reason, and Void as the one way out (the banner already says so; nothing repeats it). */}
            {officer.certify && blocked && (
                <div className="mt-3 flex flex-col items-start gap-3" data-testid="certify-blocker" data-code={blocked.code}>
                    <Banner tone="warn" variant="boxed" icon={<i className="fa-solid fa-triangle-exclamation" />} title="This result can't seat anyone yet">{blocked.words}</Banner>
                    {officer.void && voidButton}
                </div>
            )}
            {officer.certify && !blocked && (
                <div className="mt-3 flex flex-col gap-3">
                    <p className="text-[12.5px] leading-[1.5] text-ink-2">Certifying seats the winners. It takes your name and it is final.</p>
                    <figure className="rounded-[10px] border border-line-strong bg-well px-4 py-3.5">
                        <blockquote className="font-serif text-[15.5px] leading-[1.45] text-ink">“I certify this count as accurate and the election as properly conducted.”</blockquote>
                        <figcaption className="mt-2"><MonoLabel size="xs" tone="mute">{signer ? `${signer} · Electoral officer` : 'Electoral officer'}</MonoLabel></figcaption>
                    </figure>
                    {blockerUnread && <p className="text-[12px] text-mute" data-testid="certify-unchecked">{"Couldn't check the seats before you certify. The server checks them when you do."}</p>}
                    <ActionButton className="w-full max-md:min-h-11" disabled={busy} icon={<i className="fa-solid fa-certificate text-[11px]" aria-hidden="true" />} onClick={onCertify} data-testid="certify">
                        Certify the result
                    </ActionButton>
                </div>
            )}
            {officer.void && !blocked && (
                <div className="mt-4 border-t border-line-2 pt-3.5">
                    {/* Faint on purpose: a sub-head inside the card, under the card's accent header (the card-header rule). */}
                    <MonoLabel as="h4" size="xs" tone="faint" weight="bold">{"If it's disputed"}</MonoLabel>
                    <p className="mt-1.5 text-[12.5px] text-ink-2">{"Void it with a written reason and nobody is seated. A certified result can't be un-certified."}</p>
                    <div className="mt-2.5">{voidButton}</div>
                </div>
            )}
        </section>
    );
}

/** The rules as set when it was called: stated before anyone can be surprised by them. The office is named here. */
interface ScheduleEdit {
    /** The windows still ahead: the only ones an officer may move. */
    keys: readonly WindowKey[];
    /** A flagged election's pending window: a new time there clears the flag. */
    clears: WindowKey | null;
    send: (key: WindowKey, iso: string | null) => Promise<unknown>;
}

function Rules({ record, when, schedule: edit }: { record: GovElectionRecord; when: (iso: string | null | undefined) => string; schedule: ScheduleEdit | null }) {
    const e = record.election;
    // The four windows as stored: a blank one waits for a person.
    const schedule = WINDOW_KEYS.flatMap((k) => (e[k] ? [[k, e[k]] as [WindowKey, string]] : []));
    const office = e.office ? `${e.office.name}${e.office.abolished ? ' (abolished)' : ''}` : 'None on record';
    const rows: Array<[string, string]> = [
        ['Office', office],
        ['Method', METHOD_WORDS[e.electionType] ?? e.electionType],
        ['Seats', String(e.maxWinners)],
        ['Minimum candidates', String(e.minCandidates)],
        ['Quorum', e.minVoterTurnoutPct === null ? 'None' : pct(e.minVoterTurnoutPct)],
        ['To win', e.minVoteThresholdPct === null ? 'Most votes' : pct(e.minVoteThresholdPct)],
        ['Runoff', e.allowRunoff ? `Top ${e.runoffTopN}` : 'Off'],
        ...(e.isByElection && e.remainingTermDays !== null ? [['Term', termWords(e.remainingTermDays)] as [string, string]] : []),
    ];
    const decided = COUNTED_STATUSES.has(e.status) || e.status === ElectionStatus.Cancelled;
    return (
        <>
            <section aria-labelledby={`rules-${e.id}`} className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="election-rules">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`rules-${e.id}`}>The rules of this election</MonoLabel>
                <dl className="mt-3 flex flex-col gap-1.5">
                    {rows.map(([k, v]) => (
                        <div key={k} className="flex items-baseline justify-between gap-4">
                            <dt className="shrink-0 font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute">{k}</dt>
                            <dd className={cx('min-w-0 text-right font-mono text-[12px] font-semibold tabular-nums break-words', k === 'Office' && e.office?.abolished ? 'text-risk' : 'text-ink')} data-testid={k === 'Office' ? 'election-office' : undefined}>{v}</dd>
                        </div>
                    ))}
                </dl>
                {e.isByElection && <p className="mt-3 text-[12.5px] leading-[1.5] text-ink-2">A by-election fills a vacant seat for the rest of its term and ends nobody else&apos;s.</p>}
                {e.createdBy && <p className="mt-2.5 text-[12px] text-mute">Called by {e.createdBy.name || FORMER_MEMBER}</p>}
            </section>
            <section aria-labelledby={`schedule-${e.id}`} className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="election-schedule">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`schedule-${e.id}`}>The schedule</MonoLabel>
                {edit ? <ScheduleEditor record={record} edit={edit} when={when} /> : schedule.length > 0 ? (
                    <dl className="mt-3 flex flex-col gap-1.5">
                        {schedule.map(([k, v]) => (
                            <div key={k} className="flex flex-col gap-0.5">
                                <dt className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute">{WINDOW_LABELS[k]}</dt>
                                <dd className="font-mono text-[12px] tabular-nums text-ink">{when(v)}</dd>
                            </div>
                        ))}
                    </dl>
                ) : <p className="mt-2 text-[12.5px] text-ink-2">No times are set. Each step waits for an electoral officer.</p>}
            </section>
            {e.minVoterTurnoutPct !== null && !decided && (
                <Banner tone="warn" variant="boxed" data-testid="election-falls-short" role={undefined} title="What if it falls short">
                    Below quorum at close, the result is void and the seat stays vacant. Nobody is seated for leading.
                </Banner>
            )}
        </>
    );
}

/**
 * The schedule for an electoral officer. The windows still ahead are fields that save themselves; a window already passed
 * stays as the record, and one never set is left out.
 */
function ScheduleEditor({ record, edit, when }: { record: GovElectionRecord; edit: ScheduleEdit; when: (iso: string | null | undefined) => string }) {
    const e = record.election;
    const zone = entryZoneLabel();
    const stored = { candidacyStart: e.candidacyStart, candidacyEnd: e.candidacyEnd, votingStart: e.votingStart, votingEnd: e.votingEnd };
    return (
        <div className="mt-3 flex flex-col gap-3" data-testid="election-schedule-edit">
            {zone && <p className="text-[12px] text-mute" data-testid="schedule-zone">Times in {zone}</p>}
            {WINDOW_KEYS.map((k) => (edit.keys.includes(k)
                ? <ScheduleWindowField key={k} electionId={e.id} windowKey={k} stored={stored} clearsFlag={edit.clears === k} send={edit.send} />
                : e[k] ? (
                    <div key={k} className="flex flex-col gap-0.5">
                        <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute">{WINDOW_LABELS[k]}</span>
                        <span className="font-mono text-[12px] tabular-nums text-ink">{when(e[k])}</span>
                    </div>
                ) : null))}
        </div>
    );
}
