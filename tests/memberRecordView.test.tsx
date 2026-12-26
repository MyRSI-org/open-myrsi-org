import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup, within } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';

// =============================================================================
// The member record, reached by ROUTE (the route-swap blind spot)
// =============================================================================
// The defect this pins was invisible to a fixed-id mount: `viewingMember` was never cleared, so
// after opening a member from the roster the avatar's "My service record" — and the duty notice's
// `member-record` link — rendered THAT member's record under a "my" label. So this harness drives
// what a member actually drives: the real NavigationProvider, the real address bar
// (AddressableRecords), the real header's avatar menu, and a view switch that mounts the views on
// the same keys DashboardApp does. The record is read over a stubbed `fetch` of `personnel_record`
// — the one read — so every assertion is about which member's file actually loaded.

const SELF = 5;
const A = 11;
const B = 12;
const GONE = 99;

const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    features: {} as Record<string, unknown>,
    addToast: vi.fn(),
    // Stable, as MembersContext state is: the record re-reads when the subject's roster row object changes.
    allUsers: [{ id: 11, name: 'Ann Able' }, { id: 12, name: 'Bob Baker' }, { id: 5, name: 'Pilot Five' }],
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, role: 'Member', roleId: 2, rank: { name: 'Ensign' }, permissions: [] },
        hasPermission: (p: string) => h.permissions.has(p),
        logout: vi.fn(), idleTime: 0,
        startDuty: vi.fn(), topUpDuty: vi.fn(), endDuty: vi.fn(), clearDuty: vi.fn(),
        syncCurrentUserRoles: vi.fn(),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: h.features }, fetchUserDetail: vi.fn(async () => null), rpcAction: vi.fn(), refreshHR: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg' }, radioConfig: { configured: false }, serviceTypes: [] }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers,
        dutyMode: 'off', onDutyCount: 0, myShift: null, shifts: [], shiftFor: () => null, specializationTags: [],
        units: [], ranks: [], roles: [], securityClearances: [], limitingMarkers: [],
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => false), volume: 50, setVolume: () => {}, playSound: () => {} }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ openIssueEamModal: vi.fn(), setIsManageSpecializationsModalOpen: vi.fn(), openTransferModal: vi.fn(), openRequestClearanceModal: vi.fn() }),
}));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ isConnected: false, isTransmitting: false, activeSpeakers: [] }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrTransfers: [], hrPositions: [], hrApplicants: [], hrRead: { answered: true, applicants: true, interviews: true, transfers: true, failed: false }, refreshHR: vi.fn() }) }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ syncCurrentUserRoles: vi.fn(async () => ({ success: true })) }) }));
vi.mock('../components/layout/HeaderNotificationsBell', () => ({ default: () => <div data-testid="bell" /> }));
// Other lanes' components: their own tests own them; here they only have to mount in place.
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));
vi.mock('../components/views/personnel/profile/ProfileTab', () => ({ default: ({ userId, isSelf }: { userId: number; isSelf: boolean }) => <div data-testid="profile-tab">{`profile ${userId} ${isSelf ? 'self' : 'other'}`}</div> }));
vi.mock('../components/views/personnel/SettingsTab', () => ({ default: () => <div data-testid="settings-tab">settings</div> }));
vi.mock('../components/views/academy/transcript/MeLearning', () => ({ default: () => <div data-testid="learning-tab" /> }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AddressableRecords = (await import('../components/layout/AddressableRecords')).default;
const Header = (await import('../components/layout/Header')).default;
const MemberRecordView = (await import('../components/views/personnel/record/MemberRecordView')).default;
const MeView = (await import('../components/views/personnel/record/MeView')).default;

const RECORDS = {
    [SELF]: recordFor(SELF, 'Pilot Five', { isSelf: true }),
    [A]: recordFor(A, 'Ann Able'),
    [B]: recordFor(B, 'Bob Baker', { profile: { callsign: 'Bravo', intro: 'I fly medical.' } }),
};

/** The roster as a member reaches it: a row per member that calls viewMemberProfile. */
function RosterStub() {
    const { viewMemberProfile } = useNavigation();
    return (
        <div>
            <button type="button" onClick={() => viewMemberProfile({ id: A, name: 'Ann Able' } as never)}>open Ann</button>
            <button type="button" onClick={() => viewMemberProfile(B)}>open Bob</button>
            {/* Your own row / chip / search result: the same call, with your own id. */}
            <button type="button" onClick={() => viewMemberProfile({ id: SELF, name: 'Pilot Five' } as never)}>open me</button>
        </div>
    );
}

/** The week as its page moves: a scope and a week mint an entry; a day picked on the strip swaps it in place. */
function WeekStub() {
    const { weekScope, weekOffset, weekDay, openWeek, replaceWeek } = useNavigation();
    return (
        <div>
            <span data-testid="week">{`${weekScope} ${weekOffset} ${weekDay ?? 'today'}`}</span>
            <button type="button" onClick={() => openWeek('org', 1, null)}>week org ahead</button>
            <button type="button" onClick={() => replaceWeek(weekScope, weekOffset, '2026-12-05')}>pick saturday</button>
        </div>
    );
}

/** DashboardApp's switch for the keys under test, on the real navigation state. */
function Shell() {
    const { activeView, setActiveView } = useNavigation();
    return (
        <>
            <AddressableRecords />
            <Header activeView={activeView} setActiveView={setActiveView} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} />
            <span data-testid="view">{activeView}</span>
            <button type="button" onClick={() => setActiveView('roster')}>go roster</button>
            <button type="button" onClick={() => setActiveView('member-record')}>bare member-record</button>
            <main>
                {activeView === 'roster' && <RosterStub />}
                {activeView === 'member-record' && <MemberRecordView />}
                {activeView === 'me' && <MeView />}
                {activeView === 'week' && <WeekStub />}
            </main>
        </>
    );
}

const renderShell = () => render(<NavigationProvider><Shell /></NavigationProvider>);
const here = () => window.location.pathname + window.location.search;
const recordName = () => screen.getByRole('heading', { level: 2 }).textContent;
const avatar = (row: RegExp) => {
    fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
    fireEvent.click(screen.getByRole('button', { name: row }));
};

let calls: string[] = [];

beforeEach(() => {
    calls = [];
    h.permissions = new Set(['user:toggle_duty', 'user:view:roster']);
    h.addToast.mockReset();
    h.features = {};
    window.history.replaceState({}, '', '/');
    vi.stubGlobal('fetch', vi.fn(recordFetch(RECORDS, calls)));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('the member record through the router', () => {
    it('A → B → avatar "My record" lands on YOUR record, never the last member opened (the viewingMember bug)', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        expect(here()).toBe(`/?view=member-record&member=${A}`);
        // The top bar names no view and no member; the record's own bar is the page's one h1.
        expect(within(screen.getByTestId('shell-header')).queryByRole('heading')).toBeNull();
        expect(screen.getByTestId('shell-header')).not.toHaveTextContent('Ann Able');

        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Bob' }));
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        expect(here()).toBe(`/?view=member-record&member=${B}`);

        avatar(/^my record$/i);
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(screen.getByTestId('view')).toHaveTextContent('me');
        expect(here()).toBe('/?view=me');
        expect(within(screen.getByTestId('shell-header')).queryByRole('heading')).toBeNull();
        expect(calls.some((u) => u.includes(`id=${SELF}`))).toBe(true);
    });

    it('another member\'s record leads with its way back: the crumbs-only bar (Personnel, then the member) first, going to the roster', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        const main = document.querySelector('main') as HTMLElement;
        const bar = main.querySelector('[data-page-bar]') as HTMLElement;
        expect(bar).not.toBeNull();
        // The bar is the record page's first thing, above any page tabs and the hero.
        expect(main.querySelector('[data-page-bar], [role="tablist"], [data-record-header]')).toBe(bar);
        expect(within(bar).getByRole('heading', { level: 1 })).toHaveTextContent('Ann Able');
        // One way back, in the bar (the hero no longer repeats it).
        expect(within(main).getAllByRole('button', { name: 'Personnel' })).toHaveLength(1);
        fireEvent.click(within(bar).getByRole('button', { name: 'Personnel' }));
        await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('roster'));
    });

    it('a bare `member-record` (the duty notice\'s link) after viewing somebody is YOUR record', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Bob' }));
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        fireEvent.click(screen.getByRole('button', { name: 'bare member-record' }));
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(here()).toBe('/?view=member-record');
    });

    it('a bare `member-record` lands on the Overview tab even when the me surface was last left on Settings', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        avatar(/^settings$/i);
        expect(await screen.findByTestId('settings-tab')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'bare member-record' }));
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    });

    it('your OWN row / chip / search result lands on the Overview tab even when the me surface was last left on Settings', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        avatar(/^settings$/i);
        expect(await screen.findByTestId('settings-tab')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open me' }));
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByTestId('settings-tab')).toBeNull();
        expect(calls.some((u) => u.includes(`id=${SELF}`))).toBe(true);
    });

    it('the notice link `?view=member-record&member=<self>` opens your own surface on its Overview tab', async () => {
        window.history.replaceState({}, '', `/?view=member-record&member=${SELF}`);
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(screen.getByTestId('view')).toHaveTextContent('me');
        expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
        expect(here()).toBe('/?view=me');
    });

    it('a link to somebody else opens their record behind the view gate, and the address keeps the member', async () => {
        window.history.replaceState({}, '', `/?view=member-record&member=${A}`);
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        expect(here()).toBe(`/?view=member-record&member=${A}`);
    });

    it('without the roster gate a link to somebody else is refused with a notice and nothing is read', async () => {
        h.permissions = new Set();
        window.history.replaceState({}, '', `/?view=member-record&member=${A}`);
        renderShell();
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('That page could not be opened', expect.anything(), '', expect.anything()));
        expect(screen.getByTestId('view')).toHaveTextContent('dashboard');
        expect(calls.some((u) => u.includes(`id=${A}`))).toBe(false);
    });

    it('a member the server does not return (missing, foreign, departed or a Client: one 404) reads as not on the roster', async () => {
        window.history.replaceState({}, '', `/?view=member-record&member=${GONE}`);
        renderShell();
        expect(await screen.findByText("This member isn't on the roster.")).toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    });

    it('a malformed member id never reaches the fetcher', async () => {
        for (const bad of ['0', '012', '-3', '1e3', '12345678901', 'abc']) {
            window.history.replaceState({}, '', `/?member=${bad}`);
            renderShell();
            await waitFor(() => expect(here()).toBe('/?view=dashboard'));
            cleanup();
        }
        expect(calls).toEqual([]);
    });

    it('Back returns from B to A: the browser entry carries the member and is applied through the gate', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Bob' }));
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        // The entry before Bob is the roster, and before that Ann's record.
        await act(async () => {
            window.history.replaceState({}, '', `/?view=member-record&member=${A}`);
            window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        expect(here()).toBe(`/?view=member-record&member=${A}`);
    });

    it('another member who has offered a profile gets a Profile tab beside the record (the viewer, never the editor); one who has not gets none', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        expect(screen.queryByRole('tab', { name: 'Profile' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Bob' }));
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        fireEvent.click(screen.getByRole('tab', { name: 'Profile' }));
        expect(screen.getByTestId('profile-tab')).toHaveTextContent(`profile ${B} other`);
        expect(calls.filter((u) => u.includes(`id=${B}`))).toHaveLength(1);
    });

    it('a profile the server could NOT read keeps its tab and says so with Try again, never read as "offered nothing"', async () => {
        vi.stubGlobal('fetch', vi.fn(recordFetch({ ...RECORDS, [A]: { ...recordFor(A, 'Ann Able'), profile: null, profileUnavailable: true } }, calls)));
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        fireEvent.click(screen.getByRole('tab', { name: 'Profile' }));
        const panel = screen.getByTestId('profile-unavailable');
        expect(panel).toHaveTextContent("Couldn't read this section.");
        expect(screen.queryByTestId('profile-tab')).toBeNull();
        const reads = calls.filter((u) => u.includes(`id=${A}`)).length;
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(calls.filter((u) => u.includes(`id=${A}`))).toHaveLength(reads + 1));
    });
});

// A member's record carries its tab in the address, like your own does.
describe('The record\'s tab is in the address', () => {
    const selected = () => screen.getByRole('tab', { selected: true }).querySelector('span')?.textContent;

    it('`&tab=service` at boot opens the Service tab and keeps the address; a reload lands there again', async () => {
        window.history.replaceState({}, '', `/?view=member-record&member=${B}&tab=service`);
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        expect(selected()).toBe('Service');
        expect(document.querySelector('[data-record-section="record-history"]')).not.toBeNull();
        expect(here()).toBe(`/?view=member-record&member=${B}&tab=service`);
        cleanup();
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        expect(selected()).toBe('Service');
    });

    it('a tab moved to is a navigation (one entry), and Back walks the tabs with no second read', async () => {
        window.history.replaceState({}, '', `/?view=member-record&member=${B}`);
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        expect(selected()).toBe('Overview');
        const before = window.history.length;
        fireEvent.click(screen.getByRole('tab', { name: /^Awards/ }));
        await waitFor(() => expect(here()).toBe(`/?view=member-record&member=${B}&tab=awards`));
        expect(window.history.length).toBe(before + 1);
        await act(async () => {
            window.history.replaceState({}, '', `/?view=member-record&member=${B}`);
            window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await waitFor(() => expect(selected()).toBe('Overview'));
        expect(here()).toBe(`/?view=member-record&member=${B}`);
        expect(calls.filter((u) => u.includes(`id=${B}`))).toHaveLength(1);
    });

    it('`overview` is Overview; an unknown tab, Manage, or a Profile the member has not offered opens Overview, and the address says so (replaced, not added)', async () => {
        for (const [tab, who, name] of [['overview', B, 'Bob Baker'], ['bogus', B, 'Bob Baker'], ['manage', B, 'Bob Baker'], ['profile', A, 'Ann Able']] as const) {
            window.history.replaceState({}, '', `/?view=member-record&member=${who}&tab=${tab}`);
            const before = window.history.length;
            renderShell();
            await waitFor(() => expect(recordName()).toBe(name));
            expect(selected()).toBe('Overview');
            await waitFor(() => expect(here()).toBe(`/?view=member-record&member=${who}`));
            expect(window.history.length).toBe(before);
            cleanup();
        }
    });

    it('a Profile the member offers opens from the address', async () => {
        window.history.replaceState({}, '', `/?view=member-record&member=${B}&tab=profile`);
        renderShell();
        expect(await screen.findByTestId('profile-tab')).toHaveTextContent(`profile ${B} other`);
        expect(here()).toBe(`/?view=member-record&member=${B}&tab=profile`);
    });

    it('your own id with a tab opens your own record on it', async () => {
        window.history.replaceState({}, '', `/?view=member-record&member=${SELF}&tab=awards`);
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(screen.getByTestId('view')).toHaveTextContent('me');
        expect(selected()).toBe('Awards');
        expect(here()).toBe('/?view=me&tab=awards');
    });

    // Manage is a record tab like the others for a viewer it holds something for.
    it('`&tab=manage` for an officer opens Manage and keeps the address; a reload lands there again', async () => {
        h.permissions = new Set(['user:toggle_duty', 'user:view:roster', 'admin:user:ban']);
        window.history.replaceState({}, '', `/?view=member-record&member=${B}&tab=manage`);
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        await waitFor(() => expect(selected()).toBe('Manage'));
        // The Manage tools are code of their own (recordCode.ts): the tab is drawn from the verdict, the tools when their code lands.
        expect(await screen.findByRole('button', { name: 'Ban from this org' })).toBeInTheDocument();
        expect(here()).toBe(`/?view=member-record&member=${B}&tab=manage`);
        cleanup();
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        await waitFor(() => expect(selected()).toBe('Manage'));
    });

    it('your own id with `&tab=manage` opens your own record on Overview (your own has no Manage)', async () => {
        h.permissions = new Set(['user:toggle_duty', 'user:view:roster', 'admin:user:ban']);
        window.history.replaceState({}, '', `/?view=member-record&member=${SELF}&tab=manage`);
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(screen.getByTestId('view')).toHaveTextContent('me');
        expect(selected()).toBe('Overview');
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
    });

    it('your own record opened from your row: a tab moved to is in the address (your own surface\'s), and Back walks it', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open me' }));
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        const before = window.history.length;
        fireEvent.click(screen.getByRole('tab', { name: /^Service/ }));
        await waitFor(() => expect(here()).toBe('/?view=me&tab=service'));
        expect(window.history.length).toBe(before + 1);
        // A reload lands on it.
        cleanup();
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(selected()).toBe('Service');
    });

    it('another member opened from the roster starts on Overview, whatever tab the last one was left on', async () => {
        window.history.replaceState({}, '', `/?view=member-record&member=${B}&tab=awards`);
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Bob Baker'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        expect(selected()).toBe('Overview');
        expect(here()).toBe(`/?view=member-record&member=${A}`);
    });
});

// "This is a finance card, it shouldn't be on someone's personnel records. Same thing with their Q record."
describe('Another member\'s record shows their service only', () => {
    it('an officer holding finance:approve and qm:manage sees no Money or Q-Record section, and nothing reads money or kit', async () => {
        h.features = { finances: { enabled: true }, quartermaster: { enabled: true }, logistics: { enabled: true } };
        h.permissions = new Set(['user:toggle_duty', 'user:view:roster', 'finance:view', 'finance:approve', 'qm:view', 'qm:manage']);
        renderShell();
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(document.getElementById('record-money')).toBeNull();
        expect(document.getElementById('record-q-record')).toBeNull();
        expect(screen.queryByText(/I've paid it|Q-Record|The org owes/)).toBeNull();
        expect(calls.filter((u) => /finance_|qm_/.test(u))).toEqual([]);
    });
});

// Money and kit left the record, so the record and the avatar menu say where they went (links, never cards).
describe('The way from a person to their money and kit', () => {
    const MODULES = { finances: { enabled: true }, quartermaster: { enabled: true }, logistics: { enabled: true } };
    const manageBlocks = () => Array.from(document.querySelectorAll('[data-manage] [data-manage-block]')).map((b) => b.getAttribute('data-manage-block'));
    it('a treasurer with no other staff permission gets a Manage tab for the money alone (Their money); qm:manage adds Their kit', async () => {
        h.features = MODULES;
        h.permissions = new Set(['user:toggle_duty', 'user:view:roster', 'finance:approve']);
        renderShell();
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        expect(screen.queryByRole('button', { name: 'Their money' })).toBeNull();
        fireEvent.click(await screen.findByRole('tab', { name: 'Manage' }));
        await waitFor(() => expect(here()).toBe(`/?view=member-record&member=${A}&tab=manage`));
        await waitFor(() => expect(manageBlocks()).toEqual(['Money and kit']));
        expect(screen.queryByRole('button', { name: 'Their kit' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Their money' }));
        await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('finances'));
        await waitFor(() => expect(here()).toBe(`/?view=finances&page=member&who=${A}`));
        // Nothing was read for the link itself: the page reads it.
        expect(calls.filter((u) => /finance_|qm_/.test(u))).toEqual([]);
    });
    it('a quartermaster opens the member\'s Q-Record from their Manage tab; without the module, or without the permission, no link', async () => {
        h.features = MODULES;
        h.permissions = new Set(['user:toggle_duty', 'user:view:roster', 'qm:manage']);
        renderShell();
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        fireEvent.click(await screen.findByRole('tab', { name: 'Manage' }));
        expect(screen.queryByRole('button', { name: 'Their money' })).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: 'Their kit' }));
        await waitFor(() => expect(here()).toBe(`/?view=quartermaster-record&holder=${A}`));
        cleanup();
        h.features = { finances: { enabled: true } };
        renderShell();
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        // Nothing else for this viewer here: no Manage tab at all (hidden, never greyed), so no Their kit either.
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Their kit' })).toBeNull();
    });
    it('your own record (its header\'s More) and the avatar menu name My money and My kit, each only while its module is on', async () => {
        h.features = MODULES;
        renderShell();
        avatar(/My record/);
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        // Your own record has no staff tools (no Manage tab); your acts are in its header.
        expect(manageBlocks()).toEqual([]);
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        const header = document.querySelector('[data-record-header]') as HTMLElement;
        fireEvent.click(within(header).getByRole('button', { name: 'More' }));
        expect(await screen.findByRole('menuitem', { name: 'My money' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('menuitem', { name: 'My kit' }));
        expect(screen.getByTestId('view')).toHaveTextContent('quartermaster-record');
        avatar(/My money/);
        await waitFor(() => expect(here()).toBe('/?view=finances&page=money'));
        cleanup();
        h.features = {};
        renderShell();
        fireEvent.click(screen.getByTestId('avatar-menu-trigger'));
        expect(screen.queryByRole('button', { name: /My money/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /My kit/ })).toBeNull();
    });
    it("The week: the avatar menu's My week opens Mine, this week; a scope and a week are entries, a day is swapped in place, Back walks them", async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        avatar(/My week/);
        await waitFor(() => expect(here()).toBe('/?view=week'));
        expect(screen.getByTestId('week')).toHaveTextContent('mine 0 today');
        fireEvent.click(screen.getByRole('button', { name: 'week org ahead' }));
        await waitFor(() => expect(here()).toBe('/?view=week&scope=org&week=1'));
        const entries = window.history.length;
        fireEvent.click(screen.getByRole('button', { name: 'pick saturday' }));
        await waitFor(() => expect(here()).toBe('/?view=week&scope=org&week=1&day=2026-12-05'));
        expect(window.history.length).toBe(entries);
        act(() => { window.history.back(); });
        await waitFor(() => expect(here()).toBe('/?view=week'));
        await waitFor(() => expect(screen.getByTestId('week')).toHaveTextContent('mine 0 today'));
        // Walked into again from elsewhere: Mine, this week, today.
        fireEvent.click(screen.getByRole('button', { name: 'week org ahead' }));
        await waitFor(() => expect(here()).toBe('/?view=week&scope=org&week=1'));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        await waitFor(() => expect(here()).toBe('/?view=roster'));
        avatar(/My week/);
        await waitFor(() => expect(here()).toBe('/?view=week'));
        expect(screen.getByTestId('week')).toHaveTextContent('mine 0 today');
    });
});
