import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import React from 'react';
import type { DutyElementWire, DutyShiftWire, DutyMode, ListMeta, OrganizationalUnit, Rank, User } from '../types';
import { CONTAINER_MIN, isShownAt, resolveUtility, type LayoutEnv } from './fixtures/containerLayout';

// =============================================================================
// =============================================================================
// The REAL DutyRosterView against mocked hooks, with the member chip's roster published the way
// MembersProvider publishes it. What is pinned, all by rendering:
//
// Unchanged in meaning.
//   - there is NO force on/off control for ANY permission set — an officer may only CLEAR a LIVE
//     shift, never their own, through a confirm that promises only what the member gets.
//   - duty is the SHIFT board read at this tab's clock: a row the server sent as available
//     whose end has passed reads Lapsed here, with "ended HH:MM".
//   - the heartbeat bucket is a mono QUIET on a live row, its column only when a row carries it;
//   - "on duty" in the count line is THE one reading, the server's onDutyCount.
//   - the title is Personnel with a count line; pills count the rows by duty word;
//   - the default order is Available → Tasked → Lapsed → rank → name, in both arrangements;
//   - By unit: a header per unit "{Unit} · {n} on duty of {m}", a sub-unit names its parent, No unit last;
//   - the Capability filter lists what live shifts declared and narrows to them;
//   - an org with no shifts, a board that could not be read, and shift rows withheld from this
//     viewer each say so in one line and draw NO duty column, pill or capability filter;
//   - a roster that did not load says so (Try again); a saturated roster carries the Provenance line;
//   - each row's person is the member chip, the link to the record when the viewer can open it.

const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const STARTED = new Date(Date.now() - 60 * 60 * 1000).toISOString();
/** A shift the server still calls available, whose clock ran out five minutes ago. */
const PAST_END = new Date(Date.now() - 5 * 60 * 1000).toISOString();
const PAST_END_HHMM = PAST_END.slice(11, 16); // the viewer's prefs are UTC / 24h below

const shift = (over: Partial<DutyShiftWire> & Pick<DutyShiftWire, 'id' | 'userId' | 'state'>): DutyShiftWire => ({
    capability: null,
    startedAt: STARTED, endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
    ...over,
});

const rank = (id: number, name: string, sortOrder: number): Rank => ({ id, name, sortOrder } as Rank);
const CAPTAIN = rank(1, 'Captain', 1);
const ENSIGN = rank(2, 'Ensign', 5);

const member = (id: number, name: string, over: Partial<User> = {}): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase(), role: 'Member', isDuty: false, permissions: [], createdAt: '',
    ...over,
} as User);

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    canOpenRecord: true,
    dutyMode: 'availability' as DutyMode,
    onDutyCount: 0,
    shifts: [] as DutyShiftWire[],
    members: [] as User[],
    units: [] as OrganizationalUnit[],
    ranks: [] as Rank[],
    usersMeta: null as ListMeta | null,
    rosterState: 'loaded' as 'pending' | 'loaded' | 'missing',
    dutyUnknown: false,
    shiftsWithheld: false,
    currentUserId: 99,
    clearDuty: vi.fn(async () => {}),
    confirm: vi.fn(async () => true),
    addToast: vi.fn(),
    viewMemberProfile: vi.fn(),
    refreshDuty: vi.fn(async () => {}),
    refreshRoster: vi.fn(async () => {}),
    elements: [] as DutyElementWire[],
    elementsWithheld: false,
    elementsUnknown: false,
    isClient: false,
    rosterTab: null as null | 'roster' | 'cover' | 'rota',
    rosterWeek: null as string | null,
    openRoster: vi.fn(),
    replaceRoster: vi.fn(),
    leaveCrew: vi.fn(async () => {}),
    setCrewSeat: vi.fn(async (_seat: string) => {}),
    standDownCrew: vi.fn(async (_id: string) => {}),
    standDownCrewAsOfficer: vi.fn(async (_id: string) => {}),
    watchCover: vi.fn((_week: string | null, _zone: string) => () => {}),
}));

vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.members,
        units: h.units,
        ranks: h.ranks,
        usersMeta: h.usersMeta,
        rosterState: h.rosterState,
        dutyMode: h.dutyMode,
        onDutyCount: h.onDutyCount,
        shifts: h.shifts,
        myShift: h.shifts.find(s => s.userId === h.currentUserId) ?? null,
        shiftFor: (userId: number) => h.shifts.find(s => s.userId === userId) ?? null,
        dutyUnknown: h.dutyUnknown,
        shiftsWithheld: h.shiftsWithheld,
        refreshDuty: h.refreshDuty,
        refreshRoster: h.refreshRoster,
        elements: h.elements,
        elementsWithheld: h.elementsWithheld,
        elementsUnknown: h.elementsUnknown,
        myElement: (() => {
            const mine = h.shifts.find(s => s.userId === h.currentUserId);
            return mine ? h.elements.find(e => e.members.some(m => m.shiftId === mine.id)) ?? null : null;
        })(),
        specializationTags: [],
        cover: { week: null, zone: 'UTC', state: 'idle', cover: null },
        watchCover: h.watchCover,
        refreshCover: vi.fn(async () => {}),
        claimWatch: vi.fn(async () => {}),
        dropWatch: vi.fn(async () => {}),
        addWatches: vi.fn(async () => 0),
        repeatWatchWeek: vi.fn(async () => 0),
        removeWatch: vi.fn(async () => {}),
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [] }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: h.currentUserId, name: 'Officer' },
        hasPermission: (p: string) => h.permissions.includes(p),
        clearDuty: h.clearDuty,
        leaveCrew: h.leaveCrew,
        setCrewSeat: h.setCrewSeat,
        standDownCrew: h.standDownCrew,
        standDownCrewAsOfficer: h.standDownCrewAsOfficer,
    }),
    // The viewer's prefs pinned to UTC / 24h so "ended HH:MM" is deterministic.
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ confirm: h.confirm, addToast: h.addToast }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewMemberProfile: h.viewMemberProfile, rosterTab: h.rosterTab, rosterWeek: h.rosterWeek, openRoster: h.openRoster, replaceRoster: h.replaceRoster }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.permissions.includes(p), isClient: h.isClient, features: {}, governmentsEnabled: false }),
}));
// The record's gate is Lane C's (lib/navManifest.ts); here it is the switch the view reads.
vi.mock('../lib/viewGates', () => ({
    canOpenView: (view: string) => (view === 'member-record' ? h.canOpenRecord : true),
}));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const DutyRosterView = (await import('../components/views/personnel/DutyRosterView')).default;
const { MemberChipRosterContext } = await import('../components/shared/ui/surface/memberChipRoster');

/** The roster MembersProvider would publish for the same fixtures. */
const tree = () => (
    <MemberChipRosterContext
        value={{
            byId: new Map(h.members.map((m) => [m.id, m] as const)),
            shiftFor: (id: number) => h.shifts.find((s) => s.userId === id) ?? null,
            shiftsVisible: h.dutyMode !== 'off' && !h.dutyUnknown && !h.shiftsWithheld,
            clientRoleId: 9,
            prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
        }}
    >
        <DutyRosterView />
    </MemberChipRosterContext>
);
const renderView = () => render(tree());

/** Four members, four states: Ann available, Bob tasked, Cid lapsed (the clock ended it at 10:15Z), Dee off. */
const seed = () => {
    h.members = [member(1, 'Ann'), member(2, 'Bob'), member(3, 'Cid'), member(4, 'Dee')];
    h.shifts = [
        shift({ id: 's1', userId: 1, state: 'available', capability: 'Escort' }),
        shift({ id: 's2', userId: 2, state: 'tasked', capability: 'Medical' }),
        shift({ id: 's3', userId: 3, state: 'lapsed', endsAt: '2026-09-20T10:15:00Z', endedAt: '2026-09-20T10:15:00Z', endedReason: 'expired' }),
    ];
    h.onDutyCount = 2;
};

const rows = () => screen.queryAllByTestId('roster-row');
const NAME_RE = /^(Ann|Bob|Cid|Dee|Eve|Fay)$/;
const rowNames = () => rows().map(r => within(r).getByText(NAME_RE).textContent);
const rowOf = (name: string) => rows().find(r => within(r).queryByText(name) !== null);
const chipsIn = (el: HTMLElement) => Array.from(el.querySelectorAll('[data-status]')).map(c => c.getAttribute('data-status'));
const pill = (label: RegExp) => within(screen.getByRole('group', { name: 'Filter by duty' })).getByRole('button', { name: label });
const toList = () => fireEvent.click(screen.getByRole('radio', { name: 'List' }));
const countLine = () => screen.getByTestId('personnel-count').textContent;
/** A FilterBar facet's menu pill ("Unit Any"), its choices as [word, count], and a pick by word. */
const facet = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name} `) });
const openMenu = (name: string) => { fireEvent.click(facet(name)); return within(screen.getByRole('menu', { name })).getAllByRole('menuitemradio'); };
const menuWords = (name: string) => {
    const words = openMenu(name).map((i) => [i.children[0]?.textContent ?? '', i.children[1]?.tagName === 'SPAN' ? i.children[1].textContent ?? '' : '']);
    fireEvent.click(facet(name));
    return words;
};
const pickFacet = (name: string, word: string) => {
    const item = openMenu(name).find((i) => i.children[0]?.textContent === word);
    if (!item) throw new Error(`no ${word} in ${name}`);
    fireEvent.click(item);
};

beforeEach(() => {
    h.permissions = [];
    h.canOpenRecord = true;
    h.dutyMode = 'availability';
    h.currentUserId = 99;
    h.units = [];
    h.ranks = [];
    h.usersMeta = null;
    h.rosterState = 'loaded';
    h.dutyUnknown = false;
    h.shiftsWithheld = false;
    h.elements = [];
    h.elementsWithheld = false;
    h.elementsUnknown = false;
    h.isClient = false;
    h.rosterTab = null;
    h.rosterWeek = null;
    seed();
    vi.clearAllMocks();
    h.confirm.mockResolvedValue(true);
    h.clearDuty.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('there is no force control for any permission set', () => {
    it.each([
        [[]],
        [['user:toggle_duty']],
        [['request:dispatch']],
        [['admin:access', 'request:dispatch', 'user:toggle_duty', 'request:dispatch']],
    ])('renders no force / set-duty control with %j', (perms) => {
        h.permissions = perms;
        renderView();
        expect(screen.queryByTitle(/force/i)).toBeNull();
        expect(screen.queryByRole('button', { name: /force|set (on|off) duty|bring on duty/i })).toBeNull();
        expect(document.body.textContent).not.toMatch(/force (on|off) duty|set (on|off) duty/i);
    });
});

describe('the title, the count line and the pills', () => {
    it('is Personnel, and "on duty" is the server\'s onDutyCount, not a count over the rows', () => {
        h.onDutyCount = 7; // deliberately not the two live rows: the reading, not a filter
        renderView();
        expect(screen.getByRole('heading', { level: 1, name: 'Personnel' })).toBeInTheDocument();
        expect(countLine()).toBe('4 members · 7 on duty');
        // The kit header, as every module's: its glyph, the title and the two figures as its facts; flush across the page.
        const bar = document.querySelector('[data-module-header]') as HTMLElement;
        expect(within(bar).getByRole('heading', { level: 1, name: 'Personnel' })).toBeInTheDocument();
        expect(bar.querySelector('[data-module-glyph] .fa-users')).not.toBeNull();
        expect(bar.querySelector('[data-module-meta]')).toHaveTextContent('4 members · 7 on duty');
        expect(bar.parentElement).toBe(screen.getByTestId('personnel-view'));
        // The body under it is on the one module cap and the house gutter.
        const body = bar.nextElementSibling as HTMLElement;
        expect(body).toHaveAttribute('data-page-body', 'default');
        expect(body).toHaveClass('mx-auto', 'max-w-[1480px]', 'px-4', 'md:px-8');
    });

    it('counts the rows by duty word, and each pill narrows to its word', () => {
        renderView();
        expect(pill(/^all/i)).toHaveTextContent('All 4');
        expect(pill(/^available/i)).toHaveTextContent('Available 1');
        expect(pill(/^tasked/i)).toHaveTextContent('Tasked 1');
        expect(pill(/^lapsed/i)).toHaveTextContent('Lapsed 1');
        expect(pill(/^off duty/i)).toHaveTextContent('Off duty 1');
        fireEvent.click(pill(/^available/i));
        expect(rowNames()).toEqual(['Ann']);
        fireEvent.click(pill(/^lapsed/i));
        expect(rowNames()).toEqual(['Cid']);
        const cid = rowOf('Cid')!;
        expect(chipsIn(cid)).toEqual(['Lapsed']);
        expect(within(cid).getByText(/ended 10:15/)).toBeInTheDocument();
        fireEvent.click(pill(/^off duty/i));
        expect(rowNames()).toEqual(['Dee']);
        // Off is the absence of a lease — no chip, the words faintly.
        expect(chipsIn(rowOf('Dee')!)).toEqual([]);
        expect(within(rowOf('Dee')!).getByText('Off duty')).toBeInTheDocument();
    });
});

describe('the default order: Available → Tasked → Lapsed → rank → name, in both arrangements', () => {
    beforeEach(() => {
        h.members = [
            member(4, 'Dee'),
            member(3, 'Cid'),
            member(6, 'Fay', { rank: ENSIGN }),
            member(5, 'Eve', { rank: CAPTAIN }),
            member(2, 'Bob'),
            member(1, 'Ann'),
        ];
        h.shifts = [
            shift({ id: 's3', userId: 3, state: 'lapsed', endsAt: PAST_END, endedAt: PAST_END, endedReason: 'expired' }),
            shift({ id: 's2', userId: 2, state: 'tasked' }),
            shift({ id: 's6', userId: 6, state: 'available' }),
            shift({ id: 's5', userId: 5, state: 'available' }),
            shift({ id: 's1', userId: 1, state: 'available' }),
        ];
    });

    it('By unit (everyone under No unit here)', () => {
        renderView();
        // Available: Eve (Captain) before Fay (Ensign) before Ann (no rank); then Bob; then Cid; then Dee.
        expect(rowNames()).toEqual(['Eve', 'Fay', 'Ann', 'Bob', 'Cid', 'Dee']);
    });

    it('List, and the Status sort reverses on a second press', () => {
        renderView();
        toList();
        expect(rowNames()).toEqual(['Eve', 'Fay', 'Ann', 'Bob', 'Cid', 'Dee']);
        fireEvent.click(screen.getByRole('button', { name: 'Sort by status' }));
        expect(rowNames()).toEqual(['Dee', 'Cid', 'Bob', 'Eve', 'Fay', 'Ann']);
        fireEvent.click(screen.getByRole('button', { name: 'Sort by member' }));
        expect(rowNames()).toEqual(['Ann', 'Bob', 'Cid', 'Dee', 'Eve', 'Fay']);
    });
});

describe('By unit', () => {
    beforeEach(() => {
        h.units = [
            { id: 10, name: 'Recovery Command' },
            { id: 11, name: '2nd Wing', parentUnitId: 10 },
        ] as OrganizationalUnit[];
        h.members = [
            member(1, 'Ann', { unit: { id: 10, name: 'Recovery Command' } as OrganizationalUnit }),
            member(2, 'Bob', { unit: { id: 11, name: '2nd Wing' } as OrganizationalUnit }),
            member(3, 'Cid', { unit: { id: 11, name: '2nd Wing' } as OrganizationalUnit }),
            member(4, 'Dee'),
        ];
    });

    it('heads each unit with its on-duty count of its own members; a sub-unit names its parent; No unit is last', () => {
        renderView();
        const heads = screen.getAllByTestId('roster-unit').map((el) => el.textContent);
        expect(heads).toEqual([
            'Recovery Command· 1 on duty of 1',
            'Recovery Command › 2nd Wing· 1 on duty of 2',
            'No unit· 0 on duty of 1',
        ]);
        expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(3);
    });

    it('with duty off, the headers count members', () => {
        h.dutyMode = 'off';
        renderView();
        expect(screen.getAllByTestId('roster-unit').map((el) => el.textContent)).toEqual([
            'Recovery Command· 1 member',
            'Recovery Command › 2nd Wing· 2 members',
            'No unit· 1 member',
        ]);
    });

    it('the Unit menu lists parents before their sub-units, a sub-unit named with its parent, each counted with its sub-units', () => {
        renderView();
        expect(menuWords('Unit')).toEqual([['Any', '4'], ['Recovery Command', '3'], ['Recovery Command \u203A 2nd Wing', '2'], ['No unit', '1']]);
    });

    it('the Unit filter keeps the unit and its sub-units; No unit keeps only the unassigned', () => {
        renderView();
        pickFacet('Unit', 'Recovery Command');
        expect(rowNames()).toEqual(['Ann', 'Bob', 'Cid']);
        expect(facet('Unit')).toHaveTextContent('Recovery Command');
        pickFacet('Unit', 'No unit');
        expect(rowNames()).toEqual(['Dee']);
        // The set facet's own clear takes it off, and nothing else.
        fireEvent.click(screen.getByRole('button', { name: 'Clear Unit' }));
        expect(rows()).toHaveLength(4);
    });

    it('a facet counts with every OTHER filter applied: the duty pill narrows the Unit menu\'s counts', () => {
        h.shifts = [shift({ id: 's1', userId: 1, state: 'available' }), shift({ id: 's2', userId: 2, state: 'available' })];
        renderView();
        fireEvent.click(pill(/^available/i));
        expect(menuWords('Unit')).toEqual([['Any', '2'], ['Recovery Command', '2'], ['Recovery Command \u203A 2nd Wing', '1'], ['No unit', '0']]);
    });
});

describe('the Capability filter', () => {
    it('lists what live shifts declared, and narrows to them', () => {
        // Cid's shift has lapsed: what he declared is not on offer.
        h.shifts[2] = { ...h.shifts[2], capability: 'Salvage' };
        renderView();
        expect(menuWords('Capability')).toEqual([['Any', '4'], ['Escort', '1'], ['Medical', '1']]);
        pickFacet('Capability', 'Medical');
        expect(rowNames()).toEqual(['Bob']);
    });

    it.each([
        ['duty off', () => { h.dutyMode = 'off'; }],
        ['the board unknown', () => { h.dutyUnknown = true; }],
        ['shifts withheld', () => { h.shiftsWithheld = true; }],
    ])('is absent with %s, as are the pills and every duty column', (_label, arrange) => {
        arrange();
        renderView();
        expect(screen.queryByRole('button', { name: /^Capability / })).toBeNull();
        expect(screen.queryByRole('group', { name: 'Filter by duty' })).toBeNull();
        expect(screen.queryByText(/^Status$/)).toBeNull();
        expect(rows().flatMap(chipsIn)).toEqual([]);
        expect(document.querySelector('[data-pip]')).toBeNull();
        expect(rowNames().sort()).toEqual(['Ann', 'Bob', 'Cid', 'Dee']);
    });
});

describe('when duty is not a reading, one line says which', () => {
    it('the board could not be read: never "nobody on duty", and Try again refetches the board', () => {
        h.dutyUnknown = true;
        h.onDutyCount = 0;
        renderView();
        expect(screen.getByTestId('duty-unknown')).toHaveTextContent("Couldn't read duty.");
        expect(countLine()).toBe('4 members');
        fireEvent.click(within(screen.getByTestId('duty-unknown')).getByRole('button', { name: 'Try again' }));
        expect(h.refreshDuty).toHaveBeenCalledTimes(1);
    });

    it('shift rows withheld from this viewer', () => {
        h.shiftsWithheld = true;
        h.shifts = [];
        h.onDutyCount = 3;
        renderView();
        expect(screen.getByTestId('shifts-withheld')).toHaveTextContent("You can't see shifts.");
        expect(countLine()).toBe('4 members · 3 on duty');
    });

    it('an org that runs no shifts: no chip and no clear control, even with a stale shift on the wire', () => {
        h.dutyMode = 'off';
        h.onDutyCount = 0;
        h.permissions = ['request:dispatch'];
        renderView();
        expect(screen.getByText('This org does not run shifts.')).toBeInTheDocument();
        expect(countLine()).toBe('4 members');
        expect(rows().flatMap(chipsIn)).toEqual([]);
        expect(screen.queryByRole('button', { name: /clear duty/i })).toBeNull();
        expect(screen.queryByText(/^signal$/i)).toBeNull();
        expect(screen.queryByText(/^presence$/i)).toBeNull();
    });
});

describe('the roster\'s own states', () => {
    it('a roster that did not load says so, claims no empty org, and Try again refetches it', () => {
        h.rosterState = 'missing';
        h.members = [];
        renderView();
        expect(screen.getByRole('alert')).toHaveTextContent("The roster didn't load.");
        expect(screen.queryByText('No members yet.')).toBeNull();
        fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
        expect(h.refreshRoster).toHaveBeenCalledTimes(1);
    });

    it('a saturated roster carries the Provenance line', () => {
        h.usersMeta = { cap: 4, returned: 4, saturated: true, oldestIncludedAt: null };
        renderView();
        expect(document.querySelector('[data-provenance="partial"]')).not.toBeNull();
    });

    it('loads with skeleton rows, not a spinner', () => {
        h.rosterState = 'pending';
        h.members = [];
        renderView();
        expect(screen.getByRole('status')).toHaveTextContent('Loading personnel…');
        expect(rows()).toEqual([]);
    });

    it('a filter that matches nobody says so, and Clear filters restores the list', () => {
        renderView();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search personnel' }), { target: { value: 'zzz' } });
        return waitFor(() => expect(screen.getByText('No one matches these filters.')).toBeInTheDocument()).then(() => {
            fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
            return waitFor(() => expect(rows()).toHaveLength(4));
        });
    });
});

describe('each row\'s person is the member chip', () => {
    it('links to the record when the viewer can open it; the row\'s empty space is the same link for a mouse', () => {
        renderView();
        const link = screen.getByRole('link', { name: "Open Ann's record" });
        expect(link).toHaveAttribute('href', '?view=member-record&member=1');
        fireEvent.click(link);
        expect(h.viewMemberProfile).toHaveBeenCalledTimes(1);
        expect(h.viewMemberProfile).toHaveBeenLastCalledWith(h.members[0]);
        fireEvent.click(rowOf('Bob')!);
        expect(h.viewMemberProfile).toHaveBeenCalledTimes(2);
        expect(h.viewMemberProfile).toHaveBeenLastCalledWith(h.members[1]);
    });

    it('is text, and the row inert, when the viewer cannot open records', () => {
        h.canOpenRecord = false;
        renderView();
        expect(screen.queryAllByRole('link')).toEqual([]);
        fireEvent.click(rowOf('Ann')!);
        expect(h.viewMemberProfile).not.toHaveBeenCalled();
    });
});

// The row opens a record (a mouse convenience), so resting on it or focusing into it starts the record's CODE, through
// lib/screenPreload.ts, and never its data; a row that opens nothing starts nothing.
describe('the record\'s code on the row\'s intent', () => {
    const recordCode = () => {
        const c = { here: false, preload: vi.fn(async () => { c.here = true; }), isLoaded: () => c.here };
        return c;
    };
    afterEach(async () => {
        const { registerViewCode } = await import('../lib/screenPreload');
        registerViewCode({}, {});
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('a resting pointer or the focus on a row starts member-record\'s code, and nothing is read or opened', async () => {
        const { registerViewCode, HOVER_MS } = await import('../lib/screenPreload');
        const code = recordCode();
        registerViewCode({ 'member-record': code }, {});
        renderView();
        const fetchSpy = vi.fn(() => Promise.reject(new Error('no fetch')));
        vi.stubGlobal('fetch', fetchSpy);
        vi.useFakeTimers();
        const row = rowOf('Bob')!;
        fireEvent.pointerEnter(row);
        act(() => { vi.advanceTimersByTime(HOVER_MS); });
        expect(code.preload).toHaveBeenCalledTimes(1);
        fireEvent.pointerLeave(row);
        fireEvent.focus(row);
        expect(code.preload).toHaveBeenCalledTimes(2);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(h.viewMemberProfile).not.toHaveBeenCalled();
    });

    it('a row that opens nothing (the viewer cannot open records) starts nothing', async () => {
        const { registerViewCode, HOVER_MS } = await import('../lib/screenPreload');
        const code = recordCode();
        registerViewCode({ 'member-record': code }, {});
        h.canOpenRecord = false;
        renderView();
        vi.useFakeTimers();
        const row = rowOf('Bob')!;
        fireEvent.pointerEnter(row);
        fireEvent.pointerDown(row);
        fireEvent.focus(row);
        act(() => { vi.advanceTimersByTime(HOVER_MS * 2); });
        expect(code.preload).not.toHaveBeenCalled();
    });
});

describe('the clock is read here: a row whose endsAt has passed is Lapsed before any refetch', () => {
    beforeEach(() => {
        h.shifts = [
            shift({ id: 's1', userId: 1, state: 'available', capability: 'Escort', endsAt: PAST_END }),
            shift({ id: 's2', userId: 2, state: 'tasked', capability: 'Medical' }),
            shift({ id: 's3', userId: 3, state: 'lapsed', endsAt: '2026-09-20T10:15:00Z', endedAt: '2026-09-20T10:15:00Z', endedReason: 'expired' }),
        ];
        h.onDutyCount = 1;
    });

    it('counts her Lapsed, lists her with the Lapsed chip and "ended HH:MM", and no time left', () => {
        renderView();
        expect(pill(/^available/i)).toHaveTextContent('Available 0');
        expect(pill(/^lapsed/i)).toHaveTextContent('Lapsed 2');
        const ann = rowOf('Ann')!;
        expect(chipsIn(ann)).toEqual(['Lapsed']);
        expect(within(ann).getByText(`ended ${PAST_END_HHMM}`)).toBeInTheDocument();
        expect(within(ann).queryByText(/-\d|\dh|\dm$/)).toBeNull();
        // Tasked (Bob), then the two lapsed, then Dee.
        expect(rowNames()).toEqual(['Bob', 'Ann', 'Cid', 'Dee']);
    });

    it('offers no Clear on her row — nothing live to clear — and no QUIET (the bucket is about a live row)', () => {
        h.permissions = ['request:dispatch'];
        h.shifts[0] = { ...h.shifts[0], presence: 'quiet' };
        h.shifts[1] = { ...h.shifts[1], presence: 'fresh' };
        renderView();
        expect(screen.getAllByRole('button', { name: /clear duty for/i }).map(b => b.getAttribute('aria-label')))
            .toEqual(['Clear duty for Bob']);
        expect(within(rowOf('Ann')!).queryByText(/quiet/i)).toBeNull();
    });
});

describe('the words are the registry\'s and no other', () => {
    it('renders Available / Tasked / Lapsed chips only, and never Active / Offline', () => {
        renderView();
        const all = rows().flatMap(chipsIn);
        expect(all.sort()).toEqual(['Available', 'Lapsed', 'Tasked']);
        expect(chipsIn(rowOf('Ann')!)).toEqual(['Available']);
        expect(chipsIn(rowOf('Bob')!)).toEqual(['Tasked']);
        expect(document.body.textContent).not.toMatch(/\bactive\b|offline/i);
    });

    it('shows the capability and the time left on a live row, and nothing on an off row', () => {
        renderView();
        const ann = rowOf('Ann')!;
        expect(within(ann).getByText('Escort')).toBeInTheDocument();
        expect(within(ann).getByText(/^(1h 5\dm|2h)$/)).toBeInTheDocument();
        expect(within(rowOf('Dee')!).queryByText(/\dh|\dm/)).toBeNull();
    });
});

describe('on a phone, duty is a WORD, never colour alone', () => {
    // The Status column appears from @xl/roster (576 px). Below it a row's only duty signal was the
    // avatar's 8 px pip, Available and Tasked told apart by hue, its word sr-only. The rows' classes
    // are resolved by tests/fixtures/containerLayout.ts at a 390 phone (the roster is 356 px inside
    // its 16 px gutters) and at a desktop roster.
    const PHONE: LayoutEnv = { viewport: 390, containers: { roster: 356 } };
    const DESKTOP: LayoutEnv = { viewport: 1440, containers: { roster: 1000 } };
    const WORD = /^(Available|Tasked|Lapsed|Off duty)$/;
    const wordsShown = (name: string, env: LayoutEnv): string[] => {
        const row = rowOf(name);
        if (!row) throw new Error(`no row for ${name}`);
        return within(row).queryAllByText(WORD).filter((el) => isShownAt(el, env, row)).map((el) => el.textContent ?? '');
    };

    it('each live or lapsed row says its word at a 356 px roster; an off row says nothing, as it draws no pip', () => {
        renderView();
        expect(wordsShown('Ann', PHONE)).toEqual(['Available']);
        expect(wordsShown('Bob', PHONE)).toEqual(['Tasked']);
        expect(wordsShown('Cid', PHONE)).toEqual(['Lapsed']);
        expect(wordsShown('Dee', PHONE)).toEqual([]);
    });

    it('in List too', () => {
        renderView();
        toList();
        expect(wordsShown('Ann', PHONE)).toEqual(['Available']);
        expect(wordsShown('Bob', PHONE)).toEqual(['Tasked']);
    });

    it('from @xl the Status column says it once per row, with "Off duty" and a lapsed row\'s end', () => {
        renderView();
        expect(wordsShown('Ann', DESKTOP)).toEqual(['Available']);
        expect(wordsShown('Bob', DESKTOP)).toEqual(['Tasked']);
        expect(wordsShown('Cid', DESKTOP)).toEqual(['Lapsed']);
        expect(wordsShown('Dee', DESKTOP)).toEqual(['Off duty']);
        const cid = rowOf('Cid');
        if (!cid) throw new Error('no row for Cid');
        expect(isShownAt(within(cid).getByText(/ended 10:15/), DESKTOP, cid)).toBe(true);
        expect(isShownAt(within(cid).getByText(/ended 10:15/), PHONE, cid)).toBe(false);
    });
});

// The wire field is still `presence` (the heartbeat bucket, lib/db/duty.ts). The COLUMN is headed
// "Signal": "Presence" is the name of the v16.x opt-in feature.
describe('the presence bucket (the Signal column)', () => {
    it('has no column and no QUIET when no row carries the field (the server omitted it)', () => {
        renderView();
        expect(screen.queryByText(/^signal$/i)).toBeNull();
        expect(screen.queryByText(/^presence$/i)).toBeNull();
        expect(screen.queryByText(/quiet/i)).toBeNull();
    });

    it('renders the mono QUIET only on the row whose wire says quiet, and the column once any row carries the field', () => {
        h.shifts = [
            shift({ id: 's1', userId: 1, state: 'available', presence: 'fresh' }),
            shift({ id: 's2', userId: 2, state: 'tasked', presence: 'quiet' }),
        ];
        renderView();
        expect(screen.getByText(/^signal$/i)).toBeInTheDocument();
        expect(screen.queryByText(/^presence$/i)).toBeNull();
        expect(within(rowOf('Ann')!).queryByText(/quiet/i)).toBeNull();
        const quiet = within(rowOf('Bob')!).getByText(/quiet/i);
        expect(quiet).toHaveAttribute('role', 'status');
        expect(quiet).not.toHaveAttribute('data-status');
    });
});

describe('an officer may CLEAR a live shift, never set one', () => {
    it('renders no clear control without request:dispatch', () => {
        h.permissions = ['user:toggle_duty'];
        renderView();
        expect(screen.queryByRole('button', { name: /clear duty/i })).toBeNull();
    });

    it('renders clear on LIVE rows only with request:dispatch, and calls clearDuty(id) through the confirm', async () => {
        h.permissions = ['request:dispatch'];
        renderView();
        expect(screen.getAllByRole('button', { name: /clear duty for/i }).map(b => b.getAttribute('aria-label')).sort())
            .toEqual(['Clear duty for Ann', 'Clear duty for Bob']);
        expect(within(rowOf('Cid')!).queryByRole('button', { name: /clear duty/i })).toBeNull();
        expect(within(rowOf('Dee')!).queryByRole('button', { name: /clear duty/i })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Clear duty for Ann' }));
        expect(h.confirm).toHaveBeenCalledWith({
            title: 'Clear their duty?',
            message: 'Ann will be taken off duty and told.',
            confirmText: 'Clear duty',
        });
        await waitFor(() => expect(h.clearDuty).toHaveBeenCalledWith(1));
        expect(h.clearDuty).toHaveBeenCalledTimes(1);
        expect(h.addToast).not.toHaveBeenCalled();
        // The row's click (the record) did not fire from the button.
        expect(h.viewMemberProfile).not.toHaveBeenCalled();
    });

    it('never claims the member is told WHO cleared them', () => {
        h.permissions = ['request:dispatch'];
        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Clear duty for Ann' }));
        const { message } = (h.confirm.mock.calls as unknown as Array<[{ message: string }]>)[0][0];
        expect(message).not.toMatch(/you did it|by you|your name|who/i);
    });

    it('does nothing when the confirm is declined', async () => {
        h.permissions = ['request:dispatch'];
        h.confirm.mockResolvedValue(false);
        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Clear duty for Bob' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.clearDuty).not.toHaveBeenCalled();
    });

    it('never offers Clear on the officer\'s OWN row, in either arrangement', () => {
        h.permissions = ['request:dispatch'];
        h.currentUserId = 1; // the viewer IS Ann, who holds a live shift
        renderView();
        expect(screen.getAllByRole('button', { name: /clear duty for/i }).map(b => b.getAttribute('aria-label')))
            .toEqual(['Clear duty for Bob']);
        expect(within(rowOf('Ann')!).queryByRole('button', { name: /clear duty/i })).toBeNull();
        toList();
        expect(screen.getAllByRole('button', { name: /clear duty for/i }).map(b => b.getAttribute('aria-label')))
            .toEqual(['Clear duty for Bob']);
    });

    it('surfaces a refused clear as a toast with the server\'s message, and releases the row', async () => {
        h.permissions = ['request:dispatch'];
        h.clearDuty.mockRejectedValueOnce(new Error('Nothing live to clear.'));
        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Clear duty for Ann' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][0]).toBe('Duty was not cleared');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'Nothing live to clear.' });
        h.clearDuty.mockResolvedValueOnce(undefined);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear duty for Bob' })); });
        await waitFor(() => expect(h.clearDuty).toHaveBeenCalledWith(2));
    });
});

describe('one filter bar and one page footer: the page scrolls once and pages 25 members at a time', () => {
    /** Alpha holds 20 members and Bravo 10, nobody on duty: page 1 breaks inside Bravo. */
    const bigOrg = () => {
        h.units = [{ id: 10, name: 'Alpha' }, { id: 20, name: 'Bravo' }] as OrganizationalUnit[];
        h.members = Array.from({ length: 30 }, (_, i) => member(100 + i, `M${String(i).padStart(2, '0')}`, {
            unit: (i < 20 ? { id: 10, name: 'Alpha' } : { id: 20, name: 'Bravo' }) as OrganizationalUnit,
        }));
        h.shifts = [];
    };
    const heads = () => screen.getAllByTestId('roster-unit').map((el) => `${el.textContent}${el.hasAttribute('data-continued') ? ' [c]' : ''}`);
    const pager = () => screen.getByRole('navigation', { name: 'Personnel pages' });
    beforeEach(() => { try { window.localStorage.clear(); } catch { /* storage may be off */ } });

    it('is the kit FilterBar: a named search region, the search top-left, Unit / Rank / Capability as menus, the duty pills as its quick row', () => {
        renderView();
        const bar = screen.getByRole('search', { name: 'Filter personnel' });
        const controls = within(bar).getAllByRole('searchbox').concat(within(bar).getAllByRole('button'));
        expect(controls[0]).toHaveAccessibleName('Search personnel');
        expect(within(bar).getByRole('button', { name: 'Unit Any' })).toHaveAttribute('aria-haspopup', 'menu');
        expect(within(bar).getByRole('button', { name: 'Rank Any' })).toHaveAttribute('aria-haspopup', 'menu');
        expect(within(bar).getByRole('button', { name: 'Capability Any' })).toHaveAttribute('aria-haspopup', 'menu');
        expect(within(bar).getByRole('group', { name: 'Filter by duty' })).toBeInTheDocument();
        expect(within(bar).getByRole('radiogroup', { name: 'Arrange' })).toBeInTheDocument();
        // Nothing in the bar scrolls sideways; the live count says what the filters leave.
        expect(bar.querySelector('[class*="overflow-x"]')).toBeNull();
        fireEvent.click(pill(/^available/i));
        expect(bar.querySelector('[data-filter-count]')).toHaveTextContent('1 of 4');
    });

    it('the footer is the kit bar under the Personnel card, never a strip inside it', () => {
        renderView();
        const card = screen.getByRole('region', { name: 'Personnel' });
        expect(pager()).toHaveAttribute('data-pager', 'bar');
        expect(card.contains(pager())).toBe(false);
        expect(card.nextElementSibling).toBe(pager());
    });

    it('says the whole once: the bar counts only while narrowed (the footer says how many), the order at every width', () => {
        renderView();
        const bar = screen.getByRole('search', { name: 'Filter personnel' });
        const line = () => bar.querySelector('[data-filter-count]') as HTMLElement;
        expect(line().textContent).toBe('available first, then rank');
        expect(line().querySelector('.max-md\\:hidden')).toBeNull();
        expect(screen.getByRole('navigation', { name: 'Personnel pages' })).toHaveTextContent('4 members');
        fireEvent.click(pill(/^tasked/i));
        expect(line().textContent).toBe('1 of 4 · available first, then rank');
    });

    it('a lapsed row\'s "ended HH:MM" stands under its word, inside the Status column', () => {
        renderView();
        const cid = rows().find((r) => /Cid/.test(r.textContent ?? '')) as HTMLElement;
        const ended = within(cid).getByText(/ended 10:15/);
        expect(ended.parentElement).toHaveClass('flex-col');
        expect(within(cid).getByTestId('roster-status')).toHaveClass('@xl/roster:overflow-hidden');
    });

    it('a new page rises in (keyed on the page); a unit that has gone drops its filter, never a raw id on the pill', () => {
        bigOrg();
        const view = renderView();
        const body = () => document.querySelector('[data-roster-page]') as HTMLElement;
        expect(body()).toHaveClass('animate-rise');
        const first = body();
        fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));
        expect(body()).not.toBe(first);
        pickFacet('Unit', 'Bravo');
        h.units = [{ id: 10, name: 'Alpha' }] as OrganizationalUnit[];
        view.rerender(tree());
        expect(screen.getByRole('button', { name: 'Unit Any' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Unit 20/ })).toBeNull();
    });

    it('draws no inner scroll box: the view is the one scroller, the list a plain run of rows', () => {
        bigOrg();
        renderView();
        const list = screen.getByRole('region', { name: 'Personnel' });
        expect(list.querySelector('.overflow-y-auto, .overflow-auto, #duty-roster-list')).toBeNull();
        expect(screen.getByTestId('personnel-view')).toHaveClass('overflow-y-auto');
        // 25 rows on page 1, the rest on page 2: no virtual list and no cap.
        expect(rows()).toHaveLength(25);
    });

    it('pages 25 members, says where it is, and a unit\'s head repeats (continued) at the top of a page that starts inside it', () => {
        bigOrg();
        renderView();
        expect(pager()).toHaveTextContent('Page 1 of 2 · 30 members');
        expect(heads()).toEqual(['Alpha· 0 on duty of 20', 'Bravo· 0 on duty of 10']);
        fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));
        expect(pager()).toHaveTextContent('Page 2 of 2 · 30 members');
        expect(rows()).toHaveLength(5);
        expect(heads()).toEqual(['Bravo· 0 on duty of 10· continued [c]']);
        // The focus lands on the list's heading, which names the rows now shown.
        expect(document.activeElement).toHaveTextContent('Members 26 to 30 of 30');
    });

    it('in List the heads go and the sort heads stay; a new filter or order goes back to page 1', () => {
        bigOrg();
        renderView();
        fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));
        toList();
        expect(pager()).toHaveTextContent('Page 1 of 2');
        expect(screen.queryAllByTestId('roster-unit')).toEqual([]);
        fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Sort by member' }));
        expect(pager()).toHaveTextContent('Page 1 of 2');
        fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));
        pickFacet('Unit', 'Bravo');
        expect(within(screen.getByRole('navigation', { name: 'Personnel pages' })).queryByRole('button', { name: /Next/ })).toBeNull();
        expect(rows()).toHaveLength(10);
    });

    it('the reader may take 50 a page, remembered on the device', () => {
        bigOrg();
        renderView();
        fireEvent.click(within(pager()).getByRole('button', { name: /25 per page/ }));
        fireEvent.click(screen.getByRole('menuitemradio', { name: /50 per page/ }));
        expect(rows()).toHaveLength(30);
        expect(window.localStorage.getItem('myrsi.pageSize.v1:personnel-roster')).toBe('50');
    });

    it('the source keeps it so: no VirtualizedList, no CountedFilter of its own, no native select, no sideways box', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const src = readFileSync(join(__dirname, '..', 'components/views/personnel/DutyRosterView.tsx'), 'utf8');
        expect(src).not.toMatch(/VirtualizedList|<CountedFilter|<Select\b|overflow-x-auto|wrap=\{false\}/);
        expect(src).toMatch(/<FilterBar\b/);
        expect(src).toMatch(/<Pager\b/);
    });
});

describe('A declared away in the Status column', () => {
    const DAY = 86_400_000;
    const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
    const status = (name: string) => within(rowOf(name) as HTMLElement).getByTestId('roster-status');

    it('an off-duty member who is away reads Away with the last day, said once (the chip leaves it to the column)', async () => {
        const { awayUntilWords } = await import('../lib/memberChip');
        h.members = h.members.map((m) => (m.id === 4 ? { ...m, awayUntil: dayAhead(3) } : m));
        renderView();
        expect(chipsIn(status('Dee'))).toEqual(['Away']);
        expect(status('Dee')).toHaveTextContent(awayUntilWords(dayAhead(3), Date.now()) as string);
        expect((rowOf('Dee') as HTMLElement).querySelector('[data-member-chip] [data-away]')).toBeNull();
    });

    it('a live shift is the truth about now and wins; a last day already past reads Off duty', () => {
        h.members = h.members.map((m) => (m.id === 1 ? { ...m, awayUntil: dayAhead(3) } : m.id === 4 ? { ...m, awayUntil: dayAhead(-1) } : m));
        renderView();
        expect(chipsIn(status('Ann'))).toEqual(['Available']);
        expect(chipsIn(status('Dee'))).toEqual([]);
        expect(status('Dee')).toHaveTextContent('Off duty');
    });

    it('with no Status column (the org runs no shifts) the chip carries the away line', () => {
        h.dutyMode = 'off';
        h.members = h.members.map((m) => (m.id === 4 ? { ...m, awayUntil: dayAhead(3) } : m));
        renderView();
        expect((rowOf('Dee') as HTMLElement).querySelector('[data-member-chip] [data-away]')).toHaveTextContent(/^Away until /);
    });
});

// =============================================================================
// The roster's crew parts (Duty and Dispatch 10a and 10b; Personnel 2c)
// =============================================================================
// Elements and above: a Crew column, and Your crew card while the viewer is crewed (who is in it with seats and the
// lead, the net, Leave and the stand-downs). The lead's Stand down and the officer's (request:dispatch) are each drawn
// only for their holder; nothing of crews for a Client by the Client role id, whatever the board carries. Watches adds
// the Cover tab, read only while it is on screen.
describe('The Crew column and Your crew card', () => {
    const VIEWER = 99;
    const crew = (over: Partial<DutyElementWire> = {}): DutyElementWire => ({
        id: 'e1', kind: 'crew', callsign: 'Rescue 1', capability: 'Medical', state: 'free', standsDownAt: LIVE_END,
        net: { name: 'MED-NET', heard: true }, hull: null,
        members: [{ shiftId: 's1', seat: 'pilot', isLead: true }, { shiftId: 's9', seat: 'crew', isLead: false }],
        ...over,
    });
    const crewWith = (viewerLeads: boolean) => crew({
        members: [{ shiftId: 's1', seat: 'pilot', isLead: !viewerLeads }, { shiftId: 's9', seat: 'crew', isLead: viewerLeads }],
    });
    const DESKTOP: LayoutEnv = { viewport: 1440, containers: { roster: 1000 } };
    const crewCell = (name: string) => within(rowOf(name) as HTMLElement).queryByTestId('roster-crew');
    /** The viewer on duty (shift s9), in the elements given. */
    const onDuty = (elements: DutyElementWire[]) => {
        h.shifts = [...h.shifts, shift({ id: 's9', userId: VIEWER, state: 'available', capability: 'Medical' })];
        h.elements = elements;
    };

    it.each([
        ['off', false], ['availability', false], ['elements', true], ['watches', true],
    ] as const)('mode %s: the Crew column is drawn only from Elements up', (mode, shown) => {
        h.dutyMode = mode;
        onDuty([crewWith(false), { id: 'e2', kind: 'solo', callsign: null, capability: null, state: 'free', standsDownAt: null, net: null, members: [{ shiftId: 's2', seat: 'crew', isLead: false }] }]);
        renderView();
        expect(screen.queryByTestId('roster-crew-head') !== null).toBe(shown);
        if (!shown) {
            expect(screen.queryAllByTestId('roster-crew')).toHaveLength(0);
            expect(document.body.textContent).not.toContain('Rescue 1');
            return;
        }
        expect(isShownAt(screen.getByTestId('roster-crew-head'), DESKTOP, document.body)).toBe(true);
        expect(crewCell('Ann')).toHaveTextContent('Rescue 1');
        // A solo is not crewed; an off-duty member is not either.
        expect(crewCell('Bob')).toHaveTextContent('·');
        expect(crewCell('Dee')).toHaveTextContent('·');
    });

    it.each([
        ['withheld', () => { h.elementsWithheld = true; }],
        ['unknown', () => { h.elementsUnknown = true; }],
    ])('elements the board %s draw no Crew column and no card', (_name, set) => {
        h.dutyMode = 'elements';
        onDuty([crewWith(true)]);
        set();
        renderView();
        expect(screen.queryByTestId('roster-crew-head')).toBeNull();
        expect(screen.queryByTestId('your-crew')).toBeNull();
    });

    it('Your crew card: who is in it with seats and the lead, the net and when it stands down', () => {
        h.dutyMode = 'elements';
        h.permissions = ['user:toggle_duty'];
        onDuty([crewWith(false)]);
        renderView();
        const card = screen.getByTestId('your-crew');
        expect(card).toHaveAttribute('data-capture', 'classified');
        expect(within(card).getByRole('heading', { name: 'Your crew' })).toHaveClass('text-accent');
        expect(within(card).getByTestId('your-crew-callsign')).toHaveTextContent('Rescue 1');
        expect(card).toHaveTextContent('Who is in it · 2');
        const seats = within(within(card).getByTestId('your-crew-members')).getAllByRole('listitem').map((li) => li.lastElementChild?.textContent);
        expect(seats).toEqual(['Lead · Pilot', 'Crew']);
        expect(within(card).getByTestId('your-crew-net')).toHaveTextContent('MED-NET');
        expect(within(card).getByTestId('your-crew-hull')).toHaveTextContent('No ship set');
        expect(card).toHaveTextContent(/Stands down \d{2}:\d{2}/);
        // No per-member attendance figure: who is in it is chips and seat words, never a count or a share beside them.
        expect(within(card).getByTestId('your-crew-members').textContent).not.toMatch(/\d|%/);
    });

    it("the card carries the viewer's own seat and the ship they may set, by permission (tests/crewShipAndSeat)", async () => {
        h.dutyMode = 'elements';
        h.permissions = ['user:toggle_duty', 'fleet:manage_own'];
        onDuty([crewWith(false)]);
        renderView();
        const card = within(screen.getByTestId('your-crew'));
        expect(card.getByRole('button', { name: 'Set ship' })).toBeInTheDocument();
        expect(card.getByRole('radio', { name: 'Crew' })).toBeChecked();
        fireEvent.click(card.getByRole('radio', { name: 'Pilot' }));
        await waitFor(() => expect(h.setCrewSeat).toHaveBeenCalledWith('pilot'));
    });

    it('a dispatcher who may not hold a shift is offered neither the seat nor the ship', () => {
        h.dutyMode = 'elements';
        h.permissions = ['request:dispatch', 'fleet:manage'];
        onDuty([crewWith(false)]);
        renderView();
        const card = within(screen.getByTestId('your-crew'));
        expect(card.queryByRole('radiogroup')).toBeNull();
        expect(card.queryByRole('button', { name: 'Set ship' })).toBeNull();
    });

    it('Your crew lists the lead first, then the rest in the order they joined (10b, 2c)', () => {
        h.dutyMode = 'elements';
        h.permissions = ['user:toggle_duty'];
        onDuty([crew({
            members: [
                { shiftId: 's1', seat: 'crew', isLead: false },
                { shiftId: 's2', seat: 'pilot', isLead: false },
                { shiftId: 's9', seat: 'crew', isLead: true },
            ],
        })]);
        renderView();
        const items = within(screen.getByTestId('your-crew-members')).getAllByRole('listitem');
        expect(items.map((li) => li.lastElementChild?.textContent)).toEqual(['Lead', 'Crew', 'Pilot']);
    });

    it('the Rank column wears the rank\'s insignia beside its name, and the name alone for a rank without one', () => {
        const icon = 'https://cdn.example.org/captain.webp';
        h.members = [member(1, 'Ann', { rank: { ...CAPTAIN, iconUrl: icon } }), member(2, 'Bob', { rank: ENSIGN }), member(3, 'Cid')];
        renderView();
        const cell = (name: string) => within(rowOf(name) as HTMLElement).getByTestId('roster-rank');
        expect(cell('Ann').querySelector('[data-rank-insignia] img')).toHaveAttribute('src', icon);
        expect(cell('Ann')).toHaveTextContent('Captain');
        expect(cell('Bob').querySelector('[data-rank-insignia]')).toBeNull();
        expect(cell('Bob')).toHaveTextContent('Ensign');
        expect(cell('Cid')).toHaveTextContent('·');
    });

    // Member is `min-w-0 flex-1` and takes what the fixed columns leave, so a column that joins too early leaves the name
    // a sliver (38px at a 1024 viewport with the sidebar, when Crew joined at 2xl). Read off the real render's classes at
    // every container step, the head and every row, for a dispatcher with the Signal and clear-duty columns (the widest
    // line): the name keeps MEMBER_FLOOR, and the rank is drawn exactly once, in the chip's second line until its column
    // joins. The same holds in every mode for the dispatcher's line without the Crew column (the Signal column joined at
    // 2xl and left the name 80px at 3xl, and 0px in List at 5xl), and with no Signal (nobody live, so no presence) but the
    // clear-duty column.
    it.each([
        ['units', 'elements', true], ['list', 'elements', true],
        ['units', 'availability', true], ['list', 'availability', true],
        ['units', 'watches', true], ['list', 'availability', false],
    ] as const)('%s, %s, Signal %s: no step squeezes the name below its floor', (arrangement, mode, presence) => {
        const MEMBER_FLOOR = 120;
        const PAD = 32;   // the line's px-4
        const GAP = 12;   // and its gap-3
        h.dutyMode = mode;
        h.permissions = ['user:toggle_duty', 'request:dispatch'];
        h.members = h.members.map((m) => (m.id === 1 ? { ...m, rank: CAPTAIN } : m));
        onDuty([crewWith(false)]);
        if (presence) h.shifts = h.shifts.map((s) => ({ ...s, presence: 'fresh' as const }));
        renderView();
        if (arrangement === 'list') toList();
        const head = screen.getByTestId('roster-head');
        expect(within(head).queryAllByText('Signal').length > 0).toBe(presence);
        expect(screen.queryByTestId('roster-crew-head') !== null).toBe(mode !== 'availability');
        const lines = [head, ...rows()];
        const widthOf = (el: Element, env: LayoutEnv) => {
            const w = resolveUtility(el, env, (u) => /^w-\d+$/.test(u));
            if (w === null) throw new Error(`a drawn column with no width: ${el.getAttribute('class')}`);
            return Number(w.slice(2)) * 4;
        };
        for (const step of ['xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl']) {
            const box = CONTAINER_MIN[step];
            const env: LayoutEnv = { viewport: 1440, containers: { roster: box } };
            for (const line of lines) {
                const [name, ...cols] = Array.from(line.children).filter((c) => isShownAt(c, env, line));
                expect(name.className).toContain('flex-1');
                const room = box - PAD - cols.reduce((t, c) => t + widthOf(c, env) + GAP, 0);
                expect(room, `${arrangement}, the name at ${box}px`).toBeGreaterThanOrEqual(MEMBER_FLOOR);
            }
            const ann = rowOf('Ann') as HTMLElement;
            expect(within(ann).queryAllByText('Captain').filter((el) => isShownAt(el, env, ann)), `Ann's rank at ${box}px`).toHaveLength(1);
        }
        if (mode !== 'availability') expect(isShownAt(screen.getByTestId('roster-crew-head'), { viewport: 1440, containers: { roster: CONTAINER_MIN['4xl'] } }, document.body)).toBe(true);
    });

    it.each([
        ['not on duty', () => { h.elements = [crew()]; }],
        ['on duty alone', () => onDuty([{ id: 'e9', kind: 'solo', callsign: null, capability: null, state: 'free', standsDownAt: null, net: null, members: [{ shiftId: 's9', seat: 'crew', isLead: false }] }])],
        ['below Elements', () => { h.dutyMode = 'availability'; onDuty([crewWith(true)]); }],
    ])('the card is not drawn for a viewer %s', (_name, set) => {
        h.dutyMode = 'elements';
        h.permissions = ['user:toggle_duty', 'request:dispatch'];
        set();
        renderView();
        expect(screen.queryByTestId('your-crew')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
    });

    it('the lead’s Stand down is the lead’s: their own act, confirmed, on their crew', async () => {
        h.dutyMode = 'elements';
        h.permissions = ['user:toggle_duty'];
        onDuty([crewWith(true)]);
        renderView();
        const card = screen.getByTestId('your-crew');
        const stand = within(card).getByRole('button', { name: 'Stand down' });
        expect(stand).toHaveAttribute('data-stand-down', 'lead');
        fireEvent.click(stand);
        await waitFor(() => expect(h.standDownCrew).toHaveBeenCalledWith('e1'));
        expect(h.standDownCrewAsOfficer).not.toHaveBeenCalled();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Stand down Rescue 1?' }));
    });

    it('a member who neither leads nor holds request:dispatch has Leave and no Stand down', async () => {
        h.dutyMode = 'elements';
        h.permissions = ['user:toggle_duty'];
        onDuty([crewWith(false)]);
        renderView();
        const card = screen.getByTestId('your-crew');
        expect(within(card).queryByRole('button', { name: 'Stand down' })).toBeNull();
        fireEvent.click(within(card).getByRole('button', { name: 'Leave' }));
        await waitFor(() => expect(h.leaveCrew).toHaveBeenCalledTimes(1));
    });

    it('the officer’s Stand down is the request:dispatch holder’s who does not lead it: attributed, the members told', async () => {
        h.dutyMode = 'elements';
        h.permissions = ['user:toggle_duty', 'request:dispatch'];
        onDuty([crewWith(false)]);
        renderView();
        const stand = within(screen.getByTestId('your-crew')).getByRole('button', { name: 'Stand down' });
        expect(stand).toHaveAttribute('data-stand-down', 'officer');
        fireEvent.click(stand);
        await waitFor(() => expect(h.standDownCrewAsOfficer).toHaveBeenCalledWith('e1'));
        expect(h.standDownCrew).not.toHaveBeenCalled();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'Everyone in it stays on duty and is told.' }));
    });

    it('an officer whose user:toggle_duty is gone keeps the officer’s Stand down and loses Leave', () => {
        h.dutyMode = 'elements';
        h.permissions = ['request:dispatch'];
        onDuty([crewWith(true)]);
        renderView();
        const card = screen.getByTestId('your-crew');
        expect(within(card).queryByRole('button', { name: 'Leave' })).toBeNull();
        expect(within(card).getByRole('button', { name: 'Stand down' })).toHaveAttribute('data-stand-down', 'officer');
    });

    it('a Client by the Client role id is drawn nothing of crews or the cover, whatever the board carries', () => {
        h.dutyMode = 'watches';
        h.isClient = true;
        h.permissions = ['user:toggle_duty', 'request:dispatch'];
        h.rosterTab = 'cover';
        onDuty([crewWith(true)]);
        renderView();
        expect(screen.queryByTestId('roster-crew-head')).toBeNull();
        expect(screen.queryAllByTestId('roster-crew')).toHaveLength(0);
        expect(screen.queryByTestId('your-crew')).toBeNull();
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.queryByTestId('cover-tab')).toBeNull();
        expect(h.watchCover).not.toHaveBeenCalled();
        expect(document.body.textContent).not.toContain('Rescue 1');
    });
});

describe('The Cover tab is read only while it is on screen', () => {
    it('the Roster reads no cover; the Cover reads this week in the viewer’s zone', () => {
        h.dutyMode = 'watches';
        h.permissions = ['user:toggle_duty'];
        const { unmount } = renderView();
        expect(within(screen.getByRole('tablist')).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Roster', 'Cover']);
        expect(h.watchCover).not.toHaveBeenCalled();
        unmount();
        h.rosterTab = 'cover';
        renderView();
        expect(screen.getByTestId('cover-tab')).toBeInTheDocument();
        expect(h.watchCover).toHaveBeenCalledWith(null, 'UTC');
    });

    it('choosing a tab moves the address: Cover keeps the week, the Roster drops it', () => {
        h.dutyMode = 'watches';
        h.permissions = ['user:toggle_duty'];
        h.rosterTab = 'cover';
        h.rosterWeek = '2026-10-29';
        renderView();
        fireEvent.click(screen.getByRole('tab', { name: 'Roster' }));
        expect(h.openRoster).toHaveBeenLastCalledWith('roster', null);
    });

    it('a cover address below Watches lands on the Roster and reads nothing', () => {
        h.dutyMode = 'elements';
        h.permissions = ['user:toggle_duty'];
        h.rosterTab = 'cover';
        renderView();
        expect(screen.queryByTestId('cover-tab')).toBeNull();
        expect(h.replaceRoster).toHaveBeenCalledWith(null);
        expect(h.watchCover).not.toHaveBeenCalled();
    });
});

// A duty act resolves at its answer, so an act on someone else keeps its control to the board read.
describe('an officer’s Clear keeps its control to the board read', () => {
    it('the row’s Clear is not free again between the answer and the board', async () => {
        let landed: () => void = () => undefined;
        h.permissions = ['request:dispatch'];
        (h.clearDuty as unknown as { mockResolvedValueOnce: (v: unknown) => void }).mockResolvedValueOnce({ answer: null, board: new Promise<void>((r) => { landed = r; }) });
        renderView();
        const clear = () => screen.getByRole('button', { name: 'Clear duty for Ann' });
        await act(async () => { fireEvent.click(clear()); });
        expect(h.clearDuty).toHaveBeenCalledWith(1);
        expect(clear()).toBeDisabled();
        await act(async () => { landed(); });
        expect(clear()).toBeEnabled();
    });
});
