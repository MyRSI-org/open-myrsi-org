import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import { requestInboxRefresh } from '../../../../lib/inboxRefresh';
import type { GovMotionRecord, GovTally } from '../../../../lib/governmentReads';
import type { GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import { ActionButton, Banner, Field, LevelBar, MonoLabel, PageBar, Select, StatusChip, StepRail, type PageCrumb } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import WikiEditor from '../../wiki/WikiEditor';
import { useGovRecord } from '../shell/useGovRecord';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { useOwnActHold } from '../shell/useOwnActHold';
import { liveOfficesOf } from '../shell/govList';
import { SECRECY_LINE } from '../elections/electionRecordModel';
import { DEFAULT_VOTE_HOURS, VOTE_HOURS, eligibleWords, hoursWords, landMotionRecord, motionPassage, motionStatusWord, motionVerbs, turnoutWords } from './motionModel';
import { MY_VOTE_WORDS } from '../legislation/billModel';

/**
 * A motion's record page, read from the strict `gov_motion`, in the bill's shape: the crumbs-only PageBar with the status
 * chip (Raised, Voting, the result), the question in the serif, who raised it and who may vote, the turnout said once ("5 of
 * 7 have voted", in its box), and the result once decided; the rail carries Your vote (the bill's three buttons) and, for
 * gov:manage, Run this motion, both first on a phone, and there is no rail when neither is there. A SECRET motion never
 * shows a tally or the viewer's own choice before it is decided, and its booth carries the honest secrecy line. gov:manage
 * opens the vote (1 to 72 hours), concludes it and cancels it; the member who raised it withdraws it before voting opens.
 * The ONE 404 leaves for the list with a notice; any other failure is said in place; a re-read that fails after a write
 * keeps the record and says it may be out of date.
 */
export interface MotionRecordPageProps {
    motionId: number;
    crumbs: readonly PageCrumb[];
    icon: string;
    bodyClassName: string;
    onGone: () => void;
}

const messageOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);

export default function MotionRecordPage({ motionId, crumbs, icon, bodyClassName, onGone }: MotionRecordPageProps) {
    const relayed = useCallback((d: GovernmentUpdateDetail) => d.kind === 'motion' && (d.id === undefined || d.id === motionId), [motionId]);
    const { state, reloading, stale, reload } = useGovRecord<GovMotionRecord>('gov_motion', String(motionId), landMotionRecord, relayed);
    useEffect(() => { if (state.status === 'gone') onGone(); }, [state.status, onGone]);
    const record = state.status === 'ok' ? state.record : null;
    const word = record ? motionStatusWord(record.motion.status) : null;
    // An act re-reads this record alone; the bundle follows its own government_update signal.
    const after = reload;

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-page="motions" data-gov-record="motion">
            <PageBar
                icon={icon}
                crumbs={[...crumbs, { label: record?.motion.title ?? 'Motion' }]}
                meta={(word || (reloading && record)) ? (
                    <span className="flex items-center gap-2">
                        {word && <StatusChip word={word} size="sm" dot live={word === 'Voting'} data-testid="government-record-status" />}
                        {reloading && record && <span className="text-[12px] text-mute">Syncing</span>}
                    </span>
                ) : undefined}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={`${bodyClassName} px-4 py-4 md:px-8 md:py-5`} data-gov-body="">
                    {state.status === 'loading' && <BlockSkeleton rows={6} label="Loading the motion" className="py-2" />}
                    {state.status === 'error' && (
                        <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="motion-unavailable">
                            <Unavailable words="This motion couldn't be read." onRetry={() => { void reload(); }} />
                        </div>
                    )}
                    {record && stale && !reloading && (
                        <Banner tone="warn" variant="boxed" className="mb-4" data-testid="motion-stale" icon={<i className="fa-solid fa-circle-exclamation" />}
                            title={"Couldn't refresh this motion. What you see may be out of date."}
                            action={<ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void reload(); }}>Try again</ActionButton>} />
                    )}
                    {record && <MotionRecord record={record} onChanged={after} />}
                </div>
            </div>
        </div>
    );
}

function MotionRecord({ record, onChanged }: { record: GovMotionRecord; onChanged: () => Promise<void> }) {
    const { currentUser, hasPermission } = useAuth();
    const { rpcAction } = useData();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const { addToast, confirm } = useNotification();
    const fmt = useFormatDate();
    const nowMs = useNow(30_000).getTime();
    const m = record.motion;
    const canManage = hasPermission('gov:manage');
    const liveOfficeIds = useMemo(() => liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs).map((p) => p.id),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    // Your vote shows as cast from the press and stands until a read that began after it lands, so a re-read that fails never
    // offers the vote again. Your own line alone (the turnout and the tally are the read's); a secret motion holds no choice.
    const ballot = usePendingAct<'for' | 'against' | 'abstain' | 'secret'>({ slice: record, send: rpcAction, fallback: 'Try again.' });
    const cast = ballot.pending.get('vote') ?? null;
    const me: GovMotionRecord['me'] = cast !== null && !record.me.hasVoted ? { hasVoted: true, ...(cast === 'secret' || m.isSecretBallot ? {} : { myVote: cast }) } : record.me;
    const verbs = motionVerbs({ ...record, me }, { id: currentUser?.id, canManage, canParticipate: hasPermission('gov:participate'), liveOfficeIds }, nowMs);
    const [hours, setHours] = useState(DEFAULT_VOTE_HOURS);
    const [busy, setBusy] = useState(false);
    // A stage never moves over the presser's own vote while it is out: a conclusion taken first would leave it uncounted.
    const own = useOwnActHold(onChanged);
    const held = busy || own.held;
    const passage = motionPassage(record);
    const turnout = turnoutWords(record);
    const closed = m.status === 'Voting' && m.closesAt !== null && !(Date.parse(m.closesAt) > nowMs);
    const decided = m.status === 'Passed' || m.status === 'Failed';

    // The record re-reads and shows the result.
    const run = async (fn: () => Promise<unknown>, fail: string) => {
        setBusy(true);
        try {
            await fn();
            await onChanged();
        } catch (err) {
            addToast('Nothing changed', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: messageOf(err, fail) });
            // A refusal can mean the motion moved on in the meantime: read it again so the page stops offering what was refused.
            try { await onChanged(); } catch { /* the toast already says nothing changed */ }
        } finally {
            setBusy(false);
        }
    };
    const vote = async (v: 'for' | 'against' | 'abstain') => {
        if (ballot.pending.has('vote')) return;
        const res = await own.hold((reconcile) => ballot.act({
            key: 'vote', paint: m.isSecretBallot ? 'secret' : v, action: 'gov:cast_motion_vote', payload: { motionId: m.id, vote: v }, reconcile,
        }));
        // The owed vote is resolved quietly on the server: this tab asks for its own inbox again.
        if (res.ok) requestInboxRefresh();
        else addToast('Your vote was not cast', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: res.words });
    };
    const cancel = async () => {
        const yes = await confirm({ title: 'Cancel this motion?', message: 'It is decided by nobody, and any vote cast on it no longer counts.', confirmText: 'Cancel motion', variant: 'danger' });
        if (yes) await run(() => rpcAction('gov:cancel_motion', { motionId: m.id }), 'The motion was not cancelled. Try again.');
    };
    const withdraw = async () => {
        const yes = await confirm({ title: 'Withdraw this motion?', message: 'It comes off the floor and is never voted on. It stays on the record as withdrawn.', confirmText: 'Withdraw motion', variant: 'danger' });
        if (yes) await run(() => rpcAction('gov:withdraw_motion', { motionId: m.id }), 'The motion was not withdrawn. Try again.');
    };
    const conclude = async () => {
        const yes = await confirm({ title: 'Conclude the vote?', message: 'The count is taken now: more for than against passes it.', confirmText: 'Conclude', variant: 'info' });
        if (yes) await run(() => rpcAction('gov:conclude_motion', { motionId: m.id }), 'The vote was not concluded. Try again.');
    };

    const closesWords = m.status === 'Voting' && m.closesAt ? (closed ? 'Voting has closed' : `Closes ${fmt(m.closesAt)}`) : null;
    const runs = verbs.openVote || verbs.conclude || verbs.cancel;
    const hasManage = runs || verbs.withdraw;
    const myVoteShown = m.status === 'Voting' && me.hasVoted;

    // Your vote, the bill's card: the seat it is cast as, For / Against / Abstain as the bill's buttons, the secrecy line.
    const booth = (verbs.vote || myVoteShown) ? (
        <section className="rounded-xl border border-line bg-panel px-4 py-4" aria-labelledby={`motion-vote-${m.id}`} data-testid={verbs.vote ? 'motion-booth' : 'motion-voted'}>
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`motion-vote-${m.id}`}>{verbs.voteAs ? `Your vote · ${verbs.voteAs}` : 'Your vote'}</MonoLabel>
            {verbs.vote ? (
                <>
                    <p className="mt-2 text-[13px] text-ink-2">One vote, cast once.</p>
                    <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label="Cast your vote">
                        <ActionButton variant="ok" className="max-md:min-h-11" disabled={busy} onClick={() => { void vote('for'); }} data-testid="motion-vote-for">For</ActionButton>
                        <ActionButton variant="danger" className="max-md:min-h-11" disabled={busy} onClick={() => { void vote('against'); }} data-testid="motion-vote-against">Against</ActionButton>
                        <ActionButton variant="ghost" className="max-md:min-h-11" disabled={busy} onClick={() => { void vote('abstain'); }} data-testid="motion-vote-abstain">Abstain</ActionButton>
                    </div>
                    {m.isSecretBallot && <p className="mt-3 text-[12px] leading-[1.5] text-mute" data-testid="motion-secrecy">{SECRECY_LINE}</p>}
                </>
            ) : (
                <p className="mt-2 flex items-center gap-2 text-[13.5px] text-ink" data-testid="motion-my-vote">
                    <i className="fa-solid fa-circle-check text-ok" aria-hidden="true" />
                    {/* A secret motion never carries the choice: only that the viewer voted. */}
                    {!m.isSecretBallot && me.myVote ? MY_VOTE_WORDS[me.myVote] : "You've voted."}
                </p>
            )}
        </section>
    ) : null;

    const manage = hasManage ? (
        <section className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="motion-manage">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold">{runs ? 'Run this motion' : 'Your motion'}</MonoLabel>
            {verbs.openVote && (
                <div className="mt-3 flex flex-col gap-2">
                    <Field label="The vote runs for">
                        <Select value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} disabled={held}>
                            {VOTE_HOURS.map((h) => <option key={h} value={h}>{hoursWords(h)}</option>)}
                        </Select>
                    </Field>
                    <ActionButton size="sm" className="self-start max-md:min-h-11" disabled={held} data-testid="motion-vote-open"
                        onClick={() => { void run(() => rpcAction('gov:start_motion_vote', { motionId: m.id, durationHours: hours }), 'The vote did not open. Try again.'); }}>
                        Open the vote
                    </ActionButton>
                </div>
            )}
            {verbs.conclude && (
                <ActionButton size="sm" className="mt-3 max-md:min-h-11" disabled={held} onClick={() => { void conclude(); }} data-testid="motion-conclude">Conclude the vote</ActionButton>
            )}
            {verbs.withdraw && (
                <ActionButton variant="ghost" size="sm" className="mt-3 max-md:min-h-11" disabled={held} icon={<i className="fa-solid fa-arrow-rotate-left text-[11px]" aria-hidden="true" />} onClick={() => { void withdraw(); }} data-testid="motion-withdraw">Withdraw motion</ActionButton>
            )}
            {verbs.cancel && (
                <div className="mt-3.5 border-t border-line-2 pt-3">
                    <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={held} onClick={() => { void cancel(); }} data-testid="motion-cancel">Cancel motion</ActionButton>
                </div>
            )}
        </section>
    ) : null;

    const rail = booth || manage;

    return (
        <div className={cx('grid gap-5', rail && 'lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start')} data-testid="motion-record" data-motion-status={m.status} data-secret={m.isSecretBallot ? '' : undefined} data-rail={rail ? '' : undefined}>
            {/* What the viewer came to do comes first on a phone; from lg it is the rail beside the question. */}
            {rail && (
                <aside className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-start-1" aria-label="Your part in this motion">
                    {booth}
                    {manage}
                </aside>
            )}
            <article className="min-w-0 overflow-hidden rounded-xl border border-line bg-panel lg:col-start-1 lg:row-start-1">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-2 px-4 py-3 sm:px-5">
                    <MonoLabel size="sm" tone="accent" weight="bold">{closesWords ? `Motion · ${closesWords}` : 'Motion'}</MonoLabel>
                    {m.isSecretBallot && (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-line-strong px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-2" data-testid="motion-secret-chip">
                            <i className="fa-solid fa-user-secret text-[10px]" aria-hidden="true" />Secret ballot
                        </span>
                    )}
                </div>
                <div className="flex flex-col gap-4 px-4 py-5 sm:px-6">
                    <StepRail variant="passage" label="Where this motion stands" steps={passage.steps} current={passage.current} done={passage.done} />
                    <p className="font-serif text-[21px] font-semibold leading-snug text-ink sm:text-[23px]" data-testid="motion-title">{m.title}</p>
                    {m.description && typeof m.description === 'object' && (m.description as { type?: unknown }).type ? (
                        <div className="font-serif text-[15px] leading-[1.6] text-ink-2"><WikiEditor content={m.description} editable={false} /></div>
                    ) : typeof m.description === 'string' && m.description.trim() ? (
                        <p className="whitespace-pre-wrap font-serif text-[15px] leading-[1.6] text-ink-2">{m.description}</p>
                    ) : null}
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-mute" data-testid="motion-provenance">
                        <span>{`Raised by ${m.createdBy?.name ?? 'a former member'} · ${fmt.date(m.createdAt)}`}</span>
                        <span aria-hidden="true" className="text-line-strong">|</span>
                        <span>{eligibleWords(record)}{record.voted?.state === 'ok' && record.voted.data.of !== null ? ` · ${record.voted.data.of} eligible` : ''}</span>
                    </p>

                    {m.status === 'Voting' && m.flaggedAt && canManage && (
                        <Banner tone="warn" variant="boxed" icon={<i className="fa-solid fa-triangle-exclamation" />} title="Its vote time ran out" data-testid="motion-flag">
                            Conclude or cancel it.
                        </Banner>
                    )}

                    {/* Turnout while voting, said once: who has voted (never how, for a secret ballot). */}
                    {m.status === 'Voting' && (
                        <div className="flex flex-col gap-3 rounded-xl border border-line bg-panel px-4 py-4 sm:flex-row sm:items-center sm:gap-6" data-testid="motion-turnout">
                            {record.voted?.state === 'unavailable' ? (
                                <Unavailable words="Who has voted couldn't be counted." />
                            ) : (
                                <>
                                    <div className="shrink-0">
                                        <p className="font-mono text-[26px] font-semibold tabular-nums text-ink" aria-hidden="true" data-testid="motion-turnout-words">
                                            {record.voted?.state === 'ok' ? (record.voted.data.of !== null ? `${record.voted.data.count} of ${record.voted.data.of}` : String(record.voted.data.count)) : ''}
                                        </p>
                                        <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-mute" aria-hidden="true">have voted</p>
                                        <p className="sr-only">{turnout}</p>
                                    </div>
                                    <div className="flex min-w-0 flex-1 flex-col gap-2 sm:border-l sm:border-line-2 sm:pl-6">
                                        {/* The turnout as a bar (1j): the kit LevelBar as a share, as the election turnout draws one
                                            with no quorum. Who has voted, never how, so a secret motion shows it too; the words
                                            beside it say the count once. */}
                                        {record.voted?.state === 'ok' && record.voted.data.of !== null && record.voted.data.of > 0 && (
                                            <LevelBar share held={record.voted.data.count} level={record.voted.data.of} words="none" aria-hidden="true" data-testid="motion-turnout-bar" />
                                        )}
                                        {m.isSecretBallot && <p className="font-mono text-[10.5px] uppercase leading-[1.5] tracking-[0.08em] text-mute" data-testid="motion-hidden">Result hidden until the vote closes</p>}
                                        {!m.isSecretBallot && m.tally && <TallyLine tally={m.tally} />}
                                    </div>
                                </>
                            )}
                        </div>
                    )}

                    {/* The result, once decided: it appears, it never counts up. */}
                    {decided && (
                        <div className="flex flex-col gap-3 rounded-xl border border-line bg-well px-4 py-4" data-testid="motion-result">
                            <p className={cx('text-[15px] font-semibold', m.status === 'Passed' ? 'text-ok' : 'text-risk')}>{m.status === 'Passed' ? 'The motion passed' : 'The motion failed'}</p>
                            {m.tally ? <ResultBars tally={m.tally} /> : <Unavailable words="The count couldn't be read." />}
                            {m.concludedAt && <p className="text-[12px] text-mute">{`Decided ${fmt(m.concludedAt)}`}</p>}
                        </div>
                    )}
                    {m.status === 'Cancelled' && <p className="text-[13.5px] text-mute" data-testid="motion-cancelled">This motion was cancelled. Nothing was decided.</p>}
                    {m.status === 'Withdrawn' && <p className="text-[13.5px] text-mute" data-testid="motion-withdrawn">The member who raised this motion withdrew it before voting opened.</p>}
                </div>
            </article>
        </div>
    );
}

function TallyLine({ tally }: { tally: GovTally }) {
    return <p className="font-mono text-[11px] tabular-nums text-ink-2" data-testid="motion-tally">{`${tally.for} for · ${tally.against} against · ${tally.abstain} abstained`}</p>;
}

function ResultBars({ tally }: { tally: GovTally }) {
    const total = tally.for + tally.against + tally.abstain;
    const rows: Array<{ key: string; label: string; n: number; tone: string }> = [
        { key: 'for', label: 'For', n: tally.for, tone: 'bg-ok' },
        { key: 'against', label: 'Against', n: tally.against, tone: 'bg-risk' },
        { key: 'abstain', label: 'Abstained', n: tally.abstain, tone: 'bg-mute' },
    ];
    return (
        <ul className="flex flex-col gap-2" data-testid="motion-tally">
            {rows.map((r) => (
                <li key={r.key} className="grid grid-cols-[80px_minmax(0,1fr)_40px] items-center gap-3 text-[12.5px]">
                    <span className="text-ink-2">{r.label}</span>
                    <span aria-hidden="true" className="block h-2 overflow-hidden rounded-full bg-line">
                        <span className={cx('block h-full rounded-full', r.tone)} style={{ width: total > 0 ? `${(r.n / total) * 100}%` : '0%' }} />
                    </span>
                    <span className="text-right font-mono tabular-nums text-ink">{r.n}</span>
                </li>
            ))}
        </ul>
    );
}
