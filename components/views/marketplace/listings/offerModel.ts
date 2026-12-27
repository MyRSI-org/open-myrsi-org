import { MARKETPLACE_WORDS, MESSAGE_BODY_MAX, STAGE_AMOUNT_MAX_UEC, STAGES_MAX, STAGE_TITLE_MAX, stagePlan, type StageInput } from '../../../../lib/marketplace';
import type { ListingView } from '../../../../lib/marketplaceReads';
import type { MarketplaceConsiderationInput } from '../../../../types';
import { sellerChoices, type SellerGate } from './listSomethingModel';

/**
 * Make an offer, the pure parts: the trade the offer makes (its quantity and aUEC total, the way `propose_contract` derives
 * them), its stages as `propose_contract { stages[] }` takes them (at most 12, adding up to the quantity and the total,
 * checked by the same `stagePlan` the server runs, so the refusal is said before anything is sent, in the server's own
 * words), the terms note and the conversation's first line (it is still an offer with terms). Who is offering: the member,
 * or the org under List something's own gate (`sellerChoices`), never on our own org's listing (the server's
 * ORG_WITH_ITSELF); the org's offer names its account only when one other than the default is picked.
 */

export type OfferSide = 'me' | 'org';

/** Who may be named as offering here; Me, and the org where List something would offer it, never on our own org's listing. */
export function offerSideChoices(gate: SellerGate, l: ListingView): OfferSide[] {
    // A listing read without its seller is never taken for someone else's: the org is not offered on it.
    if (!l.seller || (l.seller.kind === 'org' && l.seller.own)) return ['me'];
    return sellerChoices(gate);
}

/** The org's money on this offer: out of its account when it buys (the listing sells), into it when it sells into a Wanted. */
export const orgMoneyWay = (l: ListingView): 'from' | 'into' => (l.listingType === 'sell' || l.listingType === 'offer' ? 'from' : 'into');

/** v15's terms note bound, kept by propose_contract (it cuts at 250). */
export const TERMS_NOTE_MAX = 250;

export interface StageDraft {
    key: string;
    title: string;
    /** Typed text, so an empty box is "not set" rather than 0. */
    quantity: string;
    amount: string;
}

export interface OfferDraft {
    quantity: number;
    /** On a negotiable listing, or while the proposer's org takes part-trade (barter on): the aUEC they offer, the whole
     *  offer's total; null keeps the listing's price (a negotiable listing's guide). */
    offeredUec: number | null;
    legs: MarketplaceConsiderationInput[];
    split: boolean;
    stages: StageDraft[];
    termsNote: string;
    message: string;
    /** Opened by Ask a question: the offer may name no figure where the listing has no guide price. */
    asking?: boolean;
    /** Who is offering (Me when absent). */
    side?: OfferSide;
    /** The org's account when one other than its default is picked. */
    accountId?: number | null;
}

/** What can be bought: the net free figure, else the listing's quantity; null when not stated (the server still checks). */
export const offerMax = (l: ListingView): number | null => l.free ?? l.quantity;

/** Whether an offer here names its own aUEC (propose_contract's rule): a negotiable listing, or part-trade on. A fixed price stands. */
export const takesFigure = (l: ListingView, barterOn: boolean): boolean => barterOn || l.priceType === 'negotiable';

/** A negotiable listing with no guide price (none, or 0, which the shelf shows as none): an offer on it names its figure. */
export const noGuide = (l: ListingView): boolean => l.priceType === 'negotiable' && !(l.priceUec !== null && l.priceUec > 0);

/**
 * The aUEC the listing asks for this quantity: per unit times the quantity, else its price (a negotiable listing's guide is
 * for the whole offer, never per unit); null when it names none.
 */
export function askedUec(l: ListingView, quantity: number | null): number | null {
    if (l.priceUec === null || noGuide(l)) return null;
    if (l.priceType === 'per_unit') return quantity === null ? null : l.priceUec * quantity;
    return l.priceUec;
}

/** The trade the offer makes, as propose_contract derives it. */
export function tradeOf(l: ListingView, d: Pick<OfferDraft, 'quantity' | 'offeredUec'>, barterOn: boolean): { quantity: number | null; totalUec: number | null } {
    const quantity = l.kind === 'item' ? d.quantity : null;
    const totalUec = takesFigure(l, barterOn) && d.offeredUec !== null ? d.offeredUec : askedUec(l, quantity);
    return { quantity, totalUec };
}

const whole = (s: string): number | null => {
    const t = s.trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isSafeInteger(n) ? n : NaN;
};

/**
 * The stages as the server takes them; an empty box is no figure. A trade with no total draws no amount boxes, so an amount
 * typed before its figure was cleared is not sent.
 */
export function stageInputs(stages: readonly StageDraft[], totalUec: number | null): StageInput[] {
    return stages.map((s) => ({ title: s.title.trim().slice(0, STAGE_TITLE_MAX) || null, quantity: whole(s.quantity), amountUec: totalUec === null ? null : whole(s.amount) }));
}

/** Why this offer cannot be sent yet, in the server's words where the server has them; null when it can. */
export function offerProblem(l: ListingView, d: OfferDraft, barterOn: boolean): string | null {
    if (l.kind === 'item') {
        if (!Number.isSafeInteger(d.quantity) || d.quantity < 1) return 'Quantity must be at least 1.';
        const max = offerMax(l);
        if (max !== null && d.quantity > max) return `Only ${max.toLocaleString('en-GB')} available.`;
    }
    if (takesFigure(l, barterOn)) {
        if (d.offeredUec === null) {
            if (noGuide(l) && !d.asking) return MARKETPLACE_WORDS.NAME_YOUR_FIGURE.words;
        } else if (!Number.isSafeInteger(d.offeredUec) || d.offeredUec < 0) return noGuide(l) ? 'Offer must be a whole number of aUEC.' : 'Offer must be a whole number of aUEC, or empty.';
        else if (d.offeredUec > STAGE_AMOUNT_MAX_UEC) return `Maximum offer: ${STAGE_AMOUNT_MAX_UEC.toLocaleString('en-GB')} aUEC.`;
    }
    if (d.message.trim().length > MESSAGE_BODY_MAX) return MARKETPLACE_WORDS.MESSAGE_TOO_LONG.words;
    if (d.split) {
        if (d.stages.length > STAGES_MAX) return MARKETPLACE_WORDS.TOO_MANY_STAGES.words;
        const trade = tradeOf(l, d, barterOn);
        const plan = stagePlan(trade, stageInputs(d.stages, trade.totalUec));
        if (!plan.ok) return MARKETPLACE_WORDS[plan.code].words;
    }
    return null;
}

/** propose_contract's payload, every key by name (never a spread of the form). */
export function offerPayload(l: ListingView, d: OfferDraft, barterOn: boolean): Record<string, unknown> {
    const p: Record<string, unknown> = { listingId: l.id, quantity: l.kind === 'item' ? d.quantity : null };
    const note = d.termsNote.trim().slice(0, TERMS_NOTE_MAX);
    if (note) p.termsNote = note;
    const message = d.message.trim();
    if (message) p.message = message;
    if (d.asking) p.question = true;
    if (takesFigure(l, barterOn) && d.offeredUec !== null) p.offeredPriceUec = d.offeredUec;
    if (barterOn && d.legs.length > 0) p.considerations = d.legs;
    if (d.split && d.stages.length > 0) p.stages = stageInputs(d.stages, tradeOf(l, d, barterOn).totalUec);
    // The org's offer, by name; nothing of it when the member offers as themselves.
    if (d.side === 'org') {
        p.asOrg = true;
        if (typeof d.accountId === 'number') p.accountId = d.accountId;
    }
    return p;
}

/** Two stages to start a split from: the trade halved, the odd unit and aUEC on the first, so they add up as typed. */
export function halves(trade: { quantity: number | null; totalUec: number | null }, key: (i: number) => string): StageDraft[] {
    const half = (n: number | null): [string, string] => (n === null ? ['', ''] : [String(n - Math.floor(n / 2)), String(Math.floor(n / 2))]);
    const [q1, q2] = half(trade.quantity);
    const [a1, a2] = half(trade.totalUec);
    return [
        { key: key(0), title: 'Stage 1', quantity: q1, amount: a1 },
        { key: key(1), title: 'Stage 2', quantity: q2, amount: a2 },
    ];
}
