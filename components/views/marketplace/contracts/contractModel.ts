import { CONTRACT_BANDS, type ContractBand, type ContractPageView, type ContractRail, type ContractRow, type ContractStageView, type ContractStanding, type ContractsPage, type MarketplaceBlock, type TraderFace } from '../../../../lib/marketplaceReads';
import { LEDGER_STATUS_WORDS } from '../../../../lib/ledgerSourceLine';
import type { LedgerEntryStatus } from '../../../../types';
import { count, uec } from '../shared/marketWords';

/**
 * The contract (Marketplace 1g, "the place the deal lives") and My contracts, the pure parts. No React, so each rule is
 * tested on its own.
 *
 * The rail (1o: "the five-state rail, contract lifecycle, always visible"): Proposed · Accepted · In progress (n of m
 * stages) · Delivered · Complete, the step under way current and the one loop of the module, the pulse, only while the
 * trade is in progress. A cancelled contract shows the steps it reached and where it ended. The money state of a stage is
 * ours only: the read sends it to a viewer acting for an org side whose books the stage writes to, and this model draws it
 * only for a viewer acting for an org (`standing.asOrg`), whatever arrives (1f: "cannot touch theirs"). What happens next
 * is one verb with its effect said before the click; Ending it early says what survives in the server's words before
 * anything is sent.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "12 Sep", or null when there is no date. */
export function dayWords(iso: string | null | undefined): string | null {
    if (!iso) return null;
    const t = new Date(iso);
    return Number.isNaN(t.getTime()) ? null : `${t.getDate()} ${MONTHS[t.getMonth()]}`;
}

// ── Landing the reads ───────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const isRail = (v: unknown): v is ContractRail => isObj(v) && typeof v.status === 'string' && isObj(v.stages);

/** The page read's answer checked before it is drawn; anything else is a read that failed. */
export function landContractPage(raw: unknown): ContractPageView | null {
    if (!isObj(raw)) return null;
    const ok = typeof raw.id === 'string' && typeof raw.reference === 'string' && typeof raw.status === 'string' && isRail(raw.rail)
        && isObj(raw.standing) && isObj(raw.seller) && isObj(raw.buyer) && isObj(raw.terms) && Array.isArray(raw.stages)
        && Array.isArray(raw.acts) && isObj(raw.thread) && Array.isArray((raw.thread as Record<string, unknown>).messages) && Array.isArray(raw.ratings);
    return ok ? raw as unknown as ContractPageView : null;
}

/** The contracts read's answer checked before it is drawn. */
export function landContractsPage(raw: unknown): ContractsPage | null {
    if (!isObj(raw) || !Array.isArray(raw.rows) || !isObj(raw.counts) || !isObj(raw.meta)) return null;
    return raw.rows.every((r) => isObj(r) && typeof r.id === 'string' && isRail(r.rail)) ? raw as unknown as ContractsPage : null;
}

// ── The rail ────────────────────────────────────────────────────────────────

export const RAIL_STEPS = ['proposed', 'accepted', 'in_progress', 'delivered', 'completed'] as const;
export type RailStep = typeof RAIL_STEPS[number];
export const RAIL_WORDS: Readonly<Record<RailStep, string>> = Object.freeze({
    proposed: 'Proposed', accepted: 'Accepted', in_progress: 'In progress', delivered: 'Delivered', completed: 'Complete',
});

export interface RailDates {
    proposedAt?: string | null;
    acceptedAt?: string | null;
    deliveredAt?: string | null;
    completedAt?: string | null;
}

export interface RailStepView {
    key: string;
    label: string;
    count?: { done: number; of: number };
    note?: string;
    tone?: 'risk' | 'mute';
}

export interface RailView {
    steps: RailStepView[];
    /** The step under way; '' when none is (complete, or ended early). */
    current: string;
    done: string[];
    /** The trade is in progress: the rail's one loop, the pulse (1o). */
    pulse: boolean;
    /** One line for a screen reader and a row: "In progress, 2 of 3 stages delivered". */
    words: string;
    /** The step it stands at, alone, for a row's compact rail: "In progress · 2 of 3", "Delivered", "Cancelled". */
    short: string;
}

/** Where a status sits on the rail: the steps behind it and the one under way. */
function placeOf(status: string): { done: RailStep[]; current: RailStep | '' } {
    switch (status) {
        case 'proposed': return { done: [], current: 'proposed' };
        case 'accepted':
        case 'in_progress': return { done: ['proposed', 'accepted'], current: 'in_progress' };
        case 'delivered': return { done: ['proposed', 'accepted', 'in_progress', 'delivered'], current: 'completed' };
        case 'completed': return { done: [...RAIL_STEPS], current: '' };
        default: return { done: [], current: '' };
    }
}

export const STATUS_WORDS: Readonly<Record<string, string>> = Object.freeze({
    proposed: 'Offer waiting', accepted: 'In progress', in_progress: 'In progress', delivered: 'Delivered', completed: 'Complete', cancelled: 'Cancelled',
});
export const statusWords = (status: string): string => STATUS_WORDS[status] ?? 'Unknown';

export function railOf(rail: ContractRail, dates: RailDates = {}): RailView {
    const { total, delivered } = rail.stages;
    const stageCount = total > 0 ? { done: Math.min(delivered, total), of: total } : undefined;
    const notes: Partial<Record<RailStep, string | null>> = {
        proposed: dayWords(dates.proposedAt), accepted: dayWords(dates.acceptedAt),
        delivered: dayWords(dates.deliveredAt), completed: dayWords(dates.completedAt),
    };
    const step = (key: RailStep): RailStepView => {
        const s: RailStepView = { key, label: RAIL_WORDS[key] };
        if (key === 'in_progress' && stageCount) s.count = stageCount;
        const note = notes[key];
        if (note) s.note = note;
        return s;
    };
    const stagesWords = stageCount ? `, ${count(stageCount.done)} of ${count(stageCount.of)} stages delivered` : '';
    if (rail.status === 'cancelled') {
        // The steps it reached (a stage delivered means it was under way; every stage, delivered), then where it ended.
        const reached: RailStep[] = ['proposed'];
        if (dates.acceptedAt) reached.push('accepted');
        if (delivered > 0) reached.push('in_progress');
        if (dates.deliveredAt) reached.push('delivered');
        return {
            steps: [...reached.map(step), { key: 'cancelled', label: 'Cancelled', tone: 'risk' }],
            current: '',
            done: [...reached, 'cancelled'],
            pulse: false,
            words: `Cancelled${stagesWords}`,
            short: 'Cancelled',
        };
    }
    const place = placeOf(rail.status);
    const words = place.current === 'in_progress' ? `In progress${stagesWords}` : statusWords(rail.status);
    const short = place.current === 'in_progress' && stageCount ? `In progress · ${count(stageCount.done)} of ${count(stageCount.of)}` : statusWords(rail.status);
    return { steps: RAIL_STEPS.map(step), current: place.current, done: place.done, pulse: place.current === 'in_progress', words, short };
}

// ── Where the viewer stands ─────────────────────────────────────────────────

export const sideWord = (side: string): string => (side === 'seller' ? 'Seller' : 'Buyer');

/** The other side of a contract the viewer stands on. */
export const otherSide = (side: string): 'seller' | 'buyer' => (side === 'seller' ? 'buyer' : 'seller');

/** The seller sits in another org (a foreign org, a guest, an org that has left): a buying org marks loads Received. */
export const acrossOrgs = (face: TraderFace): boolean => face.kind !== 'member' && !(face.kind === 'org' && face.own);

/** The side that made the offer, from its recorded act (null when none was recorded). */
export function proposerSideOf(v: Pick<ContractPageView, 'acts'>): 'seller' | 'buyer' | null {
    const act = v.acts.find((a) => a.act === 'proposed');
    return act?.side === 'seller' || act?.side === 'buyer' ? act.side : null;
}

/** The stages in order, plain milestones apart (the read sends them apart). */
export const stagesInOrder = (stages: readonly ContractStageView[]): ContractStageView[] =>
    [...stages].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);

// ── A stage ─────────────────────────────────────────────────────────────────

export interface StageMovement { word: string; tone: 'ok' | 'accent' | 'mute' | 'risk' }

/** A stage's movement, for both sides: taken back, received, delivered, or not yet. */
export function movementOf(s: ContractStageView, cancelled: boolean): StageMovement {
    if (s.unwoundAt) return { word: `Taken back ${dayWords(s.unwoundAt) ?? ''}`.trim(), tone: 'risk' };
    if (s.receivedAt) return { word: `Received ${dayWords(s.receivedAt) ?? ''}`.trim(), tone: 'ok' };
    if (s.deliveredAt) return { word: `Delivered ${dayWords(s.deliveredAt) ?? ''}`.trim(), tone: 'ok' };
    return cancelled ? { word: 'Released', tone: 'mute' } : { word: 'Not yet', tone: 'mute' };
}

export interface MoneyWords {
    word: string;
    tone: 'ok' | 'warn' | 'mute' | 'risk';
    /** The org side may write the missing line again. */
    retry: boolean;
}

/**
 * The money state of a stage, OUR side's only: null unless the viewer acts for an org side and the read sent one for this
 * stage (the read sends it only for the org side whose books the stage writes to). Never the other side's.
 */
export function moneyOf(s: ContractStageView, standing: ContractStanding): MoneyWords | null {
    if (!standing.asOrg || !s.money) return null;
    const m = s.money;
    switch (m.state) {
        case 'none': return null;
        case 'not_yet': return { word: 'Not yet', tone: 'mute', retry: false };
        case 'line': {
            const word = LEDGER_STATUS_WORDS[m.status as LedgerEntryStatus] ?? 'On the books';
            const tone = m.status === 'confirmed' || m.status === 'collected' ? 'ok' : m.status === 'rejected' || m.status === 'reversed' ? 'risk' : 'warn';
            return { word, tone, retry: false };
        }
        case 'not_written': return { word: m.words, tone: 'risk', retry: true };
        case 'finances_off': return { word: m.words, tone: 'mute', retry: false };
        case 'unavailable': return { word: "Couldn't read the treasury", tone: 'mute', retry: false };
        default: return null;
    }
}

// ── What happens next ───────────────────────────────────────────────────────

export type NextAction = 'marketplace:accept_contract' | 'marketplace:deliver_stage' | 'marketplace:receive_stage' | 'marketplace:confirm_received';

export type NextStep =
    /** One verb, and its effect said before the click. */
    | { kind: 'act'; verb: string; effect: string; action: NextAction; stageId?: number }
    /** Nothing for this viewer to do: whom it waits on, in words. */
    | { kind: 'wait'; words: string }
    /** The next stage cannot be delivered now, in the server's words. */
    | { kind: 'blocked'; words: string }
    | { kind: 'none' };

const loadName = (s: ContractStageView, n: number): string => (s.title.trim() ? s.title.trim() : `Stage ${n}`);
const qtyText = (s: ContractStageView): string => (s.quantity !== null ? ` (${count(s.quantity)})` : '');

export function nextStepOf(v: ContractPageView): NextStep {
    const { side, asOrg } = v.standing;
    const stages = stagesInOrder(v.stages);
    const at = (s: ContractStageView) => stages.indexOf(s) + 1;
    switch (v.status) {
        case 'proposed': {
            const proposer = proposerSideOf(v);
            if (proposer === null) return { kind: 'wait', words: 'Waiting on an answer to the offer.' };
            if (proposer === side) return { kind: 'wait', words: 'Waiting on the other side to answer your offer.' };
            return {
                kind: 'act', verb: 'Accept the offer', action: 'marketplace:accept_contract',
                effect: `${v.guide && v.terms.totalUec === null ? 'This offer names no aUEC. ' : ''}The trade starts on these terms and the other side is told.`,
            };
        }
        case 'accepted':
        case 'in_progress': {
            const next = stages.find((s) => !s.deliveredAt && !s.unwoundAt);
            if (side === 'seller') {
                if (v.deliveryBlocked?.code === 'BUILDS_OFF') return { kind: 'blocked', words: v.deliveryBlocked.words };
                if (v.deliveryBlocked?.code === 'unavailable') return { kind: 'blocked', words: "Couldn't read whether builds are on at the seller. Try again." };
                if (!next) return { kind: 'wait', words: 'Every stage is delivered.' };
                const n = at(next);
                const money = asOrg && next.money?.state === 'not_yet' && next.amountUec !== null
                    ? ` ${uec(next.amountUec)} aUEC goes on the org's treasury desk as money expected.` : '';
                return {
                    kind: 'act', verb: `Mark stage ${n} delivered`, action: 'marketplace:deliver_stage', stageId: next.id,
                    effect: `${loadName(next, n)}${qtyText(next)} is recorded as delivered and the buyer is told.${money}`,
                };
            }
            const receivable = asOrg && acrossOrgs(v.seller) ? stages.find((s) => s.deliveredAt && !s.receivedAt && !s.unwoundAt) : undefined;
            if (receivable) return receiveStep(receivable, at(receivable));
            return { kind: 'wait', words: next ? `Waiting on the seller to deliver stage ${at(next)}.` : 'Waiting on the seller.' };
        }
        case 'delivered': {
            if (side === 'seller') return { kind: 'wait', words: 'Every stage is delivered. Waiting on the buyer to confirm they received it.' };
            const unreceived = asOrg && acrossOrgs(v.seller) && stages.some((s) => s.deliveredAt && !s.receivedAt && !s.unwoundAt);
            return {
                kind: 'act', verb: 'Confirm received', action: 'marketplace:confirm_received',
                effect: `The contract completes and both sides can rate it.${unreceived ? ' Every load not yet marked received is marked received.' : ''}`,
            };
        }
        default:
            return { kind: 'none' };
    }
}

function receiveStep(s: ContractStageView, n: number): NextStep {
    const money = s.money?.state === 'not_yet' && s.amountUec !== null
        ? ` A ${uec(s.amountUec)} aUEC payment goes to our treasury desk to approve.` : '';
    return {
        kind: 'act', verb: `Mark stage ${n} received`, action: 'marketplace:receive_stage', stageId: s.id,
        effect: `${loadName(s, n)}${qtyText(s)} is recorded as received on our books.${money}`,
    };
}

// ── The conversation, ending it, rating ─────────────────────────────────────

/** An ended contract's conversation is closed (the server's own rule, lib/db/marketplace/thread.ts). */
export const conversationOpen = (status: string): boolean => ['proposed', 'accepted', 'in_progress', 'delivered'].includes(status);

/** Rate once complete, once per side (the server's rule): the viewer's side has not rated. */
export const mayRate = (v: Pick<ContractPageView, 'status' | 'ratings' | 'standing'>): boolean =>
    v.status === 'completed' && !v.ratings.some((r) => r.raterSide === v.standing.side);

/** A cancel says why, 1 to 250 once trimmed (CANCEL_NEEDS_REASON). */
export const CANCEL_REASON_MAX = 250;
/** A rating's words, at most 500 (the writer keeps the first 500). */
export const RATING_WORDS_MAX = 500;

// ── My contracts ────────────────────────────────────────────────────────────

export type BandChoice = 'all' | ContractBand;
export const BAND_WORDS: Readonly<Record<BandChoice, string>> = Object.freeze({
    all: 'All', offered: 'Offers', live: 'Live', completed: 'Complete', cancelled: 'Cancelled',
});

/** The quick row's pills, each with its exact count, or no number when the counts could not be read. */
export function bandOptions(counts: MarketplaceBlock<Record<ContractBand, number>> | null): { key: BandChoice; label: string; count: number | null }[] {
    const ok = counts?.state === 'ok' ? counts.data : null;
    const all = ok ? CONTRACT_BANDS.reduce((n, b) => n + ok[b], 0) : null;
    return [
        { key: 'all', label: BAND_WORDS.all, count: all },
        ...CONTRACT_BANDS.map((b) => ({ key: b as BandChoice, label: BAND_WORDS[b], count: ok ? ok[b] : null })),
    ];
}

/** The total of the band shown, or null when the counts could not be read. */
export function bandTotal(counts: MarketplaceBlock<Record<ContractBand, number>> | null, band: BandChoice): number | null {
    return bandOptions(counts).find((o) => o.key === band)?.count ?? null;
}

/**
 * The org's contracts are offered to a member who may act for it: their role holds marketplace:sell_as_org and they are
 * not on the Client role (the read refuses anyone else, NOT_FOR_ORG). Not tied to org selling being on: contracts already
 * under way are finished after it goes off.
 */
export const orgScopeAllowed = (g: { maySellAsOrg: boolean; isClient: boolean }): boolean => g.maySellAsOrg && !g.isClient;

export const CONTRACT_SIZES: readonly number[] = Object.freeze([25, 50]);

export function contractsPayload(scope: 'mine' | 'org', band: BandChoice, size: number, after: { proposedAt: string; id: string } | null): Record<string, unknown> {
    const p: Record<string, unknown> = { scope, limit: size };
    if (band !== 'all') p.band = band;
    if (after) p.after = after;
    return p;
}

/** A row's one line: where the viewer stands and how far it is. */
export const rowStanding = (r: ContractRow): string => `${r.standing.asOrg ? 'For the org, ' : ''}${sideWord(r.standing.side).toLowerCase()}`;
