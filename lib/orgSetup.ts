// Whether an organisation is still being set up, and its first seed. Both are answered from what was READ, never from a
// name or a status word: 'incomplete' is also what a running organisation is left on when its stale subscription is
// cleared, so it never decides anything here.
import * as db from './db.js';
import { withShortLease } from './db/shortLease.js';
import { placeSystemRoleSlots, planSeedRoles, ROLE_READ_CAP } from './clientRolePlacement.js';
import { PlatformRefusal } from './errors.js';
import { log as baseLog } from './log.js';
import { RETIRED_PERMISSIONS, isRetiredPermission } from './retiredPermissions.js';

const log = baseLog.child({ module: 'orgSetup' });

type Read = 'none' | 'some' | 'unread';

/** A read's rows, asked twice. An answer that failed, or that has no rows list, is null. */
async function rowsRead<T>(organizationId: string, table: string, ask: () => PromiseLike<{ data: T[] | null; error: { code?: string } | null }>): Promise<T[] | null> {
    let code: string | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const { data, error } = await ask();
            if (!error && Array.isArray(data)) return data;
            code = error?.code ?? null;
        } catch (e) {
            code = (e as { code?: string })?.code ?? null;
        }
    }
    log.error('whether an organisation is set up could not be read', { organizationId, table, code });
    return null;
}
const held = (rows: unknown[] | null): Read => (rows === null ? 'unread' : rows.length === 0 ? 'none' : 'some');

/** Whether anybody has ever been in the organisation (a deleted member counts). */
const peopleOf = async (organizationId: string): Promise<Read> => held(await rowsRead(organizationId, 'users',
    () => db.supabase.from('users').select('id').eq('organization_id', organizationId).limit(1)));

/** Whether any of these roles, the organisation's own as read, holds a permission. */
const grantsOf = async (organizationId: string, roleIds: number[]): Promise<Read> => held(await rowsRead(organizationId, 'role_permissions',
    () => db.supabase.from('role_permissions').select('role_id').in('role_id', roleIds).limit(1)));

/** The roles a first seed writes. An organisation with more has had one written by somebody. */
const SEEDED_ROLES = 4;

/**
 * How far an organisation's first seed got, as read: 'none' has no role; 'bare' has no more than the seeded roles and not one
 * permission on any of them (they go in together, in one statement after the roles, so a seed that stopped leaves exactly
 * this); 'done' has roles that hold something.
 */
async function firstSeed(organizationId: string): Promise<'none' | 'bare' | 'done' | 'unread'> {
    const roles = await rowsRead(organizationId, 'roles',
        () => db.supabase.from('roles').select('id').eq('organization_id', organizationId).limit(SEEDED_ROLES + 1));
    if (roles === null) return 'unread';
    if (roles.length === 0) return 'none';
    if (roles.length > SEEDED_ROLES) return 'done';
    const grants = await grantsOf(organizationId, roles.map((r) => r.id));
    return grants === 'none' ? 'bare' : grants === 'some' ? 'done' : 'unread';
}

export interface SetupFacts { id: string; name?: string | null; stripe_subscription_id?: string | null; tier_override?: boolean | null }

/**
 * Still being set up: its first seed never finished (no roles, or the seeded ones and no permission on any of them), nobody
 * has ever been in it (a deleted member counts), no subscription is on it and no operator set its plan. Anything else is
 * running, set up or paid for, and sign-up leaves it alone. 'unread' where the rows could not be read: never taken for either.
 */
export async function orgSetupState(org: SetupFacts): Promise<'unfinished' | 'running' | 'unread'> {
    if (org.stripe_subscription_id || org.tier_override === true) return 'running';
    const [seed, people] = await Promise.all([firstSeed(org.id), peopleOf(org.id)]);
    if (seed === 'done' || people === 'some') return 'running';
    return seed !== 'unread' && people === 'none' ? 'unfinished' : 'unread';
}

/** The code a sign-up over a running organisation is refused with (the wizard opens the organisation's own page on it). */
export const ORG_SET_UP_CODE = 'ORG_SET_UP';

function orgSetUpRefusal(org: { name?: string | null }): PlatformRefusal {
    return new PlatformRefusal(
        `${org.name || 'This organisation'} is already set up, so nothing was changed. Open it from your organisations to change its settings or its plan.`,
        { httpStatus: 409, clientCode: ORG_SET_UP_CODE },
    );
}

/** A plan landed while the sign-up was running (its name and settings may be in): the plan stands. */
export function planLandedRefusal(org: { name?: string | null }): PlatformRefusal {
    return new PlatformRefusal(
        `${org.name || 'This organisation'} took a plan while it was being set up, so its plan was left as it is. Open it from your organisations.`,
        { httpStatus: 409, clientCode: ORG_SET_UP_CODE },
    );
}

export function setupUnreadRefusal(): PlatformRefusal {
    return new PlatformRefusal('Whether this organisation is already set up could not be checked, so nothing was changed. Try again in a few minutes.', { httpStatus: 503, clientCode: 'ORG_SETUP_UNREAD' });
}

/** Sign-up goes on over an existing organisation only while it is still being set up. Refused in words otherwise, nothing written. */
export async function assertStillBeingSetUp(org: SetupFacts): Promise<void> {
    const state = await orgSetupState(org);
    if (state === 'running') throw orgSetUpRefusal(org);
    if (state === 'unread') throw setupUnreadRefusal();
}

const SEED_HOLD_S = 60;

/**
 * Gives an organisation that was never seeded its first roles and its records, one writer at a time, and finishes a seed that
 * stopped between its roles and their permissions: not one of them holds any and nobody has ever been in it, so there is
 * nothing to hand back. Any other with roles is left alone: a seed hands every seeded role its defaults, and with them the
 * permissions the organisation took away from it. What could not be read is neither, so nothing is seeded on that, except
 * for a row its caller has just made (`justMade`), which can hold nothing to write over. Answers what happened: 'seeded',
 * 'not_wanted' (read, and nothing to seed), 'busy' (another caller holds the seed) or 'failed' (logged: the seed failed, or
 * whether a row that was there wants one could not be read, so a caller never takes it for seeded). The checkout webhook and the
 * return page go on whatever it answers; the next sign-up, the return page or the owner's Repair structure finishes what this
 * did not. Sign-up tries a failure once more and says the rest (seedPendingRefusal).
 */
export type SeedOutcome = 'seeded' | 'not_wanted' | 'busy' | 'failed';

export async function seedNeverSeeded(organizationId: string, opts: { justMade?: boolean } = {}): Promise<SeedOutcome> {
    // 'unread' over a row that was there is neither wanted nor not: it answers 'failed', never 'not_wanted' (nothing seeded).
    const wanted = async (): Promise<'yes' | 'no' | 'unread'> => {
        const seed = await firstSeed(organizationId);
        const left = seed === 'bare' ? await peopleOf(organizationId) : seed;
        if (left === 'none' || (left === 'unread' && opts.justMade === true)) return 'yes';
        return left === 'unread' ? 'unread' : 'no';
    };
    const unread = (): SeedOutcome => {
        log.error('whether an organisation was seeded could not be read, so it was not seeded', { organizationId });
        return 'failed';
    };
    const seed = async (): Promise<SeedOutcome> => {
        const asked = await wanted();
        if (asked !== 'yes') return asked === 'no' ? 'not_wanted' : unread();
        await db.seedNewOrganization(organizationId);
        // The seeder logs a step that failed and goes on (the roles' permissions among them): a seed is done only when its
        // roles are read holding something.
        const after = await firstSeed(organizationId);
        if (after !== 'done') {
            log.error("an organisation's first seed did not finish", { organizationId, read: after });
            return 'failed';
        }
        return 'seeded';
    };
    try {
        const asked = await wanted();
        if (asked !== 'yes') return asked === 'no' ? 'not_wanted' : unread();
        // The checkout webhook and the return page land together. The second waits for the first, then finds its roles.
        const lease = await withShortLease(`org-seed:${organizationId}`, seed, { holdSeconds: SEED_HOLD_S, tries: 12, waitMs: 300 });
        if (lease.held) return lease.value;
        if (lease.why === 'unavailable') return await seed();
        log.info('another caller is seeding this organisation', { organizationId });
        return 'busy';
    } catch (e) {
        log.error('an organisation was not seeded', { organizationId, err: e });
        return 'failed';
    }
}

/** Said by a sign-up whose organisation's first roles are not in yet (another caller holds the seed, or it failed twice): no code. */
export function seedPendingRefusal(): PlatformRefusal {
    return new PlatformRefusal('This organisation is still being set up. Try again in a moment.', { httpStatus: 503, clientCode: 'ORG_SETUP_PENDING' });
}

/** Said at a claim that has nothing to give. What its owner does about it is on its page: Repair structure, or a setup to finish. */
export const NO_ADMIN_ROLE_WORDS = 'This organisation has no Admin role yet, so nobody can claim it. Ask whoever runs this server to check its log. Your code has not been used.';

/** The same where the Admin role is there and holds no permission: the code would buy nothing, and the page says Repair structure. */
export const ADMIN_ROLE_BARE_WORDS = "This organisation's Admin role has no permissions yet, so nobody can claim it. Ask whoever runs this server to check its log. Your code has not been used.";

/** The same where there are roles and none can be told to be the Admin: no repair brings it back, only a person marks it. */
export const ADMIN_ROLE_UNTOLD_WORDS = "Which of this organisation's roles is its Admin could not be told, so it cannot be claimed yet. Ask whoever runs this server to mark the right one in the database. Your code has not been used.";

/**
 * The organisation's Admin role, as its roles were read. 'missing' only where Repair structure writes the role: there are no
 * roles, or every one carries a seeded name and none is Admin (planSeedRoles, the seed's own rule). 'bare' where it is there,
 * holds no permission but retired ones and Repair structure gives it them (the same rule: it carries its own name; a renamed
 * one is left as it is). 'untold' where there are roles and the Admin cannot be placed among them: a repair leaves that as
 * it is, and gives permissions back on the way.
 */
export type AdminRoleRead = { state: 'placed'; id: number } | { state: 'missing' } | { state: 'bare'; id: number } | { state: 'untold' };

/** The most grants a role can hold that are all retired: one more, and one of them is not. */
const RETIRED_COUNT = Object.keys(RETIRED_PERMISSIONS).length;

/**
 * Whether the role holds any permission that is not retired. A retired grant gates nothing, and the roles editor keeps one on
 * every save, so an Admin set emptied there still holds what v15's seed gave it (warrant:view, gov:elected_official,
 * gov:issue_orders): that role holds nothing. A grant whose permission is not in the catalogue counts as held. Throws where
 * that could not be read.
 */
async function holdsAny(organizationId: string, roleId: number): Promise<boolean> {
    const grants = await rowsRead<{ permission_id: number }>(organizationId, 'role_permissions',
        () => db.supabase.from('role_permissions').select('permission_id').eq('role_id', roleId)
            .order('permission_id', { ascending: true }).limit(RETIRED_COUNT + 1));
    if (grants === null) throw new Error('the permissions of the Admin role could not be read');
    if (grants.length === 0) return false;
    if (grants.length > RETIRED_COUNT) return true;
    const ids = grants.map((g) => g.permission_id);
    const names = await rowsRead<{ id: number; name: string }>(organizationId, 'permissions',
        () => db.supabase.from('permissions').select('id, name').in('id', ids).order('id', { ascending: true }).limit(ids.length));
    if (names === null) throw new Error('the permissions of the Admin role could not be read');
    const nameOf = new Map(names.map((p) => [p.id, p.name]));
    return ids.some((id) => !isRetiredPermission(nameOf.get(id)));
}

/** Throws where the roles, or what the Admin role holds, could not be read (getSystemRoles hides a failed read). */
export async function adminRoleAsRead(organizationId: string): Promise<AdminRoleRead> {
    const known = (await db.getSystemRoles(organizationId)).admin;
    if (known && await holdsAny(organizationId, known.id)) return { state: 'placed', id: known.id };
    const { data, error } = await db.supabase.from('roles').select('id, name, is_system')
        .eq('organization_id', organizationId).order('id', { ascending: true }).limit(ROLE_READ_CAP + 1);
    if (error || !Array.isArray(data)) throw error ?? new Error('the roles answered with no rows list');
    const rows = data as Array<{ id: number; name: string; is_system: boolean | null }>;
    const system = rows.filter((r) => r.is_system === true);
    const admin = placeSystemRoleSlots(system.length >= 4 ? system : rows).admin;
    const repair = planSeedRoles(rows.slice(0, ROLE_READ_CAP), rows.length <= ROLE_READ_CAP);
    if (!admin) return { state: repair.insert.includes('admin') ? 'missing' : 'untold' };
    if (repair.grant.admin !== admin.id || await holdsAny(organizationId, admin.id)) return { state: 'placed', id: admin.id };
    return { state: 'bare', id: admin.id };
}

/**
 * What the owner's page says of an organisation nobody can claim, as read; nothing where it can be, or could not be told.
 *  - 'setup_unfinished': a sign-up that was never finished ('incomplete' and still being set up, as org:create judges it): its
 *    way on is a plan, or the sign-up again. Repair would make a running organisation of it, unpaid.
 *  - 'admin_role_missing': its Admin role is not there and Repair structure writes it.
 *  - 'admin_role_bare': its Admin role holds no permission; the page's Restore gives it them, and nothing else.
 */
export async function claimBlockedAsRead(org: SetupFacts & { subscription_status?: string | null }): Promise<'setup_unfinished' | 'admin_role_missing' | 'admin_role_bare' | null> {
    let role: AdminRoleRead;
    try {
        role = await adminRoleAsRead(org.id);
    } catch {
        return null;
    }
    if (role.state !== 'missing' && role.state !== 'bare') return null;
    const repair = role.state === 'missing' ? 'admin_role_missing' : 'admin_role_bare';
    if (org.subscription_status !== 'incomplete') return repair;
    const state = await orgSetupState(org);
    if (state === 'unread') return null;
    return state === 'unfinished' ? 'setup_unfinished' : repair;
}

/** Said when Repair structure, or the Admin set's restore, meets a sign-up whose first checkout is not done. */
export const CHECKOUT_FIRST_WORDS = 'Finish the checkout first, then repair.';

/**
 * Repair structure, and the Admin set's restore, wait for a sign-up's first checkout. The fact is the one the owner's page says
 * "Setup was not finished" on (claimBlockedAsRead) and the one free org rule leaves out as a sign-up: 'incomplete', and still
 * being set up as org:create judges it (orgSetupState). Repairing it would make a running organisation of it, unpaid. Refused
 * in words with nothing written; one whose state could not be read is refused too.
 */
export async function assertFirstCheckoutDone(org: SetupFacts & { subscription_status?: string | null }): Promise<void> {
    if (org.subscription_status !== 'incomplete') return;
    const state = await orgSetupState(org);
    if (state === 'running') return;
    if (state === 'unread') throw setupUnreadRefusal();
    throw new PlatformRefusal(CHECKOUT_FIRST_WORDS, { httpStatus: 409, clientCode: 'CHECKOUT_UNFINISHED' });
}

/** The Admin role at a claim, before its code is spent. Refused in words: none to give, one that holds nothing, none that can be told, or it could not be checked. */
export async function adminRoleToClaim(organizationId: string): Promise<{ id: number }> {
    let role: AdminRoleRead;
    try {
        role = await adminRoleAsRead(organizationId);
    } catch (e) {
        log.error('a claim could not read the Admin role', { organizationId, code: (e as { code?: unknown })?.code ?? null });
        throw new Error('The claim could not be checked, so your code has not been used. Try again in a moment.', { cause: e });
    }
    if (role.state !== 'placed') {
        log.error('a claim met an organisation with no Admin role to give', { organizationId, state: role.state });
        throw new Error(role.state === 'missing' ? NO_ADMIN_ROLE_WORDS : role.state === 'bare' ? ADMIN_ROLE_BARE_WORDS : ADMIN_ROLE_UNTOLD_WORDS);
    }
    return { id: role.id };
}
