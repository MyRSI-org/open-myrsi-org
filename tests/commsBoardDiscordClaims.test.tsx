import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { ActiveRoom, BoardNet, DutyShiftWire, HydratedServiceRequest, ListMeta, User } from '../types';
import { boardLive, room, standingNet, writtenNet } from './fixtures/commsBoardFixture';

// =============================================================================
// What the Discord group lets the Dispatch board claim. Executed against the REAL view and the REAL board poll, fake
// timers.
//   - A Discord row's zero and "Nobody on it" are a LIVE reading's alone, as LiveKit's are: once the tab's reading turns "as of"
//     (DISPATCH_STALE_MS), an empty Discord row draws a dash and a busy one keeps its count.
//   - A unit card's comms chip reads the Discord net a live Discord reading has the member in, and "Not on these nets" is never
//     drawn while Discord is watched but its nets could not be read (unavailable): the board lists nets it cannot place anyone on.
// =============================================================================

const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();

const shift = (over: Partial<DutyShiftWire> & Pick<DutyShiftWire, 'id' | 'userId' | 'state'>): DutyShiftWire => ({
    capability: null,
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    ...over,
});
const member = (id: number, name: string): User => ({
    id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase(), role: 'Member', isDuty: false, permissions: [], createdAt: '',
} as unknown as User);

const NET_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NET_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GUILD = '200000000000000002';
const DISPATCH = standingNet('ch1', 'Dispatch');
const OPS = standingNet('ch2', 'Ops');
const HANGAR = writtenNet(NET_A, 'discord_voice', 'Hangar Bay', { discordChannelId: '400000000000000001' });
const RESCUE = writtenNet(NET_B, 'discord_voice', 'Rescue', { discordChannelId: '400000000000000002' });
const NETS: BoardNet[] = [DISPATCH, OPS, HANGAR, RESCUE];
const COMPLETE_ROSTER: ListMeta = { cap: 10_000, returned: 3, saturated: false, oldestIncludedAt: null };

type DiscordNet = { netKey: string; userIds: number[]; notLinked: number };
const discordLive = (nets: DiscordNet[]) => ({
    configured: true, source: 'live', asOf: new Date().toISOString(),
    nets: nets.map((n) => ({ ...n, joinHref: `https://discord.com/channels/${GUILD}/400000000000000001` })),
});
const discordDown = () => ({
    configured: true, source: 'unavailable', checkedAt: new Date().toISOString(), reason: 'lost',
    nets: [{ netKey: `net:${NET_A}`, joinHref: null }, { netKey: `net:${NET_B}`, joinHref: null }],
});
const answer = (rooms: ActiveRoom[], discord: unknown) => ({ ...boardLive(NETS, rooms), discord });

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    allUsers: [] as User[],
    usersMeta: null as unknown,
    shifts: [] as DutyShiftWire[],
    rpcAction: vi.fn(async (): Promise<unknown> => ({})),
}));

vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [] as HydratedServiceRequest[], rpcAction: h.rpcAction, orgMeta: { features: {} } }),
    useCommsNets: () => ({ moveManyToNet: vi.fn(async () => []), callReach: vi.fn(), callNet: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers, usersMeta: h.usersMeta, dutyMode: 'availability', onDutyCount: h.shifts.length,
        shifts: h.shifts, units: [], myShift: null, shiftFor: () => null,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [], starCommsConfig: {} }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({ currentUser: { id: 99, name: 'Dispatcher' }, hasPermission: (p: string) => permissionSatisfied(h.permissions, p) }),
        useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso: string) => iso.slice(0, 10) }),
    };
});
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ addResponder: vi.fn(async () => {}) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: vi.fn(), viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ setIsCreateModalOpen: vi.fn(), setIsAdHocModalOpen: vi.fn() }),
}));
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({ nets: [], talkRoom: null, listenTo: vi.fn(), talkOn: vi.fn(), stopListening: vi.fn() }),
}));
vi.mock('../components/views/operations/dispatch/MDTPanel', () => ({ default: () => null }));

const DispatchCenterView = (await import('../components/views/operations/DispatchCenterView')).default;
const { DISPATCH_STALE_MS } = await import('../lib/occupancy');

const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const group = (id: 'group-livekit' | 'group-discord') => screen.getByTestId(id);
const rowIn = (id: 'group-livekit' | 'group-discord', name: string) =>
    within(group(id)).getAllByTestId('net-row').find((r) => within(r).queryByTestId('net-name')?.textContent === name) as HTMLElement;
const unitOf = (name: string) => screen.getAllByTestId('unit-card').find((c) => within(c).queryByText(name) !== null) as HTMLElement;

beforeEach(() => {
    vi.useFakeTimers();
    h.permissions = ['request:dispatch', 'radio:manage'];
    h.allUsers = [member(1, 'Ann'), member(2, 'Bob'), member(3, 'Cid')];
    h.usersMeta = COMPLETE_ROSTER;
    h.shifts = [
        shift({ id: 's1', userId: 1, state: 'available' }),
        shift({ id: 's2', userId: 2, state: 'available' }),
        shift({ id: 's3', userId: 3, state: 'available' }),
    ];
    h.rpcAction.mockReset();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('a Discord row: a zero and "Nobody on it" only while live', () => {
    it('live: an empty Discord row reads 0 and "Nobody on it"; as of its time it is a dash, as LiveKit\'s is, and a busy row keeps its count', async () => {
        h.rpcAction
            .mockResolvedValueOnce(answer([], discordLive([
                { netKey: `net:${NET_A}`, userIds: [1], notLinked: 1 },
                { netKey: `net:${NET_B}`, userIds: [], notLinked: 0 },
            ])))
            .mockImplementation(() => new Promise(() => {}));
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(rowIn('group-discord', 'Rescue')).getByTestId('row-count').textContent).toBe('0');
        expect(within(rowIn('group-discord', 'Rescue')).getByTestId('nobody-on-it')).toHaveTextContent('Nobody on it');
        expect(within(rowIn('group-discord', 'Hangar Bay')).getByTestId('row-count').textContent).toBe('2');

        // The next poll hangs; past DISPATCH_STALE_MS this tab's reading is "as of" on both carriers.
        await advance(DISPATCH_STALE_MS + 1);
        expect(within(group('group-discord')).getByTestId('discord-freshness').querySelector('[data-freshness="as-of"]')).not.toBeNull();
        for (const [id, name] of [['group-livekit', 'Ops'], ['group-discord', 'Rescue']] as const) {
            const row = rowIn(id, name);
            expect(within(row).getByTestId('row-count').textContent).toBe('·');
            expect(within(within(row).getByTestId('row-count')).getByRole('img', { name: 'not known' })).toBeInTheDocument();
            expect(within(row).queryByTestId('nobody-on-it')).toBeNull();
        }
        expect(within(rowIn('group-discord', 'Hangar Bay')).getByTestId('row-count').textContent).toBe('2');
    });
});

describe('a unit card\'s comms chip reads the Discord group too', () => {
    it('Discord live: the member in a bound channel reads that net; on none of either carrier\'s nets reads "Not on these nets"', async () => {
        h.rpcAction.mockResolvedValue(answer([room('radio-ch1', ['3'], ['Cid'])], discordLive([
            { netKey: `net:${NET_A}`, userIds: [1], notLinked: 0 },
            { netKey: `net:${NET_B}`, userIds: [], notLinked: 0 },
        ])));
        render(<DispatchCenterView />);
        await advance(1);
        // The board draws Ann on Hangar Bay; her card says the same, never "Not on these nets".
        expect(within(rowIn('group-discord', 'Hangar Bay')).getAllByTestId('occupant')).toHaveLength(1);
        expect(within(unitOf('Ann')).getByTestId('unit-comms')).toHaveTextContent('Hangar Bay');
        expect(within(unitOf('Bob')).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
        expect(within(unitOf('Cid')).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
    });

    it('Discord watched but unavailable: no "Not on these nets" for anyone LiveKit does not place; LiveKit\'s own placement stands', async () => {
        h.rpcAction.mockResolvedValue(answer([room('radio-ch1', ['3'], ['Cid'])], discordDown()));
        render(<DispatchCenterView />);
        await advance(1);
        expect(within(group('group-discord')).getByTestId('discord-unavailable')).toBeInTheDocument();
        expect(within(unitOf('Ann')).queryByTestId('unit-comms')).toBeNull();
        expect(within(unitOf('Bob')).queryByTestId('unit-comms')).toBeNull();
        expect(screen.queryByText('Not on these nets')).toBeNull();
        expect(within(unitOf('Cid')).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
    });

    it('Discord off: the Discord nets are written down and LiveKit alone makes the claim, as before', async () => {
        h.rpcAction.mockResolvedValue(answer([room('radio-ch1', ['3'], ['Cid'])], { configured: false }));
        render(<DispatchCenterView />);
        await advance(1);
        expect(screen.queryByTestId('group-discord')).toBeNull();
        expect(within(unitOf('Ann')).getByTestId('unit-comms')).toHaveTextContent('Not on these nets');
        expect(within(unitOf('Cid')).getByTestId('unit-comms')).toHaveTextContent('Dispatch');
    });
});
