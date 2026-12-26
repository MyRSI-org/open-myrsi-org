import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import React from 'react';
import { watchDialogCode } from './helpers/watchDialogCode';
import { timeBudget } from './helpers/timeBudget';
import type { DutyShiftWire, FleetHull, MemberChipData, OrganizationalUnit, Rank, UnitPage as UnitPageData, UnitPost, User } from '../types';

// =============================================================================
// The member-facing unit page
// =============================================================================
// The REAL UnitPage against a mocked `unit_page` read (apiService.getUnitPage) and mocked hooks, driven by the unit id
// the route hands in. Pinned:
//   - the sections a member reads: the head (the lead as a link, the motto only when set), who is on (the board's words,
//     available first, off duty folded behind "+ N off duty", a declared away in words), the feed, what it flies, what
//     it has done; the lead's view only when the server sent it;
//   - A restricted unit seen by an outsider is a count and who to ask; no names, no feed, no hulls, no ops.
//   - Edit only for who may edit (the server's `may.edit`): the four fields in place of the head for the lead, each saving
//     itself with its own key (a blank name or a part link never sent), the admin's form for admin:config:units; the page
//     reads again once after a save;
//   - Each section that could not be read says so, never an empty list; a page that failed or is gone says which.
//   - the feed as before: links are links and nothing is embedded, Delete to the author and a moderator only, a post is
//     bounded and trimmed, it re-reads every 60 s only while visible;
//   - the route: an answer for the unit the page has moved away from is never shown;
//   - the address: `?view=unit-detail&unit=<id>` names the page.

const h = vi.hoisted(() => ({
    me: null as User | null,
    permissions: [] as string[],
    units: [] as OrganizationalUnit[],
    ranks: [] as Rank[],
    members: [] as User[],
    /** A unit id's answer: a page, null (404), an Error (thrown), or a pending promise. */
    pages: new Map<number, unknown>(),
    pageCalls: [] as number[],
    ops: [] as unknown[],
    feed: new Map<number, UnitPost[] | Error | null>(),
    rpc: [] as Array<{ action: string; payload: Record<string, unknown> }>,
    gated: null as null | ((action: string) => Promise<unknown>),
    updateUnitDetails: vi.fn(async (_id: number, _u: unknown) => {}),
    openUnitModal: vi.fn(),
    openFleet: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
    /** HR's My unit: the unit tab People Ops' address holds, and the two ways to another. */
    nav: { unitTab: 'overview' as string, switchUnitTab: vi.fn(), replaceUnitTab: vi.fn(), openMeRequest: vi.fn() },
}));

vi.mock('../services/apiService', () => ({
    default: {
        getUnitPage: async (unitId: number) => {
            h.pageCalls.push(unitId);
            const p = h.pages.get(unitId);
            if (p instanceof Error) throw p;
            return p instanceof Promise ? p : (p ?? null);
        },
    },
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => `T(${iso ?? ''})`, { prefs: { timezone: 'UTC' } });
    return {
        useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.permissions.includes(p) }),
        useFormatDate: () => fmt,
    };
});
const rpcAction = async (action: string, payload: Record<string, unknown> = {}) => {
    h.rpc.push({ action, payload });
    if (h.gated) return h.gated(action);
    if (action === 'unit:get_feed') {
        const f = h.feed.get(payload.unitId as number);
        if (f instanceof Error) throw f;
        return f === undefined ? [] : f;
    }
    return null;
};
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ units: h.units, ranks: h.ranks, updateUnitDetails: h.updateUnitDetails }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.ops }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openUnitModal: h.openUnitModal }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn(), openFleet: h.openFleet, ...h.nav }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../lib/viewGates', () => ({ canOpenView: () => true }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const UnitPage = (await import('../components/views/personnel/unit/UnitPage')).default;
const { OwnUnitPage } = await import('../components/views/personnel/unit/UnitPage');
const { MemberChipRosterContext } = await import('../components/shared/ui/surface/memberChipRoster');
const { parseAddress, formatAddress, linkTargetView, ENTITY_VIEWS } = await import('../lib/addressable');
type UnitTab = import('../lib/addressable').UnitTab;

const DAY = 86_400_000;
const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
/** Away for three more days: the roster carries it (the chip draws a roster member from the roster). */
const gus = { id: 7, name: 'Gus Moro', avatarUrl: '', rsiHandle: 'gus', role: 'Member', permissions: [], createdAt: '', isDuty: false, awayUntil: dayAhead(3) } as unknown as User;
const person = (id: number, name: string, over: Partial<User> = {}): User =>
    ({ id, name, avatarUrl: '', rsiHandle: name.toLowerCase(), role: 'Member', permissions: [], createdAt: '', isDuty: false, ...over } as User);
const chip = (u: User, over: Partial<MemberChipData> = {}): MemberChipData => ({ id: u.id, name: u.name, avatarUrl: null, ...over });

const ann = person(1, 'Ann Vale');
const dee = person(4, 'Dee Park');
const fay = person(6, 'Fay Cole');
const eve = person(5, 'Eve Shaw');

const ALPHA: OrganizationalUnit = { id: 10, name: 'Alpha Wing', leaderId: 1, motto: 'First in' };
const BRAVO: OrganizationalUnit = { id: 11, name: 'Bravo Flight', leaderId: 2 };

const shift = (userId: number, state: DutyShiftWire['state'], capability: string | null = null): DutyShiftWire => ({
    id: `s${userId}`, userId, capability, state,
    startedAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
});
const post = (id: string, authorId: number, content: string): UnitPost => ({
    id, unitId: 10, authorId, author: h.members.find((m) => m.id === authorId), content, createdAt: '2026-10-10T10:00:00Z', pinned: false,
});
const hull = (id: number, ownerId: number, name: string): FleetHull => ({
    id, ownerId, owner: { id: ownerId, name: h.members.find((m) => m.id === ownerId)?.name ?? '', avatarUrl: null }, orgOwned: false, mine: false,
    ship: { id: 3, name: 'Vulture', manufacturer: 'Drake', role: null, career: null, size: null, crewMin: 1, crewMax: 2 } as FleetHull['ship'],
    name, claimLevel: 'shared', condition: 'sound', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false,
    isPrimary: false, capability: 'salvage', size: null, archived: null, createdAt: null,
} as unknown as FleetHull);

/** A member's view of Alpha: Ann leads; Ann available, Dee tasked, Fay off duty, Gus away. */
function memberPage(over: Partial<UnitPageData> = {}): UnitPageData {
    return {
        unit: { id: 10, name: 'Alpha Wing', motto: 'First in', description: 'Search and rescue.', logoUrl: null, bannerUrl: null, parentUnitId: null, isRestricted: false },
        access: 'member',
        lead: { state: 'ok', data: chip(ann) },
        memberCount: { state: 'ok', data: 4 },
        members: { state: 'ok', data: [chip(fay), chip(gus, { awayUntil: dayAhead(3) }), chip(dee), chip(ann)] },
        membersMeta: { cap: 500, returned: 4, saturated: false, oldestIncludedAt: null },
        availability: { mode: 'availability', onDuty: 2, shifts: [shift(1, 'available', 'Medical'), shift(4, 'tasked')] },
        feed: { state: 'ok', data: [post('p1', 4, 'Wheels up at 20:00')] },
        hulls: { state: 'ok', data: [hull(31, 4, 'Reclaimer Two')] },
        operations: { state: 'ok', data: { rows: [{ id: 'op-1', name: 'Kestrel Vigil', at: '2026-09-19T20:00:00Z' }], more: false } },
        may: { post: true, moderate: false, edit: false },
        ...over,
    };
}

/** The page as the org chart mounts it, its tab held like the address holds it (each press recorded in `tabsPressed`). */
const tabsPressed: string[] = [];
const Route: React.FC<{ unitId: number; tab?: UnitTab }> = ({ unitId, tab = 'overview' }) => {
    const [t, setT] = React.useState<UnitTab>(tab);
    return (
    <MemberChipRosterContext
        value={{
            byId: new Map(h.members.map((m) => [m.id, m] as const)),
            shiftFor: () => null,
            shiftsVisible: true,
            clientRoleId: 9,
            prefs: { timezone: 'UTC' },
        }}
    >
        <UnitPage unitId={unitId} onBack={() => {}} tab={t} onTab={(next) => { tabsPressed.push(next); setT(next); }} onKeyTab={(next) => { tabsPressed.push(`key:${next}`); setT(next); }} />
    </MemberChipRosterContext>
    );
};

const feedCalls = () => h.rpc.filter((r) => r.action === 'unit:get_feed').map((r) => r.payload.unitId);
const section = (name: string) => screen.getByRole('heading', { name }).closest('section') as HTMLElement;

beforeEach(() => {
    h.me = dee;
    h.permissions = [];
    h.units = [ALPHA, BRAVO];
    h.ranks = [];
    h.members = [ann, dee, fay, gus, eve];
    h.pages = new Map([[10, memberPage()]]);
    h.pageCalls = [];
    h.feed = new Map();
    h.rpc = [];
    tabsPressed.length = 0;
    h.nav.unitTab = 'overview';
    vi.clearAllMocks();
    h.confirm.mockResolvedValue(true);
    h.updateUnitDetails.mockResolvedValue(undefined);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the sections a member reads', () => {
    it('The head (the crest in its ground, the name, motto, lead, four figures and the tabs) and Overview, bounded', async () => {
        h.units = [ALPHA, { ...BRAVO, parentUnitId: 10 }];
        render(<Route unitId={10} />);
        expect(await screen.findByRole('heading', { level: 2, name: 'Alpha Wing' })).toBeInTheDocument();
        expect(screen.getByTestId('unit-crest-ground')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByTestId('unit-where')).toHaveTextContent('above Bravo Flight');
        expect(screen.getByRole('tab', { name: /^Overview/ })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByRole('tab', { name: /^Members/ })).toHaveTextContent('4');
        expect(screen.getByRole('tab', { name: /^Fleet/ })).toHaveTextContent('1');
        expect(screen.getByRole('tab', { name: 'Activity' })).toBeInTheDocument();
        expect(screen.getByRole('tabpanel')).toHaveAttribute('data-testid', 'unit-panel-overview');
        expect(screen.getByRole('heading', { level: 1, name: 'Alpha Wing' })).toBeInTheDocument();
        expect(screen.getByText('"First in"')).toBeInTheDocument();
        expect(within(screen.getByTestId('unit-lead')).getByRole('link', { name: "Open Ann Vale's record" })).toBeInTheDocument();
        expect(screen.getByTestId('unit-available')).toHaveTextContent(/On duty now\s*2/);
        expect(screen.getByTestId('unit-available')).toHaveTextContent('1 available · 1 tasked');

        // Who is on: available first, the lead first, never the off duty; they are words and a way to Members.
        const tiles = screen.getByTestId('unit-on-tiles');
        const names = () => within(tiles).getAllByRole('listitem').map((li) => li.querySelector('[data-standing]')?.getAttribute('data-standing') ?? 'off');
        expect(names()).toEqual(['available', 'tasked']);
        expect(within(tiles).getAllByRole('listitem')[0]).toHaveTextContent('Lead');
        // The registry's word, and under it what the shift declared (pass [#1g]).
        expect(within(tiles).getAllByRole('listitem')[0].querySelector('[data-standing]')).toHaveTextContent(/Available\s*Medical$/);
        expect(tiles.closest('section')).toHaveTextContent('1 off duty · 1 away');
        expect(screen.getByTestId('unit-all-members')).toHaveTextContent('All 4 members');

        expect(within(screen.getByTestId('unit-latest-posts')).getByText('Wheels up at 20:00')).toBeInTheDocument();
        expect(within(screen.getByTestId('unit-hulls-top')).getByText('Vulture')).toBeInTheDocument();
        expect(within(screen.getByTestId('unit-operations')).getByText('Kestrel Vigil')).toBeInTheDocument();
        // The feed's box and its 60 s read are Activity's alone.
        expect(screen.queryByTestId('unit-feed')).toBeNull();

        // Members: the table, an away member's last day in words.
        fireEvent.click(screen.getByRole('tab', { name: /^Members/ }));
        expect(tabsPressed).toEqual(['members']);
        const gusRow = screen.getByTestId('unit-member-7');
        expect(gusRow).toHaveTextContent('Away');
        expect(gusRow).toHaveTextContent(/until \d{1,2} [A-Z][a-z]{2}/);
        // Fleet: the model, and its hulls in the sheet, each named with its owner.
        fireEvent.click(screen.getByRole('tab', { name: /^Fleet/ }));
        fireEvent.click(within(screen.getByTestId('unit-hulls')).getByRole('button', { name: 'Hulls: Vulture' }));
        expect(within(await screen.findByTestId('unit-model-sheet')).getByText('Reclaimer Two')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /^Close/ }));
        // Activity: the feed and what it has done.
        fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
        expect(within(await screen.findByTestId('unit-feed')).getByText('Wheels up at 20:00')).toBeInTheDocument();
        expect(within(screen.getByTestId('unit-operations')).getByText('Kestrel Vigil')).toBeInTheDocument();
        expect(tabsPressed).toEqual(['members', 'fleet', 'activity']);
        // From the keyboard (an arrow key, Home or End) the tab is reached, never pressed: the entry is swapped in place.
        fireEvent.keyDown(screen.getAllByRole('tab', { name: 'Activity' })[0], { key: 'Home' });
        expect(tabsPressed).toEqual(['members', 'fleet', 'activity', 'key:overview']);
        expect(await screen.findByTestId('unit-panel-overview')).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'What it owes' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit unit' })).toBeNull();
    });

    it('A concluded operation the read marks classified carries the mark; an open one does not', async () => {
        h.pages = new Map([[10, memberPage({ operations: { state: 'ok', data: { rows: [
            { id: 'op-1', name: 'Kestrel Vigil', at: '2026-09-19T20:00:00Z' },
            { id: 'op-2', name: 'Blackout raid', at: '2026-09-18T20:00:00Z', classified: true },
        ], more: false } } })]]);
        h.ops = [
            { id: 'op-3', name: 'Night Owl escort', unitId: 10, status: 'Scheduled', clearanceLevel: 2, limitingMarkers: [], activeStartTime: null, createdAt: '2026-09-20T00:00:00Z' },
            { id: 'op-4', name: 'Fuel run', unitId: 10, status: 'Scheduled', clearanceLevel: 0, limitingMarkers: [], activeStartTime: null, createdAt: '2026-09-21T00:00:00Z' },
        ];
        try {
            render(<Route unitId={10} />);
            const list = await screen.findByTestId('unit-operations');
            expect(within(list).getByText('Blackout raid')).toHaveAttribute('data-capture', 'classified');
            expect(within(list).getByText('Kestrel Vigil')).not.toHaveAttribute('data-capture');
            // What is coming up, from the operations store: the same rule.
            const upcoming = screen.getByTestId('unit-upcoming');
            expect(within(upcoming).getByText('Night Owl escort')).toHaveAttribute('data-capture', 'classified');
            expect(within(upcoming).getByText('Fuel run')).not.toHaveAttribute('data-capture');
        } finally {
            h.ops = [];
        }
    });

    it('pass [#1i]: one line a member, never "rank · unit" repeating the page\'s own unit under every name', async () => {
        h.members = [{ ...ann, rank: { id: 3, name: 'CPO' }, unit: { id: 10, name: 'Alpha Wing' } } as User, dee, fay, gus, eve];
        render(<Route unitId={10} />);
        const first = (await screen.findByTestId('unit-on-tiles')).querySelector('li') as HTMLElement;
        expect(first).toHaveTextContent(/Ann Vale\s*Lead.*Available\s*Medical$/);
        expect(first).not.toHaveTextContent('Alpha Wing');
        expect(first).not.toHaveTextContent('CPO');
    });

    it('a section the server did not send (Fleet off, no operations view) is absent, never empty', async () => {
        const { hulls: _h, operations: _o, ...rest } = memberPage();
        h.pages.set(10, rest);
        render(<Route unitId={10} />);
        await screen.findByRole('heading', { level: 2, name: 'Alpha Wing' });
        expect(screen.queryByRole('heading', { name: 'Hulls its members fly' })).toBeNull();
        expect(screen.queryByRole('heading', { name: 'What it has done' })).toBeNull();
        // Hidden, never greyed: no Fleet tab at all.
        expect(screen.queryByRole('tab', { name: /^Fleet/ })).toBeNull();
        expect(screen.getAllByRole('tab').map((t) => t.textContent?.replace(/\d.*$/, '').trim())).toEqual(['Overview', 'Members', 'Activity']);
    });

    it('with no readable board, everyone is listed and the chip carries the away line', async () => {
        h.pages.set(10, memberPage({ availability: { mode: 'off', onDuty: null, shifts: [] } }));
        render(<Route unitId={10} />);
        const tiles = await screen.findByTestId('unit-on-tiles');
        expect(within(tiles).getAllByRole('listitem')).toHaveLength(4);
        expect(screen.getByTestId('unit-all-members')).toHaveTextContent('All 4 members');
        expect(screen.queryByTestId('unit-available')).toBeNull();
        expect(tiles.querySelector('[data-member-chip] [data-away]')).toHaveTextContent(/^Away until /);
    });
});

describe('A restricted unit, to an outsider, is a count', () => {
    it('the head, how many, and who to ask; no names, no feed, no hulls, no operations', async () => {
        h.me = eve;
        h.pages.set(10, {
            unit: { ...memberPage().unit, isRestricted: true },
            access: 'outsider',
            lead: { state: 'ok', data: chip(ann) },
            memberCount: { state: 'ok', data: 12 },
        });
        render(<Route unitId={10} />);
        const lock = await screen.findByTestId('unit-lock');
        expect(within(lock).getByTestId('unit-lock-count')).toHaveTextContent('12 members');
        expect(lock).toHaveTextContent('Restricted to its members.');
        expect(within(lock).getByRole('link', { name: "Open Ann Vale's record" })).toBeInTheDocument();
        expect(lock).toHaveTextContent(/Ask.*Ann Vale.*or an org admin if you need access\./);
        expect(within(lock).getByRole('button', { name: 'Back to org chart' })).toBeInTheDocument();
        // Pass [#1i]: the lock card alone carries the name and the motto; no head card, no description, no lead twice.
        expect(within(lock).getByRole('heading', { level: 2, name: 'Alpha Wing' })).toBeInTheDocument();
        expect(within(lock).getByText('"First in"')).toBeInTheDocument();
        expect(screen.queryByTestId('unit-head')).toBeNull();
        expect(screen.queryByText('Search and rescue.')).toBeNull();
        expect(screen.getAllByRole('link', { name: "Open Ann Vale's record" })).toHaveLength(1);
        expect(screen.queryByTestId('unit-members')).toBeNull();
        expect(screen.queryByTestId('unit-feed')).toBeNull();
        expect(screen.queryByRole('heading', { name: /What it/ })).toBeNull();
        expect(screen.queryByTestId('unit-available')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit unit' })).toBeNull();
        expect(feedCalls()).toEqual([]);
    });
});

describe('edit is for who may edit (the server\'s may.edit)', () => {
    it('the lead edits the four fields in place of the head, no dialog; each field sends its own key through unit:update_details', async () => {
        h.me = ann;
        h.pages.set(10, memberPage({ access: 'lead', may: { post: true, moderate: true, edit: true } }));
        render(<Route unitId={10} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit unit' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByTestId('unit-head')).toBeNull();
        const editor = screen.getByTestId('unit-details-editor');
        expect(within(editor).queryByText(/parent|leader|restrict|radio|sort/i)).toBeNull();
        expect(within(editor).queryByRole('button', { name: 'Save' })).toBeNull();
        const name = within(editor).getByRole('textbox', { name: /name/i });
        fireEvent.change(name, { target: { value: ' Alpha Wing Two ' } });
        await act(async () => { fireEvent.blur(name); });
        expect(h.updateUnitDetails).toHaveBeenCalledTimes(1);
        expect(h.updateUnitDetails.mock.calls[0]).toEqual([10, { name: 'Alpha Wing Two' }]);
        expect(Object.keys(h.updateUnitDetails.mock.calls[0][1] as object)).toEqual(['name']);
        expect(await within(editor).findByText(/^Saved/)).toBeInTheDocument();
        const motto = within(editor).getByRole('textbox', { name: /motto/i });
        fireEvent.change(motto, { target: { value: '  ' } });
        await act(async () => { fireEvent.blur(motto); });
        expect(h.updateUnitDetails.mock.calls[1]).toEqual([10, { motto: null }]);
        expect(h.openUnitModal).not.toHaveBeenCalled();
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.click(within(editor).getByRole('button', { name: 'Done' }));
        expect(screen.queryByTestId('unit-details-editor')).toBeNull();
        expect(screen.getByTestId('unit-head')).toBeInTheDocument();
    });

    it('a blank name is said under the field and never sent; a refused save says the server\'s words with Try again', async () => {
        h.me = ann;
        h.pages.set(10, memberPage({ access: 'lead', may: { post: true, moderate: true, edit: true } }));
        render(<Route unitId={10} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit unit' }));
        const editor = screen.getByTestId('unit-details-editor');
        const name = within(editor).getByRole('textbox', { name: /name/i });
        fireEvent.change(name, { target: { value: '   ' } });
        await act(async () => { fireEvent.blur(name); });
        expect(within(editor).getByText('A unit needs a name.')).toBeInTheDocument();
        expect(h.updateUnitDetails).not.toHaveBeenCalled();
        h.updateUnitDetails.mockRejectedValueOnce(new Error('You cannot edit this unit.'));
        const description = within(editor).getByRole('textbox', { name: /description/i });
        fireEvent.change(description, { target: { value: 'Search, rescue and recovery.' } });
        await act(async () => { fireEvent.blur(description); });
        expect(await within(editor).findByText('Not saved. You cannot edit this unit.')).toHaveAttribute('role', 'alert');
        await act(async () => { fireEvent.click(within(editor).getByRole('button', { name: 'Try again' })); });
        expect(h.updateUnitDetails).toHaveBeenLastCalledWith(10, { description: 'Search, rescue and recovery.' });
    });

    it('the logo link sends only once it is left, and only a whole https image link', async () => {
        h.me = ann;
        h.pages.set(10, memberPage({ access: 'lead', may: { post: true, moderate: true, edit: true } }));
        render(<Route unitId={10} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit unit' }));
        const editor = screen.getByTestId('unit-details-editor');
        const logo = within(editor).getByRole('textbox', { name: /logo/i });
        fireEvent.change(logo, { target: { value: 'https://img.example/alpha' } });
        expect(within(editor).queryByText(/an https link/i)).toBeNull();
        await act(async () => { fireEvent.blur(logo); });
        expect(within(editor).getByText(/an https link to a png/i)).toBeInTheDocument();
        expect(h.updateUnitDetails).not.toHaveBeenCalled();
        vi.useFakeTimers();
        fireEvent.change(logo, { target: { value: 'https://img.example/alpha.png' } });
        await act(async () => { vi.advanceTimersByTime(2000); });
        expect(h.updateUnitDetails).not.toHaveBeenCalled();
        vi.useRealTimers();
        await act(async () => { fireEvent.blur(logo); });
        expect(h.updateUnitDetails).toHaveBeenCalledWith(10, { logoUrl: 'https://img.example/alpha.png' });
    });

    it('the page reads again after a save, once: through the org\'s copy of the unit changing, or at once with no copy here', async () => {
        h.me = ann;
        h.pages.set(10, memberPage({ access: 'lead', may: { post: true, moderate: true, edit: true } }));
        const { rerender } = render(<Route unitId={10} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit unit' }));
        const name = within(screen.getByTestId('unit-details-editor')).getByRole('textbox', { name: /name/i });
        h.updateUnitDetails.mockImplementationOnce(async () => { h.units = [{ ...ALPHA, name: 'Alpha Wing Two' }, BRAVO]; });
        fireEvent.change(name, { target: { value: 'Alpha Wing Two' } });
        await act(async () => { fireEvent.blur(name); });
        expect(h.pageCalls).toEqual([10]);
        rerender(<Route unitId={10} />);
        await waitFor(() => expect(h.pageCalls).toEqual([10, 10]));
        cleanup();
        h.pageCalls = [];
        h.units = [BRAVO];
        render(<Route unitId={10} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit unit' }));
        const motto = within(screen.getByTestId('unit-details-editor')).getByRole('textbox', { name: /motto/i });
        fireEvent.change(motto, { target: { value: 'Always first' } });
        await act(async () => { fireEvent.blur(motto); });
        await waitFor(() => expect(h.pageCalls).toEqual([10, 10]));
    });

    it('a rank renamed or given a new insignia reads the page again: its members carry it; the same ranks again do not', async () => {
        const CAPTAIN: Rank = { id: 21, name: 'Captain', iconUrl: 'https://cdn.example.org/old.webp', sortOrder: 10 };
        h.ranks = [CAPTAIN];
        h.pages.set(10, memberPage());
        const { rerender } = render(<Route unitId={10} />);
        await waitFor(() => expect(h.pageCalls).toEqual([10]));
        h.ranks = [{ ...CAPTAIN }];
        rerender(<Route unitId={10} />);
        await act(async () => undefined);
        expect(h.pageCalls).toEqual([10]);
        h.ranks = [{ ...CAPTAIN, iconUrl: 'https://cdn.example.org/new.webp' }];
        rerender(<Route unitId={10} />);
        await waitFor(() => expect(h.pageCalls).toEqual([10, 10]));
        h.ranks = [{ ...CAPTAIN, iconUrl: 'https://cdn.example.org/new.webp', name: 'Ship Captain' }];
        rerender(<Route unitId={10} />);
        await waitFor(() => expect(h.pageCalls).toEqual([10, 10, 10]));
    });

    it("Edit unit starts the unit form's code for admin:config:units, and nothing for a lead, who edits in place", async () => {
        const started = watchDialogCode();
        h.me = ann;
        h.pages.set(10, memberPage({ access: 'lead', may: { post: true, moderate: true, edit: true } }));
        render(<Route unitId={10} />);
        fireEvent.pointerDown(await screen.findByRole('button', { name: 'Edit unit' }));
        expect(started).toEqual([]);
        cleanup();
        h.permissions = ['admin:config:units'];
        render(<Route unitId={10} />);
        fireEvent.pointerDown(await screen.findByRole('button', { name: 'Edit unit' }));
        expect(started).toEqual(['unit']);
    });

    it('admin:config:units opens the admin\'s unit form on the org\'s copy of the unit', async () => {
        h.me = eve;
        h.permissions = ['admin:config:units'];
        h.pages.set(10, memberPage({ access: 'overseer', may: { post: true, moderate: false, edit: true } }));
        render(<Route unitId={10} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit unit' }));
        expect(h.openUnitModal).toHaveBeenCalledWith(ALPHA);
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('the lead\'s view: what the unit owes, with who reads it', async () => {
        h.me = ann;
        h.pages.set(10, memberPage({
            access: 'lead',
            may: { post: true, moderate: true, edit: true },
            owes: { state: 'ok', data: [{ member: chip(dee), position: { id: 9, name: 'Flight Medic' }, met: 1, of: 3, gaps: [{ kind: 'certification', certificationId: 4 }, { kind: 'tenure_days', days: 30, served: 12 }] }] },
        }));
        render(<Route unitId={10} tab="members" />);
        const owes = await waitFor(() => section('What it owes'));
        expect(owes).toHaveTextContent('Lead and unit managers');
        const row = within(within(owes).getByTestId('unit-owes')).getByRole('listitem');
        expect(row).toHaveTextContent('Flight Medic');
        expect(row).toHaveTextContent('1 of 3');
        expect(row).toHaveTextContent('Short of: A certification, 30 days served');
    });

    // A seat's certificate the member holds but past its refresh interval reads "needs review".
    it('a held certificate past its refresh interval reads needs review', async () => {
        h.me = ann;
        h.pages.set(10, memberPage({
            access: 'lead',
            may: { post: true, moderate: true, edit: true },
            owes: { state: 'ok', data: [{ member: chip(dee), position: { id: 9, name: 'Flight Medic' }, met: 1, of: 2, gaps: [{ kind: 'certification', certificationId: 4, stale: true }] }] },
        }));
        render(<Route unitId={10} tab="members" />);
        const owes = await waitFor(() => section('What it owes'));
        const row = within(within(owes).getByTestId('unit-owes')).getByRole('listitem');
        expect(row).toHaveTextContent('Short of: A certification (needs review)');
    });
});

describe('A section that could not be read says so', () => {
    it('members, feed, hulls, operations and the lead\'s view each say they failed, never an empty list', async () => {
        h.me = ann;
        h.pages.set(10, memberPage({
            access: 'lead',
            may: { post: true, moderate: true, edit: true },
            members: { state: 'unavailable' },
            membersMeta: null,
            feed: { state: 'unavailable' },
            hulls: { state: 'unavailable' },
            operations: { state: 'unavailable' },
            owes: { state: 'unavailable' },
        }));
        render(<Route unitId={10} />);
        await screen.findByRole('heading', { level: 2, name: 'Alpha Wing' });
        // Overview: every card says it, never an empty list.
        for (const name of ['Members', 'Hulls its members fly', 'What it has done', 'Unit feed']) {
            expect(within(section(name)).getByText("Couldn't read this section."), name).toBeInTheDocument();
        }
        expect(screen.queryByText('No members in this unit.')).toBeNull();
        expect(screen.queryByText('No posts yet.')).toBeNull();
        expect(screen.queryByTestId('unit-available')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: /^Members/ }));
        for (const name of ['Members', 'What it owes']) {
            expect(within(section(name)).getByText("Couldn't read this section."), name).toBeInTheDocument();
        }
        fireEvent.click(screen.getByRole('tab', { name: /^Fleet/ }));
        expect(within(section('Hulls its members fly')).getByText("Couldn't read this section.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
        expect(within(screen.getByTestId('unit-feed')).getByRole('status')).toHaveTextContent("Couldn't read the posts.");
        expect(within(section('What it has done')).getByText("Couldn't read this section.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: /^Members/ }));
        fireEvent.click(within(section('Members')).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(h.pageCalls).toEqual([10, 10]));
    });

    it('A failed history read still draws Coming up from the operations on hand, over the failed line with Try again', async () => {
        h.pages.set(10, memberPage({ operations: { state: 'unavailable' } }));
        h.ops = [{ id: 'op-3', name: 'Night Owl escort', unitId: 10, status: 'Scheduled', clearanceLevel: 0, limitingMarkers: [], activeStartTime: null, createdAt: '2026-09-20T00:00:00Z' }];
        try {
            render(<Route unitId={10} />);
            const upcoming = await screen.findByTestId('unit-upcoming');
            expect(within(upcoming).getByText('Coming up')).toBeInTheDocument();
            expect(within(upcoming).getByText('Night Owl escort')).toBeInTheDocument();
            const card = section('What it has done');
            const failed = within(card).getByTestId('unit-operations-unavailable');
            expect(failed).toHaveTextContent("Couldn't read this section.");
            // The failed line sits below Coming up, and the history claims nothing (no empty line, no rows).
            expect(upcoming.compareDocumentPosition(failed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect(within(card).queryByText('No concluded operations yet.')).toBeNull();
            expect(within(card).queryByTestId('unit-operations')).toBeNull();
            fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
            await waitFor(() => expect(h.pageCalls).toEqual([10, 10]));
        } finally {
            h.ops = [];
        }
    });

    it('a duty board that could not be read says so, and nobody is shown as on', async () => {
        h.pages.set(10, memberPage({ availability: { mode: 'availability', onDuty: null, shifts: [], unknown: true } }));
        render(<Route unitId={10} tab="members" />);
        const who = await waitFor(() => section('Members'));
        expect(who).toHaveTextContent("Couldn't read the duty board, so nobody is shown as on.");
        expect(screen.queryByTestId('unit-available')).toBeNull();
        expect(who.querySelector('[data-standing]')).toBeNull();
    });

    it('a cut list says it was cut; a failed page says so and Try again reads it; a missing unit says it is gone', async () => {
        h.pages.set(10, memberPage({ membersMeta: { cap: 4, returned: 4, saturated: true, oldestIncludedAt: null } }));
        const v = render(<Route unitId={10} tab="members" />);
        expect(await screen.findByTestId('unit-members-cut')).toHaveTextContent('Only the first 4 members are listed.');
        v.unmount();
        h.pages.set(10, new Error('boom'));
        render(<Route unitId={10} />);
        expect(await screen.findByText("Couldn't read this unit.")).toBeInTheDocument();
        h.pages.set(10, null);
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText("This unit isn't on the org chart.")).toBeInTheDocument();
    });
});

describe('a cut member list with no hulls', () => {
    it('the Fleet tab says none among the first N and carries the cut foot, never "none of its members"', async () => {
        h.pages.set(10, memberPage({ hulls: { state: 'ok', data: [] }, membersMeta: { cap: 4, returned: 4, saturated: true, oldestIncludedAt: null } }));
        render(<Route unitId={10} tab="fleet" />);
        expect(await screen.findByText('None among the first 4 members.')).toBeInTheDocument();
        expect(screen.queryByText('None of its members has a hull on the register.')).toBeNull();
        expect(screen.getByTestId('unit-hulls-cut')).toHaveTextContent('Only the hulls of the first 4 members.');
    });
});

describe('the feed', () => {
    it('renders a link as a link and embeds nothing from a post', async () => {
        h.pages.set(10, memberPage({ feed: { state: 'ok', data: [post('p1', 1, 'Brief at https://cdn.example/brief.png now')] } }));
        render(<Route unitId={10} tab="activity" />);
        const article = await screen.findByTestId('unit-post');
        const links = within(article).getAllByRole('link').filter((a) => a.getAttribute('href')?.startsWith('https://'));
        expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://cdn.example/brief.png']);
        expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer nofollow');
        expect(article.querySelector('iframe, video')).toBeNull();
        expect(Array.from(article.querySelectorAll('img')).some((img) => img.getAttribute('src')?.includes('brief.png'))).toBe(false);
    });

    it('shows Delete to the author and to a moderator only, and deletes with the unit id beside the post id', async () => {
        h.pages.set(10, memberPage({ feed: { state: 'ok', data: [post('p1', 4, 'from Dee'), post('p2', 1, 'from Ann')] } }));
        const deletes = async () => (await screen.findAllByTestId('unit-post')).map((a) => within(a).queryByRole('button', { name: 'Delete post' }) !== null);
        const v = render(<Route unitId={10} tab="activity" />);
        expect(await deletes()).toEqual([true, false]);
        v.unmount();
        h.pages.set(10, memberPage({ feed: { state: 'ok', data: [post('p1', 4, 'from Dee'), post('p2', 1, 'from Ann')] }, may: { post: true, moderate: true, edit: false } }));
        h.me = eve;
        render(<Route unitId={10} tab="activity" />);
        expect(await deletes()).toEqual([true, true]);
        await act(async () => { fireEvent.click(within((await screen.findAllByTestId('unit-post'))[0]).getByRole('button', { name: 'Delete post' })); });
        expect(h.rpc.find((r) => r.action === 'unit:delete_post')?.payload).toEqual({ postId: 'p1', unitId: 10 });
    });

    it('bounds a post at 2,000 and sends it trimmed', async () => {
        render(<Route unitId={10} tab="activity" />);
        const box = await screen.findByRole('textbox', { name: 'Post to the unit' });
        fireEvent.change(box, { target: { value: 'x'.repeat(2001) } });
        expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled();
        expect(screen.getByText('2,001 / 2,000')).toBeInTheDocument();
        fireEvent.change(box, { target: { value: '  Wheels up at 21:00  ' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Post' })); });
        expect(h.rpc.find((r) => r.action === 'unit:create_post')?.payload).toEqual({ unitId: 10, content: 'Wheels up at 21:00' });
    });

    it('reads again every 60 s while the page is visible, and not while it is hidden', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const arming = vi.spyOn(globalThis, 'setInterval');
        render(<Route unitId={10} tab="activity" />);
        await screen.findByTestId('unit-feed');
        // The poll is armed in a passive effect, which can land after the feed is drawn under load: the 60 s are
        // counted from the moment it is armed, not from the draw.
        await waitFor(() => expect(arming).toHaveBeenCalledWith(expect.any(Function), 60_000));
        arming.mockRestore();
        expect(feedCalls()).toEqual([]);
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(feedCalls()).toEqual([10]);
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        await act(async () => { vi.advanceTimersByTime(120_000); });
        expect(feedCalls()).toEqual([10]);
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(feedCalls()).toEqual([10, 10]);
    });
});

describe('the route and the address', () => {
    it('an answer for the unit the page has moved away from is never shown', async () => {
        let release: (v: unknown) => void = () => {};
        h.pages.set(10, new Promise((r) => { release = r; }));
        h.pages.set(11, memberPage({ unit: { ...memberPage().unit, id: 11, name: 'Bravo Flight', motto: null } }));
        const v = render(<Route unitId={10} />);
        v.rerender(<Route unitId={11} />);
        expect(await screen.findByRole('heading', { level: 2, name: 'Bravo Flight' })).toBeInTheDocument();
        await act(async () => { release(memberPage()); });
        expect(screen.queryByRole('heading', { level: 2, name: 'Alpha Wing' })).toBeNull();
        expect(screen.getByRole('heading', { level: 2, name: 'Bravo Flight' })).toBeInTheDocument();
    });

    it('`?view=unit-detail&unit=<id>` names the page, and only a unit id does', () => {
        expect(ENTITY_VIEWS.unit).toBe('unit-detail');
        expect(parseAddress('?view=unit-detail&unit=12')).toEqual({ entity: { kind: 'unit', id: '12' }, view: 'unit-detail' });
        expect(parseAddress('?unit=../12').entity).toBeUndefined();
        expect(formatAddress('/', { view: 'unit-detail', entity: { kind: 'unit', id: '12' } })).toBe('/?view=unit-detail&unit=12');
        expect(linkTargetView('?view=unit-detail&unit=12', 1)).toBe('unit-detail');
    });
});

describe('The relation the page is drawn with (lib/support/drawnRelation.ts), held only while it is on screen', () => {
    it('its access and whether it drew what the unit owes; forgotten when the page goes', async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        h.me = ann;
        h.pages.set(10, memberPage({ access: 'lead', may: { post: true, moderate: true, edit: true } }));
        const { unmount } = render(<Route unitId={10} />);
        await screen.findByRole('button', { name: 'Edit unit' });
        // The hold is taken in an effect after the paint findBy saw: wait for it, never read it at once.
        await waitFor(() => expect(drawnRelationOf('unit', '10')).toEqual({ tie: 'lead', owes: true }), { timeout: timeBudget(3_000) });
        unmount();
        expect(drawnRelationOf('unit', '10')).toBeNull();
    });
    it('a unit read while restricted holds the restriction, so a unit opened before Send keeps it', async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        h.me = ann;
        const page = memberPage({ access: 'lead', may: { post: true, moderate: true, edit: true } });
        h.pages.set(10, { ...page, unit: { ...page.unit, isRestricted: true } });
        const { unmount } = render(<Route unitId={10} />);
        await screen.findByRole('button', { name: 'Edit unit' });
        await waitFor(() => expect(drawnRelationOf('unit', '10')).toEqual({ tie: 'lead', owes: true, restricted: true }), { timeout: timeBudget(3_000) });
        unmount();
    });
});

// =============================================================================
// A post is in the feed, and a deleted one out of it, from the press; each settles on the feed's own read, and a read that
// began before the answer never lands after the act's.
// =============================================================================
describe('the feed: a post and a delete paint, then settle', () => {
    const held = () => { let yes: (v?: unknown) => void = () => undefined; let no: (e: Error) => void = () => undefined; const p = new Promise<unknown>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };
    let gates: Record<string, ReturnType<typeof held>[]> = {};
    const gated = (action: string) => { const g = held(); (gates[action] ??= []).push(g); return g.p; };
    const box = () => screen.getByRole('textbox', { name: 'Post to the unit' }) as HTMLTextAreaElement;
    const words = () => screen.queryAllByTestId('unit-post').map((p) => p.querySelector('p')?.textContent);

    beforeEach(() => { gates = {}; h.gated = gated; });
    afterEach(() => { h.gated = null; });

    it('a post stands first, Sending, with the box free at the answer; its read takes the line, once', async () => {
        render(<Route unitId={10} tab="activity" />);
        fireEvent.change(await screen.findByRole('textbox', { name: 'Post to the unit' }), { target: { value: ' Wheels up at 21:00 ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Post' }));
        expect(words()).toEqual(['Wheels up at 21:00', 'Wheels up at 20:00']);
        expect(screen.getAllByTestId('unit-post')[0]).toHaveTextContent('Sending');
        expect(box().value).toBe('');
        expect(box().readOnly).toBe(true);
        await act(async () => undefined);
        await act(async () => { gates['unit:create_post'][0].yes({}); });
        expect(box().readOnly).toBe(false);
        expect(screen.getAllByTestId('unit-post')[0]).not.toHaveTextContent('Sending');
        await act(async () => { gates['unit:get_feed'][0].yes([post('p2', 4, 'Wheels up at 21:00'), post('p1', 4, 'Wheels up at 20:00')]); });
        expect(words()).toEqual(['Wheels up at 21:00', 'Wheels up at 20:00']);
    });

    it('a refused post leaves the feed and comes back to the box with the server\'s words', async () => {
        render(<Route unitId={10} tab="activity" />);
        fireEvent.change(await screen.findByRole('textbox', { name: 'Post to the unit' }), { target: { value: 'No good' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Post' })); });
        await act(async () => { gates['unit:create_post'][0].no(new Error('You are not in this unit.')); });
        expect(words()).toEqual(['Wheels up at 20:00']);
        expect(box().value).toBe('No good');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ description: 'You are not in this unit.' });
    });

    it('a deleted post is gone from the press; a poll read begun before the answer never puts it back; a refusal does', async () => {
        render(<Route unitId={10} tab="activity" />);
        const row = (await screen.findAllByTestId('unit-post'))[0];
        await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Delete post' })); });
        expect(words()).toEqual([]);
        expect(screen.queryByText('No posts yet.')).toBeNull();
        // The page comes back into view: a read begins before the answer.
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        await act(async () => { gates['unit:delete_post'][0].yes({}); });
        expect(gates['unit:get_feed']).toHaveLength(2);
        await act(async () => { gates['unit:get_feed'][0].yes([post('p1', 4, 'Wheels up at 20:00')]); });
        expect(words()).toEqual([]);
        await act(async () => { gates['unit:get_feed'][1].yes([post('p0', 1, 'Morning')]); });
        expect(words()).toEqual(['Morning']);
    });

    it('a refused delete puts the post back', async () => {
        render(<Route unitId={10} tab="activity" />);
        const row = (await screen.findAllByTestId('unit-post'))[0];
        await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Delete post' })); });
        await act(async () => { gates['unit:delete_post'][0].no(new Error('That post was not deleted.')); });
        expect(words()).toEqual(['Wheels up at 20:00']);
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ description: 'That post was not deleted.' });
    });
});

// =============================================================================
// A large unit's page, on what the read already sends
// =============================================================================

const { hullGroups, membersMatching, unitsUnder } = await import('../components/views/personnel/unit/unitPageModel');

const model = (id: number, name: string) => ({ id, name, manufacturer: 'Drake', role: null, career: null, size: null, crewMin: null, crewMax: null } as unknown as FleetHull['ship']);
const hullOf = (id: number, ship: FleetHull['ship'], name: string | null = null): FleetHull => ({ ...hull(id, 4, name ?? ''), name, ship });
const roster = (n: number) => Array.from({ length: n }, (_, i) => chip(person(100 + i, `Member ${String(i + 1).padStart(2, '0')}`)));

describe('The hull summary, the member search, the units under it', () => {
    it('groups hulls by model, the largest group first, then by name; a hull with no model is one group; none is dropped', () => {
        const vulture = model(3, 'Vulture');
        const cutlass = model(4, 'Cutlass');
        const arrow = model(5, 'Arrow');
        const groups = hullGroups([
            hullOf(1, arrow), hullOf(2, vulture), hullOf(3, cutlass), hullOf(4, vulture), hullOf(5, null), hullOf(6, cutlass), hullOf(7, vulture),
        ]);
        expect(groups.map((g) => [g.model, g.hulls.map((x) => x.id)])).toEqual([
            ['Vulture', [2, 4, 7]],
            ['Cutlass', [3, 6]],
            ['Arrow', [1]],
            ['Model not in the catalogue', [5]],
        ]);
        expect(groups.flatMap((g) => g.hulls)).toHaveLength(7);
    });

    it('the member search matches the name in any case and ignores spaces at either end; empty keeps everyone', () => {
        const rows = roster(3).map((member) => ({ member }));
        expect(membersMatching(rows, '  member 02 ').map((r) => r.member.id)).toEqual([101]);
        expect(membersMatching(rows, '')).toHaveLength(3);
        expect(membersMatching(rows, 'nobody')).toEqual([]);
    });

    it('the units under it count from the org list, and are not told when the list does not hold the unit', () => {
        expect(unitsUnder([{ id: 10 }, { id: 11, parentUnitId: 10 }, { id: 12, parentUnitId: 11 }], 10)).toBe(1);
        expect(unitsUnder([{ id: 10 }], 10)).toBe(0);
        expect(unitsUnder([{ id: 11, parentUnitId: 10 }], 10)).toBeNull();
    });
});

describe('screen: the figures', () => {
    it('strength, available now, the units under it and the hulls flown, each from what the page holds', async () => {
        h.units = [ALPHA, { ...BRAVO, parentUnitId: 10 }];
        render(<Route unitId={10} />);
        const figures = await screen.findByTestId('unit-figures');
        expect(within(figures).getByTestId('unit-figure-members')).toHaveTextContent('Strength4');
        expect(within(figures).getByTestId('unit-available')).toHaveTextContent(/On duty now\s*2/);
        expect(within(figures).getByTestId('unit-figure-units')).toHaveTextContent('Units under it1');
        expect(within(figures).getByTestId('unit-figure-hulls')).toHaveTextContent('Hulls flown11 model');
        // The crumb is the screen's one h1; the unit's name is the record title under it.
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
        expect(screen.getByTestId('unit-title')).toHaveClass('text-record-title');
    });

    it('a figure the page could not tell says Not counted, never 0', async () => {
        h.units = [BRAVO];
        h.pages.set(10, memberPage({ memberCount: { state: 'unavailable' }, hulls: { state: 'unavailable' } }));
        render(<Route unitId={10} />);
        const figures = await screen.findByTestId('unit-figures');
        expect(within(figures).getByTestId('unit-figure-members')).toHaveTextContent('StrengthNot counted');
        expect(within(figures).getByTestId('unit-figure-units')).toHaveTextContent('Units under itNot counted');
        expect(within(figures).getByTestId('unit-figure-hulls')).toHaveTextContent('Hulls flownNot counted');
    });

    it('with no hulls section (Fleet off or not permitted) there is no hulls figure', async () => {
        h.pages.set(10, memberPage({ hulls: undefined }));
        render(<Route unitId={10} />);
        expect(await screen.findByTestId('unit-figures')).toBeInTheDocument();
        expect(screen.queryByTestId('unit-figure-hulls')).toBeNull();
    });
});

describe('The models ten a page, a model\'s hulls in the kit sheet, never inline', () => {
    /** Twelve models: model m is flown by m hulls, so model 12 leads. */
    const fleet = () => Array.from({ length: 12 }, (_, i) => i + 1)
        .flatMap((m) => Array.from({ length: m }, (_, k) => hullOf(m * 100 + k, model(m, `Model ${String(m).padStart(2, '0')}`))));
    const groupNames = () => [...screen.getByTestId('unit-hulls').querySelectorAll('[data-hull-model]')].map((n) => n.textContent);

    it('the most flown first, ten models a page, the rest on the Pager with the honest total', async () => {
        h.pages.set(10, memberPage({ hulls: { state: 'ok', data: fleet() } }));
        render(<Route unitId={10} tab="fleet" />);
        await screen.findByTestId('unit-hulls');
        expect(groupNames()).toEqual(['Model 12', 'Model 11', 'Model 10', 'Model 09', 'Model 08', 'Model 07', 'Model 06', 'Model 05', 'Model 04', 'Model 03']);
        const pager = screen.getByRole('navigation', { name: 'Model pages' });
        expect(pager).toHaveTextContent(/Page 1 of 2/);
        expect(pager).toHaveTextContent(/12 models/);
        // Every hull is counted: the glance and the figure.
        expect(screen.getByTestId('unit-figure-hulls')).toHaveTextContent('Hulls flown7812 models');
        expect(screen.getByTestId('unit-fleet-glance')).toHaveTextContent('78 hulls of 12 models');
        fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
        expect(groupNames()).toEqual(['Model 02', 'Model 01']);
    });

    it('a short list draws no Pager', async () => {
        render(<Route unitId={10} tab="fleet" />);
        await screen.findByTestId('unit-hulls');
        expect(screen.queryByRole('navigation', { name: 'Model pages' })).toBeNull();
    });

    it('The tab says private ships are not listed, in words and with no figure, with hulls or with none', async () => {
        render(<Route unitId={10} tab="fleet" />);
        await screen.findByTestId('unit-hulls');
        expect(screen.getByTestId('unit-hulls-private')).toHaveTextContent(/^Other members' private ships are not listed\.$/);
        cleanup();
        h.pages.set(10, memberPage({ hulls: { state: 'ok', data: [] } }));
        render(<Route unitId={10} tab="fleet" />);
        expect(await screen.findByTestId('unit-hulls-private')).toHaveTextContent(/\D$/);
        expect(screen.getByTestId('unit-hulls-private').textContent).not.toMatch(/\d/);
    });

    it('a model opens its hulls in the sheet, ten a page, every hull reachable; the list never grows; closed, the sheet is gone', async () => {
        const aurora = model(7, 'Aurora');
        const ids = Array.from({ length: 23 }, (_, i) => 700 + i);
        h.pages.set(10, memberPage({ hulls: { state: 'ok', data: ids.map((id) => hullOf(id, aurora)) } }));
        render(<Route unitId={10} tab="fleet" />);
        const list = await screen.findByTestId('unit-hulls');
        expect(within(list).getByText('Aurora').closest('li')).toHaveTextContent(/23\s*hulls/);
        fireEvent.click(within(list).getByRole('button', { name: 'Hulls: Aurora' }));
        const sheet = await screen.findByTestId('unit-model-sheet');
        const shown = () => [...sheet.querySelectorAll('[data-unit-hull]')].map((n) => Number(n.getAttribute('data-unit-hull')));
        // Inline, never: the model list holds no hull rows.
        expect(list.querySelectorAll('[data-unit-hull]')).toHaveLength(0);
        expect(shown()).toEqual(ids.slice(0, 10));
        const pager = within(sheet).getByRole('navigation', { name: 'Hull pages for Aurora' });
        expect(pager).toHaveTextContent(/Page 1 of 3/);
        expect(pager).toHaveTextContent(/23 hulls/);
        const seen = [...shown()];
        fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
        seen.push(...shown());
        fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
        seen.push(...shown());
        expect(seen).toEqual(ids);
        fireEvent.click(screen.getByRole('button', { name: /^Close/ }));
        await waitFor(() => expect(screen.queryByTestId('unit-model-sheet')).toBeNull());
    });

    it('At a glance counts the hulls by role and by size; a role pressed narrows the models to it, pressed again gives them back', async () => {
        const as = (h0: FleetHull, capability: string, size: string | null) => ({ ...h0, capability, size } as unknown as FleetHull);
        const cutlass = model(2, 'Cutlass Red');
        const pisces = model(3, 'Pisces');
        const gladius = model(4, 'Gladius');
        h.pages.set(10, memberPage({ hulls: { state: 'ok', data: [
            as(hullOf(201, cutlass), 'medical', 'small'), as(hullOf(202, cutlass), 'medical', 'small'),
            as(hullOf(301, pisces), 'medical', 'snub'),
            as(hullOf(401, gladius), 'escort', 'small'), as(hullOf(402, gladius), 'escort', null),
        ] } }));
        render(<Route unitId={10} tab="fleet" />);
        await screen.findByTestId('unit-hulls');
        const roles = screen.getByRole('group', { name: 'Show a role' });
        expect([...roles.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['All 5', 'Medical 3', 'Escort 2']);
        // Sizes in the ladder's order; a hull the catalogue holds no size for is in none.
        expect([...screen.getByTestId('unit-fleet-sizes').querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Snub1', 'Small3']);
        const models = () => [...screen.getByTestId('unit-hulls').querySelectorAll('[data-hull-model]')].map((n) => n.textContent);
        expect(models()).toEqual(['Cutlass Red', 'Gladius', 'Pisces']);
        fireEvent.click(within(roles).getByRole('button', { name: /^Escort/ }));
        expect(within(roles).getByRole('button', { name: /^Escort/ })).toHaveAttribute('aria-pressed', 'true');
        expect(models()).toEqual(['Gladius']);
        fireEvent.click(within(roles).getByRole('button', { name: /^Escort/ }));
        expect(models()).toEqual(['Cutlass Red', 'Gladius', 'Pisces']);
    });

    it('wide, a model\'s hulls sit in a side sheet beside the models (no dialog); a hull opens its record; X closes it, focus back', async () => {
        const was = window.matchMedia;
        window.matchMedia = ((q: string) => ({
            matches: q.includes('1280'), media: q, onchange: null, dispatchEvent: () => false,
            addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
        })) as unknown as typeof window.matchMedia;
        try {
            const aurora = model(7, 'Aurora');
            h.pages.set(10, memberPage({ hulls: { state: 'ok', data: [
                { ...hullOf(701, aurora, 'Lantern'), condition: 'flyable' } as FleetHull,
                { ...hullOf(702, aurora, 'Mercy'), condition: 'needs_work' } as FleetHull,
            ] } }));
            render(<Route unitId={10} tab="fleet" />);
            const list = await screen.findByTestId('unit-hulls');
            const opener = within(list).getByRole('button', { name: 'Hulls: Aurora' });
            opener.focus();
            fireEvent.click(opener);
            const panel = await screen.findByTestId('unit-model-panel');
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(within(panel).getByRole('heading', { name: 'Aurora' })).toBeInTheDocument();
            expect(panel).toHaveTextContent('2 hulls · 1 flyable');
            // The condition is said only for a hull that is not flyable.
            expect(panel.querySelectorAll('[data-hull-condition]')).toHaveLength(1);
            expect(panel.querySelector('[data-hull-condition="needs_work"]')?.textContent).toMatch(/\w/);
            // Inline, never: the model list still holds no hull rows.
            expect(list.querySelectorAll('[data-unit-hull]')).toHaveLength(0);
            fireEvent.click(within(panel).getByRole('button', { name: 'Lantern' }));
            expect(h.openFleet).toHaveBeenCalledWith(null, 701);
            fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
            expect(screen.queryByTestId('unit-model-panel')).toBeNull();
            expect(document.activeElement).toBe(opener);
        } finally {
            window.matchMedia = was;
        }
    });

    it('See all in Fleet opens the Fleet register\'s Hulls narrowed to this unit, only from the Fleet tab', async () => {
        render(<Route unitId={10} tab="overview" />);
        await screen.findByTestId('unit-panel-overview');
        expect(screen.queryByTestId('unit-see-fleet')).toBeNull();
        fireEvent.click(screen.getByTestId('unit-tab-fleet'));
        fireEvent.click(await screen.findByTestId('unit-see-fleet'));
        expect(h.openFleet).toHaveBeenCalledTimes(1);
        expect(h.openFleet).toHaveBeenCalledWith('hulls', null, { unit: 10 });
        // Without the hulls (Fleet off or not permitted) there is no Fleet tab and no way there.
        cleanup();
        h.pages.set(10, memberPage({ hulls: undefined }));
        tabsPressed.length = 0;
        render(<Route unitId={10} tab="fleet" />);
        await screen.findByTestId('unit-panel-overview');
        expect(screen.queryByTestId('unit-see-fleet')).toBeNull();
        // The address named a tab this viewer does not have: corrected to the bare page in place, never a history step. The
        // panel paints Overview in the render the read lands in; the correction runs in that render's passive effect, which
        // React may run in a later task once the render has used its frame (a slow or busy CPU, coverage on): wait for the
        // correction itself, never only for the panel. It still has to be the one replace and nothing else.
        await waitFor(() => expect(tabsPressed).toEqual(['key:overview']), { timeout: timeBudget(3_000) });
    });

    it('a member list that was cut says the hulls are only those of the members listed', async () => {
        h.pages.set(10, memberPage({ membersMeta: { cap: 4, returned: 4, saturated: true, oldestIncludedAt: null } }));
        render(<Route unitId={10} tab="fleet" />);
        expect(await screen.findByTestId('unit-hulls-cut')).toHaveTextContent('Only the hulls of the first 4 members.');
        expect(screen.getByTestId('unit-figure-hulls')).toHaveTextContent('First 4 members only');
    });
});

describe('The kit RowTable, sorted, filtered and paged', () => {
    const rowIds = () => [...screen.getByTestId('unit-members').querySelectorAll('[data-testid^="unit-member-"]')]
        .map((n) => Number(n.getAttribute('data-testid')?.slice('unit-member-'.length)));
    const search = () => screen.getByRole('searchbox', { name: 'Name or callsign' });
    const sixty = () => roster(60).map((m, i) => (i < 7 ? { ...m, position: { name: `Seat ${String(i).padStart(2, '0')}` } } : m));
    const onDuty = () => [shift(100, 'available'), shift(101, 'available'), shift(102, 'available'), shift(103, 'available'), shift(104, 'tasked'), shift(105, 'tasked')];

    it('every member reachable, 25 a page on the Pager; the standing filter and the search narrow it', async () => {
        h.pages.set(10, memberPage({
            lead: { state: 'ok', data: null }, memberCount: { state: 'ok', data: 60 }, members: { state: 'ok', data: sixty() },
            availability: { mode: 'availability', onDuty: 6, shifts: onDuty() },
        }));
        render(<Route unitId={10} tab="members" />);
        await screen.findByTestId('unit-members');
        expect(rowIds()).toHaveLength(25);
        // The commander's order: on duty first.
        expect(rowIds().slice(0, 6)).toEqual([100, 101, 102, 103, 104, 105]);
        const pager = () => screen.getByRole('navigation', { name: 'Member pages' });
        expect(pager()).toHaveTextContent(/Page 1 of 3/);
        expect(pager()).toHaveTextContent(/60 members/);
        const seen = new Set(rowIds());
        fireEvent.click(within(pager()).getByRole('button', { name: 'Next' }));
        rowIds().forEach((id) => seen.add(id));
        fireEvent.click(within(pager()).getByRole('button', { name: 'Next' }));
        rowIds().forEach((id) => seen.add(id));
        expect(seen.size).toBe(60);

        fireEvent.click(screen.getByRole('button', { name: /^On duty/ }));
        expect(rowIds()).toEqual([100, 101, 102, 103, 104, 105]);
        expect(screen.queryByRole('navigation', { name: 'Member pages' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /^All/ }));
        fireEvent.change(search(), { target: { value: 'member 07' } });
        expect(rowIds()).toEqual([106]);
        fireEvent.change(search(), { target: { value: 'zz' } });
        expect(screen.getByText('No member by that name.')).toBeInTheDocument();
    });

    it('the Rank column wears the insignia beside the name, and nothing for a rank without one', async () => {
        h.pages.set(10, memberPage({
            lead: { state: 'ok', data: null }, memberCount: { state: 'ok', data: 2 },
            members: { state: 'ok', data: [{ ...sixty()[0], rank: { name: 'Lieutenant', iconUrl: 'https://cdn.example.org/lt.webp' } }, { ...sixty()[1], rank: { name: 'Recruit', iconUrl: null } }] },
        }));
        render(<Route unitId={10} tab="members" />);
        const table = await screen.findByTestId('unit-members');
        expect([...table.querySelectorAll('[data-rank-insignia]')].map((x) => [x.querySelector('img')?.getAttribute('src'), x.parentElement?.textContent]))
            .toEqual([['https://cdn.example.org/lt.webp', 'Lieutenant']]);
    });

    it('a column header sorts, a second press turns it; Rank is not a sort (the read sends no ladder)', async () => {
        h.pages.set(10, memberPage({
            lead: { state: 'ok', data: null }, memberCount: { state: 'ok', data: 60 }, members: { state: 'ok', data: sixty() },
            availability: { mode: 'availability', onDuty: 6, shifts: onDuty() },
        }));
        render(<Route unitId={10} tab="members" />);
        const table = within(await screen.findByTestId('unit-members'));
        fireEvent.click(table.getByRole('button', { name: /^Seat/ }));
        expect(rowIds().slice(0, 7)).toEqual([100, 101, 102, 103, 104, 105, 106]);
        fireEvent.click(table.getByRole('button', { name: /^Seat/ }));
        expect(rowIds().slice(0, 7)).toEqual([106, 105, 104, 103, 102, 101, 100]);
        fireEvent.click(table.getByRole('button', { name: /^Member/ }));
        expect(rowIds()[0]).toBe(100);
        expect(table.queryByRole('button', { name: /^Rank/ })).toBeNull();
    });

    it('the board\'s Rank and Seat facets narrow the table, each counted with the other on; the search finds a callsign too', async () => {
        const ranked = sixty().map((m, i) => ({ ...m, rank: { name: i % 3 === 0 ? 'Lieutenant' : 'Specialist' }, ...(i === 9 ? { callsign: 'KESTREL' } : {}) }));
        h.pages.set(10, memberPage({
            lead: { state: 'ok', data: null }, memberCount: { state: 'ok', data: 60 }, members: { state: 'ok', data: ranked },
            availability: { mode: 'availability', onDuty: 6, shifts: onDuty() },
        }));
        render(<Route unitId={10} tab="members" />);
        await screen.findByTestId('unit-members');
        const { rankOf, seatOf, facetValues } = await import('../components/views/personnel/unit/unitPageModel');
        expect(facetValues(ranked.map((member) => ({ member })), rankOf)).toEqual([
            { value: 'Lieutenant', label: 'Lieutenant', count: 20 }, { value: 'Specialist', label: 'Specialist', count: 40 },
        ]);
        expect(facetValues(ranked.map((member) => ({ member })), seatOf)).toHaveLength(7);
        // The facet narrows the table (the kit FacetMenu: its pill, then the choice).
        fireEvent.click(screen.getAllByRole('button', { name: /^Rank/ })[0]);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Lieutenant/ }));
        expect(rowIds()).toHaveLength(20);
        expect(rowIds().every((id) => (id - 100) % 3 === 0)).toBe(true);
        fireEvent.change(search(), { target: { value: 'kestrel' } });
        expect(rowIds()).toEqual([109]);
    });

    it('A list cut at the read searches the members listed and says so: no confident "no member" for the unit', async () => {
        h.pages.set(10, memberPage({
            lead: { state: 'ok', data: null }, memberCount: { state: 'ok', data: 800 }, members: { state: 'ok', data: roster(30) },
            membersMeta: { cap: 30, returned: 30, saturated: true, oldestIncludedAt: null },
            availability: { mode: 'off', onDuty: null, shifts: [] },
        }));
        render(<Route unitId={10} tab="members" />);
        await screen.findByTestId('unit-members');
        expect(screen.getByRole('navigation', { name: 'Member pages' })).toHaveTextContent(/30 members listed/);
        fireEvent.change(search(), { target: { value: 'Member 640' } });
        expect(screen.getByText('No member by that name among the first 30 listed.')).toBeInTheDocument();
        expect(screen.queryByText('No member by that name.')).toBeNull();
    });

    it('with no readable board there is no standing filter and no standing column', async () => {
        h.pages.set(10, memberPage({ availability: { mode: 'off', onDuty: null, shifts: [] } }));
        render(<Route unitId={10} tab="members" />);
        await screen.findByTestId('unit-members');
        expect(rowIds()).toHaveLength(4);
        expect(screen.queryByRole('button', { name: /^On duty/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Standing/ })).toBeNull();
    });
});

describe('A 60-member, 140-hull unit stays bounded on every tab', () => {
    /** Fourteen models of ten hulls. */
    const hulls140 = () => Array.from({ length: 140 }, (_, i) => hullOf(1000 + i, model(Math.floor(i / 10) + 1, `Model ${String(Math.floor(i / 10) + 1).padStart(2, '0')}`)));
    const big = () => memberPage({
        memberCount: { state: 'ok', data: 60 },
        members: { state: 'ok', data: roster(60).map((m, i) => (i < 9 ? { ...m, position: { name: `Seat ${i}` } } : m)) },
        availability: { mode: 'availability', onDuty: 8, shifts: Array.from({ length: 8 }, (_, i) => shift(100 + i, 'available')) },
        hulls: { state: 'ok', data: hulls140() },
        // The read's whole answer: getUnitFeed sends the newest 50.
        feed: { state: 'ok', data: Array.from({ length: 50 }, (_, i) => post(`p${i}`, 4, `Post ${i} `.repeat(40))) },
        operations: { state: 'ok', data: { rows: Array.from({ length: 10 }, (_, i) => ({ id: `op-${i}`, name: `Op ${i}`, at: '2026-09-19T20:00:00Z' })), more: true } },
    });

    it('Overview draws six on duty, five seats, four models, two posts and five operations, with the way to each tab', async () => {
        h.pages.set(10, big());
        render(<Route unitId={10} />);
        await screen.findByTestId('unit-on-tiles');
        expect(document.querySelectorAll('[data-unit-member]')).toHaveLength(6);
        expect(within(screen.getByTestId('unit-seats')).getAllByRole('listitem')).toHaveLength(5);
        expect(within(screen.getByTestId('unit-hulls-top')).getAllByRole('listitem')).toHaveLength(4);
        expect(within(screen.getByTestId('unit-latest-posts')).getAllByRole('listitem')).toHaveLength(2);
        expect(within(screen.getByTestId('unit-operations')).getAllByRole('listitem')).toHaveLength(5);
        expect(document.querySelectorAll('[data-unit-hull]')).toHaveLength(0);
        fireEvent.click(screen.getByTestId('unit-all-members'));
        expect(tabsPressed).toEqual(['members']);
        expect(screen.getByRole('tab', { name: /^Members/ })).toHaveAttribute('aria-selected', 'true');
    });

    it('Members holds a page of 25; Fleet ten models and no hull until a sheet opens, then ten', async () => {
        h.pages.set(10, big());
        render(<Route unitId={10} tab="members" />);
        await screen.findByTestId('unit-members');
        expect(screen.getByTestId('unit-members').querySelectorAll('[data-testid^="unit-member-"]')).toHaveLength(25);
        fireEvent.click(screen.getByRole('tab', { name: /^Fleet/ }));
        const list = await screen.findByTestId('unit-hulls');
        expect(list.querySelectorAll('[data-hull-group]')).toHaveLength(10);
        expect(document.querySelectorAll('[data-unit-hull]')).toHaveLength(0);
        fireEvent.click(within(list).getByRole('button', { name: 'Hulls: Model 01' }));
        expect((await screen.findByTestId('unit-model-sheet')).querySelectorAll('[data-unit-hull]')).toHaveLength(10);
        expect(tabsPressed).toEqual(['fleet']);
    });

    it('Activity holds a page of five posts of the fifty the read sent, on the Pager, newest first', async () => {
        h.pages.set(10, big());
        render(<Route unitId={10} tab="activity" />);
        await screen.findByTestId('unit-feed');
        expect(screen.getAllByTestId('unit-post')).toHaveLength(5);
        expect(screen.getByRole('navigation', { name: 'Feed pages' })).toHaveTextContent(/Page 1 of 10/);
    });
});

describe('Four figures, the tabs, and a 56px bar on scroll', () => {
    it('past the head, the bar keeps the name and the tabs; back in view, it goes', async () => {
        const watchers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
        class FakeObserver {
            constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) { watchers.push(cb); }
            observe() { /* the test drives it */ }
            disconnect() { /* nothing held */ }
        }
        vi.stubGlobal('IntersectionObserver', FakeObserver);
        try {
            render(<Route unitId={10} />);
            await screen.findByTestId('unit-head');
            expect(screen.queryByTestId('unit-compact-bar')).toBeNull();
            // The observer is made in an effect after the head lands: under load it can trail the head.
            await waitFor(() => expect(watchers.length).toBeGreaterThan(0), { timeout: timeBudget(3_000) });
            act(() => { watchers.forEach((w) => w([{ isIntersecting: false }])); });
            const bar = screen.getByTestId('unit-compact-bar');
            expect(bar).toHaveClass('h-14', 'sticky');
            expect(bar).toHaveTextContent('Alpha Wing');
            fireEvent.click(within(bar).getByRole('tab', { name: 'Activity' }));
            expect(tabsPressed).toEqual(['activity']);
            expect(await screen.findByTestId('unit-feed')).toBeInTheDocument();
            act(() => { watchers.forEach((w) => w([{ isIntersecting: true }])); });
            expect(screen.queryByTestId('unit-compact-bar')).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('Focus never falls to the body when a tab opens from inside a panel or the bar goes', () => {
    const tabEl = (key: string) => document.getElementById(`unit-10-tab-${key}`);

    it('All N members, Fleet and Activity land on the tab they open', async () => {
        h.pages.set(10, memberPage({ operations: { state: 'ok', data: { rows: Array.from({ length: 8 }, (_, i) => ({ id: `op-${i}`, name: `Op ${i}`, at: '2026-09-19T20:00:00Z' })), more: false } } }));
        render(<Route unitId={10} />);
        const all = await screen.findByTestId('unit-all-members');
        all.focus();
        fireEvent.click(all);
        expect(await screen.findByTestId('unit-panel-members')).toBeInTheDocument();
        expect(document.activeElement).toBe(tabEl('members'));
        fireEvent.click(screen.getByTestId('unit-tab-overview'));
        const toFleet = await screen.findByTestId('unit-to-fleet');
        toFleet.focus();
        fireEvent.click(toFleet);
        expect(await screen.findByTestId('unit-panel-fleet')).toBeInTheDocument();
        expect(document.activeElement).toBe(tabEl('fleet'));
        fireEvent.click(screen.getByTestId('unit-tab-overview'));
        const more = await screen.findByTestId('unit-ops-more');
        more.focus();
        fireEvent.click(more);
        expect(await screen.findByTestId('unit-panel-activity')).toBeInTheDocument();
        expect(document.activeElement).toBe(tabEl('activity'));
    });

    it('Post to the unit lands in the composer; All posts, for who may not post, on the Activity tab', async () => {
        render(<Route unitId={10} />);
        const toPost = await screen.findByTestId('unit-to-activity');
        expect(toPost).toHaveTextContent('Post to the unit');
        toPost.focus();
        fireEvent.click(toPost);
        expect(await screen.findByTestId('unit-panel-activity')).toBeInTheDocument();
        expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Post to the unit' }));
        cleanup();
        h.pages.set(10, memberPage({ may: { post: false, moderate: false, edit: false } }));
        render(<Route unitId={10} />);
        const allPosts = await screen.findByTestId('unit-to-activity');
        expect(allPosts).toHaveTextContent('All posts');
        allPosts.focus();
        fireEvent.click(allPosts);
        expect(await screen.findByTestId('unit-panel-activity')).toBeInTheDocument();
        expect(document.activeElement).toBe(tabEl('activity'));
    });

    it('a focus held in the compact bar moves to the head\'s tab when the head comes back and the bar goes', async () => {
        const watchers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
        class FakeObserver {
            constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) { watchers.push(cb); }
            observe() { /* the test drives it */ }
            disconnect() { /* nothing held */ }
        }
        vi.stubGlobal('IntersectionObserver', FakeObserver);
        try {
            render(<Route unitId={10} tab="members" />);
            await screen.findByTestId('unit-panel-members');
            // The observer is made in an effect after the page lands: under load it can trail the panel.
            await waitFor(() => expect(watchers.length).toBeGreaterThan(0));
            act(() => { watchers.forEach((w) => w([{ isIntersecting: false }])); });
            const bar = screen.getByTestId('unit-compact-bar');
            const members = within(bar).getByRole('tab', { name: /^Members/ });
            members.focus();
            fireEvent.keyDown(members, { key: 'ArrowLeft' });
            expect(await screen.findByTestId('unit-panel-overview')).toBeInTheDocument();
            expect(document.activeElement).toBe(within(bar).getByRole('tab', { name: 'Overview' }));
            // Overview is shorter: the head is back in view and the bar goes with the focus in it.
            act(() => { watchers.forEach((w) => w([{ isIntersecting: true }])); });
            expect(screen.queryByTestId('unit-compact-bar')).toBeNull();
            expect(document.activeElement).toBe(tabEl('overview'));
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('The feed a page at a time, newest first', () => {
    const posts = (n: number) => Array.from({ length: n }, (_, i) => post(`p${i}`, 4, `Post number ${i}`));

    it('five a page; Older moves on and takes the focus to the posts; a read short of the cap says its total', async () => {
        h.pages.set(10, memberPage({ feed: { state: 'ok', data: posts(12) } }));
        render(<Route unitId={10} tab="activity" />);
        await screen.findByTestId('unit-feed');
        const pager = screen.getByRole('navigation', { name: 'Feed pages' });
        expect(pager).toHaveTextContent('Page 1 of 3');
        expect(pager).toHaveTextContent('12 posts');
        expect(pager).toHaveTextContent('newest first');
        expect(screen.getAllByTestId('unit-post')).toHaveLength(5);
        expect(screen.getAllByTestId('unit-post')[0]).toHaveTextContent('Post number 0');
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        expect(screen.getAllByTestId('unit-post')[0]).toHaveTextContent('Post number 5');
        expect(document.activeElement).toBe(screen.getByTestId('unit-feed-posts'));
    });

    it('A read as long as the cap (50) does not claim the feed\'s total, and its last page says it could not tell', async () => {
        h.pages.set(10, memberPage({ feed: { state: 'ok', data: posts(50) } }));
        render(<Route unitId={10} tab="activity" />);
        await screen.findByTestId('unit-feed');
        const pager = screen.getByRole('navigation', { name: 'Feed pages' });
        expect(pager).toHaveTextContent('Page 1 of 10');
        expect(pager).not.toHaveTextContent('50 posts');
        for (let i = 0; i < 9; i++) fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        expect(pager).toHaveTextContent('Page 10 of 10');
        expect(pager).toHaveTextContent('Could not tell if there are more');
    });

    it('a short feed draws no Pager; a post sent takes the reader to page 1, where it stands first', async () => {
        h.pages.set(10, memberPage({ feed: { state: 'ok', data: posts(3) } }));
        render(<Route unitId={10} tab="activity" />);
        await screen.findByTestId('unit-feed');
        expect(screen.queryByRole('navigation', { name: 'Feed pages' })).toBeNull();
        cleanup();
        h.pages.set(10, memberPage({ feed: { state: 'ok', data: posts(12) } }));
        h.gated = () => new Promise(() => {});
        try {
            render(<Route unitId={10} tab="activity" />);
            await screen.findByTestId('unit-feed');
            fireEvent.click(within(screen.getByRole('navigation', { name: 'Feed pages' })).getByRole('button', { name: /Older/ }));
            expect(screen.getByRole('navigation', { name: 'Feed pages' })).toHaveTextContent('Page 2 of 3');
            fireEvent.change(screen.getByRole('textbox', { name: 'Post to the unit' }), { target: { value: 'Wheels up' } });
            fireEvent.click(screen.getByRole('button', { name: 'Post' }));
            expect(screen.getByRole('navigation', { name: 'Feed pages' })).toHaveTextContent('Page 1 of 3');
            expect(screen.getAllByTestId('unit-post')[0]).toHaveTextContent('Wheels up');
        } finally {
            h.gated = null;
        }
    });
});

describe('A member list cut at the read makes the hull counts a floor, and the duty and seat figures say whose they are', () => {
    it('the Fleet tab says "N+" and Overview\'s hulls card drops its count and says whose hulls they are', async () => {
        h.pages.set(10, memberPage({ memberCount: { state: 'ok', data: 812 }, membersMeta: { cap: 4, returned: 4, saturated: true, oldestIncludedAt: null } }));
        render(<Route unitId={10} />);
        await screen.findByTestId('unit-figures');
        expect(screen.getByTestId('unit-tab-fleet').querySelector('[data-tab-count]')).toHaveTextContent(/^1\+/);
        const card = section('Hulls its members fly');
        expect(within(card).getByTestId('unit-hulls-glance-cut')).toHaveTextContent('Only the hulls of the first 4 members.');
        expect(within(card).queryByLabelText('1')).toBeNull();
        // The whole list: a whole count, no note.
        cleanup();
        h.pages.set(10, memberPage());
        render(<Route unitId={10} />);
        await screen.findByTestId('unit-figures');
        expect(screen.getByTestId('unit-tab-fleet').querySelector('[data-tab-count]')?.textContent).not.toMatch(/\+/);
        expect(within(section('Hulls its members fly')).getByLabelText('1')).toBeInTheDocument();
        expect(screen.queryByTestId('unit-hulls-glance-cut')).toBeNull();
    });

    it('the duty and seat figures say whose they are: the head\'s On duty now, the On duty card and Seats drop their counts', async () => {
        // 812 in the unit, the first 4 read: Ann available, Dee tasked, Fay off duty, Gus away; Ann and Dee hold seats.
        const seated: Partial<UnitPageData> = {
            members: { state: 'ok', data: [chip(fay), chip(gus, { awayUntil: dayAhead(3) }), { ...chip(dee), position: { name: 'Wing lead' } } as MemberChipData, { ...chip(ann), position: { name: 'Medic' } } as MemberChipData] },
        };
        h.pages.set(10, memberPage({ ...seated, memberCount: { state: 'ok', data: 812 }, membersMeta: { cap: 4, returned: 4, saturated: true, oldestIncludedAt: null } }));
        render(<Route unitId={10} />);
        const head = await screen.findByTestId('unit-available');
        expect(head).toHaveTextContent('First 4 members only');
        expect(head).not.toHaveTextContent('available ·');
        const on = screen.getByRole('region', { name: 'On duty now' });
        expect(within(on).getByTestId('unit-on-cut')).toHaveTextContent('Among the first 4 members only.');
        expect(within(on).queryByLabelText('2')).toBeNull();
        expect(on).not.toHaveTextContent(/off duty|away/);
        expect(within(on).getByTestId('unit-all-members')).toHaveTextContent('All 812 members');
        const seats = section('Seats');
        expect(within(seats).getByTestId('unit-seats-cut')).toHaveTextContent('Among the first 4 members only.');
        expect(within(seats).queryByLabelText('2')).toBeNull();
        // The whole list: whole counts, the off duty and away figures, no note.
        cleanup();
        h.pages.set(10, memberPage(seated));
        render(<Route unitId={10} />);
        expect(await screen.findByTestId('unit-available')).toHaveTextContent('1 available · 1 tasked');
        const whole = screen.getByRole('region', { name: 'On duty now' });
        expect(within(whole).getByLabelText('2')).toBeInTheDocument();
        expect(whole).toHaveTextContent('1 off duty · 1 away');
        expect(within(section('Seats')).getByLabelText('2')).toBeInTheDocument();
        expect(screen.queryByTestId('unit-on-cut')).toBeNull();
        expect(screen.queryByTestId('unit-seats-cut')).toBeNull();
    });
});

describe('The head\'s four-cell grid carries no counts, and See all in Fleet has its own line', () => {
    const wide = (on: boolean) => {
        const was = window.matchMedia;
        window.matchMedia = ((q: string) => ({
            matches: on && q.includes('768'), media: q, onchange: null, dispatchEvent: () => false,
            addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
        })) as unknown as typeof window.matchMedia;
        return () => { window.matchMedia = was; };
    };

    it('under md the head\'s counts wait (the panels say their own)', async () => {
        render(<Route unitId={10} />);
        const head = await screen.findByTestId('unit-head');
        const pills = Array.from(within(head).getByRole('tablist').querySelectorAll('[data-tab-count]'));
        expect(pills).toHaveLength(2);
        for (const pill of pills) expect(pill).toHaveClass('max-md:hidden');
    });

    it('narrow, See all in Fleet heads the Fleet panel, never the tab row; wide, it sits beside the tabs', async () => {
        let restore = wide(false);
        try {
            render(<Route unitId={10} tab="fleet" />);
            const panel = await screen.findByTestId('unit-panel-fleet');
            expect(within(panel).getByTestId('unit-see-fleet')).toBeInTheDocument();
            expect(within(screen.getByTestId('unit-head')).queryByTestId('unit-see-fleet')).toBeNull();
        } finally { restore(); }
        cleanup();
        restore = wide(true);
        try {
            render(<Route unitId={10} tab="fleet" />);
            const panel = await screen.findByTestId('unit-panel-fleet');
            expect(within(screen.getByTestId('unit-head')).getByTestId('unit-see-fleet')).toBeInTheDocument();
            expect(within(panel).queryByTestId('unit-see-fleet')).toBeNull();
        } finally { restore(); }
    });
});

describe("HR's My unit: the unit page's tab is People Ops' address's (utab=)", () => {
    const Mine = () => (
        <MemberChipRosterContext value={{ byId: new Map(h.members.map((m) => [m.id, m] as const)), shiftFor: () => null, shiftsVisible: true, clientRoleId: 9, prefs: { timezone: 'UTC' } }}>
            <OwnUnitPage />
        </MemberChipRosterContext>
    );

    it('opens on the tab the address holds; a press switches through it, an arrow key replaces through it', async () => {
        h.me = { ...dee, unit: { id: 10, name: 'Alpha Wing' } } as User;
        h.nav.unitTab = 'members';
        render(<Mine />);
        expect(await screen.findByTestId('unit-panel-members')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('unit-tab-fleet'));
        expect(h.nav.switchUnitTab).toHaveBeenCalledWith('fleet');
        fireEvent.keyDown(screen.getByTestId('unit-tab-members'), { key: 'ArrowRight' });
        expect(h.nav.replaceUnitTab).toHaveBeenCalledWith('fleet');
    });

    // The empty state was a dead end.
    it('a member in no unit may ask to join one, on Me › Requests; with no unit in the org there is nothing to ask for', () => {
        h.me = { ...dee, unit: undefined } as User;
        h.units = [ALPHA];
        render(<Mine />);
        expect(screen.getByText("You're not in a unit yet.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Request to join a unit' }));
        expect(h.nav.openMeRequest).toHaveBeenCalledWith('transfer');
        cleanup();
        h.units = [];
        render(<Mine />);
        expect(screen.getByText("You're not in a unit yet.")).toBeInTheDocument();
        expect(screen.queryByTestId('own-unit-ask')).toBeNull();
    });
});
