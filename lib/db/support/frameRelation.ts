// A screen whose class is `{ relation: kind }` (lib/support/screenReach.ts) is the page of ONE record whose relational content
// all follows the reader's relation to that record. AT FILING (claimFrameKey, after the reach), the server records that
// relation for the record the filing names (`frameRecord`, the id alone
//   - an OPERATION (`operation-detail`): this org's, or a joint one another org hosts that this org is an ACCEPTED ally on
//     (ops.ts verifyOperationAccess's allied arm; `host` names the host). Its verdict for the reporter (lib/operations/
//     projection.ts, their clearance and markers as the reach just read them; an ally's with `acceptedAlly`) FULL, else
//     nothing is recorded: an id they could not read is ignored, and a stub (a PIN operation off their roster) draws the
//     Operations board under its code dialog (DashboardApp OperationDetailViewWrapper), which is reporter-only. The tie:
//     `staff` (the owner, or operations:manage in the host org), `deputy` (any RUN grant they hold on it, live or not: one
//     drawn before the operation concluded stays a deputy's view), `roster` (seated on it), or `none` (an ally's is roster
//     or none: staff and grants are the host's alone); whether its order or debrief holds a link token (`links`) and, with
//     links, the targets they resolved for the reporter (`reads`, `kind:id` keys: each link per reader by its own kind's
//     gate, lib/db/wikiLinks.ts resolveRefs; an ally reads every link withheld, so an ally's links are none); and whether
//     the debrief drew its Awards panel (`awards`: concluded, and the reporter holds admin:award:commendation), which
//     never names a holder's own nomination; `orgs`, the orgs its page names to this org (its people's, its allied list's,
//     its logistics' and the host: ./frameOrgs.ts, the set the reader's projection asks) NOT withheld from the reporter
//     (alliances/reads/partners.ts orgsWithheldFrom, Intelligence's readers, the owner leg included), more than
//     FRAME_READS_MAX recording nothing; and `partner`, a partner list open on the page (the browser's, only narrowing).
//   - a UNIT (`unit-detail`): the reporter's access by the page's own rule (lib/db/system.ts resolveUnitAccess: lead, member,
//     overseer, open or outsider; another org's unit is ignored), whether the page drew what it owes (getUnitPage's `may.edit`)
//     and whether its operations reached the reporter by a relation to ANOTHER record (`operations`: they own one of the unit's
//     operations, which the concluded list's owner leg shows whatever its clearance, or sit on the roster of or hold a live RUN
//     grant on one not concluded, which Coming up draws from their own operations store; a unit with more operations than one
//     read takes counts as one).
//   - a WIKI PAGE (`wiki` with a page open): readable by the reporter now (lib/db/wikiGate.ts, clearance and caveats), else
//     nothing; `reads`, the targets the page's links (its link rows and stored link ids) and Linked from's Operations resolved
//     for the reporter (resolveRefs, each kind's own gate). More than FRAME_READS_MAX targets records nothing.
//   - a HULL (`fleet` with a hull's record open): the reporter's sight as the record decides it (lib/db/fleetReads.ts
//     readHullRecord: its ONE 404, else their rung on Fleet's claim ladder, lib/fleet/claim.ts hullAccess: owner, borrower,
//     notes or listed), whether the loan block was drawn in full (the owner, the open issued loan's borrower, fleet:manage)
//     and names a partner org (`partner`), and `ops`, the operations its history and bookings name that the reporter's
//     operation gate showed (lib/db/fleetFilters.ts operationRefsFor). A Private hull records nothing: it is never shown
//     beyond its owner.
//   - an EVENT (`event-detail` with an event open): readable by the reporter now (lib/db/events.ts eventReadableBy, the page's
//     own rule: its unit and the units under it, its author, every member for an org or allies event, operations:manage), else nothing.
//     Everything else its page draws is the same for every reader, the viewer's own answer, or by permission.
//   - a LISTING (`marketplace` with a listing open): reaching this org now (lib/db/marketplace/reads/listing.ts visibleListing,
//     which takes no viewer: ours in any state, another org's while it reaches us), else nothing. Its seller's face and record
//     are by org, what backs it in full by permission, the reader's own offer and Edit their own.
//   - a COURSE's page (`academy` with a course open and no phase; the workspace, a run, an enrolment and a training record
//     name none): readable by the reporter now (lib/db/academy/reads/courseGate.ts courseReadableBy, the course read's own gate:
//     published, or theirs to staff), else nothing. The page draws its body only for a published course (its staff open any
//     other as the workspace), and all of it is the same for every reader but the viewer's own (whether they qualify, their
//     place on it) and their reading's length (the Wiki's rule, clearance and caveats, which the reach carries).
//   All three only from a page that held its value drawn (`reader`), with no link field and no partner list open on screen.
// A read that fails records nothing: the picture still goes, its reporter's alone on that screen.
// THE PAGE AS DRAWN. The relation is read at Send, but the page was drawn earlier (a unit page reads once; an operation's
// detail reads again only on a signal). The browser sends, with the id, the relation the page was drawn with (`frameDrawn`:
// the operation's viewer flags as a tie, whether it drew the Awards panel and a link chip, and the targets it drew live; the
// unit page's access and `may.edit`; a wiki page's live targets). It is used ONLY to narrow: the stronger of it and the
// server's read is recorded and its targets are added to the server's, so a browser value can only make triage stricter. A
// page that says it drew links without naming them, or names them malformed, cannot be told: an operation's `reads` is left
// out (withheld) and a wiki page or a hull records nothing. A link field open on screen (an operation's order or debrief box,
// the Wiki's editor) draws its unsaved links by the titles the picker resolved for the reporter, which no page held, so while
// one is open the browser sends links with no targets named (lib/support/drawnRelation.ts). A wiki page or a hull with no
// value held records nothing: the Wiki's editor and New page at a page's address hold none.
//
// AT TRIAGE (frameRelationRule, the last layer of frames.ts triagerFrameRule): for that same record NOW, in this org:
//   - an operation another org hosts: withheld unless it was joint, this org is still an accepted ally on it, it is still
//     the host's and joint, the tie is an ally's (roster or none), the triager was never nominated on it, and the triager
//     reads it in FULL now as that ally (their live clearance and markers, seated now), with no org of `orgs` withheld from
//     them now (their live clearance and markers). `partner` (either host) needs intel:manage.
//   - an operation of this org: nothing recorded, links without `reads`, or the operation gone: withheld. `awards`, `staff` or
//     `deputy`: withheld from a triager nominated on it, open or closed (lib/db/opAwards.ts: the nominated are told nothing; the
//     debrief's Awards panel, and the Live wall's Nominated mark its staff and deputies draw while it runs). Whatever the tie, the
//     triager must read it in FULL now (projection.ts with their live clearance and markers, seated and granted now): one raised over
//     them, given a caveat or made PIN since is withheld, and so is one drawing an org of `orgs` withheld from them now (a guest's
//     label, the allied list, a logistics line). `none`: shown on that read alone. Otherwise operations:manage shows everything (staff
//     on its own org's operations). `roster` is also shown to its owner, a live deputy, or a member seated on it now. `staff` and
//     `deputy` need operations:manage: the seat panel's sorties count across the operations each reader may open, which no other
//     relation matches. With links, the picture is shown only when every recorded target resolves for the triager now (resolveRefs,
//     each kind's own gate).
//   - a unit: nothing recorded or the unit gone from the org: withheld. `operations` needs operations:manage. An outsider's
//     page (the head, the lead, the count) is shown; any other needs the triager not an outsider now, inside the restriction
//     now when the unit was restricted at filing (a unit opened since is not enough: a member, its lead or units:view_all), and
//     `owes` their own `may.edit` now (admin:config:units, the lead, or unit:manage:own in it).
//   - a wiki page: nothing recorded or the page not readable by the triager now (the Wiki's own rule): withheld; otherwise
//     every recorded target must resolve for the triager now.
//   - an event: shown only when the triager reads it by the page's own rule now; a listing, only while it still reaches this
//     org; a course, only when the triager reads it by the course read's gate now. Never to a Client (by the system Client
//     ROLE ID, a role that cannot be placed counting as one).
//   - a hull: withheld unless the triager may open its record now (a Private hull opens to its owner alone), their sight
//     covers the recorded rung (listed: the hull; notes: its loadout notes; borrower or owner: the notes and the loan block
//     in full, which fleet:manage reads on a hull whose notes it reads; a block in full by fleet:manage is carried by the
//     reach rule), a block drawn in full that named a partner org needs intel:manage (a partner's label follows
//     Intelligence's reader, lib/db/alliances/hullLoans.ts), and their operation gate shows every recorded operation.
// A read that fails is `unknown` ("Couldn't load the picture."), never "only the reporter".
import { supabase, isClientCaller } from '../common.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { operationVerdict, operationViewerFlags, type OperationProjectionSource } from '../../operations/projection.js';
import { RUN_GRANT_LIVE_STATUSES, runGrantedOperationIds } from '../opGrants.js';
import { resolveUnitAccess, type UnitAccessVerdict } from '../system.js';
import { RenderableDenial, SecurityDenial } from '../../errors.js';
import { OperationStatus } from '../../../types.js';
import { relationKindOf, READER_DRAWN_TIE, WIKI_DRAWN_TIE, type FrameRelationKind } from '../../support/screenReach.js';
import { resolveRefs, wikiPageReadable, wikiRefIdOf, wikiRefKey, type WikiLinkRef } from '../wikiLinks.js';
import { wikiPageIdOf, type WikiViewerCtx } from '../wikiGate.js';
import { collectWikiLinks, isWikiLinkKind } from '../../wiki/linkNode.js';
import { borrowerFactsOf, fleetManages, hullFactsOf, operationRefsFor, projectHull, readHull, readOpenLoan, requireClientRoleId, type FleetOpViewer } from '../fleetFilters.js';
import { hullAccess, isHullBorrower } from '../../fleet/claim.js';
import { orgsWithheldFrom } from '../alliances/reads/partners.js';
import { operationOrgsNamed } from './frameOrgs.js';
import type { EventViewer } from '../events.js';
import { visibleListing } from '../marketplace/reads/listing.js';
import { courseReadableBy } from '../academy/reads/courseGate.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'support-frame-relation' });

export const OPERATION_TIES = ['staff', 'deputy', 'roster', 'none'] as const;
export type OperationTie = (typeof OPERATION_TIES)[number];
export const UNIT_TIES = ['lead', 'member', 'overseer', 'open', 'outsider'] as const;
export type UnitTie = (typeof UNIT_TIES)[number];

export interface OperationRelation { kind: 'operation'; id: string; host: string; joint: boolean; tie: OperationTie; links: boolean; awards: boolean; orgs: string[]; partner: boolean; reads?: string[] }
export interface UnitRelation { kind: 'unit'; id: number; restricted: boolean; tie: UnitTie; owes: boolean; operations: boolean }
export interface WikiRelation { kind: 'wiki'; id: string; reads: string[] }
export const HULL_TIES = ['owner', 'borrower', 'notes', 'listed'] as const;
export type HullTie = (typeof HULL_TIES)[number];
export interface HullRelation { kind: 'hull'; id: number; tie: HullTie; full: boolean; partner: boolean; ops: string[] }
export interface EventRelation { kind: 'event'; id: string }
export interface ListingRelation { kind: 'listing'; id: string }
export interface CourseRelation { kind: 'course'; id: string }
/** The relations that are reading one record and nothing more (the page draws nothing else a relation decides). */
type ReaderRelation = EventRelation | ListingRelation | CourseRelation;
export type FrameRelation = OperationRelation | UnitRelation | WikiRelation | HullRelation | ReaderRelation;

/** The reporter as the filing holds them: the dispatcher's id, role and resolved permissions, the reach's clearance and markers. */
export interface RelationReporter { id: number; roleId?: number | null; permissions?: readonly string[]; clearance: number; markers: readonly number[] }

/** Who the triage rule asks for: the dispatcher's id, role and resolved permissions. */
export interface RelationTriager { id: number; roleId?: number | null; permissions?: readonly string[] }

/** The triager's clearance and markers as triagerFrameRule read them live (strict). */
export interface RelationHeld { clearance: number; markers: ReadonlySet<number> }

export type RelationVerdict = 'shown' | 'relation' | 'unknown';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
/** An operation's link token (lib/db/opTextLinks.ts mayHoldLinks); its four texts are the two link sources (OP_TEXT_SOURCES). */
const LINK_TOKEN = '[[';
/** One read of a unit's operations; a unit with more is taken as one its reporter is tied to (fail closed). */
export const UNIT_OPS_SCAN = 500;
/** One read of an operation's markers; more than this is not read whole, so nothing is recorded. */
const OP_MARKERS_SCAN = 200;
const IN_CHUNK = 100;
/** Distinct link targets one filing records at most; a page or an order with more records nothing (its picture the reporter's). */
export const FRAME_READS_MAX = 200;
/**
 * One read of a link source's rows, one short of PostgREST's 1,000-row response so the extra row is seen: a source with more
 * is not read whole, so nothing is recorded (tests/listCapCeiling.test.ts).
 */
const LINK_ROWS_SCAN = 999;

const fail = (what: string, code: string | undefined): never => { throw new Error(`${what} (${code ?? 'error'})`); };

/** How strict each operation tie is at triage (operationAdmits): none the reach alone, roster a few, staff and deputy manage. */
const OPERATION_TIE_RANK: Readonly<Record<OperationTie, number>> = { none: 0, roster: 1, deputy: 2, staff: 2 };

/** A target as `kind:id` names it, in its kind's own shape (wikiRefIdOf), or null. */
function refOfKey(key: unknown): WikiLinkRef | null {
    if (typeof key !== 'string') return null;
    const at = key.indexOf(':');
    const kind = at > 0 ? key.slice(0, at) : '';
    if (!isWikiLinkKind(kind)) return null;
    const id = wikiRefIdOf(kind, key.slice(at + 1));
    return id === null ? null : { kind, id };
}

/** Targets as `kind:id` keys, each once, in their canonical shape; null when any is malformed or there are too many. */
function readsOfKeys(raw: unknown): string[] | null {
    if (!Array.isArray(raw) || raw.length > FRAME_READS_MAX) return null;
    const out = new Set<string>();
    for (const k of raw) {
        const ref = refOfKey(k);
        if (ref === null) return null;
        out.add(wikiRefKey(ref.kind, ref.id));
    }
    return [...out].sort();
}

/**
 * The page as the browser drew it (`frameDrawn`): a tie of this kind's, three flags and the targets it drew live (`reads`:
 * null when absent or malformed); anything else is no value.
 */
interface DrawnRelation<T extends string> { tie: T; owes: boolean; awards: boolean; links: boolean; partner: boolean; restricted: boolean; reads: string[] | null }
function drawnOf<T extends string>(raw: unknown, ties: readonly T[]): DrawnRelation<T> | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const v = raw as Record<string, unknown>;
    if (!(ties as readonly unknown[]).includes(v.tie)) return null;
    return { tie: v.tie as T, owes: v.owes === true, awards: v.awards === true, links: v.links === true, partner: v.partner === true, restricted: v.restricted === true, reads: readsOfKeys(v.reads) };
}

/** A reader as the link gates and the Wiki's rule read them (WikiViewerCtx): id, role, permissions, clearance, markers. */
const readerCtx = (organizationId: string, who: { id: number; roleId?: number | null; permissions?: readonly string[] }, clearance: number, markers: Iterable<number>): WikiViewerCtx => ({
    id: who.id, organizationId, roleId: who.roleId ?? null, permissions: [...(who.permissions ?? [])],
    clearanceLevel: { level: clearance }, limitingMarkers: [...markers].map((id) => ({ id })),
});

/** The live targets of a link source's rows (any row naming a target; a source past one read is null). A failed read throws. */
async function linkRowTargets(organizationId: string, fromKinds: readonly string[], fromId: string): Promise<WikiLinkRef[] | null> {
    const { data, error } = await supabase.from('wiki_page_links').select('id, to_kind, to_id')
        .eq('organization_id', organizationId).in('from_kind', [...fromKinds]).eq('from_id', fromId).not('to_id', 'is', null)
        .order('id', { ascending: true }).limit(LINK_ROWS_SCAN + 1);
    if (error) fail('the link rows read', error.code);
    const rows = (data ?? []) as Array<{ to_kind: string; to_id: string | null }>;
    if (rows.length > LINK_ROWS_SCAN) return null;
    return rows.flatMap((r) => (isWikiLinkKind(r.to_kind) && r.to_id !== null ? [{ kind: r.to_kind, id: r.to_id }] : []));
}

/**
 * The targets of these refs this reader resolves now (resolveRefs, each kind's own gate), as sorted `kind:id` keys, with the
 * page's own drawn targets added; null when there are more than FRAME_READS_MAX. A failed read throws.
 */
async function readsAtFiling(organizationId: string, ctx: WikiViewerCtx, refs: readonly WikiLinkRef[], drawn: readonly string[]): Promise<string[] | null> {
    const keys = new Set<string>();
    for (const r of refs) { const id = wikiRefIdOf(r.kind, r.id); if (id !== null) keys.add(wikiRefKey(r.kind, id)); }
    if (keys.size > FRAME_READS_MAX) return null;
    const live = keys.size === 0 ? new Map<string, unknown>() : await resolveRefs(organizationId, ctx, [...keys].map((k) => refOfKey(k) as WikiLinkRef));
    const out = new Set<string>([...live.keys(), ...drawn]);
    return out.size > FRAME_READS_MAX ? null : [...out].sort();
}

/** Whether this triager resolves every recorded target now (resolveRefs, each kind's own gate). A failed read throws. */
async function readsCovered(organizationId: string, ctx: WikiViewerCtx, reads: readonly string[]): Promise<boolean> {
    if (reads.length === 0) return true;
    const live = await resolveRefs(organizationId, ctx, reads.map((k) => refOfKey(k) as WikiLinkRef));
    return reads.every((k) => live.has(k));
}

const asOpId = (raw: unknown): string | null => (typeof raw === 'string' && UUID_RE.test(raw.trim()) ? raw.trim().toLowerCase() : null);
const asUnitId = (raw: unknown): number | null => {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^[1-9][0-9]{0,15}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    return isId(n) ? n : null;
};

interface OpRow { id: string; organization_id: string; owner_id: number | null; status: string | null; is_special: boolean | null; clearance_level: number | null }

/** The operation in this org now, or null. A failed read throws. */
async function readOperation(organizationId: string, id: string, texts: boolean): Promise<(OpRow & Record<string, unknown>) | null> {
    const cols = 'id, organization_id, owner_id, status, is_special, clearance_level' + (texts ? ', is_joint, description, situation, roe, aar_summary' : '');
    const { data, error } = await supabase.from('operations').select(cols).eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (error) fail('the operation read', error.code);
    return (data as (OpRow & Record<string, unknown>) | null) ?? null;
}

/** Whether this member sits on the roster of any of these operations (each this org's, already read). A failed read throws. */
async function seatedOnAny(operationIds: readonly string[], userId: number): Promise<boolean> {
    for (let i = 0; i < operationIds.length; i += IN_CHUNK) {
        const { data, error } = await supabase.from('operation_participants').select('operation_id')
            .eq('user_id', userId).in('operation_id', operationIds.slice(i, i + IN_CHUNK)).limit(1);
        if (error) fail('the roster read', error.code);
        if (((data ?? []) as unknown[]).length > 0) return true;
    }
    return false;
}

/** Whether this member holds a live RUN grant on any of these operations (their statuses as read). A failed read throws. */
async function liveDeputyOnAny(organizationId: string, ops: ReadonlyArray<{ id: string; status: string | null }>, userId: number): Promise<boolean> {
    const live = ops.filter((o) => RUN_GRANT_LIVE_STATUSES.includes(o.status ?? '')).map((o) => o.id);
    return live.length > 0 && (await runGrantedOperationIds(organizationId, userId, live)).size > 0;
}

/** Whether this member was ever nominated for an award on this operation, open or closed. A failed read throws. */
async function nominatedOn(organizationId: string, operationId: string, userId: number): Promise<boolean> {
    const { data, error } = await supabase.from('operation_award_nominations').select('id')
        .eq('organization_id', organizationId).eq('operation_id', operationId).eq('member_id', userId).limit(1);
    if (error) fail('the nominations read', error.code);
    return ((data ?? []) as unknown[]).length > 0;
}

/** An operation's limiting markers, as the projection reads them; more than one read takes throws (not read whole). */
async function operationMarkers(operationId: string): Promise<Array<{ id: number }>> {
    const marks = await supabase.from('operation_limiting_markers').select('marker_id').eq('operation_id', operationId).limit(OP_MARKERS_SCAN + 1);
    if (marks.error) fail('the operation markers read', marks.error.code);
    const markerRows = (marks.data ?? []) as Array<{ marker_id: number }>;
    if (markerRows.length > OP_MARKERS_SCAN) fail('the operation markers read', 'too many');
    return markerRows.map((m) => ({ id: m.marker_id }));
}

/**
 * This org's operation as one member reads it now (lib/operations/projection.ts, with this clearance and these markers, seated
 * and holding a RUN grant now): whether it reads in FULL, the viewer flags, and whether they hold any RUN grant on it (live
 * or not) or a live one. A failed read throws.
 */
async function ownOperationRead(organizationId: string, op: OpRow, who: { id: number; permissions?: readonly string[] }, clearance: number, markers: Iterable<number>): Promise<{ full: boolean; flags: ReturnType<typeof operationViewerFlags>; granted: boolean; liveRunGrant: boolean }> {
    const src: OperationProjectionSource = {
        id: op.id, status: op.status ?? '', type: 'Other' as OperationProjectionSource['type'], organizationId,
        ownerId: op.owner_id ?? undefined, isSpecial: op.is_special === true, clearanceLevel: op.clearance_level,
        limitingMarkers: await operationMarkers(op.id),
    };
    const viewer = {
        id: who.id, organizationId, permissions: [...(who.permissions ?? [])],
        clearanceLevel: { level: clearance }, limitingMarkers: [...markers].map((m) => ({ id: m })),
    };
    const onRoster = await seatedOnAny([op.id], who.id);
    // Any RUN grant, whatever the status: only a revoke deletes one (opGrants.ts), and an operation that concluded after the
    // page was drawn leaves a deputy's view on screen with the grant no longer live. Live, it is the projection's own deputy.
    const granted = (await runGrantedOperationIds(organizationId, who.id, [op.id])).size > 0;
    const liveRunGrant = granted && RUN_GRANT_LIVE_STATUSES.includes(op.status ?? '');
    const flags = operationViewerFlags(src, viewer, { onRoster, liveRunGrant });
    return { full: operationVerdict(src, viewer, flags) === 'full', flags, granted, liveRunGrant };
}

async function operationAtFiling(organizationId: string, reporter: RelationReporter, raw: unknown, rawDrawn: unknown): Promise<OperationRelation | null> {
    const id = asOpId(raw);
    if (id === null) return null;
    const op = await readOperation(organizationId, id, true);
    // Not this org's: a joint operation another org hosts, recorded only as an accepted ally reads it (or nothing).
    if (!op) return guestOperationAtFiling(organizationId, reporter, id, rawDrawn);
    const { full, flags, granted } = await ownOperationRead(organizationId, op, reporter, reporter.clearance, reporter.markers);
    // Only an operation the reporter reads whole is its own page: one they could not read is not the one they drew, and a
    // stub's address draws the Operations board (reporter-only) under the code dialog. Either way the id is ignored.
    if (!full) return null;
    const read: OperationTie = flags.staff ? 'staff' : flags.deputy || granted ? 'deputy' : flags.onRoster ? 'roster' : 'none';
    const drawn = drawnOf(rawDrawn, OPERATION_TIES);
    const tie = drawn && OPERATION_TIE_RANK[drawn.tie] > OPERATION_TIE_RANK[read] ? drawn.tie : read;
    // A link the page drew counts though it was edited out before Send (the page as drawn, only narrowing).
    const tokens = ['description', 'situation', 'roe', 'aar_summary'].some((f) => typeof op[f] === 'string' && (op[f] as string).includes(LINK_TOKEN));
    const links = tokens || drawn?.links === true;
    // The debrief's Awards panel (DebriefPhase mayAward): the host's concluded operation, to an award holder.
    const awards = (op.status === OperationStatus.Concluded && permissionSatisfied(reporter.permissions as string[] | undefined, 'admin:award:commendation'))
        || drawn?.awards === true;
    const orgs = await orgsDrawnAtFiling(organizationId, organizationId, id, reporter);
    if (orgs === null) return null;
    const rel: OperationRelation = { kind: 'operation', id, host: organizationId, joint: op.is_joint === true, tie, links, awards, orgs, partner: drawn?.partner === true };
    // With links, the targets they resolved for the reporter and the targets the page drew live. A page that drew links
    // without naming them cannot be told: no `reads`, so triage withholds the picture.
    if (links && !(drawn?.links === true && drawn.reads === null)) {
        const refs = tokens ? await linkRowTargets(organizationId, ['op_order', 'debrief'], id) : [];
        const reads = refs === null ? null
            : await readsAtFiling(organizationId, readerCtx(organizationId, reporter, reporter.clearance, reporter.markers), refs, drawn?.reads ?? []);
        if (reads !== null) rel.reads = reads;
    }
    return rel;
}

/**
 * Of the orgs the operation's page names to this org (operationOrgsNamed; its people's, its allied list's, its logistics'; with
 * the host and every org on its allied list read here, strictly), those NOT withheld from the reporter (orgsWithheldFrom,
 * Intelligence's own readers, the owner leg included), sorted; the orgs their picture drew as themselves. Null past
 * FRAME_READS_MAX or one read of the allied list (nothing is recorded). A failed read throws.
 */
async function orgsDrawnAtFiling(organizationId: string, hostOrgId: string, operationId: string, reporter: RelationReporter): Promise<string[] | null> {
    const named = await operationOrgsNamed(organizationId, hostOrgId, operationId);
    const { data, error } = await supabase.from('operation_allied_orgs').select('id, organization_id')
        .eq('operation_id', operationId).order('id', { ascending: true }).limit(LINK_ROWS_SCAN + 1);
    if (error) fail('the allied orgs read', error.code);
    const rows = (data ?? []) as Array<{ organization_id: string | null }>;
    if (rows.length > LINK_ROWS_SCAN) return null;
    for (const r of rows) if (typeof r.organization_id === 'string') named.add(r.organization_id.toLowerCase());
    named.add(hostOrgId.toLowerCase());
    named.delete(organizationId.toLowerCase());
    if (named.size > FRAME_READS_MAX) return null;
    if (named.size === 0) return [];
    const withheld = await orgsWithheldFrom(organizationId, readerCtx(organizationId, reporter, reporter.clearance, reporter.markers), [...named]);
    return [...named].filter((id) => !withheld.has(id)).sort();
}

/**
 * Whether any org the picture drew as itself is withheld from the triager now (their live clearance and markers;
 * intel:manage reads them all). A failed read throws.
 */
async function orgsWithheldAtTriage(organizationId: string, triager: RelationTriager, rel: OperationRelation, held: RelationHeld): Promise<boolean> {
    if (rel.orgs.length === 0) return false;
    return (await orgsWithheldFrom(organizationId, readerCtx(organizationId, triager, held.clearance, held.markers), rel.orgs)).size > 0;
}

/** Whether this org is an ACCEPTED ally on the operation now (ops.ts verifyOperationAccess's allied arm). A failed read throws. */
async function acceptedAllyOn(organizationId: string, operationId: string): Promise<boolean> {
    const { data, error } = await supabase.from('operation_allied_orgs').select('id')
        .eq('operation_id', operationId).eq('organization_id', organizationId).eq('accepted', true).limit(1);
    if (error) fail('the allied orgs read', error.code);
    return ((data ?? []) as unknown[]).length > 0;
}

interface HostedOpRow extends OpRow { is_joint: boolean | null }

/**
 * A joint operation another org hosts, by its id: in its host org when the host is known (triage), else wherever it is (the
 * filing, asked only once acceptedAllyOn holds, as verifyOperationAccess reads it). A failed read throws.
 */
async function readHostedOperation(id: string, hostOrgId: string | null): Promise<HostedOpRow | null> {
    let q = supabase.from('operations').select('id, organization_id, owner_id, status, is_special, clearance_level, is_joint').eq('id', id);
    if (hostOrgId !== null) q = q.eq('organization_id', hostOrgId);
    const { data, error } = await q.maybeSingle();
    if (error) fail('the hosted operation read', error.code);
    return (data as HostedOpRow | null) ?? null;
}

/**
 * An accepted ally's verdict on a joint operation another org hosts (projection.ts with `acceptedAlly`: never staff or a
 * deputy; a draft and a PIN operation in full only to its roster), and whether this member is seated on it. A failed read throws.
 */
async function allyVerdict(organizationId: string, op: HostedOpRow, who: { id: number; permissions?: readonly string[] }, clearance: number, markers: Iterable<number>): Promise<{ full: boolean; onRoster: boolean }> {
    const src: OperationProjectionSource = {
        id: op.id, status: op.status ?? '', type: 'Other' as OperationProjectionSource['type'], organizationId: op.organization_id,
        ownerId: op.owner_id ?? undefined, isSpecial: op.is_special === true, clearanceLevel: op.clearance_level,
        limitingMarkers: await operationMarkers(op.id),
    };
    const viewer = {
        id: who.id, organizationId, permissions: [...(who.permissions ?? [])],
        clearanceLevel: { level: clearance }, limitingMarkers: [...markers].map((m) => ({ id: m })),
    };
    const onRoster = await seatedOnAny([op.id], who.id);
    const flags = operationViewerFlags(src, viewer, { onRoster, liveRunGrant: false, acceptedAlly: true });
    return { full: operationVerdict(src, viewer, flags) === 'full', onRoster };
}

/**
 * AT FILING, a joint operation another org hosts: only when this org is an accepted ally on it and the reporter reads it in
 * full as that ally. The tie is roster or none; links are none (an ally reads every link withheld, opTextLinks.ts
 * projectOperationTexts, so no link draws a target); `awards` as the host's.
 */
async function guestOperationAtFiling(organizationId: string, reporter: RelationReporter, id: string, rawDrawn: unknown): Promise<OperationRelation | null> {
    if (!(await acceptedAllyOn(organizationId, id))) return null;
    const op = await readHostedOperation(id, null);
    if (!op || op.organization_id === organizationId || op.is_joint !== true) return null;
    const seen = await allyVerdict(organizationId, op, reporter, reporter.clearance, reporter.markers);
    if (!seen.full) return null;
    const read: OperationTie = seen.onRoster ? 'roster' : 'none';
    const drawn = drawnOf(rawDrawn, OPERATION_TIES);
    const tie = drawn && OPERATION_TIE_RANK[drawn.tie] > OPERATION_TIE_RANK[read] ? drawn.tie : read;
    const awards = (op.status === OperationStatus.Concluded && permissionSatisfied(reporter.permissions as string[] | undefined, 'admin:award:commendation'))
        || drawn?.awards === true;
    const orgs = await orgsDrawnAtFiling(organizationId, op.organization_id, id, reporter);
    if (orgs === null) return null;
    return { kind: 'operation', id, host: op.organization_id, joint: true, tie, links: false, awards, orgs, partner: drawn?.partner === true };
}

/** The page's own `may.edit` (lib/db/unitPage.ts getUnitPage): what the unit owes is drawn to it, never to an outsider. */
const drawsOwed = (access: UnitAccessVerdict['access'], permissions: readonly string[] | undefined): boolean => access !== 'outsider'
    && (permissionSatisfied(permissions as string[] | undefined, 'admin:config:units') || access === 'lead'
        || (access === 'member' && permissionSatisfied(permissions as string[] | undefined, 'unit:manage:own')));

/** Whether any of the unit's operations reached this member by a relation (the file comment). A failed read throws. */
async function unitOperationsTie(organizationId: string, unitId: number, userId: number): Promise<boolean> {
    const { data, error } = await supabase.from('operations').select('id, owner_id, status')
        .eq('organization_id', organizationId).eq('unit_id', unitId).order('id', { ascending: true }).limit(UNIT_OPS_SCAN + 1);
    if (error) fail("the unit's operations read", error.code);
    const ops = (data ?? []) as Array<{ id: string; owner_id: number | null; status: string | null }>;
    if (ops.length > UNIT_OPS_SCAN) return true;
    if (ops.some((o) => o.owner_id === userId)) return true;
    const open = ops.filter((o) => o.status !== OperationStatus.Concluded);
    if (open.length === 0) return false;
    return (await seatedOnAny(open.map((o) => o.id), userId)) || liveDeputyOnAny(organizationId, open, userId);
}

async function unitAtFiling(organizationId: string, reporter: RelationReporter, raw: unknown, rawDrawn: unknown): Promise<UnitRelation | null> {
    const id = asUnitId(raw);
    if (id === null) return null;
    let verdict: UnitAccessVerdict;
    try {
        verdict = await resolveUnitAccess(id, reporter.id, organizationId, { full: true });
    } catch (e) {
        // Another org's unit, or none: the id is ignored.
        if (e instanceof SecurityDenial) return null;
        throw e;
    }
    // The page as drawn narrows only: a member moved out while its page stayed open drew the unit whole (an outsider's tie is
    // the only one triage shows more widely), a page that drew what the unit owes owes it, and a page drawn while the unit was
    // restricted was drawn inside the restriction though the unit has opened since.
    const drawn = drawnOf(rawDrawn, UNIT_TIES);
    const tie: UnitTie = verdict.access === 'outsider' && drawn && drawn.tie !== 'outsider' ? drawn.tie : verdict.access;
    const owes = drawsOwed(verdict.access, reporter.permissions) || drawn?.owes === true;
    const operations = tie !== 'outsider' && permissionSatisfied(reporter.permissions as string[] | undefined, 'operations:view')
        ? await unitOperationsTie(organizationId, id, reporter.id)
        : false;
    return { kind: 'unit', id, restricted: verdict.restricted || drawn?.restricted === true, tie, owes, operations };
}

/** The operations whose order or debrief links this page (readOperationBacklinks' rows), as targets; null past one read. */
async function operationBacklinkTargets(organizationId: string, pageId: string): Promise<WikiLinkRef[] | null> {
    const { data, error } = await supabase.from('wiki_page_links').select('id, from_id')
        .eq('organization_id', organizationId).in('from_kind', ['op_order', 'debrief']).eq('to_kind', 'page').eq('to_id', pageId)
        .order('id', { ascending: true }).limit(LINK_ROWS_SCAN + 1);
    if (error) fail('the operations linking the page read', error.code);
    const rows = (data ?? []) as Array<{ from_id: string }>;
    if (rows.length > LINK_ROWS_SCAN) return null;
    return rows.map((r) => ({ kind: 'operation' as const, id: r.from_id }));
}

/**
 * AT FILING, a wiki page: readable by the reporter now, and the targets its links (its rows, and the ids its body stores, which
 * a node with no row reads by) and Linked from's Operations resolved for them, with the targets the page drew live.
 */
async function wikiAtFiling(organizationId: string, reporter: RelationReporter, raw: unknown, rawDrawn: unknown): Promise<WikiRelation | null> {
    const id = wikiPageIdOf(raw);
    if (id === null) return null;
    const ctx = readerCtx(organizationId, reporter, reporter.clearance, reporter.markers);
    if (!(await wikiPageReadable(organizationId, ctx, id))) return null;
    // Only a page that held its value is the reader: the editor and New page at the page's address hold none (they draw what
    // no page held, their unsaved links), and one that held it without naming the targets it drew (a link field open on
    // screen) cannot be told. Either way nothing is recorded.
    const drawn = drawnOf(rawDrawn, [WIKI_DRAWN_TIE]);
    if (drawn === null || drawn.reads === null) return null;
    const page = await supabase.from('wiki_pages').select('id, content').eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (page.error) fail('the page read', page.error.code);
    if (!page.data) return null;
    const stored = collectWikiLinks((page.data as { content: unknown }).content).flatMap((a) => (a.id !== undefined ? [{ kind: a.kind, id: a.id }] : []));
    const rows = await linkRowTargets(organizationId, ['page'], id);
    const ops = rows === null ? null : await operationBacklinkTargets(organizationId, id);
    if (rows === null || ops === null) return null;
    const reads = await readsAtFiling(organizationId, ctx, [...rows, ...stored, ...ops], drawn.reads);
    return reads === null ? null : { kind: 'wiki', id, reads };
}

/** How strong each rung is (lib/fleet/claim.ts HullAccess), for the page as drawn: the stronger of it and the server's read. */
const HULL_TIE_RANK: Readonly<Record<HullTie, number>> = { listed: 0, notes: 1, borrower: 2, owner: 3 };

/**
 * Whether a sight shows everything a recorded rung's record drew (readHullRecord): `listed` the hull; `notes` its loadout notes
 * too (any rung but listed); `borrower` and `owner` the notes and the loan block in full (the owner, the borrower, or
 * fleet:manage on a hull they read the notes of). What else an owner's record draws is drawn to every reader who opens it, or
 * by permission (the repair's account, Aboard), or is a control, not content.
 */
const hullSightCovers = (tie: HullTie, sight: { tie: HullTie; full: boolean }): boolean =>
    tie === 'listed' || (sight.tie !== 'listed' && (tie === 'notes' || sight.full));
/** One read of a hull's history events or bookings naming an operation (under the 1,000-row response); a hull with more records nothing. */
const HULL_OPS_SCAN = 999;

const fleetViewerOf = (organizationId: string, who: { id: number; permissions?: readonly string[] }, clearance: number, markers: Iterable<number>): FleetOpViewer => ({
    id: who.id, permissions: [...(who.permissions ?? [])], organizationId,
    clearanceLevel: { level: clearance }, limitingMarkers: [...markers].map((id) => ({ id })),
});

/**
 * What this reader may see of the hull now, as readHullRecord decides it (lib/db/fleetReads.ts): null for its ONE 404 (missing,
 * another org's, Private and not theirs, archived, a departed owner's, not theirs without fleet:view); else their rung on the
 * claim ladder, whether it is a member's Private hull, whether the loan block is theirs in full (the owner, the open issued loan's borrower,
 * fleet:manage) and whether the open loan is a partner org's. A failed read throws ("could not tell", never a guessed rung).
 */
async function hullSight(organizationId: string, id: number, viewer: FleetOpViewer): Promise<{ tie: HullTie; privateHull: boolean; full: boolean; partner: boolean } | null> {
    const row = await readHull(organizationId, id);
    if (!row) return null;
    const manage = fleetManages(viewer);
    const clientRoleId = await requireClientRoleId(organizationId);
    const loan = await readOpenLoan(organizationId, row.id);
    const borrower = await borrowerFactsOf(organizationId, loan, clientRoleId);
    const hull = projectHull(row, viewer, { manage, clientRoleId, allowExcludedForManage: true, borrower });
    if (!hull) return null;
    const facts = { ...hullFactsOf(row), borrower };
    const borrowing = isHullBorrower(facts, viewer);
    if (!hull.mine && !borrowing && !permissionSatisfied(viewer.permissions as string[] | undefined, 'fleet:view')) return null;
    const tie = hullAccess(facts, viewer, manage);
    if (tie === 'none') return null;
    // Private is a member's hull's rung (an org hull has no claim ladder, fleetDiagramReads.ts).
    return { tie, privateHull: !hull.orgOwned && hull.claimLevel === 'private', full: hull.mine || borrowing || manage, partner: loan !== null && loan.borrower_org_id !== null };
}

/** The operations a hull's history (every page, every kind) and bookings (every state) name, as ids; null past one read. */
async function hullOperationIds(organizationId: string, id: number): Promise<string[] | null> {
    const [events, bookings] = await Promise.all([
        supabase.from('fleet_hull_events').select('id, operation_id').eq('organization_id', organizationId).eq('user_ship_id', id)
            .not('operation_id', 'is', null).order('id', { ascending: true }).limit(HULL_OPS_SCAN + 1),
        supabase.from('fleet_bookings').select('id, holder_id').eq('organization_id', organizationId).eq('user_ship_id', id)
            .eq('holder_kind', 'operation').order('id', { ascending: true }).limit(HULL_OPS_SCAN + 1),
    ]);
    if (events.error) fail("the hull's history read", events.error.code);
    if (bookings.error) fail("the hull's bookings read", bookings.error.code);
    const e = (events.data ?? []) as Array<{ operation_id: string | null }>;
    const b = (bookings.data ?? []) as Array<{ holder_id: string | null }>;
    if (e.length > HULL_OPS_SCAN || b.length > HULL_OPS_SCAN) return null;
    return [...new Set([...e.map((r) => r.operation_id), ...b.map((r) => r.holder_id)].flatMap((v) => (typeof v === 'string' && UUID_RE.test(v) ? [v.toLowerCase()] : [])))];
}

/**
 * AT FILING, a hull's record: the reporter's sight now, narrowed by the page as drawn (its rung, a partner's loan, the
 * operations it named), and the operations its history and bookings name that their gate shows.
 */
async function hullAtFiling(organizationId: string, reporter: RelationReporter, raw: unknown, rawDrawn: unknown): Promise<HullRelation | null> {
    const id = asUnitId(raw);
    if (id === null) return null;
    // Only a hull's record that held its value is the page drawn, and one that held it naming none of the operations it drew
    // (or with a link field open on screen) cannot be told: nothing is recorded.
    const drawn = drawnOf(rawDrawn, HULL_TIES);
    if (drawn === null || drawn.reads === null) return null;
    const viewer = fleetViewerOf(organizationId, reporter, reporter.clearance, reporter.markers);
    const sight = await hullSight(organizationId, id, viewer);
    // A hull they cannot open is not the page they drew; a Private hull is never shown beyond its owner.
    if (!sight || sight.privateHull) return null;
    const tie: HullTie = HULL_TIE_RANK[drawn.tie] > HULL_TIE_RANK[sight.tie] ? drawn.tie : sight.tie;
    const ids = await hullOperationIds(organizationId, id);
    if (ids === null) return null;
    const refs = await operationRefsFor(organizationId, ids, viewer);
    const drawnOps = drawn.reads.flatMap((k) => (k.startsWith('operation:') ? [k.slice('operation:'.length)] : []));
    const ops = new Set([...[...refs].flatMap(([oid, r]) => (r.visible ? [oid.toLowerCase()] : [])), ...drawnOps]);
    if (ops.size > FRAME_READS_MAX) return null;
    return {
        kind: 'hull', id, tie, full: sight.full || tie === 'owner' || tie === 'borrower' || drawn.partner, partner: sight.partner || drawn.partner,
        ops: [...ops].sort(),
    };
}

/**
 * Whether the page held its record drawn as its reader: a value with the reader's tie, its targets named (none), and no link
 * field or partner list open on screen (each draws what no page held). Anything else cannot be told: nothing is recorded.
 */
function heldAsReader(rawDrawn: unknown): boolean {
    const drawn = drawnOf(rawDrawn, [READER_DRAWN_TIE]);
    return drawn !== null && drawn.reads !== null && !drawn.links && !drawn.partner;
}

/**
 * The event page's own rule (lib/db/events.ts eventReadableBy), loaded when asked: events.ts reaches lib/db.ts, whose graph
 * reaches this file, so a static import would close a module cycle (as course.ts did: ../academy/reads/courseGate.ts).
 */
async function eventReadable(organizationId: string, viewer: EventViewer, id: string): Promise<boolean> {
    const { eventReadableBy } = await import('../events.js');
    return eventReadableBy(organizationId, viewer, id);
}

/** AT FILING, an event's page: the reporter reads it now (the page's own rule) and the page held it drawn. */
async function eventAtFiling(organizationId: string, reporter: RelationReporter, raw: unknown, rawDrawn: unknown): Promise<EventRelation | null> {
    const id = asOpId(raw);
    if (id === null || !heldAsReader(rawDrawn)) return null;
    return (await eventReadable(organizationId, { id: reporter.id, permissions: reporter.permissions ?? [] }, id)) ? { kind: 'event', id } : null;
}

/** Whether the listing reaches this org now (visibleListing: the ONE 404 is false). A failed read throws. */
async function listingReaches(organizationId: string, id: string): Promise<boolean> {
    try {
        await visibleListing(organizationId, id);
        return true;
    } catch (e) {
        if (e instanceof RenderableDenial && e.clientCode === 'RECORD_GONE') return false;
        throw e;
    }
}

/** AT FILING, a listing's page: the listing reaches this org now and the page held it drawn. */
async function listingAtFiling(organizationId: string, raw: unknown, rawDrawn: unknown): Promise<ListingRelation | null> {
    const id = asOpId(raw);
    if (id === null || !heldAsReader(rawDrawn)) return null;
    return (await listingReaches(organizationId, id)) ? { kind: 'listing', id } : null;
}

/** AT FILING, a course's page: the reporter reads it now (the course read's gate) and the page held it drawn. */
async function courseAtFiling(organizationId: string, reporter: RelationReporter, raw: unknown, rawDrawn: unknown): Promise<CourseRelation | null> {
    const id = asOpId(raw);
    if (id === null || !heldAsReader(rawDrawn)) return null;
    return (await courseReadableBy(organizationId, { userId: reporter.id, permissions: reporter.permissions ?? [] }, id)) ? { kind: 'course', id } : null;
}

/**
 * AT FILING: the reporter's relation to the one record the filing names, for a screen whose class is a relation; null for any
 * other screen, an id that is not this org's or that the reporter could not read whole, or a read that failed. `drawn` is the
 * page as the browser drew it (`frameDrawn`), used only to narrow (the file comment). Never throws.
 */
export async function snapshotRelation(organizationId: string, screen: string | null, reporter: RelationReporter, raw: unknown, drawn?: unknown): Promise<FrameRelation | null> {
    const kind = relationKindOf(screen);
    if (kind === null || raw === undefined || raw === null || raw === '') return null;
    try {
        if (kind === 'operation') return await operationAtFiling(organizationId, reporter, raw, drawn);
        if (kind === 'unit') return await unitAtFiling(organizationId, reporter, raw, drawn);
        if (kind === 'event') return await eventAtFiling(organizationId, reporter, raw, drawn);
        if (kind === 'listing') return await listingAtFiling(organizationId, raw, drawn);
        if (kind === 'course') return await courseAtFiling(organizationId, reporter, raw, drawn);
        return kind === 'wiki' ? await wikiAtFiling(organizationId, reporter, raw, drawn) : await hullAtFiling(organizationId, reporter, raw, drawn);
    } catch (err) {
        log.warn("a picture's relation could not be read; its picture stays the reporter's", { organizationId, kind, err: err });
        return null;
    }
}

/** The relation a report recorded for a screen of this kind, or null when there is none or it does not fit (withheld). */
export function relationOf(reach: unknown, kind: FrameRelationKind): FrameRelation | null {
    if (typeof reach !== 'object' || reach === null || Array.isArray(reach)) return null;
    const r = (reach as Record<string, unknown>).relation;
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return null;
    const v = r as Record<string, unknown>;
    if (v.kind !== kind) return null;
    if (kind === 'operation') {
        if (typeof v.id !== 'string' || !UUID_RE.test(v.id) || typeof v.host !== 'string' || v.host === '') return null;
        if (!(OPERATION_TIES as readonly unknown[]).includes(v.tie) || typeof v.links !== 'boolean' || typeof v.joint !== 'boolean' || typeof v.awards !== 'boolean') return null;
        // The orgs it drew as themselves and whether a partner list was open: a filing without them cannot be told.
        if (typeof v.partner !== 'boolean' || !Array.isArray(v.orgs) || v.orgs.length > FRAME_READS_MAX || !v.orgs.every((o) => typeof o === 'string' && UUID_RE.test(o))) return null;
        const orgs = [...new Set((v.orgs as string[]).map((o) => o.toLowerCase()))].sort();
        const op: OperationRelation = { kind, id: v.id, host: v.host, joint: v.joint, tie: v.tie as OperationTie, links: v.links, awards: v.awards, orgs, partner: v.partner };
        if (v.reads === undefined) return op;
        const reads = readsOfKeys(v.reads);
        return reads === null ? null : { ...op, reads };
    }
    if (kind === 'wiki') {
        if (typeof v.id !== 'string' || wikiPageIdOf(v.id) !== v.id) return null;
        const reads = readsOfKeys(v.reads);
        return reads === null ? null : { kind, id: v.id, reads };
    }
    if (kind === 'event' || kind === 'listing' || kind === 'course') {
        const id = asOpId(v.id);
        return id === null || id !== v.id ? null : { kind, id };
    }
    if (kind === 'hull') {
        if (!isId(v.id) || !(HULL_TIES as readonly unknown[]).includes(v.tie) || typeof v.full !== 'boolean' || typeof v.partner !== 'boolean') return null;
        if (!Array.isArray(v.ops) || v.ops.length > FRAME_READS_MAX || !v.ops.every((o) => typeof o === 'string' && UUID_RE.test(o))) return null;
        return { kind, id: v.id, tie: v.tie as HullTie, full: v.full, partner: v.partner, ops: (v.ops as string[]).map((o) => o.toLowerCase()) };
    }
    if (!isId(v.id) || !(UNIT_TIES as readonly unknown[]).includes(v.tie)) return null;
    if (typeof v.restricted !== 'boolean' || typeof v.owes !== 'boolean' || typeof v.operations !== 'boolean') return null;
    return { kind, id: v.id, restricted: v.restricted, tie: v.tie as UnitTie, owes: v.owes, operations: v.operations };
}

/**
 * Whether the recorded relation alone withholds the picture, with no read: an operation another org hosts that was not joint,
 * or with a tie or links no ally's page draws (an ally is never staff or a deputy, and reads every link withheld); one of this
 * org whose order or debrief held links with no recorded targets. Asked before the triager's live clearance read (frames.ts
 * triagerFrameRule), so that a failed read never says "Couldn't load" over this fact.
 */
export function relationWithheldOnRecord(organizationId: string, rel: FrameRelation): boolean {
    if (rel.kind !== 'operation') return false;
    if (rel.host !== organizationId) return !rel.joint || rel.tie === 'staff' || rel.tie === 'deputy' || rel.links;
    return rel.links && rel.reads === undefined;
}

/** AT TRIAGE, a joint operation another org hosts: as an accepted ally reads it now (the file comment). */
async function guestOperationAdmits(organizationId: string, triager: RelationTriager, rel: OperationRelation, held: RelationHeld): Promise<RelationVerdict> {
    if (!(await acceptedAllyOn(organizationId, rel.id))) return 'relation';
    const op = await readHostedOperation(rel.id, rel.host);
    if (!op || op.is_joint !== true) return 'relation';
    if (rel.awards && (await nominatedOn(rel.host, rel.id, triager.id))) return 'relation';
    if (!(await allyVerdict(organizationId, op, triager, held.clearance, held.markers)).full) return 'relation';
    // The host and every org the ally's page drew as itself, not withheld from them now.
    return (await orgsWithheldAtTriage(organizationId, triager, rel, held)) ? 'relation' : 'shown';
}

async function operationAdmits(organizationId: string, triager: RelationTriager, rel: OperationRelation, held: RelationHeld): Promise<RelationVerdict> {
    if (relationWithheldOnRecord(organizationId, rel)) return 'relation';
    // A partner list open on the page (Administer's invite; only a reader of every org (intel:manage) is shown it.
    if (rel.partner && !permissionSatisfied(triager.permissions as string[] | undefined, 'intel:manage')) return 'relation';
    if (rel.host !== organizationId) return guestOperationAdmits(organizationId, triager, rel, held);
    const op = await readOperation(organizationId, rel.id, false);
    if (!op) return 'relation';
    // The debrief's Awards panel (`awards`), and the Live wall's Nominated mark (CommanderWall's NominateControl, drawn to the
    // host's staff and deputies while it runs, beside the member's own seat): never to a triager nominated on it.
    if ((rel.awards || rel.tie === 'staff' || rel.tie === 'deputy') && (await nominatedOn(organizationId, rel.id, triager.id))) return 'relation';
    // Never wider than the operation's own read for the triager now, whatever the tie: one raised over their clearance, given
    // a caveat they lack or made PIN off their roster since it was filed is withheld.
    const now = await ownOperationRead(organizationId, op, triager, held.clearance, held.markers);
    if (!now.full) return 'relation';
    // Every org its picture drew as itself (its guests', its allied list's, a logistics line's) not withheld from them now.
    if (await orgsWithheldAtTriage(organizationId, triager, rel, held)) return 'relation';
    // The tie: `none` the operation's read alone; staff on every operation of its own org (projection.ts isOperationStaff)
    // shows everything any relation shows; `roster` also its owner, a member seated now or a live deputy.
    const byTie = rel.tie === 'none' || permissionSatisfied(triager.permissions as string[] | undefined, 'operations:manage')
        || (rel.tie === 'roster' && (op.owner_id === triager.id || now.flags.onRoster || now.liveRunGrant));
    if (!byTie) return 'relation';
    // Each link's target by its own kind's gate, for the triager now.
    return !rel.links || (await readsCovered(organizationId, readerCtx(organizationId, triager, held.clearance, held.markers), rel.reads ?? [])) ? 'shown' : 'relation';
}

/** AT TRIAGE, a hull's record: as the triager may see it now (the file comment). */
async function hullAdmits(organizationId: string, triager: RelationTriager, rel: HullRelation, held: RelationHeld): Promise<RelationVerdict> {
    const viewer = fleetViewerOf(organizationId, triager, held.clearance, held.markers);
    // A Private hull opens to its owner alone (the ladder: no sight for anyone else), so it is never shown beyond them. A loan
    // block in full is the owner's, the borrower's (both asked by the cover) or fleet:manage's, which the reach rule carries.
    const sight = await hullSight(organizationId, rel.id, viewer);
    if (!sight || !hullSightCovers(rel.tie, sight)) return 'relation';
    // A partner org's label and flyer follow Intelligence's reader (alliances/hullLoans.ts loanPartnersOf): intel:manage reads them all.
    if (rel.full && rel.partner && !permissionSatisfied(triager.permissions as string[] | undefined, 'intel:manage')) return 'relation';
    if (rel.ops.length === 0) return 'shown';
    const refs = await operationRefsFor(organizationId, rel.ops, viewer);
    return rel.ops.every((o) => refs.get(o)?.visible === true) ? 'shown' : 'relation';
}

/** AT TRIAGE, a wiki page: readable by the triager now (the Wiki's own rule), and every recorded target resolved by them now. */
async function wikiAdmits(organizationId: string, triager: RelationTriager, rel: WikiRelation, held: RelationHeld): Promise<RelationVerdict> {
    const ctx = readerCtx(organizationId, triager, held.clearance, held.markers);
    if (!(await wikiPageReadable(organizationId, ctx, rel.id))) return 'relation';
    return (await readsCovered(organizationId, ctx, rel.reads)) ? 'shown' : 'relation';
}

/**
 * AT TRIAGE, an event, a listing or a course: never to a Client (by role id); the event read by the triager now, the listing
 * still reaching us, the course read by the triager now.
 */
async function readerRecordAdmits(organizationId: string, triager: RelationTriager, rel: ReaderRelation): Promise<RelationVerdict> {
    if (await isClientCaller(organizationId, { roleId: triager.roleId ?? null })) return 'relation';
    const permissions = triager.permissions ?? [];
    const now = rel.kind === 'event' ? await eventReadable(organizationId, { id: triager.id, permissions }, rel.id)
        : rel.kind === 'listing' ? await listingReaches(organizationId, rel.id)
            : await courseReadableBy(organizationId, { userId: triager.id, permissions }, rel.id);
    return now ? 'shown' : 'relation';
}

async function unitAdmits(organizationId: string, triager: RelationTriager, rel: UnitRelation): Promise<RelationVerdict> {
    let now: UnitAccessVerdict;
    try {
        now = await resolveUnitAccess(rel.id, triager.id, organizationId, { full: true });
    } catch (e) {
        if (e instanceof SecurityDenial) return 'relation';
        throw e;
    }
    if (rel.operations && !permissionSatisfied(triager.permissions as string[] | undefined, 'operations:manage')) return 'relation';
    if (rel.tie === 'outsider') return 'shown';
    if (now.access === 'outsider') return 'relation';
    // A page drawn inside a restriction (the unit restricted when it was filed) is shown only to a triager inside one now: a unit
    // opened since does not open what its members' page drew then.
    if (rel.restricted && now.access === 'open') return 'relation';
    if (rel.owes && !drawsOwed(now.access, triager.permissions)) return 'relation';
    return 'shown';
}

/**
 * AT TRIAGE: one triager's relation rule (the file comment). Each record is read once per rule, so a lane judges its rows with
 * one read a record. A report with no relation recorded is withheld without a read; a read that fails is `unknown`.
 */
export function frameRelationRule(organizationId: string, triager: RelationTriager): (kind: FrameRelationKind, reach: unknown, held: RelationHeld) => Promise<RelationVerdict> {
    if (!organizationId) throw new Error('frameRelationRule: organizationId is required');
    const seen = new Map<string, Promise<RelationVerdict>>();
    return async (kind, reach, held) => {
        const rel = relationOf(reach, kind);
        if (rel === null) return 'relation';
        const key = `${rel.kind}:${rel.id}:${JSON.stringify(rel)}`;
        let verdict = seen.get(key);
        if (!verdict) {
            verdict = (async (): Promise<RelationVerdict> => {
                try {
                    if (rel.kind === 'operation') return await operationAdmits(organizationId, triager, rel, held);
                    if (rel.kind === 'unit') return await unitAdmits(organizationId, triager, rel);
                    if (rel.kind === 'event' || rel.kind === 'listing' || rel.kind === 'course') return await readerRecordAdmits(organizationId, triager, rel);
                    return rel.kind === 'wiki' ? await wikiAdmits(organizationId, triager, rel, held) : await hullAdmits(organizationId, triager, rel, held);
                } catch (err) {
                    log.warn("a picture's relation could not be read now: the picture can't be shown", { organizationId, kind, err: err });
                    return 'unknown';
                }
            })();
            seen.set(key, verdict);
        }
        return verdict;
    };
}
