import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';

// =============================================================================
// The bell's member links and the `me` surface's tab address, through the ROUTER
// =============================================================================
// Two defects this pins, both invisible to a fixed mount:
//
//  1. The bell sent ANY address entity to the request fetcher, so a member link was refused and
//     every Personnel notice landed on Service requests. The bell must open that member's
//     record behind the roster gate, your own id on your own surface (Overview), and refuse a
//     Client or a viewer without the gate.
//  2. The uplift's records notice must land on the Profile TAB. `me` is one view with tabs, so the
//     address carries the tab (`?view=me&tab=profile`), honoured at boot, on Back and by the bell; an
//     unknown tab is ignored; Overview (`record`) is the bare `?view=me`.
//
// Harness: the real NavigationProvider, the real address bar (AddressableRecords), the real bell
// hook (useOpenNotificationLink) behind buttons, and the views mounted on the keys DashboardApp
// uses. The record is read over a stubbed `fetch` of `personnel_record`.

const SELF = 5;
const A = 11;

const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    roleId: 2,
    features: {} as Record<string, unknown>,
    addToast: vi.fn(),
    allUsers: [{ id: 11, name: 'Ann Able' }, { id: 5, name: 'Pilot Five' }],
    openEam: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: h.roleId, permissions: [] },
        hasPermission: (p: string) => h.permissions.has(p),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: h.features }, rpcAction: vi.fn(), refreshHR: vi.fn(async () => undefined) }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers,
        dutyMode: 'off', onDutyCount: 0, myShift: null, shifts: [], shiftFor: () => null, specializationTags: [],
        units: [], ranks: [], roles: [], securityClearances: [], limitingMarkers: [],
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => false) }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn(), openTransferModal: vi.fn(), openRequestClearanceModal: vi.fn() }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrTransfers: [], hrPositions: [], hrApplicants: [], hrRead: { answered: true, applicants: true, interviews: true, transfers: true, failed: false }, refreshHR: vi.fn() }) }));
// Other lanes' components: their own tests own them; here they only have to mount in place.
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));
vi.mock('../components/views/personnel/profile/ProfileTab', () => ({ default: ({ userId }: { userId: number }) => <div data-testid="profile-tab">{`profile ${userId}`}</div> }));
vi.mock('../components/views/personnel/SettingsTab', () => ({ default: () => <div data-testid="settings-tab">settings</div> }));
vi.mock('../components/views/academy/transcript/MeLearning', () => ({ default: () => <div data-testid="learning-tab" /> }));
vi.mock('../components/views/personnel/record/SelfActions', () => ({ default: () => null }));
// The one EAM resolver, at its boundary (what it decides is pinned in tests/eamContext.test.tsx):
// it answers what each case needs, and a sender's answer navigates the way the real one does
// (viewEam). The address bar and the bell both reach it through this hook.
vi.mock('../contexts/EamContext', async () => {
    const { useNavigation: useNav } = await import('../contexts/NavigationContext');
    return {
        useOpenEam: () => {
            const { viewEam } = useNav();
            return async (id: string, g: unknown, opts?: { stillWanted?: () => boolean; beforeNavigate?: () => void }) => {
                const outcome: unknown = await h.openEam(id, g, opts);
                if (outcome === 'broadcasts' && (!opts?.stillWanted || opts.stillWanted())) {
                    opts?.beforeNavigate?.();
                    viewEam(id);
                }
                return outcome;
            };
        },
    };
});

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AddressableRecords = (await import('../components/layout/AddressableRecords')).default;
const MemberRecordView = (await import('../components/views/personnel/record/MemberRecordView')).default;
const MeView = (await import('../components/views/personnel/record/MeView')).default;
const { useOpenNotificationLink, LINK_REFUSED_MESSAGE } = await import('../hooks/useOpenNotificationLink');
const { RECORDS_LINK, RECORDS_LINK_LABEL, RECORDS_TITLE, RECORDS_BODY } = await import('../lib/db/uplift/steps/personnel');
const { isNotificationLink } = await import('../lib/notificationSpine');
const { releaseNoticeDraftProblems } = await import('../lib/releaseNotices');
const { parseAddress, formatAddress } = await import('../lib/addressable');
const { eamAddress } = await import('../lib/eam');

const RECORDS = {
    [SELF]: recordFor(SELF, 'Pilot Five', { isSelf: true }),
    [A]: recordFor(A, 'Ann Able'),
};

/** The bell's row click, on the real hook: one button per link a notice can carry. */
function Bell({ links }: { links: string[] }) {
    const open = useOpenNotificationLink();
    return <div>{links.map((l) => <button key={l} type="button" onClick={() => open(l)}>{`bell ${l}`}</button>)}</div>;
}

/** An emergency message's id: its bell row links `eamAddress(EAM)` (`?eam=<id>`). */
const EAM = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const LINKS = [`?view=member-record&member=${A}`, `?view=member-record&member=${SELF}`, RECORDS_LINK, 'me', '?view=me&tab=settings', 'member-record', '?view=member-record', eamAddress(EAM)];

/** DashboardApp's switch for the keys under test, on the real navigation state. */
function Shell() {
    const { activeView, setActiveView, openMe } = useNavigation();
    return (
        <>
            <AddressableRecords />
            <Bell links={LINKS} />
            <span data-testid="view">{activeView}</span>
            <button type="button" onClick={() => setActiveView('dashboard')}>go dashboard</button>
            <button type="button" onClick={() => openMe('settings')}>avatar settings</button>
            <main>
                {activeView === 'member-record' && <MemberRecordView />}
                {activeView === 'me' && <MeView />}
            </main>
        </>
    );
}

const renderShell = () => render(<NavigationProvider><Shell /></NavigationProvider>);
const here = () => window.location.pathname + window.location.search;
const view = () => screen.getByTestId('view').textContent;
const recordName = () => screen.getByRole('heading', { level: 2 }).textContent;
const selectedTab = () => screen.getByRole('tab', { selected: true }).querySelector('span')?.textContent;
const bell = (link: string) => fireEvent.click(screen.getByRole('button', { name: `bell ${link}` }));
const popTo = async (url: string) => {
    await act(async () => {
        window.history.replaceState({}, '', url);
        window.dispatchEvent(new PopStateEvent('popstate'));
    });
};
const refusedToast = () => expect(h.addToast).toHaveBeenCalledWith(LINK_REFUSED_MESSAGE, null, '', { variant: 'warning' });

let calls: string[] = [];

beforeEach(() => {
    calls = [];
    h.permissions = new Set(['user:toggle_duty', 'user:view:roster']);
    h.roleId = 2;
    h.features = {};
    h.addToast.mockReset();
    h.openEam.mockReset();
    window.history.replaceState({}, '', '/');
    vi.stubGlobal('fetch', vi.fn(recordFetch(RECORDS, calls)));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('the bell opens a Personnel notice on the member it names', () => {
    it("another member's link opens THEIR record behind the roster gate, and the address names them", async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell(`?view=member-record&member=${A}`);
        await waitFor(() => expect(recordName()).toBe('Ann Able'));
        expect(view()).toBe('member-record');
        expect(here()).toBe(`/?view=member-record&member=${A}`);
        expect(h.addToast).not.toHaveBeenCalled();
        // No detour through the request fetcher: the one read is the member's record.
        expect(calls.every((u) => u.includes('subset=personnel_record'))).toBe(true);
    });

    it('your own id opens your own surface on its Record tab, even when it was last left on Settings', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'avatar settings' }));
        await waitFor(() => expect(selectedTab()).toBe('Settings'));
        bell(`?view=member-record&member=${SELF}`);
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(view()).toBe('me');
        expect(selectedTab()).toBe('Overview');
        expect(here()).toBe('/?view=me');
    });

    it('without the roster gate a link to another member is refused: a toast, no navigation, nothing read', async () => {
        h.permissions = new Set();
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell(`?view=member-record&member=${A}`);
        refusedToast();
        expect(view()).toBe('dashboard');
        expect(calls.some((u) => u.includes(`id=${A}`))).toBe(false);
    });

    it('a Client is refused both: nobody else\'s record, and no record of their own (no me surface)', async () => {
        h.roleId = 1; // the org's Client ROLE ID
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell(`?view=member-record&member=${A}`);
        bell(`?view=member-record&member=${SELF}`);
        expect(h.addToast).toHaveBeenCalledTimes(2);
        refusedToast();
        expect(view()).toBe('dashboard');
        expect(calls).toEqual([]);
    });
});

describe('a bare `member-record` (no member named) is your own record, gated as `me`', () => {
    // Bulk and multi-recipient notices link the bare key. It names nobody, so it is the viewer's own
    // record; the roster's gate (user:view:roster | user:toggle_duty) must not refuse a member on a
    // custom role their OWN record, which `me` never gates for a member.
    it('the bell opens it on your own Record tab for a member WITHOUT the roster gate, with no refusal', async () => {
        h.permissions = new Set();
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        fireEvent.click(screen.getByRole('button', { name: 'avatar settings' }));
        await waitFor(() => expect(selectedTab()).toBe('Settings'));
        bell('member-record');
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(view()).toBe('me');
        expect(selectedTab()).toBe('Overview');
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'go dashboard' }));
        bell('?view=member-record');
        await waitFor(() => expect(view()).toBe('me'));
        expect(selectedTab()).toBe('Overview');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(calls.every((u) => u.includes(`id=${SELF}`))).toBe(true);
    });

    it('the address `?view=member-record` at boot opens your own Record for that member too', async () => {
        h.permissions = new Set();
        window.history.replaceState({}, '', '/?view=member-record');
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(view()).toBe('me');
        expect(here()).toBe('/?view=me');
    });

    it('a Client is still refused it (no me surface)', async () => {
        h.roleId = 1;
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell('member-record');
        refusedToast();
        expect(view()).toBe('dashboard');
        expect(calls).toEqual([]);
    });
});

describe('the me surface carries its tab in the address', () => {
    it('`?view=me&tab=profile` at boot opens the Profile tab and keeps the address', async () => {
        window.history.replaceState({}, '', '/?view=me&tab=profile');
        renderShell();
        await waitFor(() => expect(screen.getByTestId('profile-tab')).toBeInTheDocument());
        expect(view()).toBe('me');
        expect(selectedTab()).toBe('Profile');
        expect(here()).toBe('/?view=me&tab=profile');
    });

    it('an unknown tab is ignored: Record, and the address says so', async () => {
        for (const bad of ['bogus', 'Profile', 'profile%00', '']) {
            window.history.replaceState({}, '', `/?view=me&tab=${bad}`);
            renderShell();
            await waitFor(() => expect(recordName()).toBe('Pilot Five'));
            expect(selectedTab()).toBe('Overview');
            expect(here()).toBe('/?view=me');
            cleanup();
        }
    });

    it('Learning is named only behind the Academy gate: shut, it opens Record and the address says Record', async () => {
        window.history.replaceState({}, '', '/?view=me&tab=learning');
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        expect(here()).toBe('/?view=me');
        cleanup();

        h.permissions = new Set(['academy:view']);
        h.features = { academy: { enabled: true } };
        window.history.replaceState({}, '', '/?view=me&tab=learning');
        renderShell();
        await waitFor(() => expect(screen.getByTestId('learning-tab')).toBeInTheDocument());
        expect(selectedTab()).toBe('Learning');
        expect(here()).toBe('/?view=me&tab=learning');
    });

    it('a tab moved to is a navigation (one entry), and Back applies the tab through the gate', async () => {
        window.history.replaceState({}, '', '/?view=me');
        renderShell();
        await waitFor(() => expect(recordName()).toBe('Pilot Five'));
        const before = window.history.length;
        fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
        await waitFor(() => expect(here()).toBe('/?view=me&tab=settings'));
        expect(window.history.length).toBe(before + 1);

        await popTo('/?view=me');
        await waitFor(() => expect(selectedTab()).toBe('Overview'));
        expect(here()).toBe('/?view=me');
        await popTo('/?view=me&tab=profile');
        await waitFor(() => expect(selectedTab()).toBe('Profile'));
        expect(here()).toBe('/?view=me&tab=profile');
        expect(window.history.length).toBe(before + 1);
    });

    it('a Client never lands on `me`, whatever the tab', async () => {
        h.roleId = 1;
        window.history.replaceState({}, '', '/?view=me&tab=profile');
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(screen.queryByTestId('profile-tab')).toBeNull();
        expect(calls).toEqual([]);
    });

    it('the bell opens `me` on the tab its link names, and a bare `me` on Record', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell('?view=me&tab=settings');
        await waitFor(() => expect(screen.getByTestId('settings-tab')).toBeInTheDocument());
        expect(here()).toBe('/?view=me&tab=settings');
        bell('me');
        await waitFor(() => expect(selectedTab()).toBe('Overview'));
        expect(here()).toBe('/?view=me');
    });
});

describe("the records notice's link lands on the profile it is about", () => {
    it('RECORDS_LINK is a valid spine link and a valid frozen notice row', () => {
        expect(RECORDS_LINK_LABEL).toBe('Have a look →');
        expect(isNotificationLink(RECORDS_LINK)).toBe(true);
        expect(releaseNoticeDraftProblems({
            module: 'personnel', key: 'records_and_profiles', priority: 30, audiencePermission: null,
            title: RECORDS_TITLE, body: RECORDS_BODY, link: RECORDS_LINK, linkLabel: RECORDS_LINK_LABEL,
        })).toEqual([]);
        expect(parseAddress(RECORDS_LINK)).toEqual({ view: 'me', tab: 'profile' });
        expect(formatAddress('/', parseAddress(RECORDS_LINK))).toBe(`/${RECORDS_LINK}`);
    });

    it('opened from the bell, it lands on the Profile tab', async () => {
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell(RECORDS_LINK);
        await waitFor(() => expect(screen.getByTestId('profile-tab')).toBeInTheDocument());
        expect(selectedTab()).toBe('Profile');
        expect(here()).toBe('/?view=me&tab=profile');
    });

    it('the tab param belongs to `me` alone: never read or written for another view', () => {
        expect(parseAddress('?view=roster&tab=profile')).toEqual({ view: 'roster' });
        expect(formatAddress('/', { view: 'roster', tab: 'profile' })).toBe('/?view=roster');
        expect(formatAddress('/', { view: 'me', tab: 'record' })).toBe('/?view=me');
    });
});

// =============================================================================
// An emergency message's bell row (`?eam=<id>`, lib/eam.ts eamAddress) opens through the ONE EAM
// resolver, exactly as a followed link does at boot. Before integration the bell sent every address
// entity it did not know to the REQUEST fetcher, so an EAM row landed on Service requests and said
// "That can't be opened from here."
// =============================================================================
describe('the bell opens an emergency message through the EAM resolver', () => {
    it("an EAM row goes to the resolver with the bell's own gate: no request read, no detour to Requests, no refusal", async () => {
        h.openEam.mockResolvedValue('card');
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell(eamAddress(EAM));
        await waitFor(() => expect(h.openEam).toHaveBeenCalledTimes(1));
        const [id, gate] = h.openEam.mock.calls[0] as [string, { isClient: boolean; hasPermission: (p: string) => boolean }];
        expect(id).toBe(EAM);
        expect(gate.isClient).toBe(false);
        expect(gate.hasPermission('user:view:roster')).toBe(true);
        expect(gate.hasPermission('admin:broadcast:eam')).toBe(false);
        expect(view()).toBe('dashboard');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
    });

    it("a sender's row lands on OPERATE › Broadcasts on that message, and the address bar names it", async () => {
        h.permissions = new Set(['user:toggle_duty', 'user:view:roster', 'admin:broadcast:eam']);
        h.openEam.mockResolvedValue('broadcasts');
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell(eamAddress(EAM));
        await waitFor(() => expect(view()).toBe('broadcasts'));
        expect(h.openEam.mock.calls[0][0]).toBe(EAM);
        await waitFor(() => expect(here()).toBe(`/?view=broadcasts&eam=${EAM}`));
        expect(h.addToast).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
    });

    it("a Client's row reaches the resolver marked as a Client (it refuses before anything is read), and nothing else runs", async () => {
        h.roleId = 1; // the org's Client ROLE ID
        h.openEam.mockResolvedValue('refused');
        renderShell();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        bell(eamAddress(EAM));
        await waitFor(() => expect(h.openEam).toHaveBeenCalledTimes(1));
        expect((h.openEam.mock.calls[0][1] as { isClient: boolean }).isClient).toBe(true);
        expect(view()).toBe('dashboard');
        expect(calls).toEqual([]);
    });
});
