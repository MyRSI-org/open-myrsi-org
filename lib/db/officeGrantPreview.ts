// The office grant preview's machinery: the reads and the one rule that say which member holds which permission through
// which office, beyond their role. Two previews stand on it, so they can never disagree.
//
//   - the org's policy (lib/db/officeGrantPolicy.ts previewOfficeGrantPolicy, `admin:preview_office_grant_policy`): what
//     a PROPOSED switch and released list would change, for every member on a live seat;
//   - one office's named permissions (lib/db/officeGrantReads.ts previewOfficeGrantChange, `gov:preview_office_grants`):
//     what a PROPOSED list for that office would change, for the members seated in it.
//
// Every read is org-scoped and strict (a failure throws: never a confident "nobody"), bounded (offices, seats and roles
// past their caps mark the answer saturated), and names live members only: never a Client (by the system Client ROLE ID;
// a Client role that cannot be placed names nobody and says the answer is not whole), never a departed member. A member
// is named by display name only. What an office adds is what the member's ROLE does not already satisfy through the
// implication ladder: the resolver's rule (lib/db/officeGrants.ts resolveActingUser), so a preview and the member's own
// `officePermissions` name the same set.
//
// Kept out of the lib/db.ts barrel: only the two preview modules import it.
import { supabase, handleSupabaseError, getSystemRoles } from './common.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { resolvePermissions } from '../permissionResolver.js';
import { liveSeatFilter } from './government/internal.js';

/** One live office that names something: its id, its name and the names it carries (unfiltered). */
export interface PreviewOffice { id: number; name: string; permissions_granted: string[] }

/** One permission a member would hold through one or more offices. */
export interface OfficeGrantThrough {
    permission: string;
    offices: Array<{ id: number; name: string }>;
}

/** A live, non-Client member: their display name and their role. */
export interface PreviewMember { id: number; name: string; roleId: number }

/** The most offices and seats one preview reads (the policy writer re-exports them for the tests that pin the cut). */
export const PREVIEW_OFFICE_CAP = 500;
export const PREVIEW_SEAT_CAP = 2000;
export const PREVIEW_ROLE_CAP = 50;
const PAGE = 1000;
const IN_CHUNK = 100;
const ONE_ROLE_GRANT_LIMIT = 1000;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The live offices (not abolished) that name anything, in id order; `saturated` past PREVIEW_OFFICE_CAP. Throws on a failed read. */
export async function readNamingOffices(organizationId: string): Promise<{ offices: PreviewOffice[]; saturated: boolean }> {
    if (!organizationId) throw new Error('readNamingOffices: organizationId is required');
    const offices: PreviewOffice[] = [];
    let cursor = 0;
    for (;;) {
        const { data, error } = await supabase.from('government_positions')
            .select('id, name, permissions_granted')
            .eq('organization_id', organizationId)
            .is('archived_at', null)
            .gt('id', cursor)
            .order('id', { ascending: true })
            .limit(PAGE);
        handleSupabaseError({ error, message: 'Could not read the offices.' });
        const page = (data ?? []) as Array<{ id: number; name: string | null; permissions_granted: string[] | null }>;
        if (page.length === 0) break;
        for (const o of page) {
            if (!isId(o.id) || o.id <= cursor) throw new Error('Could not read the offices.');
            cursor = o.id;
            const named = Array.isArray(o.permissions_granted) ? o.permissions_granted.filter((n): n is string => typeof n === 'string') : [];
            if (named.length > 0) offices.push({ id: o.id, name: o.name ?? '', permissions_granted: named });
        }
        if (offices.length > PREVIEW_OFFICE_CAP) return { offices: offices.slice(0, PREVIEW_OFFICE_CAP), saturated: true };
    }
    return { offices, saturated: false };
}

/**
 * The live seats on `officeIds` (and, when `userIds` is given, only those members'), as member → the office ids they sit
 * in. Keyset-paged by seat id; one seat past PREVIEW_SEAT_CAP is read only to know the list was cut. Throws on a failed
 * read.
 */
export async function readPreviewSeats(
    organizationId: string,
    officeIds: readonly number[],
    opts: { userIds?: readonly number[]; nowIso?: string } = {},
): Promise<{ seatsOf: Map<number, number[]>; saturated: boolean }> {
    if (!organizationId) throw new Error('readPreviewSeats: organizationId is required');
    const seatsOf = new Map<number, number[]>();
    const offices = new Set(officeIds);
    const ids = [...offices].sort((a, b) => a - b);
    if (ids.length === 0) return { seatsOf, saturated: false };
    const nowIso = opts.nowIso ?? new Date().toISOString();
    // No member list reads every seat on the offices; a member list reads only theirs (an empty one reads nothing).
    const userChunks: Array<number[] | null> = [];
    if (opts.userIds === undefined) userChunks.push(null);
    else {
        const users = [...new Set(opts.userIds.filter(isId))].sort((a, b) => a - b);
        for (let i = 0; i < users.length; i += IN_CHUNK) userChunks.push(users.slice(i, i + IN_CHUNK));
    }
    let walked = 0;
    for (const users of userChunks) {
        for (let i = 0; i < ids.length; i += IN_CHUNK) {
            const chunk = ids.slice(i, i + IN_CHUNK);
            let seatCursor = 0;
            for (;;) {
                let q = supabase.from('government_position_holders')
                    .select('id, user_id, position_id')
                    .eq('organization_id', organizationId)
                    .in('position_id', chunk);
                if (users) q = q.in('user_id', users);
                const { data, error } = await liveSeatFilter(q
                    .gt('id', seatCursor)
                    .order('id', { ascending: true })
                    .limit(PAGE), nowIso);
                handleSupabaseError({ error, message: 'Could not read the offices\' holders.' });
                const page = (data ?? []) as Array<{ id: number; user_id: number; position_id: number }>;
                if (page.length === 0) break;
                for (const s of page) {
                    if (!isId(s.id) || s.id <= seatCursor) throw new Error('Could not read the offices\' holders.');
                    seatCursor = s.id;
                    if (!isId(s.user_id) || !offices.has(s.position_id)) continue;
                    if (walked >= PREVIEW_SEAT_CAP) return { seatsOf, saturated: true };
                    walked++;
                    const list = seatsOf.get(s.user_id) ?? [];
                    if (!list.includes(s.position_id)) list.push(s.position_id);
                    seatsOf.set(s.user_id, list);
                }
            }
        }
    }
    return { seatsOf, saturated: false };
}

/**
 * Of `ids`, the live members of this org (not departed) who are not on the system Client role, with their display name
 * and role. `clientUnplaced` when the Client role could not be placed: then nobody is named (an office never grants to a
 * Client, and who is one cannot be told). Throws on a failed read.
 */
export async function readPreviewMembers(organizationId: string, ids: readonly number[]): Promise<{ members: PreviewMember[]; clientUnplaced: boolean }> {
    if (!organizationId) throw new Error('readPreviewMembers: organizationId is required');
    const memberIds = [...new Set(ids.filter(isId))].sort((a, b) => a - b);
    if (memberIds.length === 0) return { members: [], clientUnplaced: false };
    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id ?? null;
    if (!isId(clientRoleId)) return { members: [], clientUnplaced: true };
    const members: PreviewMember[] = [];
    for (let i = 0; i < memberIds.length; i += IN_CHUNK) {
        const chunk = memberIds.slice(i, i + IN_CHUNK);
        const { data, error } = await supabase.from('users')
            .select('id, name, display_name, role_id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .is('deleted_at', null)
            .order('id', { ascending: true })
            .limit(IN_CHUNK);
        handleSupabaseError({ error, message: 'Could not read the office holders.' });
        for (const m of (data ?? []) as Array<{ id: number; name: string | null; display_name: string | null; role_id: number | null }>) {
            if (!isId(m.id) || !isId(m.role_id) || m.role_id === clientRoleId) continue;
            const display = typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : (m.name ?? 'Unknown');
            members.push({ id: m.id, name: display, roleId: m.role_id });
        }
    }
    return { members, clientUnplaced: false };
}

/** Each role's grants, resolved (a role outside the org holds nothing and is left out); `saturated` past PREVIEW_ROLE_CAP. Throws on a failed read. */
export async function readPreviewRoleGrants(organizationId: string, roleIds: readonly number[]): Promise<{ grantsOfRole: Map<number, string[]>; saturated: boolean }> {
    if (!organizationId) throw new Error('readPreviewRoleGrants: organizationId is required');
    const ids = [...new Set(roleIds.filter(isId))].sort((a, b) => a - b);
    const saturated = ids.length > PREVIEW_ROLE_CAP;
    const readRoles = ids.slice(0, PREVIEW_ROLE_CAP);
    const grantsOfRole = new Map<number, string[]>();
    if (readRoles.length === 0) return { grantsOfRole, saturated };
    const { data: orgRoles, error: rolesError } = await supabase.from('roles')
        .select('id')
        .eq('organization_id', organizationId)
        .in('id', readRoles)
        .order('id', { ascending: true })
        .limit(PREVIEW_ROLE_CAP);
    handleSupabaseError({ error: rolesError, message: 'Could not read the roles.' });
    const inOrg = new Set(((orgRoles ?? []) as Array<{ id: number }>).map((r) => r.id));
    for (const roleId of readRoles) {
        if (!inOrg.has(roleId)) continue;
        const { data, error } = await supabase.from('role_permissions')
            .select('permission:permissions(name)')
            .eq('role_id', roleId)
            .order('permission_id', { ascending: true })
            .limit(ONE_ROLE_GRANT_LIMIT);
        handleSupabaseError({ error, message: 'Could not read the roles.' });
        const names = ((data ?? []) as Array<{ permission?: { name?: string | null } | Array<{ name?: string | null }> | null }>)
            .map((rp) => (Array.isArray(rp.permission) ? rp.permission[0]?.name : rp.permission?.name));
        grantsOfRole.set(roleId, resolvePermissions({ roleGrants: names }));
    }
    return { grantsOfRole, saturated };
}

/**
 * What a member holds through their seats' offices beyond their role, under `effective` (an office → the names it gives):
 * each permission with the offices it comes through. A permission the role already satisfies (the ladder included) is
 * left out, as the resolver leaves it out.
 */
export function grantsThrough(
    roleGrants: readonly string[],
    seats: readonly number[],
    officeById: ReadonlyMap<number, PreviewOffice>,
    effective: (office: PreviewOffice) => string[],
): Map<string, OfficeGrantThrough> {
    const out = new Map<string, OfficeGrantThrough>();
    for (const officeId of seats) {
        const office = officeById.get(officeId);
        if (!office) continue;
        for (const p of effective(office)) {
            if (permissionSatisfied(roleGrants, p)) continue;
            const entry = out.get(p) ?? { permission: p, offices: [] };
            entry.offices.push({ id: office.id, name: office.name });
            out.set(p, entry);
        }
    }
    return out;
}
