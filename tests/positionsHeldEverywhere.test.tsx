import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, cleanup, within, fireEvent } from '@testing-library/react';
import React from 'react';
import type { MemberChipData, OrganizationalUnit, UnitPage as UnitPageData, User } from '../types';

// =============================================================================
// Every screen shows every position a member holds
// =============================================================================
// Three open, one ended) go through the SERVER mappers (toUser, heldPositionsOf) and into the real screens; the
// console roster's row, the record's profile and the unit page's lead's view. Each shows all three positions, never
// the ended one, and a member holding none reads "No position", never a blank.

const h = vi.hoisted(() => ({
    members: [] as User[],
    units: [] as OrganizationalUnit[],
    pages: new Map<number, unknown>(),
}));

vi.mock('../services/apiService', () => ({ default: { getUnitPage: async (unitId: number) => h.pages.get(unitId) ?? null } }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.members, allUsers: h.members, units: h.units, ranks: [], roles: [], clientRoleId: 9, rosterState: 'loaded', usersMeta: null,
        dutyUnknown: false, shiftsWithheld: false, refreshRoster: async () => undefined, dutyMode: 'off', onDutyCount: 0, shifts: [],
        myShift: null, shiftFor: () => null, updateUnitDetails: vi.fn(),
    }),
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => `T(${iso ?? ''})`, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
    return {
        useAuth: () => ({ currentUser: { id: 99, name: 'Lead', role: 'Admin', permissions: [] }, hasPermission: () => true }),
        useFormatDate: () => fmt,
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ isFetching: {}, orgMeta: null }) }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: async () => [] }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openUnitModal: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../lib/viewGates', () => ({ canOpenView: () => true }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { toUser, heldPositionsOf } = await import('../lib/db/mappers');
const { toChipData } = await import('../lib/memberChip');
const MembersRoster = (await import('../components/views/admin/console/people/MembersRoster')).default;
const { useRosterState } = await import('../components/views/admin/console/people/rosterState');
const MemberProfile = (await import('../components/views/personnel/profile/MemberProfile')).default;
const { personFromUser } = await import('../components/views/personnel/profile/profileModel');
const UnitPage = (await import('../components/views/personnel/unit/UnitPage')).default;
const { MemberChipRosterContext } = await import('../components/shared/ui/surface/memberChipRoster');

const ORG = 'org-1';
const pos = (id: number, name: string) => ({ id, name, description: null, icon: null, department: null });
/** Both slots null, the holdings embedded. */
const row = (id: number, name: string, holdings: unknown[]) => ({
    id, organization_id: ORG, name, display_name: null, avatar_url: null, rsi_handle: name.toLowerCase(), role_id: 2,
    created_at: '2026-01-01T00:00:00Z', is_duty: false, position_id: null, secondary_position_id: null,
    role: { id: 2, name: 'Member', role_permissions: [{ permission: { name: 'request:accept' } }] },
    unit: { id: 10, name: 'Alpha Wing', parent_unit_id: null, sort_order: 1, leader_id: 99, is_restricted: false },
    holdings,
});
const ANN_ROW = row(1, 'Ann Vale', [
    { id: 11, started_at: '2026-01-01T00:00:00Z', ended_at: null, position: pos(21, 'Flight Lead') },
    { id: 12, started_at: '2026-02-01T00:00:00Z', ended_at: null, position: pos(22, 'Medic') },
    { id: 13, started_at: '2026-03-01T00:00:00Z', ended_at: null, position: pos(23, 'Quartermaster') },
    { id: 10, started_at: '2025-01-01T00:00:00Z', ended_at: '2025-06-01T00:00:00Z', position: pos(24, 'Gunner') },
]);
const BO_ROW = row(2, 'Bo Hart', []);
const mapped = (r: unknown): User => {
    const u = toUser(r as never);
    if (!u) throw new Error('fixture: toUser returned nothing');
    return u;
};

beforeEach(() => {
    h.members = [mapped(ANN_ROW), mapped(BO_ROW)];
    h.units = [{ id: 10, name: 'Alpha Wing', leaderId: 99 }];
    h.pages = new Map();
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
});
afterEach(cleanup);

const EVERY = ['Flight Lead', 'Medic', 'Quartermaster'];

describe('the roster row', () => {
    function Roster() {
        const state = useRosterState();
        return <MembersRoster state={state} onOpen={vi.fn()} />;
    }
    const rowOf = (name: string): HTMLElement => {
        const r = screen.getAllByRole('row').find((el) => !el.hasAttribute('data-group-row') && within(el).queryByText(name) !== null);
        if (!r) throw new Error(`no row ${name}`);
        return r;
    };

    it('shows every position held, not the ended one; none held is "No position"', () => {
        render(<Roster />);
        const ann = rowOf('Ann Vale');
        for (const name of EVERY) expect(ann).toHaveTextContent(name);
        expect(ann).not.toHaveTextContent('Gunner');
        expect(rowOf('Bo Hart')).toHaveTextContent('No position');
    });
});

describe('the record', () => {
    it('the profile lists every position held, and the ended one is not among them', () => {
        render(<MemberProfile person={personFromUser(h.members[0])} profile={null} shift={null} now={Date.now()} prefs={{ timezone: 'UTC', dateFormat: 'iso_24h' }} />);
        for (const name of EVERY) expect(screen.getByText(name)).toBeInTheDocument();
        expect(screen.queryByText('Gunner')).toBeNull();
    });
});

describe('the unit page', () => {
    it('the lead\'s view names each position a member holds and falls short of', async () => {
        const ann = h.members[0];
        const chip: MemberChipData = toChipData(ann);
        // The server's lead's view judges every open holding (lib/db/unitPage.ts readOwed reads heldPositionsOf).
        const owes = heldPositionsOf(ANN_ROW.holdings as never).map((p) => ({ member: chip, position: { id: p.id, name: p.name }, met: 0, of: 1, gaps: [] }));
        const page: UnitPageData = {
            unit: { id: 10, name: 'Alpha Wing', motto: null, description: null, logoUrl: null, bannerUrl: null, parentUnitId: null, isRestricted: false },
            access: 'lead',
            lead: { state: 'ok', data: { id: 99, name: 'Lead', avatarUrl: null } },
            memberCount: { state: 'ok', data: 2 },
            members: { state: 'ok', data: [chip, toChipData(h.members[1])] },
            membersMeta: { cap: 500, returned: 2, saturated: false, oldestIncludedAt: null },
            availability: { mode: 'off', onDuty: 0, shifts: [] },
            feed: { state: 'ok', data: [] },
            hulls: { state: 'ok', data: [] },
            operations: { state: 'ok', data: { rows: [], more: false } },
            owes: { state: 'ok', data: owes },
            may: { post: false, moderate: false, edit: false },
        } as UnitPageData;
        h.pages.set(10, page);
        render(
            <MemberChipRosterContext value={{ byId: new Map(h.members.map((m) => [m.id, m] as const)), shiftFor: () => null, shiftsVisible: true, clientRoleId: 9, prefs: { timezone: 'UTC' } }}>
                <UnitPage unitId={10} onBack={() => {}} />
            </MemberChipRosterContext>,
        );
        // The lead's view sits on the Members tab, under the table.
        fireEvent.click(await screen.findByTestId('unit-tab-members'));
        const list = await screen.findByTestId('unit-owes');
        expect(within(list).getAllByRole('listitem').map((li) => EVERY.find((n) => li.textContent?.includes(n)))).toEqual(EVERY);
        expect(list).not.toHaveTextContent('Gunner');
    });
});
