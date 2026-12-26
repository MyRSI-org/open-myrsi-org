// The Events EA world (tests/events*.test.ts): one org with a unit tree, its members and system roles, over the PostgREST
// fake in ./eventsDb. Each suite mocks the modules lib/db/events.ts talks to with the recorders here:
//   vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
//   vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
//   vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
//   vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
//   vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
//   vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());
import { resetDb, db, type Row } from './eventsDb';
import { cache } from '../../lib/cache';

export const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const ALLY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const ONE_WAY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const WITHHELD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
export const SUSPENDED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
export const OPS_OFF = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

/** Roles: 1 Client, 2 Member, 3 Dispatcher, 4 Admin (all is_system, the seed order). */
export const CLIENT_ROLE = 1;
/** Units: 10 at the top; 11 and 12 under it; 13 under 11. */
export const U = { top: 10, a: 11, b: 12, aa: 13 } as const;
/** Members: 100 in 10, 101 in 11, 102 in 12, 103 in 13, 104 in none, 105 a manager, 106 a Client, 107 deleted (was in 11). */
export const M = { top: 100, a: 101, b: 102, aa: 103, none: 104, manager: 105, client: 106, gone: 107 } as const;

export interface NotifyCall { [k: string]: unknown; to: Record<string, unknown>; push: unknown; title: string; body?: string }
export const rec = {
    notifies: [] as NotifyCall[],
    notifyThrows: false,
    announcements: [] as Array<{ org: string; category: string; line: string; link: string | null }>,
    announcementOutcome: 'no_channel' as string,
    holders: [] as number[],
    /** The operations:manage holder list (default: the manager). */
    managers: [] as number[],
    /** The operations:view holder list was cut (past its cap, or its office half unread): `holders` is only its first part. */
    saturated: false,
    /** Members whose own check (userHoldsPermission) says they hold the permission asked; others do not. */
    holdsOnOwn: new Map<string, Set<number>>(),
    /** Members whose own check fails. */
    ownCheckThrows: new Set<number>(),
    /** Every own check asked: `<permission>:<member>`. */
    ownChecks: [] as string[],
    granted: [] as string[],
    received: [] as string[],
    withheld: new Set<string>(),
    withheldThrows: false,
};

export const future = (hours: number): string => new Date(Date.now() + hours * 3_600_000).toISOString();

let seq = 0;
export const uuid = (): string => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`;

/** An event row of this org (defaults: an org event an hour from now, posted by the manager). */
export function eventRow(over: Row = {}): Row {
    return {
        id: uuid(), organization_id: ORG, kind: 'event', title: 'Pub night', starts_at: future(1), place_label: 'Port Olisar',
        audience: 'org', unit_id: null, on_public_page: false, posted_by: M.manager, posted_at: future(-1), updated_at: future(-1),
        cancelled_at: null, cancelled_by: null, patch_label: null, offer_state: null, era_id: null, ...over,
    };
}

export function resetWorld(extra: Record<string, Row[]> = {}): void {
    cache.clear();
    rec.notifies = [];
    rec.notifyThrows = false;
    rec.announcements = [];
    rec.announcementOutcome = 'no_channel';
    rec.holders = [M.top, M.a, M.b, M.aa, M.none, M.manager];
    rec.managers = [M.manager];
    rec.saturated = false;
    rec.holdsOnOwn = new Map();
    rec.ownCheckThrows = new Set();
    rec.ownChecks = [];
    rec.granted = [];
    rec.received = [];
    rec.withheld = new Set();
    rec.withheldThrows = false;
    const user = (id: number, unit: number | null, role = 2, deleted: string | null = null): Row =>
        ({ id, organization_id: ORG, unit_id: unit, role_id: role, deleted_at: deleted });
    resetDb({
        organizations: [{ id: ORG, name: 'Home', features: {}, suspended_at: null }],
        roles: [1, 2, 3, 4].map((id) => ({ id, organization_id: ORG, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 1], is_system: true })),
        units: [
            { id: U.top, organization_id: ORG, parent_unit_id: null },
            { id: U.a, organization_id: ORG, parent_unit_id: U.top },
            { id: U.b, organization_id: ORG, parent_unit_id: U.top },
            { id: U.aa, organization_id: ORG, parent_unit_id: U.a },
        ],
        users: [
            user(M.top, U.top), user(M.a, U.a), user(M.b, U.b), user(M.aa, U.aa), user(M.none, null), user(M.manager, null, 3),
            user(M.client, null, CLIENT_ROLE), user(M.gone, U.a, 2, '2026-01-01T00:00:00.000Z'),
        ],
        ...extra,
    });
}

export const viewer = (id: number, ...perms: string[]) => ({ id, permissions: perms.length ? perms : ['operations:view'] });
export const manager = () => viewer(M.manager, 'operations:view', 'operations:create', 'operations:manage');

export const notificationsMock = () => ({
    notify: async (input: NotifyCall) => {
        rec.notifies.push(input);
        if (rec.notifyThrows) throw new Error('notify down');
        return { recipientIds: [], notificationIds: [] };
    },
});
export const roomsMock = () => ({
    postAnnouncementToRoom: async (org: string, category: string, a: { line: string; link: string | null }) => {
        rec.announcements.push({ org, category, line: a.line, link: a.link });
        return rec.announcementOutcome;
    },
});
export const holdersMock = () => ({
    HOLDER_CAP_MAX: 2000,
    usersHoldingPermission: async (org: string, permission: string) => {
        if (org === ORG && permission === 'operations:manage') return { ids: [...rec.managers], saturated: rec.saturated };
        if (org !== ORG || permission !== 'operations:view') throw new Error(`holders: unexpected ${org} ${permission}`);
        return { ids: [...rec.holders], saturated: rec.saturated };
    },
    userHoldsPermission: async (org: string, userId: number, permission: string) => {
        if (org !== ORG) throw new Error(`own check: unexpected ${org}`);
        rec.ownChecks.push(`${permission}:${userId}`);
        if (rec.ownCheckThrows.has(userId)) throw new Error('own check down');
        return rec.holdsOnOwn.get(permission)?.has(userId) ?? false;
    },
});
export const termsMock = () => ({
    partnersWithTerm: async (org: string, kind: string, direction: 'granted' | 'received') => {
        if (org !== ORG || kind !== 'joint_ops') throw new Error(`terms: unexpected ${org} ${kind}`);
        return [...(direction === 'granted' ? rec.granted : rec.received)];
    },
    partnersWithTermBoth: async (org: string, kind: string) => {
        if (org !== ORG || kind !== 'joint_ops') throw new Error(`terms: unexpected ${org} ${kind}`);
        return { granted: [...rec.granted], received: [...rec.received] };
    },
});
export const partnersMock = () => ({
    orgsWithheldFrom: async (_org: string, _viewer: unknown, ids: readonly string[]) => {
        if (rec.withheldThrows) throw new Error('withheld read down');
        return new Set(ids.filter((id) => rec.withheld.has(id)));
    },
});

export { db };
