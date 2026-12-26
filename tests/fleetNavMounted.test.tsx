import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// fleetNavMounted: every Fleet entry on a mounted body.
//   - every section and action FLEET_NAV lists (and every ⌘K row it makes) opens a page the shell draws,
//     Maintenance's three tabs included (Repairs, the bare page's landing), and Diagrams with a diagram's record.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage']),
    page: 'maintenance' as string | null,
    query: { tab: 'loans' } as Record<string, unknown>,
    diagram: null as string | null,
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
    useNavigation: () => ({ fleetPage: h.page, fleetHull: null, fleetQuery: h.query, fleetDiagram: h.diagram, openFleet: h.openFleet, openFleetDiagram: vi.fn(), replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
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
const DIAGRAM = '8a1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff';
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
    fleet_diagrams: { diagrams: ok({ rows: [], next: null }) },
    fleet_diagram: { id: DIAGRAM, name: 'Escort wing', kind: 'formation', isTemplate: false, fromTemplate: null, updatedAt: at(now), layout: ok({ elements: [], nodes: [], withheld: 0 }) },
};
const BODY: Record<string, RegExp> = {
    overview: /^fleet-page-overview$/, hangar: /^hangar-page$/, hulls: /^fleet-page-hulls$/, bookings: /^fleet-page-bookings$/,
    setup: /^fleet-page-setup$/, register: /^register-page$/, maintenance: /^fleet-page-maintenance$/, diagrams: /^fleet-page-diagrams$/,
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
    h.diagram = null;
    h.subsets = { ...SUBSETS };
    h.reads = [];
});

describe('fleetNavMounted: every entry opens a mounted body', () => {
    const entries = [...FLEET_NAV.sections, ...(FLEET_NAV.actions ?? [])].map((s) => s.key);
    it('the entries are Fleet pages, and every ⌘K row Fleet makes is one of them', () => {
        for (const k of entries) expect(FLEET_PAGES as readonly string[], k).toContain(k);
        const rows = moduleJumpRows(ctxOf(['fleet:manage', 'fleet:manage_own', 'fleet:view'])).filter((r) => r.id.startsWith('fleet:'));
        // ⌘K's own rows (New diagram) each open one of those pages, then its flow.
        const jumps = (FLEET_NAV.jumps ?? []).map((s) => s.key);
        expect(rows.map((r) => r.id.slice('fleet:'.length)).sort()).toEqual([...entries, ...jumps].sort());
        for (const j of FLEET_NAV.jumps ?? []) for (const p of j.pages) expect(entries).toContain((p.address as { fleet?: string }).fleet);
        // New diagram is fleet staff's: a fleet reader's ⌘K has no such row.
        expect(moduleJumpRows(ctxOf(['fleet:view'])).map((r) => r.id)).not.toContain('fleet:new-diagram');
    });

    it.each(entries)('%s mounts its page body', async (key) => {
        h.page = key;
        h.query = key === 'maintenance' ? { tab: 'loans' } : {};
        await show();
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', key);
        expect(screen.getByTestId(BODY[key])).toBeInTheDocument();
    });

    it('Maintenance’s Repairs tab mounts its body, for the bare page too, and reads no loans', async () => {
        for (const query of [{ tab: 'repairs' }, {}]) {
            cleanup();
            h.reads = [];
            h.query = query;
            await show();
            expect(screen.getByTestId('fleet-page-maintenance')).toHaveAttribute('data-maintenance-tab', 'repairs');
            expect(screen.getByTestId('fleet-repairs')).toBeInTheDocument();
            expect(h.reads.some((q) => q.startsWith('fleet_loans'))).toBe(false);
        }
    });

    it('Maintenance’s Cover tab mounts its body, and reads no loans', async () => {
        h.query = { tab: 'cover' };
        await show();
        expect(screen.getByTestId('fleet-page-maintenance')).toHaveAttribute('data-maintenance-tab', 'cover');
        expect(screen.getByTestId('fleet-cover')).toBeInTheDocument();
        expect(h.reads.some((q) => q.startsWith('fleet_loans'))).toBe(false);
    });

    it('a diagram’s record mounts its body on its own read, for any fleet reader; without fleet:view it is not drawn', async () => {
        h.page = null;
        h.query = {};
        h.diagram = DIAGRAM;
        await show();
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'diagram');
        expect(screen.getByTestId('diagram-record')).toBeInTheDocument();
        expect(h.reads).toContain(`fleet_diagram&id=${DIAGRAM}`);
        cleanup();
        h.reads = [];
        h.replaceFleet.mockClear();
        h.perms = new Set(['fleet:manage_own']);
        await show();
        expect(screen.queryByTestId('diagram-record')).toBeNull();
        expect(h.reads.some((q) => q.startsWith('fleet_diagram&'))).toBe(false);
        expect(h.replaceFleet).toHaveBeenCalledWith('hangar', null);
    });
});
