import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

// A degraded boot in an OPEN tab (a session check after the stream ends, a role sync, a save's own read) takes nothing the tab
// holds for its member; the stand-ins are for a boot that brings a tab that holds nothing. DataCore, Members, Operations, Data
// and Session are real; the other slices are stubs and the API answers what each case says.

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

const api = vi.hoisted(() => ({ boot: {} as Record<string, unknown> }));
vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: async () => ({}),
        getInitialState: async () => api.boot,
    },
}));
vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({ setIsTogglingDuty: () => undefined, addToast: () => undefined, playSound: () => undefined, setOperationAlert: () => undefined }),
}));

/** A recording function for any property: DataContext only calls setters on these. */
const stub = () => {
    const cache = new Map<string, ReturnType<typeof vi.fn>>();
    return new Proxy({}, {
        get(_t, prop: string) {
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            if (!cache.has(prop)) cache.set(prop, vi.fn());
            return cache.get(prop);
        },
    });
};
for (const name of ['Config', 'Intel', 'HR', 'Warehouse', 'Fleet', 'Government', 'Requests', 'Announcements', 'Finances', 'Quartermaster']) {
    const value = stub();
    vi.doMock(`../contexts/${name}Context`, () => ({ [`use${name}`]: () => value }));
}

const { DataCoreProvider } = await import('../contexts/DataCoreContext');
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { OperationsProvider, useOperations } = await import('../contexts/OperationsContext');
const { DataProvider } = await import('../contexts/DataContext');
const { SessionProvider, useSession } = await import('../contexts/SessionContext');

const iso = (offsetMs: number) => new Date(Date.parse('2026-11-25T10:00:00.000Z') + offsetMs).toISOString();
const shift = (userId: number) => ({
    id: `shift-${userId}`, userId, capability: 'Medical', startedAt: iso(-60_000), endsAt: iso(3 * 60 * 60_000), toppedUpAt: null,
    endedAt: null, endedReason: null, clearedBy: null, state: 'available',
});
const user = (id: number) => ({
    id, discordId: '', name: `Member ${id}`, avatarUrl: '', rsiHandle: `m${id}`, role: 'Member', roleId: 3, reputation: 0,
    isDuty: false, permissions: ['operations:view'], createdAt: '', timezone: 'UTC',
});
/** As api/query.ts answers it (bootBeside holds the body). */
const degraded = (id = 5) => ({
    config: { buildVersion: 'x' }, needsSetup: false, currentUser: user(id),
    duty: { mode: 'availability', onDutyCount: 0, shifts: [], unknown: true }, operationsUnread: true, rosterUnread: true,
    error: 'Database Connection Error',
});
const BOOT = {
    currentUser: user(5), users: [user(5), user(6)], usersMeta: { cap: 5000, returned: 2, saturated: false, oldestIncludedAt: null }, ranks: [],
    onDutyCount: 2, dutyMode: 'availability', duty: { mode: 'availability', onDutyCount: 2, shifts: [shift(5), shift(6)] },
    operations: [{ id: 'op-1', title: 'Alpha', status: 'Scheduled' }], operationTemplates: [],
};

let h: { members: ReturnType<typeof useMembers>; session: ReturnType<typeof useSession>; ops: ReturnType<typeof useOperations> };
const Probe: React.FC = () => {
    const members = useMembers();
    const session = useSession();
    const ops = useOperations();
    React.useLayoutEffect(() => { h = { members, session, ops }; }, [members, session, ops]);
    return <span data-testid="init">{String(session.isInitialized)}</span>;
};
const openOn = async (body: Record<string, unknown>) => {
    api.boot = body;
    render(
        <DataCoreProvider><MembersProvider><OperationsProvider><DataProvider><SessionProvider><Probe /></SessionProvider></DataProvider></OperationsProvider></MembersProvider></DataCoreProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('init').textContent).toBe('true'));
};
const check = async (body: Record<string, unknown>) => {
    api.boot = body;
    await act(async () => { await h.session.refreshUser(); });
};
const held = () => ({
    mine: h.members.myShift?.id ?? null, shifts: h.members.shifts.length, count: h.members.onDutyCount, dutyUnknown: h.members.dutyUnknown,
    roster: h.members.rosterState, users: h.members.allUsers.length, opsUnavailable: h.ops.operationsUnavailable, ops: h.ops.operations.length,
});
const WHOLE = { mine: 'shift-5', shifts: 2, count: 2, dutyUnknown: false, roster: 'loaded', users: 2, opsUnavailable: false, ops: 1 };
const NOTHING_READ = { dutyUnknown: true, roster: 'missing', opsUnavailable: true };

beforeEach(() => { rt.channels = []; window.history.replaceState({}, '', '/'); vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('a degraded boot in an open tab', () => {
    it('over what the tab holds for its member, nothing is taken: the shift, the board, the roster and the operations stand', async () => {
        await openOn(BOOT);
        expect(held()).toEqual(WHOLE);
        await check(degraded());
        expect(held()).toEqual(WHOLE);
        expect(h.session.currentUser?.id).toBe(5);
        // And again, then a boot that answers lands as ever.
        await check(degraded());
        expect(held()).toEqual(WHOLE);
        await check({ ...BOOT, duty: { mode: 'availability', onDutyCount: 1, shifts: [shift(6)] }, onDutyCount: 1 });
        expect(held()).toEqual({ ...WHOLE, mine: null, shifts: 1, count: 1 });
    });

    it('what was read since a first boot that was degraded stands too', async () => {
        await openOn(degraded());
        expect(held()).toMatchObject(NOTHING_READ);
        act(() => { h.ops.landOperations({ operations: BOOT.operations, operationTemplates: [] }); });
        expect(h.ops.operationsUnavailable).toBe(false);
        await check(degraded());
        expect(held()).toMatchObject({ ...NOTHING_READ, opsUnavailable: false, ops: 1 });
    });

    it('a member who signs in over a public boot, or as another member, is told it could not be read', async () => {
        await openOn({ currentUser: null, needsSetup: false });
        await check(degraded());
        expect(held()).toMatchObject(NOTHING_READ);
        cleanup();
        await openOn(BOOT);
        await check(degraded(6));
        expect(held()).toMatchObject(NOTHING_READ);
    });
});
