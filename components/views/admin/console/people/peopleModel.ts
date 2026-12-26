/**
 * The People area's rules — what the pages compute from what the viewer already holds. Pure: no React, no context,
 * so the pages and the tests read the same functions.
 *
 * Three rules run through all of it:
 *   - A Client is the system Client ROLE ID (lib/clientTier.ts), never a role name or `role !== 'Client'`. When the
 *     id is not known the split cannot be made, and the pages say they could not load rather than guess.
 *   - A figure is said only when it is known: a count over a window the server cut is labelled as such, and a
 *     count the viewer cannot see at all (requests for a viewer who does not read the board, cautions for one who
 *     reads neither notes nor reports) is absent, never 0.
 *   - No tier, no last-seen, no member reputation.
 */
import {
    ServiceRequestStatus,
    type HydratedServiceRequest, type OrgBan, type OrganizationalUnit, type RoleEditorPermission, type User,
} from '../../../../../types';
import { isClientTier } from '../../../../../lib/clientTier';
import { DEFAULT_REPUTATION, hasReputation, REQUEST_LOCK_FLOOR, reputationBand, type ReputationBand } from '../../../../../lib/reputation';
import { isTerminalStatus } from '../../../../../lib/requestStates';
import { grouped } from '../shell/consoleNav';
import { phraseMatches, type PhraseMatch } from '../../../../shared/ui/surface/typedPhrase';
import { placedClientIdOf, placeSystemRoleSlots } from '../../../../../lib/clientRolePlacement';
import { PERMISSION_SATISFIED_BY } from '../../../../../lib/permissionImplications';

// ───────────────────────────────────────────────── words ─────────────────────────────────────────────────

/** "R. Okonkwo", "R. Okonkwo and T. Aluko", "A, B and C", "A, B and 3 more" (named people, "and {n} more"). */
export function namesSentence(names: readonly string[], more = 0): string {
    const list = [...names];
    if (more > 0) list.push(`${grouped(more)} more`);
    if (list.length === 0) return '';
    if (list.length === 1) return list[0];
    return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

export const plural = (n: number, one: string, many: string): string => `${grouped(n)} ${n === 1 ? one : many}`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A span in the console's short words: "45 minutes", "6 hours", "3 days", "2 months", "1 year". */
export function spanWords(ms: number): string {
    const m = Math.max(0, ms);
    if (m < HOUR) return plural(Math.max(1, Math.round(m / MINUTE)), 'minute', 'minutes');
    if (m < DAY) return plural(Math.round(m / HOUR), 'hour', 'hours');
    if (m < 60 * DAY) return plural(Math.round(m / DAY), 'day', 'days');
    if (m < 365 * DAY) return plural(Math.round(m / (30 * DAY)), 'month', 'months');
    return plural(Math.round(m / (365 * DAY)), 'year', 'years');
}

/** The register's JOINED column: "3d", "9mo", "2y" — the absolute date rides in the cell's title. */
export function shortAge(iso: string | null | undefined, nowMs: number): string {
    const t = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(t)) return '·';
    const ms = Math.max(0, nowMs - t);
    if (ms < DAY) return 'today';
    if (ms < 60 * DAY) return `${Math.floor(ms / DAY)}d`;
    if (ms < 365 * DAY) return `${Math.floor(ms / (30 * DAY))}mo`;
    return `${Math.floor(ms / (365 * DAY))}y`;
}

/** "3 days ago" / "today", for a row's age. */
export function agoWords(iso: string | null | undefined, nowMs: number): string | null {
    const t = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(t)) return null;
    const ms = nowMs - t;
    if (ms < HOUR) return 'just now';
    return `${spanWords(ms)} ago`;
}

// ───────────────────────────────────────────────── members (1d) ─────────────────────────────────────────────────

/**
 * Members and clients, split by the system Client ROLE ID only. Null when the id is not known: nobody can be told.
 * A departed member sits on the Client role but is not a client, so they are in neither list; they are `departed`,
 * which the Members page lists below the roster, marked Departed.
 */
export function splitPeople(allUsers: readonly User[], clientRoleId: number | null | undefined): { members: User[]; clients: User[]; departed: User[] } | null {
    if (typeof clientRoleId !== 'number') return null;
    const kept = allUsers.filter((u) => !(u as User & { deletedAt?: string | null }).deletedAt);
    const live = kept.filter((u) => !u.departedAt);
    return {
        members: live.filter((u) => !isClientTier(u, { clientRoleId })),
        clients: live.filter((u) => isClientTier(u, { clientRoleId })),
        // The departed, newest departure first; the Members page marks them below the roster.
        departed: kept.filter((u) => !!u.departedAt).sort((a, b) => String(b.departedAt).localeCompare(String(a.departedAt)) || a.id - b.id),
    };
}

export type UnitFilter = 'all' | 'none' | number;
export type RankFilter = 'all' | number;
/** A member permission set's id: the Client set is never one, its holders are not on the roster. */
export type SetFilter = 'all' | number;

export interface RosterFilter {
    unit: UnitFilter;
    rank: RankFilter;
    set: SetFilter;
    /** On duty now ("on duty" means availability) — offered only while the board can be read. */
    onDuty: boolean;
    search: string;
}

export const NO_ROSTER_FILTER: RosterFilter = Object.freeze({ unit: 'all', rank: 'all', set: 'all', onDuty: false, search: '' }) as RosterFilter;

export const rosterFiltered = (f: RosterFilter): boolean => f.unit !== 'all' || f.rank !== 'all' || f.set !== 'all' || f.onDuty || f.search.trim() !== '';

/** Name, RSI handle or callsign, case-insensitively. */
export function matchesSearch(u: Pick<User, 'name' | 'rsiHandle' | 'callsign'>, raw: string): boolean {
    const q = raw.trim().toLowerCase();
    if (!q) return true;
    return [u.name, u.rsiHandle, u.callsign].some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
}

export function matchesRoster(u: User, f: RosterFilter, isOnDuty: (id: number) => boolean): boolean {
    if (f.unit === 'none' && u.unit) return false;
    if (typeof f.unit === 'number' && u.unit?.id !== f.unit) return false;
    if (typeof f.rank === 'number' && u.rank?.id !== f.rank) return false;
    if (typeof f.set === 'number' && u.roleId !== f.set) return false;
    if (f.onDuty && !isOnDuty(u.id)) return false;
    return matchesSearch(u, f.search);
}

/** Rank precedence first (the ladder's order, top first), then name. A member with no rank sorts last. */
export function byPrecedence(a: User, b: User): number {
    const ra = a.rank?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    const rb = b.rank?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    return ra !== rb ? ra - rb : a.name.localeCompare(b.name);
}

const byName = (a: User, b: User): number => a.name.localeCompare(b.name);

/** The org's units in tree order — a parent, then its children, each sibling set by its order then its name. */
export function unitTreeOrder(units: readonly OrganizationalUnit[]): Array<{ unit: OrganizationalUnit; depth: number }> {
    const ids = new Set(units.map((u) => u.id));
    const children = new Map<number | null, OrganizationalUnit[]>();
    for (const u of units) {
        const parent = u.parentUnitId != null && ids.has(u.parentUnitId) && u.parentUnitId !== u.id ? u.parentUnitId : null;
        const list = children.get(parent);
        if (list) list.push(u); else children.set(parent, [u]);
    }
    for (const list of children.values()) list.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));
    const out: Array<{ unit: OrganizationalUnit; depth: number }> = [];
    const seen = new Set<number>();
    const walk = (parent: number | null, depth: number) => {
        for (const u of children.get(parent) ?? []) {
            if (seen.has(u.id)) continue; // a cycle in stale data never loops
            seen.add(u.id);
            out.push({ unit: u, depth });
            walk(u.id, depth + 1);
        }
    };
    walk(null, 0);
    // Anything a cycle cut off still shows, at the top level.
    for (const u of units) if (!seen.has(u.id)) out.push({ unit: u, depth: 0 });
    return out;
}

export interface RosterGroup {
    /** `unit-{id}`, or `unassigned`. */
    key: string;
    /** Null for the Unassigned group (it sits in the tree, marked as not a real unit). */
    unit: { id: number; name: string } | null;
    depth: number;
    /** Everyone posted here, filter aside. */
    total: number;
    /** The rows the filter keeps, in precedence order. */
    shown: User[];
}

/**
 * The roster by unit (1d): every unit in tree order with the members posted there, then Unassigned. Under a filter a
 * unit keeps its place only when it has a match. A member whose unit is not in the list (a stale read) keeps a group
 * of their own rather than vanishing.
 */
export function rosterGroups(
    members: readonly User[],
    units: readonly OrganizationalUnit[],
    keep: (u: User) => boolean,
    filtered: boolean,
): RosterGroup[] {
    const byUnit = new Map<number, User[]>();
    const unassigned: User[] = [];
    const strays = new Map<number, string>();
    for (const m of members) {
        const id = m.unit?.id;
        if (typeof id !== 'number') { unassigned.push(m); continue; }
        const list = byUnit.get(id);
        if (list) list.push(m); else byUnit.set(id, [m]);
        if (!units.some((u) => u.id === id)) strays.set(id, m.unit?.name ?? 'Unit');
    }
    const groups: RosterGroup[] = [];
    const push = (key: string, unit: RosterGroup['unit'], depth: number, list: readonly User[]) => {
        const shown = list.filter(keep).sort(byPrecedence);
        if (filtered && shown.length === 0) return;
        if (!filtered && list.length === 0 && unit === null) return;
        groups.push({ key, unit, depth, total: list.length, shown });
    };
    for (const { unit, depth } of unitTreeOrder(units)) push(`unit-${unit.id}`, { id: unit.id, name: unit.name }, depth, byUnit.get(unit.id) ?? []);
    for (const [id, name] of strays) push(`unit-${id}`, { id, name }, 0, byUnit.get(id) ?? []);
    push('unassigned', null, 0, unassigned);
    return groups;
}

/** The flat roster ("By name"): every kept member, by name. */
export const rosterFlat = (members: readonly User[], keep: (u: User) => boolean): User[] => members.filter(keep).sort(byName);

// ───────────────────────────────────────────────── clients (1f) ─────────────────────────────────────────────────

/**
 * What the client register can say about requests: `complete` — the viewer reads the whole board and the window was
 * not cut, so per-client counts are exact; `partial` — the board, but a cut (or unknown) window, so counts are the
 * newest requests only and "never filed" cannot be said; `none` — the viewer does not read the board (their window is
 * their own requests), so no request figure is drawn at all.
 */
export type RequestScope = 'complete' | 'partial' | 'none';

export function requestScopeOf(readsBoard: boolean, meta: { saturated: boolean } | null | undefined): RequestScope {
    if (!readsBoard) return 'none';
    return meta && meta.saturated === false ? 'complete' : 'partial';
}

export interface ClientRequestStats {
    filed: number;
    completed: number;
    refused: number;
    /** Requests that reached a close. */
    closed: number;
    /** Newest first. */
    recent: HydratedServiceRequest[];
}

const EMPTY_STATS: ClientRequestStats = Object.freeze({ filed: 0, completed: 0, refused: 0, closed: 0, recent: [] }) as unknown as ClientRequestStats;

/** Per-client request figures over the requests the viewer holds. */
export function clientRequestStats(requests: readonly HydratedServiceRequest[]): Map<number, ClientRequestStats> {
    const out = new Map<number, ClientRequestStats>();
    for (const r of requests) {
        if (typeof r.clientId !== 'number') continue;
        let s = out.get(r.clientId);
        if (!s) { s = { filed: 0, completed: 0, refused: 0, closed: 0, recent: [] }; out.set(r.clientId, s); }
        s.filed += 1;
        if (r.status === ServiceRequestStatus.Success) s.completed += 1;
        if (r.status === ServiceRequestStatus.Refused) s.refused += 1;
        if (isTerminalStatus(r.status)) s.closed += 1;
        s.recent.push(r);
    }
    for (const s of out.values()) s.recent.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return out;
}

export const statsFor = (stats: ReadonlyMap<number, ClientRequestStats>, id: number): ClientRequestStats => stats.get(id) ?? EMPTY_STATS;

/**
 * The band: NEW until there is history with this org. With a window the server cut, "no history" cannot be told, so
 * the score's band stands rather than a NEW that may be false. Null when no score rode (the viewer is not sent one).
 */
export function clientBand(score: number | undefined, closed: number, scope: RequestScope): ReputationBand | null {
    if (!hasReputation(score)) return null;
    const history = closed > 0 || score !== DEFAULT_REPUTATION || scope !== 'complete';
    return reputationBand(score, history);
}

/** "Poor", "Neutral", "Good", "Trusted", "New" — the band in the register's words. */
export const bandWord = (band: ReputationBand): string => band.charAt(0) + band.slice(1).toLowerCase();

/**
 * What the org's rules do with a client's standing, in words that are true today: the request floor
 * (lib/db/requests.ts MIN_REQUEST_REPUTATION — at 10 or below they cannot send one) and the band dispatch reads
 * beside every request they file (the board's band chip).
 */
export const REQUEST_FLOOR = REQUEST_LOCK_FLOOR;
export function standingSentence(score: number, band: ReputationBand): string {
    if (score <= REQUEST_FLOOR) return `At ${REQUEST_FLOOR} or below, they can't send a new request until it rises.`;
    if (band === 'NEW') return 'Dispatch sees NEW beside what they file until one of their requests closes.';
    return `Dispatch sees ${band} beside every request they file.`;
}

/** Lowest reputation first (the ones most likely to need a decision), a client with no score last, then by name. */
export function byStanding(a: User, b: User): number {
    const ra = hasReputation(a.reputation) ? a.reputation : Number.MAX_SAFE_INTEGER;
    const rb = hasReputation(b.reputation) ? b.reputation : Number.MAX_SAFE_INTEGER;
    return ra !== rb ? ra - rb : a.name.localeCompare(b.name);
}

/** Newest account first (the ones waiting to be placed), an unreadable date last, then by name. */
export function byNewest(a: User, b: User): number {
    const at = (u: User) => Date.parse(u.createdAt ?? '') || 0;
    return at(b) - at(a) || a.name.localeCompare(b.name);
}

/** Seats left under the cap; null when there is no cap or it is not known. */
export function spareSeats(memberCount: number | null | undefined, memberLimit: number | null | undefined): number | null {
    if (typeof memberLimit !== 'number' || memberLimit <= 0 || typeof memberCount !== 'number') return null;
    return Math.max(0, memberLimit - memberCount);
}

// ───────────────────────────────────────────────── permission sets (1h) ─────────────────────────────────────────────────

export interface SetCategory {
    key: string;
    label: string;
    perms: RoleEditorPermission[];
}

/** The catalogue by category, in the catalogue's own order (its ids), each category's first appearance first. */
export function categoriesOf(catalogue: readonly RoleEditorPermission[], filter: string): SetCategory[] {
    const q = filter.trim().toLowerCase();
    const out: SetCategory[] = [];
    const index = new Map<string, SetCategory>();
    for (const p of [...catalogue].sort((a, b) => a.id - b.id)) {
        const label = p.category?.trim() || 'General';
        if (q && ![p.name, p.description ?? '', label].some((v) => v.toLowerCase().includes(q))) continue;
        let cat = index.get(label);
        if (!cat) { cat = { key: label.toLowerCase(), label, perms: [] }; index.set(label, cat); out.push(cat); }
        cat.perms.push(p);
    }
    return out;
}

/** The checkbox's words: the catalogue's own label, else the permission string. */
export const permissionLabel = (p: { name: string; description?: string | null }): string => (p.description?.trim() ? p.description.trim() : p.name);

/**
 * The ticked permission that already gives one the set does not grant itself, through the ladder every gate reads
 * (lib/permissionImplications.ts: Manage Intelligence includes Verify, an Academy manager instructs, and the rest), or null.
 * The card says so, as the rail's "still covers it" does after an untick. One hop (the table is pre-expanded); the first
 * rung held, as the server's rungKeeping (lib/db/rolesEditor.ts) names it.
 */
export function coveringRung(granted: ReadonlySet<string>, permission: string): string | null {
    if (granted.has(permission) || !Object.prototype.hasOwnProperty.call(PERMISSION_SATISFIED_BY, permission)) return null;
    return PERMISSION_SATISFIED_BY[permission].find((rung) => granted.has(rung)) ?? null;
}

export function grantDiff(base: ReadonlySet<string>, draft: ReadonlySet<string>): { added: string[]; removed: string[] } {
    return { added: [...draft].filter((p) => !base.has(p)).sort(), removed: [...base].filter((p) => !draft.has(p)).sort() };
}

/**
 * The org's system Admin and Client sets, found as the server finds them (lib/db/common.ts getSystemRoles): the Client by
 * the seeder's flag (lib/clientRolePlacement.ts, a renamed one by elimination, never id order), the Admin by
 * placeSystemRoleSlots (by name first, the seed order only beside a placed Client, never the Client set). Advice for what
 * the editor OFFERS — the save's escalation guard is the server's and decides.
 */
export function systemSetIds(roles: ReadonlyArray<{ id: number; name: string; is_system?: boolean | null }>): { client: number | null; admin: number | null } {
    const sorted = [...roles].sort((a, b) => a.id - b.id);
    return { client: placedClientIdOf(sorted), admin: placeSystemRoleSlots(sorted).admin?.id ?? null };
}

/**
 * May this editor TICK a permission the set does not hold? Only when their own set holds it exactly (the escalation
 * guard reads role grants exactly, never through the ladder), or they hold the org's system Admin set. A permission
 * the set already holds is theirs to keep or remove.
 */
export function mayGrant(permission: string, held: { onSet: boolean; editorIsAdmin: boolean; editorGrants: ReadonlySet<string> | null }): boolean {
    if (held.onSet) return true;
    if (held.editorIsAdmin) return true;
    return held.editorGrants !== null && held.editorGrants.has(permission);
}

/** A set that deletes old records for good: the triangle on its card (1h's database-tools mark). */
export const IRREVERSIBLE_PERMISSIONS: ReadonlySet<string> = new Set(['admin:data:purge']);

// ───────────────────────────────────────────────── bans (1i) ─────────────────────────────────────────────────

export interface BanLength {
    key: '24h' | '7d' | '30d' | '90d' | 'permanent';
    label: string;
    /** For the button: "for 7 days"; "permanently". */
    phrase: string;
    hours: number | null;
}

/** The five lengths 1i draws (the server takes any expiry; these are the console's choices). */
export const BAN_LENGTHS: readonly BanLength[] = Object.freeze([
    { key: '24h', label: '24 hours', phrase: 'for 24 hours', hours: 24 },
    { key: '7d', label: '7 days', phrase: 'for 7 days', hours: 24 * 7 },
    { key: '30d', label: '30 days', phrase: 'for 30 days', hours: 24 * 30 },
    { key: '90d', label: '90 days', phrase: 'for 90 days', hours: 24 * 90 },
    { key: 'permanent', label: 'Permanent', phrase: 'permanently', hours: null },
]);

export const MAX_BAN_REASON = 1000;

/** A ban in force at `nowMs`: not lifted, and no expiry or one still ahead (the server re-checks every request). */
export function banInForce(b: Pick<OrgBan, 'liftedAt' | 'expiresAt'>, nowMs: number): boolean {
    if (b.liftedAt) return false;
    if (!b.expiresAt) return true;
    const t = Date.parse(b.expiresAt);
    return !Number.isFinite(t) || t > nowMs;
}

/** How long the ban was placed for: one of the lengths it was issued at ("24 hours", "30 days"), else the span; or "permanent". */
export function banLengthWords(b: Pick<OrgBan, 'bannedAt' | 'expiresAt'>): string {
    if (!b.expiresAt) return 'permanent';
    const span = Date.parse(b.expiresAt) - Date.parse(b.bannedAt);
    if (!Number.isFinite(span)) return 'a set time';
    // Placed from the panel, the expiry is the confirm's instant plus the length: within a few minutes of one.
    const issued = BAN_LENGTHS.find((l) => l.hours !== null && Math.abs(span - l.hours * HOUR) <= 5 * MINUTE);
    return issued ? issued.label : spanWords(span);
}

/** What is left: "25 days remaining"; under a day, "expires in 6 hours". Null for a permanent or a spent ban. */
export function banRemainingWords(b: Pick<OrgBan, 'expiresAt'>, nowMs: number): { words: string; soon: boolean } | null {
    if (!b.expiresAt) return null;
    const left = Date.parse(b.expiresAt) - nowMs;
    if (!Number.isFinite(left) || left <= 0) return null;
    if (left < DAY) return { words: `expires in ${spanWords(left)}`, soon: true };
    return { words: `${spanWords(left)} remaining`, soon: false };
}

/**
 * The word typed to confirm a ban (1i "TYPE THE HANDLE TO CONFIRM"): the person's RSI handle, else their name. Matched
 * ignoring case and the space around it — the point is that the officer looked at who they are banning.
 */
export const confirmWordOf = (target: Pick<User, 'name' | 'rsiHandle'>): string => (target.rsiHandle?.trim() ? target.rsiHandle.trim() : target.name.trim());
export const CONFIRM_MATCH: PhraseMatch = 'caseless';
/** The kit's typed-phrase rule, the one the ban panel's field arms on. */
export const typedMatches = (typed: string, word: string): boolean => phraseMatches(typed, word, CONFIRM_MATCH);

/** The person's first word, for "shown to Tam" (a handle stays whole). */
export const firstWord = (name: string): string => name.trim().split(/\s+/)[0] || name;

/**
 * 1f's seat line in the bulk bar, true whatever the selection: "uses 2 of your 88 spare seats" only while it fits.
 * Past the spare seats the server promotes as many as fit and leaves the rest clients.
 */
export function seatWords(count: number, spare: number): string {
    if (spare === 0) return 'No spare seats. Free one before promoting';
    if (count <= spare) return `Promoting uses ${grouped(count)} of your ${grouped(spare)} spare ${spare === 1 ? 'seat' : 'seats'}`;
    return `Promoting needs ${grouped(count)} seats. You have ${grouped(spare)} spare`;
}

/** What promoting does, said before the click. */
export function promoteConsequence(client: Pick<User, 'name'>, spare: number | null): string {
    const seat = spare === null
        ? 'They take a member seat.'
        : spare === 0
            ? 'You have no spare seats, so it is refused until one frees up.'
            : `They take one of your ${grouped(spare)} spare seats.`;
    return `${client.name} moves to the Member permission set and gets a service record. ${seat} Their requests stay attached.`;
}

/** "after save" / "was yes" / "never" / "kept" — the test's one word beside each answer (1h). */
export function testWords(before: boolean, after: boolean): string {
    if (after && !before) return 'after save';
    if (!after && before) return 'was yes';
    return after ? 'kept' : 'never';
}

/**
 * The test's word when the permission set says no after the save but an office still gives it: the member keeps it ("an office
 * keeps it"), or has it only from an office ("from an office"); and when the set newly gives what an office already gives
 * ("already from an office": nothing is gained, never "after save").
 */
export function officeTestWords(before: boolean, after = false): string {
    // The set gives what an office already gives: nothing is gained, so never "after save" (sweep, gov-readings).
    if (after) return 'already from an office';
    return before ? 'an office keeps it' : 'from an office';
}

/** "Granted by office Quartermaster-General until 12 Mar 2027": each office that gives the permission now, and until when. */
export function officeGrantWords(offices: ReadonlyArray<{ name: string; until: string | null }>, day: (iso: string) => string): string {
    const parts = offices.map((o) => `office ${o.name}${o.until ? ` until ${day(o.until)}` : ''}`);
    const list = parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
    return `Granted by ${list}`;
}

/**
 * 1h's list order: the system Admin set first, then the org's own sets, then the other built-in ones — each group by
 * how much its sets can do, most first — and the locked Client set last (the one set nobody edits). Ties by name.
 */
export function setsInOrder<T extends { id: number; name: string; grantCount: number; lock: 'client' | null; isSystem: boolean }>(sets: readonly T[], adminId: number | null): T[] {
    const rank = (s: T) => (s.lock === 'client' ? 3 : s.id === adminId ? 0 : s.isSystem ? 2 : 1);
    return [...sets].sort((a, b) => rank(a) - rank(b) || b.grantCount - a.grantCount || a.name.localeCompare(b.name));
}
