// The citizen strip: three lines, each its own read and its own `ok | unavailable`.
//   - needs me: the votes the viewer can cast now and has not (an election in Voting for a member of the electorate,
//     a bill in Voting for a member in a live seat that votes, a motion in Voting the viewer may vote in);
//   - changed for me: orders in force that apply to the viewer (everyone's, or their unit's), issued in the last
//     CHANGED_FOR_ME_DAYS days, each leg filtered in SQL;
//   - decided: the last decisions (the Overview's).
// Who voted, never how: every "have I voted" is the viewer's own registry row or their own open vote row.
import { supabase } from '../../common.js';
import { chunksOf } from '../../exactReads.js';
import { liveSeatFilter } from '../internal.js';
import { listMetaOf } from '../../../listMeta.js';
import { permissionSatisfied } from '../../../permissionImplications.js';
import { CHANGED_FOR_ME_DAYS, NEW_ORDER_FALLBACK_MS, type GovCitizen, type GovCitizenChanged, type GovList, type GovOrderRow, type GovOwedVote } from '../../../governmentReads.js';
import { block, oneOf, rowsOf, quotedInstant, type GovViewer } from './common.js';
import { readDecided } from './overview.js';
import { votedElectionIds, votedMotionIds } from './lists.js';
import { readOrderContext, toOrderRow, type OrderBaseRow } from './orders.js';
import { readJusticeOwed } from './justice/viewer.js';

const DAY_MS = 86_400_000;
/** Each instrument's open votes one strip reads (more than this open at once is a list for its page, said when cut). */
export const OWED_CAP = 50;
/** The orders "changed for me" lists. */
export const CHANGED_CAP = 25;

async function readOwedVotes(organizationId: string, viewer: GovViewer, nowIso: string): Promise<GovOwedVote[]> {
    const perms = viewer.permissions ?? [];
    const out: GovOwedVote[] = [];
    const notClosed = `voting_end.is.null,voting_end.gt.${quotedInstant(nowIso)}`;

    // Elections: the electorate is gov:participate (the vote gate's permission).
    if (permissionSatisfied(perms, 'gov:participate')) {
        const open = rowsOf<{ id: number; title: string; voting_end: string | null; voting_start: string | null; nominations_closed_at: string | null }>(await supabase.from('government_elections')
            .select('id, title, voting_end, voting_start, nominations_closed_at')
            .eq('organization_id', organizationId).eq('status', 'Voting').or(notClosed)
            .order('id', { ascending: true }).limit(OWED_CAP), 'the open elections');
        if (open.length >= OWED_CAP) throw new Error('owed votes: too many open elections to read whole');
        const voted = await votedElectionIds(organizationId, viewer.id, open.map((e) => e.id));
        for (const e of open) {
            if (!voted.has(e.id)) out.push({ kind: 'election', id: e.id, title: e.title, closesAt: e.voting_end ?? null, openedAt: e.nominations_closed_at || e.voting_start || null });
        }
    }

    // Bills: only from a live seat whose office votes, in an office that was not abolished.
    const seats = rowsOf<{ position_id: number }>(await liveSeatFilter(supabase.from('government_position_holders')
        .select('position_id')
        .eq('organization_id', organizationId).eq('user_id', viewer.id)
        .order('id', { ascending: true }).limit(100), nowIso), 'your seats');
    if (seats.length >= 100) throw new Error('owed votes: too many seats to read whole');
    const seatOffices = [...new Set(seats.map((s) => s.position_id))];
    const voting = seatOffices.length === 0 ? [] : rowsOf<{ id: number }>(await supabase.from('government_positions')
        .select('id')
        .eq('organization_id', organizationId).in('id', seatOffices).eq('can_vote_legislation', true).is('archived_at', null)
        .order('id', { ascending: true }).limit(seatOffices.length), 'your offices');
    if (voting.length > 0) {
        const bills = rowsOf<{ id: number; title: string; voting_end: string | null }>(await supabase.from('government_legislation')
            .select('id, title, voting_end')
            .eq('organization_id', organizationId).eq('status', 'Voting')
            .order('id', { ascending: true }).limit(OWED_CAP), 'the bills in voting');
        if (bills.length >= OWED_CAP) throw new Error('owed votes: too many bills in voting to read whole');
        const mine = new Set<number>();
        for (const ids of chunksOf(bills.map((b) => b.id))) {
            // One vote per member per bill (UNIQUE (legislation_id, user_id)), so a chunk's votes are at most its bills.
            for (const v of rowsOf<{ legislation_id: number }>(await supabase.from('government_legislation_votes')
                .select('legislation_id')
                .eq('organization_id', organizationId).eq('user_id', viewer.id).in('legislation_id', ids)
                .order('legislation_id', { ascending: true }).limit(ids.length), 'your bill votes')) mine.add(v.legislation_id);
        }
        for (const b of bills) if (!mine.has(b.id)) out.push({ kind: 'bill', id: b.id, title: b.title, closesAt: b.voting_end ?? null });
    }

    // Motions: a restricted one for its offices' live holders, any other for the electorate.
    const motions = rowsOf<{ id: number; title: string; closes_at: string | null; restricted_to_position_ids: number[] | null }>(await supabase.from('government_motions')
        .select('id, title, closes_at, restricted_to_position_ids')
        .eq('organization_id', organizationId).eq('status', 'Voting')
        .or(`closes_at.is.null,closes_at.gt.${quotedInstant(nowIso)}`)
        .order('id', { ascending: true }).limit(OWED_CAP), 'the motions in voting');
    if (motions.length >= OWED_CAP) throw new Error('owed votes: too many motions in voting to read whole');
    const eligible = motions.filter((m) => {
        const restricted = Array.isArray(m.restricted_to_position_ids) ? m.restricted_to_position_ids : [];
        return restricted.length > 0 ? restricted.some((id) => seatOffices.includes(id)) : permissionSatisfied(perms, 'gov:participate');
    });
    const votedMotions = await votedMotionIds(organizationId, viewer.id, eligible.map((m) => m.id));
    for (const m of eligible) if (!votedMotions.has(m.id)) out.push({ kind: 'motion', id: m.id, title: m.title, closesAt: m.closes_at ?? null });

    // Soonest to close first; an open-ended vote last.
    const at = (v: GovOwedVote) => (v.closesAt ? Date.parse(v.closesAt) : Number.POSITIVE_INFINITY);
    return out.sort((a, b) => at(a) - at(b) || a.kind.localeCompare(b.kind) || a.id - b.id);
}

/**
 * Orders in force that apply to the viewer, issued in the window: two legs, each in SQL (everyone's; and their unit's,
 * through the scope rows), merged newest first. The meta is over the merge (either leg full makes it full).
 */
async function readChangedForMe(organizationId: string, viewer: GovViewer, nowIso: string): Promise<GovList<GovOrderRow>> {
    const nowMs = Date.parse(nowIso);
    const since = new Date(nowMs - CHANGED_FOR_ME_DAYS * DAY_MS).toISOString();
    const me = oneOf<{ unit_id: number | null }>(await supabase.from('users')
        .select('unit_id')
        .eq('id', viewer.id)
        .eq('organization_id', organizationId)
        .maybeSingle(), 'your unit');
    if (!me) throw new Error('changed for me: the viewer is not a member here');

    // Everyone's: in force, applies to all, issued in the window (SQL; the window's bound rides the filter).
    const toAll = rowsOf<OrderBaseRow>(await supabase.from('government_orders')
        .select('id, number, title, status, effective_at, expires_at, issued_at, revoked_at, created_at, issuer_user_id, issuer_position_id, applies_to_all')
        .eq('organization_id', organizationId).eq('status', 'active').eq('applies_to_all', true)
        .or(`expires_at.is.null,expires_at.gt.${quotedInstant(nowIso)}`)
        .gte('issued_at', since)
        .order('issued_at', { ascending: false }).order('id', { ascending: false }).limit(CHANGED_CAP), 'the orders for everyone');

    // Their unit's: the scope rows naming the unit, then those orders in force and in the window.
    const toUnit: OrderBaseRow[] = [];
    if (typeof me.unit_id === 'number') {
        const scoped = rowsOf<{ order_id: string }>(await supabase.from('government_order_scopes')
            .select('order_id')
            .eq('organization_id', organizationId).eq('unit_id', me.unit_id)
            .order('id', { ascending: false }).limit(1000), 'the orders for your unit');
        if (scoped.length >= 1000) throw new Error('changed for me: too many orders name the unit to read whole');
        const ids = [...new Set(scoped.map((s) => s.order_id))];
        for (const chunk of chunksOf(ids)) {
            toUnit.push(...rowsOf<OrderBaseRow>(await supabase.from('government_orders')
                .select('id, number, title, status, effective_at, expires_at, issued_at, revoked_at, created_at, issuer_user_id, issuer_position_id, applies_to_all')
                .eq('organization_id', organizationId).eq('status', 'active').eq('applies_to_all', false).in('id', chunk)
                .or(`expires_at.is.null,expires_at.gt.${quotedInstant(nowIso)}`)
                .gte('issued_at', since)
                .order('issued_at', { ascending: false }).order('id', { ascending: false }).limit(CHANGED_CAP), 'the orders for your unit'));
        }
    }
    const merged = [...toAll, ...toUnit]
        .sort((a, b) => Date.parse(b.issued_at as string) - Date.parse(a.issued_at as string) || (a.id < b.id ? 1 : -1))
        .slice(0, CHANGED_CAP);

    // The rows as every orders read shows them (issuer, office, the units it applies to), through the orders reader's
    // own context read: units it could not read whole throw (the line is unavailable), never a cut list.
    const ctx = await readOrderContext(organizationId, merged, false);
    const rows = merged.map((r) => toOrderRow(r, ctx, nowMs));
    // A leg that came back full fills the merged window too (it alone holds CHANGED_CAP rows), so the meta says so.
    const meta = listMetaOf(merged, CHANGED_CAP, (r) => r.issued_at);
    return { rows, meta };
}

/** `gov_citizen`. */
export async function readGovCitizen(organizationId: string, viewer: GovViewer): Promise<GovCitizen> {
    if (!organizationId) throw new Error('readGovCitizen: organizationId is required');
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('readGovCitizen: the viewer is required');
    const nowIso = new Date().toISOString();
    const [needsMe, changedForMe, decided, justice] = await Promise.all([
        block('the votes you owe', organizationId, () => readOwedVotes(organizationId, viewer, nowIso)),
        block('the orders that changed for you', organizationId, () => readChangedForMe(organizationId, viewer, nowIso)),
        block('the decisions', organizationId, () => readDecided(organizationId)),
        // Needs me from the court (your answer, your turn, sign or dissent, judgment due), from the cases you are in.
        block('what the court waits on from you', organizationId, () => readJusticeOwed(organizationId, viewer)),
    ]);
    return { needsMe, changedForMe, decided, justice };
}

/** The skew allowed between the app's clock (an order's `issued_at`) and the database's (its notice's `created_at`). */
export const ORDER_NOTICE_SKEW_MS = 15 * 60 * 1000;
/** The viewer's own order notices one told-check reads (one per order and member, so a full window is never trusted). */
export const TOLD_CAP = 100;

/**
 * Which of these orders the spine already told THIS viewer about (an `order_issued` row for the order's subject in their
 * own inbox, in this org). The bell's fallback says only an order nobody told the viewer: a member who joined the unit
 * or gained gov:view after the publish, or one past the notice's recipient cap, still hears of it; a member who removed
 * their own notice sees the advisory line again inside its 48 h. The answer never hangs on the inbox page (whether it
 * landed, how far back it reaches). ONE read for every order inside the bell's window, on the recipient's own rows from
 * the earliest issue (less the skew) on, which `idx_notifications_user_created` serves (never a scan of the platform's
 * notices); each order is told only by a row written at or after its own issue.
 */
async function readNotifiedOrders(organizationId: string, viewerId: number, rows: readonly GovOrderRow[], nowMs: number): Promise<string[]> {
    const fresh = rows.filter((r): r is GovOrderRow & { issuedAt: string } =>
        r.issuedAt !== null && nowMs - Date.parse(r.issuedAt) < NEW_ORDER_FALLBACK_MS);
    if (fresh.length === 0) return [];
    const floorOf = (r: { issuedAt: string }) => Date.parse(r.issuedAt) - ORDER_NOTICE_SKEW_MS;
    const since = new Date(Math.min(...fresh.map(floorOf))).toISOString();
    const notices = rowsOf<{ source_id: string | null; created_at: string | null }>(await supabase.from('notifications')
        .select('source_id, created_at')
        .eq('user_id', viewerId).eq('organization_id', organizationId)
        .gte('created_at', since)
        .eq('source', 'government').eq('type', 'order_issued').in('source_id', fresh.map((r) => `order:${r.id}`))
        .order('created_at', { ascending: true }).limit(TOLD_CAP), 'the order notices');
    if (notices.length >= TOLD_CAP) throw new Error('readNotifiedOrders: the order notices filled the read');
    return fresh.filter((r) => notices.some((n) =>
        n.source_id === `order:${r.id}` && n.created_at !== null && Date.parse(n.created_at) >= floorOf(r))).map((r) => r.id);
}

/**
 * `gov_citizen&part=changed`: the strip's "changed for me" line alone, the bell's "A new order applies to you" read (it replaced
 * the retired `gov:list_orders`, which listed every order to every gov:view holder). Orders in force that apply to the viewer,
 * so an order scoped to units reaches only their members, as its notice does. Beside it, which of the orders inside the bell's
 * window the spine already told this viewer about (`notifiedOrders`); unavailable whenever the line is.
 */
export async function readGovChangedForMe(organizationId: string, viewer: GovViewer): Promise<GovCitizenChanged> {
    if (!organizationId) throw new Error('readGovChangedForMe: organizationId is required');
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('readGovChangedForMe: the viewer is required');
    const nowIso = new Date().toISOString();
    const changedForMe = await block('the orders that changed for you', organizationId, () => readChangedForMe(organizationId, viewer, nowIso));
    const notifiedOrders: GovCitizenChanged['notifiedOrders'] = changedForMe.state === 'ok'
        ? await block('the order notices', organizationId, () => readNotifiedOrders(organizationId, viewer.id, changedForMe.data.rows, Date.parse(nowIso)))
        : { state: 'unavailable' };
    return { changedForMe, notifiedOrders };
}

