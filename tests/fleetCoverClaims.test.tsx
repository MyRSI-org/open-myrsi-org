import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Maintenance › Cover and Setup's claim timer. Behaviour that must fail if undone.
//   - Cover's three figures are the read's exact counts (on LTI, lapsing within 30 days, lapsed), the soonest lapse and
//     who was told under the second, the lapsed hull's reason ("out of readiness"); a block that failed is Unavailable
//     in words, never 0;
//   - each open claim: destroyed how long ago, the timer it opened with or "settled by hand", its days left; Settle now
//     ONLY where the row's `can.settle` says the server takes it, and it writes settle_claim; a claim on a hull the
//     viewer may not open is counted, never named;
//   - Setup says "Insurance claims take N days" (or settled by hand) from the org's fleetConfig, and writes
//     set_claim_timer { days } or { days: null }; the timer is drawn for fleet:manage only.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 } as Record<string, unknown>,
    perms: new Set<string>(['fleet:manage_own', 'fleet:view', 'fleet:manage']),
    page: 'maintenance' as string | null,
    query: { tab: 'cover' } as Record<string, unknown>,
    subsets: {} as Record<string, unknown>,
    reads: [] as string[],
    fleetConfig: { claimDays: 7 } as { claimDays: number | null } | undefined,
    rpc: vi.fn(async (_action: string, _payload?: unknown) => ({}) as unknown),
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
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' }, fleetConfig: h.fleetConfig }) }));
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

const now = Date.now();
const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => at(ms).slice(0, 10);
const model = { id: 2, name: 'Prospector', manufacturer: 'MISC', role: 'Mining', career: null, size: 'small', crewMin: 1, crewMax: 1, cargoCapacity: 32, imageUrl: null };
const hull = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 7, owner: { id: 7, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, ship: model, name, loadoutNotes: null,
    claimLevel: 'pledged', condition: 'flyable', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'industry', size: 'small', archived: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
});
const PROSPECTOR = hull(21, 'PROSPECTOR', { coverUntil: day(now + 9 * DAY) });
const LAPSED = hull(22, 'SEA LEGS', { coverUntil: day(now - 3 * DAY) });
const DRIFT = hull(23, 'DRIFT', { condition: 'destroyed' });
const WRECK = hull(24, 'WRECK', { condition: 'destroyed', orgOwned: true, ownerId: null, owner: null });
const maintenance = (over: Record<string, unknown> = {}) => ({
    conditions: { status: 'ok', flyable: 22, needsWork: 0, inRepair: 0, destroyed: 2 },
    needsWork: { status: 'ok', rows: [], marks: [] },
    cover: { status: 'ok', lti: 14, lapsingSoon: [{ hull: PROSPECTOR, told: 1 }], lapsed: [LAPSED], notRecorded: 3 },
    claims: {
        status: 'ok', withheld: 1, rows: [
            { hull: DRIFT, openedAt: at(now - 4 * DAY), dueAt: at(now + 3 * DAY), daysLeft: 3, can: { settle: true } },
            { hull: WRECK, openedAt: at(now - DAY), dueAt: null, daysLeft: null, can: { settle: false } },
        ],
    },
    ...over,
});

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
async function show() {
    render(<FleetManagerView />);
    await settle();
}
const claim = (id: number) => document.querySelector(`[data-claim="${id}"]`) as HTMLElement;

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:manage_own', 'fleet:view', 'fleet:manage']);
    h.page = 'maintenance';
    h.query = { tab: 'cover' };
    h.subsets = { fleet_maintenance: maintenance(), fleet_calendar: 500, fleet_berths: { berths: { status: 'ok', rows: [] }, unplaced: { status: 'ok', count: 0 } }, fleet_groups: 500 };
    h.reads = [];
    h.fleetConfig = { claimDays: 7 };
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
});

describe('Maintenance › Cover (1k)', () => {
    it('the three figures are the read’s exact counts, with the soonest lapse, who was told, and why a lapsed hull is out', async () => {
        await show();
        const band = screen.getByTestId('cover-band');
        const fig = (k: string) => band.querySelector(`[data-cover-figure="${k}"]`) as HTMLElement;
        expect(fig('lti')).toHaveTextContent('On LTI');
        expect(fig('lti')).toHaveTextContent('14');
        expect(fig('lapsing')).toHaveTextContent('1');
        expect(fig('lapsing')).toHaveTextContent('PROSPECTOR in 9 days · Owner told once');
        expect(fig('lapsed')).toHaveTextContent('Out of readiness: its cover lapsed');
        expect(screen.getByTestId('cover-lapsed').querySelector('[data-cover-hull="22"]')).toHaveTextContent('out of readiness');
        expect(screen.getByTestId('cover-lapsing').querySelector('[data-cover-hull="21"]')).toHaveTextContent('in 9 days');
        expect(screen.getByTestId('cover-not-recorded')).toHaveTextContent('3 hulls have no cover recorded.');
        fireEvent.click(within(screen.getByTestId('cover-lapsing')).getByRole('button', { name: 'PROSPECTOR' }));
        expect(h.openFleet).toHaveBeenCalledWith(null, 21);
    });

    it('each open claim: destroyed how long ago, its timer or settled by hand, its days left; one more counted, never named', async () => {
        await show();
        expect(claim(23)).toHaveTextContent('Destroyed 4 days ago.');
        expect(claim(23)).toHaveTextContent('Claim timer set by the org at 7 days.');
        expect(claim(23)).toHaveTextContent('3 days left');
        expect(claim(24)).toHaveTextContent('No claim timer: settled by hand.');
        expect(claim(24).querySelector('[data-claim-left]')).toBeNull();
        expect(screen.getByTestId('claims-withheld')).toHaveTextContent('1 more claim is on a hull you can’t open.');
    });

    it('A claim opened before the newest live era says so beside Settle now; one opened since, or no era read, does not', async () => {
        const base = maintenance();
        const withEra = (era: unknown) => ({ ...base, claims: { ...(base.claims as Record<string, unknown>), ...(era === undefined ? {} : { era }) } });
        // DRIFT opened 4 days ago, WRECK yesterday: the era began 2 days ago.
        h.subsets.fleet_maintenance = withEra({ number: 2, name: 'Patch 4.1', startedAt: at(now - 2 * DAY) });
        await show();
        expect(claim(23).querySelector('[data-claim-era]')).toHaveTextContent('Opened before Patch 4.1');
        expect(within(claim(23)).getByRole('button', { name: 'Settle now' })).toBeInTheDocument();
        expect(claim(24).querySelector('[data-claim-era]')).toBeNull();
        expect(h.rpc).not.toHaveBeenCalled();
        for (const era of [null, undefined]) {
            cleanup();
            h.subsets.fleet_maintenance = withEra(era);
            await show();
            expect(document.querySelector('[data-claim-era]')).toBeNull();
        }
    });

    it('Settle now only where the row says the server takes it, and it writes settle_claim, then re-reads', async () => {
        await show();
        expect(within(claim(24)).queryByRole('button', { name: 'Settle now' })).toBeNull();
        const reads = h.reads.length;
        await act(async () => { fireEvent.click(within(claim(23)).getByRole('button', { name: 'Settle now' })); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:settle_claim', { userShipId: 23 });
        expect(h.reads.slice(reads).some((q) => q.startsWith('fleet_maintenance'))).toBe(true);
    });

    it('A failed block says so in words, never a zero; no claim open is said only on a success', async () => {
        h.subsets.fleet_maintenance = maintenance({ cover: { status: 'unavailable' }, claims: { status: 'unavailable' } });
        await show();
        const tab = screen.getByTestId('fleet-cover');
        expect(tab).toHaveTextContent("Couldn't read the cover.");
        expect(tab).toHaveTextContent("Couldn't read the claims.");
        expect(tab.querySelector('[data-cover-figure]')).toBeNull();
        expect(screen.queryByTestId('claims-none')).toBeNull();
        cleanup();
        h.subsets.fleet_maintenance = maintenance({ claims: { status: 'ok', rows: [], withheld: 0 } });
        await show();
        expect(screen.getByTestId('claims-none')).toHaveTextContent('No claim is open.');
        cleanup();
        h.subsets.fleet_maintenance = 500;
        await show();
        expect(screen.getByText("Couldn't read the cover.")).toBeInTheDocument();
    });
});

describe('Setup › the claim timer', () => {
    beforeEach(() => { h.page = 'setup'; h.query = {}; });

    it('says the org’s timer from fleetConfig, and writes set_claim_timer with the days, or none', async () => {
        await show();
        const card = screen.getByTestId('claim-timer');
        expect(card).toHaveTextContent('Insurance claims take 7 days.');
        fireEvent.click(within(card).getByRole('button', { name: 'Change' }));
        await settle();
        fireEvent.change(screen.getByTestId('claim-timer-days'), { target: { value: '14' } });
        await act(async () => { fireEvent.click(screen.getByTestId('claim-timer-save')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:set_claim_timer', { days: 14 });
        expect(screen.getByTestId('claim-timer')).toHaveTextContent('Insurance claims take 14 days.');
        fireEvent.click(within(screen.getByTestId('claim-timer')).getByRole('button', { name: 'Change' }));
        await settle();
        fireEvent.click(screen.getByRole('radio', { name: 'By hand' }));
        await act(async () => { fireEvent.click(screen.getByTestId('claim-timer-save')); });
        await settle();
        expect(h.rpc).toHaveBeenLastCalledWith('fleet:set_claim_timer', { days: null });
        expect(screen.getByTestId('claim-timer')).toHaveTextContent('Insurance claims are settled by hand.');
    });

    it('a day count outside 1 to 90 cannot be sent; no timer reads as settled by hand', async () => {
        h.fleetConfig = { claimDays: null };
        await show();
        expect(screen.getByTestId('claim-timer')).toHaveTextContent('Insurance claims are settled by hand.');
        fireEvent.click(within(screen.getByTestId('claim-timer')).getByRole('button', { name: 'Change' }));
        await settle();
        fireEvent.click(screen.getByRole('radio', { name: 'On a timer' }));
        fireEvent.change(screen.getByTestId('claim-timer-days'), { target: { value: '91' } });
        expect(screen.getByTestId('claim-timer-save')).toBeDisabled();
        expect(h.rpc).not.toHaveBeenCalled();
    });
});
