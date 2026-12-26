import React, { useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { switchOn } from '../../../../lib/modules';
import { isClientTier } from '../../../../lib/clientTier';
import { MESSAGE_BODY_MAX, SELL_AS_ORG, STAGES_MAX, STAGE_TITLE_MAX } from '../../../../lib/marketplace';
import type { ListingView } from '../../../../lib/marketplaceReads';
import { ActionButton, ChoiceCard, Field, Modal, Switch, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { draftsToInput, type ConsiderationDraft } from '../considerationDrafts';
import { listingTypeWord, uec } from '../shared/marketWords';
import BarterLegsField from './BarterLegsField';
import { AccountField } from './OrgListingFields';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import {
    TERMS_NOTE_MAX, askedUec, halves, noGuide, offerMax, offerPayload, offerProblem, offerSideChoices, orgMoneyWay, takesFigure, tradeOf,
    type OfferDraft, type OfferSide, type StageDraft,
} from './offerModel';

/**
 * Make an offer, and Ask a question, which is this form opened on its message. What the offer is (the quantity for goods, at most what is
 * available), what it pays (the listing's price; the aUEC they offer on a negotiable listing, its guide kept when the box is left empty and a
 * figure required where it names none, a question aside; while the proposer's org takes part-trade that figure on any listing, and the goods they
 * add, each leg On trust), how it is delivered (one stage for the whole trade, or split into stages that add up, said before Send in the server's
 * own words), the terms note and the message. `propose_contract` takes every key by name (offerModel.ts). Who is offering: Me, or the org by its
 * name for a member List something would let sell for it (never on our own org's listing), with the account the org pays from or into (the default
 * unless a finance:view holder picks another). Sent, it opens the contract.
 */
const errWords = (err: unknown): string | undefined => (err instanceof Error && err.message ? err.message : undefined);
let seq = 0;
const nextKey = () => `s${++seq}`;

export default function MakeOfferDialog({ listing, open, asking, onClose, onSent }: {
    listing: ListingView;
    open: boolean;
    /** Opened by Ask a question: the message is asked for first and must be written. */
    asking: boolean;
    onClose: () => void;
    onSent: (contractId: string | null) => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction, orgMeta } = useData();
    const { currentUser, hasPermission } = useAuth();
    const ownOrgName = useOwnOrgName();
    const { addToast } = useNotification();
    const barterOn = switchOn(orgMeta?.features, 'marketplace', 'barter_enabled');
    // Who is offering, under List something's own gate; hidden on our own org's listing.
    const sides = offerSideChoices({
        maySellAsOrg: hasPermission(SELL_AS_ORG),
        orgSelling: switchOn(orgMeta?.features, 'marketplace', 'org_selling'),
        isClient: isClientTier(currentUser, orgMeta),
    }, listing);
    const marketRow = (orgMeta?.features?.marketplace ?? {}) as { default_account_id?: unknown };
    const defaultAccountId = typeof marketRow.default_account_id === 'number' ? marketRow.default_account_id : null;
    const messageRef = useRef<HTMLTextAreaElement>(null);
    const goods = listing.kind === 'item';
    const max = offerMax(listing);

    const [quantity, setQuantity] = useState(1);
    const [offered, setOffered] = useState<string>('');
    const [legs, setLegs] = useState<ConsiderationDraft[]>([]);
    const [split, setSplit] = useState(false);
    const [stages, setStages] = useState<StageDraft[]>([]);
    const [termsNote, setTermsNote] = useState('');
    const [message, setMessage] = useState('');
    const [sideChoice, setSideChoice] = useState<OfferSide>('me');
    const [accountId, setAccountId] = useState<number | null>(null);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const figureTaken = takesFigure(listing, barterOn);
    const offeredUec = figureTaken && offered.trim() !== '' ? Number(offered) : null;
    // A choice the gate no longer offers (a read that took the permission away) falls back to Me.
    const side: OfferSide = sides.includes(sideChoice) ? sideChoice : 'me';
    const draft: OfferDraft = { quantity, offeredUec, legs: draftsToInput(legs), split, stages, termsNote, message, asking, side, accountId: side === 'org' ? accountId : null };
    const trade = tradeOf(listing, draft, barterOn);
    const asked = askedUec(listing, goods ? quantity : null);
    // What the listing says of its price beside the box; a negotiable guide is for the whole offer, never each.
    const figureHint = noGuide(listing)
        ? `They name no guide price. ${asking ? 'You can ask without a figure.' : 'Name your figure for the whole offer.'}`
        : listing.priceType === 'negotiable' && asked !== null ? `Their guide is ${uec(asked)} for the whole offer. Leave it empty to offer that.`
            : asked !== null ? `They ask ${uec(asked)}` : 'They name no price';
    const problem = offerProblem(listing, draft, barterOn) ?? (asking && message.trim() === '' ? 'Write your question.' : null);
    const dirty = message !== '' || termsNote !== '' || legs.length > 0 || split || offered !== '' || quantity !== 1 || side !== 'me';
    const stageSums = useMemo(() => ({
        quantity: stages.reduce((n, s) => n + (Number(s.quantity) || 0), 0),
        amount: stages.reduce((n, s) => n + (Number(s.amount) || 0), 0),
    }), [stages]);

    const reset = () => {
        setQuantity(1); setOffered(''); setLegs([]); setSplit(false); setStages([]); setTermsNote(''); setMessage(''); setSideChoice('me'); setAccountId(null); setTried(false); setRefusal(null);
    };
    const close = () => { if (!busy) { reset(); onClose(); } };
    const send = async (e?: React.FormEvent) => {
        e?.preventDefault();
        setTried(true);
        if (busy || problem !== null) return;
        setBusy(true);
        setRefusal(null);
        try {
            const made = await rpcAction('marketplace:propose_contract', offerPayload(listing, draft, barterOn)) as { id?: unknown } | null;
            addToast(asking ? 'Question sent' : 'Offer sent', null, '', { variant: 'success' });
            reset();
            onSent(made && typeof made.id === 'string' ? made.id : null);
        } catch (err) {
            setRefusal(refusalWords(err, "That didn't go through. Try again."));
        } finally {
            setBusy(false);
        }
    };

    const setStage = (i: number, patch: Partial<StageDraft>) => setStages((all) => all.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
    const toggleSplit = (on: boolean) => {
        setSplit(on);
        if (on && stages.length === 0) setStages(halves(trade, () => nextKey()));
    };

    return (
        <Modal
            open={open}
            onClose={close}
            size="wide"
            eyebrow={listingTypeWord(listing.listingType)}
            title={asking ? 'Ask a question' : 'Make an offer'}
            consequence={`On ${listing.title}. Nothing is agreed until the other side accepts.`}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            initialFocusRef={asking ? messageRef : undefined}
            onSubmit={(e) => { void send(e); }}
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} data-testid="offer-send">{asking ? 'Send the question' : 'Send the offer'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" data-testid="make-offer" data-offering={side}>
                {sides.length > 1 && (
                    <ChoiceCard
                        name="offer-side"
                        legend="Who is offering"
                        legendStyle="label"
                        options={sides.map((s) => ({ value: s, title: s === 'me' ? 'Me' : ownOrgName, icon: s === 'me' ? 'fa-user' : 'fa-building' }))}
                        value={side}
                        onChange={(v: OfferSide) => setSideChoice(v)}
                    />
                )}
                {side === 'org' && (
                    <AccountField mayReadAccounts={hasPermission('finance:view')} defaultId={defaultAccountId} value={accountId} onChange={setAccountId} way={orgMoneyWay(listing)} />
                )}

                {asking && (
                    <Field label="Your question" required aside={`${message.length} of ${MESSAGE_BODY_MAX.toLocaleString('en-GB')}`}>
                        <TextArea ref={messageRef} value={message} rows={3} maxLength={MESSAGE_BODY_MAX} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setMessage(ev.target.value)} data-capture="classified" data-testid="offer-message" />
                    </Field>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                    {goods && (
                        <Field label="How many" hint={max !== null ? `${max.toLocaleString('en-GB')} available` : 'Available: not counted'}>
                            <TextInput
                                type="number" inputMode="numeric" min={1} max={max ?? undefined}
                                className="font-mono tabular-nums"
                                value={String(quantity)}
                                onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setQuantity(Math.max(0, Math.floor(Number(ev.target.value)) || 0))}
                                data-testid="offer-quantity"
                            />
                        </Field>
                    )}
                    {figureTaken ? (
                        <Field label={orgMoneyWay(listing) === 'from' ? 'aUEC you offer' : 'aUEC you ask for'} required={noGuide(listing) && !asking} hint={figureHint}>
                            <TextInput
                                type="number" inputMode="numeric" min={0}
                                className="font-mono tabular-nums"
                                value={offered}
                                placeholder={asked !== null ? String(asked) : noGuide(listing) ? undefined : '0'}
                                onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setOffered(ev.target.value)}
                                data-testid="offer-uec"
                            />
                        </Field>
                    ) : (
                        <div className="flex flex-col gap-1.5" data-testid="offer-total">
                            <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">The total</span>
                            <span className="font-mono text-[20px] font-bold tabular-nums text-ink">{trade.totalUec !== null ? `${uec(trade.totalUec)} aUEC` : 'No price set'}</span>
                        </div>
                    )}
                </div>

                {barterOn && <BarterLegsField legend="Goods you add" drafts={legs} onChange={setLegs} />}

                <div className="flex flex-col gap-3 rounded-[11px] border border-line p-3.5" data-testid="offer-stages">
                    <div className="flex items-center gap-3">
                        <Switch checked={split} onChange={toggleSplit} label="Deliver in stages" />
                        {split && <span className="ml-auto font-mono text-[10.5px] tabular-nums text-faint">{`${stages.length} of ${STAGES_MAX}`}</span>}
                    </div>
                    {!split && <p className="text-[12.5px] text-mute">One delivery for the whole trade.</p>}
                    {split && (
                        <>
                            <ol className="flex flex-col gap-2">
                                {stages.map((s, i) => (
                                    <li key={s.key} className="flex flex-wrap items-center gap-2" data-testid="offer-stage">
                                        <span className="w-6 shrink-0 font-mono text-[11px] tabular-nums text-dim">{i + 1}</span>
                                        <TextInput aria-label={`Stage ${i + 1}: what it is`} className="min-w-[140px] flex-1" value={s.title} maxLength={STAGE_TITLE_MAX} onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setStage(i, { title: ev.target.value })} />
                                        {trade.quantity !== null && (
                                            <TextInput aria-label={`Stage ${i + 1}: how many`} type="number" inputMode="numeric" min={1} className="w-24 font-mono tabular-nums" value={s.quantity} onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setStage(i, { quantity: ev.target.value })} />
                                        )}
                                        {trade.totalUec !== null && (
                                            <TextInput aria-label={`Stage ${i + 1}: aUEC`} type="number" inputMode="numeric" min={0} className="w-32 font-mono tabular-nums" value={s.amount} onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setStage(i, { amount: ev.target.value })} />
                                        )}
                                        {stages.length > 1 && (
                                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={`Remove stage ${i + 1}`} icon={<i className="fa-solid fa-xmark" aria-hidden="true" />} onClick={() => setStages((all) => all.filter((_, idx) => idx !== i))} />
                                        )}
                                    </li>
                                ))}
                            </ol>
                            <div className="flex flex-wrap items-center gap-3">
                                {stages.length < STAGES_MAX && (
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-plus" aria-hidden="true" />} onClick={() => setStages((all) => [...all, { key: nextKey(), title: `Stage ${all.length + 1}`, quantity: '', amount: '' }])}>
                                        Add a stage
                                    </ActionButton>
                                )}
                                <span className="ml-auto font-mono text-[11px] tabular-nums text-mute" data-testid="offer-stage-sums">
                                    {[
                                        trade.quantity !== null ? `${stageSums.quantity.toLocaleString('en-GB')} of ${trade.quantity.toLocaleString('en-GB')}` : null,
                                        trade.totalUec !== null ? `${uec(stageSums.amount)} of ${uec(trade.totalUec)} aUEC` : null,
                                    ].filter(Boolean).join(' · ')}
                                </span>
                            </div>
                        </>
                    )}
                </div>

                <Field label="Terms" hint="Meeting point, delivery window" aside={`${termsNote.length} of ${TERMS_NOTE_MAX}`}>
                    <TextArea value={termsNote} rows={2} maxLength={TERMS_NOTE_MAX} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setTermsNote(ev.target.value)} data-capture="classified" />
                </Field>

                {!asking && (
                    <Field label="A message" aside={`${message.length} of ${MESSAGE_BODY_MAX.toLocaleString('en-GB')}`}>
                        <TextArea ref={messageRef} value={message} rows={2} maxLength={MESSAGE_BODY_MAX} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setMessage(ev.target.value)} data-capture="classified" data-testid="offer-message" />
                    </Field>
                )}

                {tried && problem !== null && <p role="alert" className="text-[12.5px] text-risk" data-testid="offer-problem">{problem}</p>}
            </div>
        </Modal>
    );
}
