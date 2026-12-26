import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Maintenance in Fleet's header and ⌘K.
//   - Maintenance is a section for fleet:manage alone: absent from the header and ⌘K without it (hidden, never greyed),
//     never for a Client by the Client ROLE ID, nothing read for one; an address naming it lands on the viewer's landing
//     and reads no loans or repairs;
//   - Its tabs are Repairs, Loans and Cover, Repairs first and the landing of the bare page.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage']),
    page: 'maintenance' as string | null,
    query: { tab: 'loans' } as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    openFleet: vi.fn(),
    replaceFleet: vi.fn(),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), {
        date: (s?: string | null) => String(s ?? '').slice(0, 10), time: (s?: string | null) => String(s ?? '').slice(11, 16), prefs: { timezone: 'UTC' },
    }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.viewer, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: vi.fn(), orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: h.page, fleetHull: null, fleetQuery: h.query, openFleet: h.openFleet, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true, addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], usersMeta: null }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const v = h.subsets[q.split('&')[0]];
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');
const { FLEET_NAV, moduleJumpRows, visibleSections } = await import('../lib/moduleNav');
const { FLEET_PAGES } = await import('../lib/addressable');

const now = Date.now();
const at = (ms: number) => new Date(ms).toISOString();
const ok = (extra: Record<string, unknown> = {}) => ({ status: 'ok', ...extra });
const SUBSETS: Record<string, unknown> = {
    fleet_loans: { open: ok({ rows: [], counts: { out: 0, overdue: 0 }, withheld: 0 }), returned: ok({ rows: [], withheld: 0 }) },
    fleet_hangar: { hulls: ok({ rows: [], can: {} }), ahead: ok({ rows: [] }), summary: ok({ registered: 0, flyable: 0, needsWork: 0, private: 0, retired: 0, soonestCoverLapse: null }) },
    fleet_register: { hulls: ok({ rows: [], hullsMeta: { cap: 1000, returned: 0, saturated: false, oldestIncludedAt: null } }), funnel: ok({ onPaper: 0, shared: 0, keptPrivate: 0, flyableNow: 0, needWork: 0, bookedNow: 0, lent: 0, crewableTonight: 'not_assessed', exclusions: { archived: 0, departedOrClient: 0 }, bookedNowIds: [] }), privateByCapability: ok({ counts: {} }) },
    fleet_berths: { berths: ok({ rows: [] }), unplaced: ok({ count: 0 }) },
    fleet_calendar: { window: { startsAt: at(now), endsAt: at(now + 7 * 86_400_000) }, hulls: ok({ rows: [] }), bookings: ok({ rows: [] }) },
    fleet_readiness: { window: { startsAt: at(now), endsAt: at(now + 3_600_000) }, rows: ok({ rows: [], assessed: 0, clear: 0, privateCount: 0 }) },
    fleet_maintenance: { conditions: ok({ flyable: 0, needsWork: 0, inRepair: 0, destroyed: 0 }), needsWork: ok({ rows: [] }), cover: ok({ lti: 0, lapsingSoon: [], lapsed: [], notRecorded: 0 }) },
    fleet_groups: { groups: ok({ rows: [] }), unplaced: ok({ count: 0 }) },
    fleet_catalog: ok({ rows: [], catalogMeta: { cap: 1000, returned: 0, saturated: false, oldestIncludedAt: null } }),
    fleet_repairs: { open: ok({ rows: [], withheld: 0 }), inHand: ok({ rows: [], withheld: 0 }), closed: ok({ rows: [], withheld: 0 }), financesOn: null },
};
const BODY: Record<string, RegExp> = {
    overview: /^fleet-page-overview$/, hangar: /^hangar-page$/, hulls: /^fleet-page-hulls$/, bookings: /^fleet-page-bookings$/,
    setup: /^fleet-page-setup$/, register: /^register-page$/, maintenance: /^fleet-page-maintenance$/,
};

const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); }); };
async function show() { render(<FleetManagerView />); await settle(); }
const sections = () => within(screen.getByRole('navigation', { name: 'Fleet' })).queryAllByRole('link').map((t) => t.textContent);
const ctxOf = (perms: string[], isClient = false) => ({ hasPermission: (p: string) => perms.includes(p), isClient, features: { fleet: { enabled: true } }, governmentsEnabled: false });

beforeEach(() => {
    cleanup();
    h.viewer = { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 };
    h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
    h.page = 'maintenance';
    h.query = { tab: 'loans' };
    h.subsets = { ...SUBSETS };
    h.reads = [];
});

describe('Maintenance in the header and ⌘K: fleet:manage, hidden never greyed, never a Client', () => {
    it('fleet staff see it after Bookings among the sections, current on its page, Repairs, Loans and Cover its tabs', async () => {
        await show();
        expect(sections()).toEqual(['Overview', 'My hangar', 'Hulls', 'Bookings', 'Maintenance', 'Diagrams']);
        expect(screen.getByRole('link', { name: 'Maintenance' })).toHaveAttribute('aria-current', 'page');
        expect(within(screen.getByTestId('maintenance-tabs')).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Repairs', 'Loans', 'Cover']);
        expect(screen.getByTestId('fleet-loans')).toBeInTheDocument();
        expect(h.reads.some((q) => q.startsWith('fleet_repairs'))).toBe(false);
    });

    it('The page with no tab opens Repairs, selected, and reads no loans', async () => {
        h.query = {};
        await show();
        expect(screen.getByRole('tab', { name: 'Repairs' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByTestId('fleet-repairs')).toBeInTheDocument();
        expect(h.reads.some((q) => q.startsWith('fleet_loans'))).toBe(false);
    });

    it('without fleet:manage it is not in the document at all, and its address lands home reading no loans', async () => {
        h.perms = new Set(['fleet:manage_own', 'fleet:view']);
        await show();
        expect(sections()).toEqual(['My hangar', 'Hulls', 'Diagrams']);
        expect(screen.queryByText('Maintenance')).toBeNull();
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'hangar');
        expect(h.reads.some((q) => q.startsWith('fleet_loans') || q.startsWith('fleet_repairs'))).toBe(false);
    });

    it('a Client holding every fleet permission is refused, and nothing is read', async () => {
        h.viewer = { id: 77, name: 'A client', organizationId: 'org-1', roleId: 9 };
        await show();
        expect(screen.getByTestId('fleet-refused')).toBeInTheDocument();
        expect(h.reads).toEqual([]);
    });

    it('the gate in lib/moduleNav.ts: the section and its ⌘K row for fleet:manage only, never for a Client', () => {
        expect(visibleSections('fleet', ctxOf(['fleet:manage'])).map((s) => s.key)).toContain('maintenance');
        expect(visibleSections('fleet', ctxOf(['fleet:manage_own', 'fleet:view'])).map((s) => s.key)).not.toContain('maintenance');
        expect(visibleSections('fleet', ctxOf(['fleet:manage', 'fleet:manage_own', 'fleet:view'], true))).toEqual([]);
        expect(moduleJumpRows(ctxOf(['fleet:manage'])).map((r) => r.id)).toContain('fleet:maintenance');
        expect(moduleJumpRows(ctxOf(['fleet:manage_own', 'fleet:view'])).map((r) => r.id)).not.toContain('fleet:maintenance');
        expect(moduleJumpRows(ctxOf(['fleet:manage'], true)).map((r) => r.id)).not.toContain('fleet:maintenance');
    });
});
