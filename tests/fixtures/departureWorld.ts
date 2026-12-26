// The row-store fake of the service client (./upliftRowStore) seeded with the roles org (./rolesEditorOrg), plus
// the pieces each test file's vi.mock factories hand out, so every file mocks the same way.
//   - `effect(name)`: a spy for a site the departure REUSES (seats, bill votes, bookings, leases, duty, crafting, the
//     count); each call lands in `world.effects`, so a test proves the departure went through the owning site;
//   - `fakeNotify`: one `notifications` row per recipient (`world.recipients` decides them), every input kept;
//   - `fakeResolve`: closes the matching open action rows (source, sourceId, kind action), every input kept.
// Seeded beyond the roles org: 122 a second Dispatcher (121's peer), 133 a live Admin (131 is banned in the fixture).
import { makeRowStore, type RowStore, type Row } from './upliftRowStore';
import { cappedPromoteRpc } from './cappedPromoteRpc';
import { seedRolesOrg, P, ROLE } from './rolesEditorOrg';
import type { NotifyInput, NotifyResult, ResolveInput } from '../../lib/db/notifications';

export const world = {
    store: null as unknown as RowStore,
    broadcasts: [] as Array<{ org: unknown; event: string; payload: unknown }>,
    effects: [] as Array<{ fn: string; args: unknown[] }>,
    /** Effects that throw when called (a failed side effect must not undo the claim). */
    failing: new Set<string>(),
    notifies: [] as NotifyInput[],
    resolves: [] as ResolveInput[],
    /** Who a notify reaches: a permission audience answers these ids, a users audience its own list. */
    holders: {} as Record<string, number[]>,
};

let nextNotification = 1;

/** A fresh org (getSystemRoles caches per org) with the roles fixture and the two extra members. */
export function resetWorld(org: string): RowStore {
    const store = makeRowStore();
    seedRolesOrg(store, org);
    const extra = (id: number, role_id: number, more: Row = {}): Row => ({
        id, organization_id: org, role_id, name: `Discord ${id}`, display_name: null, discord_id: `99887766${id}`,
        deleted_at: null, departed_at: null, unit_id: null, rsi_handle: `Handle${id}`, avatar_url: `https://cdn.example/${id}.png`, ...more,
    });
    store.tables.users.push(extra(122, 12), extra(133, 13));
    // The Dispatcher set holds every Member grant, as the seeded sets do (DISPATCHER_DEFAULT_PERMS covers
    // MEMBER_DEFAULT_PERMS): giving the Member set is judged by the not_held rule (assertSetGrantsHeld).
    for (const permission_id of [P.toggleDuty, P.intelViewClearance]) store.tables.role_permissions.push({ role_id: ROLE.dispatcher, permission_id });
    for (const u of store.tables.users) {
        u.departed_at ??= null;
        u.unit_id ??= null;
    }
    store.tables.notifications = [];
    world.store = store;
    world.broadcasts = [];
    world.effects = [];
    world.failing = new Set();
    world.notifies = [];
    world.resolves = [];
    world.holders = {};
    return store;
}

export const effect = (fn: string) => async (...args: unknown[]): Promise<number> => {
    world.effects.push({ fn, args });
    if (world.failing.has(fn)) throw new Error(`${fn} failed`);
    return 0;
};

export const called = (fn: string) => world.effects.filter((e) => e.fn === fn).map((e) => e.args);

export async function fakeNotify(input: NotifyInput): Promise<NotifyResult> {
    world.notifies.push(input);
    const to = input.to as { permission?: string; users?: number[] };
    const audience = to.permission ? (world.holders[to.permission] ?? []) : (to.users ?? []);
    const exclude = new Set(input.excludeUserIds ?? []);
    const recipientIds = audience.filter((id) => !exclude.has(id));
    const notificationIds: number[] = [];
    for (const userId of recipientIds) {
        const id = nextNotification++;
        world.store.tables.notifications.push({
            id, organization_id: input.organizationId, user_id: userId, type: input.type, kind: input.kind,
            category: input.category, source: input.source ?? null, source_id: input.sourceId ?? null, resolved_at: null,
        });
        notificationIds.push(id);
    }
    return { recipientIds, notificationIds };
}

export async function fakeResolve(input: ResolveInput): Promise<number> {
    world.resolves.push(input);
    let n = 0;
    for (const r of world.store.tables.notifications) {
        if (r.organization_id === input.organizationId && r.source === input.source && r.source_id === input.sourceId
            && r.kind === 'action' && r.resolved_at === null) {
            r.resolved_at = '2026-10-17T00:00:00.000Z';
            n++;
        }
    }
    return n;
}

/** The open action rows of one subject. */
export const openOwed = (source: string, sourceId: string) =>
    world.store.tables.notifications.filter((r) => r.source === source && r.source_id === sourceId && r.kind === 'action' && r.resolved_at === null);

// Migration 032's capped promote over the store (tests/fixtures/cappedPromoteRpc.ts).
const rpc = cappedPromoteRpc(() => world.store.tables as Record<string, Row[]>);

export const supabaseServerMock = () => ({
    supabase: {
        from: (t: string) => (world.store.client as unknown as { from: (t: string) => unknown }).from(t),
        rpc: (fn: string, args: Row) => rpc(fn, args),
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
});

export const user = (id: number) => world.store.tables.users.find((u) => u.id === id) as Row;
