import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// usersMeta lands on the client WITH its list, or not at all
// =============================================================================
// MembersContext, OperationsContext, DataContext and DataCoreContext are REAL; the other feature
// contexts DataContext composes are Proxy stubs (the tests/requestsContext.test.tsx shape).
// The boot bundle and `main` carry it in, through applyStateData → each context's slice setter.
// Rules pinned: land only beside the rows; a payload without the rows leaves the meta alone,
// EXCEPT a roster read (`main` / the boot bundle) that came without its roster — the rows stay,
// the meta goes to null; malformed ⇒ null; extras are dropped (pickListMeta rebuilds four keys).

const api = vi.hoisted(() => ({
    fetched: [] as string[],
    subsets: {} as Record<string, unknown>,
}));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: async (subset: string) => { api.fetched.push(subset); return api.subsets[subset] ?? {}; },
        getInitialState: async () => ({}),
        getServiceRequest: async () => null,
    },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => {}, playSound: () => {} }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, role: 'Member' }, hasPermission: () => true }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: () => {}, viewRequestDetails: () => {}, setSelectedBulletin: () => {} }),
}));

const stub = (fixed: Record<string, unknown> = {}) => {
    const cache = new Map<string, ReturnType<typeof vi.fn>>();
    return new Proxy({}, {
        get(_t, prop: string) {
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            if (prop in fixed) return fixed[prop];
            if (!cache.has(prop)) cache.set(prop, vi.fn());
            return cache.get(prop);
        },
    });
};
const FIXED: Record<string, Record<string, unknown>> = {
    ConfigContext: { brandingConfig: {} },
    HRContext: { hrApplicants: [] },
    IntelContext: { activeBulletins: [] },
    GovernmentContext: { governmentElections: [], governmentsFeatureConfig: null },
    RequestsContext: { hydratedServiceRequests: [] },
};
for (const ctx of [
    'ConfigContext', 'IntelContext', 'HRContext', 'WarehouseContext', 'FleetContext',
    'GovernmentContext', 'AnnouncementsContext', 'FinancesContext', 'QuartermasterContext',
    'RequestsContext',
]) {
    const hook = 'use' + ctx.replace('Context', '');
    const value = stub(FIXED[ctx]);
    vi.doMock(`../contexts/${ctx}`, () => ({ [hook]: () => value }));
}

const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { OperationsProvider, useOperations } = await import('../contexts/OperationsContext');
const { DataProvider, useData } = await import('../contexts/DataContext');

type Handle = {
    members: ReturnType<typeof useMembers>;
    ops: ReturnType<typeof useOperations>;
    data: ReturnType<typeof useData>;
    core: ReturnType<typeof useDataCore>;
};
let h: Handle;

const Probe: React.FC = () => {
    const members = useMembers();
    const ops = useOperations();
    const data = useData();
    const core = useDataCore();
    React.useEffect(() => { h = { members, ops, data, core }; }, [members, ops, data, core]);
    return null;
};

async function mount(bundle?: Record<string, unknown>) {
    render(
        <DataCoreProvider>
            <MembersProvider>
                <OperationsProvider>
                    <DataProvider><Probe /></DataProvider>
                </OperationsProvider>
            </MembersProvider>
        </DataCoreProvider>,
    );
    if (bundle) await act(async () => { h.data.setStateFromData(bundle); });
    api.fetched = [];
}

const USERS_META = { cap: 10_000, returned: 2, saturated: false, oldestIncludedAt: null };
const users = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }];

beforeEach(() => {
    api.fetched = []; api.subsets = {};
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('usersMeta — MembersContext lands it only WITH the roster', () => {
    it('null before anything lands; the boot bundle lands roster + meta together', async () => {
        await mount();
        expect(h.members.usersMeta).toBeNull();
        await act(async () => { h.data.setStateFromData({ users, usersMeta: USERS_META }); });
        expect(h.members.allUsers).toHaveLength(2);
        expect(h.members.usersMeta).toEqual(USERS_META);
    });

    it('a payload with no `users` leaves the meta alone (a stray usersMeta is not believed)', async () => {
        await mount({ users, usersMeta: USERS_META });
        await act(async () => { h.core.applyStateData({ usersMeta: { ...USERS_META, saturated: true }, syncedDiscordRoles: [] }); });
        expect(h.members.usersMeta).toEqual(USERS_META);
    });

    it('new rows never pair with an old meta: rows without a meta (or a malformed one) land null', async () => {
        await mount({ users, usersMeta: USERS_META });
        await act(async () => { h.data.setStateFromData({ users }); });
        expect(h.members.usersMeta).toBeNull();
        await act(async () => { h.data.setStateFromData({ users, usersMeta: { ...USERS_META, returned: 'two' } }); });
        expect(h.members.usersMeta).toBeNull();
    });

    // lib/db.ts getMainState on a failed roster read: every other `main` key, and NEITHER roster key.
    const MAIN_WITHOUT_ROSTER = { ranks: [{ id: 1, name: 'Captain' }], units: [], dutyMode: 'availability', onDutyCount: 0 };

    it('a `main` refetch whose roster read failed keeps the rows, but no longer claims them complete', async () => {
        await mount({ users, usersMeta: USERS_META, ranks: [] });
        expect(h.members.usersMeta).toEqual(USERS_META);
        api.subsets.main = MAIN_WITHOUT_ROSTER;
        await act(async () => { await h.data.refreshMainState(); });
        expect(api.fetched).toEqual(['main']);
        expect(h.members.allUsers).toHaveLength(2);
        expect(h.members.usersMeta).toBeNull();

        // The next good read lands both again.
        api.subsets.main = { ...MAIN_WITHOUT_ROSTER, users, usersMeta: USERS_META };
        await act(async () => { await h.data.refreshMainState(); });
        expect(h.members.usersMeta).toEqual(USERS_META);
    });

    it('a roster read that failed beside its ranks says so itself: the roster is missing, not still on its way', async () => {
        await mount({ rosterUnread: true, units: [], dutyMode: 'availability', onDutyCount: 0 });
        expect(h.members.rosterState).toBe('missing');
        await act(async () => { h.data.setStateFromData({ users, usersMeta: USERS_META }); });
        expect(h.members.rosterState).toBe('loaded');
    });

    it('a list left off the answer keeps the one held, and a duty reading left off keeps its own', async () => {
        const LISTS = {
            ranks: [{ id: 1, name: 'Captain' }], units: [{ id: 2, name: 'Wing' }], roles: [{ id: 3, name: 'Member' }],
            specializationTags: [{ id: 4, name: 'Gunner' }], certifications: [{ id: 5, name: 'Medic' }], commendations: [{ id: 6, name: 'Star' }],
            syncedDiscordRoles: [{ id: '7', name: 'Crew' }], rankMappings: { 7: '1' }, roleMappings: { 7: '3' },
        };
        await mount({ users, usersMeta: USERS_META, ...LISTS, dutyMode: 'off', onDutyCount: 4 });
        api.subsets.main = { users, usersMeta: USERS_META, duty: { mode: 'availability', onDutyCount: 0, shifts: [], unknown: true } };
        await act(async () => { await h.data.refreshMainState(); });
        const held = h.members as unknown as Record<string, unknown>;
        for (const [key, value] of Object.entries(LISTS)) expect(held[key], key).toEqual(value);
        expect(h.members.dutyUnknown).toBe(true);
        expect(h.members.dutyMode).toBe('off');
        // An empty list that was read is the org's.
        await act(async () => { h.data.setStateFromData({ users, usersMeta: USERS_META, ranks: [], units: [] }); });
        expect(h.members.ranks).toEqual([]);
        expect(h.members.units).toEqual([]);
    });

    it('extras on a meta are dropped at the landing — exactly four keys', async () => {
        await mount({ users, usersMeta: { ...USERS_META, total: 4000, withheld: 12 } });
        expect(h.members.usersMeta).toEqual(USERS_META);
        expect(Object.keys(h.members.usersMeta ?? {}).sort()).toEqual(['cap', 'oldestIncludedAt', 'returned', 'saturated']);
    });
});

describe('Intelligence at sign-in', () => {
    it('the refresh the session and the signals run reads the live bulletins alone: no advisory board, no Index figures', async () => {
        await mount({});
        api.subsets['intel_bulletins&state=live&limit=100'] = { intelBulletins: [], intelBulletinsNext: null };
        await act(async () => { await h.data.refreshIntel(); });
        expect(api.fetched).toEqual(['intel_bulletins&state=live&limit=100']);
    });

    it('holds no warrants slice: a payload that carries one lands nowhere', async () => {
        await mount({ warrants: [{ id: 'w1' }], warrantsMeta: USERS_META });
        for (const held of [h.ops, h.data] as unknown as Array<Record<string, unknown>>) {
            for (const key of ['warrants', 'warrantsMeta', 'refreshWarrants', 'landWarrantsMeta']) expect(held).not.toHaveProperty(key);
        }
    });
});

describe('Units and ranks say whether a read has carried them', () => {
    it('neither has landed before a read carries it; a boot without them (a failed list is left off) lands neither', async () => {
        await mount({ users, usersMeta: USERS_META });
        expect(h.members.unitsLanded).toBe(false);
        expect(h.members.ranksLanded).toBe(false);
    });

    it('a read carrying them lands each, an empty list included; a later answer without them keeps what landed', async () => {
        await mount({ users, usersMeta: USERS_META, units: [], ranks: [{ id: 1, name: 'Captain' }] });
        expect(h.members.unitsLanded).toBe(true);
        expect(h.members.ranksLanded).toBe(true);
        expect(h.members.units).toEqual([]);
        await act(async () => { h.data.setStateFromData({ users, usersMeta: USERS_META }); });
        expect(h.members.unitsLanded).toBe(true);
        expect(h.members.ranks).toHaveLength(1);
    });

    it('a roster read (main) that carries the units lands them after a boot that did not', async () => {
        await mount({ users, usersMeta: USERS_META });
        api.subsets.main = { users, usersMeta: USERS_META, units: [{ id: 3, name: 'Wing' }], ranks: [] };
        await act(async () => { await h.data.refreshMainState(); });
        expect(h.members.unitsLanded).toBe(true);
        expect(h.members.ranksLanded).toBe(true);
    });
});
