import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react';
import React from 'react';
import type { DutyCover, DutyCoverSlot, DutyMode, User } from '../types';

// =============================================================================
// Personnel's Rota tab, the keeper's
// =============================================================================
// The REAL DutyRosterView (its tabs over mocked contexts), the REAL RotaTab, and the REAL MembersProvider's keeper verb
// over a fake RPC. What is pinned:
//   - the Rota tab is drawn for the keeper only, in Watches mode only; a rota address a non-keeper opens lands on the
//     Roster (a correction), and nothing of the rota is drawn for them;
//   - Repeat last week sends the week before and the zone, nothing else: never a holder (2e: nobody is auto-assigned);
//     it is offered only for an empty week;
//   - the week cap is said in words: how many of the 200 the week holds, and an add that would pass it is refused in
//     the server's words before anything is sent;
//   - a watch is removable only before it starts, after a confirm.

const h = vi.hoisted(() => ({
    real: false,
    permissions: [] as string[],
    dutyMode: 'watches' as DutyMode,
    isClient: false,
    rosterTab: null as null | 'roster' | 'cover' | 'rota',
    replaceRoster: vi.fn(),
    openRoster: vi.fn(),
    watchCover: vi.fn((_w: string | null, _z: string) => () => {}),
    confirm: vi.fn(async () => true),
    addToast: vi.fn(),
    rpc: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => ({ added: 4 })),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    DUTY_COVER_RELAY_EVENT: 'app:realtime:duty-cover',
    REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected',
    useDataCore: () => ({ rpcAction: h.rpc, registerSliceSetter: () => () => {}, touchMember: () => {} }),
}));
vi.mock('../services/apiService', () => ({ default: { getDutyCover: vi.fn(async () => ({ mode: 'off' })) } }));
vi.mock('../contexts/MembersContext', async () => {
    const actual = await vi.importActual<typeof import('../contexts/MembersContext')>('../contexts/MembersContext');
    const fake = () => ({
        members: [{ id: 1, name: 'Ann', avatarUrl: '', role: 'Member', permissions: [] } as unknown as User],
        units: [], ranks: [], usersMeta: null, rosterState: 'loaded',
        dutyMode: h.dutyMode, onDutyCount: 0, shifts: [], myShift: null, shiftFor: () => null,
        dutyUnknown: false, shiftsWithheld: false, refreshDuty: vi.fn(), refreshRoster: vi.fn(),
        elements: [], elementsWithheld: false, elementsUnknown: false, myElement: null, specializationTags: [],
        cover: { week: null, zone: 'UTC', state: 'idle', cover: null },
        watchCover: h.watchCover, refreshCover: vi.fn(), claimWatch: vi.fn(), dropWatch: vi.fn(),
        addWatches: vi.fn(), repeatWatchWeek: vi.fn(), removeWatch: vi.fn(),
    });
    return { ...actual, useMembers: () => (h.real ? actual.useMembers() : fake()) };
});
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 99, name: 'Keeper' },
        hasPermission: (p: string) => h.permissions.includes(p),
        clearDuty: vi.fn(), leaveCrew: vi.fn(), standDownCrew: vi.fn(), standDownCrewAsOfficer: vi.fn(),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.addToast }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewMemberProfile: vi.fn(), rosterTab: h.rosterTab, rosterWeek: null, openRoster: h.openRoster, replaceRoster: h.replaceRoster }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.permissions.includes(p), isClient: h.isClient, features: {}, governmentsEnabled: false }),
}));
vi.mock('../lib/viewGates', () => ({ canOpenView: () => true }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const DutyRosterView = (await import('../components/views/personnel/DutyRosterView')).default;
const RotaTab = (await import('../components/views/personnel/duty/RotaTab')).default;
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { MemberChipRosterContext } = await import('../components/shared/ui/surface/memberChipRoster');

afterEach(cleanup);
beforeEach(() => {
    vi.clearAllMocks();
    h.real = false;
    h.permissions = [];
    h.dutyMode = 'watches';
    h.isClient = false;
    h.rosterTab = null;
    h.confirm.mockResolvedValue(true);
});

const tabNames = () => (screen.queryByRole('tablist') ? within(screen.getByRole('tablist')).getAllByRole('tab').map((t) => t.textContent) : []);

describe('the Rota tab is the keeper’s alone', () => {
    it('a member who is not the keeper sees Roster and Cover, never Rota', () => {
        h.permissions = ['user:toggle_duty'];
        render(<DutyRosterView />);
        expect(tabNames()).toEqual(['Roster', 'Cover']);
    });

    it('a rota address a non-keeper opens lands on the Roster (a correction) and draws nothing of the rota', () => {
        h.permissions = ['user:toggle_duty'];
        h.rosterTab = 'rota';
        render(<DutyRosterView />);
        expect(screen.queryByTestId('rota-tab')).toBeNull();
        expect(screen.queryByRole('button', { name: /Add watches|Repeat last week/ })).toBeNull();
        expect(h.replaceRoster).toHaveBeenCalledWith(null);
        expect(h.watchCover).not.toHaveBeenCalled();
    });

    it('the keeper (request:dispatch) has the Rota tab, and it reads the cover while it is on screen', () => {
        h.permissions = ['request:dispatch'];
        h.rosterTab = 'rota';
        render(<DutyRosterView />);
        expect(tabNames()).toEqual(['Roster', 'Cover', 'Rota']);
        expect(screen.getByTestId('rota-tab')).toBeInTheDocument();
        expect(h.watchCover).toHaveBeenCalledWith(null, 'UTC');
        expect(h.replaceRoster).not.toHaveBeenCalled();
    });

    it.each([
        ['below Watches', () => { h.dutyMode = 'elements'; }],
        ['a Client by the Client role id', () => { h.isClient = true; }],
    ])('%s, the keeper has no tabs at all', (_name, set) => {
        h.permissions = ['request:dispatch', 'user:toggle_duty'];
        set();
        render(<DutyRosterView />);
        expect(screen.queryByRole('tablist')).toBeNull();
    });
});

// Wednesday 21 October 2026, 19:10 UTC. Next week (offset 1) starts Monday 26 October.
const NOW = Date.parse('2026-10-21T19:10:00Z');
const slot = (id: string, startsAt: string, endsAt: string, over: Partial<DutyCoverSlot> = {}): DutyCoverSlot => ({
    id, capability: 'Medical', startsAt, endsAt, holder: null, mine: false, gap: true, takeAt: null, ...over,
});
const coverOf = (slots: DutyCoverSlot[], startsAt = '2026-10-26T00:00:00Z'): DutyCover => ({
    mode: 'watches', timeZone: 'UTC', week: 1, startsAt, endsAt: new Date(Date.parse(startsAt) + 7 * 86_400_000).toISOString(), slots,
    meta: { returned: slots.length, cap: 400, saturated: false } as never, gaps: 0,
});
const rota = (cover: DutyCover, over: Partial<React.ComponentProps<typeof RotaTab>> = {}, people: readonly User[] = []) => {
    const p = {
        offset: 1, zone: 'UTC', now: NOW, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
        read: { week: '2026-10-29', zone: 'UTC', state: 'ready' as const, cover },
        capabilities: ['Medical', 'Salvage'],
        onAdd: vi.fn(async () => 2), onRepeat: vi.fn(async () => 5), onRemove: vi.fn(async () => {}), onWeek: vi.fn(), onRetry: vi.fn(),
        ...over,
    };
    const byId = new Map(people.map((u) => [u.id, u] as const));
    render(
        <MemberChipRosterContext value={{ byId, shiftFor: () => null, shiftsVisible: false, clientRoleId: 9, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }}>
            <RotaTab {...p} />
        </MemberChipRosterContext>,
    );
    return p;
};

describe('Repeat last week never copies a holder', () => {
    it('sends the week before the one shown and the zone, and nothing else', async () => {
        const p = rota(coverOf([]));
        fireEvent.click(screen.getByRole('button', { name: 'Repeat last week' }));
        await waitFor(() => expect(p.onRepeat).toHaveBeenCalledTimes(1));
        expect(p.onRepeat).toHaveBeenCalledWith('2026-10-19', 'UTC');
    });

    it('the keeper’s verb puts only the week and the zone on the wire', async () => {
        h.real = true;
        let members: ReturnType<typeof useMembers> | null = null;
        const Probe = () => { members = useMembers(); return null; };
        render(<MembersProvider><Probe /></MembersProvider>);
        await act(async () => { await members!.repeatWatchWeek('2026-10-19', 'Europe/London'); });
        const call = h.rpc.mock.calls.find(([action]) => action === 'duty:repeat_week');
        expect(call?.[1]).toEqual({ weekOf: '2026-10-19', timeZone: 'Europe/London' });
    });

    it('is offered only for an empty week ahead: never once the week holds a watch, never for a past week', () => {
        rota(coverOf([slot('a', '2026-10-27T19:00:00Z', '2026-10-27T23:00:00Z')]));
        expect(screen.queryByRole('button', { name: 'Repeat last week' })).toBeNull();
        cleanup();
        rota(coverOf([], '2026-10-12T00:00:00Z'), { offset: -1 });
        expect(screen.queryByRole('button', { name: 'Repeat last week' })).toBeNull();
    });
});

describe('the weeks Pager speaks in weeks', () => {
    it('says where the week is and moves by Previous week / Next week, never "Page 6 of 9"', () => {
        const p = rota(coverOf([]));
        const pager = screen.getByRole('navigation', { name: 'Rota weeks' });
        expect(pager.querySelector('[aria-live]')?.textContent).toBe('1 week ahead');
        expect(pager.textContent).not.toMatch(/Page|\bof 9\b/);
        fireEvent.click(within(pager).getByRole('button', { name: 'Next week' }));
        expect(p.onWeek).toHaveBeenCalledWith(2);
        fireEvent.click(within(pager).getByRole('button', { name: 'Previous week' }));
        expect(p.onWeek).toHaveBeenCalledWith(0);
    });
});

describe('the week cap, in words', () => {
    // 199 watches across next week, every 50 minutes from Monday 00:00.
    const full = Array.from({ length: 199 }, (_, i) => {
        const s = Date.parse('2026-10-26T00:00:00Z') + i * 50 * 60_000;
        return slot(`w${i}`, new Date(s).toISOString(), new Date(s + 30 * 60_000).toISOString());
    });

    it('says how many of the 200 the week holds, and refuses an add that would pass it before anything is sent', async () => {
        const p = rota(coverOf(full));
        expect(screen.getByTestId('rota-cap')).toHaveTextContent('199 of 200 watches this week');
        fireEvent.click(screen.getByRole('button', { name: 'Monday' }));
        fireEvent.click(screen.getByRole('button', { name: 'Tuesday' }));
        fireEvent.click(screen.getByRole('button', { name: 'Add watches' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('A week can hold 200 watches at most.');
        expect(p.onAdd).not.toHaveBeenCalled();
    });

    it('an add inside the cap goes as the pattern, in the keeper’s zone, nobody assigned', async () => {
        const p = rota(coverOf([]));
        expect(screen.getByTestId('rota-cap')).toHaveTextContent('0 of 200 watches this week');
        fireEvent.change(screen.getByRole('combobox', { name: /Covers/ }), { target: { value: 'Salvage' } });
        fireEvent.click(screen.getByRole('button', { name: 'Monday' }));
        fireEvent.click(screen.getByRole('button', { name: 'Thursday' }));
        fireEvent.click(screen.getByRole('button', { name: 'Add watches' }));
        await waitFor(() => expect(p.onAdd).toHaveBeenCalledTimes(1));
        expect(p.onAdd).toHaveBeenCalledWith({ capability: 'Salvage', weekOf: '2026-10-26', days: [0, 3], start: '19:00', end: '23:00', weeks: 1, timeZone: 'UTC' });
    });
});

// No per-member attendance figure: the rota lists watches, it never tallies people. One member holding four of next
// week's watches is four chips; a row's only figures are its day and its times, and no holder's name is drawn outside
// a row.
describe('no per-member attendance figure on the Rota', () => {
    it('a member holding four watches is four chips; no count, share or percentage beside any of them', () => {
        const person = (id: number, name: string) => ({ id, name, avatarUrl: '', role: 'Member', permissions: [] } as unknown as User);
        const PEOPLE = [person(1, 'Ann Kraus'), person(2, 'Bob Osei')];
        const held = (id: string, day: number, holderId: number | null) => slot(
            id, `2026-10-${day}T19:00:00Z`, `2026-10-${day}T23:00:00Z`, holderId === null ? {} : { holder: { id: holderId }, gap: false },
        );
        rota(coverOf([held('mon', 26, 1), held('tue', 27, 1), held('wed', 28, 2), held('thu', 29, 1), held('fri', 30, null), held('sat', 31, 1)]), {}, PEOPLE);
        const tab = screen.getByTestId('rota-tab');
        expect(tab.textContent).not.toMatch(/%|per ?cent/i);
        const lines = Array.from(document.querySelectorAll('[data-watch-id]'));
        expect(lines).toHaveLength(6);
        for (const li of lines) {
            const day = li.firstElementChild?.textContent ?? '';
            expect(day).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2}$/);
            const rest = (li.textContent ?? '').replace(day, '').replace(/\d{2}:\d{2} to \d{2}:\d{2}/, '');
            expect(rest, li.textContent ?? '').not.toMatch(/\d/);
        }
        expect(screen.getAllByText('Ann Kraus')).toHaveLength(4);
        for (const p of PEOPLE) {
            for (const el of screen.getAllByText(p.name as string)) expect(el.closest('[data-watch-id]'), `${p.name} outside a row`).not.toBeNull();
        }
    });
});

describe('Remove', () => {
    it('only a watch that has not started is removable, after a confirm', async () => {
        const p = rota(coverOf([
            slot('soon', '2026-10-27T19:00:00Z', '2026-10-27T23:00:00Z', { holder: { id: 1 }, gap: false }),
        ]));
        const row = document.querySelector('[data-watch-id="soon"]') as HTMLElement;
        fireEvent.click(within(row).getByRole('button', { name: /^Remove/ }));
        await waitFor(() => expect(p.onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'soon' })));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Remove this watch?', message: expect.stringContaining('Its holder is notified.') }));
        cleanup();
        rota(coverOf([slot('now', '2026-10-21T19:00:00Z', '2026-10-21T23:00:00Z')], '2026-10-19T00:00:00Z'), { offset: 0 });
        expect(within(document.querySelector('[data-watch-id="now"]') as HTMLElement).queryByRole('button', { name: /^Remove/ })).toBeNull();
    });
});
