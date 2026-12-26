import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';

// Fleet › Hulls with `unit=` in its address lists the hulls the unit-narrowed read sent (`fleet_register&unit=<id>`),
// never the org's list; the unit is a chip on the bar, named by the read, and Clear all drops it; the header's figures
// stay the whole register's; the narrowed read failing says so, never drawing the org's rows. The real FleetManagerView
// and HullsPage against mocked reads, keyed by the whole query.

const h = vi.hoisted(() => ({
    perms: new Set<string>(['fleet:manage_own', 'fleet:view']),
    query: {} as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    openFleet: vi.fn(),
    replaceFleet: vi.fn(),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), time: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Mira Sovik', organizationId: 'org-1', roleId: 4 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: vi.fn(), orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: 'hulls', fleetHull: null, fleetQuery: h.query, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [] }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const v = q in h.subsets ? h.subsets[q] : h.subsets[q.split('&')[0]];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');

const hull = (id: number, name: string) => ({
    id, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false,
    ship: { id: 1, name: 'Cutlass Red', manufacturer: 'Drake', role: 'Medical', career: null, size: 'Small', crewMin: 1, crewMax: 2, cargoCapacity: 0, imageUrl: null },
    name, claimLevel: 'pledged', condition: 'flyable', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'medical', size: 'small', archived: null, createdAt: '2026-01-01T00:00:00Z',
});
const register = (rows: unknown[], over: Record<string, unknown> = {}) => ({
    hulls: { status: 'ok', rows, hullsMeta: { cap: 10000, returned: rows.length, saturated: false, oldestIncludedAt: null } },
    funnel: { status: 'ok', onPaper: 9, shared: 5, keptPrivate: 4, flyableNow: 2, needWork: 0, bookedNow: 0, lent: 0, crewableTonight: 'not_assessed', exclusions: { archived: 0, departedOrClient: 0 }, bookedNowIds: [] },
    privateByCapability: { status: 'ok', counts: { medical: 4 } },
    ...over,
});
const ORG_ROWS = [hull(10, 'MERCY'), hull(11, 'PISCES'), hull(12, 'ALBATROSS'), hull(13, 'OXEN')];
const UNIT_ROWS = [hull(10, 'MERCY'), hull(11, 'PISCES')];

async function show() {
    window.localStorage.clear();
    const view = render(<FleetManagerView />);
    for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
    return view;
}

beforeEach(() => {
    h.query = {};
    h.reads = [];
    h.openFleet.mockReset();
    h.replaceFleet.mockReset();
    h.subsets = {
        fleet_register: register(ORG_ROWS),
        'fleet_register&unit=12': register(UNIT_ROWS, { unit: { id: 12, name: 'Rescue Wing' } }),
        fleet_berths: { berths: { status: 'ok', rows: [] }, unplaced: { status: 'ok', count: 0 } },
        fleet_groups: { groups: { status: 'ok', rows: [] }, unplaced: { status: 'ok', count: 0 } },
    };
});

describe('Hulls narrowed to a unit', () => {
    it('lists only the unit read\'s hulls, with the unit as a chip named by the read; the whole register lists every hull', async () => {
        h.query = { unit: 12 };
        await show();
        expect(h.reads).toContain('fleet_register&unit=12');
        const list = screen.getByTestId('hulls-list');
        expect(list).toHaveTextContent('MERCY');
        expect(list).toHaveTextContent('PISCES');
        expect(list).not.toHaveTextContent('ALBATROSS');
        expect(list).not.toHaveTextContent('OXEN');
        expect(screen.getAllByRole('button', { name: /Unit.*Rescue Wing/ }).length).toBeGreaterThan(0);
        // The register's figures are the whole register's, as on the list without the unit.
        expect(screen.getByTestId('fleet-page-hulls')).toHaveTextContent('Hulls on record: 9');
    });

    it('the whole register, with no unit, lists every hull and reads no unit', async () => {
        await show();
        expect(h.reads.some((q) => q.includes('unit='))).toBe(false);
        expect(screen.getByTestId('hulls-list')).toHaveTextContent('ALBATROSS');
        expect(screen.queryByRole('button', { name: /Unit.*Rescue Wing/ })).toBeNull();
    });

    it('Clear all drops the unit, the view kept', async () => {
        h.query = { unit: 12, by: 'owner' };
        await show();
        const clears = screen.getAllByRole('button', { name: /^Clear all/ });
        fireEvent.click(clears[0]);
        const last = [...h.replaceFleet.mock.calls, ...h.openFleet.mock.calls].map((c) => c[2]).filter(Boolean).pop() as Record<string, unknown>;
        expect(last).toEqual({ by: 'owner' });
    });

    it('a unit whose members fly nothing is the filter\'s empty list, never "No hulls registered yet" from the org\'s private count', async () => {
        h.query = { unit: 12 };
        const noPrivate = { funnel: { ...register([]).funnel, keptPrivate: 0 } };
        h.subsets.fleet_register = register(ORG_ROWS, noPrivate);
        h.subsets['fleet_register&unit=12'] = register([], { ...noPrivate, unit: { id: 12, name: 'Rescue Wing' } });
        await show();
        expect(screen.queryByTestId('hulls-empty')).toBeNull();
        expect(screen.queryByText('No hulls registered yet.')).toBeNull();
        expect(screen.getByTestId('hulls-no-match')).toHaveTextContent('No hull matches.');
        expect(screen.getByRole('button', { name: 'Clear the filters' })).toBeInTheDocument();
    });

    it('The org\'s figures unread do not turn an empty unit list that read fine into "Couldn\'t read the fleet\'s figures"', async () => {
        h.query = { unit: 12 };
        h.subsets.fleet_register = register(ORG_ROWS, { funnel: { status: 'unavailable' } });
        h.subsets['fleet_register&unit=12'] = register([], { unit: { id: 12, name: 'Rescue Wing' } });
        await show();
        expect(screen.queryByTestId('hulls-figures-unavailable')).toBeNull();
        expect(screen.getByTestId('hulls-no-match')).toBeInTheDocument();
    });

    it('The narrowed read failing says the hulls could not be read, never the org\'s list', async () => {
        h.query = { unit: 12 };
        h.subsets['fleet_register&unit=12'] = 500;
        await show();
        expect(screen.getByTestId('hulls-unavailable')).toBeInTheDocument();
        expect(screen.queryByText('ALBATROSS')).toBeNull();
        expect(screen.queryByText('MERCY')).toBeNull();
    });
});
