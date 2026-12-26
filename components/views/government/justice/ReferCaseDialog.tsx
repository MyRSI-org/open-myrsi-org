import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import { ALLEGATION_MAX } from '../../../../lib/justice';
import { isSeatLive } from '../../../../lib/governmentReadTime';
import { toChipData } from '../../../../lib/memberChip';
import type { GovElectionRow, GovOrderCursor, GovOrderRow } from '../../../../lib/governmentReads';
import { ELECTION_SEARCH_MAX, challengeableElectionsQuery, landElectionsPage } from '../elections/electionsListModel';
import { ElectionStatus } from '../../../../types';
import apiService from '../../../../services/apiService';
import { ActionButton, Banner, ChoiceCard, Field, MemberChip, MonoLabel, NumberedStep, TextArea, TextInput, type PageCrumb } from '../../../shared/ui';
import GovFormPage from '../shell/GovFormPage';
import { useLeaveForm } from '../shell/useLeaveForm';
import { LIST, MemberPick, PickRow, type ChipMember } from './justicePickers';
import { isOrderRow } from '../orders/orderModel';
import { isOrderCursor, landPage, ordersQuery } from '../shell/govList';
import {
    CONDUCT_FROM_WORDS, IN_GAME_WORDS, NEVER_LINES, OUTSIDE_GAME_WORDS, REFER_KIND_COPY, REFER_PICK_PAGE, holdsPoweredSeat, landReferPreview,
    landReferResult, referInput, referKindsFor, targetFits, type ReferKind, type ReferPreview, type ReferTarget,
} from './referModel';

/**
 * Refer a case (24r as the form's copy): a page of its own in three numbered steps. 1 the kind: only the kinds this
 * referrer may bring from here (a dispute with another member; from a seat with a power.
 *     a challenge to an order or an election, and removal from office while the court hears it). Contested conduct comes
 *     from People Ops, said once.
 *   2 who and what: a picker over the org's members, orders, elections or live seats (ids only), the allegation in the
 *     serif field, the four things the court may never do, and the attestation: "This is about conduct in the game", with
 *     the route for something outside it (People Ops' Open a case for an officer, else "Tell a People Ops officer").
 *   3 the bench: the server's forecast (`gov:preview_case`) or its refusal, in its words.
 * Refer the case sends `gov:refer_case`; every refusal comes back in the server's words with the page left open. The
 * page decides nothing: the server reads the basis, the people and the bench again.
 */
export interface ReferCaseDialogProps {
    /** Leaves the page (Cancel and the crumbs ask first while it holds input). */
    onClose: () => void;
    /** The crumbs before the page's own (Government, Cases). */
    crumbs?: readonly PageCrumb[];
    icon?: string;
    bodyClassName?: string;
    /** The case it opened (its record opens next). */
    onReferred: (caseId: string) => void;
    /** People Ops' Open a case, for an officer (the attestation's route); null: the words "Tell a People Ops officer." */
    onPeopleOps: (() => void) | null;
}

const messageOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);
const CHECK_FAILED = "Couldn't check who can sit. Try again.";

type BenchState =
    | { at: string; status: 'ok'; preview: ReferPreview }
    | { at: string; status: 'refused'; words: string };

export default function ReferCaseDialog({ onClose, onReferred, onPeopleOps, crumbs = [], icon = 'fa-landmark', bodyClassName }: ReferCaseDialogProps) {
    const { rpcAction } = useData();
    const { currentUser } = useAuth();
    const { members, usersMeta } = useMembers();
    const { governmentConfig, governmentPositions, governmentPositionHolders, refreshGovernment } = useGovernment();
    const { addToast, confirm } = useNotification();
    const nowMs = useNow(60_000).getTime();
    const meId = currentUser?.id ?? null;

    const kinds = useMemo(() => referKindsFor({
        poweredSeat: holdsPoweredSeat(meId, governmentPositions, governmentPositionHolders, nowMs),
        hearsRemoval: governmentConfig?.justiceHearsRemoval,
    }), [meId, governmentPositions, governmentPositionHolders, nowMs, governmentConfig?.justiceHearsRemoval]);
    const [kindPicked, setKindPicked] = useState<ReferKind | null>(null);
    const kind: ReferKind | null = kindPicked && kinds.includes(kindPicked) ? kindPicked : kinds.length === 1 ? kinds[0] : null;
    const [target, setTarget] = useState<ReferTarget | null>(null);
    const [subjectOn, setSubjectOn] = useState<'order' | 'election'>('order');
    const [allegation, setAllegation] = useState('');
    const [inGame, setInGame] = useState(false);
    const [bench, setBench] = useState<BenchState | null>(null);
    const [busy, setBusy] = useState(false);
    const [sendError, setSendError] = useState<string | null>(null);

    const chooseKind = (k: ReferKind) => { setKindPicked(k); setTarget(null); setSendError(null); };
    const picked = kind !== null && targetFits(kind, target) ? target : null;

    // Step 3: the forecast for exactly what is chosen (and each Check again). An answer is shown only for the choice it was
    // asked for (`at`), so a newer choice never shows an older answer, and "checking" is simply "no answer for this yet".
    const [attempt, setAttempt] = useState(0);
    const askedFor = picked && kind ? `${JSON.stringify(referInput(kind, picked))}#${attempt}` : null;
    const seqRef = useRef(0);
    const check = useCallback(async (k: ReferKind, t: ReferTarget, at: string) => {
        const mine = ++seqRef.current;
        let next: BenchState;
        try {
            const landed = landReferPreview(await rpcAction('gov:preview_case', referInput(k, t)));
            next = landed ? { at, status: 'ok', preview: landed } : { at, status: 'refused', words: CHECK_FAILED };
        } catch (err) {
            next = { at, status: 'refused', words: messageOf(err, CHECK_FAILED) };
        }
        if (mine === seqRef.current) setBench(next);
    }, [rpcAction]);
    useEffect(() => { if (kind && picked && askedFor) void check(kind, picked, askedFor); }, [kind, picked, askedFor, check]);
    const benchHere = bench && bench.at === askedFor ? bench : null;
    const checking = askedFor !== null && benchHere === null;
    const forecast = benchHere?.status === 'ok' && benchHere.preview.refusal === null ? benchHere.preview.forecast : null;

    const text = allegation.trim();
    const textOk = text !== '' && text.length <= ALLEGATION_MAX;
    const ready = !!kind && !!picked && textOk && inGame && forecast !== null && !busy;

    const submit = async () => {
        if (!ready || !kind || !picked) return;
        setBusy(true);
        setSendError(null);
        try {
            const opened = landReferResult(await rpcAction('gov:refer_case', { ...referInput(kind, picked), allegation: text, inGame: true }));
            if (!opened) throw new Error("The case may not have opened. Check Cases before referring it again.");
            addToast(`Case ${opened.ref} opened`, <i className="fa-solid fa-building-columns" />, '', { variant: 'success', description: 'The bench is drawn and the parties are told.' });
            onReferred(opened.caseId);
        } catch (err) {
            setSendError(messageOf(err, "That didn't go through. Try again."));
        } finally {
            setBusy(false);
        }
    };

    const dirty = allegation.trim() !== '' || target !== null;
    const askDiscard = useCallback(() => confirm({ title: 'Discard this case?', message: 'What you wrote is not kept.', confirmText: 'Discard' }), [confirm]);
    const leave = useLeaveForm(dirty && !busy, askDiscard, onClose);

    return (
        <GovFormPage
            icon={icon}
            crumbs={crumbs}
            bodyClassName={bodyClassName}
            title="Refer a case"
            consequence="The bench is drawn when you refer it, and whoever the case names is told."
            leave={leave}
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={() => { void leave(); }} data-testid="refer-cancel">Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" disabled={!ready} data-testid="refer-submit">
                        {busy ? 'Referring' : 'Refer the case'}
                    </ActionButton>
                </>
            )}
            data-testid="refer-case"
        >
            <div className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-8">
                <div className="flex min-w-0 flex-col gap-7">
                    <NumberedStep n={1} title="What kind of case" done={kind !== null}>
                        <ChoiceCard
                            name="refer-kind"
                            legend="What kind of case"
                            hideLegend
                            columns={1}
                            options={kinds.map((k) => ({
                                value: k,
                                title: REFER_KIND_COPY[k].title,
                                sentence: REFER_KIND_COPY[k].sentence,
                                badge: <span className="whitespace-nowrap">{REFER_KIND_COPY[k].badge}</span>,
                                icon: REFER_KIND_COPY[k].icon,
                            }))}
                            value={kind}
                            onChange={chooseKind}
                        />
                        {/* A seat is what brings more than a dispute: with the offices not read, what is offered is not all there is. */}
                        {governmentConfig === null && <Unavailable what="the offices" onRetry={() => { void refreshGovernment(); }} className="mt-2.5" data-testid="refer-offices-unread" />}
                        <p className="mt-2.5 text-[12.5px] leading-[1.5] text-mute" data-testid="refer-conduct-from">{CONDUCT_FROM_WORDS}</p>
                    </NumberedStep>

                    <NumberedStep n={2} title="Who or what, and what happened" done={!!picked && textOk && inGame}>
                        {!kind
                            ? <p className="text-[13px] text-mute">Choose the kind of case first.</p>
                            : (
                                <div className="flex flex-col gap-5">
                                    {kind === 'member_dispute' && (
                                        <MemberPick
                                            members={members}
                                            mayBeCut={!usersMeta || usersMeta.saturated}
                                            exclude={meId === null ? [] : [meId]}
                                            value={target?.on === 'member' ? target.id : null}
                                            onPick={(id) => setTarget({ on: 'member', id })}
                                        />
                                    )}
                                    {kind === 'order_or_election' && (
                                        <div className="flex flex-col gap-3">
                                            <ChoiceCard
                                                name="refer-subject"
                                                legend="What is challenged"
                                                legendStyle="label"
                                                variant="chip"
                                                chipCase="sentence"
                                                options={[{ value: 'order', title: 'An order' }, { value: 'election', title: 'An election' }]}
                                                value={subjectOn}
                                                onChange={(v) => { setSubjectOn(v as 'order' | 'election'); setTarget(null); }}
                                            />
                                            {subjectOn === 'order'
                                                ? <OrderPick value={target?.on === 'order' ? target.id : null} onPick={(id) => setTarget({ on: 'order', id })} />
                                                : (
                                                    <ElectionPick
                                                        value={target?.on === 'election' ? target.id : null}
                                                        onPick={(id) => setTarget({ on: 'election', id })}
                                                    />
                                                )}
                                        </div>
                                    )}
                                    {kind === 'office_removal' && (
                                        <SeatPick
                                            seats={governmentPositionHolders.filter((h) => h.userId !== meId && isSeatLive(h, nowMs))}
                                            offices={governmentPositions}
                                            members={members}
                                            value={target?.on === 'holder' ? target.id : null}
                                            onPick={(id) => setTarget({ on: 'holder', id })}
                                        />
                                    )}

                                    <Field label="What happened" required hint={`Say what happened in the game, in up to ${ALLEGATION_MAX} characters. The bench and the parties read it as written.`}>
                                        <TextArea
                                            value={allegation}
                                            onChange={(e) => setAllegation(e.target.value)}
                                            rows={5}
                                            maxLength={ALLEGATION_MAX}
                                            className="font-serif text-[15px] leading-[1.6]"
                                            data-testid="refer-allegation"
                                        />
                                    </Field>

                                    {/* Below lg the rail falls under the steps, so the four lines are said here, before the box. */}
                                    <NeverList headingId="refer-never-step" className="flex lg:hidden" data-testid="refer-never-step" />

                                    <div className="rounded-xl border border-line bg-panel-2 px-4 py-3.5" data-testid="refer-attest">
                                        <label className="flex cursor-pointer items-start gap-3 max-md:min-h-11">
                                            <input type="checkbox" checked={inGame} onChange={(e) => setInGame(e.target.checked)} className="mt-1 accent-accent" data-testid="refer-in-game" />
                                            <span className="text-[13.5px] font-semibold text-ink">{IN_GAME_WORDS}</span>
                                        </label>
                                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-2 pt-2.5 text-[12.5px] text-mute" data-testid="refer-outside">
                                            <span>{`${OUTSIDE_GAME_WORDS}?`}</span>
                                            {onPeopleOps
                                                ? <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onPeopleOps} data-testid="refer-people-ops">Open a People Ops case</ActionButton>
                                                : <span className="text-ink-2">Tell a People Ops officer.</span>}
                                        </div>
                                    </div>
                                </div>
                            )}
                    </NumberedStep>

                    <NumberedStep n={3} title="The bench" done={forecast !== null}>
                        <div aria-live="polite" data-testid="refer-bench">
                            {!picked && <p className="text-[13px] text-mute">Once you choose who or what it is about, the court checks who can sit.</p>}
                            {checking && <BlockSkeleton rows={1} label="Checking who can sit" delay={SKELETON_DELAY_MS} />}
                            {forecast !== null && (
                                <p className="flex items-center gap-2 text-[13.5px] text-ink-2" data-testid="refer-forecast">
                                    <i className="fa-solid fa-shuffle text-[11px] text-faint" aria-hidden="true" />
                                    {forecast}
                                </p>
                            )}
                            {benchHere?.status === 'ok' && benchHere.preview.refusal && (
                                <Banner tone="risk" variant="boxed" title={benchHere.preview.refusal.words} data-testid="refer-refusal" />
                            )}
                            {benchHere?.status === 'refused' && (
                                <Banner
                                    tone="risk"
                                    variant="boxed"
                                    title={benchHere.words}
                                    action={<ActionButton variant="link" size="sm" onClick={() => setAttempt((n) => n + 1)}>Check again</ActionButton>}
                                    data-testid="refer-refusal"
                                />
                            )}
                        </div>
                    </NumberedStep>

                    {sendError && <Banner tone="risk" variant="boxed" icon={<i className="fa-solid fa-circle-exclamation" />} title="Not referred" data-testid="refer-error">{sendError}</Banner>}
                </div>

                {/* From lg, the rail at the right of the steps (24r); below it, step 2 says the same lines before the box. */}
                <NeverList as="aside" headingId="refer-never" className="hidden lg:flex lg:self-start" data-testid="refer-never" />
            </div>
        </GovFormPage>
    );
}

/** 24r's "may never" list (stated before the attestation). Drawn once per breakpoint: the rail from lg, step 2 below. */
function NeverList({ as: Tag = 'div', headingId, className, 'data-testid': testId }: {
    as?: 'div' | 'aside'; headingId: string; /** Its display at each breakpoint (it is drawn once per breakpoint). */ className: string; 'data-testid'?: string;
}) {
    return (
        <Tag className={`min-w-0 flex-col gap-3 rounded-xl border border-risk/30 bg-risk/5 px-4 py-4 ${className}`} aria-labelledby={headingId} data-testid={testId}>
            <MonoLabel as="h3" size="xs" tone="accent" weight="bold" id={headingId}>The court may never</MonoLabel>
            <ul className="flex flex-col gap-3">
                {NEVER_LINES.map((l) => (
                    <li key={l.title} className="flex items-start gap-2.5">
                        <i className="fa-solid fa-xmark mt-[3px] w-3 text-[11px] text-risk" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                            <span className="block text-[13px] font-semibold text-ink">{l.title}</span>
                            <span className="mt-0.5 block text-[12px] leading-[1.5] text-mute">{l.words}</span>
                        </span>
                    </li>
                ))}
            </ul>
        </Tag>
    );
}

// ── The pickers: ids only, each the server's to check again ─────────────────────────────

/** Orders as the Orders pages read them (`gov_orders`, every order this viewer may see), less drafts: a draft is not there to challenge. */
function OrderPick({ value, onPick }: { value: string | null; onPick: (id: string) => void }) {
    const [q, setQ] = useState('');
    const [asked, setAsked] = useState('');
    const [attempt, setAttempt] = useState(0);
    // The answer for one search (and attempt): "reading" is simply "no answer for this yet".
    const [answer, setAnswer] = useState<{ for: string; status: 'error' } | { for: string; status: 'ok'; rows: GovOrderRow[] } | null>(null);
    const seqRef = useRef(0);
    useEffect(() => {
        const t = setTimeout(() => setAsked(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);
    const key = `${asked}#${attempt}`;
    const read = useCallback(async (search: string, at: string) => {
        const mine = ++seqRef.current;
        const raw: unknown = await apiService.getStateSubset(ordersQuery('all', search, REFER_PICK_PAGE, null)).catch(() => null);
        const page = landPage<GovOrderRow, GovOrderCursor>(raw, 'govOrders', isOrderRow, isOrderCursor);
        if (mine === seqRef.current) setAnswer(page ? { for: at, status: 'ok', rows: page.rows.filter((r) => r.status !== 'draft') } : { for: at, status: 'error' });
    }, []);
    useEffect(() => { void read(asked, key); }, [asked, key, read]);
    const state = answer && answer.for === key ? answer : { status: 'loading' as const };
    return (
        <div className="flex flex-col gap-2.5" data-testid="refer-order-pick">
            <Field label="The order">
                <TextInput type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Number or title" maxLength={80} autoComplete="off" />
            </Field>
            {state.status === 'loading' && <BlockSkeleton rows={4} label="Reading the orders" delay={SKELETON_DELAY_MS} />}
            {state.status === 'error' && (
                <p className="flex flex-wrap items-center gap-x-3 text-[13px] text-mute">
                    {"Couldn't read the orders."}
                    <ActionButton variant="link" size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</ActionButton>
                </p>
            )}
            {state.status === 'ok' && (state.rows.length === 0
                ? <p className="text-[13px] text-mute">{asked ? 'No order matches that.' : 'No order has been issued.'}</p>
                : (
                    <ul className={LIST} role="radiogroup" aria-label="Orders">
                        {state.rows.map((o) => (
                            <PickRow key={o.id} name="refer-order" checked={value === o.id} onPick={() => onPick(o.id)}>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13.5px] font-semibold text-ink">{o.number ? `${o.number} · ${o.title}` : o.title}</span>
                                    <span className="block font-mono text-[10.5px] uppercase tracking-[0.06em] text-mute">{o.issuerOffice?.name ?? o.status}</span>
                                </span>
                            </PickRow>
                        ))}
                    </ul>
                ))}
        </div>
    );
}

/**
 * Elections as the Elections page reads them (`gov_elections`, keyset newest first, the search in SQL), less drafts: a draft
 * is not there to challenge. A read that failed is said with Try again, never "No election is listed here", and every
 * election past the government bundle's 50 is reachable by its title.
 */
function ElectionPick({ value, onPick }: { value: number | null; onPick: (id: number) => void }) {
    const [q, setQ] = useState('');
    const [asked, setAsked] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [answer, setAnswer] = useState<{ for: string; status: 'error' } | { for: string; status: 'ok'; rows: GovElectionRow[] } | null>(null);
    const seqRef = useRef(0);
    useEffect(() => {
        const t = setTimeout(() => setAsked(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);
    const key = `${asked}#${attempt}`;
    const read = useCallback(async (search: string, at: string) => {
        const mine = ++seqRef.current;
        const raw: unknown = await apiService.getStateSubset(challengeableElectionsQuery(search, REFER_PICK_PAGE)).catch(() => null);
        const page = landElectionsPage(raw);
        if (mine === seqRef.current) setAnswer(page ? { for: at, status: 'ok', rows: page.rows.filter((r) => r.status !== ElectionStatus.Draft) } : { for: at, status: 'error' });
    }, []);
    useEffect(() => { void read(asked, key); }, [asked, key, read]);
    const state = answer && answer.for === key ? answer : { status: 'loading' as const };
    return (
        <div className="flex flex-col gap-2.5" data-testid="refer-election-pick">
            <Field label="The election">
                <TextInput type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title" maxLength={ELECTION_SEARCH_MAX} autoComplete="off" />
            </Field>
            {state.status === 'loading' && <BlockSkeleton rows={4} label="Reading the elections" delay={SKELETON_DELAY_MS} />}
            {state.status === 'error' && (
                <p className="flex flex-wrap items-center gap-x-3 text-[13px] text-mute">
                    {"Couldn't read the elections."}
                    <ActionButton variant="link" size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</ActionButton>
                </p>
            )}
            {state.status === 'ok' && (state.rows.length === 0
                ? <p className="text-[13px] text-mute">{asked ? 'No election matches that.' : 'No election has been called.'}</p>
                : (
                    <ul className={LIST} role="radiogroup" aria-label="Elections">
                        {state.rows.map((e) => (
                            <PickRow key={e.id} name="refer-election" checked={value === e.id} onPick={() => onPick(e.id)}>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13.5px] font-semibold text-ink">{e.title}</span>
                                    <span className="block font-mono text-[10.5px] uppercase tracking-[0.06em] text-mute">{e.status}</span>
                                </span>
                            </PickRow>
                        ))}
                    </ul>
                ))}
        </div>
    );
}

function SeatPick({ seats, offices, members, value, onPick }: {
    seats: readonly { id: number; userId: number; positionId: number }[];
    offices: readonly { id: number; name: string }[];
    members: readonly ChipMember[];
    value: number | null;
    onPick: (id: number) => void;
}) {
    const officeOf = useMemo(() => new Map(offices.map((o) => [o.id, o.name])), [offices]);
    const memberOf = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
    const rows = seats.filter((s) => officeOf.has(s.positionId));
    return (
        <div className="flex flex-col gap-2.5" data-testid="refer-seat-pick">
            <MonoLabel size="xs" tone="faint">Whose seat</MonoLabel>
            {rows.length === 0
                ? <p className="text-[13px] text-mute">Nobody else holds a seat now.</p>
                : (
                    <ul className={LIST} role="radiogroup" aria-label="Seats">
                        {rows.map((s) => {
                            const m = memberOf.get(s.userId);
                            const office = officeOf.get(s.positionId) ?? '';
                            return (
                                <PickRow key={s.id} name="refer-seat" checked={value === s.id} onPick={() => onPick(s.id)}>
                                    {m
                                        ? <MemberChip userId={m.id} person={toChipData(m)} density="row" link="none" peek={false} meta={office} className="min-w-0 flex-1" />
                                        : <span className="min-w-0 flex-1 text-[13.5px] text-ink-2">{office}</span>}
                                </PickRow>
                            );
                        })}
                    </ul>
                )}
        </div>
    );
}
