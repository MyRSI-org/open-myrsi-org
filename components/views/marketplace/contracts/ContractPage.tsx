import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { isClientTier } from '../../../../lib/clientTier';
import { moduleOn } from '../../../../lib/modules';
import ReportListingDialog from '../listings/ReportListingDialog';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { MARKETPLACE_WORDS, MESSAGE_BODY_MAX } from '../../../../lib/marketplace';
import { MARKETPLACE_NAV } from '../../../../lib/moduleNav';
import type { ContractActView, ContractPageView, ThreadMessage, ThreadPage, TraderFace } from '../../../../lib/marketplaceReads';
import { ActionButton, Field, Modal, PageBar, StatusChip, TextArea, refusalWords } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { cx } from '../../../shared/ui/surface/cx';
import { useSentWords } from '../../../shared/ui/surface/useSentWords';
import { MarketCard, MarketSkeleton, MarketUnavailable, TraderMark } from '../shared/marketParts';
import { count, kindWord, uec } from '../shared/marketWords';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import ContractRail from './ContractRail';
import {
    CANCEL_REASON_MAX, RATING_WORDS_MAX, conversationOpen, dayWords, landContractPage, mayRate, moneyOf, movementOf, nextStepOf,
    sideWord, stagesInOrder, statusWords,
} from './contractModel';
import PageBody from '../../../shared/ui/surface/PageBody';

/**
 * The kit PageBar (Marketplace › Contract 4F2A91C0, crumbs only), the rail and its pulse while in progress, the agreed
 * terms in the serif, the seller and the buyer (the org in its actor mark and the member who acted for it, a member of
 * another org as the guest label), the stages with their movement for both sides, an org buyer's Received across orgs and,
 * for our own side only, the money state of each line (Retry where our line was not written); What happens next as one verb
 * with its effect said before the click; the conversation (post_message, marked; closed once the contract has ended). Each
 * side opens its Trading record: the other side's by this contract (`&counterparty=`, never a member id), the viewer's own
 * as a member. Plain milestones are ticked by the seller only (the writer's rule). From lg the page is two columns, as 1g:
 * the rail, the terms, the sides, the stages and the milestones, with What happens next, the conversation and Ending it
 * early beside them; below lg one column. Unseen is the server's ONE 404 in its words; a failed read Unavailable with Try
 * again. Report (`marketplace:report_contract`) beside the status for a party holding marketplace:contract while the
 * Marketplace is on for them (a Client's client_visible switch too); ended contracts keep it, a report being the way on
 * once the conversation closes. Hidden, never greyed, while it is off (the page stays open then, as live work).
 */
/** The Marketplace is on for this viewer: the module, and for a Client the client_visible switch (MarketplaceLiveWorkContext's rule). */
const marketplaceOnFor = (features: Parameters<typeof moduleOn>[0], isClient: boolean): boolean =>
    moduleOn(features, 'marketplace') && (!isClient || (features?.marketplace as { client_visible?: unknown } | undefined)?.client_visible !== false);
type Load = { state: 'loading' } | { state: 'ready'; view: ContractPageView } | { state: 'gone' } | { state: 'failed' };
const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};
const errWords = (err: unknown): string | undefined => (err instanceof Error && err.message ? err.message : undefined);
/** How many later pages a post follows to reach its own message (past it, Show later messages carries on). */
const FOLLOW_PAGES_MAX = 20;
const TONE_TEXT: Readonly<Record<string, string>> = Object.freeze({ ok: 'text-ok', accent: 'text-accent', mute: 'text-dim', risk: 'text-risk', warn: 'text-warn' });

/** The member who last acted for an org side (the read names them), or null. */
function actedFor(acts: readonly ContractActView[], side: string): TraderFace | null {
    const mine = acts.filter((a) => a.side === side && a.asOrg);
    return mine.length > 0 ? mine[mine.length - 1].by : null;
}

function Party({ label, face, acted, ownOrgName, record }: {
    label: string; face: TraderFace; acted: TraderFace | null; ownOrgName: string;
    /** Their Trading record: the words and where it opens; null where there is none to open. */
    record: { words: string; open: () => void } | null;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-2" data-testid={`contract-${label.toLowerCase()}`}>
            <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">{label}</p>
            <TraderMark face={face} ownOrgName={ownOrgName} className="max-w-full" />
            {face.kind === 'org' && acted && (
                <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-mute" data-testid={`contract-${label.toLowerCase()}-acted`}>
                    <span>Acted for it:</span>
                    <TraderMark face={acted} ownOrgName={ownOrgName} />
                </p>
            )}
            {record && (
                <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" onClick={record.open} data-testid={`contract-${label.toLowerCase()}-record`}>
                    {record.words}
                </ActionButton>
            )}
        </div>
    );
}

/** A side that has a record to open: a member still named, an org (ours or another, still on the platform), a guest. */
const hasRecord = (face: TraderFace): boolean => (face.kind === 'member' ? face.memberId !== null : face.kind !== 'gone');

function Message({ m, ownOrgName, sending = false }: { m: ThreadMessage; ownOrgName: string; sending?: boolean }) {
    return (
        <li className={cx('flex flex-col gap-1.5', m.mine ? 'items-end' : 'items-start')} data-testid="contract-message" data-mine={m.mine ? 'yes' : 'no'} data-sending={sending ? '' : undefined}>
            <p
                className={cx('max-w-[min(520px,100%)] whitespace-pre-wrap break-words rounded-[11px] border px-3.5 py-2.5 text-[13px] leading-[1.55]', m.mine ? 'border-accent/30 bg-accent-soft text-ink' : 'border-line bg-well text-ink')}
                data-capture={m.body.capture}
            >
                {m.body.text}
            </p>
            <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                {m.mine ? <span>You</span> : <TraderMark face={m.author} ownOrgName={ownOrgName} link="none" />}
                <span aria-hidden="true">·</span>
                <span>{sending ? 'Sending' : dayWords(m.at) ?? ''}</span>
            </span>
        </li>
    );
}

export default function ContractPage({ id }: { id: string }) {
    const { rpcAction, orgMeta } = useData();
    const { currentUser, hasPermission } = useAuth();
    // A party reports the contract while the Marketplace is on for them (report_contract starts work, so it is refused off).
    const mayReport = hasPermission('marketplace:contract') && marketplaceOnFor(orgMeta?.features, isClientTier(currentUser, orgMeta));
    const [reporting, setReporting] = useState(false);
    const { openMarketplace } = useNavActions();
    const { addToast } = useNotification();
    const ownOrgName = useOwnOrgName();
    const [load, setLoad] = useState<Load>({ state: 'loading' });
    const [nonce, setNonce] = useState(0);
    const nonceRef = useRef(0);
    useEffect(() => { nonceRef.current = nonce; }, [nonce]);

    // Every read of the page is ordered, the one after a post among them: one that began before a later one never lands after it.
    const readSeqRef = useRef(0);
    useEffect(() => {
        let gone = false;
        const mine = ++readSeqRef.current;
        rpcAction('marketplace:contract_page', { contractId: id }).then(
            (raw: unknown) => {
                if (gone || mine !== readSeqRef.current) return;
                const view = landContractPage(raw);
                setLoad(view ? { state: 'ready', view } : { state: 'failed' });
            },
            (err: unknown) => { if (!gone && mine === readSeqRef.current) setLoad((l) => (statusOf(err) === 404 ? { state: 'gone' } : l.state === 'ready' ? l : { state: 'failed' })); },
        );
        return () => { gone = true; };
    }, [rpcAction, id, nonce]);
    // Read again in place (no skeleton): after an act, and when the window regains focus.
    const refresh = useCallback(() => setNonce((n) => n + 1), []);
    const retry = useCallback(() => { setLoad({ state: 'loading' }); setNonce((n) => n + 1); }, []);
    useEffect(() => {
        const onFocus = () => refresh();
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [refresh]);

    // The conversation past its first page, and what the viewer is writing.
    const [laterGot, setLaterGot] = useState<{ nonce: number; messages: ThreadMessage[]; next: number | null } | null>(null);
    const later = laterGot?.nonce === nonce ? laterGot : null;
    const [loadingLater, setLoadingLater] = useState(false);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    const [ending, setEnding] = useState(false);
    const [reason, setReason] = useState('');
    // Why the cancel did not go through, said in its dialog (a toast is under the backdrop); cleared on the next try.
    const [cancelRefusal, setCancelRefusal] = useState<string | null>(null);
    const discardQuestion = useDiscardQuestion();
    const [stars, setStars] = useState(0);
    const [ratingWords, setRatingWords] = useState('');
    const reasonRef = useRef<HTMLTextAreaElement>(null);

    const back = () => openMarketplace('contracts');
    const view = load.state === 'ready' ? load.view : null;
    const crumbs = [{ label: MARKETPLACE_NAV.label, onClick: back }, { label: view ? `Contract ${view.reference.replace(/^MKT-/, '')}` : 'A contract' }];

    const act = async (key: string, action: string, payload: Record<string, unknown>, done: string) => {
        if (busy) return false;
        setBusy(key);
        try {
            await rpcAction(action, { contractId: id, ...payload });
            addToast(done, null, '', { variant: 'success' });
            refresh();
            return true;
        } catch (err) {
            addToast(errWords(err) ?? "That didn't go through. Try again.", null, '', { variant: 'error' });
            return false;
        } finally {
            setBusy(null);
        }
    };

    // The cancel's own act: it stays in its dialog until it lands, and a refusal is said there.
    const cancel = async () => {
        if (busy) return;
        setBusy('cancel');
        setCancelRefusal(null);
        try {
            await rpcAction('marketplace:cancel_contract', { contractId: id, reason: reason.trim() });
            addToast('Contract cancelled', null, '', { variant: 'success' });
            refresh();
            setEnding(false);
            setReason('');
        } catch (err) {
            setCancelRefusal(refusalWords(err, "That didn't go through. Try again."));
        } finally {
            setBusy(null);
        }
    };

    // After the viewer posts, the page is read again and its conversation followed to the end, where the message now is (a
    // conversation longer than a page would otherwise show it only behind Show later messages). Bounded; a read that fails
    // falls back to the plain read again; one a later read overtook lands nothing.
    const readToTheEnd = async () => {
        const mine = ++readSeqRef.current;
        try {
            const fresh = landContractPage(await rpcAction('marketplace:contract_page', { contractId: id }));
            if (!fresh) throw new Error();
            const tail: ThreadMessage[] = [];
            let after = fresh.thread.next;
            for (let pages = 0; after !== null && pages < FOLLOW_PAGES_MAX; pages++) {
                const page = await rpcAction('marketplace:thread', { contractId: id, after }) as ThreadPage;
                if (!page || !Array.isArray(page.messages)) throw new Error();
                tail.push(...page.messages);
                after = page.next;
            }
            if (mine !== readSeqRef.current) return;
            setLoad({ state: 'ready', view: fresh });
            setLaterGot({ nonce: nonceRef.current, messages: tail, next: after });
        } catch {
            if (mine === readSeqRef.current) refresh();
        }
    };

    // A message is in the conversation from the press, until a read that began after the answer lands.
    const ownWords = useMemo(
        () => [...(view?.thread.messages ?? []), ...(later?.messages ?? [])].filter((m) => m.mine).map((m) => m.body.text),
        [view, later],
    );
    const message = useSentWords({
        slice: view,
        own: ownWords,
        send: (body) => rpcAction('marketplace:post_message', { contractId: id, body }),
        reconcile: readToTheEnd,
        fallback: "That didn't go through. Try again.",
    });
    const send = async (e: React.FormEvent) => {
        e.preventDefault();
        const body = draft.trim();
        if (!body || message.busy) return;
        if (body.length > MESSAGE_BODY_MAX) { addToast(MARKETPLACE_WORDS.MESSAGE_TOO_LONG.words, null, '', { variant: 'error' }); return; }
        setDraft('');
        const refused = await message.say(body);
        if (refused === null) return;
        setDraft(draft);
        addToast(refused, null, '', { variant: 'error' });
    };

    const showLater = async (after: number) => {
        setLoadingLater(true);
        try {
            const page = await rpcAction('marketplace:thread', { contractId: id, after }) as ThreadPage;
            if (!page || !Array.isArray(page.messages)) throw new Error();
            setLaterGot((l) => ({ nonce, messages: [...(l?.nonce === nonce ? l.messages : []), ...page.messages], next: page.next }));
        } catch {
            addToast("Couldn't read the rest of the conversation. Try again.", null, '', { variant: 'error' });
        } finally {
            setLoadingLater(false);
        }
    };

    if (!view) {
        return (
            <div className="flex h-full flex-col overflow-hidden bg-ground" data-testid="contract-page">
                <PageBar icon={MARKETPLACE_NAV.icon} crumbs={crumbs} pageGutter />
                <PageBody className="py-5">
                    <div className="rounded-[11px] border border-line bg-panel">
                        {load.state === 'loading' && <MarketSkeleton rows={6} label="Loading the contract" />}
                        {load.state === 'failed' && <MarketUnavailable what="this contract" onRetry={retry} data-testid="contract-unavailable" />}
                        {load.state === 'gone' && <p role="status" className="px-4 py-3.5 text-[13px] text-mute" data-testid="contract-gone">{MARKETPLACE_WORDS.RECORD_GONE.words}</p>}
                    </div>
                </PageBody>
            </div>
        );
    }

    const stages = stagesInOrder(view.stages);
    const next = nextStepOf(view);
    const messages = [...view.thread.messages, ...(later?.messages ?? [])];
    const moreAfter = later ? later.next : view.thread.next;
    const sentNow = message.sent.map((s) => (
        <Message
            key={s.key}
            m={{ id: 0, author: { kind: 'gone', name: null }, mine: true, body: { text: s.words, capture: 'classified' }, at: s.at }}
            ownOrgName={ownOrgName}
            sending={!s.taken}
        />
    ));
    const open = conversationOpen(view.status);
    const rate = mayRate(view);
    const live = ['accepted', 'in_progress'].includes(view.status);
    const terms = view.terms;
    // An offer still waiting on the viewer's negotiable listing is weighed against its guide before Accept (`guide`).
    const guide = view.guide;
    const figures: { label: string; value: string; id?: string }[] = [
        { label: 'Quantity', value: terms.quantity !== null ? count(terms.quantity) : 'Not stated' },
        { label: guide ? 'Offered' : 'Total', value: terms.totalUec !== null ? `${uec(terms.totalUec)} aUEC` : guide ? 'No figure named' : 'No aUEC', id: 'contract-total' },
        ...(guide ? [{ label: 'Your guide', value: guide.uec !== null ? `${uec(guide.uec)} aUEC` : 'None set', id: 'contract-guide' }] : []),
    ];
    const reasonOk = reason.trim().length > 0 && reason.trim().length <= CANCEL_REASON_MAX;
    // Each side's Trading record: the other side's by this contract; the viewer's own side only where they stand as a member.
    const recordOf = (side: 'seller' | 'buyer', face: TraderFace): { words: string; open: () => void } | null => {
        if (side !== view.standing.side) return hasRecord(face) ? { words: 'Their trading record', open: () => openMarketplace(null, { record: { kind: 'counterparty', id: view.id } }) } : null;
        return view.standing.asOrg ? null : { words: 'Your trading record', open: () => openMarketplace('record') };
    };

    return (
        <div className="flex h-full flex-col overflow-hidden bg-ground" data-testid="contract-page" data-contract-status={view.status}>
            <PageBar icon={MARKETPLACE_NAV.icon} crumbs={crumbs} heading={false} pageGutter />
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar">
                <PageBody className="flex flex-col gap-5 py-5 sf-stagger">
                    <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                        <div className="min-w-0 flex-1 basis-[260px]">
                            <h1 className="text-[20px] font-semibold leading-tight text-ink" data-testid="contract-title">{view.title}</h1>
                            <p className="mt-2 font-mono text-[10.5px] uppercase tracking-[0.08em] text-dim">
                                {`${kindWord(view.kind)} · ${view.standing.asOrg ? `For the org, the ${sideWord(view.standing.side).toLowerCase()}` : `You are the ${sideWord(view.standing.side).toLowerCase()}`}`}
                            </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2.5">
                            <StatusChip word={statusWords(view.status)} size="sm" />
                            {mayReport && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-flag" aria-hidden="true" />} onClick={() => setReporting(true)} data-testid="contract-report">Report</ActionButton>}
                        </div>
                    </div>

                    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]" data-testid="contract-columns">
                        <div className="flex min-w-0 flex-col gap-5" data-testid="contract-main">
                            <div className="rounded-[11px] border border-line bg-panel px-4 py-4">
                                <ContractRail rail={view.rail} dates={view} />
                            </div>

                            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-1 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
                                <MarketCard title="Agreed terms" icon="fa-file-signature" aside="Frozen at propose" data-testid="contract-terms">
                                    <div className="flex flex-col gap-4 px-4 py-4">
                                        {terms.note && (
                                            <p className="whitespace-pre-wrap font-serif text-[15px] leading-[1.65] text-ink" data-capture={terms.note.capture} data-testid="contract-terms-note">{terms.note.text}</p>
                                        )}
                                        <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                                            {figures.map((f) => (
                                                <div key={f.label}><dt className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim">{f.label}</dt><dd className="mt-1 font-mono text-[14px] font-semibold tabular-nums text-ink" data-testid={f.id}>{f.value}</dd></div>
                                            ))}
                                        </dl>
                                        {terms.considerations.length > 0 && (
                                            <ul className="flex flex-col gap-1.5 border-t border-line-2 pt-3" data-testid="contract-legs">
                                                {terms.considerations.map((c) => (
                                                    <li key={`${c.componentType}-${c.label}-${c.quantity}`} className="flex items-center gap-2.5 text-[12px] text-mute">
                                                        <span aria-hidden="true" className="size-[5px] rounded-full bg-dim" />
                                                        <span className="min-w-0 flex-1 truncate">
                                                            {c.label}
                                                            {c.notes && <span data-capture={c.notes.capture}>{`, ${c.notes.text}`}</span>}
                                                        </span>
                                                        <span className="font-mono text-[11px] tabular-nums text-dim">{`× ${count(c.quantity)}`}</span>
                                                        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">On trust</span>
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                </MarketCard>
                                <MarketCard title="Who is trading" icon="fa-handshake" data-testid="contract-parties">
                                    <div className="grid grid-cols-2 gap-4 px-4 py-4">
                                        <Party label="Seller" face={view.seller} acted={actedFor(view.acts, 'seller')} ownOrgName={ownOrgName} record={recordOf('seller', view.seller)} />
                                        <Party label="Buyer" face={view.buyer} acted={actedFor(view.acts, 'buyer')} ownOrgName={ownOrgName} record={recordOf('buyer', view.buyer)} />
                                    </div>
                                </MarketCard>
                            </div>

                            {stages.length > 0 && (
                                <MarketCard title="Stages" icon="fa-layer-group" aside={`${count(view.rail.stages.delivered)} of ${count(view.rail.stages.total)} delivered`} data-testid="contract-stages">
                                    <ol className="flex flex-col">
                                        {stages.map((s, i) => {
                                            const move = movementOf(s, view.status === 'cancelled');
                                            const money = moneyOf(s, view.standing);
                                            return (
                                                <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line-2 px-4 py-3 last:border-b-0" data-testid="contract-stage" data-stage-id={s.id}>
                                                    <span className="min-w-0 flex-1 basis-[200px]">
                                                        <span className="block truncate text-[13px] font-semibold text-ink">{s.title.trim() || `Stage ${i + 1}`}{s.quantity !== null ? ` · ${count(s.quantity)}` : ''}</span>
                                                        <span className={cx('mt-1 block font-mono text-[10px] uppercase tracking-[0.06em]', TONE_TEXT[move.tone])} data-testid="stage-movement">{move.word}</span>
                                                    </span>
                                                    <span className="font-mono text-[13px] tabular-nums text-ink-2">{s.amountUec !== null ? uec(s.amountUec) : 'No aUEC'}</span>
                                                    {money && (
                                                        <span className="flex items-center gap-2" data-testid="stage-money">
                                                            <span className={cx('font-mono text-[10px] uppercase tracking-[0.06em]', TONE_TEXT[money.tone])}>{money.word}</span>
                                                            {money.retry && (
                                                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === `retry-${s.id}`} onClick={() => { void act(`retry-${s.id}`, 'marketplace:retry_stage_money', { stageId: s.id }, 'Payment line written'); }}>Retry</ActionButton>
                                                            )}
                                                        </span>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ol>
                                </MarketCard>
                            )}

                            {view.milestones.length > 0 && (
                                <MarketCard title="Also agreed" icon="fa-list-check" data-testid="contract-milestones">
                                    <ul className="flex flex-col">
                                        {view.milestones.map((m) => (
                                            <li key={m.id} className="flex items-center gap-3 border-b border-line-2 px-4 py-3 last:border-b-0">
                                                <i aria-hidden="true" className={cx('fa-solid text-[12px]', m.completedAt ? 'fa-circle-check text-ok' : 'fa-circle text-faint')} />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block text-[13px] text-ink">{m.title}</span>
                                                    {m.description && <span className="mt-0.5 block text-[12px] text-mute" data-capture={m.description.capture}>{m.description.text}</span>}
                                                </span>
                                                {live && view.standing.side === 'seller' && (
                                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === `milestone-${m.id}`} onClick={() => { void act(`milestone-${m.id}`, 'marketplace:toggle_milestone', { milestoneId: m.id }, m.completedAt ? 'Marked not done' : 'Marked done'); }}>
                                                        {m.completedAt ? 'Not done' : 'Done'}
                                                    </ActionButton>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                </MarketCard>
                            )}

                            {(rate || view.ratings.length > 0) && (
                                <MarketCard title="Ratings" icon="fa-star" data-testid="contract-ratings">
                                    <div className="flex flex-col gap-4 px-4 py-4">
                                        {view.ratings.map((r) => (
                                            <div key={r.id} className="flex flex-col gap-1" data-testid="contract-rating">
                                                <p className="font-mono text-[11px] tabular-nums text-ink-2">{`${'★'.repeat(r.stars)}${'☆'.repeat(Math.max(0, 5 - r.stars))} · ${r.raterSide === view.standing.side ? 'Your side' : `The ${r.raterSide}`}`}</p>
                                                {r.feedback && <p className="text-[12.5px] text-mute" data-capture={r.feedback.capture}>{r.feedback.text}</p>}
                                            </div>
                                        ))}
                                        {rate && (
                                            <form
                                                className="flex flex-col gap-3 border-t border-line-2 pt-4 first:border-t-0 first:pt-0"
                                                data-testid="contract-rate"
                                                onSubmit={(e) => { e.preventDefault(); if (stars > 0) void act('rate', 'marketplace:rate_contract', { stars, feedback: ratingWords.trim() || null }, 'Rated'); }}
                                            >
                                                <fieldset className="flex flex-col gap-2">
                                                    <legend className="text-[12.5px] font-semibold text-ink">How did the other side do?</legend>
                                                    <div className="flex gap-1" role="radiogroup" aria-label="Stars">
                                                        {[1, 2, 3, 4, 5].map((n) => (
                                                            <button
                                                                key={n} type="button" role="radio" aria-checked={stars === n} aria-label={`${n} star${n === 1 ? '' : 's'}`}
                                                                className={cx('flex size-11 items-center justify-center rounded-md border text-[16px]', n <= stars ? 'border-accent/40 text-accent' : 'border-line text-faint')}
                                                                onClick={() => setStars(n)}
                                                            >
                                                                <i aria-hidden="true" className={cx('fa-star', n <= stars ? 'fa-solid' : 'fa-regular')} />
                                                            </button>
                                                        ))}
                                                    </div>
                                                </fieldset>
                                                <Field label="In a few words" aside={`${ratingWords.length} of ${RATING_WORDS_MAX}`}>
                                                    <TextArea value={ratingWords} rows={2} maxLength={RATING_WORDS_MAX} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setRatingWords(ev.target.value)} data-capture="classified" />
                                                </Field>
                                                <ActionButton variant="primary" size="md" type="submit" className="self-end max-md:min-h-11" loading={busy === 'rate'} disabled={stars === 0} data-testid="contract-rate-send">Rate</ActionButton>
                                            </form>
                                        )}
                                    </div>
                                </MarketCard>
                            )}
                        </div>

                        <aside className="flex min-w-0 flex-col gap-5" aria-label="Next, the conversation and ending it" data-testid="contract-side">
                            {next.kind !== 'none' && (
                                <MarketCard title="What happens next" icon="fa-forward" data-testid="contract-next">
                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4">
                                        {next.kind === 'act' && (
                                            <>
                                                <p className="min-w-0 flex-1 basis-[260px] text-[13px] leading-snug text-ink-2" data-testid="contract-next-effect">{next.effect}</p>
                                                <ActionButton
                                                    variant="primary" size="md" className="max-md:min-h-11" loading={busy === 'next'} data-testid="contract-next-act"
                                                    onClick={() => { void act('next', next.action, next.stageId !== undefined ? { stageId: next.stageId } : {}, 'Done'); }}
                                                >
                                                    {next.verb}
                                                </ActionButton>
                                            </>
                                        )}
                                        {next.kind === 'wait' && <p className="text-[13px] text-mute" data-testid="contract-next-wait">{next.words}</p>}
                                        {next.kind === 'blocked' && <p role="status" className="text-[13px] text-warn" data-testid="contract-next-blocked">{next.words}</p>}
                                    </div>
                                </MarketCard>
                            )}

                            <MarketCard title="The conversation" icon="fa-comments" data-testid="contract-conversation">
                                <div className="flex flex-col gap-4 px-4 py-4">
                                    {messages.length === 0 && message.sent.length === 0
                                        ? <p className="text-[12.5px] text-mute" data-testid="contract-no-messages">No messages yet.</p>
                                        : <ol className="flex flex-col gap-3.5">{messages.map((m) => <Message key={m.id} m={m} ownOrgName={ownOrgName} />)}{moreAfter === null && sentNow}</ol>}
                                    {moreAfter !== null && (
                                        <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" loading={loadingLater} onClick={() => { void showLater(moreAfter); }}>Show later messages</ActionButton>
                                    )}
                                    {moreAfter !== null && sentNow.length > 0 && <ol className="flex flex-col gap-3.5">{sentNow}</ol>}
                                    {open ? (
                                        <form className="flex flex-col gap-2.5 border-t border-line-2 pt-4" onSubmit={(e) => { void send(e); }} data-testid="contract-compose">
                                            <Field label="Write to the other side" aside={`${draft.length} of ${MESSAGE_BODY_MAX.toLocaleString('en-GB')}`}>
                                                <TextArea value={draft} rows={2} maxLength={MESSAGE_BODY_MAX} readOnly={message.busy} aria-busy={message.busy || undefined} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(ev.target.value)} data-capture="classified" data-testid="contract-message-input" />
                                            </Field>
                                            <ActionButton variant="primary" size="md" type="submit" className="self-end max-md:min-h-11" disabled={draft.trim() === ''} data-testid="contract-message-send">Send</ActionButton>
                                        </form>
                                    ) : (
                                        <p className="border-t border-line-2 pt-3 text-[12px] text-dim" data-testid="contract-conversation-closed">{MARKETPLACE_WORDS.CONVERSATION_CLOSED.words}</p>
                                    )}
                                </div>
                            </MarketCard>

                            {view.cancelOutcome && (
                                <MarketCard title="Ending it early" icon="fa-circle-stop" data-testid="contract-ending">
                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4">
                                        <p className="min-w-0 flex-1 basis-[260px] text-[13px] leading-snug text-ink-2" data-testid="contract-ending-words">{view.cancelOutcome.words}</p>
                                        <ActionButton variant="danger" size="md" className="max-md:min-h-11" onClick={() => { setCancelRefusal(null); setEnding(true); }} data-testid="contract-cancel">Cancel, with a reason</ActionButton>
                                    </div>
                                </MarketCard>
                            )}
                            {view.status === 'cancelled' && (
                                <MarketCard title="Ended early" icon="fa-circle-stop" aside={dayWords(view.cancelledAt) ?? undefined} data-testid="contract-ended">
                                    <p className="px-4 py-4 text-[13px] leading-snug text-ink-2" data-capture={view.cancelReason?.capture ?? 'classified'}>{view.cancelReason?.text ?? 'No reason was recorded.'}</p>
                                </MarketCard>
                            )}
                        </aside>
                    </div>
                </PageBody>
            </div>

            {mayReport && <ReportListingDialog target={{ kind: 'contract', id: view.id }} title={view.title} open={reporting} onClose={() => setReporting(false)} />}
            {view.cancelOutcome && (
                <Modal
                    open={ending}
                    onClose={() => { if (busy !== 'cancel') { setEnding(false); setReason(''); } }}
                    size="confirm"
                    tone="danger"
                    title="Cancel this contract?"
                    consequence={view.cancelOutcome.words}
                    initialFocusRef={reasonRef}
                    dirty={reason.trim() !== ''}
                    confirmDiscard={discardQuestion}
                    busy={busy === 'cancel'}
                    refusal={cancelRefusal}
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (!reasonOk) return;
                        void cancel();
                    }}
                    footer={(
                        <>
                            <ActionButton variant="ghost" size="md" className="max-md:min-h-11" disabled={busy === 'cancel'} onClick={() => setEnding(false)}>Keep it</ActionButton>
                            <ActionButton variant="danger" size="md" type="submit" className="max-md:min-h-11" loading={busy === 'cancel'} disabled={!reasonOk} data-testid="contract-cancel-confirm">Cancel the contract</ActionButton>
                        </>
                    )}
                >
                    <Field label="Why" required hint={MARKETPLACE_WORDS.CANCEL_NEEDS_REASON.words} aside={`${reason.length} of ${CANCEL_REASON_MAX}`}>
                        <TextArea ref={reasonRef} value={reason} rows={3} maxLength={CANCEL_REASON_MAX} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setReason(ev.target.value)} data-capture="classified" data-testid="contract-cancel-reason" />
                    </Field>
                </Modal>
            )}
        </div>
    );
}
