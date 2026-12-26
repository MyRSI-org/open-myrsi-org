// =============================================================================
// `marketplace:contract_page`
// =============================================================================
// One contract, for its parties only: the viewer's own member side, or an org side of their org they may act for
// (./contracts.ts partyContract, sides.ts standingOn). A stranger, another org's member and a Client who is not a party
// get the ONE 404, whichever. Reach is never re-checked (1j): a live contract reads after the trade term drops.
//   - The rail, the terms frozen at propose (the note and the part-trade goods), each side as a face (a foreign member the
//     guest label, a gone org its frozen name).
//   - The stages with their movement (delivered, received, unwound) for both sides, and the plain milestones v15 keeps.
//   - The money state of a stage's line ONLY for the viewer acting for an org side, and only for a line on that org's
//     own books (lib/marketplace.ts moneyLineFor's ledger): read from the ledger pair in OUR org, never the other
//     side's (1f "cannot touch theirs"). A member side reads no money state at all, so the counterparty never learns
//     the org's treasury state. The books unread is `unavailable` for those stages only, never a guessed state.
//   - The acts with who did them, the conversation's first page (./thread.ts), the ratings.
// Member free text travels marked. Strict: a failed read of the contract or its parts throws.

import { supabase, handleSupabaseError, featureIn, getOrgFeatures, moduleSwitchOf } from '../../common.js';
import { log as baseLog } from '../../../log.js';
import {
    cancelOutcomeOf, contractRef, moneyLineFor, stageMoneySourceId, MARKETPLACE_WORDS, MONEY_SOURCE, FINANCES_OFF_WORDS,
    LINE_NOT_WRITTEN_WORDS, type ContractSide, type MoneyMoment, type MoneyTrade,
} from '../../../marketplace.js';
import {
    markTextOrNull, type ContractActView, type ContractConsiderationView, type ContractMilestoneView, type ContractPageView,
    type ContractRatingView, type ContractStageView, type StageMoneyState, type TraderFace,
} from '../../../marketplaceReads.js';
import { isStage } from '../stages.js';
import { facesFor, faceKey, type TraderRef } from './traders.js';
import { partyContract, sideFacesOf, type ContractReadRow } from './contracts.js';
import { threadPageOf } from './thread.js';

const log = baseLog.child({ module: 'db.marketplace.reads.contractPage' });

/** A contract's milestone rows (v15's 20 plain milestones and 12 stages, with room), acts, ratings and goods. */
const MILESTONES_MAX = 50;
const ACTS_MAX = 100;
const RATINGS_MAX = 10;
const CONSIDERATIONS_MAX = 20;
/** A stage's pair holds its line and the payment claims on it (money.ts STAGE_LINE_ROWS_MAX). */
const LINE_ROWS_PER_STAGE = 50;

const MILESTONE_COLS = 'id, contract_id, sort_order, title, description, quantity, amount_uec, delivered_at, received_at, unwound_at, completed_at';
const ACT_COLS = 'id, contract_id, organization_id, actor_id, side, as_org, act, stage_id, created_at';
const RATING_COLS = 'id, contract_id, rater_role, stars, feedback, created_at';
const CONSIDERATION_COLS = 'id, contract_id, component_type, label, quantity, notes, sort_order';
const LINE_COLS = 'id, source_id, status, related_entry_id, created_at';
const GUIDE_COLS = 'id, organization_id, listing_type, price_uec, price_type';

interface MilestoneRow {
    id: number; contract_id: string; sort_order: number; title: string; description: string | null; quantity: number | null;
    amount_uec: number | null; delivered_at: string | null; received_at: string | null; unwound_at: string | null; completed_at: string | null;
}
interface ActRow {
    id: number; contract_id: string; organization_id: string; actor_id: number | null; side: string; as_org: boolean | null;
    act: string; stage_id: number | null; created_at: string;
}
interface RatingRow { id: number; contract_id: string; rater_role: string; stars: number; feedback: string | null; created_at: string }
interface ConsiderationRow { id: string; contract_id: string; component_type: string; label: string; quantity: number; notes: string | null; sort_order: number }
interface LineRow { id: string; source_id: string; status: string; related_entry_id: string | null; created_at: string | null }

/** The orgs a contract's rows may live in: its two sides' (a gone side's are dropped by the orphan sweep). */
const sideOrgsOf = (row: ContractReadRow): string[] =>
    [...new Set([row.seller_org_id, row.buyer_org_id].filter((o): o is string => typeof o === 'string' && o !== ''))];

async function rowsOf<T>(query: PromiseLike<{ data: unknown; error: unknown }>, what: string): Promise<T[]> {
    const { data, error } = await query;
    handleSupabaseError({ error, message: `Failed to read the contract's ${what}` });
    return (data ?? []) as T[];
}

// ── The money state (our own side's books only) ──────────────────────────────

const tradeOf = (row: ContractReadRow): MoneyTrade => ({
    seller: row.seller_is_org === true ? 'org' : 'member',
    buyer: row.buyer_is_org === true ? 'org' : 'member',
    oneOrg: !!row.seller_org_id && row.seller_org_id === row.buyer_org_id,
    goods: row.kind === 'item',
});

/** The moment this side's books take a line for the stage, or null when they never do (lib/marketplace.ts moneyLineFor). */
function momentFor(trade: MoneyTrade, side: ContractSide, amountUec: number | null): MoneyMoment | null {
    if (trade.seller === 'org' && trade.buyer === 'org' && trade.oneOrg) return null; // an org never trades with itself
    for (const at of ['delivered', 'received'] as const) {
        const answer = moneyLineFor(trade, at, { amountUec, financesOn: { seller: true, buyer: true } });
        if (answer.line && answer.line.ledger === side) return at;
    }
    return null;
}

const LIVE_LINE = new Set(['receivable', 'collected', 'pending', 'confirmed']);

/** The stage's line among its pair's rows: the live one, else the latest (claims on it left out), as money.ts reads it. */
function lineAmong(lines: readonly LineRow[]): LineRow | null {
    const own = lines.filter((l) => l.related_entry_id == null);
    own.sort((a, b) => Number(LIVE_LINE.has(b.status)) - Number(LIVE_LINE.has(a.status)) || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    return own[0] ?? null;
}

/**
 * Each stage's money for a viewer acting for `side`, an org side of `organizationId`. Read from OUR books only (the
 * spine's pair, source `marketplace`, `contract:<id>:stage:<id>`). Never throws: the books unread are `unavailable`.
 */
async function moneyStatesOf(organizationId: string, row: ContractReadRow, side: ContractSide, stages: readonly MilestoneRow[]): Promise<Map<number, StageMoneyState>> {
    const trade = tradeOf(row);
    const out = new Map<number, StageMoneyState>();
    const due: Array<{ stage: MilestoneRow; sourceId: string }> = [];
    for (const s of stages) {
        const at = momentFor(trade, side, s.amount_uec);
        if (!at) { out.set(s.id, { state: 'none' }); continue; }
        if (!(at === 'delivered' ? s.delivered_at : s.received_at)) { out.set(s.id, { state: 'not_yet' }); continue; }
        due.push({ stage: s, sourceId: stageMoneySourceId(row.id, s.id) });
    }
    if (due.length === 0) return out;
    try {
        const [lines, features] = await Promise.all([
            rowsOf<LineRow>(supabase.from('treasury_ledger_entries')
                .select(LINE_COLS)
                .eq('organization_id', organizationId)
                .eq('source', MONEY_SOURCE)
                .in('source_id', due.map((d) => d.sourceId))
                .order('created_at', { ascending: false })
                .limit(due.length * LINE_ROWS_PER_STAGE), 'payment lines'),
            getOrgFeatures(organizationId),
        ]);
        for (const d of due) {
            const line = lineAmong(lines.filter((l) => l.source_id === d.sourceId));
            if (line) out.set(d.stage.id, { state: 'line', status: line.status });
            else if (!features) out.set(d.stage.id, { state: 'unavailable' });
            else if (!featureIn(features, 'finances')) out.set(d.stage.id, { state: 'finances_off', words: FINANCES_OFF_WORDS });
            else out.set(d.stage.id, { state: 'not_written', words: LINE_NOT_WRITTEN_WORDS });
        }
    } catch (err) {
        log.warn('marketplace stage money unavailable', { organizationId, contractId: row.id, err });
        for (const d of due) out.set(d.stage.id, { state: 'unavailable' });
    }
    return out;
}

// ── The guide an offer is weighed against ────────────────────────────────────

/**
 * The guide price of our own negotiable listing, for the side that answers an offer still waiting on it (the listing's
 * owner side): what the offered figure is read against before Accept. Our org's listing only; undefined for the proposer,
 * another org, another price type or an offer already answered. Strict: a failed read throws, never "no guide".
 */
async function guideOf(organizationId: string, row: ContractReadRow, side: ContractSide): Promise<{ uec: number | null } | undefined> {
    if (row.status !== 'proposed' || !row.listing_id) return undefined;
    const { data, error } = await supabase.from('marketplace_listings')
        .select(GUIDE_COLS)
        .eq('id', row.listing_id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: "Failed to read the listing's guide price" });
    const l = data as { listing_type: string; price_uec: number | null; price_type: string } | null;
    if (!l || l.price_type !== 'negotiable') return undefined;
    if (side !== (l.listing_type === 'sell' || l.listing_type === 'offer' ? 'seller' : 'buyer')) return undefined;
    return { uec: l.price_uec !== null && l.price_uec > 0 ? l.price_uec : null };
}

// ── The page ─────────────────────────────────────────────────────────────────

/**
 * A build's stage cannot be delivered while the seller's Blueprints is off (either side may cancel). The switch read the
 * page's way (moduleSwitchOf): a switch that could not be read is `unavailable`, never "builds are off". Said to the
 * seller side alone: it is the seller's switch and the seller's act; the buyer, in another org or not, is told nothing
 * of it and waits on the seller as ever.
 */
async function deliveryBlockedOf(row: ContractReadRow, side: ContractSide): Promise<ContractPageView['deliveryBlocked']> {
    const live = row.status === 'accepted' || row.status === 'in_progress';
    if (side !== 'seller' || !live || row.blueprint_id == null || !row.seller_org_id) return null;
    const on = await moduleSwitchOf(row.seller_org_id, 'blueprints');
    if (on === null) return { code: 'unavailable' };
    return on ? null : { code: 'BUILDS_OFF', words: MARKETPLACE_WORDS.BUILDS_OFF.words };
}

/** `marketplace:contract_page { contractId }`: parties only, else the ONE 404. Strict. */
export async function readContractPage(organizationId: string, userId: number, contractId: unknown): Promise<ContractPageView> {
    if (!organizationId) throw new Error('readContractPage: organizationId is required');
    const { row, standing } = await partyContract(organizationId, userId, contractId);
    const orgs = sideOrgsOf(row);
    // The child tables have no org column of their own but the acts: each is read by this contract, which the party
    // check proved; the acts by this contract AND its two sides' orgs.
    const [milestones, acts, ratings, considerations, thread, sides, deliveryBlocked, guide] = await Promise.all([
        rowsOf<MilestoneRow>(supabase.from('marketplace_contract_milestones').select(MILESTONE_COLS)
            .eq('contract_id', row.id).order('sort_order', { ascending: true }).limit(MILESTONES_MAX), 'stages'),
        rowsOf<ActRow>(supabase.from('marketplace_contract_acts').select(ACT_COLS)
            .eq('contract_id', row.id).in('organization_id', orgs).order('id', { ascending: true }).limit(ACTS_MAX), 'acts'),
        rowsOf<RatingRow>(supabase.from('marketplace_ratings').select(RATING_COLS)
            .eq('contract_id', row.id).order('id', { ascending: true }).limit(RATINGS_MAX), 'ratings'),
        rowsOf<ConsiderationRow>(supabase.from('marketplace_contract_considerations').select(CONSIDERATION_COLS)
            .eq('contract_id', row.id).order('sort_order', { ascending: true }).limit(CONSIDERATIONS_MAX), 'terms'),
        threadPageOf(organizationId, userId, row),
        sideFacesOf(organizationId, [{ row, side: 'seller' }, { row, side: 'buyer' }]),
        deliveryBlockedOf(row, standing.side),
        guideOf(organizationId, row, standing.side),
    ]);
    const mine = <T extends { contract_id: string }>(rows: T[]): T[] => rows.filter((r) => r.contract_id === row.id);
    const ms = mine(milestones).sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
    const stageRows = ms.filter(isStage);
    const actRows = mine(acts).filter((a) => orgs.includes(a.organization_id)).sort((a, b) => a.id - b.id);

    const actorRefs: TraderRef[] = actRows.map((a) => ({ orgId: a.organization_id, memberId: a.actor_id, isOrg: false }));
    const [actors, money] = await Promise.all([
        facesFor(organizationId, actorRefs),
        // Our own org side's books, and only when we act for that org side.
        standing.asOrg ? moneyStatesOf(organizationId, row, standing.side, stageRows) : Promise.resolve(null),
    ]);

    const stages: ContractStageView[] = stageRows.map((s) => {
        const view: ContractStageView = {
            id: s.id, sortOrder: s.sort_order, title: s.title, quantity: s.quantity, amountUec: s.amount_uec,
            deliveredAt: s.delivered_at, receivedAt: s.received_at, unwoundAt: s.unwound_at,
        };
        const state = money?.get(s.id);
        if (state) view.money = state;
        return view;
    });
    const plain: ContractMilestoneView[] = ms.filter((m) => !isStage(m)).map((m) => ({
        id: m.id, sortOrder: m.sort_order, title: m.title, description: markTextOrNull(m.description), completedAt: m.completed_at,
    }));
    const actViews: ContractActView[] = actRows.map((a, i) => ({
        id: a.id, act: a.act, side: a.side, asOrg: a.as_org === true, stageId: a.stage_id, at: a.created_at,
        by: actors.get(faceKey(actorRefs[i])) as TraderFace,
    }));
    const ratingViews: ContractRatingView[] = mine(ratings).map((r) => ({
        id: r.id, raterSide: r.rater_role, stars: r.stars, feedback: markTextOrNull(r.feedback), at: r.created_at,
    }));
    const goods: ContractConsiderationView[] = mine(considerations).sort((a, b) => a.sort_order - b.sort_order).map((c) => ({
        componentType: c.component_type, label: c.label, quantity: c.quantity, notes: markTextOrNull(c.notes),
    }));

    return {
        id: row.id,
        reference: contractRef(row.id),
        title: row.title,
        kind: row.kind,
        status: row.status,
        rail: {
            status: row.status,
            stages: {
                total: stageRows.length,
                delivered: stageRows.filter((s) => s.delivered_at).length,
                received: stageRows.filter((s) => s.received_at).length,
            },
        },
        standing: { side: standing.side, asOrg: standing.asOrg },
        seller: sides.get(`${row.id}:seller`) as TraderFace,
        buyer: sides.get(`${row.id}:buyer`) as TraderFace,
        listingId: row.listing_id,
        terms: { quantity: row.quantity, totalUec: row.agreed_price_uec, note: markTextOrNull(row.terms_note), considerations: goods },
        ...(guide ? { guide } : {}),
        proposedAt: row.proposed_at,
        acceptedAt: row.accepted_at,
        deliveredAt: row.delivered_at,
        completedAt: row.completed_at,
        cancelledAt: row.cancelled_at,
        cancelReason: markTextOrNull(row.cancel_reason),
        cancelOutcome: cancelOutcomeOf(row.status),
        deliveryBlocked,
        stages,
        milestones: plain,
        acts: actViews,
        thread,
        ratings: ratingViews,
    };
}
