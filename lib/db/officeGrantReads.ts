// What offices carry, read for the console and for one member.
//
//   readOfficeGrantsEditor     (subset `gov_office_grants`, gov:admin)          → every live office by branch, the names it
//                                                                                 carries, whether it is a seat with power,
//                                                                                 and the org's released list in the
//                                                                                 catalogue's words: what the office editor
//                                                                                 may pick from
//   previewOfficeGrantChange   (`gov:preview_office_grants`, gov:admin)          → for a PROPOSED list on ONE office, who
//                                                                                 seated in it would gain or lose which
//                                                                                 permission, now (named people)
//   readMemberOfficeGrants     (subset `member_office_grants`, admin:config:roles) → what reaches ONE member only through an
//                                                                                 office now: each permission, the office
//                                                                                 and until when
//
// Every one is org-scoped (fail closed on a missing org), strict (a failed read throws to a 500 / Unavailable, never
// "nobody" or "none") and refused to a Client by the system Client ROLE ID at the gate (api/services.ts `gov:` in
// CLIENT_DENIED_NAMESPACES; api/query.ts SUBSET_DENIED_TO_CLIENTS). A missing, foreign or abolished office, and a member
// who is not here (another org's, departed, or a Client), is ONE 404. The preview and the member read stand on the policy
// preview's own machinery (lib/db/officeGrantPreview.ts) and the resolver's rule (what an office adds is what the role does
// not already satisfy through the ladder), so the console, the policy preview and the member's own session never disagree.
// The member read is never on the roster, user_detail or any read another member reaches: it is admin:config:roles' (the
// roles editor owner's, never office-grantable), for the question "why can this member suddenly do that".
//
// Kept out of the lib/db.ts barrel: api/query.ts and api/actions/officeGrants.ts import it directly.
import { supabase, handleSupabaseError, getSystemRoles } from './common.js';
import { RenderableDenial } from '../errors.js';
import { effectiveOfficeGrants, isNeverOfficeGrantable, officeGrantProblems, OFFICE_GRANT_MAX } from '../officeGrants.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { resolvePermissions } from '../permissionResolver.js';
import { GOV_GONE_WORDS } from '../governmentReads.js';
import { APEX_POSITION_COLS, isApexPosition, liveSeatFilter, type ApexPositionFields } from './government/internal.js';
import { namesActorRoleLacks, roleGrantNamesOf, type DelegationActor } from './officeDelegation.js';
import { getOfficeGrantPolicy } from './officeGrantPolicy.js';
import {
    grantsThrough,
    readNamingOffices,
    readPreviewMembers,
    readPreviewRoleGrants,
    readPreviewSeats,
    type PreviewOffice,
} from './officeGrantPreview.js';
import { log as baseLog } from '../log.js';
import type {
    CataloguedPermission,
    MemberOfficeGrantsRead,
    OfficeGrantChangePreviewRead,
    OfficeGrantsEditorOffice,
    OfficeGrantsEditorRead,
} from '../officeGrantContracts.js';

const log = baseLog.child({ module: 'db.officeGrantReads' });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isName = (v: unknown): v is string => typeof v === 'string' && v !== '';

// The read contracts are shared with the client (lib/officeGrantContracts.ts).
type OfficeGrantsEditor = OfficeGrantsEditorRead;
type OfficeGrantChangePreview = OfficeGrantChangePreviewRead;
type MemberOfficeGrants = MemberOfficeGrantsRead;

const EDITOR_BRANCH_CAP = 200;
const EDITOR_OFFICE_CAP = 500;
const CATALOGUE_CHUNK = 200;
/** A member holds a handful of seats; more than this is refused rather than trusted (the resolver's bound). */
const MEMBER_SEAT_CAP = 100;

// ── The catalogue's words ───────────────────────────────────────────────────────────────────────────────────────────

/** Each name's catalogue words and group (permissions.description / category). A read that fails throws. */
async function readCatalogue(names: readonly string[]): Promise<Map<string, CataloguedPermission>> {
    const wanted = [...new Set(names.filter(isName))].sort();
    const out = new Map<string, CataloguedPermission>();
    for (let i = 0; i < wanted.length; i += CATALOGUE_CHUNK) {
        const chunk = wanted.slice(i, i + CATALOGUE_CHUNK);
        const { data, error } = await supabase.from('permissions')
            .select('name, description, category')
            .in('name', chunk)
            .order('name', { ascending: true })
            .limit(CATALOGUE_CHUNK);
        handleSupabaseError({ error, message: 'Could not read the permission catalogue.' });
        for (const r of (data ?? []) as Array<{ name: string; description: string | null; category: string | null }>) {
            const label = typeof r.description === 'string' && r.description.trim() ? r.description.trim() : null;
            const category = typeof r.category === 'string' && r.category.trim() ? r.category.trim() : null;
            out.set(r.name, { name: r.name, label, category });
        }
    }
    return out;
}

/** "A", "A or B", "A, B or C". */
const listWords = (words: readonly string[]): string =>
    words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;

/** Each name in the catalogue's words (the name where it has none, or the read failed: a refusal must still say something). */
async function wordsOf(names: readonly string[]): Promise<string[]> {
    try {
        const cat = await readCatalogue(names);
        return names.map((n) => cat.get(n)?.label ?? n);
    } catch (err) {
        log.warn('permission words unavailable; naming the permissions instead', { err });
        return [...names];
    }
}

// ── The editor's read ───────────────────────────────────────────────────────────────────────────────────────────────

interface EditorOfficeRow extends ApexPositionFields {
    id: number;
    name: string | null;
    icon: string | null;
    branch_id: number | null;
}

const officeOf = (row: EditorOfficeRow): OfficeGrantsEditorOffice => {
    const named = (Array.isArray(row.permissions_granted) ? row.permissions_granted : []).filter((n): n is string => isName(n) && !isRetiredPermission(n));
    return {
        id: row.id,
        name: row.name ?? '',
        icon: typeof row.icon === 'string' && row.icon ? row.icon : null,
        named: [...new Set(named)],
        apex: isApexPosition(row),
        apexByPowers: isApexPosition({ ...row, permissions_granted: [] }),
        // The seat's own powers, so the editor's "What it carries" lists them beside the permissions (read-only here).
        powers: {
            elected: row.fill_method === 'Elected',
            propose: row.can_propose_legislation === true,
            vote: row.can_vote_legislation === true,
            veto: row.can_veto_legislation === true,
            call: row.can_call_elections === true,
            issue: row.can_issue_orders === true,
        },
    };
};

/**
 * `gov_office_grants` (gov:admin; behind the Government switch; Client-denied): the live branches in their order, each
 * with its live offices (in their order) and what each carries, the offices in no branch, the org's released list in
 * the catalogue's words, and the switch. Strict: a failed read throws.
 */
export async function readOfficeGrantsEditor(organizationId: string): Promise<OfficeGrantsEditor> {
    if (!organizationId) throw new Error('readOfficeGrantsEditor: organizationId is required');
    const policy = await getOfficeGrantPolicy(organizationId);

    const { data: branchRows, error: branchError } = await supabase.from('government_branches')
        .select('id, name, sort_order')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(EDITOR_BRANCH_CAP + 1);
    handleSupabaseError({ error: branchError, message: 'Could not read the branches.' });
    const branchList = (branchRows ?? []) as Array<{ id: number; name: string | null }>;

    const { data: officeRows, error: officeError } = await supabase.from('government_positions')
        .select(`id, name, icon, branch_id, sort_order, ${APEX_POSITION_COLS}`)
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(EDITOR_OFFICE_CAP + 1);
    handleSupabaseError({ error: officeError, message: 'Could not read the offices.' });
    const officeList = (officeRows ?? []) as unknown as EditorOfficeRow[];

    const saturated = branchList.length > EDITOR_BRANCH_CAP || officeList.length > EDITOR_OFFICE_CAP;
    const branches = branchList.slice(0, EDITOR_BRANCH_CAP).filter((b) => isId(b.id))
        .map((b) => ({ id: b.id, name: b.name ?? '', offices: [] as OfficeGrantsEditorOffice[] }));
    const branchById = new Map(branches.map((b) => [b.id, b]));
    const unbranched: OfficeGrantsEditorOffice[] = [];
    const carried = new Set<string>();
    for (const row of officeList.slice(0, EDITOR_OFFICE_CAP)) {
        if (!isId(row.id)) continue;
        const office = officeOf(row);
        office.named.forEach((n) => carried.add(n));
        if (row.branch_id == null) unbranched.push(office);
        else branchById.get(row.branch_id)?.offices.push(office);
        // An office whose branch is not live (abolished, or past the cap) sits in no live branch: it is not listed.
    }

    const catalogue = await readCatalogue([...policy.released, ...carried]);
    const released = policy.released.map((name) => catalogue.get(name) ?? { name, label: null, category: null });
    const labels: Record<string, string> = {};
    for (const n of carried) {
        const label = catalogue.get(n)?.label;
        if (label) labels[n] = label;
    }
    return { grantsEnabled: policy.grantsEnabled, governmentOn: policy.governmentOn, released, branches, unbranched, labels, saturated };
}

// ── One office's preview ────────────────────────────────────────────────────────────────────────────────────────────

function officeGone(organizationId: string, positionId: unknown): RenderableDenial {
    return new RenderableDenial(GOV_GONE_WORDS.office, {
        auditEvent: 'authz.office_grant.preview_refused',
        outcome: 'refused',
        clientCode: 'OFFICE_GONE',
        httpStatus: 404,
        fields: { organizationId, positionId: isId(positionId) ? positionId : null, reason: 'not_found' },
    });
}

function grantRefusal(words: string, organizationId: string, positionId: number, httpStatus: number, reason: string, actorUserId: number | null = null): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: 'authz.office_grant.denied',
        outcome: 'refused',
        clientCode: 'OFFICE_GRANT_REFUSED',
        httpStatus,
        fields: { organizationId, positionId, actorUserId, reason },
    });
}

/**
 * gov:preview_office_grants { positionId, permissions } (gov:admin; behind the Government switch; Client-denied). For a
 * PROPOSED list on one live office of this org: every live, non-Client member seated in it whom the change moves, with
 * what they would newly hold and what they would lose (their role and their other seats counted, so a permission another
 * office still gives them is no loss). Validated as the office writer validates (gov:update_position): retired names are
 * stripped, a never-grantable name is a 403 in words, a malformed list or more than OFFICE_GRANT_MAX a 400; and a name the
 * proposal ADDS that the actor's ROLE does not hold is refused here first, as the save would refuse it (403; the system
 * Admin role, by id, passes). A missing, foreign or abolished office is ONE 404. Throws on a failed read.
 */
export async function previewOfficeGrantChange(input: {
    organizationId: string;
    positionId: unknown;
    permissions: unknown;
    actor?: DelegationActor;
}): Promise<OfficeGrantChangePreview> {
    const { organizationId } = input;
    if (!organizationId) throw new Error('previewOfficeGrantChange: organizationId is required');
    if (!isId(input.positionId)) throw officeGone(organizationId, input.positionId);
    const positionId = input.positionId;
    const actorUserId = isId(input.actor?.id) ? input.actor.id : null;

    const raw = Array.isArray(input.permissions) ? input.permissions.filter((n) => !isRetiredPermission(n)) : input.permissions;
    if (officeGrantProblems(raw).length > 0) {
        const never = Array.isArray(raw) ? [...new Set(raw.filter((n): n is string => typeof n === 'string' && isNeverOfficeGrantable(n)))] : [];
        if (never.length > 0) throw grantRefusal(`A position can't grant ${listWords(await wordsOf(never))}.`, organizationId, positionId, 403, 'never_grantable', actorUserId);
        if (Array.isArray(raw) && raw.length > OFFICE_GRANT_MAX) throw grantRefusal(`An office can carry at most ${OFFICE_GRANT_MAX} permissions.`, organizationId, positionId, 400, 'too_many', actorUserId);
        throw grantRefusal('Those are not valid permissions.', organizationId, positionId, 400, 'invalid', actorUserId);
    }
    const proposed = [...new Set((raw as string[]))];
    // A name the catalogue does not know is refused here as the writer refuses it (400, its words), never previewed
    // as if it could be saved.
    const known = proposed.length > 0 ? await readCatalogue(proposed) : new Map<string, CataloguedPermission>();
    const unknown = proposed.filter((n) => !known.has(n));
    if (unknown.length > 0) throw grantRefusal(`Unknown permission${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}.`, organizationId, positionId, 400, 'unknown', actorUserId);

    const { data: officeRow, error: officeError } = await supabase.from('government_positions')
        .select('id, name, archived_at, permissions_granted')
        .eq('id', positionId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: officeError, message: 'Could not read the office.' });
    const office = officeRow as { id: number; name: string | null; archived_at: string | null; permissions_granted: string[] | null } | null;
    if (!office || office.archived_at != null) throw officeGone(organizationId, positionId);
    const current = (Array.isArray(office.permissions_granted) ? office.permissions_granted : []).filter(isName);

    // The delegation rule, said before the save would say it: a name the proposal ADDS must be one the actor's role holds.
    const had = new Set(current);
    const added = proposed.filter((n) => !had.has(n));
    const lacking = await namesActorRoleLacks(organizationId, input.actor, added);
    if (lacking.length > 0) {
        const shown = lacking.slice(0, 5);
        const more = lacking.length - shown.length;
        throw grantRefusal(
            `You can't give an office a permission your role doesn't have: ${(await wordsOf(shown)).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
            organizationId, positionId, 403, 'not_held', actorUserId,
        );
    }

    const policy = await getOfficeGrantPolicy(organizationId);
    const live = policy.grantsEnabled && policy.governmentOn;
    let saturated = false;

    // Who sits in it now (live seats, live non-Client members).
    const inOffice = await readPreviewSeats(organizationId, [positionId]);
    saturated = saturated || inOffice.saturated;
    const people = await readPreviewMembers(organizationId, [...inOffice.seatsOf.keys()]);
    if (people.clientUnplaced) {
        // Who holds it could not be told, never "nobody holds it".
        log.warn('office preview: the Client role could not be placed; nobody is named', { organizationId, positionId });
        return { officeId: positionId, live, seated: null, members: [], saturated: true };
    }
    const seated = people.members.length;
    if (!live || seated === 0) return { officeId: positionId, live, seated, members: [], saturated };

    // Every live office that names anything (their other seats count), with this one as it is now.
    const read = await readNamingOffices(organizationId);
    saturated = saturated || read.saturated;
    const officeById = new Map<number, PreviewOffice>(read.offices.map((o) => [o.id, o]));
    officeById.set(positionId, { id: positionId, name: office.name ?? '', permissions_granted: current });
    const nowOf = (o: PreviewOffice): string[] => effectiveOfficeGrants(o.permissions_granted, policy.released);
    const thenOf = (o: PreviewOffice): string[] => (o.id === positionId ? effectiveOfficeGrants(proposed, policy.released) : nowOf(o));
    const relevant = [...officeById.values()].filter((o) => o.id === positionId || nowOf(o).length > 0).map((o) => o.id);

    const seats = await readPreviewSeats(organizationId, relevant, { userIds: people.members.map((m) => m.id) });
    saturated = saturated || seats.saturated;
    const roles = await readPreviewRoleGrants(organizationId, people.members.map((m) => m.roleId));
    saturated = saturated || roles.saturated;

    const members: OfficeGrantChangePreview['members'] = [];
    for (const m of people.members) {
        const roleGrants = roles.grantsOfRole.get(m.roleId);
        if (!roleGrants) continue;
        const held = seats.seatsOf.get(m.id) ?? [];
        const now = grantsThrough(roleGrants, held, officeById, nowOf);
        const then = grantsThrough(roleGrants, held, officeById, thenOf);
        const gains = [...then.keys()].filter((p) => !now.has(p));
        const loses = [...now.keys()].filter((p) => !then.has(p));
        if (gains.length === 0 && loses.length === 0) continue;
        members.push({ userId: m.id, name: m.name, gains, loses });
    }
    return { officeId: positionId, live, seated, members, saturated };
}

// ── One member's office grants ──────────────────────────────────────────────────────────────────────────────────────

interface MemberSeatRow {
    term_ends_at: string | null;
    position: { id: number; name: string | null; organization_id: string; archived_at: string | null; permissions_granted: string[] | null }
        | Array<{ id: number; name: string | null; organization_id: string; archived_at: string | null; permissions_granted: string[] | null }>
        | null;
}

/** One office a permission comes through, and until when (that seat's term end; null: open-ended). */
export interface OfficeSource { id: number; name: string; until: string | null }

/**
 * Every permission an office gives this member now through a LIVE seat of a live office of this org, ∩ `released`, never a
 * never-grantable or retired name (effectiveOfficeGrants), each with every office it comes through. The role is NOT
 * subtracted here. The caller has checked the switch, Government and the member. Strict: a failed or overfull read throws.
 */
async function officeSourcesOf(organizationId: string, userId: number, released: readonly string[]): Promise<Map<string, OfficeSource[]>> {
    const { data: seatRows, error: seatError } = await liveSeatFilter(supabase.from('government_position_holders')
        .select('term_ends_at, position:government_positions!inner(id, name, organization_id, archived_at, permissions_granted)')
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(MEMBER_SEAT_CAP + 1), new Date().toISOString());
    handleSupabaseError({ error: seatError, message: 'Could not read the member\'s offices.' });
    const rows = (seatRows ?? []) as unknown as MemberSeatRow[];
    if (rows.length > MEMBER_SEAT_CAP) throw new Error('Could not read the member\'s offices.');

    const byPermission = new Map<string, OfficeSource[]>();
    for (const r of rows) {
        const p = Array.isArray(r.position) ? r.position[0] : r.position;
        if (!p || !isId(p.id) || p.organization_id !== organizationId || p.archived_at != null) continue;
        const named = (Array.isArray(p.permissions_granted) ? p.permissions_granted : []).filter(isName);
        const until = typeof r.term_ends_at === 'string' && r.term_ends_at ? r.term_ends_at : null;
        for (const perm of effectiveOfficeGrants(named, released)) {
            const list = byPermission.get(perm) ?? [];
            if (!list.some((o) => o.id === p.id)) list.push({ id: p.id, name: p.name ?? '', until });
            byPermission.set(perm, list);
        }
    }
    return byPermission;
}

/**
 * What the offices give ONE member now, for the roles editor's Test it on someone, by the resolver's rule and
 * member_office_grants' own withholding: `on` false (and nothing named) while the org's switch is off, Government is off,
 * nothing is released, or the member has no role; nobody but a live, non-Client member of this org is read (the editor
 * refuses anyone else before it asks). Unlike member_office_grants the role is NOT subtracted: the test asks what still
 * gives a permission once the ROLE changes. Strict: a failed read throws (the caller says Unavailable).
 */
export async function readOfficeGrantSources(organizationId: string, member: { id: number; roleId: number | null }): Promise<{ on: boolean; grants: Map<string, OfficeSource[]> }> {
    if (!organizationId) throw new Error('readOfficeGrantSources: organizationId is required');
    const policy = await getOfficeGrantPolicy(organizationId);
    if (!policy.grantsEnabled || !policy.governmentOn || policy.released.length === 0 || !isId(member.roleId) || !isId(member.id)) {
        return { on: false, grants: new Map() };
    }
    return { on: true, grants: await officeSourcesOf(organizationId, member.id, policy.released) };
}

/**
 * `member_office_grants?id=` (admin:config:roles; Client-denied): what reaches this member ONLY through an office now, by
 * the resolver's rule (lib/db/officeGrants.ts resolveActingUser): only while the org's switch is on and Government is on,
 * through a LIVE seat of a live office, ∩ the released list, never a never-grantable or retired name, never a Client, and
 * less what their role already satisfies through the ladder. Each permission with its words and every office it comes
 * through, with that seat's term end (null: open-ended). Null (ONE 404) for anyone who is not a live member of this org:
 * another org's, departed, or on the system Client role. Strict: a failed read throws, and a Client role that cannot be
 * placed throws too (who is a Client cannot be told).
 */
export async function readMemberOfficeGrants(organizationId: string, memberId: number): Promise<MemberOfficeGrants | null> {
    if (!organizationId) throw new Error('readMemberOfficeGrants: organizationId is required');
    if (!isId(memberId)) return null;
    const { data: userRow, error: userError } = await supabase.from('users')
        .select('id, role_id, deleted_at')
        .eq('id', memberId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: userError, message: 'Could not read the member.' });
    const user = userRow as { id: number; role_id: number | null; deleted_at: string | null } | null;
    if (!user || user.deleted_at != null) return null;
    const clientRoleId = (await getSystemRoles(organizationId))?.client?.id ?? null;
    if (!isId(clientRoleId)) throw new Error('Could not place the Client role.');
    if (user.role_id === clientRoleId) return null;

    const policy = await getOfficeGrantPolicy(organizationId);
    const base: MemberOfficeGrants = { userId: user.id, grantsEnabled: policy.grantsEnabled, governmentOn: policy.governmentOn, grants: [] };
    // A member with no role is never granted anything by an office (the resolver's rule); nor is anyone while grants are off.
    if (!policy.grantsEnabled || !policy.governmentOn || policy.released.length === 0 || !isId(user.role_id)) return base;

    const roleGrants = resolvePermissions({ roleGrants: await roleGrantNamesOf(organizationId, user.role_id) });
    const byPermission = new Map<string, OfficeSource[]>();
    for (const [perm, offices] of await officeSourcesOf(organizationId, user.id, policy.released)) {
        if (!permissionSatisfied(roleGrants, perm)) byPermission.set(perm, offices);
    }
    if (byPermission.size === 0) return base;
    const catalogue = await readCatalogue([...byPermission.keys()]);
    return {
        ...base,
        grants: [...byPermission.entries()].map(([permission, offices]) => ({ permission, label: catalogue.get(permission)?.label ?? null, offices })),
    };
}
