// Office grants, live.
//
// The database half of lib/officeGrants.ts. Three things read here, each the same rule:
//
//   1. THE ACTING USER (resolveActingUser). Every request that resolves who is calling (the dispatcher, the subset and
//      boot reads, the public preview, the org upload, the login result) passes the toUser() object through here, and so
//      do the server-internal checks that read a member again by id to authorise them AS themselves (the radio minter,
//      Intelligence's and Alliances' clearance reads, an operation's seatable member). It reads the org's switch
//      UNCACHED (one primary-key read, so a flip is instant on every replica); only when the switch is on and a released
//      list exists, Government's switch, uncached too (offices grant only while Government is on: with it off every
//      gov: write is refused, so nobody could be unseated, and the terms clock skips the org); then, for a member on a
//      role that is not the system Client ROLE ID, their LIVE seats (liveSeatFilter's rule: not ended, term not past,
//      the holder row AND the office in this org, the office not abolished). The office half is permissions_granted ∩
//      released − NEVER_OFFICE_GRANTABLE − retired, less what the role already satisfies through the ladder (the
//      preview's rule), added on top of the role (lib/permissionResolver.ts). A failed read of any of them is role grants
//      only, logged, never a 500. `toUser` stays synchronous and role-only: no roster row is ever resolved here.
//
//   2. WHO HOLDS P (officeHoldersOf / memberOfficeHold), the office half of lib/db/permissionHolders.ts: the members on a
//      live seat of a live office whose effective grants satisfy P, under the same policy, never a Client, never a
//      departed member, never one with no role. Paged past PostgREST's 1,000 rows; `saturated` when a list was cut;
//      `unread` when a read failed (the Client role that cannot be placed included: "could not tell", never "none").
//
//   3. THE POLICY (readOfficeGrantPolicy: a missing row is OFF; readGrantingPolicy: the switch, the list and Government's
//      switch together, whether offices grant RIGHT NOW). A walk that asks it for many members reads it once per org
//      (grantingPolicyMemo), never across requests.
//
// The writer and the admin read live in lib/db/officeGrantPolicy.ts; the user_update fan-out in
// lib/db/government/internal.ts (fanOut*), beside the seat writers it serves.
import { supabase, getSystemRoles, governmentEnabledOf } from './common.js';
import { liveSeatFilter, fanOutEveryone, fanOutGrantChange } from './government/internal.js';
import { resolvePermissions } from '../permissionResolver.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { effectiveOfficeGrants, isNeverOfficeGrantable, roleGrantsOf } from '../officeGrants.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import { grantsSatisfying, type HolderMatch } from '../permissionHolders.js';
import { lapseUserClearance } from './clearanceLapse.js';
import { mayHaveLapsed } from '../clearanceLapse.js';
import { log as baseLog } from '../log.js';
import { startRead } from '../startRead.js';
import type { User } from '../../types.js';

const log = baseLog.child({ module: 'db.officeGrants' });

/** A member holds a handful of seats; more than this is refused rather than trusted (seatAuthority's bound). */
const HELD_SEATS_LIMIT = 100;
/** The offices one holder walk reads. More is saturated. */
const OFFICE_LIMIT = 500;
const PAGE = 1000;
const IN_CHUNK = 100;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isName = (v: unknown): v is string => typeof v === 'string' && v !== '';

// ── The policy ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type OfficeGrantPolicyRead =
    | { ok: true; grantsEnabled: boolean; released: string[]; updatedAt: string | null }
    | { ok: false };

/**
 * The org's office grant policy, read UNCACHED: a flip is seen by the next request on every replica. A missing row
 * is off. A failed read answers `{ ok: false }` and never throws: the caller decides (the resolver treats it as off;
 * a holder walk says it could not tell).
 */
export async function readOfficeGrantPolicy(organizationId: string): Promise<OfficeGrantPolicyRead> {
    if (!organizationId) throw new Error('readOfficeGrantPolicy: organizationId is required');
    try {
        const { data, error } = await supabase.from('office_grant_policy')
            .select('grants_enabled, released, updated_at')
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (error) {
            log.warn('office grant policy read failed', { organizationId, code: error.code });
            return { ok: false };
        }
        if (!data) return { ok: true, grantsEnabled: false, released: [], updatedAt: null };
        const row = data as { grants_enabled?: unknown; released?: unknown; updated_at?: unknown };
        return {
            ok: true,
            grantsEnabled: row.grants_enabled === true,
            released: Array.isArray(row.released) ? row.released.filter(isName) : [],
            updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
        };
    } catch (err) {
        log.warn('office grant policy read threw', { organizationId, err });
        return { ok: false };
    }
}

/**
 * Government's switch (settings.governmentsConfig, governmentEnabledOf's rule: `enabled` exactly true), read UNCACHED
 * (isGovernmentEnabled caches for minutes; a switch-off must stop office grants on the next request). Null when it could
 * not be read. Never throws.
 */
export async function readGovernmentSwitch(organizationId: string): Promise<boolean | null> {
    if (!organizationId) throw new Error('readGovernmentSwitch: organizationId is required');
    try {
        const { data, error } = await supabase.from('settings')
            .select('value')
            .eq('organization_id', organizationId)
            .eq('key', 'governmentsConfig')
            .maybeSingle();
        if (error) {
            log.warn('government switch read failed', { organizationId, code: error.code });
            return null;
        }
        return governmentEnabledOf((data as { value?: unknown } | null)?.value);
    } catch (err) {
        log.warn('government switch read threw', { organizationId, err });
        return null;
    }
}

/** Whether offices grant in this org right now: off, on with its released list, or `{ ok: false }` (could not tell). */
export type GrantingPolicy =
    | { ok: false }
    | { ok: true; on: false }
    | { ok: true; on: true; released: string[] };

/**
 * Offices grant only while the org's switch is on, it released something AND Government is on. Both reads are uncached;
 * Government's is read only once the policy says on (an org that never turned grants on pays one read). A read that
 * fails is `{ ok: false }`. `beside` runs once the policy reads ON, just before Government's read: what the caller needs
 * if offices grant starts with that read instead of after it (while grants are off nothing more is read).
 */
export async function readGrantingPolicy(organizationId: string, beside?: () => void): Promise<GrantingPolicy> {
    if (!organizationId) throw new Error('readGrantingPolicy: organizationId is required');
    const policy = await readOfficeGrantPolicy(organizationId);
    if (!policy.ok) return { ok: false };
    if (!policy.grantsEnabled || policy.released.length === 0) return { ok: true, on: false };
    beside?.();
    const government = await readGovernmentSwitch(organizationId);
    if (government === null) return { ok: false };
    if (!government) return { ok: true, on: false };
    return { ok: true, on: true, released: policy.released };
}

/**
 * One walk's reads of the granting policy, per org: a loop that asks about many members reads it once, not once per
 * member. Made fresh for each walk and dropped with it, never kept across requests (the switch is a kill switch).
 */
export type GrantingPolicyMemo = Map<string, Promise<GrantingPolicy>>;
export const grantingPolicyMemo = (): GrantingPolicyMemo => new Map();

function grantingPolicyOf(organizationId: string, memo?: GrantingPolicyMemo): Promise<GrantingPolicy> {
    if (!memo) return readGrantingPolicy(organizationId);
    let read = memo.get(organizationId);
    if (!read) {
        read = readGrantingPolicy(organizationId);
        memo.set(organizationId, read);
    }
    return read;
}

/**
 * Government's switch moved (lib/db/system.ts updateGovernmentsConfig): under the org's office policy every granting
 * office's grants start or stop with it, so when a live seat's grants moved every member's client re-reads itself, once,
 * by no id (fanOutGrantChange). Nothing when the policy grants nothing either way; a policy that cannot be read tells
 * everyone. Never throws.
 */
export async function tellOfficeGrantsOnGovernmentFlip(organizationId: string, nowOn: boolean): Promise<void> {
    if (!organizationId) return;
    try {
        const policy = await readOfficeGrantPolicy(organizationId);
        if (!policy.ok) {
            fanOutEveryone(organizationId);
            return;
        }
        if (!policy.grantsEnabled || policy.released.length === 0) return;
        const under = (on: boolean) => (named: readonly string[]) => (on ? effectiveOfficeGrants(named, policy.released) : []);
        await fanOutGrantChange(organizationId, under(!nowOn), under(nowOn));
    } catch (err) {
        log.warn('office grants: the Government switch change could not be told', { organizationId, err });
        fanOutEveryone(organizationId);
    }
}

// ── One member's live seats ─────────────────────────────────────────────────────────────────────────────────────────

interface SeatGrantRow {
    position_id: number;
    term_ends_at: string | null;
    position: { organization_id: string; archived_at: string | null; permissions_granted: string[] | null }
        | Array<{ organization_id: string; archived_at: string | null; permissions_granted: string[] | null }>
        | null;
}

/** One live seat: the names its office carries (unfiltered) and when its term ends (null: open-ended). */
export interface LiveOfficeSeat { names: string[]; termEndsAt: string | null }

/**
 * A live seat's columns, as the one-member read and the batched read (readLiveOfficeSeatsFor) both select them: one definition,
 * so the two cannot drift (tests/officeSeatsBatchParity.test.ts).
 */
const SEAT_GRANT_COLS = 'position_id, term_ends_at, position:government_positions!inner(organization_id, archived_at, permissions_granted)';

/** A holder row as a live seat of this org, or null (an office of another org, or abolished): the one rule both reads apply. */
function liveSeatOf(r: SeatGrantRow, organizationId: string): LiveOfficeSeat | null {
    const p = Array.isArray(r.position) ? r.position[0] : r.position;
    if (!p || p.organization_id !== organizationId || p.archived_at != null) return null;
    const names = (Array.isArray(p.permissions_granted) ? p.permissions_granted : []).filter(isName);
    return { names: [...new Set(names)], termEndsAt: typeof r.term_ends_at === 'string' && r.term_ends_at ? r.term_ends_at : null };
}

/**
 * The member's LIVE seats in this org (the holder row and the office both, never an abolished office), each with the
 * names its office carries. Throws when it cannot read them, and past HELD_SEATS_LIMIT (more is not trusted).
 */
export async function readLiveOfficeSeats(organizationId: string, userId: number, nowIso: string = new Date().toISOString()): Promise<LiveOfficeSeat[]> {
    if (!organizationId) throw new Error('readLiveOfficeSeats: organizationId is required');
    if (!isId(userId)) return [];
    const query = supabase.from('government_position_holders')
        .select(SEAT_GRANT_COLS)
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(HELD_SEATS_LIMIT + 1);
    const { data, error } = await liveSeatFilter(query, nowIso);
    if (error) throw new Error('Could not read the member\'s offices.');
    const rows = (data ?? []) as unknown as SeatGrantRow[];
    if (rows.length > HELD_SEATS_LIMIT) throw new Error('Could not read the member\'s offices.');
    const out: LiveOfficeSeat[] = [];
    for (const r of rows) {
        const seat = liveSeatOf(r, organizationId);
        if (seat) out.push(seat);
    }
    return out;
}

/** The names the member's LIVE seats' offices carry (permissions_granted, unfiltered), once each. Throws as readLiveOfficeSeats. */
export async function readLiveOfficeGrantNames(organizationId: string, userId: number, nowIso: string = new Date().toISOString()): Promise<string[]> {
    const out: string[] = [];
    for (const seat of await readLiveOfficeSeats(organizationId, userId, nowIso)) {
        for (const n of seat.names) if (!out.includes(n)) out.push(n);
    }
    return out;
}

/** A walk's reads of members' live seats: what readLiveOfficeSeats answers for one member, rejecting where it throws. */
export type SeatSource = (organizationId: string, userId: number) => Promise<LiveOfficeSeat[]>;

/** The pages one batched seat read reads before it gives up (could not tell): 25,000 seat rows for one chunk of members. */
const SEAT_BATCH_MAX_PAGES = 25;

/**
 * Several members' LIVE seats in this org in one read (the live relay's re-judging, once per chunk of members, never kept): readLiveOfficeSeats' rule from the same definitions
 * (SEAT_GRANT_COLS, liveSeatFilter, liveSeatOf: the holder row and the office in the org, never an abolished office; tests/officeSeatsBatchParity.test.ts), keyset-paged by id
 * past the server's 1,000-row ceiling, the first page asking the count so a chunk whose seats fit is one round trip. Each member's answer is their seats, or null past
 * HELD_SEATS_LIMIT (more is not trusted, as readLiveOfficeSeats refuses it). Throws when it cannot read them all.
 */
export async function readLiveOfficeSeatsFor(organizationId: string, userIds: readonly number[], nowIso: string = new Date().toISOString()): Promise<Map<number, LiveOfficeSeat[] | null>> {
    if (!organizationId) throw new Error('readLiveOfficeSeatsFor: organizationId is required');
    const ids = [...new Set(userIds.filter(isId))];
    const out = new Map<number, LiveOfficeSeat[] | null>(ids.map((id) => [id, []]));
    if (ids.length === 0) return out;
    const counts = new Map<number, number>();
    let lastId = 0;
    let total: number | null = null;
    let seen = 0;
    for (let page = 0; ; page++) {
        if (page >= SEAT_BATCH_MAX_PAGES) throw new Error('Could not read the members\' offices.');
        const query = supabase.from('government_position_holders')
            .select(`id, user_id, ${SEAT_GRANT_COLS}`, page === 0 ? { count: 'exact' } : undefined)
            .in('user_id', ids)
            .eq('organization_id', organizationId)
            .gt('id', lastId)
            .order('id', { ascending: true })
            .limit(PAGE);
        const { data, error, count } = await liveSeatFilter(query, nowIso);
        if (error) throw new Error('Could not read the members\' offices.');
        if (page === 0 && typeof count === 'number') total = count;
        const rows = (data ?? []) as unknown as Array<SeatGrantRow & { id: number; user_id: number }>;
        for (const r of rows) {
            if (typeof r.id === 'number' && r.id > lastId) lastId = r.id;
            const held = out.get(r.user_id);
            if (held === undefined) continue;
            const n = (counts.get(r.user_id) ?? 0) + 1;
            counts.set(r.user_id, n);
            if (n > HELD_SEATS_LIMIT) { out.set(r.user_id, null); continue; }
            if (held === null) continue;
            const seat = liveSeatOf(r, organizationId);
            if (seat) held.push(seat);
        }
        seen += rows.length;
        if (rows.length === 0 || (total !== null && seen >= total)) return out;
    }
}

/**
 * A seat source for one walk over these members (the live relay's re-judging of one org): the first member asked reads their
 * whole chunk (`chunk` ids, in the order given) in one read, made then, fresh, and kept by this source alone, which the walk
 * drops with it. A member outside the walk, or another org, reads alone (readLiveOfficeSeats).
 */
export function batchedSeatSource(organizationId: string, userIds: readonly number[], chunk: number): SeatSource {
    if (!organizationId) throw new Error('batchedSeatSource: organizationId is required');
    const ids = [...new Set(userIds.filter(isId))];
    const chunkOf = new Map<number, number>(ids.map((id, i) => [id, Math.floor(i / chunk)]));
    const reads = new Map<number, Promise<Map<number, LiveOfficeSeat[] | null>>>();
    return async (org, userId) => {
        const c = chunkOf.get(userId);
        if (org !== organizationId || c === undefined) return readLiveOfficeSeats(org, userId);
        let read = reads.get(c);
        if (!read) {
            read = readLiveOfficeSeatsFor(organizationId, ids.slice(c * chunk, (c + 1) * chunk));
            reads.set(c, read);
        }
        const seats = (await read).get(userId);
        if (!seats) throw new Error('Could not read the member\'s offices.');
        return seats;
    };
}

// ── 1. The acting user ──────────────────────────────────────────────────────────────────────────────────────────────

/** The system Client role's id, or null when it cannot be placed (then nobody is granted anything by an office). */
async function clientRoleIdOf(organizationId: string): Promise<number | null> {
    try {
        const id = (await getSystemRoles(organizationId))?.client?.id;
        return isId(id) ? id : null;
    } catch {
        return null;
    }
}

/**
 * The ACTING member, with their live office grants added on top of their role's. Takes the toUser() object the request just
 * read (its `permissions` are its role's grants; a second pass starts again from the role's, roleGrantsOf) and returns a copy
 * whose `permissions` is the resolved set, whose `officePermissions` names what only an office gives them (beyond what the
 * role satisfies, the ladder included; [] when nothing) and whose `officeGrantsUntil` is the earliest term end of a seat that
 * gives one of them (null when none ends). Never throws: a policy, Government, Client role or seat read that fails is role
 * grants only, logged. A member with no role is never granted anything by an office. The tier (`role`) is left as toUser
 * derived it, from the role's grants. `grantingPolicy` shares one policy read across a walk that resolves many members (an
 * ally candidate list); a request's own caller never passes one. `seats` (the live relay's re-judging, batchedSeatSource)
 * reads a chunk of the walk's members' seats in one read, made fresh in that walk; a request's own caller never passes one
 * either.
 *
 * The acting member's clearance is resolved here too, once, as it READS. The users readers already apply it; this holds it
 * for every acting member whatever read them (idempotent: a level below 4 never lapses). A lapse read that throws reads a
 * clearance that may have lapsed as none (fail closed, logged).
 *
 * "Never throws" is right for a request, and a false cut for a re-check, where a grant read that failed would read as
 * the grant gone. Strict, a failed policy, Government switch, Client role, seat, clearance floor or ladder read THROWS,
 * so "could not read" is never "refused".
 */
export async function resolveActingUser<T extends User | null | undefined>(user: T, opts: { grantingPolicy?: GrantingPolicyMemo; strict?: boolean; seats?: SeatSource } = {}): Promise<T> {
    const resolved = await withOfficeGrants(user, opts);
    if (!resolved || typeof resolved !== 'object') return resolved;
    const u = resolved as User;
    try {
        return (await lapseUserClearance(u, Date.now(), { strict: opts.strict })) as unknown as T;
    } catch (err) {
        if (opts.strict) throw err;
        if (!mayHaveLapsed(u.clearanceLevel?.level, u.clearanceReviewedAt, Date.now())) return resolved;
        log.warn('the acting member\'s clearance lapse could not be read: a clearance that may have lapsed reads as none', { organizationId: u.organizationId, userId: u.id, err });
        return { ...u, clearanceLevel: undefined } as unknown as T;
    }
}

/**
 * The office half of resolveActingUser: the member's live office grants on top of their role's. Never throws, unless strict. The
 * Client role decides first, whatever the policy: a member on the system Client ROLE ID resolves to the Client set alone
 * (resolvePermissions' clamp), and a Client role that cannot be placed reads every member as a Client (fail closed, as every
 * Client gate does), so a grant left on a Client role reaches no gate.
 */
async function withOfficeGrants<T extends User | null | undefined>(user: T, opts: { grantingPolicy?: GrantingPolicyMemo; strict?: boolean; seats?: SeatSource }): Promise<T> {
    if (!user || typeof user !== 'object') return user;
    const u = user as User;
    const roleGrants = roleGrantsOf(u);
    const roleOnly = (): T => ({ ...u, permissions: roleGrants, officePermissions: [], officeGrantsUntil: null }) as unknown as T;
    const clientOnly = (): T => ({ ...u, permissions: resolvePermissions({ roleGrants, isClientRole: true }), officePermissions: [], officeGrantsUntil: null }) as unknown as T;
    const organizationId = u.organizationId;
    if (!organizationId || !isId(u.id) || !isId(u.roleId)) return roleOnly();

    // Once the policy reads ON, the member's seats are read with Government's switch, never a Client's (the Client role is
    // cached). Each is judged below in order: the Client role, the policy and Government, then the seats. A walk (a shared
    // policy) reads Government once for all its members, so each member's seats follow it.
    const beside: { seats?: Promise<LiveOfficeSeat[]> } = {};
    const clientRole = startRead(() => clientRoleIdOf(organizationId));
    const policy = opts.grantingPolicy
        ? await grantingPolicyOf(organizationId, opts.grantingPolicy)
        : await readGrantingPolicy(organizationId, () => {
            beside.seats = startRead(async () => {
                const placed = await clientRole;
                return placed === null || placed === u.roleId ? [] : (opts.seats ?? readLiveOfficeSeats)(organizationId, u.id);
            });
        });
    // The Client role, by its id, before the policy: a Client role that cannot be placed is every member a Client.
    const clientRoleId = await clientRole;
    if (clientRoleId === null) {
        if (opts.strict) throw new Error('The Client role could not be placed.');
        log.warn('the Client role could not be placed: the member reads as a Client (the Client set only)', { organizationId, userId: u.id });
        return clientOnly();
    }
    const isClientRole = u.roleId === clientRoleId;
    if (isClientRole) return clientOnly();
    if (!policy.ok) {
        if (opts.strict) throw new Error('The office grant policy could not be read.');
        log.warn('office grants not applied: the policy or the Government switch could not be read (role grants only)', { organizationId, userId: u.id });
        return roleOnly();
    }
    if (!policy.on) return roleOnly();

    let seats: LiveOfficeSeat[];
    try {
        seats = await (beside.seats ?? (opts.seats ?? readLiveOfficeSeats)(organizationId, u.id));
    } catch (err) {
        if (opts.strict) throw err;
        log.warn('office grants not applied: the member\'s seats could not be read (role grants only)', { organizationId, userId: u.id, err });
        return roleOnly();
    }
    const resolved = resolvePermissions({
        roleGrants,
        officeGrants: [...new Set(seats.flatMap((s) => s.names))],
        officeGrantsEnabled: true,
        releasedList: policy.released,
        isClientRole,
    });
    // What the role already satisfies (through the ladder) an office adds nothing to: left out, as the preview leaves it.
    const roleSet = new Set(roleGrants);
    const officePermissions = resolved.filter((p) => !roleSet.has(p) && !permissionSatisfied(roleGrants, p));
    const officeSet = new Set(officePermissions);
    let until: number | null = null;
    for (const s of seats) {
        if (s.termEndsAt === null) continue;
        if (!effectiveOfficeGrants(s.names, policy.released).some((p) => officeSet.has(p))) continue;
        const at = Date.parse(s.termEndsAt);
        if (Number.isFinite(at) && (until === null || at < until)) until = at;
    }
    return {
        ...u,
        permissions: resolved.filter((p) => roleSet.has(p) || officeSet.has(p)),
        officePermissions,
        officeGrantsUntil: until === null ? null : new Date(until).toISOString(),
    } as unknown as T;
}

// ── 2. Who holds P, through an office ───────────────────────────────────────────────────────────────────────────────

/** The names an office could confer that would satisfy `permission` under `match` (the gate's names, minus the never list and the retired). */
export function officeNamesSatisfying(permission: string, match: HolderMatch = 'ladder'): string[] {
    if (typeof permission !== 'string' || permission.trim() === '') return [];
    return grantsSatisfying(permission, match).filter((n) => isName(n) && !isNeverOfficeGrantable(n) && !isRetiredPermission(n));
}

export type OfficeHolders =
    | { state: 'none' }
    | { state: 'unread' }
    | { state: 'ok'; members: Array<{ id: number; roleId: number }>; saturated: boolean };

/** The released names (∩ the satisfying ones) under the granting policy: [] when off, null when it could not be read. */
async function liveNeededNames(organizationId: string, permission: string, match: HolderMatch, memo?: GrantingPolicyMemo): Promise<string[] | null> {
    const names = officeNamesSatisfying(permission, match);
    if (names.length === 0) return [];
    const policy = await grantingPolicyOf(organizationId, memo);
    if (!policy.ok) return null;
    if (!policy.on) return [];
    const released = new Set(effectiveOfficeGrants(policy.released, policy.released));
    return names.filter((n) => released.has(n));
}

/**
 * The office half of "who holds `permission`" (lib/db/permissionHolders.ts unions it with the role half): live members
 * of this org with a role that is not the system Client role, on a LIVE seat of a live office that names a released
 * permission satisfying `permission`, while offices grant. `none` when nothing could (the policy or Government is off,
 * nothing satisfying is released, no office names it); `unread` when a read failed or the Client role cannot be placed;
 * `saturated` when the offices or seats ran past what one walk reads (`seatCap`: one row past it is read to know).
 */
export async function officeHoldersOf(
    organizationId: string,
    permission: string,
    match: HolderMatch,
    seatCap: number,
    memo?: GrantingPolicyMemo,
): Promise<OfficeHolders> {
    if (!organizationId) throw new Error('officeHoldersOf: organizationId is required');
    const needed = await liveNeededNames(organizationId, permission, match, memo);
    if (needed === null) return { state: 'unread' };
    if (needed.length === 0) return { state: 'none' };
    try {
        const { data: offices, error: officesError } = await supabase.from('government_positions')
            .select('id')
            .eq('organization_id', organizationId)
            .is('archived_at', null)
            .overlaps('permissions_granted', needed)
            .order('id', { ascending: true })
            .limit(OFFICE_LIMIT + 1);
        if (officesError) return { state: 'unread' };
        const read = ((offices ?? []) as Array<{ id: number }>).map((o) => o.id).filter(isId);
        let saturated = read.length > OFFICE_LIMIT;
        const officeIds = read.slice(0, OFFICE_LIMIT);
        if (officeIds.length === 0) return { state: 'none' };

        // The live seats, keyset-paged per chunk of offices, at most `seatCap` of them (a seat past it marks the cut).
        const nowIso = new Date().toISOString();
        const holders = new Set<number>();
        let walked = 0;
        outer: for (let i = 0; i < officeIds.length; i += IN_CHUNK) {
            const chunk = officeIds.slice(i, i + IN_CHUNK);
            let cursor = 0;
            for (;;) {
                const { data, error } = await liveSeatFilter(supabase.from('government_position_holders')
                    .select('id, user_id')
                    .eq('organization_id', organizationId)
                    .in('position_id', chunk)
                    .gt('id', cursor)
                    .order('id', { ascending: true })
                    .limit(PAGE), nowIso);
                if (error) return { state: 'unread' };
                const page = (data ?? []) as Array<{ id: number; user_id: number }>;
                if (page.length === 0) break;
                for (const s of page) {
                    if (!isId(s.id) || s.id <= cursor) return { state: 'unread' };
                    cursor = s.id;
                    if (walked >= seatCap) { saturated = true; break outer; }
                    walked++;
                    if (isId(s.user_id)) holders.add(s.user_id);
                }
            }
        }
        if (holders.size === 0) return saturated ? { state: 'ok', members: [], saturated } : { state: 'none' };

        // Live members only, on a role, never on the system Client role (a Client is never granted anything by an office).
        // A Client role that cannot be placed is "could not tell", never "none".
        const clientRoleId = await clientRoleIdOf(organizationId);
        if (clientRoleId === null) {
            log.warn('office holders: the Client role could not be placed', { organizationId });
            return { state: 'unread' };
        }
        const ids = [...holders].sort((a, b) => a - b);
        const members: Array<{ id: number; roleId: number }> = [];
        for (let i = 0; i < ids.length; i += IN_CHUNK) {
            const chunk = ids.slice(i, i + IN_CHUNK);
            const { data, error } = await supabase.from('users')
                .select('id, role_id')
                .eq('organization_id', organizationId)
                .in('id', chunk)
                .is('deleted_at', null)
                .order('id', { ascending: true })
                .limit(IN_CHUNK);
            if (error) return { state: 'unread' };
            for (const m of (data ?? []) as Array<{ id: number; role_id: number | null }>) {
                if (!isId(m.id) || !isId(m.role_id) || m.role_id === clientRoleId) continue;
                members.push({ id: m.id, roleId: m.role_id });
            }
        }
        members.sort((a, b) => a.id - b.id);
        return members.length === 0 && !saturated ? { state: 'none' } : { state: 'ok', members, saturated };
    } catch (err) {
        log.warn('office holders could not be read', { organizationId, err });
        return { state: 'unread' };
    }
}

/**
 * Does ONE member hold `permission` through an office? `held` / `not_held` / `unread` (a read failed, or the Client role
 * cannot be placed). The member's role id comes off the caller's org-scoped member row; a member with no role, or on the
 * system Client role, never holds anything this way. `memo` shares one policy read across a walk's members.
 */
export async function memberOfficeHold(
    organizationId: string,
    userId: number,
    roleId: number | null,
    permission: string,
    match: HolderMatch,
    memo?: GrantingPolicyMemo,
): Promise<'held' | 'not_held' | 'unread'> {
    if (!organizationId) throw new Error('memberOfficeHold: organizationId is required');
    if (!isId(userId) || !isId(roleId)) return 'not_held';
    const needed = await liveNeededNames(organizationId, permission, match, memo);
    if (needed === null) return 'unread';
    if (needed.length === 0) return 'not_held';
    const clientRoleId = await clientRoleIdOf(organizationId);
    if (clientRoleId === null) return 'unread';
    if (roleId === clientRoleId) return 'not_held';
    let names: string[];
    try {
        names = await readLiveOfficeGrantNames(organizationId, userId);
    } catch {
        return 'unread';
    }
    return names.some((n) => needed.includes(n)) ? 'held' : 'not_held';
}
