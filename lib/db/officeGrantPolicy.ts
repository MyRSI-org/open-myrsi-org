// The org's office grant policy: its read, its preview and its one writer.
//
//   office_grant_policy_read     (subset `office_grant_policy`)        → { grantsEnabled, released, baseVersion }
//   previewOfficeGrantPolicy     (`admin:preview_office_grant_policy`) → for a PROPOSED switch and list, who would hold
//                                                                         which permissions through which office, beyond
//                                                                         their role (named people), and who would lose one
//   updateOfficeGrantPolicy      (`admin:update_office_grant_policy`)  → the one write: validated, compare-and-set on
//                                                                         baseVersion (409 STALE_PREVIEW), one audit line,
//                                                                         the user_update fan-out
//
// Every action and the subset sit on admin:config:roles and are refused to a Client by the system Client ROLE ID
// (api/services.ts CLIENT_DENIED_ACTIONS, api/query.ts SUBSET_DENIED_TO_CLIENTS). The released list is checked against the
// permission catalogue and 006 / 019 / 022's CHECKs (lib/officeGrants.ts officePolicyProblems): known names only, never on
// NEVER_OFFICE_GRANTABLE, never retired, at most 64, each once, refused in words and never trimmed. The table is
// server-only and never exported (an imported org lands with grants off).
//
// The roles editor's delegation rule holds here too: a name a save turns ON for offices must be one the editor's ROLE
// holds exactly, unless they hold the org's system Admin role (by id); taking names away is open. Offices grant only
// while Government is on (lib/db/officeGrants.ts readGrantingPolicy), so the read and the preview say whether it is, and
// the preview names what would change NOW.
import { supabase, handleSupabaseError } from './common.js';
import { RenderableDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import {
    effectiveOfficeGrants,
    isNeverOfficeGrantable,
    officePolicyProblems,
    officePolicyVersion,
    parseOfficePolicyVersion,
    OFFICE_POLICY_RELEASED_MAX,
} from '../officeGrants.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import { fanOutGrantChange } from './government/internal.js';
import { readGovernmentSwitch } from './officeGrants.js';
import { namesActorRoleLacks, type DelegationActor } from './officeDelegation.js';
import {
    grantsThrough,
    readNamingOffices,
    readPreviewMembers,
    readPreviewRoleGrants,
    readPreviewSeats,
    type OfficeGrantThrough,
    type PreviewOffice,
} from './officeGrantPreview.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.officeGrantPolicy' });

/** What the console reads: the switch, the released list and the version a write must send back. */
export interface OfficeGrantPolicyView {
    grantsEnabled: boolean;
    released: string[];
    baseVersion: string;
    /** Whether Government is on: offices grant nothing while it is off, whatever the switch says. */
    governmentOn: boolean;
}

export type { OfficeGrantThrough } from './officeGrantPreview.js';

/** One member the proposal touches: what offices would add on top of their role, and what it takes away. */
export interface OfficeGrantPreviewMember {
    userId: number;
    name: string;
    /** Every permission they would hold through an office under the proposal, beyond their role. `isNew` = not held so now. */
    gains: Array<OfficeGrantThrough & { isNew: boolean }>;
    /** Every permission they hold through an office now that the proposal would take away. */
    loses: OfficeGrantThrough[];
}

export interface OfficeGrantPreview {
    grantsEnabled: boolean;
    released: string[];
    /** The policy this preview was read against: send it back with the write. */
    baseVersion: string;
    /** Whether Government is on. While it is off offices grant nothing, now or under the proposal: `members` is empty. */
    governmentOn: boolean;
    members: OfficeGrantPreviewMember[];
    /** A list was cut (more offices, seats or roles than one preview reads): some members may be missing. */
    saturated: boolean;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The most offices and seats one preview reads (lib/db/officeGrantPreview.ts; re-exported for the tests that pin the cut). */
export { PREVIEW_OFFICE_CAP, PREVIEW_SEAT_CAP } from './officeGrantPreview.js';

const STALE_WORDS = 'The office policy changed while you were editing. Reload and try again.';

// ── The read ────────────────────────────────────────────────────────────────────────────────────────────────────────

interface PolicyRow { grants_enabled: boolean; released: string[]; updated_at: string }

/** The stored row, strictly: a failed read throws (never "off" for "could not tell" on an admin read). */
async function readPolicyRow(organizationId: string): Promise<PolicyRow | null> {
    const { data, error } = await supabase.from('office_grant_policy')
        .select('grants_enabled, released, updated_at')
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the office policy.' });
    if (!data) return null;
    const row = data as { grants_enabled?: unknown; released?: unknown; updated_at?: unknown };
    return {
        grants_enabled: row.grants_enabled === true,
        released: Array.isArray(row.released) ? row.released.filter((n): n is string => typeof n === 'string') : [],
        updated_at: typeof row.updated_at === 'string' ? row.updated_at : '',
    };
}

const viewOf = (row: PolicyRow | null, governmentOn: boolean): OfficeGrantPolicyView => ({
    grantsEnabled: row?.grants_enabled === true,
    released: row ? [...row.released] : [],
    baseVersion: officePolicyVersion(row?.updated_at ?? null),
    governmentOn,
});

/** Government's switch, strictly (an admin read): a read that fails throws, never "off" for "could not tell". */
async function readGovernmentStrict(organizationId: string): Promise<boolean> {
    const on = await readGovernmentSwitch(organizationId);
    if (on === null) throw new Error('Could not read whether Government is on.');
    return on;
}

/** The subset `office_grant_policy` (admin:config:roles, Client-denied): a missing row is off. Throws on a failed read. */
export async function getOfficeGrantPolicy(organizationId: string): Promise<OfficeGrantPolicyView> {
    if (!organizationId) throw new Error('getOfficeGrantPolicy: organizationId is required');
    const row = await readPolicyRow(organizationId);
    return viewOf(row, await readGovernmentStrict(organizationId));
}

// ── Validation (writer and preview alike) ───────────────────────────────────────────────────────────────────────────

function policyRefusal(words: string, organizationId: string, actorUserId: number | null, reason: string, httpStatus = 400): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: 'authz.office_grant_policy.refused',
        outcome: 'refused',
        clientCode: 'POLICY_REFUSED',
        httpStatus,
        fields: { organizationId, actorUserId, reason },
    });
}

/** "A", "A or B", "A, B or C". */
const listWords = (words: readonly string[]): string =>
    words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;

/** The catalogue label of each name (permissions.description), the name where there is none or the read failed. */
async function labelsOf(names: readonly string[]): Promise<string[]> {
    const wanted = names.slice(0, OFFICE_POLICY_RELEASED_MAX);
    const labels = new Map<string, string>();
    const { data, error } = await supabase.from('permissions')
        .select('name, description')
        .in('name', wanted)
        .order('name', { ascending: true })
        .limit(OFFICE_POLICY_RELEASED_MAX);
    if (error) log.warn('permission labels unavailable; naming the permissions instead', { pgCode: error.code });
    for (const r of (data ?? []) as Array<{ name: string; description: string | null }>) {
        const label = typeof r.description === 'string' ? r.description.trim() : '';
        if (label) labels.set(r.name, label);
    }
    return wanted.map((n) => labels.get(n) ?? n);
}

/**
 * The released list as asked, or a refusal in words (400): every name a real permission, none never-grantable or retired,
 * at most 64, each once. Nothing is trimmed: one bad name refuses the whole list.
 */
async function validReleased(organizationId: string, actorUserId: number | null, released: unknown): Promise<string[]> {
    const problems = officePolicyProblems(released);
    if (problems.length > 0) {
        const list = Array.isArray(released) ? released.filter((n): n is string => typeof n === 'string') : [];
        const never = [...new Set(list.filter((n) => isNeverOfficeGrantable(n)))];
        const retired = [...new Set(list.filter((n) => isRetiredPermission(n)))];
        if (never.length > 0) {
            throw policyRefusal(`An office can never grant ${listWords(await labelsOf(never))}.`, organizationId, actorUserId, 'never_grantable');
        }
        if (retired.length > 0) {
            throw policyRefusal(`${listWords(retired)} ${retired.length === 1 ? 'is' : 'are'} no longer used.`, organizationId, actorUserId, 'retired');
        }
        if (Array.isArray(released) && released.length > OFFICE_POLICY_RELEASED_MAX) {
            throw policyRefusal(`Release at most ${OFFICE_POLICY_RELEASED_MAX} permissions.`, organizationId, actorUserId, 'too_many');
        }
        throw policyRefusal('Those are not valid permissions.', organizationId, actorUserId, 'invalid');
    }
    const list = (released as string[]).slice();
    if (list.length === 0) return [];
    const { data, error } = await supabase.from('permissions')
        .select('name')
        .in('name', list)
        .order('name', { ascending: true })
        .limit(OFFICE_POLICY_RELEASED_MAX);
    handleSupabaseError({ error, message: 'Could not check the permissions.' });
    const known = new Set(((data ?? []) as Array<{ name: string }>).map((r) => r.name));
    const unknown = list.filter((n) => !known.has(n));
    if (unknown.length > 0) {
        throw policyRefusal(`Unknown permission${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}.`, organizationId, actorUserId, 'unknown');
    }
    return list;
}

function validEnabled(organizationId: string, actorUserId: number | null, grantsEnabled: unknown): boolean {
    if (typeof grantsEnabled !== 'boolean') throw policyRefusal('Say whether offices grant permissions.', organizationId, actorUserId, 'invalid');
    return grantsEnabled;
}

const actorIdOf = (actor: { id?: number } | undefined): number | null => (isId(actor?.id) ? actor.id : null);

/** The policy's actor: the dispatcher's user (its id and its ROLE id; nothing else is read off it). */
type PolicyActor = DelegationActor;

/**
 * The roles editor's delegation rule, one step removed (checkRoleEscalation's not_held half): every name a save would
 * TURN ON for offices (released while the switch is on, where before it was not) must be one the actor's ROLE holds
 * exactly, unless the actor holds the org's system Admin role, by id. Taking names away, or turning the switch off, is
 * open to every admin:config:roles holder. Refused in words (403), nothing written; a read that fails refuses too.
 */
async function assertActorMayRelease(
    organizationId: string,
    actor: PolicyActor | undefined,
    before: PolicyRow | null,
    after: { grantsEnabled: boolean; released: readonly string[] },
): Promise<void> {
    const wasOn = new Set(before?.grants_enabled ? before.released : []);
    const turnedOn = after.grantsEnabled ? after.released.filter((n) => !wasOn.has(n)) : [];
    if (turnedOn.length === 0) return;
    const notHeld = await namesActorRoleLacks(organizationId, actor, turnedOn);
    if (notHeld.length === 0) return;
    const shown = notHeld.slice(0, 5);
    const more = notHeld.length - shown.length;
    throw policyRefusal(
        `You can't let offices give a permission your role doesn't have: ${(await labelsOf(shown)).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
        organizationId,
        actorIdOf(actor),
        'not_held',
        403,
    );
}

// ── The preview ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * For a PROPOSED switch and released list: every live member (never a Client, never departed) on a live seat of a live
 * office, with what offices would give them beyond their role (each permission with the offices it comes through, marked
 * when it is new), and what the proposal would take away from what offices give them now. Named by display name only.
 * Validated exactly as the write is. `saturated` when a list was cut. Throws on a failed read (never a confident empty).
 * The reads and the rule are lib/db/officeGrantPreview.ts's, shared with one office's preview (gov:preview_office_grants).
 */
export async function previewOfficeGrantPolicy(input: {
    organizationId: string;
    grantsEnabled: unknown;
    released: unknown;
    actor?: PolicyActor;
}): Promise<OfficeGrantPreview> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('previewOfficeGrantPolicy: organizationId is required');
    const actorUserId = actorIdOf(input.actor);
    const grantsEnabled = validEnabled(organizationId, actorUserId, input.grantsEnabled);
    const released = await validReleased(organizationId, actorUserId, input.released);
    const current = await readPolicyRow(organizationId);
    // The save this previews would be refused the same way: said here first.
    await assertActorMayRelease(organizationId, input.actor, current, { grantsEnabled, released });
    // Offices grant only while Government is on: with it off nothing changes now, under either policy.
    const governmentOn = await readGovernmentStrict(organizationId);

    // The live offices that name anything (the rest give nobody anything, under either policy).
    const read = await readNamingOffices(organizationId);
    let saturated = read.saturated;
    const nowOf = (o: PreviewOffice): string[] => (governmentOn && current?.grants_enabled ? effectiveOfficeGrants(o.permissions_granted, current.released) : []);
    const thenOf = (o: PreviewOffice): string[] => (governmentOn && grantsEnabled ? effectiveOfficeGrants(o.permissions_granted, released) : []);
    const relevant = read.offices.filter((o) => nowOf(o).length > 0 || thenOf(o).length > 0);
    const base: OfficeGrantPreview = {
        grantsEnabled,
        released,
        baseVersion: officePolicyVersion(current?.updated_at ?? null),
        governmentOn,
        members: [],
        saturated,
    };
    if (relevant.length === 0) return base;
    const officeById = new Map(relevant.map((o) => [o.id, o]));

    // Their live seats.
    const seats = await readPreviewSeats(organizationId, relevant.map((o) => o.id));
    saturated = saturated || seats.saturated;
    if (seats.seatsOf.size === 0) return { ...base, saturated };

    // Live members only, never a Client (an office never grants to one; a Client role that cannot be placed names nobody).
    const people = await readPreviewMembers(organizationId, [...seats.seatsOf.keys()]);
    if (people.clientUnplaced) {
        log.warn('office policy preview: the Client role could not be placed; nobody is named', { organizationId });
        return { ...base, saturated: true };
    }

    // Their roles' grants (each role read once, in this org).
    const roles = await readPreviewRoleGrants(organizationId, people.members.map((m) => m.roleId));
    saturated = saturated || roles.saturated;

    const named: OfficeGrantPreviewMember[] = [];
    for (const m of people.members) {
        const roleGrants = roles.grantsOfRole.get(m.roleId);
        if (!roleGrants) continue;
        const held = seats.seatsOf.get(m.id) ?? [];
        const now = grantsThrough(roleGrants, held, officeById, nowOf);
        const then = grantsThrough(roleGrants, held, officeById, thenOf);
        const gains = [...then.values()].map((g) => ({ ...g, isNew: !now.has(g.permission) }));
        const loses = [...now.values()].filter((g) => !then.has(g.permission));
        if (gains.length === 0 && loses.length === 0) continue;
        named.push({ userId: m.id, name: m.name, gains, loses });
    }
    return { ...base, members: named, saturated };
}

// ── The write ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The instant the write records: now, or one millisecond past the base when the clock has not moved past it. */
function nextUpdatedAt(baseUpdatedAt: string | null): string {
    const now = Date.now();
    const base = baseUpdatedAt ? Date.parse(baseUpdatedAt) : NaN;
    return new Date(Number.isFinite(base) && base >= now ? base + 1 : now).toISOString();
}

/**
 * admin:update_office_grant_policy { grantsEnabled, released, baseVersion } (admin:config:roles, Client-denied). Validated
 * as the preview is (400 in words), then written only against the version the editor read (409 STALE_PREVIEW otherwise,
 * nothing written). A name it turns on for offices must be one the actor's ROLE holds (assertActorMayRelease, 403). One
 * audit line (the org, the actor, the permission names). When a live seat's grants moved, every member's client re-reads
 * itself, once and by no id (fanOutGrantChange). Returns the stored policy and its new version.
 */
export async function updateOfficeGrantPolicy(input: {
    organizationId: string;
    grantsEnabled: unknown;
    released: unknown;
    baseVersion: unknown;
    actor?: PolicyActor;
}): Promise<OfficeGrantPolicyView> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('updateOfficeGrantPolicy: organizationId is required');
    const actorUserId = actorIdOf(input.actor);
    if (actorUserId === null) throw policyRefusal('Unauthorized.', organizationId, null, 'no_actor', 403);
    const grantsEnabled = validEnabled(organizationId, actorUserId, input.grantsEnabled);
    const released = await validReleased(organizationId, actorUserId, input.released);
    const base = parseOfficePolicyVersion(input.baseVersion);
    const stale = (): RenderableDenial => new RenderableDenial(STALE_WORDS, {
        auditEvent: 'authz.office_grant_policy.stale_refused',
        outcome: 'refused',
        clientCode: 'STALE_PREVIEW',
        httpStatus: 409,
        fields: { organizationId, actorUserId },
    });
    if (base === undefined) throw stale();

    const before = await readPolicyRow(organizationId);
    if (officePolicyVersion(before?.updated_at ?? null) !== officePolicyVersion(base)) throw stale();
    // The delegation rule, judged against the row the compare-and-set below replaces (a row that moved is a 409 there).
    await assertActorMayRelease(organizationId, input.actor, before, { grantsEnabled, released });
    const governmentOn = await readGovernmentStrict(organizationId);

    const updatedAt = nextUpdatedAt(base);
    let written: { updated_at?: string } | null;
    if (base === null) {
        // No row yet: insert. A row another write inserted first is a unique violation, said as the stale refusal.
        const { data, error } = await supabase.from('office_grant_policy')
            .insert({ organization_id: organizationId, grants_enabled: grantsEnabled, released, updated_by_id: actorUserId, updated_at: updatedAt })
            .select('updated_at')
            .maybeSingle();
        if (error?.code === '23505') throw stale();
        handleSupabaseError({ error, message: 'Could not save the office policy.' });
        written = data as { updated_at?: string } | null;
    } else {
        const { data, error } = await supabase.from('office_grant_policy')
            .update({ grants_enabled: grantsEnabled, released, updated_by_id: actorUserId, updated_at: updatedAt })
            .eq('organization_id', organizationId)
            .eq('updated_at', base)
            .select('updated_at')
            .maybeSingle();
        handleSupabaseError({ error, message: 'Could not save the office policy.' });
        written = data as { updated_at?: string } | null;
    }
    if (!written) throw stale();

    const was = new Set(before?.released ?? []);
    const now = new Set(released);
    securityAudit({
        event: 'authz.office_grant_policy.changed',
        outcome: 'allowed',
        organizationId,
        actorUserId,
        grantsEnabled,
        wasEnabled: before?.grants_enabled === true,
        released,
        added: released.filter((p) => !was.has(p)),
        removed: [...was].filter((p) => !now.has(p)),
    });
    // What each office gives before and after (nothing while Government is off): only a move under a live seat tells, and
    // then every client re-reads itself, by no id (never fails the write).
    const wasReleased = before?.released ?? [];
    const wasOn = governmentOn && before?.grants_enabled === true;
    const isOn = governmentOn && grantsEnabled;
    await fanOutGrantChange(
        organizationId,
        (named) => (wasOn ? effectiveOfficeGrants(named, wasReleased) : []),
        (named) => (isOn ? effectiveOfficeGrants(named, released) : []),
    );
    const storedAt = typeof written.updated_at === 'string' && written.updated_at ? written.updated_at : updatedAt;
    return { grantsEnabled, released, baseVersion: officePolicyVersion(storedAt), governmentOn };
}
