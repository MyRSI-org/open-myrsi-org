// The Wiki's links on the server.
//
//   - assertLinkTargets: on save, which targets exist in the caller's org, by kind, ONE query a kind (a page, operation,
//     member (never a Client role holder or a departed member), unit, hull, subject, record, request or course of the org;
//     a ship of the game catalogue, a blueprint of the org's registry, an item of the game catalogue). The save
//     path keeps a failed page as a red link with the writer's words and any other failed kind as plain text: no throw,
//     no audit, foreign and missing alike (no oracle).
//   - resolveRefs: which targets THIS reader may see, each kind through its own server gate, ONE batch a kind (see
//     KIND_GATES). A kind whose module is off resolves nothing. A Client role holder resolves only a request and
//     the platform catalogues.
//   - projectDocsForReader / projectDocForReader: a stored body as one reader may read it. Each node is found by its
//     nid in the source's link rows (the row wins over the stored id, so a bound red link reads live) and leaves as
//     one of four shapes: live { kind, id, nid, title, meta }, withheld { kind, nid }, removed { kind, nid, state:
//     'removed' }, red { kind: 'page', nid, label }. A withheld node carries no id, no level, no label and every one
//     looks the same. The outsider mode: pages in a given set at or under a level with none of a given set of caveats
//     read live, every other node is its kind word alone. Its rule runs IN SQL (gateOutsiderLevel /
//     gateOutsiderPages), the one rule the partner's reads take.
//   - restoreWithheldNodes: the round trip. The editor gets the projection; on save a withheld (or removed) node is put
//     back from the stored document by its nid, an unknown nid is dropped, a red or live node goes on to be checked as new.
//   - readWikiDeletePreview: inbound links before a delete, behind the page's own read gate (one 404).
import { isModuleOn, getSystemRoles, isClientCaller, supabase, handleSupabaseError } from './common.js';
import { SecurityDenial } from '../errors.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { selectFrom, selectCounted, rowsOf, oneOf, callRpc, clearedLegs, legSelect, narrowToLeg, readBlockedSources, recordsBlockedTree, RECORDS, type PgAnswer, type PgQuery } from './intel/reads/common.js';
import { readListedSubjects } from './intel/reads/subject.js';
import { indexArgs } from './intel/reads/index.js';
import { INTEL_SEARCH_MAX } from '../intelReads.js';
import { applyMarkerGate, markerGateOf, unheldMarkerEmbed } from './markerGate.js';
import { ownerExcluded, hullFactsOf, fleetManages, type HullRow } from './fleetFilters.js';
import { canReadRequestBoard, readsAsResponder } from './requestScope.js';
import { gateWikiPages, wikiPageIdOf, WIKI_UNHELD_EMBED, type WikiViewerCtx } from './wikiGate.js';
import { hullAccess } from '../fleet/claim.js';
import { intelReaderOf } from '../intelReader.js';
import { isOperationStaff, operationVerdict, operationViewerFlags, type OperationProjectionSource } from '../operations/projection.js';
import { runGrantedOperationIds, RUN_GRANT_LIVE_STATUSES } from './opGrants.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { hasAnyStaffViewPerm } from '../staffPerms.js';
import {
    collectWikiLinks, collectWikiLinkNodes, mapWikiLinks, toStoredWikiLink, isWikiLinkKind, isWikiLinkSourceKind, isValidNid, assignNids,
    linkNodeTypeOf, WIKI_LINK_KINDS, WIKI_LINK_LABEL_MAX,
    type WikiLinkAttrs, type WikiLinkKind, type WikiLinkSourceKind,
} from '../wiki/linkNode.js';
import { log as baseLog } from '../log.js';
import { OperationStatus, type WikiDeletePreviewView } from '../../types.js';

const log = baseLog.child({ module: 'db.wikiLinks' });

export interface WikiLinkRef { kind: WikiLinkKind; id: string }
/** What a live node shows: its target's name as this reader may read it, and one short word beside it. */
export interface WikiLinkLive { title: string; meta: string | null }
export const wikiRefKey = (kind: WikiLinkKind, id: string): string => `${kind}:${id}`;

/** The module whose switch a kind lives behind (off, the kind does not resolve). Null: no switch (core). */
export const WIKI_LINK_KIND_MODULE: Readonly<Record<WikiLinkKind, string | null>> = Object.freeze({
    page: 'wiki', operation: 'operations', member: null, unit: null, hull: 'fleet', subject: 'intel', record: 'intel',
    request: null, course: 'academy', ship: 'fleet', blueprint: 'blueprints', item: 'quartermaster',
});

/** The kinds a Client role holder may see resolve (their own requests; the platform catalogues). */
const CLIENT_KINDS: ReadonlySet<WikiLinkKind> = new Set<WikiLinkKind>(['request', 'ship', 'item']);

/** Ids a query names at once. */
const REF_CHUNK = 200;
/** Distinct targets resolved in one render; past it a node reads withheld (no read grows without bound). */
export const WIKI_REFS_MAX = 1000;
/** A source's link rows read in one projection; past it a node reads by its stored attributes. */
const LINK_ROWS_MAX = 5000;
const LINK_ROWS_PAGE = 1000;
/** Link rows one of Linked from's other groups (Operations, Staff notes) reads at most; past it the group says it was cut. */
export const WIKI_BACKLINK_ROWS_MAX = 5000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POS_INT_RE = /^[1-9][0-9]{0,9}$/;
const REQUEST_ID_RE = /^SR-[A-Z0-9]{6}$/;

const uuidId = (raw: string): string | null => { const s = raw.trim().toLowerCase(); return UUID_RE.test(s) ? s : null; };
const intId = (raw: string): string | null => { const s = raw.trim(); return POS_INT_RE.test(s) && Number.isSafeInteger(Number(s)) ? s : null; };

/**
 * A target id in its kind's own shape, or null (it never reaches a query: a malformed id would fail the whole batch). A
 * page, operation, subject, record and course are uuids (lower-case); a member, unit, hull, ship, blueprint and item are
 * positive integers; a request is `SR-` and six characters (upper-case, lib/addressable.ts ENTITY_ID.request).
 */
export function wikiRefIdOf(kind: WikiLinkKind, raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    switch (kind) {
        case 'page': case 'operation': case 'subject': case 'record': case 'course': return uuidId(raw);
        case 'request': { const s = raw.trim().toUpperCase(); return REQUEST_ID_RE.test(s) ? s : null; }
        default: return intId(raw);
    }
}

function* chunks<T>(list: readonly T[], size = REF_CHUNK): Generator<T[]> {
    for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

const oneLine = (raw: unknown, max: number): string => Array.from(String(raw ?? '').replace(/\s+/g, ' ').trim()).slice(0, max).join('');

/** Who is reading, resolved once a render. */
interface Reading {
    organizationId: string;
    viewer: WikiViewerCtx;
    permissions: string[];
    isClient: boolean;
    clientRoleId: number | null;
}

const holds = (r: Reading, perm: string): boolean => permissionSatisfied(r.permissions, perm);

type KindGate = (r: Reading, ids: readonly string[]) => Promise<Map<string, WikiLinkLive>>;

/** Every row of a list read, or a throw (a failed read never reads as "nothing to show"). */
async function rows<T>(q: PgQuery, what: string): Promise<T[]> {
    return rowsOf<T>(await q, what);
}

// ── Each kind's own gate, one batch a render ───────────────────────────────────────────────────────────────────────

/** A page: wiki:view and the read predicate in SQL (level as it reads, every caveat held). */
const gatePages: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    if (!holds(r, 'wiki:view')) return out;
    for (const chunk of chunks(ids)) {
        const q = gateWikiPages(selectFrom('wiki_pages', `id, title, template, ${WIKI_UNHELD_EMBED}`).eq('organization_id', r.organizationId).in('id', chunk), r.viewer);
        for (const p of await rows<{ id: string; title: string; template: string | null }>(q, 'the linked pages')) {
            out.set(p.id, { title: p.title, meta: p.template ?? 'plain' });
        }
    }
    return out;
};

/**
 * An operation: operations:view and the Operations module's own read (lib/operations/projection.ts operationVerdict): the
 * clearance and caveat rule (the owner, operations:manage of the host org), a draft only to its staff, deputies and roster,
 * a PIN operation's name only to the same. Only a FULL verdict resolves; a stub (a PIN operation's outsider) reads withheld.
 */
const gateOperations: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    if (!holds(r, 'operations:view')) return out;
    const viewerId = typeof r.viewer.id === 'number' ? r.viewer.id : null;
    const opViewer = {
        id: viewerId ?? undefined, organizationId: r.organizationId, permissions: r.permissions,
        clearanceLevel: r.viewer.clearanceLevel ?? null, limitingMarkers: r.viewer.limitingMarkers ? [...r.viewer.limitingMarkers] : null,
    };
    for (const chunk of chunks(ids)) {
        const q = selectFrom('operations', 'id, name, status, owner_id, is_special, clearance_level, limiting_markers:operation_limiting_markers(marker_id)')
            .eq('organization_id', r.organizationId).in('id', chunk);
        type Op = { id: string; name: string; status: string | null; owner_id: number | null; is_special: boolean | null; clearance_level: number | null; limiting_markers: { marker_id: number }[] | null };
        const found = (await rows<Op>(q, 'the linked operations')).map((op) => ({
            op,
            src: {
                id: op.id, status: op.status ?? '', type: 'Other' as OperationProjectionSource['type'], organizationId: r.organizationId,
                ownerId: op.owner_id ?? undefined, isSpecial: op.is_special === true, clearanceLevel: op.clearance_level,
                limitingMarkers: (op.limiting_markers ?? []).map((m) => ({ id: m.marker_id })),
            } satisfies OperationProjectionSource,
        }));
        // The roster and the live RUN grants are read only for what they can open: a draft or a PIN operation the reader
        // clears and is not staff of. One read each a chunk.
        const ask = viewerId === null ? [] : found
            .filter(({ src }) => (src.status === OperationStatus.Planning || src.isSpecial) && !isOperationStaff(src, opViewer)
                && operationVerdict(src, opViewer, { staff: false, deputy: false, onRoster: true, allyOfficer: false }) === 'full')
            .map(({ src }) => src.id);
        let onRoster = new Set<string>();
        let granted = new Set<string>();
        if (ask.length > 0 && viewerId !== null) {
            const rq = selectFrom('operation_participants', 'operation_id').eq('user_id', viewerId).in('operation_id', ask).limit(ask.length);
            onRoster = new Set((await rows<{ operation_id: string }>(rq, 'the linked operations\' roster')).map((p) => p.operation_id));
            const live = found.filter(({ src }) => ask.includes(src.id) && RUN_GRANT_LIVE_STATUSES.includes(src.status)).map(({ src }) => src.id);
            granted = await runGrantedOperationIds(r.organizationId, viewerId, live);
        }
        for (const { op, src } of found) {
            const flags = operationViewerFlags(src, opViewer, { onRoster: onRoster.has(op.id), liveRunGrant: granted.has(op.id) });
            if (operationVerdict(src, opViewer, flags) === 'full') out.set(op.id, { title: op.name, meta: op.status ?? null });
        }
    }
    return out;
};

/**
 * A member: the roster's rule (any staff view permission, never a Client reader); never a Client role holder as the
 * target (Clients are never a member target); a departed member reads under the label the org gave them, which is
 * the name their row now holds.
 */
const gateMembers: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    if (!hasAnyStaffViewPerm(r.permissions) || r.clientRoleId === null) return out;
    for (const chunk of chunks(ids)) {
        const q = selectFrom('users', 'id, name, display_name, role_id, deleted_at').eq('organization_id', r.organizationId).in('id', chunk.map(Number));
        type U = { id: number; name: string | null; display_name: string | null; role_id: number | null; deleted_at: string | null };
        for (const u of await rows<U>(q, 'the linked members')) {
            if (u.role_id === r.clientRoleId) continue;
            const title = u.deleted_at ? (u.name ?? '') : (u.display_name || u.name || '');
            if (title) out.set(String(u.id), { title, meta: null });
        }
    }
    return out;
};

/** A unit: the unit page's gate (user:view:roster); a restricted unit's name is its head, which an outsider reads too. */
const gateUnits: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    if (!holds(r, 'user:view:roster')) return out;
    for (const chunk of chunks(ids)) {
        const q = selectFrom('units', 'id, name').eq('organization_id', r.organizationId).in('id', chunk.map(Number));
        for (const u of await rows<{ id: number; name: string }>(q, 'the linked units')) out.set(String(u.id), { title: u.name, meta: null });
    }
    return out;
};

/**
 * A hull: Fleet's claim visibility (lib/db/fleetFilters.ts: a private hull not yours is no row; a departed member's or a
 * Client's hull leaves every list), read by a fleet viewer or the hull's own owner (fleet:manage_own).
 */
const gateHulls: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    const viewerId = r.viewer.id;
    const clientRoleId = r.clientRoleId;
    if (clientRoleId === null || typeof viewerId !== 'number') return out;
    const fleetView = holds(r, 'fleet:view');
    if (!fleetView && !holds(r, 'fleet:manage_own')) return out;
    const fleetViewer = { id: viewerId, permissions: r.permissions };
    const manage = fleetManages(fleetViewer);
    for (const chunk of chunks(ids)) {
        const q = selectFrom('user_ships', 'id, user_id, custom_name, claim_level, org_owned, archived_at, status, '
            + 'ship:platform_ships!user_ships_ship_id_fkey(name), owner:users!user_ships_user_id_fkey(id, role_id, deleted_at)')
            .eq('organization_id', r.organizationId).in('id', chunk.map(Number));
        for (const h of await rows<HullRow>(q, 'the linked hulls')) {
            if (ownerExcluded(h, clientRoleId)) continue;
            const own = !h.org_owned && h.user_id === viewerId;
            if (!fleetView && !own) continue;
            if (hullAccess(hullFactsOf(h), fleetViewer, manage) === 'none') continue;
            const model = h.ship?.name ?? null;
            out.set(String(h.id), { title: h.custom_name || model || 'Hull', meta: h.custom_name ? model : null });
        }
    }
    return out;
};

/**
 * A subject: intel:view and Intelligence's LISTING rule (lib/db/intel/reads/subject.ts readListedSubjects: a record that is
 * not a decision record, or an advisory, the reader clears; the rule the Index lists a subject on and its file opens on),
 * its handle by id.
 */
const gateSubjects: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    if (!holds(r, 'intel:view')) return out;
    const reader = intelReaderOf({ ...r.viewer, permissions: r.permissions });
    const listed = await readListedSubjects(r.organizationId, reader, await readBlockedSources(r.organizationId), ids);
    const shown = ids.filter((id) => listed.has(id));
    for (const chunk of chunks(shown)) {
        const q = selectFrom('intel_subjects', 'id, kind, handle').eq('organization_id', r.organizationId).in('id', chunk);
        for (const s of await rows<{ id: string; kind: string; handle: string }>(q, 'the linked subjects')) out.set(s.id, { title: s.handle, meta: s.kind });
    }
    return out;
};

/**
 * A record: intel:view and Intelligence's record legs IN SQL (lib/db/intel/reads/common.ts: the reader's own filings, else
 * level and the caveat anti-join; intel:manage reads all; a blocked source's record is in no leg; a decision record is
 * the request board's alone).
 */
const gateRecords: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    if (!holds(r, 'intel:view')) return out;
    const reader = intelReaderOf({ ...r.viewer, permissions: r.permissions });
    const blocked = await readBlockedSources(r.organizationId);
    const tree = recordsBlockedTree(blocked);
    const trees = tree ? [tree] : [];
    for (const chunk of chunks(ids)) {
        for (const leg of clearedLegs(reader)) {
            let base = selectFrom('intel_reports', legSelect('id, record_kind, summary', leg, RECORDS)).eq('organization_id', r.organizationId).in('id', chunk);
            if (!reader.board) base = base.neq('record_kind', 'decision');
            const q = narrowToLeg(base, leg, RECORDS, reader, trees).order('id', { ascending: true }).limit(chunk.length);
            for (const rec of await rows<{ id: string; record_kind: string | null; summary: string | null }>(q, 'the linked records')) {
                out.set(rec.id, { title: oneLine(rec.summary, 120) || 'Record', meta: rec.record_kind ?? null });
            }
        }
    }
    return out;
};

/**
 * A request: the board (canReadRequestBoard), else the request's own client, its lead or one of its responders. Shown as
 * its number and service, never the client's name. A Client counts only the requests they asked for: a crew seat or a
 * lead left on a closed request opens nothing to them, as getRequestDetail answers.
 */
const gateRequests: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    const viewerId = typeof r.viewer.id === 'number' ? r.viewer.id : null;
    const board = canReadRequestBoard({ id: viewerId ?? undefined, roleId: r.viewer.roleId ?? null, permissions: r.permissions }, r.clientRoleId);
    const crewCounts = readsAsResponder({ id: viewerId ?? undefined, roleId: r.viewer.roleId ?? null }, r.clientRoleId);
    for (const chunk of chunks(ids)) {
        const q = selectFrom('service_requests', 'id, service_type, client_id, lead_responder_id').eq('organization_id', r.organizationId).in('id', chunk);
        type Req = { id: string; service_type: string | null; client_id: number | null; lead_responder_id: number | null };
        const found = await rows<Req>(q, 'the linked requests');
        let responding = new Set<string>();
        if (!board && crewCounts && viewerId !== null && found.length > 0) {
            const rq = selectFrom('request_responders', 'request_id').in('request_id', found.map((f) => f.id)).eq('user_id', viewerId);
            responding = new Set((await rows<{ request_id: string }>(rq, 'the linked requests\' responders')).map((x) => x.request_id));
        }
        for (const req of found) {
            const mine = viewerId !== null
                && (req.client_id === viewerId || (crewCounts && (req.lead_responder_id === viewerId || responding.has(req.id))));
            if (board || mine) out.set(req.id, { title: req.id, meta: req.service_type ?? null });
        }
    }
    return out;
};

/** A course: Academy's catalogue rule (published, academy:view). */
const gateCourses: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    if (!holds(r, 'academy:view')) return out;
    for (const chunk of chunks(ids)) {
        const q = selectFrom('academy_courses', 'id, title').eq('organization_id', r.organizationId).eq('status', 'published').in('id', chunk);
        for (const c of await rows<{ id: string; title: string }>(q, 'the linked courses')) out.set(c.id, { title: c.title, meta: null });
    }
    return out;
};

/** A ship: the game catalogue, by name (no org). */
const gateShips: KindGate = async (_r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    for (const chunk of chunks(ids)) {
        const q = selectFrom('platform_ships', 'id, name, manufacturer').in('id', chunk.map(Number));
        for (const s of await rows<{ id: number; name: string; manufacturer: string | null }>(q, 'the linked ships')) out.set(String(s.id), { title: s.name, meta: s.manufacturer ?? null });
    }
    return out;
};

/** A blueprint: the org's registry, read on blueprint:view. */
const gateBlueprints: KindGate = async (r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    if (!holds(r, 'blueprint:view')) return out;
    for (const chunk of chunks(ids)) {
        const q = selectFrom('blueprints', 'id, item_name').eq('organization_id', r.organizationId).in('id', chunk.map(Number));
        for (const b of await rows<{ id: number; item_name: string }>(q, 'the linked blueprints')) out.set(String(b.id), { title: b.item_name, meta: null });
    }
    return out;
};

/** An item: the game catalogue's rows (organization_id IS NULL), by name. An org's own catalogue line is never a target. */
const gateItems: KindGate = async (_r, ids) => {
    const out = new Map<string, WikiLinkLive>();
    for (const chunk of chunks(ids)) {
        const q = selectFrom('quartermaster_catalog', 'id, name, category').is('organization_id', null).in('id', chunk.map(Number));
        for (const i of await rows<{ id: number; name: string; category: string | null }>(q, 'the linked items')) out.set(String(i.id), { title: i.name, meta: i.category ?? null });
    }
    return out;
};

/** Each kind's own gate, by name (tests/wikiLinkResolverPerKind.test.ts holds each to its rule). */
export const KIND_GATES: Readonly<Record<WikiLinkKind, KindGate>> = Object.freeze({
    page: gatePages, operation: gateOperations, member: gateMembers, unit: gateUnits, hull: gateHulls, subject: gateSubjects,
    record: gateRecords, request: gateRequests, course: gateCourses, ship: gateShips, blueprint: gateBlueprints, item: gateItems,
});

/**
 * Whether this reader may read a kind at all: its module permission (and a Client only their requests and the platform
 * catalogues). Checked before a kind's targets or candidates are read; each kind's gate still decides target by target.
 */
const KIND_OPEN: Readonly<Record<WikiLinkKind, (r: Reading) => boolean>> = Object.freeze({
    page: (r: Reading) => holds(r, 'wiki:view'),
    operation: (r: Reading) => holds(r, 'operations:view'),
    member: (r: Reading) => hasAnyStaffViewPerm(r.permissions) && r.clientRoleId !== null,
    unit: (r: Reading) => holds(r, 'user:view:roster'),
    hull: (r: Reading) => r.clientRoleId !== null && typeof r.viewer.id === 'number' && (holds(r, 'fleet:view') || holds(r, 'fleet:manage_own')),
    subject: (r: Reading) => holds(r, 'intel:view'),
    record: (r: Reading) => holds(r, 'intel:view'),
    request: () => true,
    course: (r: Reading) => holds(r, 'academy:view'),
    ship: () => true,
    blueprint: (r: Reading) => holds(r, 'blueprint:view'),
    item: () => true,
});
const kindOpen = (r: Reading, kind: WikiLinkKind): boolean => !(r.isClient && !CLIENT_KINDS.has(kind)) && KIND_OPEN[kind](r);

/** Distinct, well-shaped ids per kind, at most WIKI_REFS_MAX in all (in first-seen order). */
function groupRefs(refs: readonly WikiLinkRef[]): Map<WikiLinkKind, string[]> {
    const byKind = new Map<WikiLinkKind, string[]>();
    const seen = new Set<string>();
    for (const ref of refs) {
        if (!ref || !isWikiLinkKind(ref.kind)) continue;
        const id = wikiRefIdOf(ref.kind, ref.id);
        if (id === null) continue;
        const key = wikiRefKey(ref.kind, id);
        if (seen.has(key)) continue;
        if (seen.size >= WIKI_REFS_MAX) break;
        seen.add(key);
        byKind.set(ref.kind, [...(byKind.get(ref.kind) ?? []), id]);
    }
    return byKind;
}

async function readingOf(organizationId: string, viewer: WikiViewerCtx): Promise<Reading> {
    const permissions = [...(viewer.permissions ?? [])];
    const [isClient, roles] = await Promise.all([
        isClientCaller(organizationId, { roleId: viewer.roleId ?? null, permissions }),
        getSystemRoles(organizationId),
    ]);
    return { organizationId, viewer, permissions, isClient, clientRoleId: roles?.client?.id ?? null };
}

/**
 * The targets this reader may see, keyed `kind:id` (wikiRefKey, the id in its kind's shape), each with its live title and
 * meta. Anything absent reads withheld. One batch a kind; a kind whose module is off is skipped (it does not resolve); a
 * failed read throws (never a guessed "withheld" or "live").
 */
export async function resolveRefs(organizationId: string, viewer: WikiViewerCtx | null | undefined, refs: readonly WikiLinkRef[]): Promise<Map<string, WikiLinkLive>> {
    if (!organizationId) throw new Error('resolveRefs: organizationId is required');
    const out = new Map<string, WikiLinkLive>();
    if (!viewer) return out;
    const byKind = groupRefs(refs);
    if (byKind.size === 0) return out;
    const reading = await readingOf(organizationId, viewer);
    await Promise.all([...byKind].map(async ([kind, ids]) => {
        if (!kindOpen(reading, kind)) return;
        const module = WIKI_LINK_KIND_MODULE[kind];
        if (module !== null && !(await isModuleOn(organizationId, module))) return;
        for (const [id, live] of await KIND_GATES[kind](reading, ids)) out.set(wikiRefKey(kind, id), live);
    }));
    return out;
}

/**
 * Which targets exist where a writer may link them (the save path's assert): `kind:id` keys. In the caller's org for every
 * kind but the catalogues; a member is never a Client role holder or a departed member (a Client role that cannot be placed
 * admits no member: fail closed); an item is a platform catalogue row. ONE query a kind; no reader gate (the reader's
 * projection is the read side's); a failed read throws.
 */
export async function assertLinkTargets(organizationId: string, refs: readonly WikiLinkRef[]): Promise<Set<string>> {
    if (!organizationId) throw new Error('assertLinkTargets: organizationId is required');
    const out = new Set<string>();
    const byKind = groupRefs(refs);
    if (byKind.size === 0) return out;
    const clientRoleId = byKind.has('member') ? ((await getSystemRoles(organizationId))?.client?.id ?? null) : null;
    const TABLE: Record<WikiLinkKind, string> = {
        page: 'wiki_pages', operation: 'operations', member: 'users', unit: 'units', hull: 'user_ships', subject: 'intel_subjects',
        record: 'intel_reports', request: 'service_requests', course: 'academy_courses', ship: 'platform_ships', blueprint: 'blueprints',
        item: 'quartermaster_catalog',
    };
    await Promise.all([...byKind].map(async ([kind, ids]) => {
        if (kind === 'member' && clientRoleId === null) return;
        const numeric = !['page', 'operation', 'subject', 'record', 'course', 'request'].includes(kind);
        for (const chunk of chunks(ids)) {
            let q = selectFrom(TABLE[kind], kind === 'member' ? 'id, role_id' : 'id').in('id', numeric ? chunk.map(Number) : chunk);
            if (kind === 'item') q = q.is('organization_id', null);
            else if (kind !== 'ship') q = q.eq('organization_id', organizationId);
            if (kind === 'member') q = q.is('deleted_at', null);
            for (const row of await rows<{ id: string | number; role_id?: number | null }>(q, 'the link targets')) {
                if (kind === 'member' && row.role_id === clientRoleId) continue;
                out.add(wikiRefKey(kind, String(row.id)));
            }
        }
    }));
    return out;
}

// ── The projection ────────────────────────────────────────────────────────────────────────────────────────────────

/** Whose eyes a body is projected for. */
export type WikiProjectionMode =
    | { kind: 'reader' }
    | { kind: 'outsider'; pageIds: ReadonlySet<string>; maxLevel: number; travellingCaveatIds: ReadonlySet<number> };

export interface WikiLinkSource { fromKind: WikiLinkSourceKind; fromId: string }

/** A node as it leaves the server (one of four shapes). */
export type ProjectedWikiLink =
    | { kind: WikiLinkKind; id: string; nid?: string; title: string; meta: string | null }
    | { kind: WikiLinkKind; nid?: string }
    | { kind: WikiLinkKind; nid?: string; state: 'removed' }
    | { kind: 'page'; nid?: string; label: string };

export interface LinkRow { id: number; nid: string; to_kind: string; to_id: string | null; label: string | null; removed: boolean | null }

/** What a node points at once its row is applied. */
type Target = { t: 'ref'; kind: WikiLinkKind; id: string } | { t: 'red'; label: string } | { t: 'removed' } | { t: 'none' };

/** A source id inside a keyset's or() (quoted: a staff note's id holds a colon); one the filter cannot carry throws. */
function keysetValue(v: string): string {
    if (/["\\]/.test(v)) throw new Error('readLinkRows: a source id the keyset cannot carry');
    return `"${v}"`;
}

/**
 * Every link row of these sources (one kind), a chunk of 100 sources at a time, each chunk's rows source by source
 * (from_id, then id) and keyset-paged to an empty page (a short page may be the server's own cut), at most LINK_ROWS_MAX in
 * all. The first page says how many rows there are, so a chunk it holds whole is one statement. `cut`, when given, collects every
 * source whose rows may not all have been read: the source being read when the ceiling met it, every source of its chunk
 * not yet passed and every chunk after it. A source the read passed before the ceiling is whole and never cut.
 */
export async function readLinkRows(
    organizationId: string, fromKind: WikiLinkSourceKind, fromIds: readonly string[], cut?: Set<string>,
): Promise<Map<string, Map<string, LinkRow>>> {
    const out = new Map<string, Map<string, LinkRow>>();
    if (fromIds.length === 0) return out;
    let read = 0;
    const all = [...chunks([...new Set(fromIds)], 100)];
    for (const [at, chunk] of all.entries()) {
        let after: { fromId: string; id: number } | null = null;
        // The sources this chunk's read has passed: every row of each is read (the rows come source by source).
        const passed = new Set<string>();
        for (;;) {
            const first: boolean = after === null;
            let q = (first ? selectCounted : selectFrom)('wiki_page_links', 'id, from_id, nid, to_kind, to_id, label, removed')
                .eq('organization_id', organizationId).eq('from_kind', fromKind).in('from_id', chunk);
            if (after !== null) {
                const v = keysetValue(after.fromId);
                q = q.or(`from_id.gt.${v},and(from_id.eq.${v},id.gt.${after.id})`);
            }
            const answer: PgAnswer = await q.order('from_id', { ascending: true }).order('id', { ascending: true }).limit(LINK_ROWS_PAGE);
            const page = rowsOf<LinkRow & { from_id: string }>(answer, 'the link rows');
            if (page.length === 0) break;
            for (const row of page) {
                if (after !== null && row.from_id !== after.fromId) passed.add(after.fromId);
                const bySource = out.get(row.from_id) ?? new Map<string, LinkRow>();
                if (!bySource.has(row.nid)) bySource.set(row.nid, row);
                out.set(row.from_id, bySource);
                after = { fromId: row.from_id, id: row.id };
            }
            read += page.length;
            if (read >= LINK_ROWS_MAX) {
                log.warn('wiki link rows past the projection ceiling: the rest read by their stored attributes', { organizationId, fromKind, ceiling: LINK_ROWS_MAX });
                if (cut) {
                    for (const id of chunk) if (!passed.has(id)) cut.add(id);
                    for (const rest of all.slice(at + 1)) for (const id of rest) cut.add(id);
                }
                return out;
            }
            if (first && typeof answer.count === 'number' && answer.count <= page.length) break;
        }
    }
    return out;
}

function targetOf(attrs: WikiLinkAttrs, row: LinkRow | undefined): Target {
    if (row) {
        if (row.removed) return { t: 'removed' };
        if (row.to_id === null) return row.label ? { t: 'red', label: row.label } : { t: 'none' };
        if (!isWikiLinkKind(row.to_kind)) return { t: 'none' };
        const id = wikiRefIdOf(row.to_kind, row.to_id);
        return id === null ? { t: 'none' } : { t: 'ref', kind: row.to_kind, id };
    }
    if (attrs.id !== undefined) {
        const id = wikiRefIdOf(attrs.kind, attrs.id);
        return id === null ? { t: 'none' } : { t: 'ref', kind: attrs.kind, id };
    }
    if (attrs.kind === 'page' && attrs.label !== undefined) return { t: 'red', label: attrs.label };
    return { t: 'none' };
}

const withNid = <T extends object>(shape: T, nid: string | undefined): T & { nid?: string } => (nid === undefined ? shape : { ...shape, nid });

export type WikiOutsiderMode = Extract<WikiProjectionMode, { kind: 'outsider' }>;

/** The alias of the outsider rule's caveat anti-join (its own, so it composes with the reader gate's `unheld`). */
const OUTSIDER_CAVEAT_ALIAS = 'restricted';
/** The outsider rule's embed on wiki_pages: a select narrowed by gateOutsiderLevel or gateOutsiderPages MUST carry it. */
export const WIKI_OUTSIDER_EMBED = `${OUTSIDER_CAVEAT_ALIAS}:wiki_page_limiting_markers(marker_id)`;

/** A level the rule reads: a whole number from 0, else null (nothing reads: fail closed). */
const outsiderLevelOf = (raw: number): number | null => (Number.isSafeInteger(raw) && raw >= 0 ? raw : null);

/** The outsider rule's caveat leg IN SQL, an ALLOW-list: a page bearing no caveat outside `travellingCaveatIds` (the
 *  anti-join on its own alias, so it composes with the reader gate's; the select MUST carry WIKI_OUTSIDER_EMBED). The page's
 *  caveats are read in the same statement as its row, so a caveat added after the list was read withholds the page (a
 *  deny-list read before it would let the page through). An empty list reads only pages that bear no caveat at all. */
export function gateOutsiderCaveats(query: PgQuery, travellingCaveatIds: ReadonlySet<number>): PgQuery {
    const open = [...travellingCaveatIds].filter((id) => Number.isSafeInteger(id));
    const scoped = open.length > 0 ? query.not(`${OUTSIDER_CAVEAT_ALIAS}.marker_id`, 'in', `(${open.join(',')})`) : query;
    return scoped.is(OUTSIDER_CAVEAT_ALIAS, null);
}

/**
 * The whole outsider rule IN SQL: `ids` (default: the set) narrowed to the set, at or under `maxLevel` (no level reads as 0; a
 * level that is not a whole number from 0 reads nothing), no caveat outside the travelling ones. The ONE rule an outsider
 * reads by.
 */
export function gateOutsiderPages(query: PgQuery, mode: WikiOutsiderMode, ids?: readonly string[]): PgQuery {
    const wanted = (ids ?? [...mode.pageIds]).filter((id) => mode.pageIds.has(id));
    const level = outsiderLevelOf(mode.maxLevel);
    if (level === null) return query.in('id', []);
    return gateOutsiderCaveats(query.in('id', wanted).or(`classification_level.is.null,classification_level.lte.${level}`), mode.travellingCaveatIds);
}

/** The rule's JS twin, a logged tripwire after the SQL (a row it refuses is dropped, never shown). */
function outsiderReads(p: { id: string; classification_level: number | null; caveats: readonly number[] }, mode: WikiOutsiderMode): boolean {
    const max = outsiderLevelOf(mode.maxLevel);
    const level = Math.max(0, Math.floor(Number(p.classification_level) || 0));
    return max !== null && mode.pageIds.has(p.id) && level <= max && p.caveats.every((c) => mode.travellingCaveatIds.has(c));
}

/** The outsider's pages: in the set, at or under the level, no caveat outside the travelling ones (the rule in the query).
 *  While the set names a page, the gated read runs even when no link names one of them, so a link to a page withheld and
 *  one to a page deleted or never shared cost the same reads (no round trip tells them apart). A set naming nothing (the
 *  joint operation's text mode) reads nothing. */
async function outsiderPages(organizationId: string, ids: readonly string[], mode: WikiOutsiderMode): Promise<Map<string, WikiLinkLive>> {
    const out = new Map<string, WikiLinkLive>();
    const wanted = ids.filter((id) => mode.pageIds.has(id));
    for (const chunk of wanted.length > 0 ? chunks(wanted) : mode.pageIds.size > 0 ? [[]] : []) {
        const q = gateOutsiderPages(selectFrom('wiki_pages', `id, title, template, classification_level, wiki_page_limiting_markers(marker_id), ${WIKI_OUTSIDER_EMBED}`)
            .eq('organization_id', organizationId), mode, chunk);
        type P = { id: string; title: string; template: string | null; classification_level: number | null; wiki_page_limiting_markers: { marker_id: number }[] | null };
        for (const p of await rows<P>(q, 'the shared pages')) {
            if (!outsiderReads({ id: p.id, classification_level: p.classification_level, caveats: (p.wiki_page_limiting_markers ?? []).map((m) => m.marker_id) }, mode)) {
                log.warn('outsider rule tripwire: a page past the SQL rule was dropped', { organizationId, pageId: p.id });
                continue;
            }
            out.set(p.id, { title: p.title, meta: p.template ?? 'plain' });
        }
    }
    return out;
}

export interface WikiProjectionItem { doc: unknown; source?: WikiLinkSource | null }

/**
 * A plain-text source's token (lib/wiki/textTokens.ts) is a link only while its source holds a row for its nid, and its
 * target is read only then. One without that carries an id or a nid reads as the uniform withheld `{ kind, nid }`, never
 * its characters (they would name the target); a token of words alone is its own characters again (`raw` on the node). A
 * source whose rows the batch could not all read (LINK_ROWS_MAX) reads every token so, and its index goes to `onCut`
 * (the caller says Links unavailable). Its red and removed links are shown only to a reader who may read their kind (a
 * red link a page's: wiki:view, the Wiki on); any other reads them withheld, as before the target went (an operation's
 * reader need not be a Wiki reader).
 */
export interface WikiProjectionOptions { rowsRequired?: boolean; onCut?: (index: number) => void }
const rawOfNode = (node: Record<string, unknown>): string => (typeof node.raw === 'string' ? node.raw : '');
/** A text's token read without its row: withheld when it names anything (an id or a nid), else its own words. */
const rowlessTokenOf = (attrs: WikiLinkAttrs, node: Record<string, unknown>): unknown =>
    (attrs.id !== undefined || attrs.nid !== undefined
        ? { type: linkNodeTypeOf(node), attrs: withNid({ kind: attrs.kind }, attrs.nid) }
        : { type: 'text', text: rawOfNode(node) });

/**
 * Many stored bodies as one reader may read them (the export's batch): the link rows of every source in pages, then ONE
 * resolution of every target across all of them. Returns the documents in order.
 */
export async function projectDocsForReader(
    organizationId: string,
    viewer: WikiViewerCtx | null | undefined,
    items: readonly WikiProjectionItem[],
    mode: WikiProjectionMode = { kind: 'reader' },
    opts: WikiProjectionOptions = {},
): Promise<unknown[]> {
    if (!organizationId) throw new Error('projectDocsForReader: organizationId is required');
    const nodesPer = items.map((it) => collectWikiLinks(it.doc));
    if (nodesPer.every((n) => n.length === 0)) return items.map((it) => it.doc);
    // Each source kind's rows in one paged read, the kinds together.
    const rowsBy = new Map<string, Map<string, LinkRow>>();
    const sourcesByKind = new Map<WikiLinkSourceKind, string[]>();
    items.forEach((it, n) => {
        if (it.source && nodesPer[n].length > 0) sourcesByKind.set(it.source.fromKind, [...(sourcesByKind.get(it.source.fromKind) ?? []), it.source.fromId]);
    });
    const cutSources = new Set<string>();
    const kindRows = await Promise.all([...sourcesByKind].map(async ([fromKind, fromIds]) => {
        const cut = new Set<string>();
        return { fromKind, cut, bySource: await readLinkRows(organizationId, fromKind, fromIds, cut) };
    }));
    for (const { fromKind, cut, bySource } of kindRows) {
        for (const [fromId, byNid] of bySource) rowsBy.set(`${fromKind}:${fromId}`, byNid);
        for (const fromId of cut) cutSources.add(`${fromKind}:${fromId}`);
    }
    const rowsOfItem = (it: WikiProjectionItem) => (it.source ? rowsBy.get(`${it.source.fromKind}:${it.source.fromId}`) : undefined);
    // Under rowsRequired, a source the ceiling cut reads no row (every token withheld), and the caller is told.
    const cutItems = new Set<number>();
    if (opts.rowsRequired) {
        items.forEach((it, n) => { if (it.source && cutSources.has(`${it.source.fromKind}:${it.source.fromId}`)) cutItems.add(n); });
        for (const n of cutItems) opts.onCut?.(n);
    }
    const rowOf = (n: number, byNid: Map<string, LinkRow> | undefined, nid: string | undefined) =>
        (nid === undefined || cutItems.has(n) ? undefined : byNid?.get(nid));
    // Every target once.
    const refs: WikiLinkRef[] = [];
    items.forEach((it, n) => {
        const byNid = rowsOfItem(it);
        for (const attrs of nodesPer[n]) {
            const row = rowOf(n, byNid, attrs.nid);
            if (opts.rowsRequired && !row) continue;
            const target = targetOf(attrs, row);
            if (target.t === 'ref') refs.push({ kind: target.kind, id: target.id });
        }
    });
    let live: Map<string, WikiLinkLive>;
    // A text source's red or removed link reads so only to a reader who may read its kind at all (a red link's is a
    // page's: wiki:view, the Wiki on); to any other it is the uniform withheld node, as it read while its target lived (a
    // deleted page's title, and whether it was open or classified, are the Wiki's to tell).
    const shownKinds = new Set<WikiLinkKind>();
    if (opts.rowsRequired && mode.kind === 'reader' && viewer) {
        const kinds = new Set<WikiLinkKind>();
        items.forEach((it, n) => {
            const byNid = rowsOfItem(it);
            for (const attrs of nodesPer[n]) {
                const row = rowOf(n, byNid, attrs.nid);
                if (!row) continue;
                const target = targetOf(attrs, row);
                if (target.t === 'red') kinds.add('page');
                else if (target.t === 'removed') kinds.add(attrs.kind);
            }
        });
        if (kinds.size > 0) {
            const reading = await readingOf(organizationId, viewer);
            for (const kind of kinds) {
                const module = WIKI_LINK_KIND_MODULE[kind];
                if (kindOpen(reading, kind) && (module === null || await isModuleOn(organizationId, module))) shownKinds.add(kind);
            }
        }
    }
    const shown = (kind: WikiLinkKind): boolean => !opts.rowsRequired || shownKinds.has(kind);
    if (mode.kind === 'reader') {
        // One resolution a WIKI_REFS_MAX of distinct targets (resolveRefs reads no more than that), so a batch past it (the
        // list's many operations) never reads a target this reader may read as withheld.
        const distinct = [...new Map(refs.map((r) => [wikiRefKey(r.kind, r.id), r])).values()];
        live = new Map();
        for (let at = 0; at < distinct.length; at += WIKI_REFS_MAX) {
            for (const [key, v] of await resolveRefs(organizationId, viewer, distinct.slice(at, at + WIKI_REFS_MAX))) live.set(key, v);
        }
    } else {
        live = new Map();
        const pageIds = refs.filter((r) => r.kind === 'page').map((r) => r.id);
        for (const [id, v] of await outsiderPages(organizationId, [...new Set(pageIds)], mode)) live.set(wikiRefKey('page', id), v);
    }
    return items.map((it, n) => {
        const byNid = rowsOfItem(it);
        return mapWikiLinks(it.doc, (attrs, node) => {
            // A text's node always carries cleaned attributes (parseTextTokens); one that does not names nothing it could keep.
            if (!attrs) return opts.rowsRequired ? { type: 'text', text: '' } : null;
            const nid = attrs.nid;
            const row = rowOf(n, byNid, nid);
            if (opts.rowsRequired && !row) return rowlessTokenOf(attrs, node);
            const target = targetOf(attrs, row);
            let shape: ProjectedWikiLink;
            if (target.t === 'ref') {
                const hit = live.get(wikiRefKey(target.kind, target.id));
                const outsiderWord = mode.kind === 'outsider' && target.kind !== 'page';
                shape = hit && !outsiderWord
                    ? { kind: target.kind, id: target.id, ...(nid === undefined ? {} : { nid }), title: hit.title, meta: hit.meta }
                    : withNid({ kind: target.kind }, nid);
            } else if (target.t === 'red' && mode.kind === 'reader' && shown('page')) {
                shape = withNid({ kind: 'page' as const, label: target.label }, nid);
            } else if (target.t === 'removed' && mode.kind === 'reader' && shown(attrs.kind)) {
                shape = withNid({ kind: attrs.kind, state: 'removed' as const }, nid);
            } else {
                shape = withNid({ kind: attrs.kind }, nid);
            }
            return { type: linkNodeTypeOf(node), attrs: shape };
        });
    });
}

/** One stored body as one reader may read it (its source's link rows applied when a source is named). */
export async function projectDocForReader(
    organizationId: string,
    viewer: WikiViewerCtx | null | undefined,
    doc: unknown,
    mode: WikiProjectionMode = { kind: 'reader' },
    source?: WikiLinkSource | null,
): Promise<unknown> {
    const [out] = await projectDocsForReader(organizationId, viewer, [{ doc, source }], mode);
    return out;
}

/**
 * The round trip (pure): an incoming body's withheld or removed nodes (no id, no words) are put back from the stored body
 * by their nid, as stored ({ kind, id, nid }); a node whose nid the stored body does not hold is dropped (it cannot be
 * forged); a red or live node is kept as sent, to be checked as any new one. So a writer who cannot see a link keeps it
 * by saving, and cannot make one by naming a nid. Run before assignNids. A node is restored only into its own type (a
 * withheld card's nid sent back as an inline link, or the reverse, is unknown and dropped).
 */
export function restoreWithheldNodes(incoming: unknown, stored: unknown): unknown {
    const storedByNid = new Map<string, { type: string; attrs: WikiLinkAttrs }>();
    for (const n of collectWikiLinkNodes(stored)) if (n.attrs.nid !== undefined && !storedByNid.has(n.attrs.nid)) storedByNid.set(n.attrs.nid, n);
    return mapWikiLinks(incoming, (attrs, node) => {
        if (!attrs) return null;
        const type = linkNodeTypeOf(node);
        if (attrs.id !== undefined || attrs.label !== undefined) return { type, attrs };
        const was = attrs.nid !== undefined ? storedByNid.get(attrs.nid) : undefined;
        if (!was || was.attrs.kind !== attrs.kind || was.type !== type) return null;
        return { type, attrs: toStoredWikiLink(was.attrs) };
    });
}

// ── The save path's walk, and the rows of a source ────────────────────────────────────────────────────────────────

/** Link nodes one source may hold (a projection reads at most LINK_ROWS_MAX rows a source): past it a save refuses. */
export const WIKI_LINKS_PER_SOURCE_MAX = 1000;
export const WIKI_TOO_MANY_LINKS_WORDS = 'A page can hold at most 1,000 links. Remove some and save again.';

/**
 * A link row as a save writes it (wiki_write_page's p_links, writeLinksFrom). `required` is a lesson's reading card's row
 * alone (034's wiki_page_links_required_check): writeLinksFrom writes it for a lesson only, a page's save never.
 */
export interface WikiLinkRowWrite { nid: string; to_kind: WikiLinkKind; to_id: string | null; label: string | null; removed: boolean; required?: boolean }

/** A body as it is stored after the walk, and its source's link rows. */
export interface WikiLinkPlan { doc: unknown; rows: WikiLinkRowWrite[] }

const refIdOfAttrs = (a: WikiLinkAttrs): string | null => (a.id === undefined ? null : wikiRefIdOf(a.kind, a.id));

/**
 * The save path's walk, run on a sanitised body.
 *   1. a withheld or removed node is put back from the stored body by its nid (restoreWithheldNodes); an unknown nid is
 *      dropped; then every node gets a nid, unique in the body (assignNids: a copy of a node gets a fresh one, and is new).
 *   2. A node is its nid: one the stored body already holds (the same nid and kind) is KEPT as stored WHATEVER id or words
 *      it is sent with, and its row as the row is (the row wins: a red link bound since stays bound, a target deleted
 *      since stays red or removed), so a writer saves a link they cannot see, unseen, never changes one by naming its nid,
 *      and a sent id is never compared with a stored one (a guess and the true id save the same body: no oracle). A
 *      changed link is a new node (no nid). Without a row its stored id is the row (a page's only while it is this org's
 *      page, else removed).
 *   3. Any other node is NEW: its target must be in the caller's org by kind (assertLinkTargets) AND one the writer may
 *      see (resolveRefs, each kind's own gate as theirs). One that fails is a red link with the writer's words for a
 *      page, plain text of its words for any other kind, dropped when it has none: foreign, missing and unreadable save
 *      the same (no oracle). Only a red link keeps words.
 * Refuses in words past WIKI_LINKS_PER_SOURCE_MAX nodes. A failed read throws.
 */
export async function planWikiLinks(
    organizationId: string,
    writer: WikiViewerCtx | null | undefined,
    incoming: unknown,
    stored: unknown,
    source: WikiLinkSource | null,
): Promise<WikiLinkPlan> {
    if (!organizationId) throw new Error('planWikiLinks: organizationId is required');
    if (collectWikiLinks(incoming).length > WIKI_LINKS_PER_SOURCE_MAX) throw new Error(WIKI_TOO_MANY_LINKS_WORDS);
    const storedByNid = new Map<string, { type: string; attrs: WikiLinkAttrs }>();
    for (const n of collectWikiLinkNodes(stored)) if (n.attrs.nid !== undefined && !storedByNid.has(n.attrs.nid)) storedByNid.set(n.attrs.nid, n);
    const doc = assignNids(restoreWithheldNodes(incoming, stored));

    // Keyed on the nid alone: the sent id and words are never read for a kept node.
    const keptOf = (a: WikiLinkAttrs, type: string): WikiLinkAttrs | undefined => {
        const was = a.nid !== undefined ? storedByNid.get(a.nid) : undefined;
        return was && was.attrs.kind === a.kind && was.type === type ? was.attrs : undefined;
    };
    const kept = new Map<string, WikiLinkAttrs>();
    const newRefs: WikiLinkRef[] = [];
    const keptRefs: WikiLinkRef[] = [];
    for (const { type, attrs: a } of collectWikiLinkNodes(doc)) {
        const was = keptOf(a, type);
        const id = refIdOfAttrs(was ?? a);
        if (was && a.nid !== undefined) {
            kept.set(a.nid, was);
            if (id !== null && was.kind === 'page') keptRefs.push({ kind: 'page', id });
        } else if (id !== null) {
            newRefs.push({ kind: a.kind, id });
        }
    }
    const [rowsByNid, inOrg, seen] = await Promise.all([
        source && kept.size > 0
            ? readLinkRows(organizationId, source.fromKind, [source.fromId]).then((m) => m.get(source.fromId) ?? new Map<string, LinkRow>())
            : Promise.resolve(new Map<string, LinkRow>()),
        assertLinkTargets(organizationId, [...newRefs, ...keptRefs]),
        resolveRefs(organizationId, writer, newRefs),
    ]);

    const rows: WikiLinkRowWrite[] = [];
    const out = mapWikiLinks(doc, (a, n) => {
        if (!a || a.nid === undefined) return null;
        const nid = a.nid;
        const type = linkNodeTypeOf(n);
        const was = kept.get(nid);
        if (was) {
            const id = refIdOfAttrs(was);
            const node: WikiLinkAttrs = toStoredWikiLink({ ...was, ...(id === null ? {} : { id }), nid });
            const row = rowsByNid.get(nid);
            if (row && isWikiLinkKind(row.to_kind)) {
                rows.push({ nid, to_kind: row.to_kind, to_id: row.to_id, label: row.label, removed: row.removed === true });
            } else if (id !== null && (was.kind !== 'page' || inOrg.has(wikiRefKey(was.kind, id)))) {
                // No row (a body older than its rows): the stored id, the server's own, as it reads today. A page target must
                // still be this org's (wiki_write_page refuses any other); one that is not reads removed.
                rows.push({ nid, to_kind: was.kind, to_id: id, label: null, removed: false });
            } else if (id === null && was.kind === 'page' && was.label !== undefined) {
                rows.push({ nid, to_kind: 'page', to_id: null, label: was.label, removed: false });
            } else {
                rows.push({ nid, to_kind: was.kind, to_id: null, label: null, removed: true });
            }
            return { type, attrs: node };
        }
        const id = refIdOfAttrs(a);
        if (id !== null && inOrg.has(wikiRefKey(a.kind, id)) && seen.has(wikiRefKey(a.kind, id))) {
            rows.push({ nid, to_kind: a.kind, to_id: id, label: null, removed: false });
            return { type, attrs: { kind: a.kind, id, nid } };
        }
        const words = stripHtmlSingleLine(a.label, WIKI_LINK_LABEL_MAX);
        if (!words) return null;
        if (a.kind === 'page') {
            rows.push({ nid, to_kind: 'page', to_id: null, label: words, removed: false });
            return { type, attrs: { kind: 'page', nid, label: words } };
        }
        return { type: 'text', text: words };
    });
    return { doc: out, rows };
}

const sourceIdOf = (fn: string, fromKind: WikiLinkSourceKind, fromId: unknown): string => {
    if (fromKind === 'page' || !isWikiLinkSourceKind(fromKind)) throw new Error(`${fn}: a page's links are written by its save (wiki_write_page)`);
    const id = typeof fromId === 'string' ? fromId.trim() : '';
    if (!id || Array.from(id).length > 128) throw new Error(`${fn}: fromId is required`);
    return id;
};

/** Every page a row targets is this org's, asserted before any write (a SecurityDenial, nothing written). */
async function assertPageRowsInOrg(organizationId: string, rows: readonly WikiLinkRowWrite[]): Promise<void> {
    const pageIds = rows.filter((r) => r.to_kind === 'page' && r.to_id !== null).map((r) => r.to_id as string);
    if (pageIds.length === 0) return;
    const inOrg = await assertLinkTargets(organizationId, pageIds.map((p) => ({ kind: 'page' as const, id: p })));
    if (pageIds.some((p) => !inOrg.has(wikiRefKey('page', wikiRefIdOf('page', p) ?? '')))) {
        throw new SecurityDenial('A linked page does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId },
        });
    }
}

/**
 * A lesson, or a new operation's order after its insert, writes its link rows: the rows of planWikiLinks, replaced by nid
 * (a kept nid keeps its row). A page target must be this org's (the SQL's own backstop on a page save, here before the
 * write). A page's rows are written by its save (wiki_write_page), and a plain text's with the text (writeTextAndLinks).
 */
export async function writeLinksFrom(organizationId: string, fromKind: WikiLinkSourceKind, fromId: string, rows: readonly WikiLinkRowWrite[]): Promise<void> {
    if (!organizationId) throw new Error('writeLinksFrom: organizationId is required');
    const id = sourceIdOf('writeLinksFrom', fromKind, fromId);
    if (rows.length > WIKI_LINKS_PER_SOURCE_MAX) throw new Error(WIKI_TOO_MANY_LINKS_WORDS);
    const nids = rows.map((r) => r.nid);
    if (nids.some((n) => !isValidNid(n)) || new Set(nids).size !== nids.length) throw new Error('writeLinksFrom: every row needs its own nid');
    await assertPageRowsInOrg(organizationId, rows);
    let gone = supabase.from('wiki_page_links').delete().eq('organization_id', organizationId).eq('from_kind', fromKind).eq('from_id', id);
    // nids are pattern-checked above ([A-Za-z0-9_-] only), so the list is safe to inline.
    if (nids.length > 0) gone = gone.not('nid', 'in', `(${nids.join(',')})`);
    handleSupabaseError({ error: (await gone).error, message: 'Failed to write the links' });
    if (rows.length === 0) return;
    const { error } = await supabase.from('wiki_page_links').upsert(rows.map((r) => ({
        organization_id: organizationId, from_kind: fromKind, from_page_id: null, from_id: id,
        nid: r.nid, to_kind: r.to_kind, to_id: r.to_id, label: r.label, removed: r.removed,
        required: fromKind === 'lesson' && r.required === true,
    })), { onConflict: 'organization_id,from_kind,from_id,nid' });
    handleSupabaseError({ error, message: 'Failed to write the links' });
}

/** The plain-text sources whose text and rows are written as one (052): an op order, a debrief, a staff note. */
export type WikiTextSourceKind = Extract<WikiLinkSourceKind, 'op_order' | 'debrief' | 'staff_note'>;

/** Said while v16-upgrade.sql has not run: a save carrying links is refused with nothing of its text or its rows written. */
export const WIKI_TEXT_LINKS_UNAVAILABLE_WORDS = 'Links cannot be saved yet, so this text was not changed. Try again later.';

/** A database error as the save's `onError` sees it. */
export interface WikiTextWriteError { code?: string; message?: string }

/** Said when another save of the same source landed between this save's read and its write, twice: nothing was written. */
export const WIKI_TEXT_MOVED_WORDS = 'Someone else saved this while you were saving, so your text was not changed. Try again.';

/**
 * A text of the source that this save does not write changed between the save's read and its write (052's TEXT_MOVED):
 * nothing was written. The order's save reads again and plans once more (saveOperationOrder); a second refuses in words.
 */
export class WikiTextMovedError extends Error {
    constructor() {
        super(WIKI_TEXT_MOVED_WORDS);
        this.name = 'WikiTextMovedError';
    }
}

/**
 * A plain-text source's text and its link rows in ONE transaction: the source's row locked, each text named in `texts`
 * (its column; null clears it), the rows of planTextLinks replaced by nid. The rows are the whole source's, so every text
 * of the source NOT in `texts` is named in `expected` as the plan read it; one that changed since refuses
 * (WikiTextMovedError) with nothing written. A failure anywhere leaves the old text AND the old rows, and two saves of one
 * source never leave a stored token without its row. Org-scoped inside the function: the source's row and every page
 * target must be this org's, else NOT_IN_ORG (a SecurityDenial, nothing written). Never the text without its rows).
 * `onError` sees any other database error first (an operation's settled guard).
 */
export async function writeTextAndLinks(
    organizationId: string,
    fromKind: WikiTextSourceKind,
    fromId: string,
    texts: Readonly<Record<string, string | null>>,
    rows: readonly WikiLinkRowWrite[],
    onError?: (error: WikiTextWriteError) => void,
    expected: Readonly<Record<string, string | null>> = {},
): Promise<void> {
    if (!organizationId) throw new Error('writeTextAndLinks: organizationId is required');
    const id = sourceIdOf('writeTextAndLinks', fromKind, fromId);
    if (Object.keys(texts).length === 0) throw new Error('writeTextAndLinks: a text is required');
    if (rows.length > WIKI_LINKS_PER_SOURCE_MAX) throw new Error(WIKI_TOO_MANY_LINKS_WORDS);
    const nids = rows.map((r) => r.nid);
    if (nids.some((n) => !isValidNid(n)) || new Set(nids).size !== nids.length) throw new Error('writeTextAndLinks: every row needs its own nid');
    // Before any write, as writeLinksFrom; the function asks again inside its transaction.
    await assertPageRowsInOrg(organizationId, rows);
    const { error } = await callRpc('wiki_write_text_source', {
        p_org: organizationId, p_from_kind: fromKind, p_from_id: id, p_texts: texts,
        p_links: rows.map((r) => ({ nid: r.nid, to_kind: r.to_kind, to_id: r.to_id, label: r.label, removed: r.removed })),
        p_expected: expected,
    });
    if (!error) return;
    const e = error as WikiTextWriteError;
    if (e.code === 'PGRST202' || e.code === '42883') {
        log.warn('db migration: wiki_write_text_source unavailable, so a save carrying links is refused; run v16-upgrade.sql', { organizationId, fromKind });
        throw new Error(WIKI_TEXT_LINKS_UNAVAILABLE_WORDS);
    }
    if (e.code === 'P0001' && e.message === 'TEXT_MOVED') throw new WikiTextMovedError();
    onError?.(e);
    if (e.message === 'NOT_IN_ORG') {
        throw new SecurityDenial('Something this text names does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId },
        });
    }
    handleSupabaseError({ error, message: 'Failed to save the text' });
}

/** A source other than a page is deleted: its link rows go (a page's go with the page, by the cascade). */
export async function clearLinksFrom(organizationId: string, fromKind: WikiLinkSourceKind, fromId: string): Promise<void> {
    if (!organizationId) throw new Error('clearLinksFrom: organizationId is required');
    const id = sourceIdOf('clearLinksFrom', fromKind, fromId);
    const { error } = await supabase.from('wiki_page_links').delete().eq('organization_id', organizationId).eq('from_kind', fromKind).eq('from_id', id);
    handleSupabaseError({ error, message: 'Failed to clear the links' });
}

/** clearLinksFrom for many sources of one kind at once (a module's or a course's lessons, before their cascade). */
export async function clearLinksFromEach(organizationId: string, fromKind: WikiLinkSourceKind, fromIds: readonly string[]): Promise<void> {
    if (!organizationId) throw new Error('clearLinksFromEach: organizationId is required');
    const ids = [...new Set(fromIds.map((f) => sourceIdOf('clearLinksFromEach', fromKind, f)))];
    for (const chunk of chunks(ids)) {
        const { error } = await supabase.from('wiki_page_links').delete().eq('organization_id', organizationId).eq('from_kind', fromKind).in('from_id', chunk);
        handleSupabaseError({ error, message: 'Failed to clear the links' });
    }
}

// ── The page's own gate, and the delete preview ─────────────────────────────────────────────────────────────────────

/** Is this page this org's and readable by this reader? (missing, foreign and unreadable answer the same no.) */
export async function wikiPageReadable(organizationId: string, viewer: WikiViewerCtx | null | undefined, rawId: unknown): Promise<boolean> {
    if (!organizationId) throw new Error('wikiPageReadable: organizationId is required');
    const id = wikiPageIdOf(rawId);
    if (!id || !viewer) return false;
    const q = gateWikiPages(selectFrom('wiki_pages', `id, ${WIKI_UNHELD_EMBED}`).eq('id', id).eq('organization_id', organizationId), viewer);
    return oneOf<{ id: string }>(await q.maybeSingle(), 'the page') !== null;
}

/** Which of these page ids this reader may read (the gate in SQL, a query a chunk). */
export async function readableWikiPageIds(organizationId: string, viewer: WikiViewerCtx | null | undefined, rawIds: readonly unknown[]): Promise<Set<string>> {
    if (!organizationId) throw new Error('readableWikiPageIds: organizationId is required');
    const out = new Set<string>();
    const ids = [...new Set(rawIds.map(wikiPageIdOf).filter((id): id is string => id !== null))];
    if (!viewer || ids.length === 0) return out;
    for (const chunk of chunks(ids)) {
        const q = gateWikiPages(selectFrom('wiki_pages', `id, ${WIKI_UNHELD_EMBED}`).eq('organization_id', organizationId).in('id', chunk), viewer);
        for (const p of await rows<{ id: string }>(q, 'the pages')) out.add(p.id);
    }
    return out;
}

/**
 * The wiki home config as this reader may read it (the export, `main`, initial-state, and the save's measure of what its
 * writer was shown): a featured page they may not read leaves no id, the rest in their order; a Start here page they may
 * not read leaves the key out. A failed read throws.
 */
export async function wikiHomeForReader<T extends { featuredPageIds?: unknown; startHerePageId?: unknown }>(organizationId: string, viewer: WikiViewerCtx | null | undefined, config: T): Promise<T> {
    if (!organizationId) throw new Error('wikiHomeForReader: organizationId is required');
    if (!config || typeof config !== 'object' || (config.featuredPageIds === undefined && config.startHerePageId === undefined)) return config;
    const raw = Array.isArray(config.featuredPageIds) ? config.featuredPageIds : [];
    const readable = await readableWikiPageIds(organizationId, viewer, [...raw, config.startHerePageId]);
    const out: T = { ...config };
    if (config.featuredPageIds !== undefined) {
        const shown: string[] = [];
        for (const r of raw) {
            const id = wikiPageIdOf(r);
            if (id && readable.has(id) && !shown.includes(id)) shown.push(id);
        }
        out.featuredPageIds = shown;
    }
    if (config.startHerePageId !== undefined) {
        const start = wikiPageIdOf(config.startHerePageId);
        if (start && readable.has(start)) out.startHerePageId = start;
        else delete out.startHerePageId;
    }
    return out;
}

/**
 * A page's parent as this reader may see it: a parent they may not read is withheld (null: the tree lists the page apart,
 * by title), so no response names a page the reader may not read, a parent included. The save path reads a "no parent"
 * sent back for such a page as "where it is" (lib/db/wiki.ts updateWikiPage), so the hidden parent is never dropped.
 */
export async function parentsForReader<T extends { parentPageId: string | null }>(organizationId: string, viewer: WikiViewerCtx | null | undefined, pages: T[], known: ReadonlySet<string> = new Set()): Promise<T[]> {
    const unknown = [...new Set(pages.map((p) => p.parentPageId).filter((id): id is string => !!id && !known.has(id)))];
    const readable = unknown.length > 0 ? await readableWikiPageIds(organizationId, viewer, unknown) : new Set<string>();
    return pages.map((p) => (p.parentPageId && !known.has(p.parentPageId) && !readable.has(p.parentPageId) ? { ...p, parentPageId: null } : p));
}

/** Readable pages linking here, named. */
export const WIKI_DELETE_PREVIEW_NAMED = 10;
/** Inbound link rows read for one preview; past it the preview says it is cut. */
const INBOUND_ROWS_MAX = 5000;

/**
 * The preview (types.ts WikiDeletePreviewView): readable pages linking here (at most WIKI_DELETE_PREVIEW_NAMED, by title)
 * and how many more; the pages linking here the reader cannot read, a count in its place; whether any page sits under it
 * (no count: a child may be unreadable; the delete refuses while one does); `cut` when the inbound rows ran past the
 * read's ceiling (the counts are then at least these).
 */
export type WikiDeletePreview = WikiDeletePreviewView;

/**
 * Before a delete (wiki:delete_page): the page's read gate first (null: the one 404, and nothing is counted), then the pages
 * linking here, readable ones named and the rest counted in place, and whether pages sit under it; then the staff notes
 * linking here exactly as Linked from's Staff notes reads them for this viewer (each note by its rule, Unavailable alone).
 * An op order or a lesson joins when its slice does. A failed read of the pages throws.
 */
export async function readWikiDeletePreview(organizationId: string, viewer: WikiViewerCtx | null | undefined, rawId: unknown): Promise<WikiDeletePreview | null> {
    if (!organizationId) throw new Error('readWikiDeletePreview: organizationId is required');
    const id = wikiPageIdOf(rawId);
    if (!id || !(await wikiPageReadable(organizationId, viewer, id))) return null;
    const sources = new Set<string>();
    let after: number | null = null;
    let read = 0;
    let cut = false;
    for (;;) {
        let q: PgQuery = selectFrom('wiki_page_links', 'id, from_page_id')
            .eq('organization_id', organizationId).eq('to_kind', 'page').eq('to_id', id).eq('from_kind', 'page');
        if (after !== null) q = q.gt('id', after);
        const page: Array<{ id: number; from_page_id: string | null }> = await rows<{ id: number; from_page_id: string | null }>(q.order('id', { ascending: true }).limit(LINK_ROWS_PAGE), 'the inbound links');
        if (page.length === 0) break;
        for (const r of page) if (r.from_page_id && r.from_page_id !== id) sources.add(r.from_page_id);
        after = page[page.length - 1].id;
        read += page.length;
        if (read >= INBOUND_ROWS_MAX) { cut = true; break; }
    }
    const readable: Array<{ id: string; title: string }> = [];
    for (const chunk of chunks([...sources])) {
        const q = gateWikiPages(selectFrom('wiki_pages', `id, title, ${WIKI_UNHELD_EMBED}`).eq('organization_id', organizationId).in('id', chunk), viewer);
        readable.push(...(await rows<{ id: string; title: string }>(q, 'the linking pages')).map((p) => ({ id: p.id, title: p.title })));
    }
    readable.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    const child = await rows<{ id: string }>(selectFrom('wiki_pages', 'id').eq('organization_id', organizationId).eq('parent_page_id', id).limit(1), 'the pages under it');
    // Read at call time (staffNoteLinks imports this module).
    const { readStaffNoteBacklinks } = await import('./staffNoteLinks.js');
    return {
        linkedFrom: readable.slice(0, WIKI_DELETE_PREVIEW_NAMED),
        linkedFromMore: Math.max(0, readable.length - WIKI_DELETE_PREVIEW_NAMED),
        withheld: sources.size - readable.length,
        hasChildren: child.length > 0,
        cut,
        staffNotes: await readStaffNoteBacklinks(organizationId, viewer, id),
    };
}

// ── The picker's other kinds ────────────────────────────────────────────────────────────────────────────────────────

/** The picker's kinds the server answers. */
export const WIKI_PICKER_KINDS: readonly WikiLinkKind[] = WIKI_LINK_KINDS.filter((k) => k !== 'page');
/** Shown a kind. */
export const WIKI_PICKER_PER_KIND = 8;
/** Candidates read a kind (one read, every one gated in SQL), before the kind's own gate keeps at most WIKI_PICKER_PER_KIND. */
const PICKER_CANDIDATES = 25;
/** The picker's words, in characters. */
export const WIKI_PICKER_Q_MAX = 100;

const likeOf = (q: string): string => `%${q.replace(/[\\%_*]/g, (m) => `\\${m}`)}%`;

/** `.ilike` on the narrowed query shape (the typed client has it; PgQuery names only the calls the intel readers make). */
const ilike = (q: PgQuery, column: string, pattern: string): PgQuery => (q as unknown as { ilike(c: string, p: string): PgQuery }).ilike(column, pattern);

/** Where each kind's candidates come from: its table, the column its words match, its order, and whether it is the org's. */
const PICKER_SOURCES: Readonly<Record<Exclude<WikiLinkKind, 'page'>, { table: string; col: string; order: string; desc?: true; scope: 'org' | 'platform' | 'none' }>> = {
    operation: { table: 'operations', col: 'name', order: 'name', scope: 'org' },
    member: { table: 'users', col: 'name', order: 'name', scope: 'org' },
    unit: { table: 'units', col: 'name', order: 'name', scope: 'org' },
    hull: { table: 'user_ships', col: 'custom_name', order: 'id', scope: 'org' },
    subject: { table: 'intel_subjects', col: 'handle', order: 'handle', scope: 'org' },
    record: { table: 'intel_reports', col: 'summary', order: 'created_at', desc: true, scope: 'org' },
    request: { table: 'service_requests', col: 'id', order: 'created_at', desc: true, scope: 'org' },
    course: { table: 'academy_courses', col: 'title', order: 'title', scope: 'org' },
    ship: { table: 'platform_ships', col: 'name', order: 'name', scope: 'none' },
    blueprint: { table: 'blueprints', col: 'item_name', order: 'item_name', scope: 'org' },
    item: { table: 'quartermaster_catalog', col: 'name', order: 'name', scope: 'platform' },
};

/** A kind's candidate query for the words: its table, its scope (the org's, or the game catalogue's) and the words. */
function pickerQuery(organizationId: string, kind: Exclude<WikiLinkKind, 'page'>, q: string, cols = 'id'): PgQuery {
    const src = PICKER_SOURCES[kind];
    let query = selectFrom(src.table, cols);
    if (src.scope === 'org') query = query.eq('organization_id', organizationId);
    else if (src.scope === 'platform') query = query.is('organization_id', null);
    return ilike(query, src.col, likeOf(q));
}

/** The first PICKER_CANDIDATES of a query in the kind's order (the id breaks ties). */
async function firstCandidates<T extends { id: string | number }>(kind: Exclude<WikiLinkKind, 'page'>, query: PgQuery): Promise<T[]> {
    const src = PICKER_SOURCES[kind];
    let q = query.order(src.order, { ascending: !src.desc });
    if (src.order !== 'id') q = q.order('id', { ascending: true });
    return rows<T>(q.limit(PICKER_CANDIDATES), 'the picker candidates');
}

/** Disjoint (or overlapping) legs merged: distinct ids in `cmp`'s order, the first PICKER_CANDIDATES. */
function mergeLegs<T extends { id: string | number }>(legs: T[][], cmp: (a: T, b: T) => number): string[] {
    const seen = new Map<string, T>();
    for (const leg of legs) for (const r of leg) if (!seen.has(String(r.id))) seen.set(String(r.id), r);
    return [...seen.values()].sort(cmp).slice(0, PICKER_CANDIDATES).map((r) => String(r.id));
}
const textCmp = (a: unknown, b: unknown): number => { const x = String(a ?? ''); const y = String(b ?? ''); return x < y ? -1 : x > y ? 1 : 0; };

/**
 * A member: never a departed member or a Client role holder (gateMembers' rule, in SQL; a member with no role still reads).
 * A unit, a course, a blueprint, a ship and an item: the kind's permission (kindOpen) is its whole gate, so the query is.
 */
async function plainCandidates(reading: Reading, kind: 'member' | 'unit' | 'course' | 'ship' | 'blueprint' | 'item', q: string): Promise<string[]> {
    let query = pickerQuery(reading.organizationId, kind, q);
    if (kind === 'member') query = query.is('deleted_at', null).or(`role_id.is.null,role_id.neq.${reading.clientRoleId}`);
    if (kind === 'course') query = query.eq('status', 'published');
    return (await firstCandidates<{ id: string | number }>(kind, query)).map((r) => String(r.id));
}

/**
 * An operation, on the Operations module's FULL verdict in SQL (memberRecord.ts operationViewerLegs' legs, held to a full
 * read): operations:manage reads every one; otherwise the ones they own, and the ones they do not own within their clearance
 * whose every caveat they hold that are neither a draft nor a PIN operation. A draft or PIN operation they read only as its
 * roster or a deputy is not offered (it still resolves: gateOperations).
 */
async function operationCandidates(reading: Reading, q: string): Promise<string[]> {
    type Op = { id: string; name: string | null };
    const base = (cols: string) => pickerQuery(reading.organizationId, 'operation', q, cols);
    if (holds(reading, 'operations:manage')) return (await firstCandidates<Op>('operation', base('id, name'))).map((r) => r.id);
    const viewerId = typeof reading.viewer.id === 'number' ? reading.viewer.id : null;
    if (viewerId === null) return [];
    const level = Math.max(0, Math.floor(Number(reading.viewer.clearanceLevel?.level) || 0));
    const [owned, cleared] = await Promise.all([
        firstCandidates<Op>('operation', base('id, name').eq('owner_id', viewerId)),
        firstCandidates<Op>('operation', applyMarkerGate(base(`id, name, ${unheldMarkerEmbed('operation_limiting_markers')}`)
            .or(`owner_id.is.null,owner_id.neq.${viewerId}`)
            .or(`clearance_level.is.null,clearance_level.lte.${level}`)
            .or(`status.is.null,status.neq.${OperationStatus.Planning}`)
            .or('is_special.is.null,is_special.eq.false'), markerGateOf(false, reading.viewer.limitingMarkers))),
    ]);
    return mergeLegs([owned, cleared], (a, b) => textCmp(a.name, b.name) || textCmp(a.id, b.id));
}

/**
 * A hull, on Fleet's claim visibility in SQL (gateHulls), live only: Fleet's own rule (lib/fleet/condition.ts isArchivedRow:
 * not archived, and not a v15 'Sold' the uplift leaves as a status; Fleet's lists add the same `.neq('status', 'Sold')`), on
 * every leg: the reader's own hulls; and with fleet:view the org's own hulls, and another member's hull at loanable, pledged
 * or visible whose owner is still a member and not a Client role holder. A retired hull is never offered (it still resolves
 * where gateHulls lets it).
 */
async function hullCandidates(reading: Reading, q: string): Promise<string[]> {
    const viewerId = reading.viewer.id;
    if (typeof viewerId !== 'number' || reading.clientRoleId === null) return [];
    type H = { id: number };
    const base = (cols = 'id') => pickerQuery(reading.organizationId, 'hull', q, cols).is('archived_at', null).neq('status', 'Sold');
    const legs: Array<Promise<H[]>> = [firstCandidates<H>('hull', base().eq('org_owned', false).eq('user_id', viewerId))];
    if (holds(reading, 'fleet:view')) {
        legs.push(firstCandidates<H>('hull', base().eq('org_owned', true)));
        legs.push(firstCandidates<H>('hull', base('id, owner:users!user_ships_user_id_fkey!inner(id, role_id, deleted_at)')
            .eq('org_owned', false).neq('user_id', viewerId).in('claim_level', ['loanable', 'pledged', 'visible'])
            .is('owner.deleted_at', null).neq('owner.role_id', reading.clientRoleId)));
    }
    return mergeLegs(await Promise.all(legs), (a, b) => a.id - b.id);
}

/**
 * A request, on the request board's rule in SQL (gateRequests): the board reads every one; anyone else the ones they are the
 * client or the lead of, and the ones they respond to (their own responder rows, matched on the request's number); a Client
 * only the ones they asked for (readsAsResponder).
 */
async function requestCandidates(reading: Reading, q: string): Promise<string[]> {
    type R = { id: string; created_at: string | null };
    const viewerId = typeof reading.viewer.id === 'number' ? reading.viewer.id : null;
    const base = () => pickerQuery(reading.organizationId, 'request', q, 'id, created_at');
    if (canReadRequestBoard({ id: viewerId ?? undefined, roleId: reading.viewer.roleId ?? null, permissions: reading.permissions }, reading.clientRoleId)) return (await firstCandidates<R>('request', base())).map((r) => r.id);
    if (viewerId === null) return [];
    if (!readsAsResponder({ id: viewerId, roleId: reading.viewer.roleId ?? null }, reading.clientRoleId)) {
        return (await firstCandidates<R>('request', base().eq('client_id', viewerId))).map((r) => r.id);
    }
    const [mine, responding] = await Promise.all([
        firstCandidates<R>('request', base().or(`client_id.eq.${viewerId},lead_responder_id.eq.${viewerId}`)),
        rows<{ request_id: string; created_at: string | null }>(ilike(selectFrom('request_responders', 'request_id, created_at').eq('user_id', viewerId), 'request_id', likeOf(q))
            .order('created_at', { ascending: false }).order('request_id', { ascending: true }).limit(PICKER_CANDIDATES), 'the picker candidates'),
    ]);
    return mergeLegs([mine, responding.map((r) => ({ id: r.request_id, created_at: r.created_at }))], (a, b) => textCmp(b.created_at, a.created_at) || textCmp(a.id, b.id));
}

/**
 * A subject, on Intelligence's listing rule in SQL: the Index's own search (intel_index_page, `indexArgs`: a subject listed
 * on a record that is not a decision record, or an advisory, the reader clears; its handle holds the words), its first page.
 */
async function subjectCandidates(reading: Reading, q: string): Promise<string[]> {
    if (!holds(reading, 'intel:view')) return [];
    const reader = intelReaderOf({ ...reading.viewer, permissions: reading.permissions });
    const words = Array.from(q).slice(0, INTEL_SEARCH_MAX).join('').trim();
    if (!words) return [];
    const filters = { q: words, words: null, kind: null, tag: null, advisory: null, decaying: null, source: null, place: null };
    const { data, error } = await callRpc('intel_index_page', indexArgs(reading.organizationId, reader, { filters, limit: PICKER_CANDIDATES, after: null }));
    if (error) throw new Error('Failed to read the picker candidates');
    const found = (data as { rows?: unknown } | null)?.rows;
    if (!Array.isArray(found)) throw new Error('Failed to read the picker candidates');
    return found.slice(0, PICKER_CANDIDATES).map((r) => String((r as { id?: unknown } | null)?.id ?? ''));
}

/** A kind's candidates for the words: ONE read a leg, the kind's read rule in SQL before the cut, so no row the reader may not read takes a place. */
function pickerCandidates(reading: Reading, kind: Exclude<WikiLinkKind, 'page'>, q: string): Promise<string[]> {
    switch (kind) {
        case 'record': return recordCandidates(reading, q);
        case 'subject': return subjectCandidates(reading, q);
        case 'operation': return operationCandidates(reading, q);
        case 'hull': return hullCandidates(reading, q);
        case 'request': return requestCandidates(reading, q);
        default: return plainCandidates(reading, kind, q);
    }
}

/**
 * The record candidates for the words, Intelligence's record legs applied IN SQL before the cut (the reader's own, and
 * those they clear: level, caveats, the blocked sources, decisions only to the board), newest first. A record the reader
 * may not read never takes a place, so the answer is never a wrong empty and says nothing of what they cannot read.
 */
async function recordCandidates(reading: Reading, q: string): Promise<string[]> {
    if (reading.isClient || !holds(reading, 'intel:view')) return [];
    const reader = intelReaderOf({ ...reading.viewer, permissions: reading.permissions });
    const tree = recordsBlockedTree(await readBlockedSources(reading.organizationId));
    const trees = tree ? [tree] : [];
    const found = new Map<string, string>();
    for (const leg of clearedLegs(reader)) {
        let base = selectFrom('intel_reports', legSelect('id, created_at', leg, RECORDS)).eq('organization_id', reading.organizationId);
        if (!reader.board) base = base.neq('record_kind', 'decision');
        const query = narrowToLeg(ilike(base, 'summary', likeOf(q)), leg, RECORDS, reader, trees)
            .order('created_at', { ascending: false }).order('id', { ascending: true }).limit(PICKER_CANDIDATES);
        for (const rec of await rows<{ id: string; created_at: string | null }>(query, 'the picker candidates')) found.set(rec.id, rec.created_at ?? '');
    }
    return [...found]
        .sort(([ia, a], [ib, b]) => (a < b ? 1 : a > b ? -1 : ia < ib ? -1 : ia > ib ? 1 : 0))
        .slice(0, PICKER_CANDIDATES)
        .map(([id]) => id);
}

export interface WikiLinkTarget { id: string; title: string; meta: string | null }
/**
 * The picker's answer: what each kind shows, and `narrow`: every kind read that showed fewer than WIKI_PICKER_PER_KIND. Both
 * are a function of what the reader may read alone (every candidate gated in SQL before the cut), so they say nothing of what
 * they may not read; `narrow` is never a claim that nothing else matches (the picker's words: "Type more of the name to
 * narrow.").
 */
export interface WikiLinkTargets { targets: Partial<Record<WikiLinkKind, WikiLinkTarget[]>>; narrow: WikiLinkKind[] }

/**
 * The picker's other kinds for these words: at most WIKI_PICKER_PER_KIND a kind. A kind the reader may not read at all (its
 * module permission, a Client's kinds: kindOpen) or whose module is off is not read and answers nothing. Every other kind
 * reads its candidates ONCE with its read rule in SQL before the cut (pickerCandidates), so a row the reader may not read
 * never takes a candidate's place: what is shown, and `narrow`, are a function of what they may read alone. The kind's own
 * gate still checks each. `q` is cut to WIKI_PICKER_Q_MAX; empty words answer nothing. A failed read throws.
 */
export async function readWikiLinkTargets(
    organizationId: string,
    viewer: WikiViewerCtx | null | undefined,
    rawQ: string,
    kinds: readonly WikiLinkKind[] = WIKI_PICKER_KINDS,
): Promise<WikiLinkTargets> {
    if (!organizationId) throw new Error('readWikiLinkTargets: organizationId is required');
    const q = Array.from(rawQ.replace(/\s+/g, ' ').trim()).slice(0, WIKI_PICKER_Q_MAX).join('');
    const out: WikiLinkTargets = { targets: {}, narrow: [] };
    if (!q || !viewer) return out;
    const wanted = [...new Set(kinds)].filter((k): k is Exclude<WikiLinkKind, 'page'> => k !== 'page' && isWikiLinkKind(k));
    if (wanted.length === 0) return out;
    const reading = await readingOf(organizationId, viewer);
    // The kind's permission and its module's switch first: a kind the reader may not read is never read at all.
    const on = await Promise.all(wanted.map(async (k) => {
        if (!kindOpen(reading, k)) return false;
        const module = WIKI_LINK_KIND_MODULE[k];
        return module === null || (await isModuleOn(organizationId, module));
    }));
    const live = wanted.filter((_k, n) => on[n]);
    /**
     * Keep what passes the kind's gate (the second check: the candidates were gated in SQL), in the candidates' order, up to
     * WIKI_PICKER_PER_KIND. A candidate the gate refuses is a drift between the two, logged and dropped.
     */
    const keep = async (kind: Exclude<WikiLinkKind, 'page'>, candidates: string[]): Promise<WikiLinkTarget[]> => {
        const shown: WikiLinkTarget[] = [];
        const resolved = await resolveRefs(organizationId, viewer, candidates.map((id) => ({ kind, id })));
        for (const raw of candidates) {
            if (shown.length >= WIKI_PICKER_PER_KIND) break;
            const id = wikiRefIdOf(kind, raw);
            const hit = id === null ? undefined : resolved.get(wikiRefKey(kind, id));
            if (!hit || id === null) {
                log.error('wiki picker tripwire: a candidate gated in SQL failed its kind\'s gate (dropped)', { organizationId, kind });
                continue;
            }
            if (!shown.some((s) => s.id === id)) shown.push({ id, title: hit.title, meta: hit.meta });
        }
        return shown;
    };
    const answers = await Promise.all(live.map(async (kind) => ({ kind, shown: await keep(kind, await pickerCandidates(reading, kind, q)) })));
    for (const a of answers) {
        out.targets[a.kind] = a.shown;
        // What is shown alone decides it (never why the reading stopped: that would count rows the reader may not read).
        if (a.shown.length < WIKI_PICKER_PER_KIND) out.narrow.push(a.kind);
    }
    return out;
}
