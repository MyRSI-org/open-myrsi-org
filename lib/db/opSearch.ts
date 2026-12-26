// =============================================================================
// The operations a search finds.
// =============================================================================
// Read in TWO PHASES, the gate held in both (the planned single read spent 930 ms building every match's embeds before the
// sort; two phases took it to 47 ms).
//   1. the verdict's columns, to the cap: the viewer's legs of lib/db/memberRecord.ts operationViewerLegs (operations:manage
//      one leg; otherwise their own, and everyone else's within their clearance and caveats), and, on the gated leg, the
//      verdict's draft and PIN rule in SQL too: a Planning or PIN operation only when the viewer is on its roster or a live
//      deputy. So every row the cut counts is one the viewer reads in FULL: a stub or a hidden row takes no place.
//   2. the board's own select (OPS_LIST_SELECT) for the rows kept, through the board's projection
//      (projectOperationForViewer), which is held again: a row it would not give in full is dropped and logged.
// Hosted by this org only (no search crosses an org). The words match the name, the place and the description, and the
// description only where it carries no link: a stored link token holds an id the reader is never shown.

import { supabase } from './common.js';
import { OPS_LIST_SELECT } from './ops.js';
import { toHydratedOperation } from './mappers.js';
import { operationViewerLegs } from './memberRecord.js';
import { applyMarkerGate, markerGateOf, unheldMarkerEmbed } from './markerGate.js';
import { RUN_GRANT_LIVE_STATUSES, RUN_SCOPE_NAME } from './opGrants.js';
import { matchEachWord, rowsOrThrow } from './search/text.js';
import { operationViewerFlags, projectOperationForViewer, isOperationStub } from '../operations/projection.js';
import { log as baseLog } from '../log.js';
import { OperationStatus, type HydratedOperation, type User } from '../../types.js';

const log = baseLog.child({ module: 'db.opSearch' });

/** What a word is matched against, for the contract and searchMatrix: each is on every full operation's row. */
export const OPERATION_SEARCH_COLUMNS: readonly string[] = Object.freeze(['name', 'location_text', 'description']);

/** The words' arms: the name, the place, and the description where it holds no link token. */
export const operationWordArms = (v: string): string[] => [
    `name.imatch.${v}`, `location_text.imatch.${v}`, `and(description.imatch.${v},description.not.like.*[[*)`,
];

/** The viewer's own facts the verdict reads, each bounded: they feed an `id.in.(…)` filter (~37 bytes an id). */
export const OPERATION_SEARCH_FACTS_CAP = 200;
const PHASE_ONE = 'id, organization_id, owner_id, status, is_special, clearance_level, created_at';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Viewer = Pick<User, 'id' | 'organizationId' | 'permissions' | 'clearanceLevel' | 'limitingMarkers'>;
interface PhaseOneRow { id: string; created_at: string }

const idsOf = (rows: ReadonlyArray<{ operation_id?: unknown }>): string[] =>
    [...new Set(rows.map((r) => r.operation_id).filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)))];

/** The operations the viewer is seated on, and those they hold a run grant on in this org (newest first, bounded). */
async function viewerFacts(organizationId: string, viewerId: number): Promise<{ roster: string[]; deputy: string[]; cut: boolean }> {
    const [seats, grants] = await Promise.all([
        supabase.from('operation_participants').select('operation_id').eq('user_id', viewerId)
            .order('joined_at', { ascending: false }).order('operation_id', { ascending: true }).limit(OPERATION_SEARCH_FACTS_CAP),
        supabase.from('operation_grants').select('operation_id').eq('organization_id', organizationId).eq('user_id', viewerId)
            .eq('scope', RUN_SCOPE_NAME).order('operation_id', { ascending: true }).limit(OPERATION_SEARCH_FACTS_CAP),
    ]);
    const s = rowsOrThrow<{ operation_id?: unknown }>(seats, 'the seats searched');
    const g = rowsOrThrow<{ operation_id?: unknown }>(grants, 'the run grants searched');
    return { roster: idsOf(s), deputy: idsOf(g), cut: s.length >= OPERATION_SEARCH_FACTS_CAP || g.length >= OPERATION_SEARCH_FACTS_CAP };
}

/**
 * operationVerdict's draft and PIN rule, for a viewer who is not staff on the operation, as two logic trees whose union is
 * the rule: the OPEN arm (neither a draft nor PIN) needs none of the viewer's facts, so its leg runs while they are read;
 * the FACTS arm (on their roster, or a live run grant) only once they are, and only when they hold any (null: none).
 */
const VERDICT_OPEN_ARM = `and(status.neq.${OperationStatus.Planning},or(is_special.is.null,is_special.is.false))`;
function verdictFactsTree(roster: readonly string[], deputy: readonly string[]): string | null {
    const arms: string[] = [];
    if (roster.length > 0) arms.push(`id.in.(${roster.join(',')})`);
    if (deputy.length > 0) arms.push(`and(id.in.(${deputy.join(',')}),status.in.(${RUN_GRANT_LIVE_STATUSES.join(',')}))`);
    return arms.length > 0 ? arms.join(',') : null;
}

/**
 * The operations this org hosts that the viewer reads in full and that hold every word, newest first, at most `limit`
 * (the caller asks one more than it shows). `cut`: the viewer's own seats or grants were cut, so the group reads RECENT
 * RECORDS ONLY. A failure throws with its code alone.
 */
export async function searchOperationRows(
    organizationId: string, viewer: Viewer, words: readonly string[], limit: number,
    window: { since: string | null; before: string | null } = { since: null, before: null },
    ownerId: number | null = null,
): Promise<{ ops: HydratedOperation[]; cut: boolean }> {
    if (!organizationId) throw new Error('searchOperationRows: organizationId is required');
    if (ownerId !== null && !(Number.isSafeInteger(ownerId) && ownerId > 0)) throw new Error('searchOperationRows: ownerId must be a member id');
    // The operations that member commands (the owner every full row shows), in each leg's SQL before its cut.
    return readGatedOperations(organizationId, viewer, (q) => {
        const n = matchEachWord(q, words, operationWordArms);
        return ownerId === null ? n : n.eq('owner_id', ownerId);
    }, limit, window);
}

/**
 * These operations as a search reads them (the same two phases, the same gate in both), for the recents' re-check: one the
 * viewer does not read in full, another org's or none at all is simply absent. A failure throws with its code alone.
 */
export async function readOperationRowsById(organizationId: string, viewer: Viewer, ids: readonly string[]): Promise<HydratedOperation[]> {
    if (!organizationId) throw new Error('readOperationRowsById: organizationId is required');
    const wanted = [...new Set(ids.filter((id) => typeof id === 'string' && UUID_RE.test(id)).map((id) => id.toLowerCase()))];
    if (wanted.length === 0) return [];
    const { ops } = await readGatedOperations(organizationId, viewer, (q) => q.in('id', wanted), wanted.length, { since: null, before: null });
    return ops;
}

interface OpsNarrowable<Q> { in(column: string, values: readonly string[]): Q; or(filters: string): Q; eq(column: string, value: number): Q }

/** The two phases for one narrowing of phase one (the words, or the ids), the gate in both. */
async function readGatedOperations(
    organizationId: string, viewer: Viewer, narrow: <Q extends OpsNarrowable<Q>>(q: Q) => Q, limit: number,
    window: { since: string | null; before: string | null },
): Promise<{ ops: HydratedOperation[]; cut: boolean }> {
    if (!organizationId) throw new Error('readGatedOperations: organizationId is required');
    if (typeof viewer?.id !== 'number') throw new Error('searchOperationRows: the viewer is required');
    const take = Math.min(Math.max(Math.trunc(limit) || 1, 1), 100);
    const manages = (viewer.permissions ?? []).includes('operations:manage');

    // Each leg newest first and cut at `take`: the leg's own gate, the verdict's arm (a gated leg) and the words in one
    // statement. A leg is built without being sent; it is read only when awaited.
    let builtGated = false;
    const legsWith = (verdictArm: string | null) => operationViewerLegs(viewer, (gated) => {
        builtGated = gated;
        let q = supabase.from('operations')
            .select(gated ? `${PHASE_ONE}, ${unheldMarkerEmbed('operation_limiting_markers')}` : PHASE_ONE)
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(take);
        if (gated && verdictArm !== null) q = q.or(verdictArm);
        q = narrow(q);
        if (window.since) q = q.gte('created_at', window.since);
        if (window.before) q = q.lt('created_at', window.before);
        return q;
    });
    const readLeg = async (leg: (head: boolean) => PromiseLike<{ data: unknown; error: unknown }>): Promise<PhaseOneRow[]> =>
        rowsOrThrow<PhaseOneRow>(await leg(false), 'the operations searched');

    // Phase one at once (the facts were read first and the legs after, two round trips in sequence): the viewer's facts, their
    // own leg and the gated leg's open arm together; the gated leg's facts arm as soon as the facts land, and only when they
    // hold any. Each sub-leg is cut at `take`, so the union's newest `take` is the single leg's, and the gate is the same.
    const factsRead = manages ? Promise.resolve({ roster: [] as string[], deputy: [] as string[], cut: false }) : viewerFacts(organizationId, viewer.id);
    const factsLeg = factsRead.then(async (f): Promise<PhaseOneRow[]> => {
        const tree = manages ? null : verdictFactsTree(f.roster, f.deputy);
        if (tree === null) return [];
        // Only the gated leg carries the facts arm: the viewer's own leg is read once, beside the open arm.
        const gatedLegs = legsWith(tree).filter((leg) => { leg(false); return builtGated; });
        return (await Promise.all(gatedLegs.map(readLeg))).flat();
    });
    const [facts, openRows, factRows] = await Promise.all([
        factsRead,
        Promise.all(legsWith(manages ? null : VERDICT_OPEN_ARM).map(readLeg)),
        factsLeg,
    ]);
    const read = [...openRows, factRows];
    const seen = new Set<string>();
    const kept = read.flat()
        .filter((r) => typeof r.id === 'string' && !seen.has(r.id) && (seen.add(r.id), true))
        .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1))
        .slice(0, take);
    if (kept.length === 0) return { ops: [], cut: facts.cut };

    const full = rowsOrThrow<Parameters<typeof toHydratedOperation>[0]>(await supabase.from('operations').select(OPS_LIST_SELECT)
        .eq('organization_id', organizationId)
        .in('id', kept.map((r) => r.id))
        .limit(kept.length), 'the operations found');
    const byId = new Map(full.map((row) => { const op = toHydratedOperation(row); return [op.id, op] as const; }));
    const deputy = new Set(facts.deputy);
    const ops: HydratedOperation[] = [];
    let dropped = 0;
    for (const { id } of kept) {
        const op = byId.get(id);
        if (!op) continue;
        const onRoster = (op.participants || []).some((p) => p.userId === viewer.id);
        const flags = operationViewerFlags(op, viewer, { onRoster, liveRunGrant: deputy.has(op.id) && RUN_GRANT_LIVE_STATUSES.includes(op.status) });
        const shown = projectOperationForViewer(op, viewer, flags);
        if (!shown || isOperationStub(shown)) { dropped++; continue; }
        ops.push(shown as HydratedOperation);
    }
    // SQL is the stricter gate: a drop here means the two phases disagree, so it is said (no term, no ids).
    if (dropped > 0) log.error('operation search: phase one kept operations the board would not give in full', { organizationId, dropped });
    return { ops, cut: facts.cut };
}

// ── The week ──────────────────────────────────────────
// The operations a week shows, in the same two phases with the gate in both. Phase one reads the verdict's columns in the
// viewer's legs with the window in SQL on the operation's own times (scheduled, else active: a span overlapping the week, a
// point inside it); phase two the board's own select (OPS_LIST_SELECT) and projection for the rows kept. Mine is four facts
// in SQL before the cut, never the projection's `staff` flag (host-org operations:manage OR the owner, which would make Mine
// the whole board for every Dispatcher): commanding (owner_id), a live run grant, a roster row, a held seat. The accepted
// joint operations are a windowed leg of their own (the board's 200 newest links are not), read at cap+1 like every leg. My
// unit reaches the tree through an inner embed on those same gated legs, never a roster read beside them: the gate holds
// before any count, so an operation the viewer may not read takes no place and makes nothing partial. Every read is one
// statement at a time and throws its PostgREST code alone.

/** The viewer's own facts a week reads, each bounded; past it the kind is partial (a floor). */
export const WEEK_OPERATION_FACTS_CAP = 200;
/**
 * My unit's reach on a leg: the roster rows of the tree's live members, an inner embed (the operation goes when none is left),
 * filtered to the tree's units, this org, not deleted, not on the Client ROLE ID. The tree's members on a row come from it.
 */
const WEEK_CREW_EMBED = 'crew:operation_participants!operation_participants_operation_id_fkey!inner(user_id, member:users!operation_participants_user_id_fkey!inner(id))';
/** Ids an `id.in.(…)` narrowing carries at most (~37 bytes an id). */
const WEEK_ID_CHUNK = 200;
const WEEK_PHASE_ONE = `${PHASE_ONE}, scheduled_start, scheduled_end, active_start_time, active_end_time`;
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The viewer's part in a week's operation, by the row's own facts, in this order. */
export type WeekOperationPart = 'command' | 'deputy' | 'seat' | 'roster';

export interface WeekOperation {
    /** The board's projection of it, read in full by this viewer. */
    op: HydratedOperation;
    part: WeekOperationPart | null;
    /** The viewer's own seat (Mine, part `seat`), as the board sends it (seatSummaries' `mine`). */
    seat: { label: string; element: string | null } | null;
    /** My unit: the tree's live members on its roster. */
    people: number[];
}

export interface WeekOperationsAsk {
    scope: 'mine' | 'unit' | 'org';
    /** The window's ends, ISO instants (lib/db/week/registry.ts WeekWindow). */
    from: string;
    to: string;
    cap: number;
    /** My unit's tree (scope `unit`), else null. */
    unitIds: readonly number[] | null;
    clientRoleId: number;
}

interface WeekPhaseRow {
    id: string;
    organization_id: string;
    scheduled_start: string | null;
    active_start_time: string | null;
    /** My unit only: the tree's live members on its roster (WEEK_CREW_EMBED). */
    crew?: unknown;
}

const instantOf = (v: unknown, what: string): string => {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isFinite(ms)) throw new Error(`readWeekOperations: ${what} is not an instant`);
    const iso = new Date(ms).toISOString();
    if (!ISO_INSTANT_RE.test(iso)) throw new Error(`readWeekOperations: ${what} is not an instant`);
    return iso;
};

/**
 * The window on an operation's own times, as a logic list: its scheduled start before the window's end and its scheduled end
 * after the window's start (a point, no end: its start inside); else, with no scheduled start, the same on its active times.
 */
export function operationWeekTree(from: string, to: string): string {
    const arm = (lead: string, start: string, end: string) =>
        `and(${lead}${start}.lt.${to},or(${end}.gt.${from},and(${end}.is.null,${start}.gte.${from})))`;
    return [arm('', 'scheduled_start', 'scheduled_end'), arm('scheduled_start.is.null,', 'active_start_time', 'active_end_time')].join(',');
}

const weekTimeOf = (r: { scheduled_start: string | null; active_start_time: string | null }): number => {
    const t = Date.parse(r.scheduled_start ?? r.active_start_time ?? '');
    return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
};

const chunked = <T>(xs: readonly T[]): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += WEEK_ID_CHUNK) out.push(xs.slice(i, i + WEEK_ID_CHUNK));
    return out;
};

const isPositiveId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

interface WeekFacts { roster: string[]; deputy: string[]; seated: Map<string, number[]>; cut: boolean }

/** The viewer's roster rows, live run grants and held seats on operations inside the week: one statement each, bounded. */
async function weekViewerFacts(organizationId: string, viewerId: number, tree: string): Promise<WeekFacts> {
    const over = WEEK_OPERATION_FACTS_CAP + 1;
    const roster = rowsOrThrow<{ operation_id?: unknown }>(await supabase.from('operation_participants')
        .select('operation_id, op:operations!operation_participants_operation_id_fkey!inner(id)')
        .eq('user_id', viewerId).or(tree, { referencedTable: 'op' })
        .order('operation_id', { ascending: true }).limit(over), 'the week\'s roster rows');
    const grants = rowsOrThrow<{ operation_id?: unknown }>(await supabase.from('operation_grants')
        .select('operation_id, op:operations!operation_grants_operation_id_fkey!inner(id)')
        .eq('organization_id', organizationId).eq('user_id', viewerId).eq('scope', RUN_SCOPE_NAME)
        .in('op.status', [...RUN_GRANT_LIVE_STATUSES]).or(tree, { referencedTable: 'op' })
        .order('operation_id', { ascending: true }).limit(over), 'the week\'s run grants');
    const seats = rowsOrThrow<{ operation_id?: unknown; slot_id?: unknown }>(await supabase.from('operation_slot_assignments')
        .select('operation_id, slot_id, op:operations!operation_slot_assignments_operation_id_fkey!inner(id)')
        .eq('user_id', viewerId).eq('status', 'assigned').or(tree, { referencedTable: 'op' })
        .order('operation_id', { ascending: true }).order('slot_id', { ascending: true }).limit(over), 'the week\'s seats');
    const seated = new Map<string, number[]>();
    for (const s of seats.slice(0, WEEK_OPERATION_FACTS_CAP)) {
        if (typeof s.operation_id !== 'string' || !UUID_RE.test(s.operation_id) || !isPositiveId(s.slot_id)) continue;
        seated.set(s.operation_id, [...(seated.get(s.operation_id) ?? []), s.slot_id]);
    }
    return {
        roster: idsOf(roster.slice(0, WEEK_OPERATION_FACTS_CAP)),
        deputy: idsOf(grants.slice(0, WEEK_OPERATION_FACTS_CAP)),
        seated,
        cut: roster.length > WEEK_OPERATION_FACTS_CAP || grants.length > WEEK_OPERATION_FACTS_CAP || seats.length > WEEK_OPERATION_FACTS_CAP,
    };
}

/** The viewer's own seats on these operations as the board names them: the slot's label and the element it sits on. */
async function weekOwnSeats(seated: ReadonlyMap<string, readonly number[]>, opIds: readonly string[]): Promise<Map<string, { label: string; element: string | null }>> {
    const out = new Map<string, { label: string; element: string | null }>();
    const slotIds = [...new Set(opIds.flatMap((id) => seated.get(id) ?? []))];
    if (slotIds.length === 0) return out;
    type SlotRow = { id: number; operation_id: string; parent_slot_id: number | null; label: string };
    const list = slotIds.join(',');
    const slots = rowsOrThrow<SlotRow>(await supabase.from('operation_ship_slots').select('id, operation_id, parent_slot_id, label')
        .in('operation_id', [...opIds]).or(`id.in.(${list}),parent_slot_id.in.(${list})`)
        .order('id', { ascending: true }).limit(1000), 'the week\'s seats');
    // A ship with seats is not a seat (the board's `fillable`): a held slot that is another slot's parent names nothing.
    const parents = new Set(slots.map((s) => s.parent_slot_id).filter(isPositiveId));
    const wantParents = [...new Set(slots.filter((s) => slotIds.includes(s.id) && isPositiveId(s.parent_slot_id)).map((s) => s.parent_slot_id as number))];
    const elements = wantParents.length === 0 ? [] : rowsOrThrow<{ id: number; label: string }>(await supabase.from('operation_ship_slots')
        .select('id, label').in('operation_id', [...opIds]).in('id', wantParents)
        .order('id', { ascending: true }).limit(wantParents.length), 'the week\'s seats');
    const labelOf = new Map(elements.map((e) => [e.id, e.label] as const));
    for (const opId of opIds) {
        for (const slotId of seated.get(opId) ?? []) {
            const slot = slots.find((s) => s.id === slotId && s.operation_id === opId);
            if (!slot || parents.has(slot.id) || typeof slot.label !== 'string' || slot.label === '') continue;
            const element = isPositiveId(slot.parent_slot_id) ? (labelOf.get(slot.parent_slot_id) ?? null) : null;
            out.set(opId, { label: slot.label, element: typeof element === 'string' && element !== '' ? element : null });
            break;
        }
    }
    return out;
}

/**
 * The operations inside the week this viewer reads in FULL, in the scope asked, the earliest first, at most `cap`
 * (`more`: a further one lies past it, a floor). `partial`: a bounded sub-read was cut (the viewer's own facts at 200), so the
 * rows are real but the read could not prove it saw every one. My unit is the same legs with the tree's crew embedded (inner),
 * so the cut counts operations the viewer reads, never roster rows. A failure throws with its code
 * alone; nothing here is logged with a row's words.
 */
export async function readWeekOperations(organizationId: string, viewer: Viewer, ask: WeekOperationsAsk): Promise<{ ops: WeekOperation[]; more: boolean; partial: boolean }> {
    if (!organizationId) throw new Error('readWeekOperations: organizationId is required');
    if (!isPositiveId(viewer?.id)) throw new Error('readWeekOperations: the viewer is required');
    const viewerId = viewer.id;
    const tree = operationWeekTree(instantOf(ask.from, 'from'), instantOf(ask.to, 'to'));
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    // operationViewerLegs' own reading of the grant (a literal operations:manage is the one ungated leg).
    const manages = (viewer.permissions ?? []).includes('operations:manage');

    const facts = await weekViewerFacts(organizationId, viewerId, tree);
    const partial = facts.cut;
    const unitIds = ask.scope === 'unit' ? (ask.unitIds ?? []).filter(isPositiveId) : [];
    if (ask.scope === 'unit' && !isPositiveId(ask.clientRoleId)) throw new Error('readWeekOperations: the Client role is required');
    const crew = ask.scope === 'unit' ? `, ${WEEK_CREW_EMBED}` : '';

    // The host org's legs (operationViewerLegs): `own` the viewer's own (for operations:manage the one leg), `others` everyone
    // else's inside their clearance and caveats, with the verdict's arm when one is given (a draft or a PIN operation only on
    // its roster or to a live deputy). Each leg is built here and sent only when awaited, one at a time.
    const hostQuery = (gated: boolean, arm: string | null) => {
        let q = supabase.from('operations')
            .select(gated ? `${WEEK_PHASE_ONE}, ${unheldMarkerEmbed('operation_limiting_markers')}${crew}` : `${WEEK_PHASE_ONE}${crew}`)
            .eq('organization_id', organizationId).or(tree);
        if (gated && arm !== null) q = q.or(arm);
        return q;
    };
    type Q = ReturnType<typeof hostQuery>;
    const ordered = (q: Q): Q => q.order('scheduled_start', { ascending: true, nullsFirst: false })
        .order('active_start_time', { ascending: true, nullsFirst: false }).order('id', { ascending: true }).limit(cap + 1);
    const hostLegs = (which: 'own' | 'others' | 'both', arm: string | null, narrow: (q: Q) => Q): Q[] => {
        let gatedFlag = false;
        const built = operationViewerLegs(viewer, (gated) => { gatedFlag = gated; return hostQuery(gated, arm); });
        const out: Q[] = [];
        for (const leg of built) {
            const q = leg(false);
            if (built.length > 1 && which !== 'both' && (which === 'others') !== gatedFlag) continue;
            out.push(ordered(narrow(q)));
        }
        return out;
    };
    // The accepted joint operations: another org hosts them and this org is an accepted ally on them, so nobody here is their
    // staff or deputy (the manage bypass is the host's): each passes the clearance and caveat gate and the verdict's arm. A
    // closed one is the host's to keep (allyKeepsClosedOp, lib/db/opGuests.ts): the week draws none.
    const rawLevel = Number(viewer.clearanceLevel?.level ?? 0);
    const level = Number.isSafeInteger(rawLevel) && rawLevel > 0 ? rawLevel : 0;
    const jointLeg = (arm: string | null, narrow: (q: Q) => Q): Q => {
        let q = supabase.from('operations')
            .select(`${WEEK_PHASE_ONE}, ${unheldMarkerEmbed('operation_limiting_markers')}, ally:operation_allied_orgs!inner(organization_id)${crew}`)
            .eq('ally.organization_id', organizationId).eq('ally.accepted', true)
            .neq('organization_id', organizationId).neq('status', OperationStatus.Concluded)
            .or(tree).or(`clearance_level.is.null,clearance_level.lte.${level}`).limit(cap + 1);
        q = applyMarkerGate(q, markerGateOf(false, viewer.limitingMarkers));
        if (arm !== null) q = q.or(arm);
        return ordered(narrow(q as unknown as Q));
    };
    const byIds = (ids: readonly string[]) => (q: Q): Q => q.in('id', [...ids]);
    const same = (q: Q): Q => q;
    // My unit: an operation only with a live member of the tree on its roster, the gate's legs unchanged.
    const inTree = (q: Q): Q => q.in('crew.member.unit_id', [...unitIds]).eq('crew.member.organization_id', organizationId)
        .is('crew.member.deleted_at', null).or(`role_id.is.null,role_id.neq.${ask.clientRoleId}`, { referencedTable: 'crew.member' });

    const legs: Q[] = [];
    const factsArm = manages ? null : verdictFactsTree(facts.roster, facts.deputy);
    const rosterArm = facts.roster.length > 0 ? `id.in.(${facts.roster.join(',')})` : null;
    if (ask.scope === 'org') {
        legs.push(...hostLegs('both', VERDICT_OPEN_ARM, same));
        if (factsArm !== null) legs.push(...hostLegs('others', factsArm, same));
        legs.push(jointLeg(VERDICT_OPEN_ARM, same));
        if (rosterArm !== null) legs.push(jointLeg(rosterArm, same));
    } else if (ask.scope === 'unit') {
        if (unitIds.length > 0) {
            legs.push(...hostLegs('both', VERDICT_OPEN_ARM, inTree));
            if (factsArm !== null) legs.push(...hostLegs('others', factsArm, inTree));
            legs.push(jointLeg(VERDICT_OPEN_ARM, inTree));
            if (rosterArm !== null) legs.push(jointLeg(rosterArm, inTree));
        }
    } else {
        // Mine: commanding (the viewer's own leg); the roster and the live grants (the verdict holds for either); then the
        // seats held on neither, with the verdict's open arm (a seat alone opens no draft and no PIN operation).
        legs.push(...hostLegs('own', null, (q) => q.eq('owner_id', viewerId)));
        const opened = [...new Set([...facts.roster, ...facts.deputy])];
        const seatOnly = [...facts.seated.keys()].filter((id) => !opened.includes(id));
        for (const chunk of chunked(opened)) legs.push(...hostLegs('others', null, byIds(chunk)));
        for (const chunk of chunked(seatOnly)) legs.push(...hostLegs('others', VERDICT_OPEN_ARM, byIds(chunk)));
        for (const chunk of chunked(facts.roster)) legs.push(jointLeg(null, byIds(chunk)));
        const jointSeatOnly = [...facts.seated.keys()].filter((id) => !facts.roster.includes(id));
        for (const chunk of chunked(jointSeatOnly)) legs.push(jointLeg(VERDICT_OPEN_ARM, byIds(chunk)));
    }

    const read: WeekPhaseRow[] = [];
    const jointIds = new Set<string>();
    const unitPeople = new Map<string, number[]>();
    for (const leg of legs) {
        for (const r of rowsOrThrow<WeekPhaseRow>(await leg, 'the week\'s operations')) {
            if (typeof r.id !== 'string' || !UUID_RE.test(r.id)) continue;
            if (r.organization_id !== organizationId) jointIds.add(r.id);
            read.push(r);
            if (ask.scope !== 'unit') continue;
            const list = unitPeople.get(r.id) ?? [];
            for (const c of Array.isArray(r.crew) ? (r.crew as Array<{ user_id?: unknown } | null>) : []) {
                const userId = c?.user_id;
                if (isPositiveId(userId) && !list.includes(userId)) list.push(userId);
            }
            unitPeople.set(r.id, list.sort((a, b) => a - b));
        }
    }
    const seen = new Set<string>();
    const merged = read.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
        .sort((a, b) => weekTimeOf(a) - weekTimeOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const more = merged.length > cap;
    const kept = merged.slice(0, cap);
    if (kept.length === 0) return { ops: [], more, partial };

    // Phase two: the board's select and projection, held again; a row it would not give in full is dropped and said.
    const full = rowsOrThrow<Parameters<typeof toHydratedOperation>[0]>(await supabase.from('operations').select(OPS_LIST_SELECT)
        .in('id', kept.map((r) => r.id)).limit(kept.length), 'the week\'s operations');
    const byId = new Map(full.map((row) => { const op = toHydratedOperation(row); return [op.id, op] as const; }));
    const deputy = new Set(facts.deputy);
    const shown: Array<{ op: HydratedOperation; part: WeekOperationPart | null }> = [];
    let dropped = 0;
    for (const { id } of kept) {
        const op = byId.get(id);
        const hosted = op?.organizationId === organizationId;
        if (!op || (!hosted && !jointIds.has(id))) { dropped++; continue; }
        const onRoster = (op.participants || []).some((p) => p.userId === viewerId);
        const liveRunGrant = hosted && deputy.has(op.id) && RUN_GRANT_LIVE_STATUSES.includes(op.status);
        const flags = operationViewerFlags(op, viewer, { onRoster, liveRunGrant, acceptedAlly: !hosted });
        const projected = projectOperationForViewer(op, viewer, flags);
        if (!projected || isOperationStub(projected)) { dropped++; continue; }
        const part: WeekOperationPart | null = hosted && op.ownerId === viewerId ? 'command'
            : liveRunGrant ? 'deputy'
                : facts.seated.has(op.id) ? 'seat'
                    : onRoster ? 'roster' : null;
        shown.push({ op: projected as HydratedOperation, part });
    }
    if (dropped > 0) log.error('the week: phase one kept operations the board would not give in full', { organizationId, dropped });

    const seats = ask.scope === 'mine'
        ? await weekOwnSeats(facts.seated, shown.filter((s) => s.part === 'seat').map((s) => s.op.id))
        : new Map<string, { label: string; element: string | null }>();
    const ops = shown.map(({ op, part }): WeekOperation => {
        const seat = part === 'seat' ? (seats.get(op.id) ?? null) : null;
        // A held slot that names no seat (a ship with seats) leaves the roster's part, or none.
        const settled: WeekOperationPart | null = part === 'seat' && seat === null
            ? ((op.participants || []).some((p) => p.userId === viewerId) ? 'roster' : null) : part;
        return { op, part: settled, seat, people: ask.scope === 'unit' ? [...(unitPeople.get(op.id) ?? [])] : [] };
    });
    return { ops, more, partial };
}
