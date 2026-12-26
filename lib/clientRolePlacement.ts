/**
 * Where an org's system Client role sits, from its roles rows. Pure and import-free, so the runtime
 * (lib/db/common.ts getSystemRoles), the uplift steps (which never import the service client) and a
 * test all place it by one rule.
 *
 * The Client is placed by the seeder's flag (`is_system`), never by id order and never by a role an
 * org can make (addRole cannot set the flag):
 *  - the one system role named Client (trimmed, any case);
 *  - none so named: a system Client an org renamed is still certain when the org has exactly four
 *    system roles and Member, Dispatcher and Admin each sit on one of them. It is the role left;
 *  - two system roles named Client, a renamed Client beside another renamed seeded role, or system
 *    roles in any other shape: none is placed (`ambiguous` / `none`).
 * An org with no system role at all predates the flag, and there a name is no authority: the one role
 * named Client is it only while every other role carries a seeded name (Member, Dispatcher, Admin), so
 * no role could be the Client renamed. Beside any other name, or two named Client, none is placed: the
 * caution Repair's flag step applies to a flagged org (planSystemFlags), never a guess by name.
 *
 * Unplaced, every Client gate fails closed: it refuses, or reads the caller as a Client where that
 * is the narrower answer (lib/db/common.ts isClientCaller).
 *
 * The writers that could move it plan here by the same rule: the seeder's roles step (planSeedRoles)
 * and Repair's flag step (planSystemFlags) never write the Client by name where another role may be
 * it renamed, and Repair says why in words when it is still unplaced (clientUnplacedWords).
 */

export interface PlaceableRole {
    id: number;
    name: string | null;
    is_system?: boolean | null;
}

export type ClientUnplacedReason = 'no_roles' | 'none' | 'ambiguous';

export type ClientPlacement =
    | { placed: { id: number; name: string } }
    | { unplaced: ClientUnplacedReason };

const OTHER_SEEDED = ['member', 'dispatcher', 'admin'] as const;
const SYSTEM_ROLE_SLOTS = 4;

const nameOf = (r: PlaceableRole): string => (typeof r.name === 'string' ? r.name.trim().toLowerCase() : '');
const placed = (r: PlaceableRole): ClientPlacement => ({ placed: { id: r.id, name: typeof r.name === 'string' ? r.name : '' } });

export type SeededSlot = 'client' | 'member' | 'dispatcher' | 'admin';
const SEEDED: readonly SeededSlot[] = ['client', ...OTHER_SEEDED];
const isSeededName = (r: PlaceableRole): boolean => (SEEDED as readonly string[]).includes(nameOf(r));

export function placeClientRole(roles: ReadonlyArray<PlaceableRole>): ClientPlacement {
    if (roles.length === 0) return { unplaced: 'no_roles' };
    const system = roles.filter((r) => r.is_system === true);
    const pool = system.length > 0 ? system : roles;
    const named = pool.filter((r) => nameOf(r) === 'client');
    if (named.length > 1) return { unplaced: 'ambiguous' };
    if (named.length === 1) {
        // Before the flag the name is no authority while another role could be the Client renamed.
        const certain = system.length > 0 || roles.every((r) => r.id === named[0].id || isSeededName(r));
        return certain ? placed(named[0]) : { unplaced: 'none' };
    }
    if (system.length !== SYSTEM_ROLE_SLOTS) return { unplaced: 'none' };
    if (!OTHER_SEEDED.every((n) => system.filter((r) => nameOf(r) === n).length === 1)) return { unplaced: 'none' };
    const left = system.find((r) => !(OTHER_SEEDED as readonly string[]).includes(nameOf(r)));
    return left ? placed(left) : { unplaced: 'none' };
}

export interface PlacedRole { id: number; name: string }

/** The four seeded slots. A slot that cannot be told is undefined, so its callers refuse or skip. */
export interface SystemRoleSlots {
    client?: PlacedRole;
    member?: PlacedRole;
    dispatcher?: PlacedRole;
    admin?: PlacedRole;
}

const SLOT_SEED_INDEX = { member: 1, dispatcher: 2, admin: 3 } as const;
const asPlaced = (r: PlaceableRole): PlacedRole => ({ id: r.id, name: typeof r.name === 'string' ? r.name : '' });
const rawName = (r: PlaceableRole): string => (typeof r.name === 'string' ? r.name : '');

/**
 * The Member, Dispatcher and Admin slots beside the placed Client, from an org's roles in id order (getSystemRoles reads the
 * is_system roles when there are four or more, otherwise every role).
 *  - By name first, in every shape: a slot is the first role of the pool carrying the slot's own name, in any id order.
 *  - Position only for a slot no role of the pool names, and only beside a placed Client: the seed order among the system
 *    roles (Member 2nd, Dispatcher 3rd, Admin 4th), or among every role in an org without four system roles.
 * A slot never lands on the placed Client role, never on a role that carries another seeded name, and never on a role
 * another slot holds, so a renamed Admin set with a lower id than the Member never becomes the Member slot. While the
 * Client cannot be placed there is no Client role to step around, and any role without a seeded name may be the renamed
 * Client: a slot is then only a role carrying the slot's own name. Elsewhere it is undefined, so Repair's every-permission
 * sync, its Admin promotion, its role-less members and the staff and command audiences skip it rather than aim at a Client.
 */
export function placeSystemRoleSlots(roles: ReadonlyArray<PlaceableRole>): SystemRoleSlots {
    const placement = placeClientRole(roles);
    const client = 'placed' in placement ? placement.placed : undefined;
    const system = roles.filter((r) => r.is_system === true);
    const pool = system.length >= SYSTEM_ROLE_SLOTS ? system : roles;
    const taken = new Set<number>(client ? [client.id] : []);
    const slots: SystemRoleSlots = { client };
    for (const slot of OTHER_SEEDED) {
        const byName = pool.find((r) => nameOf(r) === slot && !taken.has(r.id));
        if (!byName) continue;
        taken.add(byName.id);
        slots[slot] = asPlaced(byName);
    }
    if (!client) return slots;
    for (const slot of OTHER_SEEDED) {
        if (slots[slot] || pool.some((r) => nameOf(r) === slot)) continue;
        const candidate = pool[SLOT_SEED_INDEX[slot]];
        if (candidate === undefined || taken.has(candidate.id) || isSeededName(candidate)) continue;
        taken.add(candidate.id);
        slots[slot] = asPlaced(candidate);
    }
    return slots;
}

/**
 * The most roles a seed or a Repair reads to judge an org's shape (`.limit(ROLE_READ_CAP + 1)`). An org with more cannot be
 * read whole, and neither then writes anything it would have had to judge: no seeded row, no flag, no grant to a role that exists.
 */
export const ROLE_READ_CAP = 500;

/** A seeded slot's name as the seeder writes it (lib/db/seeder.ts systemRoleSeedRows). */
export const SEEDED_ROLE_NAME: Readonly<Record<SeededSlot, string>> = { client: 'Client', member: 'Member', dispatcher: 'Dispatcher', admin: 'Admin' };

export interface SeedRolesPlan {
    /** The seeded slots to insert, in seed order (a new org: all four). */
    insert: SeededSlot[];
    /** Whether the inserted rows carry the flag: yes in a new org or one with system roles; no in one from before the flag. */
    insertSystem: boolean;
    /** Existing roles that take their slot's default grants: the placed slot, and only where it carries its own seeded name. */
    grant: Partial<Record<SeededSlot, number>>;
    /** Seeded slots the org lacks that the seed left out: some role carries another name and may be that one renamed. */
    withheld: SeededSlot[];
}

/**
 * What seedNewOrganization does to an org's roles, from the roles it read (id order). A new org (no roles) gets the four
 * seeded rows. Once an org has roles the seed never writes a role that exists (no flag, no rename), never inserts a row of a
 * name a role carries (trimmed, any case), and inserts a missing seeded name only while every role carries one of the four
 * names: a role carrying any other name may be that seeded role renamed (a renamed Client above all), and a fresh row beside
 * it would take its place. Default grants go to the inserted rows and to the existing placed slots that carry their own
 * name, never to a custom set that merely shares a seeded name, never to a renamed slot. In an org from before the flag the
 * rows it inserts stay unflagged, so the seed never changes where the Client is placed; Repair flags them by name.
 * `complete` false (more roles than ROLE_READ_CAP) writes nothing that needs the whole list.
 */
export function planSeedRoles(existing: ReadonlyArray<PlaceableRole>, complete = true): SeedRolesPlan {
    if (existing.length === 0 && complete) return { insert: [...SEEDED], insertSystem: true, grant: {}, withheld: [] };
    const present = new Set(existing.map(nameOf));
    const missing = SEEDED.filter((s) => !present.has(s));
    const anyOtherName = !complete || existing.some((r) => !isSeededName(r));
    const grant: Partial<Record<SeededSlot, number>> = {};
    if (complete) {
        const slots = placeSystemRoleSlots(existing);
        for (const s of SEEDED) {
            const p = slots[s];
            if (p && nameOf(p) === s) grant[s] = p.id;
        }
    }
    return {
        insert: anyOtherName ? [] : missing,
        insertSystem: existing.some((r) => r.is_system === true),
        grant,
        withheld: anyOtherName ? missing : [],
    };
}

export interface SystemFlagPlan {
    /** Role ids to flag is_system. */
    flag: number[];
    /** A role named Client left unflagged, with the names of the roles that may be the renamed Client instead. */
    clientWithheld?: { id: number; name: string; mayBe: string[] };
    /** Why nothing was flagged at all, when that is the answer. */
    refused?: 'incomplete';
}

/**
 * Repair's flag step (lib/db/system.ts repairDatabase), from every role of the org (id order). A seeded name is flagged on
 * an unflagged role carrying it only while no system role carries it and no slot the system roles place holds it, and only
 * when one unflagged role carries it. Member, Dispatcher and Admin go by that rule. The Client by name is stricter:
 *  - the Client already placed (an org from before the flag places the one role named Client only while every other role
 *    carries a seeded name): that same role is flagged with the rest, so the placement stays where it is;
 *  - unplaced: the role named Client is flagged only when every other role carries a seeded name, so no role could be the
 *    renamed Client. Otherwise it is left as it is (`clientWithheld`, with the roles that may be the renamed Client), and the
 *    Client stays unplaced: every Client gate fails closed until it is resolved.
 * So a placed Client stays on the same role: a name the system roles carry or place is never flagged again, and the one
 * unflagged role the runtime places is flagged with the rest. A role with a lower id than that Client is never flagged, so
 * the first system role by id stays the Client (the slot-0 rule). An incomplete read flags nothing.
 */
export function planSystemFlags(roles: ReadonlyArray<PlaceableRole>, complete = true): SystemFlagPlan {
    if (!complete) return { flag: [], refused: 'incomplete' };
    const system = roles.filter((r) => r.is_system === true);
    const carried = new Set(system.map(nameOf));
    if (system.length >= SYSTEM_ROLE_SLOTS) {
        const slots = placeSystemRoleSlots(system);
        for (const s of SEEDED) if (slots[s]) carried.add(s);
    }
    const unflagged = roles.filter((r) => r.is_system !== true && isSeededName(r) && !carried.has(nameOf(r)));
    const once = unflagged.filter((r) => unflagged.filter((x) => nameOf(x) === nameOf(r)).length === 1);
    const flag = once.filter((r) => nameOf(r) !== 'client').map((r) => r.id);
    const candidate = once.find((r) => nameOf(r) === 'client');
    const before = placeClientRole(roles);
    let clientWithheld: SystemFlagPlan['clientWithheld'];
    if (candidate) {
        const mayBe = roles.filter((r) => r.id !== candidate.id && !isSeededName(r)).map(rawName);
        if ('placed' in before ? before.placed.id === candidate.id : mayBe.length === 0) flag.push(candidate.id);
        else if (!('placed' in before)) clientWithheld = { id: candidate.id, name: rawName(candidate), mayBe };
    }
    // The slot-0 rule: the operator reads the first system role by id as the Client once an org has four
    // (lib/db/platform.ts resolveClientRole, mirrored in SQL). With the Client flagged here or already a placed system role,
    // a seeded set with a lower id stays unflagged (found by name, as before the flag), so no flag puts a role ahead of the
    // Client: otherwise that tool would take Member for the Client and strip it to the Client baseline.
    const clientId = candidate && flag.includes(candidate.id) ? candidate.id
        : 'placed' in before && system.some((r) => r.id === before.placed.id) ? before.placed.id : undefined;
    const kept = clientId === undefined ? flag : flag.filter((id) => id >= clientId);
    return clientWithheld ? { flag: kept, clientWithheld } : { flag: kept };
}

const quoted = (names: ReadonlyArray<string>): string => {
    const shown = names.slice(0, 4).map((n) => `"${n.trim()}"`);
    const more = names.length - shown.length;
    if (more > 0) return `${shown.join(', ')} and ${more} more`;
    if (shown.length <= 1) return shown.join('');
    return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
};

/**
 * Repair's words when the Client still cannot be placed after it ran (empty when it can): what it could not place and why,
 * from the org's roles as Repair left them and its flag plan. No em dash: the console shows it as written.
 */
export function clientUnplacedWords(roles: ReadonlyArray<PlaceableRole>, plan?: SystemFlagPlan): string {
    const placement = placeClientRole(roles);
    if ('placed' in placement) return '';
    const system = roles.filter((r) => r.is_system === true);
    const pool = system.length > 0 ? system : roles;
    let why: string;
    if (plan?.refused === 'incomplete') why = `this org has more than ${ROLE_READ_CAP} permission sets, too many to check`;
    else if (placement.unplaced === 'no_roles') why = 'this org has no permission sets';
    else if (placement.unplaced === 'ambiguous') why = `${quoted(pool.filter((r) => nameOf(r) === 'client').map(rawName))} each claim to be the built-in Client set`;
    else if (plan?.clientWithheld) {
        why = `the set named "${plan.clientWithheld.name.trim()}" was left as an ordinary set, because ${quoted(plan.clientWithheld.mayBe)} may be the built-in Client set renamed`;
    } else {
        const unnamed = pool.filter((r) => !isSeededName(r)).map(rawName);
        why = unnamed.length > 1
            ? `no built-in set is named Client, and the built-in sets do not show which of ${quoted(unnamed)} is the Client set renamed`
            : unnamed.length === 1
                ? `no built-in set is named Client, and the built-in sets do not show whether ${quoted(unnamed)} is the Client set renamed`
                : 'no built-in set is named Client';
    }
    return `Repair could not identify this org's Client set: ${why}. Until it is identified, every member is treated as a Client and kept out of what Clients cannot use. Whoever runs this server can mark the right set.`;
}

/** The placed role, or undefined when it cannot be placed. */
export function seededClientRole(roles: ReadonlyArray<PlaceableRole>): { id: number; name: string } | undefined {
    const p = placeClientRole(roles);
    return 'placed' in p ? p.placed : undefined;
}

/** The placed role's id, or null. */
export function placedClientIdOf(roles: ReadonlyArray<PlaceableRole>): number | null {
    return seededClientRole(roles)?.id ?? null;
}
