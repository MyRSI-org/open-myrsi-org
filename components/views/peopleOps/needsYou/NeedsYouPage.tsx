import React, { useMemo, useRef, useState } from 'react';
import {
    ActionButton, FilterBar, MemberChip, MonoLabel, Pager, SkeletonRows, Tally, usePagedRows, usePageSize, type MonoLabelTone,
} from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import WithheldRow from '../../../shared/ui/surface/Withheld';
import { cx } from '../../../shared/ui/surface/cx';
import { answerDataOf, wordsOf, type NeedsYouRead } from '../peopleOpsClient';
import { requestInboxRefresh } from '../../../../lib/inboxRefresh';
import { ReadFailed } from '../ReadFailed';
import GiveCase from '../caseFile/GiveCase';
import { COULD_NOT_TELL_MORE } from '../peopleOpsWords';
import type { TransferLeadStage } from '../../../../lib/peopleOpsReads';
import {
    CLEARANCE_ABOVE_YOURS, CLEARANCE_LEVEL_UNKNOWN, NEEDS_YOU_KIND_WORDS, SPONSOR_ANSWER_HINT, kindCounts, needsYouModel, type ClearanceGrantItem, type NeedsYouItem,
    type NeedsYouKind, type SponsorAnswerItem, type TransferAnswerItem,
} from './needsYouModel';
import TransferAnswerForm from './TransferAnswerForm';
import SponsorAnswer from './SponsorAnswer';
import { OverrideRecusalDialog } from '../caseFile/OverrideRecusal';

/**
 * Needs you: what People Ops owes the viewer, oldest first. Yours (owed work from the notification spine, the interviews they sit on, and for a caseworker the cases
 * they own), each row its kind, subject, stage, what it blocks, its age and ONE verb; Unclaimed (a caseworker's: Claim, the age red past the SLA, collapsed to one line
 * while one person holds an HR permission); "The org, this month" as Tally facts; the kind quick row; a Pager per band. It draws exactly what `people_needs_you` read
 * for the viewer: a lead, a sponsor or a panellist gets their own rows, and a band the server did not send is not drawn. A withheld case the read keeps stays in its
 * place as its tier and age. Every verb is hidden when the viewer cannot use it, never greyed. A unit lead's transfer stage (the server sent its facts: they are its
 * live lead now) is answered on its row, Endorse transfer (with comments at the losing stage) or Decline with a reason (hr:answer_transfer_stage), with Open beside the
 * answer (the server marks every such row: its case answers the lead, as their lead view or their full read). An owed row whose link is this page itself (a sponsor's
 * ask, a stage the server sent no facts for) has no verb, and an interview's Conduct is drawn only for a viewer who may open Recruitment › Interviews.
 */
export interface NeedsYouPageProps {
    status: 'loading' | 'ready' | 'error';
    read: NeedsYouRead | null;
    now: number;
    /** The viewer may claim a case (hr:recruiter). */
    canClaim: boolean;
    /** Members holding an HR officer permission (null: not read). One: the unclaimed band collapses to a line. */
    officers: number | null;
    /** Whether a case's file opens here (an owned case's Open is drawn only then). Absent: every case opens. */
    canOpenCase?: (caseId: string) => boolean;
    /** Whether Recruitment › Interviews opens for the viewer (an interview's Conduct is drawn only then). Absent: it does. */
    canOpenInterviews?: boolean;
    onOpenLink: (link: string | null) => void;
    onOpenCase: (caseId: string) => void;
    onOpenInterviews: () => void;
    onClaim: (caseId: string) => Promise<void>;
    /**
     * Give an unowned Restricted case to a caseworker (hr:manager): the unclaimed band's verb for a case read as its row.
     * All three present, or no Give.
     */
    give?: { selfId: number | null; readOfficers: () => Promise<ReadonlyArray<{ id: number; name: string }>>; onGive: (caseId: string, toUserId: number) => Promise<void> };
    /**
     * A unit lead answers a transfer stage on its row (hr:answer_transfer_stage, the stage the row showed). Throws with the
     * server's words on a refusal. Absent: a transfer row draws no act.
     */
    answerTransfer?: (caseId: string, stage: TransferLeadStage, answer: 'approved' | 'declined', reason?: string) => Promise<void>;
    /**
     * A sponsor's ask (hr:answer_sponsorship) and an owed clearance grant (admin:write_owed_clearance) answered on their rows:
     * the act (throws with the server's words), then `onAnswered` (Needs you reads again). Absent: those rows draw no act.
     */
    owedActs?: OwedActs;
    onRetry: () => void;
}

/** The acts a sponsor's row and an owed grant's row send, and what follows them. */
export interface OwedActs {
    act: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    onAnswered: () => void;
    onToast?: (words: string, tone: 'success' | 'error') => void;
}

/** An owed clearance grant's Set (lib/db/users.ts writeOwedClearance): the member and the level the row showed. */
export const OWED_CLEARANCE_ACTION = 'admin:write_owed_clearance';

const KIND_BAR: Readonly<Record<NeedsYouKind, string>> = {
    vetting: 'bg-info', conduct: 'bg-risk', transfer: 'bg-warn', ban_appeal: 'bg-alert', recruitment: 'bg-ok', other: 'bg-accent',
};
const KIND_TONE: Readonly<Record<NeedsYouKind, MonoLabelTone>> = {
    vetting: 'info', conduct: 'risk', transfer: 'warn', ban_appeal: 'alert', recruitment: 'ok', other: 'accent',
};

/**
 * A lead's transfer stage, answered on the row: the member, the move, which side of it their unit is, the member's own reason
 * where they wrote one for the leads, the losing unit's lead's comments on the gaining lead's row, the due date. Endorse
 * transfer: at the losing stage it asks for comments (required; the gaining unit's lead and People Ops read them, never the
 * member), at the gaining stage it is one press. Decline with a reason. A refusal is said in the row in the server's words.
 */
function TransferRow({ item, t, answer, onOpen }: {
    item: NeedsYouItem; t: TransferAnswerItem;
    answer: (caseId: string, stage: TransferLeadStage, answer: 'approved' | 'declined', reason?: string) => Promise<void>;
    /** Opens the case file (drawn where the server marked the row, `t.open`: every row it sent facts for). */
    onOpen: (caseId: string) => void;
}) {
    const [busy, setBusy] = useState<'endorse' | 'decline' | null>(null);
    // The form open under the row: the losing stage's comments, or a decline's reason.
    const [form, setForm] = useState<'endorse' | 'decline' | null>(null);
    const [reason, setReason] = useState('');
    const [comments, setComments] = useState('');
    const [refusal, setRefusal] = useState<string | null>(null);
    // Answered: the row says so until the re-read takes it away (no second answer from a row that has one).
    const [done, setDone] = useState<'approved' | 'declined' | null>(null);
    const losing = t.facts.stage === 'losing';
    const send = (which: 'approved' | 'declined') => {
        setBusy(which === 'approved' ? 'endorse' : 'decline');
        setRefusal(null);
        const words = which === 'declined' ? reason.trim() : losing ? comments.trim() : undefined;
        answer(t.caseId, t.facts.stage, which, words)
            .then(() => { setDone(which); setForm(null); })
            .catch((err: unknown) => setRefusal(wordsOf(err, "That answer wasn't sent. Try again.")))
            .finally(() => setBusy(null));
    };
    return (
        <li data-needs-you-row={item.key} data-kind={item.kind} data-transfer-answer={t.facts.stage} className="border-b border-line-2 px-4 py-3 last:border-b-0">
            <div className="flex flex-wrap items-start gap-3">
                <span aria-hidden="true" className={cx('w-[3px] self-stretch shrink-0 rounded-full', KIND_BAR[item.kind])} />
                <MonoLabel size="xs" tone={KIND_TONE[item.kind]} className="mt-1 w-24 shrink-0 max-sm:hidden">{item.word}</MonoLabel>
                <div className="min-w-0 flex-1 basis-56">
                    <MemberChip userId={t.facts.member.userId} person={{ id: t.facts.member.userId, name: item.subject }} density="row" meta={t.move} shift={null} />
                    <p className="mt-1 text-[11.5px] text-mute" data-transfer-stage="">
                        <span className="sm:hidden">{`${item.word} · `}</span>
                        {t.stageWords}
                        {t.due && ` · ${t.due}`}
                    </p>
                    {t.facts.why && (
                        <p className="mt-1.5 text-[12.5px] text-ink-2 whitespace-pre-wrap break-words" data-transfer-why="" data-capture="classified">
                            <span className="text-mute">Their reason: </span>{t.facts.why}
                        </p>
                    )}
                    {t.facts.losingComments && (
                        <p className="mt-1.5 text-[12.5px] text-ink-2 whitespace-pre-wrap break-words" data-transfer-losing-comments="" data-capture="classified">
                            <span className="text-mute">{"Losing unit's comments: "}</span>{t.facts.losingComments}
                        </p>
                    )}
                </div>
                <span data-age="" data-overdue={item.overdue ? '' : undefined} className={cx('mt-1 shrink-0 font-mono text-[11px] tabular-nums', item.overdue ? 'font-bold text-risk' : 'text-dim')}>
                    {item.age}
                </span>
                {done && (
                    <span className="mt-1 shrink-0 text-[12.5px] font-semibold text-ink-2" role="status" data-transfer-done={done}>
                        {done === 'approved' ? 'Endorsed.' : 'Declined.'}
                    </span>
                )}
                {form === null && !done && (
                    <span className="flex shrink-0 gap-2">
                        {/* The losing stage endorses with comments (a form, as Decline's); the gaining stage in one press. */}
                        <ActionButton size="sm" variant="primary" className="max-md:min-h-11" loading={busy === 'endorse'} disabled={busy !== null}
                            onClick={() => { if (losing) { setRefusal(null); setForm('endorse'); } else send('approved'); }}
                            aria-label={`Endorse the transfer: ${item.subject}`} data-transfer-act="endorse">
                            Endorse transfer
                        </ActionButton>
                        <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" disabled={busy !== null}
                            onClick={() => { setRefusal(null); setForm('decline'); }} aria-label={`Decline: ${item.subject}`} data-transfer-act="decline">
                            Decline
                        </ActionButton>
                    </span>
                )}
                {form === null && t.open !== null && (
                    <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => onOpen(t.open as string)}
                        aria-label={`Open the case: ${item.subject}`} data-transfer-act="open">
                        Open
                    </ActionButton>
                )}
            </div>
            {form !== null && (
                <TransferAnswerForm
                    which={form} value={form === 'endorse' ? comments : reason} onChange={form === 'endorse' ? setComments : setReason}
                    busy={busy !== null} onSend={() => send(form === 'endorse' ? 'approved' : 'declined')} onCancel={() => setForm(null)}
                />
            )}
            {refusal && <p role="alert" className="mt-2 text-[12.5px] text-risk" data-transfer-refusal="">{refusal}</p>}
        </li>
    );
}

/**
 * A sponsor's ask, answered on the row: the applicant (MemberChip only when they are a member), what they applied to, Accept
 * and Decline (hr:answer_sponsorship takes no words), and Open beside them (the sponsor view).
 */
function SponsorRow({ item, s, acts, onOpen }: { item: NeedsYouItem; s: SponsorAnswerItem; acts: OwedActs; onOpen: (caseId: string) => void }) {
    const a = s.view.applicant;
    return (
        <li data-needs-you-row={item.key} data-kind={item.kind} data-sponsor-ask="" className="border-b border-line-2 px-4 py-3 last:border-b-0">
            <div className="flex flex-wrap items-start gap-3">
                <span aria-hidden="true" className={cx('w-[3px] self-stretch shrink-0 rounded-full', KIND_BAR[item.kind])} />
                <MonoLabel size="xs" tone={KIND_TONE[item.kind]} className="mt-1 w-24 shrink-0 max-sm:hidden">{item.word}</MonoLabel>
                <div className="min-w-0 flex-1 basis-56" data-capture="classified">
                    {a.memberId !== null
                        ? <MemberChip userId={a.memberId} person={{ id: a.memberId, name: item.subject }} density="row" meta={s.appliedTo} shift={null} />
                        : (
                            <>
                                <p className="truncate text-[13.5px] font-semibold text-ink">{item.subject}</p>
                                <p className="truncate text-[11.5px] text-mute">{[a.handle, s.appliedTo].filter(Boolean).join(' · ')}</p>
                            </>
                        )}
                    <p className="mt-1 text-[11.5px] text-mute" data-sponsor-hint="">
                        <span className="sm:hidden">{`${item.word} · `}</span>
                        {SPONSOR_ANSWER_HINT}
                    </p>
                </div>
                <span data-age="" className="mt-1 shrink-0 font-mono text-[11px] tabular-nums text-dim">{item.age}</span>
                <span className="flex shrink-0 flex-wrap items-start gap-2">
                    <SponsorAnswer caseId={s.caseId} act={acts.act} onToast={acts.onToast} onAnswered={acts.onAnswered} compact />
                    {s.open !== null && (
                        <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => onOpen(s.open as string)}
                            aria-label={`Open the application: ${item.subject}`} data-sponsor-act="open">
                            Open
                        </ActionButton>
                    )}
                </span>
            </div>
        </li>
    );
}

/**
 * An owed clearance grant, set on the row: the member and the level their granted vetting owes, never its reasons; Set
 * clearance sends exactly that level (admin:write_owed_clearance); a member who already holds it is said so, and Close closes
 * the row. Review (their record) stays beside it. A level that could not be found offers only Review, and says so; a level
 * above the viewer's own clearance (the clamp would refuse them: mayGrant false) offers no Set and no Close, and says so.
 */
function ClearanceGrantRow({ item, c, acts, onVerb, busy }: { item: NeedsYouItem; c: ClearanceGrantItem; acts: OwedActs; onVerb: (item: NeedsYouItem) => void; busy: boolean }) {
    const g = c.facts;
    const [sending, setSending] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [done, setDone] = useState<'set' | 'held' | null>(null);
    const set = () => {
        if (!g.level || !g.mayGrant || sending) return;
        setSending(true);
        setRefusal(null);
        acts.act(OWED_CLEARANCE_ACTION, { targetUserId: c.memberId, levelId: g.level.id }).then(
            (answer) => {
                const data = answerDataOf(answer) as { wrote?: unknown } | null;
                const wrote = data?.wrote === 'held' ? 'held' : 'set';
                setDone(wrote);
                acts.onToast?.(wrote === 'held' ? 'Closed. They already hold it.' : 'Clearance set.', 'success');
                requestInboxRefresh();
                acts.onAnswered();
            },
            (err: unknown) => setRefusal(wordsOf(err, "That clearance wasn't set. Try again.")),
        ).finally(() => setSending(false));
    };
    const line = g.level === null ? CLEARANCE_LEVEL_UNKNOWN
        : `${g.held ? `They already hold ${g.level.name}.` : `Their vetting granted ${g.level.name}.`}${g.mayGrant ? '' : ` ${CLEARANCE_ABOVE_YOURS}`}`;
    return (
        <li data-needs-you-row={item.key} data-kind={item.kind} data-clearance-grant="" className="border-b border-line-2 px-4 py-3 last:border-b-0">
            <div className="flex flex-wrap items-start gap-3">
                <span aria-hidden="true" className={cx('w-[3px] self-stretch shrink-0 rounded-full', KIND_BAR[item.kind])} />
                <MonoLabel size="xs" tone={KIND_TONE[item.kind]} className="mt-1 w-24 shrink-0 max-sm:hidden">{item.word}</MonoLabel>
                <div className="min-w-0 flex-1 basis-56">
                    <MemberChip userId={g.member.userId} person={{ id: g.member.userId, name: item.subject }} density="row" shift={null} />
                    <p className="mt-1 text-[11.5px] text-mute" data-clearance-line="">
                        <span className="sm:hidden">{`${item.word} · `}</span>
                        {line}
                    </p>
                </div>
                <span data-age="" className="mt-1 shrink-0 font-mono text-[11px] tabular-nums text-dim">{item.age}</span>
                {done && (
                    <span className="mt-1 shrink-0 text-[12.5px] font-semibold text-ink-2" role="status" data-clearance-done={done}>
                        {done === 'held' ? 'Closed.' : 'Set.'}
                    </span>
                )}
                {!done && (
                    <span className="flex shrink-0 gap-2">
                        {g.level !== null && g.mayGrant && (
                            <ActionButton size="sm" variant="primary" className="max-md:min-h-11" loading={sending} disabled={sending} onClick={set}
                                aria-label={`${g.held ? 'Close' : 'Set clearance'}: ${item.subject}`} data-clearance-act={g.held ? 'close' : 'set'}>
                                {g.held ? 'Close' : 'Set clearance'}
                            </ActionButton>
                        )}
                        {item.verb && (
                            <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" loading={busy} onClick={() => onVerb(item)}
                                data-verb={item.verb.kind} aria-label={`${item.verb.label}: ${item.subject}`}>
                                {item.verb.label}
                            </ActionButton>
                        )}
                    </span>
                )}
            </div>
            {refusal && <p role="alert" className="mt-2 text-[12.5px] text-risk" data-clearance-refusal="">{refusal}</p>}
        </li>
    );
}

function Row({ item, onVerb, busy, answerTransfer, owedActs, onOpenCase }: {
    item: NeedsYouItem; onVerb: (item: NeedsYouItem) => void; busy: boolean; answerTransfer?: NeedsYouPageProps['answerTransfer'];
    owedActs?: OwedActs;
    onOpenCase: (caseId: string) => void;
}) {
    if (item.transfer && answerTransfer) return <TransferRow item={item} t={item.transfer} answer={answerTransfer} onOpen={onOpenCase} />;
    if (item.sponsor && owedActs) return <SponsorRow item={item} s={item.sponsor} acts={owedActs} onOpen={onOpenCase} />;
    if (item.clearance && owedActs) return <ClearanceGrantRow item={item} c={item.clearance} acts={owedActs} onVerb={onVerb} busy={busy} />;
    if (item.withheld) {
        return (
            <li data-needs-you-row={item.key} data-withheld="" className="border-b border-line-2 px-3 py-2 last:border-b-0">
                <WithheldRow variant="case" info={{ reason: item.withheld.reason, ageDays: item.withheld.ageDays }} />
            </li>
        );
    }
    const line = [item.stage, item.blocks].filter(Boolean).join(' · ');
    return (
        <li data-needs-you-row={item.key} data-kind={item.kind} className="flex min-h-14 items-center gap-3 border-b border-line-2 px-4 py-2.5 last:border-b-0">
            <span aria-hidden="true" className={cx('w-[3px] self-stretch shrink-0 rounded-full', KIND_BAR[item.kind])} />
            <MonoLabel size="xs" tone={KIND_TONE[item.kind]} className="w-24 shrink-0 max-sm:hidden">{item.word}</MonoLabel>
            <div className="min-w-0 flex-1">
                <p className="truncate text-[13.5px] font-semibold text-ink">{item.subject}</p>
                <p className="truncate text-[11.5px] text-mute">
                    <span className="sm:hidden">{`${item.word} · `}</span>
                    {line}
                </p>
            </div>
            <span data-age="" data-overdue={item.overdue ? '' : undefined} className={cx('shrink-0 font-mono text-[11px] tabular-nums', item.overdue ? 'font-bold text-risk' : 'text-dim')}>
                {item.age}
            </span>
            {item.verb && (
                <ActionButton
                    size="sm"
                    variant={item.verb.kind === 'claim' ? (item.overdue ? 'primary' : 'ghost') : 'ghost'}
                    className="shrink-0 max-md:min-h-11"
                    loading={busy}
                    onClick={() => onVerb(item)}
                    data-verb={item.verb.kind}
                    aria-label={`${item.verb.label}: ${item.subject}`}
                >
                    {item.verb.label}
                </ActionButton>
            )}
        </li>
    );
}

function Band({ id, title, count, floor, unsure = false, note, items, empty, onVerb, busyKey, sizeKey, tone, under, answerTransfer, owedActs, onOpenCase }: {
    id: string; title: string; count: number; floor: boolean; unsure?: boolean; note: string; items: readonly NeedsYouItem[]; empty: string;
    onVerb: (item: NeedsYouItem) => void; busyKey: string | null; sizeKey: string; tone: 'accent' | 'warn';
    /** A transfer row's Open (every row the server sent facts for: the lead view answers them). */
    onOpenCase: (caseId: string) => void;
    /** A lead's transfer rows answer in place. */
    answerTransfer?: NeedsYouPageProps['answerTransfer'];
    /** A sponsor's ask and an owed grant answer in place. */
    owedActs?: OwedActs;
    /** What opens under a row (Give's picker). */
    under?: (item: NeedsYouItem) => React.ReactNode;
}) {
    const [size, setSize] = usePageSize(sizeKey);
    const paged = usePagedRows(items, size, items.length);
    const headRef = useRef<HTMLHeadingElement>(null);
    return (
        <div className="flex min-w-0 flex-col">
        <section aria-labelledby={`${id}-head`} data-needs-you-band={id} className={cx('min-w-0 overflow-hidden rounded-xl border bg-panel', tone === 'accent' ? 'border-accent-line' : 'border-line')}>
            <header className={cx('flex flex-wrap items-center justify-between gap-2 border-b border-line-2 px-4 py-2.5', tone === 'accent' && 'bg-accent-soft')}>
                <h3 id={`${id}-head`} ref={headRef} tabIndex={-1} className="outline-hidden">
                    <MonoLabel size="sm" tone={tone} weight="bold">{`${title} · ${count.toLocaleString('en-GB')}${floor ? '+' : ''}`}</MonoLabel>
                </h3>
                <MonoLabel size="xs" tone="faint">{note}</MonoLabel>
            </header>
            {items.length === 0 ? (
                // A band that could not tell never says it is empty.
                <p className="px-4 py-6 text-[13px] text-dim" {...(unsure ? { 'data-needs-you-unsure': id } : { 'data-needs-you-empty': id })}>{unsure ? COULD_NOT_TELL_MORE : empty}</p>
            ) : (
                <ul className="sf-stagger">
                    {paged.rows.map((it) => (
                        <React.Fragment key={it.key}>
                            <Row item={it} onVerb={onVerb} busy={busyKey === it.key} answerTransfer={answerTransfer} owedActs={owedActs} onOpenCase={onOpenCase} />
                            {under?.(it)}
                        </React.Fragment>
                    ))}
                </ul>
            )}
            {unsure && items.length > 0 && <p className="border-t border-line-2 px-4 py-2 text-[12.5px] text-mute" data-needs-you-unsure={id}>{COULD_NOT_TELL_MORE}</p>}
        </section>
            {items.length > size && (
                <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="items" nounOne="item" order="oldest first"
                    onPage={paged.setPage} size={size} onSize={setSize} focusRef={headRef} label={`${title} pages`} />
            )}
        </div>
    );
}

export default function NeedsYouPage({ status, read, now, canClaim, officers, canOpenCase, canOpenInterviews = true, onOpenLink, onOpenCase, onOpenInterviews, onClaim, give, answerTransfer, owedActs, onRetry }: NeedsYouPageProps) {
    const [kind, setKind] = useState<string>('all');
    const [showUnclaimed, setShowUnclaimed] = useState(false);
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [giving, setGiving] = useState<string | null>(null);
    /** The handle of the case whose recusal the viewer is overriding from an owed row (the dialog open on it). */
    const [overriding, setOverriding] = useState<string | null>(null);
    const canGive = !!give;
    const model = useMemo(() => {
        if (!read) return null;
        const built = needsYouModel(read, now, canClaim, canGive, canOpenInterviews);
        // The Override is sent through the owed rows' act: without it the row keeps its words and draws no Override.
        const m = owedActs ? built : { ...built, yours: built.yours.map((i) => (i.verb?.kind === 'override' ? { ...i, verb: null } : i)) };
        if (!canOpenCase) return m;
        // A case whose file the app cannot open here keeps its row and loses its Open (hidden, never greyed).
        const drop = (i: NeedsYouItem): NeedsYouItem => (i.verb?.kind === 'case' && !canOpenCase(i.verb.caseId) ? { ...i, verb: null }
            : i.transfer?.open && !canOpenCase(i.transfer.open) ? { ...i, transfer: { ...i.transfer, open: null } }
                : i.sponsor?.open && !canOpenCase(i.sponsor.open) ? { ...i, sponsor: { ...i.sponsor, open: null } } : i);
        return { ...m, yours: m.yours.map(drop) };
    }, [read, now, canClaim, canGive, canOpenCase, canOpenInterviews, owedActs]);

    if (status === 'error' && !model) return <ReadFailed what="what needs you" onRetry={onRetry} />;
    if (!model) return <SkeletonRows rows={5} bar="h-14 rounded-lg" label="Reading what needs you" delay={SKELETON_DELAY_MS} className="py-10" data-needs-you-loading="" />;

    const kinds = kindCounts(model);
    const narrow = (items: readonly NeedsYouItem[]) => (kind === 'all' ? items : items.filter((i) => !i.withheld && i.kind === kind));
    const yours = narrow(model.yours);
    const unclaimed = model.unclaimed ? narrow(model.unclaimed) : null;
    const total = model.yours.length + (model.unclaimed?.length ?? 0);
    const shown = yours.length + (unclaimed?.length ?? 0);
    const solo = officers === 1 && !!model.unclaimed && model.unclaimed.length > 0;

    const onVerb = (item: NeedsYouItem) => {
        const v = item.verb;
        if (!v) return;
        if (v.kind === 'link') onOpenLink(v.link);
        else if (v.kind === 'case') onOpenCase(v.caseId);
        else if (v.kind === 'interviews') onOpenInterviews();
        else if (v.kind === 'give') setGiving((g) => (g === item.key ? null : item.key));
        else if (v.kind === 'override') setOverriding(v.handle);
        else {
            setBusyKey(item.key);
            void onClaim(v.caseId).finally(() => setBusyKey(null));
        }
    };

    return (
        <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_300px]" data-needs-you="">
            <div className="flex min-w-0 flex-col gap-4">
                {kinds.length > 1 && (
                    <FilterBar
                        label="Filter what needs you"
                        quick={{
                            label: 'Filter by kind',
                            options: [{ key: 'all', label: 'All', count: total }, ...kinds.map((k) => ({ key: k.kind, label: NEEDS_YOU_KIND_WORDS[k.kind], count: k.count }))],
                            value: kind,
                            onChange: setKind,
                            defaultValue: 'all',
                        }}
                        count={{ shown, total, noun: 'items', nounOne: 'item', narrowedOnly: true }}
                        onClearAll={() => setKind('all')}
                    />
                )}
                {status === 'error' && <ReadFailed what="the latest" words="Couldn't refresh. This is what was read last." onRetry={onRetry} />}
                <Band id="yours" title="Yours" count={yours.length} floor={model.yoursFloor && kind === 'all'} unsure={model.yoursUnsure} note="Oldest first" items={yours}
                    empty="Nothing waits on you." onVerb={onVerb} busyKey={busyKey} sizeKey="people-needs-you" tone="accent" answerTransfer={answerTransfer} owedActs={owedActs} onOpenCase={onOpenCase} />
                {unclaimed && (solo && !showUnclaimed ? (
                    <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel px-4 py-2.5" data-unclaimed-collapsed="">
                        <MonoLabel size="sm" tone="warn" weight="bold">{`Unclaimed · ${unclaimed.length.toLocaleString('en-GB')}${model.unclaimedFloor ? '+' : ''}`}</MonoLabel>
                        <ActionButton size="sm" variant="link" className="max-md:min-h-11" aria-expanded={false} onClick={() => setShowUnclaimed(true)}>Show them</ActionButton>
                    </div>
                ) : (
                    <Band id="unclaimed" title="Unclaimed" count={unclaimed.length} floor={model.unclaimedFloor && kind === 'all'} unsure={model.unclaimedUnsure}
                        note={canClaim ? 'Claim to take it on · red past the SLA' : 'Red past the SLA'} items={unclaimed}
                        empty="Nothing unclaimed." onVerb={onVerb} busyKey={busyKey} sizeKey="people-unclaimed" tone="warn" onOpenCase={onOpenCase}
                        under={(it) => {
                            const v = it.verb;
                            if (!give || giving !== it.key || v?.kind !== 'give') return null;
                            return (
                                <li className="border-b border-line-2 px-4 py-3 last:border-b-0" data-needs-you-give={it.key}>
                                    <GiveCase selfId={give.selfId} readOfficers={give.readOfficers} testId="needs-you-give"
                                        give={(to) => give.onGive(v.caseId, to)} onDone={() => setGiving(null)} onCancel={() => setGiving(null)} />
                                </li>
                            );
                        }} />
                ))}
            </div>
            {overriding && owedActs && (
                <OverrideRecusalDialog caseId={overriding} act={owedActs.act} onClose={() => setOverriding(null)}
                    onDone={(answered) => { setOverriding(null); if (answered) onOpenCase(answered); else owedActs.onAnswered(); }} />
            )}
            {read?.month && (
                <aside aria-labelledby="needs-you-month" className="h-fit min-w-0 rounded-xl border border-line bg-panel px-4 py-3.5" data-needs-you-month="">
                    <MonoLabel as="h3" id="needs-you-month" size="sm" tone="ink" weight="bold" className="mb-3">The org, this month</MonoLabel>
                    <Tally items={[
                        { key: 'opened', label: 'Cases opened', value: read.month.opened },
                        { key: 'decided', label: 'Cases decided', value: read.month.decided },
                    ]} />
                </aside>
            )}
        </div>
    );
}
