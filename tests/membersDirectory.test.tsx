import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, cleanup, act, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, User } from '../types';

// =============================================================================
// MembersContext as the directory's one source
// =============================================================================
// The REAL DataCoreProvider + MembersProvider, fed through applyStateData exactly as the boot
// bundle and the 'main' / 'duty' subsets feed them. Pinned:
//   - `members` is the directory: the system Client ROLE ID is out, a member on a permission-
//     light custom role (whose derived TIER is Client) is IN — the tier stands in only while
//     the id is unknown;
//   - `memberById` indexes exactly `members`;
//   - `rosterState` tells a roster read that came back without a roster from an empty org;
//   - the board's `unknown` / `shiftsWithheld` land with the board and clear with the next one;
//   - `updateUnitDetails` sends `unit:update_details` with the four cosmetic fields and nothing
//     else, then refreshes;
//   - the chip roster the provider publishes links a directory member, not a Client, and draws
//     no pip while the board is not a reading.

const api = vi.hoisted(() => ({ rpc: [] as Array<{ action: string; payload: unknown }> }));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async (action: string, payload: unknown) => { api.rpc.push({ action, payload }); return { data: null }; },
        getStateSubset: async () => ({}),
        getInitialState: async () => ({}),
    },
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../lib/viewGates', () => ({ canOpenView: () => true }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn() }) }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { MemberChip } = await import('../components/shared/ui');
const { formatUserTime } = await import('../lib/time');

const CLIENT_ROLE = 9;
const person = (id: number, over: Partial<User> = {}): User => ({
    id, name: `Person ${id}`, avatarUrl: '', rsiHandle: `p${id}`, role: 'Member', roleId: 3, permissions: [], createdAt: '', isDuty: false,
    ...over,
} as User);

const regular = person(1, { name: 'Ann' });
/** A custom role with no staff perms: the permission-derived TIER falls to Client, the role is not the Client role. */
const lightRole = person(2, { name: 'Bob', role: 'Client' as User['role'], roleId: 5 });
const client = person(3, { name: 'Cal', role: 'Client' as User['role'], roleId: CLIENT_ROLE });

const shift = (userId: number, state: DutyShiftWire['state']): DutyShiftWire => ({
    id: `s${userId}`, userId, capability: null,
    startedAt: new Date(Date.now() - 3600_000).toISOString(), endsAt: new Date(Date.now() + 3600_000).toISOString(),
    toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null, state,
});

let m: ReturnType<typeof useMembers>;
let core: ReturnType<typeof useDataCore>;
const Probe: React.FC = () => {
    const members = useMembers();
    const dc = useDataCore();
    React.useEffect(() => { m = members; core = dc; }, [members, dc]);
    return null;
};

const mount = (children?: React.ReactNode) => render(
    <DataCoreProvider>
        <MembersProvider>
            <Probe />
            {children}
        </MembersProvider>
    </DataCoreProvider>,
);
const land = async (data: Record<string, unknown>) => { await act(async () => { core.applyStateData(data); }); };

beforeEach(() => { api.rpc = []; });
afterEach(cleanup);

describe('the directory is keyed on the Client ROLE ID', () => {
    it('keeps a permission-light custom-role member and drops the Client role', async () => {
        mount();
        await land({ orgMeta: { clientRoleId: CLIENT_ROLE }, users: [regular, lightRole, client], ranks: [] });
        expect(m.members.map((u) => u.name)).toEqual(['Ann', 'Bob']);
        expect([...m.memberById.keys()]).toEqual([1, 2]);
        expect(m.memberById.has(3)).toBe(false);
        expect(m.clientRoleId).toBe(CLIENT_ROLE);
    });

    it('falls back to the tier only while the id is unknown, then re-keys when orgMeta lands', async () => {
        mount();
        await land({ users: [regular, lightRole, client], ranks: [] });
        expect(m.members.map((u) => u.name)).toEqual(['Ann']);
        await land({ orgMeta: { clientRoleId: CLIENT_ROLE } });
        expect(m.members.map((u) => u.name)).toEqual(['Ann', 'Bob']);
    });
});

describe('the roster read', () => {
    it('is pending until a roster read lands, loaded with one, missing when a roster read came without one', async () => {
        mount();
        expect(m.rosterState).toBe('pending');
        await land({ users: [regular], ranks: [] });
        expect(m.rosterState).toBe('loaded');
        await land({ ranks: [] });
        expect(m.rosterState).toBe('missing');
        // The rows already held stay; they are just no longer known to be current.
        expect(m.allUsers).toHaveLength(1);
        await land({ hr: {} });
        expect(m.rosterState).toBe('missing');
    });
});

describe('the board\'s honesty flags', () => {
    it('land with the board and clear with the next board that does not carry them', async () => {
        mount();
        await land({ duty: { mode: 'availability', onDutyCount: 0, shifts: [], unknown: true } });
        expect(m.dutyUnknown).toBe(true);
        expect(m.shiftsWithheld).toBe(false);
        await land({ mode: 'availability', onDutyCount: 3, shifts: [], shiftsWithheld: true });
        expect(m.dutyUnknown).toBe(false);
        expect(m.shiftsWithheld).toBe(true);
        await land({ mode: 'availability', onDutyCount: 1, shifts: [shift(1, 'available')] });
        expect(m.shiftsWithheld).toBe(false);
        // A payload that is not a board leaves them alone.
        await land({ duty: { mode: 'availability', onDutyCount: 0, shifts: [], unknown: true } });
        await land({ hr: {} });
        expect(m.dutyUnknown).toBe(true);
    });
});

describe('updateUnitDetails', () => {
    it('sends the four cosmetic fields and nothing structural, then refreshes', async () => {
        mount();
        const refresh = vi.fn(async () => {});
        act(() => { m.registerRefreshMainState(refresh); });
        const smuggled = { name: 'Recovery', motto: null, description: 'We fly', logoUrl: null, parentUnitId: 1, leaderId: 2, isRestricted: true };
        await act(async () => { await m.updateUnitDetails(7, smuggled); });
        expect(api.rpc).toEqual([{ action: 'unit:update_details', payload: { unitId: 7, updates: { name: 'Recovery', motto: null, description: 'We fly', logoUrl: null } } }]);
        // Unawaited: `main` follows the save.
        await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    });

    it('a field saved alone sends its own key and no other (the unit page saves one field at a time)', async () => {
        mount();
        act(() => { m.registerRefreshMainState(vi.fn(async () => {})); });
        await act(async () => { await m.updateUnitDetails(7, { motto: null }); });
        expect(api.rpc).toEqual([{ action: 'unit:update_details', payload: { unitId: 7, updates: { motto: null } } }]);
        expect(Object.keys((api.rpc[0].payload as { updates: object }).updates)).toEqual(['motto']);
    });
});

describe('the chip roster the provider publishes', () => {
    it('links a directory member, never a Client, and draws the board\'s pip only while it is a reading', async () => {
        mount(
            <>
                <MemberChip userId={1} density="row" />
                <MemberChip userId={3} person={{ id: 3, name: 'Cal' }} density="row" />
            </>,
        );
        await land({
            orgMeta: { clientRoleId: CLIENT_ROLE },
            users: [regular, lightRole, client],
            ranks: [],
            duty: { mode: 'availability', onDutyCount: 1, shifts: [shift(1, 'tasked')] },
        });
        expect(screen.getByRole('link', { name: "Open Ann's record" })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: /Cal/ })).toBeNull();
        expect(document.querySelector('[data-pip]')?.getAttribute('data-pip')).toBe('Tasked');
        await land({ duty: { mode: 'availability', onDutyCount: 1, shifts: [shift(1, 'tasked')], unknown: true } });
        expect(document.querySelector('[data-pip]')).toBeNull();
        await land({ duty: { mode: 'off', onDutyCount: 0, shifts: [shift(1, 'tasked')] } });
        expect(document.querySelector('[data-pip]')).toBeNull();
    });

    it('carries the viewer\'s time preferences from the boot bundle into the duty line', async () => {
        mount(<MemberChip userId={1} density="card" />);
        const endsAt = new Date(Date.now() + 3600_000).toISOString();
        const prefs = { timezone: 'Asia/Kolkata', dateFormat: 'iso_24h' };
        await land({
            currentUser: { ...regular, ...prefs },
            orgMeta: { clientRoleId: CLIENT_ROLE },
            users: [regular],
            ranks: [],
            duty: { mode: 'availability', onDutyCount: 1, shifts: [{ ...shift(1, 'available'), endsAt }] },
        });
        expect(screen.getByText(`ends ${formatUserTime(endsAt, prefs)}`)).toBeInTheDocument();
        expect(formatUserTime(endsAt, prefs)).not.toBe(formatUserTime(endsAt, {}));
    });
});
