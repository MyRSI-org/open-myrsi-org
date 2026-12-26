import React, { useMemo, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useGovernment } from '../../../contexts/GovernmentContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useNow } from '../../../hooks/useNow';
import { requestInboxRefresh } from '../../../lib/inboxRefresh';
import { BILL_STALL_DAYS } from '../../../lib/governmentClock';
import type { GovActLink, GovBillRecord } from '../../../lib/governmentReads';
import { ActionButton, DivisionGrid, Field, MemberChip, MonoLabel, Select, SignedLine, StatusChip, StepRail, TextArea } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { usePendingAct } from '../../shared/ui/surface/usePendingAct';
import { useSentWords } from '../../shared/ui/surface/useSentWords';
import WikiEditor from '../wiki/WikiEditor';
import { liveOfficesOf } from './shell/govList';
import { Unavailable } from './shell/states';
import { useOwnActHold } from './shell/useOwnActHold';
import ReasonDialog from './shell/ReasonDialog';
import { ACTS_CUT_WORDS, useActsInForce } from './legislation/useActsInForce';
import ChamberDivision from './legislation/ChamberDivision';
import {
    IN_FORCE, MY_VOTE_WORDS, VOTE_WORDS, billPassage, billVerbs, chainWords, dayWords, daysVoting, divisionCells, myVoteOf, parentWords,
    repealReasonWords,
} from './legislation/billModel';

/**
 * The bill's record, the body of legislation/BillRecordPage.tsx. ONE page for every gov:view holder.
 *   - the passage rail (Draft, Proposed, Debate, Voting filled to the seats that have voted, then the decision, drawn in
 *     its own hue when the bill fell or the act was repealed since);
 *   - the bill's text in the serif, and where it came from; while it can still pass, the one line that says who may veto it;
 *   - the division, by seat, in public: every seat of every office that votes on bills, empty and vacant seats
 *     drawn, and the votes counted from seats since left, said so.
 *   - the veto with its reason, the repeal with its reason, and the amend and repeal chain, each act linked and struck
 *     through when repealed.
 *   - the debate (comments): anyone who reads the bill adds one (folded behind one link once it is decided); gov:manage
 *     removes one;
 *   - the rail: Your vote (a live voting seat, while Voting; cast once, the owed vote resolved quietly) and the verbs
 *     on their own gates (the author's Draft: edit, propose from a proposing seat; gov:manage: debate, the vote,
 *     conclude, repeal; a veto seat: veto), first on a phone; then the honest limit while it is or may become an act.
 * Every control is hidden, never greyed, for a viewer without it; the server decides again and its refusal is said.
 */
export interface LegislationDetailViewProps {
    record: GovBillRecord;
    /** Re-read the record after a write (and the bundle). */
    onChanged: () => Promise<void>;
    onOpenBill: (id: number) => void;
    /** Edit opens the bill's own page in edit mode (its record's `form=edit`). */
    onEdit: () => void;
    /** The draft was discarded, so the page leaves (for the list); without it the record reads again (gone). */
    onDiscarded?: () => void;
}

const messageOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);
const COMMENT_MAX = 2000;

type Dialog = 'veto' | 'repeal' | null;

const LegislationDetailView: React.FC<LegislationDetailViewProps> = ({ record, onChanged, onOpenBill, onEdit, onDiscarded }) => {
    const { currentUser, hasPermission } = useAuth();
    const { rpcAction } = useData();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const { addToast, confirm } = useNotification();
    const fmt = useFormatDate();
    const nowMs = useNow(60_000).getTime();
    const b = record.bill;
    const date = (iso: string | null | undefined) => (iso ? fmt.date(iso) : '');

    const offices = useMemo(() => liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    const canManage = hasPermission('gov:manage');
    const verbs = billVerbs(b, { id: currentUser?.id, canManage, offices });
    const division = record.division?.state === 'ok' ? record.division.data : null;
    // Your vote shows as cast from the press, over this record, and stands until a read that began after it lands (a re-read
    // that fails, or one whose division could not be read, never offers the vote again). It is your own line alone: the division, the tally and the passage are the read's.
    const ballot = usePendingAct<'for' | 'against' | 'abstain'>({ slice: record, send: rpcAction, fallback: 'Try again.' });
    const [cast, setCast] = useState<'for' | 'against' | 'abstain' | null>(null);
    const myVote = myVoteOf(division, currentUser?.id) ?? ballot.pending.get('vote') ?? (division === null ? cast : null);
    const passage = billPassage(b.status, division);
    const [dialog, setDialog] = useState<Dialog>(null);
    const [busy, setBusy] = useState(false);
    // A stage never moves over the presser's own vote while it is out: a conclusion taken first would leave it uncounted.
    const own = useOwnActHold(onChanged);
    const held = busy || own.held;
    const [comment, setComment] = useState('');
    const [commenting, setCommenting] = useState(false);
    const comments = record.comments.state === 'ok' ? record.comments.data.rows : null;
    const ownComments = useMemo(() => (comments ?? []).filter((c) => c.person?.id === currentUser?.id).map((c) => c.content), [comments, currentUser?.id]);
    const post = useSentWords({
        slice: record,
        own: ownComments,
        send: (content) => rpcAction('gov:add_legislation_comment', { legislationId: b.id, content }),
        reconcile: onChanged,
        fallback: 'Try again.',
    });
    const vetoOffices = governmentPositions.filter((p) => p.canVetoLegislation === true).map((p) => p.name);
    const inForce = IN_FORCE.has(b.status);
    // A bill withdrawn by its author ends there: its debate is history, as a decided bill's is.
    const decided = inForce || ['Failed', 'Vetoed', 'Repealed', 'Withdrawn'].includes(b.status);
    // The honest limit is said of an act, or of a bill that may become one; never of one that fell, was withdrawn or repealed.
    const mayBeAct = !['Failed', 'Vetoed', 'Repealed', 'Withdrawn'].includes(b.status);
    const stalledDays = b.stalled ? daysVoting(b.votingStart, nowMs) : null;

    // The record re-reads and shows the result.
    const run = async (fn: () => Promise<unknown>, fail: string) => {
        setBusy(true);
        try {
            await fn();
            await onChanged();
        } catch (err) {
            addToast('Nothing changed', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: messageOf(err, fail) });
            // A refusal can mean the bill moved on in the meantime: read it again so the page stops offering what was refused.
            try { await onChanged(); } catch { /* the toast already says nothing changed */ }
        } finally {
            setBusy(false);
        }
    };

    const step = (action: string, title: string, message: string, verb: string) => async () => {
        const yes = await confirm({ title, message, confirmText: verb, variant: 'info' });
        if (yes) await run(() => rpcAction(action, { legislationId: b.id }), 'The bill did not move on. Try again.');
    };

    const vote = async (v: 'for' | 'against' | 'abstain') => {
        if (!verbs.voteFrom || ballot.pending.has('vote')) return;
        const positionId = verbs.voteFrom.id;
        const res = await own.hold((reconcile) => ballot.act({
            key: 'vote', paint: v, action: 'gov:cast_legislation_vote', payload: { legislationId: b.id, positionId, vote: v }, reconcile,
        }));
        // The owed vote is resolved quietly on the server: this tab asks for its own inbox again.
        if (res.ok) { setCast(v); requestInboxRefresh(); } else addToast('Your vote was not cast', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: res.words });
    };

    const addComment = async () => {
        const text = comment.trim();
        if (!text || post.busy) return;
        setComment('');
        const refused = await post.say(text);
        if (refused === null) return;
        setComment(text);
        addToast('Your comment was not posted', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: refused });
    };

    const removeComment = async (id: number) => {
        const yes = await confirm({ title: 'Remove this comment?', message: 'It comes off the debate for everyone.', confirmText: 'Remove', variant: 'danger' });
        if (yes) await run(() => rpcAction('gov:delete_legislation_comment', { commentId: id }), 'The comment was not removed. Try again.');
    };

    // The author's own Draft discarded, behind a confirm; the record is gone, so the page leaves for the list.
    const discard = async () => {
        const yes = await confirm({ title: 'Discard this draft?', message: 'It is gone for good. Nobody else ever saw it.', confirmText: 'Discard draft', variant: 'danger' });
        if (!yes) return;
        setBusy(true);
        try {
            await rpcAction('gov:discard_legislation', { legislationId: b.id });
        } catch (err) {
            addToast('Nothing changed', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: messageOf(err, 'The draft was not discarded. Try again.') });
            try { await onChanged(); } catch { /* the toast already says nothing changed */ }
            setBusy(false);
            return;
        }
        setBusy(false);
        addToast('Draft discarded', <i className="fa-solid fa-check" />, '', { variant: 'success' });
        if (onDiscarded) onDiscarded(); else await onChanged();
    };

    // The author's own Proposed bill taken off the floor, behind a confirm; it stays on the record as Withdrawn.
    const withdraw = async () => {
        const yes = await confirm({
            title: 'Withdraw this bill?',
            message: 'It comes off the floor and is never debated or voted on. It stays on the record as withdrawn.',
            confirmText: 'Withdraw bill',
            variant: 'danger',
        });
        if (yes) await run(() => rpcAction('gov:withdraw_legislation', { legislationId: b.id }), 'The bill was not withdrawn. Try again.');
    };

    const moves = verbs.propose || verbs.edit || verbs.discard || verbs.withdraw || verbs.debate || verbs.openVote || verbs.conclude;
    const hasActions = moves || verbs.veto || verbs.repeal;
    const repeal = b.status === 'Repealed' ? repealReasonWords(b.repealReason, !!b.repealedBy) : null;

    const yourVote = (verbs.voteFrom || (b.status === 'Voting' && myVote)) ? (
        <section aria-labelledby={`vote-${b.id}`} className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="bill-your-vote">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`vote-${b.id}`}>Your vote</MonoLabel>
            {myVote ? (
                <p className="mt-2 flex items-center gap-2 text-[13.5px] text-ink" data-testid="bill-my-vote">
                    <i className="fa-solid fa-circle-check text-ok" aria-hidden="true" />
                    {`${MY_VOTE_WORDS[myVote]} A vote on a bill is cast once.`}
                </p>
            ) : verbs.voteFrom && (
                <>
                    <p className="mt-2 text-[13px] text-ink-2">
                        {'You hold '}<span className="font-semibold text-ink">{verbs.voteFrom.name}</span>{'. One seat, one vote, cast once.'}
                    </p>
                    <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label="Cast your vote">
                        <ActionButton variant="ok" className="max-md:min-h-11" disabled={busy} onClick={() => { void vote('for'); }} data-testid="bill-vote-for">For</ActionButton>
                        <ActionButton variant="danger" className="max-md:min-h-11" disabled={busy} onClick={() => { void vote('against'); }} data-testid="bill-vote-against">Against</ActionButton>
                        <ActionButton variant="ghost" className="max-md:min-h-11" disabled={busy} onClick={() => { void vote('abstain'); }} data-testid="bill-vote-abstain">Abstain</ActionButton>
                    </div>
                </>
            )}
        </section>
    ) : null;

    const actions = hasActions ? (
        <section aria-labelledby={`acts-${b.id}`} className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="bill-actions">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`acts-${b.id}`}>{b.status === 'Draft' ? 'Your draft' : inForce ? 'This act' : 'Next step'}</MonoLabel>
            {moves && (
                <div className="mt-3 flex flex-wrap gap-2">
                    {verbs.propose && (
                        <ActionButton size="sm" className="max-md:min-h-11" disabled={held} icon={<i className="fa-solid fa-paper-plane text-[11px]" aria-hidden="true" />}
                            onClick={step('gov:propose_legislation', 'Propose this bill?', 'It goes on the floor: the chamber sees it, and it can no longer be edited.', 'Propose')} data-testid="bill-propose">
                            Propose
                        </ActionButton>
                    )}
                    {verbs.edit && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={held} icon={<i className="fa-solid fa-pen text-[11px]" aria-hidden="true" />} onClick={onEdit} data-testid="bill-edit">
                            Edit draft
                        </ActionButton>
                    )}
                    {verbs.discard && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={held} icon={<i className="fa-solid fa-trash text-[11px]" aria-hidden="true" />} onClick={() => { void discard(); }} data-testid="bill-discard">
                            Discard draft
                        </ActionButton>
                    )}
                    {verbs.withdraw && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={held} icon={<i className="fa-solid fa-arrow-rotate-left text-[11px]" aria-hidden="true" />} onClick={() => { void withdraw(); }} data-testid="bill-withdraw">
                            Withdraw bill
                        </ActionButton>
                    )}
                    {verbs.debate && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={held} onClick={step('gov:start_legislation_debate', 'Open the debate?', 'The bill moves to Debate.', 'Open debate')} data-testid="bill-debate-open">
                            Open debate
                        </ActionButton>
                    )}
                    {verbs.openVote && (
                        <ActionButton size="sm" className="max-md:min-h-11" disabled={held} onClick={step('gov:start_legislation_vote', 'Open the vote?', 'Every seat that votes on bills is asked to vote.', 'Open the vote')} data-testid="bill-vote-open">
                            Open the vote
                        </ActionButton>
                    )}
                    {verbs.conclude && (
                        <ActionButton size="sm" className="max-md:min-h-11" disabled={held} onClick={step('gov:conclude_legislation_vote', 'Conclude the vote?', 'The count is taken now: more for than against passes it.', 'Conclude')} data-testid="bill-conclude">
                            Conclude the vote
                        </ActionButton>
                    )}
                </div>
            )}
            {(verbs.veto || verbs.repeal) && (
                <div className={cx('flex flex-wrap gap-2', moves ? 'mt-3.5 border-t border-line-2 pt-3' : 'mt-3')}>
                    {verbs.veto && <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={held} onClick={() => setDialog('veto')} data-testid="bill-veto-open">Veto</ActionButton>}
                    {verbs.repeal && <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={held} onClick={() => setDialog('repeal')} data-testid="bill-repeal-open">Repeal</ActionButton>}
                </div>
            )}
        </section>
    ) : null;

    const lead = yourVote || actions;
    const composerOpen = !decided || commenting;
    // A rail only when something sits in it: a repealed act read by a member with no verb is one column.
    const rail = !!lead || mayBeAct;
    // The division runs across the page above the bill and the rail (as drawn); on a phone it follows Your vote.
    const divided = !!record.division;

    return (
        <div className={cx('grid gap-5', rail && 'lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start', rail && (divided ? 'lg:grid-rows-[auto_auto_1fr]' : 'lg:grid-rows-[auto_1fr]'))} data-testid="bill-record" data-bill-status={b.status} data-rail={rail ? '' : undefined}>
            {/* What the viewer came to do comes first on a phone (their vote, the bill's next step); from lg it heads the rail. */}
            {lead && (
                <div className={cx('flex min-w-0 flex-col gap-4 lg:col-start-2', divided ? 'lg:row-start-2' : 'lg:row-start-1')} data-testid="bill-lead">
                    {yourVote}
                    {actions}
                </div>
            )}

            {/* The division, by seat, in public (once the vote has opened). */}
            {record.division && (
                <section aria-labelledby={`division-${b.id}`} className={cx('min-w-0 rounded-xl border border-line bg-panel px-4 py-4 sm:px-5 lg:row-start-1', rail && 'lg:col-span-2')} data-testid="bill-division">
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                        <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`division-${b.id}`}>The division</MonoLabel>
                        <span className="rounded-md border border-accent-line px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-accent">By seat, in public</span>
                    </div>
                    {division ? (
                        <>
                            {division.seats.length === 0
                                ? <p className="text-[13px] text-mute" data-testid="bill-division-empty">No office can vote on bills.</p>
                                : (
                                    <>
                                        <ChamberDivision division={division} status={b.status} meId={currentUser?.id} />
                                        <MonoLabel as="h4" size="sm" weight="bold" className="mt-5 mb-2">Seat by seat</MonoLabel>
                                        <DivisionGrid seats={divisionCells(division)} label="The division" summary={false} />
                                    </>
                                )}
                            {division.formerSeats.length > 0 && (
                                <div className="mt-4 border-t border-line-2 pt-3" data-testid="bill-former-seats">
                                    <p className="text-[12.5px] text-mute">Counted from seats since left:</p>
                                    <ul className="mt-1.5 flex flex-col gap-1">
                                        {division.formerSeats.map((f, i) => (
                                            <li key={`${f.office.id}:${f.person?.id ?? i}`} className="flex flex-wrap items-baseline gap-x-2 text-[13px] text-ink-2">
                                                <span className="font-semibold text-ink">{f.office.name || 'An office'}</span>
                                                <span>{f.person?.name ?? 'a former member'}</span>
                                                <span className={cx('font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em]', f.vote === 'for' ? 'text-ok' : f.vote === 'against' ? 'text-risk' : 'text-mute')}>{VOTE_WORDS[f.vote]}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </>
                    ) : <Unavailable words="The division couldn't be read." onRetry={() => { void onChanged(); }} data-testid="bill-division-unavailable" />}
                </section>
            )}

            <div className={cx('flex min-w-0 flex-col gap-5 lg:col-start-1 lg:row-span-2', divided ? 'lg:row-start-2' : 'lg:row-start-1')}>
                <article className="overflow-hidden rounded-xl border border-line bg-panel">
                    <div className="border-b border-line-2 px-4 py-4 sm:px-5" data-testid="bill-passage">
                        <StepRail variant="passage" label="Where this bill stands" steps={passage.steps} current={passage.current} done={passage.done} />
                    </div>
                    <div className="px-4 py-5 sm:px-6">
                        <p className={cx('font-serif text-[21px] font-semibold leading-snug sm:text-[23px]', b.status === 'Repealed' ? 'text-mute line-through decoration-1' : 'text-ink')} data-testid="bill-title">{b.title}</p>
                        {b.summary && <p className="mt-2 max-w-3xl font-serif text-[15.5px] leading-[1.6] text-ink-2">{b.summary}</p>}
                        {b.body && typeof b.body === 'object' && (b.body as { type?: unknown }).type ? (
                            <div className="mt-3 font-serif text-[15.5px] leading-[1.7] text-ink" data-testid="bill-text"><WikiEditor content={b.body} editable={false} /></div>
                        ) : typeof b.body === 'string' && b.body.trim() ? (
                            <p className="mt-3 whitespace-pre-wrap font-serif text-[15.5px] leading-[1.7] text-ink" data-testid="bill-text">{b.body}</p>
                        ) : null}
                        <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-2 pt-3 font-mono text-[10.5px] uppercase tracking-[0.08em] text-mute" data-testid="bill-provenance">
                            {b.author && <span>{`Drafted by ${b.author.name} · ${date(b.createdAt)}`}</span>}
                            {b.sponsorOffice && <span>{`For ${b.sponsorOffice.name}`}</span>}
                            {b.votingStart && <span>{`Vote opened ${date(b.votingStart)}`}</span>}
                            {b.passedAt && <span>{`Passed ${date(b.passedAt)}`}</span>}
                            {b.isConstitutionalAmendment && <span className="text-warn">Constitutional amendment</span>}
                            {record.comments.state === 'ok' && <span>{`${record.comments.data.rows.length} ${record.comments.data.rows.length === 1 ? 'comment' : 'comments'}`}</span>}
                        </p>
                        {b.stalled && (
                            <p className="mt-3 flex items-center gap-2 text-[12.5px] text-warn" data-testid="bill-stalled-line">
                                <i className="fa-solid fa-hourglass-end" aria-hidden="true" />
                                {`In voting for ${stalledDays !== null ? dayWords(stalledDays) : `${BILL_STALL_DAYS} days or more`}. Nothing is decided until the vote is concluded.`}
                            </p>
                        )}
                        {!decided && vetoOffices.length > 0 && (
                            <p className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-2" data-testid="bill-veto-line">
                                <i className="fa-solid fa-ban w-3.5 text-[11px] text-risk" aria-hidden="true" />
                                {`If it passes, ${listWords(vetoOffices)} may veto it.`}
                            </p>
                        )}
                    </div>

                    {/* The veto, signed, with its reason; the repeal, with the act that did it and why. */}
                    {(b.status === 'Vetoed' || b.status === 'Repealed') && (
                        <div className="flex flex-col gap-3 border-t border-line-2 px-4 py-4 sm:px-6" data-testid="bill-decision">
                            {b.status === 'Vetoed' && (
                                <div data-testid="bill-veto">
                                    <SignedLine variant="framed" verb="Vetoed by" name={b.vetoedBy?.name ?? 'a former member'} when={b.vetoedAt ? date(b.vetoedAt) : null} />
                                    <p className={cx('mt-2 text-center font-serif text-[14.5px]', b.vetoReason ? 'italic text-ink-2' : 'text-mute')} data-testid="bill-veto-reason">
                                        {b.vetoReason ? `“${b.vetoReason}”` : 'No reason was given.'}
                                    </p>
                                </div>
                            )}
                            {b.status === 'Repealed' && (
                                <div data-testid="bill-repeal">
                                    <p className="text-[13.5px] text-ink">
                                        {`Repealed${b.repealedAt ? ` ${date(b.repealedAt)}` : ''}`}
                                        {b.repealedBy && (
                                            <>
                                                {' by '}
                                                <button type="button" className="font-semibold text-accent underline-offset-2 hover:underline" onClick={() => onOpenBill(b.repealedBy?.id ?? 0)}>{b.repealedBy.title}</button>
                                            </>
                                        )}
                                        {'.'}
                                    </p>
                                    {repeal && (
                                        <p className={cx('mt-1.5 font-serif text-[14.5px]', repeal.recorded ? 'italic text-ink-2' : 'text-mute')} data-testid="bill-repeal-reason">{repeal.text}</p>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </article>

                <Chain record={record} date={date} onOpenBill={onOpenBill} />

                {/* The debate. */}
                <section aria-labelledby={`debate-${b.id}`} className="rounded-xl border border-line bg-panel px-4 py-4 sm:px-5" data-testid="bill-debate">
                    <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`debate-${b.id}`}>Debate</MonoLabel>
                    {record.comments.state === 'unavailable' && <Unavailable className="mt-2" words="The comments couldn't be read." onRetry={() => { void onChanged(); }} />}
                    {record.comments.state === 'ok' && (
                        <>
                            {record.comments.data.meta.saturated && (
                                <p className="mt-2 text-[12px] text-mute" data-testid="bill-comments-cut">{`The newest ${record.comments.data.meta.cap} comments are shown.`}</p>
                            )}
                            {record.comments.data.rows.length === 0 && post.sent.length === 0
                                ? <p className="mt-2 text-[13px] text-mute">No comments yet.</p>
                                : (
                                    <ol className="mt-3 flex flex-col gap-3">
                                        {record.comments.data.rows.map((c) => (
                                            <li key={c.id} className="flex flex-col gap-1 border-t border-line-2 pt-3 first:border-t-0 first:pt-0" data-testid="bill-comment">
                                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                    {c.person ? <MemberChip person={{ id: c.person.id, name: c.person.name, avatarUrl: c.person.avatarUrl ?? undefined }} density="inline" /> : <span className="text-[13px] text-mute">A former member</span>}
                                                    <time dateTime={c.createdAt} className="font-mono text-[10.5px] text-mute">{fmt(c.createdAt)}</time>
                                                    {verbs.deleteComment && (
                                                        <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" disabled={busy} onClick={() => { void removeComment(c.id); }} data-testid="bill-comment-delete">Remove</ActionButton>
                                                    )}
                                                </div>
                                                <p className="whitespace-pre-wrap text-[13.5px] leading-[1.55] text-ink-2">{c.content}</p>
                                            </li>
                                        ))}
                                        {post.sent.map((c) => (
                                            <li key={c.key} className="flex flex-col gap-1 border-t border-line-2 pt-3 first:border-t-0 first:pt-0" data-testid="bill-comment" data-sending={c.taken ? undefined : ''}>
                                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                    {currentUser && <MemberChip person={{ id: currentUser.id, name: currentUser.name, avatarUrl: currentUser.avatarUrl ?? undefined }} density="inline" />}
                                                    <span className="font-mono text-[10.5px] text-mute">{c.taken ? fmt(c.at) : 'Sending'}</span>
                                                </div>
                                                <p className="whitespace-pre-wrap text-[13.5px] leading-[1.55] text-ink-2">{c.words}</p>
                                            </li>
                                        ))}
                                    </ol>
                                )}
                        </>
                    )}
                    {/* Once it is decided the debate is history: adding to it is one link away, never gone. */}
                    {composerOpen ? (
                        <form className="mt-4 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void addComment(); }} data-testid="bill-comment-form">
                            <Field label="Add to the debate">
                                <TextArea value={comment} maxLength={COMMENT_MAX} onChange={(e) => setComment(e.target.value)} readOnly={post.busy} aria-busy={post.busy || undefined} autoFocus={decided} />
                            </Field>
                            <ActionButton type="submit" size="sm" className="self-end max-md:min-h-11" disabled={!comment.trim()}>Post</ActionButton>
                        </form>
                    ) : (
                        <ActionButton variant="link" size="sm" className="mt-3 max-md:min-h-11" onClick={() => setCommenting(true)} data-testid="bill-comment-add">Add a comment</ActionButton>
                    )}
                </section>
            </div>

            {mayBeAct && (
                <aside
                    className={cx('flex min-w-0 flex-col gap-4 lg:col-start-2', lead
                        ? (divided ? 'lg:row-start-3' : 'lg:row-start-2')
                        : (divided ? 'lg:row-start-2 lg:row-span-2' : 'lg:row-start-1 lg:row-span-2'))}
                    aria-label="About this bill"
                >
                    <section aria-labelledby={`limit-${b.id}`} className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="bill-limit">
                        <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`limit-${b.id}`}>The limit</MonoLabel>
                        <p className="mt-2 text-[12.5px] leading-[1.55] text-ink-2">The app keeps this act on the record and does not enforce it.</p>
                    </section>
                </aside>
            )}

            {dialog === 'veto' && (
                <ReasonDialog
                    title="Veto this act"
                    consequence="It does not take force. Everyone who reads it sees your name and your reason."
                    act="Veto"
                    required
                    testId="bill-veto-dialog"
                    onClose={() => setDialog(null)}
                    onSubmit={async (reason) => {
                        await rpcAction('gov:veto_legislation', { legislationId: b.id, reason });
                        await onChanged();
                    }}
                />
            )}
            {dialog === 'repeal' && <RepealDialog billId={b.id} onClose={() => setDialog(null)} onDone={onChanged} />}
        </div>
    );
};

/** "A", "A and B", "A, B and C". */
function listWords(items: readonly string[]): string {
    if (items.length <= 1) return items[0] ?? '';
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** The amend and repeal chain: the act this bill names, and the bills that name this act; each linked, a repealed one struck. */
function Chain({ record, date, onOpenBill }: { record: GovBillRecord; date: (iso: string | null | undefined) => string; onOpenBill: (id: number) => void }) {
    const b = record.bill;
    const kids = record.children?.state === 'ok' ? record.children.data : [];
    const unread = record.children?.state === 'unavailable';
    if (!record.parent && kids.length === 0 && !unread) return null;
    // A parent this bill repealed by passing has no reason of its own: this bill is the reason (023 writes none there).
    const repealedByThis = b.parentAction === 'repeals' && (IN_FORCE.has(b.status) || b.status === 'Repealed');
    return (
        <section aria-labelledby={`chain-${b.id}`} className="rounded-xl border border-line bg-panel px-4 py-4 sm:px-5" data-testid="bill-chain">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id={`chain-${b.id}`}>Amendments and repeals</MonoLabel>
            <ul className="mt-2.5 flex flex-col gap-2.5">
                {record.parent && (
                    <ChainItem
                        word={parentWords(b.status, b.parentAction)}
                        link={{
                            id: record.parent.id, title: record.parent.title, status: record.parent.status, action: null,
                            repealedAt: record.parent.repealedAt ?? null, repealedByBill: record.parent.repealedByBill, repealReason: record.parent.repealReason,
                        }}
                        byBill={repealedByThis}
                        date={date}
                        onOpenBill={onOpenBill}
                        testId="bill-chain-parent"
                    />
                )}
                {kids.map((k) => <ChainItem key={k.id} word={chainWords(k)} link={k} date={date} onOpenBill={onOpenBill} testId="bill-chain-child" />)}
            </ul>
            {unread && <Unavailable className="mt-2" words="The bills that amend or repeal it couldn't be read." />}
        </section>
    );
}

function ChainItem({ word, link, byBill = false, date, onOpenBill, testId }: {
    word: string; link: GovActLink; byBill?: boolean; date: (iso: string | null | undefined) => string; onOpenBill: (id: number) => void; testId: string;
}) {
    const repealed = link.status === 'Repealed';
    // An act repealed by a bill (this one, another, or a direct repeal naming its repealer) keeps no reason by design:
    // never "No reason was recorded." beside it.
    const reason = repealed ? repealReasonWords(link.repealReason, byBill || link.repealedByBill === true) : null;
    return (
        <li className="flex flex-col gap-0.5" data-testid={testId} data-status={link.status}>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px]">
                <span className="text-mute">{word}</span>
                <button type="button" onClick={() => onOpenBill(link.id)}
                    className={cx('font-serif font-semibold underline-offset-2 hover:underline', repealed ? 'text-mute line-through decoration-1' : 'text-ink')}>
                    {link.title}
                </button>
                <StatusChip word={link.status} size="sm" dot />
            </p>
            {repealed && (
                <p className="text-[12.5px] text-mute" data-testid={`${testId}-repeal`}>
                    {`Repealed${link.repealedAt ? ` ${date(link.repealedAt)}` : ''}.`}
                    {reason && <span className={cx('ml-1.5', reason.recorded ? 'italic text-ink-2' : '')}>{reason.text}</span>}
                </p>
            )}
        </li>
    );
}

/** gov:manage's direct repeal: a required reason, and optionally the act in force that repealed it. */
export function RepealDialog({ billId, onClose, onDone }: { billId: number; onClose: () => void; onDone: () => Promise<void> }) {
    const { rpcAction } = useData();
    const [repealer, setRepealer] = useState('');
    const acts = useActsInForce(true, billId);
    return (
        <ReasonDialog
            title="Repeal this act"
            consequence="It leaves force and stays on the record with your reason."
            act="Repeal"
            required
            testId="bill-repeal-dialog"
            held={repealer !== ''}
            onClose={onClose}
            onSubmit={async (reason) => {
                await rpcAction('gov:repeal_legislation', { legislationId: billId, reason, repealingLegislationId: repealer ? Number(repealer) : null });
                await onDone();
            }}
        >
            <Field label="Repealed by an act (optional)" hint={acts.state === 'ok' && acts.cut ? ACTS_CUT_WORDS : 'An act in force that repealed it.'}>
                {acts.state === 'unavailable'
                    ? <p className="text-[12.5px] text-mute" data-testid="bill-repeal-acts-unavailable">{"The acts in force couldn't be read, so none can be named now."}</p>
                    : (
                        <Select value={repealer} onChange={(e) => setRepealer(e.target.value)} disabled={acts.state === 'loading'}>
                            <option value="">{acts.state === 'loading' ? 'Reading the acts in force' : 'None'}</option>
                            {acts.state === 'ok' && acts.rows.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
                        </Select>
                    )}
            </Field>
        </ReasonDialog>
    );
}

export default LegislationDetailView;
