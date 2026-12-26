import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { EDIT_MINUTES, END_NOTE_MAX, STATEMENT_MAX } from '../../../../lib/justice';
import { useNow } from '../../../../hooks/useNow';
import type { GovCaseRecord, GovCaseSubject } from '../../../../lib/justiceReads';
import type { GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import type { GovPerson } from '../../../../lib/governmentReads';
import type { MemberChipData } from '../../../../types';
import {
    ActionButton, Banner, BenchCard, Chip, Field, MemberChip, Modal, MonoLabel, StatementRow, StepRail, Switch, TextArea,
} from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { useGovRecord } from '../shell/useGovRecord';
import { Frame, type JusticeRecordPageProps } from './JusticeRecords';
import EnterJudgmentDialog from './EnterJudgmentDialog';
import { MemberPick } from './justicePickers';
import { MEMBER_SIDE, ROLE_WORDS, STAGE_TONE, SUBJECT_LABEL, caseTitle, chipOf, landCaseRecord, latestEligibleCount, subjectTarget, subjectWords } from './justiceModel';
import type { GovTarget } from '../shell/govTargets';
import { PROVENANCE_WORDS, benchShort, endLine, paintTurn, passageOf, rightsFor, statementEditable, statusWords, turnRoleOf, watchWords, type TurnPaint } from './caseRecordModel';

/**
 * A court case's record, over its own strict read (`gov_case?id=`; the reader decides who may, ONE 404 otherwise). The
 * crumbs-only PageBar ("Government › Cases › Case 2026-04") with the status chip as the page's one chip (a hearing in
 * warn, its dot the module's one loop, folded by both reduce rules); the passage rail; the allegation in the serif with
 * where it came from; the statements in turn (the kit StatementRow) and the dashed awaiting row; the composer only for the
 * turn's holder (`may.speak`), with its window, Call a member and, in a Court, Name an Advocate. The rail (above the main
 * column on a phone): the bench (the kit BenchCard: office and term, the checks the draw ran, the eligible COUNT), the
 * draw block with the eligible names only for a gov:admin outside the case (`drawAudit`), the member's rights by mode, who
 * can watch (the switch for the accused alone, the sentence for everyone else) and the bench's act (Proceed past this
 * turn). What a viewer may do is the read's `may`; every writer decides again and answers in words.
 */

/** A person the read named (never null here), as the kit MemberChip takes them. */
const chipFor = (p: GovPerson): MemberChipData => ({ id: p.id, name: p.name, avatarUrl: p.avatarUrl });
const messageOf = (err: unknown): string => (err instanceof Error && err.message ? err.message : "That didn't go through. Try again.");

/** The hearing's turn is one key: a statement posted and a turn passed both move it, so a second waits for the first. */
const TURN = 'turn';

/** How often an open case re-reads for a viewer who never hears the Government signal. */
export const CASE_FALLBACK_REREAD_MS = 30_000;

export interface CaseRecordPageProps extends JusticeRecordPageProps {
    /**
     * False when the viewer cannot open Government (no gov:view), so never hears `government_update` (a staff signal): the
     * open case then re-reads on the viewer's own notice and every CASE_FALLBACK_REREAD_MS while the tab shows.
     */
    hearsGovernment?: boolean;
    /** Opens the case's judgment (decided, or lapsed into a not-proven entry). */
    onOpenJudgment?: (id: string) => void;
    /** Opens what a challenge or a removal is about; given only where the viewer may open Government (else the subject is text). */
    onOpenSubject?: (target: GovTarget) => void;
    /** The address names Enter judgment (`form=judgment`); the case's own form page, for its live bench. */
    judging?: boolean;
    /** Opens (true) or leaves (false) Enter judgment's page. */
    onJudge?: (open: boolean) => void;
    /** The read says this viewer may not enter judgment: the form comes off the address, replaced. */
    onJudgeRefused?: () => void;
}

export default function CaseRecordPage({ id, icon, crumbs, bodyClassName, onGone, onOpenJudgment, onOpenSubject, judging = false, onJudge, onJudgeRefused, hearsGovernment = true }: CaseRecordPageProps) {
    // A record re-reads on a change naming its own id, on the relay that names nothing, and on a `case` relay with no id: a
    // closed hearing's write carries none (relay.ts), so for a reader the closing just shut out the ONE 404 takes the
    // hearing off the screen (said in place: the frame judges its 404 once), and one still in it sees the change (one read
    // per open record). Never on `structure`.
    const relayed = useCallback((d: GovernmentUpdateDetail) => d.kind === 'case' && (!d.id || d.id === id), [id]);
    const read = useGovRecord<GovCaseRecord>('gov_case', id, landCaseRecord, relayed, { onStructure: false });
    const record = read.state.status === 'ok' ? read.state.record : null;
    const c = record?.case;
    const live = c?.stage === 'hearing' && !c.paused;
    // A party who never hears the Government signal still sees the hearing move: the open case re-reads on their own
    // notice (id-only, so any of theirs) and on a slow clock while the tab shows; never once the case has ended.
    const fallback = !hearsGovernment && !!c && c.stage !== 'ended';
    const reloadCase = read.reload;
    useEffect(() => {
        if (!fallback) return undefined;
        const again = () => { if (document.visibilityState !== 'hidden') void reloadCase(); };
        const timer = window.setInterval(again, CASE_FALLBACK_REREAD_MS);
        window.addEventListener('app:realtime:notification-update', again);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener('app:realtime:notification-update', again);
        };
    }, [fallback, reloadCase]);
    const { currentUser } = useAuth();
    const mayJudge = !!record?.may.enterJudgment;
    // The shell drives Enter judgment from the address; a record mounted alone holds it in its own state.
    const [judgingHere, setJudgingHere] = useState(false);
    const judgeOpen = onJudge ? judging : judgingHere;
    const judge = onJudge ?? setJudgingHere;
    // The composer's text is the case's, held here: Enter judgment's page takes the body's place, and a bench member who
    // typed a question and opened it finds the question still there on the way back.
    const [draftOf, setDraftOf] = useState<{ caseId: string; body: string }>({ caseId: id, body: '' });
    const draft = draftOf.caseId === id ? draftOf.body : '';
    const setDraft = useCallback((body: string) => setDraftOf({ caseId: id, body }), [id]);
    // A judgment the read does not offer this viewer comes off the address once the read has landed (never while it loads).
    if (!onJudge && judgingHere && record && !mayJudge) setJudgingHere(false);
    useEffect(() => {
        if (onJudge && judgeOpen && record && !mayJudge) onJudgeRefused?.();
    }, [onJudge, judgeOpen, record, mayJudge, onJudgeRefused]);
    if (judgeOpen && record && c && mayJudge) {
        return (
            <EnterJudgmentDialog
                record={record}
                meId={currentUser?.id ?? null}
                icon={icon}
                crumbs={[...crumbs, { label: caseTitle(c.ref), onClick: () => judge(false) }]}
                bodyClassName={bodyClassName}
                onClose={() => judge(false)}
                onDone={() => { judge(false); void read.reload(); }}
            />
        );
    }
    return (
        <Frame
            read={read}
            kind="case"
            title={c ? caseTitle(c.ref) : null}
            chip={c ? (
                <Chip
                    tone={c.paused ? 'neutral' : STAGE_TONE[c.stage]}
                    size="sm"
                    dot
                    boxed
                    className={live ? '[&>span:first-child]:motion-safe:animate-pulse-live' : undefined}
                    data-testid="government-record-status"
                >
                    {statusWords(c)}
                </Chip>
            ) : null}
            icon={icon}
            crumbs={crumbs}
            bodyClassName={bodyClassName}
            onGone={onGone}
        >
            {record && <CaseBody record={record} reload={read.reload} draft={draft} onDraft={setDraft} onOpenJudgment={onOpenJudgment} onOpenSubject={onOpenSubject} onJudge={judge} />}
        </Frame>
    );
}

function CaseBody({ record: read, reload, draft, onDraft: setDraft, onOpenJudgment, onOpenSubject, onJudge }: {
    record: GovCaseRecord; reload: () => Promise<void>; draft: string; onDraft: (body: string) => void;
    onOpenJudgment?: (id: string) => void; onOpenSubject?: (target: GovTarget) => void; onJudge: (open: boolean) => void;
}) {
    const { rpcAction } = useData();
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const meId = currentUser?.id ?? null;
    // The hearing's turn: a statement posted or a turn passed shows at once, the turn moved on, over the read until the next
    // read lands; a refusal takes it back and is said where it happened.
    const turnAct = usePendingAct<TurnPaint>({ slice: read, send: rpcAction });
    const painted = turnAct.pending.get(TURN);
    const record = painted ? paintTurn(read, painted) : read;
    const c = record.case;
    const may = record.may;
    const [composerError, setComposerError] = useState<string | null>(null);
    const me = meId !== null ? { id: meId, name: currentUser?.name ?? '', avatarUrl: currentUser?.avatarUrl ?? null } : null;
    /** One act on the turn: painted now, sent, then the record alone reads again (nothing waits on it). */
    const actOnTurn = (role: TurnPaint['role'], body: string, action: string, payload: Record<string, unknown>) => turnAct.act({
        key: TURN,
        paint: { role, body, author: me, at: new Date().toISOString() },
        action,
        payload: { caseId: c.id, ...payload },
        reconcile: reload,
    });
    const postStatement = async (body: string) => {
        setComposerError(null);
        const r = await actOnTurn(turnRoleOf(read, meId), body, 'gov:add_statement', { body });
        if (r.ok) setDraft(''); else setComposerError(r.words);
    };
    const composing = may.speak && !!record.turn;
    // A refusal whose re-read took the composer away (the turn moved on, the hearing paused) is still said, with the text
    // that was not sent, read only so it can be copied, until the member puts it away.
    const unsent = composerError !== null && !composing;
    const putAway = () => { setComposerError(null); setDraft(''); };
    const isAccused = meId !== null && c.accused?.id === meId;
    const passage = passageOf(record);
    const ended = endLine(c);
    const judgmentId = record.judgmentId;
    const [dialog, setDialog] = useState<'call' | 'advocate' | 'proceed' | 'withdraw' | null>(null);
    const [watchBusy, setWatchBusy] = useState(false);
    const [watchError, setWatchError] = useState<string | null>(null);
    const [askBusy, setAskBusy] = useState(false);
    const [askError, setAskError] = useState<string | null>(null);
    // The author changes a statement's text in its window (gov:edit_statement), in place, through the act path.
    const nowMs = useNow(15_000).getTime();
    const heard = c.stage === 'hearing' && !c.paused;
    const taken = new Set(read.statements.map((s) => s.id));
    const [editing, setEditing] = useState<{ id: string; body: string; proceed: boolean } | null>(null);
    const [editBusy, setEditBusy] = useState(false);
    const [editError, setEditError] = useState<string | null>(null);
    /** The statement whose editor just closed (Cancel, or a change saved): focus goes back to its Edit, or its row once Edit has gone. */
    const refocusRef = useRef<string | null>(null);
    const statementsRef = useRef<HTMLOListElement>(null);
    useEffect(() => {
        const id = refocusRef.current;
        if (editing !== null || id === null) return;
        refocusRef.current = null;
        const list = statementsRef.current;
        if (!list) return;
        const edit = list.querySelector<HTMLElement>(`[data-statement-edit="${CSS.escape(id)}"]`);
        if (edit) { edit.focus(); return; }
        const row = list.children.item(record.statements.findIndex((s) => s.id === id));
        if (row instanceof HTMLElement) { row.tabIndex = -1; row.focus(); }
    }, [editing, record.statements]);

    /** Every write names the case; the record reads again after it. Throws the server's words. */
    const act = useCallback(async (action: string, payload: Record<string, unknown>) => {
        await rpcAction(action, { caseId: c.id, ...payload });
        await reload();
    }, [rpcAction, c.id, reload]);

    const setWatch = async (open: boolean) => {
        setWatchBusy(true);
        setWatchError(null);
        try { await act('gov:set_hearing_closed', { closed: !open }); } catch (err) { setWatchError(messageOf(err)); } finally { setWatchBusy(false); }
    };
    const saveEdit = async () => {
        const body = editing?.body.trim() ?? '';
        if (!editing || !body || editBusy) return;
        setEditBusy(true);
        setEditError(null);
        try {
            await act('gov:edit_statement', { statementId: editing.id, body });
            refocusRef.current = editing.id;
            setEditing(null);
        } catch (err) { setEditError(messageOf(err)); } finally { setEditBusy(false); }
    };
    const answerAsk = async (accept: boolean) => {
        setAskBusy(true);
        setAskError(null);
        try { await act('gov:answer_advocacy', { accept }); } catch (err) { setAskError(messageOf(err)); } finally { setAskBusy(false); }
    };

    // Who a call or an Advocate may not be: the parties, the bench and whoever brought or puts the case (the server's rule).
    const notNameable = [c.accused?.id, c.otherParty?.id, c.referredBy?.id, c.putter?.id, c.called?.id, ...record.bench.map((b) => b.person?.id)]
        .filter((n): n is number => typeof n === 'number');
    const eligible = latestEligibleCount(record);
    const parties = [
        c.accused && { role: c.kind === 'member_dispute' ? 'Named' : 'The member', person: c.accused },
        c.otherParty && { role: 'Brought by', person: c.otherParty },
    ].filter((p): p is { role: string; person: NonNullable<typeof c.accused> } => !!p);

    return (
        <div className="grid overflow-hidden rounded-xl border border-line bg-panel lg:grid-cols-[minmax(0,1fr)_320px]" data-testid="case-record" data-capture-view="classified" data-case-stage={c.stage}>
            {/* ONE panel (24s): the rail heads it on a phone (as the bill's); from lg it is the right column, ruled off. */}
            <aside className="flex min-w-0 flex-col border-b border-line-2 bg-panel-2 lg:col-start-2 lg:row-start-1 lg:border-b-0 lg:border-l" aria-label="About this case" data-testid="case-rail">
                <RailPart title="The bench">
                    {record.bench.length === 0
                        ? <p className="text-[13px] text-mute">No judge sits on this case now.</p>
                        : (
                            <BenchCard
                                judges={record.bench.map((b) => ({ id: `${b.person?.id ?? 'former'}:${b.seatedAt}`, person: chipOf(b.person), office: b.office?.name ?? null, termEnds: b.termEndsAt ? fmt.date(b.termEndsAt) : null }))}
                                checks={record.benchChecks}
                                eligibleCount={eligible}
                            />
                        )}
                    {benchShort(record) && (
                        <p className="text-[12.5px] leading-[1.5] text-warn" data-testid="case-bench-short">
                            {"Couldn't draw a new judge. The case waits for one who can sit, and lapses if no judgment is entered in time."}
                        </p>
                    )}
                </RailPart>

                {record.drawAudit && record.drawAudit.length > 0 && (
                    <RailPart title="The draw" testId="case-draw-audit">
                        {record.drawAudit.map((d) => (
                            <div key={d.drawNo} className="flex flex-col gap-2">
                                <p className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-mute">
                                    {`Draw ${d.drawNo} · ${d.eligible.length} could sit · ${d.recusedCount} set aside`}
                                </p>
                                <ul className="flex flex-wrap gap-x-3 gap-y-1.5" aria-label={`Who could sit at draw ${d.drawNo}`}>
                                    {d.eligible.filter((p): p is GovPerson => p !== null).map((p) => (
                                        <li key={p.id}><MemberChip person={chipFor(p)} density="inline" /></li>
                                    ))}
                                    {d.eligible.some((p) => p === null) && <li className="text-[12.5px] text-mute">and former members</li>}
                                </ul>
                            </div>
                        ))}
                        <p className="text-[12px] leading-[1.5] text-mute">You see who could sit because you administer the government and are not in this case.</p>
                    </RailPart>
                )}

                {c.accused && (
                    <RailPart title="The member's rights" testId="case-rights">
                        <ol className="flex flex-col gap-2">
                            {rightsFor(c.mode).map((r, i) => (
                                <li key={r} className="flex items-start gap-2.5">
                                    <span className="mt-[2px] w-3 font-mono text-[10px] font-bold text-accent">{i + 1}</span>
                                    <span className="min-w-0 flex-1 text-[12.5px] leading-[1.45] text-ink-2">{r}</span>
                                </li>
                            ))}
                        </ol>
                    </RailPart>
                )}

                <RailPart title="Who can watch" testId="case-watch">
                    {may.setHearingClosed
                        ? (
                            <>
                                <Switch
                                    label="Open to the org"
                                    checked={!c.closed}
                                    disabled={watchBusy}
                                    onChange={(next) => { void setWatch(next); }}
                                    consequence="Takes effect now. Closed, only those in the case can read it."
                                    data-testid="case-watch-switch"
                                />
                                <p className="text-[12px] leading-[1.5] text-mute">A hearing can be closed at your request, never at the request of whoever brought it.</p>
                                {watchError && <p className="text-[12.5px] text-risk" role="alert">{watchError}</p>}
                            </>
                        )
                        : <p className="text-[12.5px] leading-[1.5] text-ink-2" data-testid="case-watch-words">{watchWords(c)}</p>}
                </RailPart>

                {(may.proceed || may.withdraw || may.enterJudgment) && (
                    <RailPart title={may.proceed || may.enterJudgment ? "The bench's act" : 'Your case'} testId="case-acts">
                        {/* Enter judgment, for the case's live bench only (the server checks it again, recusal included). */}
                        {may.enterJudgment && (
                            <ActionButton variant="primary" size="sm" className="self-start max-md:min-h-11" onClick={() => onJudge(true)} data-testid="case-enter-judgment">
                                <i className="fa-solid fa-gavel" aria-hidden="true" />
                                Enter judgment
                            </ActionButton>
                        )}
                        {may.proceed && (
                            <>
                                <p className="text-[12.5px] leading-[1.5] text-ink-2">{`This turn's time has passed: ${record.turn?.awaiting ?? 'the turn'}. You may move past it with a reason.`}</p>
                                <ActionButton variant="primary" size="sm" className="self-start max-md:min-h-11" onClick={() => setDialog('proceed')} data-testid="case-proceed">Proceed past this turn</ActionButton>
                            </>
                        )}
                        {may.withdraw && (
                            <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" onClick={() => setDialog('withdraw')} data-testid="case-withdraw">Withdraw the case</ActionButton>
                        )}
                    </RailPart>
                )}
            </aside>

            <article className="flex min-w-0 flex-col lg:col-start-1 lg:row-start-1">
                <div className="border-b border-line-2 px-4 py-4 sm:px-5" data-testid="case-passage">
                    <StepRail variant="passage" label="Where this case stands" steps={passage.steps} current={passage.current} done={passage.done} />
                </div>

                <section className="flex flex-col gap-3 border-b border-line-2 px-4 py-4 sm:px-5" aria-labelledby={`allegation-${c.id}`}>
                    <MonoLabel as="h2" size="xs" tone="accent" weight="bold" id={`allegation-${c.id}`}>The allegation</MonoLabel>
                    <p className="max-w-[640px] whitespace-pre-wrap break-words font-serif text-[15px] leading-[1.65] text-ink" data-testid="case-allegation">{c.allegation}</p>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-mute" data-testid="case-provenance">
                        <span>{PROVENANCE_WORDS[c.basis]}</span>
                        {c.subject && (
                            <>
                                <span className="h-[11px] w-px bg-line" aria-hidden="true" />
                                <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5" data-testid="case-subject">
                                    <span>{SUBJECT_LABEL[c.subject.kind]}</span>
                                    {/* A link to its record only where the viewer may open Government; else text. */}
                                    {onOpenSubject && c.subject
                                        ? <button type="button" className="min-w-0 break-words text-left uppercase text-accent underline-offset-2 hover:underline" onClick={() => onOpenSubject(subjectTarget(c.subject as GovCaseSubject))} data-testid="case-subject-link">{subjectWords(c.subject)}</button>
                                        : <span className="min-w-0 break-words text-ink-2">{subjectWords(c.subject)}</span>}
                                </span>
                            </>
                        )}
                        {parties.map((p) => (
                            <span key={p.role} className="inline-flex items-center gap-1.5">
                                <span className="font-mono text-[10px] uppercase tracking-[0.06em]">{p.role}</span>
                                <span className="font-sans normal-case tracking-normal"><MemberChip person={chipFor(p.person)} density="inline" /></span>
                            </span>
                        ))}
                    </p>
                </section>

                <section className="flex flex-col gap-3 px-4 py-4 sm:px-5" aria-labelledby={`statements-${c.id}`}>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <MonoLabel as="h2" size="xs" tone="accent" weight="bold" id={`statements-${c.id}`}>Statements · in turn</MonoLabel>
                        <span className="flex-1" />
                        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-mute">Nobody may speak out of turn</span>
                    </div>

                    {may.answerAdvocacy && (
                        <Banner
                            tone="warn"
                            variant="boxed"
                            title="You've been asked to speak for the member as their Advocate."
                            action={(
                                <span className="flex flex-wrap gap-2">
                                    <ActionButton variant="primary" size="sm" disabled={askBusy} onClick={() => { void answerAsk(true); }} data-testid="case-ask-accept">Accept</ActionButton>
                                    <ActionButton variant="ghost" size="sm" disabled={askBusy} onClick={() => { void answerAsk(false); }} data-testid="case-ask-decline">Decline</ActionButton>
                                </span>
                            )}
                            data-testid="case-ask"
                        >
                            {askError}
                        </Banner>
                    )}
                    {ended && (
                        <Banner
                            tone={c.stage === 'decided' ? 'warn' : 'info'}
                            variant="boxed"
                            title={ended}
                            action={judgmentId && onOpenJudgment
                                ? <ActionButton variant="link" size="sm" onClick={() => onOpenJudgment(judgmentId)} data-testid="case-judgment-link">Read the judgment</ActionButton>
                                : undefined}
                            data-testid="case-ended"
                        />
                    )}
                    {c.stage === 'hearing' && c.paused && (
                        <Banner tone="info" variant="boxed" title="Government is off, so this case is paused. Nothing is due until it is back on." data-testid="case-paused" />
                    )}

                    {record.statements.length === 0 && !record.turn
                        ? <p className="text-[13px] text-mute">No statements were taken.</p>
                        : (
                            <ol ref={statementsRef} className="flex flex-col gap-2.5" data-testid="case-statements">
                                {record.statements.map((s) => (editing?.id === s.id ? (
                                    <li key={s.id}>
                                        <StatementEdit
                                            proceed={editing.proceed}
                                            body={editing.body}
                                            onBody={(body) => setEditing({ ...editing, body })}
                                            busy={editBusy}
                                            error={editError}
                                            onCancel={() => { refocusRef.current = editing.id; setEditing(null); setEditError(null); }}
                                            onSave={() => { void saveEdit(); }}
                                        />
                                    </li>
                                ) : (
                                    <StatementRow
                                        key={s.id}
                                        role={ROLE_WORDS[s.role] ?? 'Statement'}
                                        person={chipOf(s.author)}
                                        when={fmt.date(s.createdAt)}
                                        body={s.body}
                                        edited={s.editedAt !== null}
                                        side={MEMBER_SIDE.has(s.role) ? 'member' : 'other'}
                                        action={taken.has(s.id) && statementEditable(s, meId, heard, nowMs) ? (
                                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" data-testid="case-statement-edit" data-statement-edit={s.id}
                                                onClick={() => { setEditError(null); setEditing({ id: s.id, body: s.body, proceed: s.role === 'proceed' }); }}>
                                                Edit
                                            </ActionButton>
                                        ) : undefined}
                                    />
                                )))}
                                {record.turn && <StatementRow awaiting={record.turn.awaiting} />}
                            </ol>
                        )}

                    {unsent && (
                        <Banner
                            tone="risk"
                            variant="boxed"
                            title={composerError}
                            action={<ActionButton variant="link" size="sm" onClick={putAway} data-testid="case-unsent-dismiss">Dismiss</ActionButton>}
                            data-testid="case-unsent"
                        >
                            {draft && (
                                <Field label="Your statement, not sent">
                                    <TextArea value={draft} readOnly rows={4} className="font-serif text-[15px] leading-[1.6]" data-testid="case-unsent-text" />
                                </Field>
                            )}
                        </Banner>
                    )}
                    {composing && record.turn && (
                        <Composer
                            awaiting={record.plan.find((t) => t.turn === record.turn?.at)?.holder === 'respondent' ? 'your answer' : record.turn.awaiting}
                            dueAt={record.turn.dueAt}
                            fmt={fmt}
                            body={draft}
                            onBody={setDraft}
                            error={composerError}
                            onSend={(body) => { void postStatement(body); }}
                            extras={(may.callMember || may.nameAdvocate) ? (
                                <>
                                    {may.callMember && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setDialog('call')} data-testid="case-call">Call a member</ActionButton>}
                                    {may.nameAdvocate && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setDialog('advocate')} data-testid="case-advocate">Name an Advocate</ActionButton>}
                                </>
                            ) : null}
                        />
                    )}
                    {!may.speak && (may.callMember || may.nameAdvocate) && (
                        <div className="flex flex-wrap gap-2">
                            {may.callMember && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setDialog('call')} data-testid="case-call">Call a member</ActionButton>}
                            {may.nameAdvocate && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setDialog('advocate')} data-testid="case-advocate">Name an Advocate</ActionButton>}
                        </div>
                    )}
                </section>
            </article>

            {(dialog === 'call' || dialog === 'advocate') && (
                <PersonDialog
                    kind={dialog}
                    asAccused={isAccused}
                    exclude={meId === null ? notNameable : [...notNameable, meId]}
                    onClose={() => setDialog(null)}
                    onSend={(memberId, answersForMe) => act(
                        dialog === 'call' ? 'gov:call_member' : 'gov:name_advocate',
                        dialog === 'call' ? { memberId } : { memberId, ...(isAccused ? { answersForMe } : {}) },
                    ).then(() => setDialog(null))}
                />
            )}
            {(dialog === 'proceed' || dialog === 'withdraw') && (
                <ReasonDialog
                    kind={dialog}
                    onClose={() => setDialog(null)}
                    onSend={dialog === 'proceed'
                        // The passed turn shows behind the dialog at once; the dialog closes on the server's answer, never the re-read.
                        ? (reason) => actOnTurn('proceed', reason, 'gov:proceed_past_turn', { reason }).then((r) => { if (!r.ok) throw new Error(r.words); setDialog(null); })
                        : (reason) => act('gov:withdraw_case', { reason }).then(() => setDialog(null))}
                />
            )}
        </div>
    );
}

function RailPart({ title, testId, children }: { title: string; testId?: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-col gap-3 border-b border-line-2 px-4 py-4 last:border-b-0" data-testid={testId}>
            <MonoLabel as="h2" size="xs" tone="accent" weight="bold">{title}</MonoLabel>
            {children}
        </section>
    );
}

/**
 * The statement composer: only for the turn's holder. A due is never a timeout: after it the bench may move past the turn.
 * The text is the case page's (kept through a refusal and through Enter judgment's page).
 */
function Composer({ awaiting, dueAt, fmt, body, onBody, error, onSend, extras }: {
    awaiting: string; dueAt: string | null; fmt: ReturnType<typeof useFormatDate>; body: string; onBody: (body: string) => void; error: string | null;
    onSend: (body: string) => void; extras: React.ReactNode;
}) {
    const text = body.trim();
    return (
        <form
            className="mt-1 flex flex-col gap-3 rounded-xl border border-accent-line bg-accent-soft px-4 py-3.5"
            onSubmit={(e) => { e.preventDefault(); if (text) onSend(text); }}
            data-testid="case-composer"
        >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-[13.5px] font-semibold text-ink">{`Your turn: ${awaiting}`}</span>
                {dueAt && <span className="font-mono text-[10.5px] text-mute" data-testid="case-composer-due">{`Due ${fmt(dueAt)}. After that the bench may move past it.`}</span>}
            </div>
            <Field label="Your statement" hint={`Up to ${STATEMENT_MAX} characters. It ends your turn. You can change it for ${EDIT_MINUTES} minutes.`}>
                <TextArea value={body} onChange={(e) => onBody(e.target.value)} rows={5} maxLength={STATEMENT_MAX} className="font-serif text-[15px] leading-[1.6]" data-testid="case-statement" />
            </Field>
            {error && <p className="text-[12.5px] text-risk" role="alert" data-testid="case-composer-error">{error}</p>}
            <div className={cx('flex flex-wrap items-center gap-2', extras ? 'justify-between' : 'justify-end')}>
                {extras && <span className="flex flex-wrap gap-2">{extras}</span>}
                <ActionButton type="submit" variant="primary" size="sm" className="max-md:min-h-11" disabled={!text} data-testid="case-statement-send">
                    Add your statement
                </ActionButton>
            </div>
        </form>
    );
}

/**
 * The author's statement (or a bench member's proceed reason) changed in its window, in place of its row; the composer's
 * TextArea pre-filled, capped as the server caps it (STATEMENT_MAX, END_NOTE_MAX for a proceed). A refusal (EDIT_WINDOW,
 * CASE_GONE) is said here in the server's words and the text stays.
 */
function StatementEdit({ proceed, body, onBody, busy, error, onCancel, onSave }: {
    proceed: boolean; body: string; onBody: (body: string) => void; busy: boolean; error: string | null; onCancel: () => void; onSave: () => void;
}) {
    const max = proceed ? END_NOTE_MAX : STATEMENT_MAX;
    // Edit went with its row: the text takes focus as the editor opens, the caret after the words.
    const textRef = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        const el = textRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
    }, []);
    return (
        <form
            className="flex flex-col gap-3 rounded-xl border border-accent-line bg-accent-soft px-4 py-3.5"
            onSubmit={(e) => { e.preventDefault(); if (body.trim()) onSave(); }}
            data-testid="case-statement-editor"
        >
            <Field label={proceed ? 'Your reason' : 'Your statement'} hint={`Up to ${max} characters. It can be changed for ${EDIT_MINUTES} minutes after it was added.`}>
                <TextArea ref={textRef} value={body} onChange={(e) => onBody(e.target.value)} rows={proceed ? 3 : 5} maxLength={max} className="font-serif text-[15px] leading-[1.6]" data-testid="case-statement-edit-text" />
            </Field>
            {error && <p className="text-[12.5px] text-risk" role="alert" data-testid="case-statement-edit-error">{error}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onCancel} data-testid="case-statement-edit-cancel">Cancel</ActionButton>
                <ActionButton type="submit" variant="primary" size="sm" className="max-md:min-h-11" loading={busy} disabled={!body.trim()} data-testid="case-statement-edit-save">Save changes</ActionButton>
            </div>
        </form>
    );
}

export function PersonDialog({ kind, asAccused, exclude, onClose, onSend }: {
    kind: 'call' | 'advocate'; asAccused: boolean; exclude: readonly number[]; onClose: () => void; onSend: (memberId: number, answersForMe: boolean) => Promise<void>;
}) {
    const discardQuestion = useDiscardQuestion();
    const { members, usersMeta } = useMembers();
    const [picked, setPicked] = useState<number | null>(null);
    const [answers, setAnswers] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const call = kind === 'call';
    const submit = async () => {
        if (picked === null || busy) return;
        setBusy(true);
        setError(null);
        try { await onSend(picked, answers); } catch (err) { setError(messageOf(err)); } finally { setBusy(false); }
    };
    return (
        <Modal
            open
            onClose={onClose}
            title={call ? 'Call a member' : 'Name an Advocate'}
            dirty={picked !== null || answers}
            confirmDiscard={discardQuestion}
            consequence={call
                ? 'They speak after your answer. You can call one member, once.'
                : 'They are asked, and may accept or decline. An Advocate is never one of the bench.'}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" disabled={picked === null || busy} data-testid="case-person-send">{call ? 'Call them' : 'Ask them'}</ActionButton>
                </>
            )}
            data-testid="case-person-dialog"
        >
            <div className="flex flex-col gap-3">
                <MemberPick
                    members={members}
                    mayBeCut={!usersMeta || usersMeta.saturated}
                    exclude={exclude}
                    value={picked}
                    onPick={setPicked}
                    label="Find a member"
                    name="case-person"
                    testId="case-person-pick"
                />
                {!call && asAccused && (
                    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[13px] text-ink-2">
                        <input type="checkbox" checked={answers} onChange={(e) => setAnswers(e.target.checked)} className="accent-accent" />
                        They may give my answer for me
                    </label>
                )}
                {error && <Banner tone="risk" variant="boxed" title={error} data-testid="case-person-error" />}
            </div>
        </Modal>
    );
}

export function ReasonDialog({ kind, onClose, onSend }: { kind: 'proceed' | 'withdraw'; onClose: () => void; onSend: (reason: string) => Promise<void> }) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const text = reason.trim();
    const proceed = kind === 'proceed';
    const submit = async () => {
        if (!text || busy) return;
        setBusy(true);
        setError(null);
        try { await onSend(text); } catch (err) { setError(messageOf(err)); } finally { setBusy(false); }
    };
    return (
        <Modal
            open
            onClose={onClose}
            title={proceed ? 'Proceed past this turn' : 'Withdraw the case'}
            dirty={reason !== ''}
            confirmDiscard={discardQuestion}
            tone={proceed ? 'info' : 'warn'}
            consequence={proceed
                ? 'The hearing moves to the next turn. Your reason is recorded on the case, signed by you.'
                : 'The case ends with no finding. The bench leaves and everyone in it is told.'}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant={proceed ? 'primary' : 'danger'} type="submit" disabled={!text || busy} data-testid="case-reason-send">{proceed ? 'Proceed' : 'Withdraw'}</ActionButton>
                </>
            )}
            data-testid="case-reason-dialog"
        >
            <div className="flex flex-col gap-3">
                <Field label="Why" required hint={`Up to ${END_NOTE_MAX} characters.`}>
                    <TextArea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={END_NOTE_MAX} data-testid="case-reason" />
                </Field>
                {error && <Banner tone="risk" variant="boxed" title={error} data-testid="case-reason-error" />}
            </div>
        </Modal>
    );
}
