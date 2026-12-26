import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';

// =============================================================================
// The member's own surface
// =============================================================================
// It is your record with ONE tab bar, Overview · Service · Awards · Profile, then Learning and Settings after a
// hairline. Pinned as renders under the REAL NavigationProvider (the tab lives in navigation state, so the avatar's
// "Settings" row can open it).
//   - the tabs, in order; Learning only behind the Academy's own gate (module on, not a Client,
//     academy:view), absent otherwise, never greyed;
//   - openMe(tab) lands on that tab; arrow keys move between tabs (TabStrip's roving focus);
//   - the record is read ONCE for every tab (the header shows it); Settings and Learning never wait for it and
//     open even when it cannot be read; the Profile tab gets the record's own profile block, and its save re-reads;
//   - the self caption sits in the hero on the record's tabs, never over Settings or Learning.

const SELF = 5;
const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    features: {} as Record<string, unknown>,
    allUsers: [{ id: 5, name: 'Pilot Five' }],
    lastProfile: null as unknown,
    saved: null as null | (() => void),
    sync: vi.fn(async (): Promise<unknown> => ({ success: true })),
    addToast: vi.fn(),
    roleId: 2,
    confirm: vi.fn(async () => true),
    units: [] as Array<{ id: number; name: string }>,
    govOn: false,
    hrTransfers: [] as Array<Record<string, unknown>>,
    hrRead: { answered: true, applicants: true, interviews: true, transfers: true, failed: false } as { answered: boolean; applicants: boolean; interviews: boolean; transfers: boolean; failed: boolean },
    refreshHR: vi.fn(async () => undefined),
}));
// The ONE Discord pull (settings/useDiscordRoleSync) reads the session's action.
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ syncCurrentUserRoles: h.sync }) }));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: h.roleId, permissions: [] }, hasPermission: (p: string) => h.permissions.has(p), syncCurrentUserRoles: vi.fn() }),
    // The record's Dispute says its window's end as a date.
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' }, date: (iso?: string | null) => String(iso ?? '').slice(0, 10) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1, features: h.features } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.govOn } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: h.allUsers, dutyMode: 'off', shiftFor: () => null, units: h.units, securityClearances: [] }) }));
// The record holds the casework re-reads live while it can draw the transfer under review.
const watch = vi.hoisted(() => ({ held: [] as boolean[] }));
vi.mock('../contexts/DataCoreContext', async (orig) => ({ ...(await orig()) as object, usePeopleOpsOpen: (held = true) => { watch.held.push(held); } }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrTransfers: h.hrTransfers, hrRead: h.hrRead, refreshHR: h.refreshHR }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn(), openTransferModal: vi.fn(), openRequestClearanceModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));
vi.mock('../components/views/personnel/profile/ProfileTab', () => ({
    default: ({ userId, isSelf, profile, onSaved }: { userId: number; isSelf: boolean; profile: unknown; onSaved: () => void }) => {
        h.lastProfile = profile;
        h.saved = onSaved;
        return <div data-testid="profile-tab">{`${userId}:${isSelf ? 'self' : 'other'}`}</div>;
    },
}));
vi.mock('../components/views/personnel/SettingsTab', () => ({ default: ({ standalone }: { standalone?: boolean }) => <div data-testid="settings-tab">{standalone ? 'standalone' : 'tab'}</div> }));
vi.mock('../components/views/academy/transcript/MeLearning', () => ({ default: () => <div data-testid="learning-tab" /> }));
// Tab switches run through the app's View Transition helper (spied; it still runs the update at once).
const vt = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../lib/motion', async (orig) => ({ ...(await orig()) as object, withViewTransition: (u: () => void) => { vt.calls += 1; u(); } }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const MeView = (await import('../components/views/personnel/record/MeView')).default;
const { takeHandedRead } = await import('../components/views/operations/addressRead');

function Harness() {
    const { openMe, activeView, selectedRequest, selectedOperation } = useNavigation();
    return (
        <>
            <button type="button" onClick={() => openMe('settings')}>avatar settings</button>
            <button type="button" onClick={() => openMe('profile')}>edit profile</button>
            <span data-testid="view">{`${activeView}|${selectedRequest?.id ?? ''}|${selectedOperation?.id ?? ''}`}</span>
            <MeView />
        </>
    );
}

/** The avatar's Settings row from anywhere: the surface mounts on Settings. */
function SettingsFirst() {
    const { openMe } = useNavigation();
    const [on, setOn] = React.useState(false);
    return (
        <>
            <button type="button" onClick={() => { openMe('settings'); setOn(true); }}>avatar settings</button>
            {on && <MeView />}
        </>
    );
}

let calls: string[] = [];
const PROFILE = { callsign: 'Ghost', introShown: false, weekShown: false, tzShown: false, hasTimezone: true, raw: { intro: null, weekDays: null, weekNote: null } };

beforeEach(() => {
    calls = [];
    h.permissions = new Set();
    h.features = {};
    h.lastProfile = null;
    h.saved = null;
    h.sync.mockReset();
    h.sync.mockImplementation(async () => ({ success: true }));
    h.addToast.mockReset();
    h.roleId = 2;
    h.units = [];
    h.govOn = false;
    h.hrTransfers = [];
    h.hrRead = { answered: true, applicants: true, interviews: true, transfers: true, failed: false };
    h.refreshHR.mockClear();
    h.confirm.mockClear();
    watch.held = [];
    vi.stubGlobal('fetch', vi.fn(recordFetch({ [SELF]: recordFor(SELF, 'Pilot Five', { isSelf: true, profile: PROFILE }) }, calls)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Each tab's word (a count beside it is the badge's). */
const tabs = () => screen.getAllByRole('tab').map((t) => t.querySelector('span')?.textContent);

describe('the me surface', () => {
    it('Overview · Service · Awards · Profile · Settings for a member without the Academy; Overview first, with the self caption', async () => {
        render(<NavigationProvider><Harness /></NavigationProvider>);
        // People Ops is on here (no switch stored), so your Requests sit after Awards.
        expect(tabs()).toEqual(['Overview', 'Service', 'Awards', 'Requests', 'Profile', 'Settings']);
        expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByRole('tablist', { name: 'My record' })).toBeInTheDocument();
        expect(await screen.findByRole('heading', { level: 2, name: 'Pilot Five' })).toBeInTheDocument();
        // A record page, its one h1 the kit PageBar's: Personnel › My record.
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        const title = screen.getByRole('heading', { level: 1, name: 'My record' });
        expect(title.closest('[data-page-bar]')).not.toBeNull();
        expect(within(title.closest('[data-page-bar]') as HTMLElement).getByText('Personnel')).toBeInTheDocument();
        // The caption sits inside the record's hero, not on a strip between the tabs and it.
        expect(screen.getByText('Members see this page too.').closest('[data-record-header]')).not.toBeNull();
    });

    it('Learning appears only behind the Academy gate (module on, academy:view)', () => {
        h.permissions = new Set(['academy:view']);
        render(<NavigationProvider><Harness /></NavigationProvider>);
        // People Ops is on here (no switch stored), so your Requests sit after Awards.
        expect(tabs()).toEqual(['Overview', 'Service', 'Awards', 'Requests', 'Profile', 'Settings']);
        // Settings is set apart from the record by one hairline.
        expect(screen.getByRole('tab', { name: 'Settings' }).previousElementSibling).toHaveAttribute('data-tab-divider');
        cleanup();
        h.features = { academy: { enabled: true } };
        render(<NavigationProvider><Harness /></NavigationProvider>);
        expect(tabs()).toEqual(['Overview', 'Service', 'Awards', 'Requests', 'Profile', 'Learning', 'Settings']);
        expect(document.querySelectorAll('[data-tab-divider]')).toHaveLength(1);
        expect(screen.getByRole('tab', { name: 'Learning' }).previousElementSibling).toHaveAttribute('data-tab-divider');
        fireEvent.click(screen.getByRole('tab', { name: 'Learning' }));
        expect(screen.getByTestId('learning-tab')).toBeInTheDocument();
    });

    it('openMe("settings") (the avatar row) lands on Settings at once; the record is read once, for the header, and no caption sits over Settings', async () => {
        render(<NavigationProvider><SettingsFirst /></NavigationProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'avatar settings' }));
        expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
        // Drawn before the record answers: Settings waits for nothing.
        expect(screen.getByTestId('settings-tab')).toHaveTextContent('tab');
        expect(await screen.findByRole('heading', { level: 2, name: 'Pilot Five' })).toBeInTheDocument();
        expect(screen.queryByText('Members see this page too.')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
        expect(screen.getByText('Members see this page too.')).toBeInTheDocument();
        expect(calls.filter((u) => u.includes('personnel_record'))).toHaveLength(1);
    });

    it('a record that cannot be read still leaves Settings and Learning open (they need nothing from it)', async () => {
        h.features = { academy: { enabled: true } };
        h.permissions = new Set(['academy:view']);
        vi.stubGlobal('fetch', vi.fn(async (u: string) => { calls.push(String(u)); return new Response('{}', { status: 500 }); }));
        render(<NavigationProvider><SettingsFirst /></NavigationProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'avatar settings' }));
        expect(await screen.findByText("Couldn't read this record.")).toBeInTheDocument();
        expect(screen.getByTestId('settings-tab')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: 'Learning' }));
        expect(screen.getByTestId('learning-tab')).toBeInTheDocument();
        // The record's own tabs draw nothing but the failure line above them.
        fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
        expect(screen.queryByRole('tabpanel')).toBeNull();
    });

    it('arrow keys move between the tabs', () => {
        render(<NavigationProvider><Harness /></NavigationProvider>);
        fireEvent.keyDown(screen.getByRole('tab', { name: 'Overview' }), { key: 'ArrowRight' });
        expect(screen.getByRole('tab', { name: /^Service/ })).toHaveAttribute('aria-selected', 'true');
        fireEvent.keyDown(screen.getByRole('tab', { name: /^Service/ }), { key: 'End' });
        expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
        fireEvent.keyDown(screen.getByRole('tab', { name: 'Settings' }), { key: 'ArrowLeft' });
        expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true');
        // One Tab stop: only the selected tab is in the tab order.
        expect(screen.getAllByRole('tab').filter((t) => t.tabIndex === 0)).toHaveLength(1);
    });

    it('Profile gets the record\'s own profile block, and a save re-reads the record', async () => {
        render(<NavigationProvider><Harness /></NavigationProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'edit profile' }));
        expect(await screen.findByTestId('profile-tab')).toHaveTextContent(`${SELF}:self`);
        expect(h.lastProfile).toEqual(PROFILE);
        const reads = calls.length;
        await act(async () => { h.saved?.(); });
        await waitFor(() => expect(calls.length).toBe(reads + 1));
    });

    it('your acts sit in your record\'s header, never a rail: HR\'s only behind the HR gate; Edit profile and the Discord pull always', async () => {
        const header = () => document.querySelector('[data-record-header]') as HTMLElement;
        const menuItems = async () => {
            fireEvent.click(within(header()).getByRole('button', { name: 'More' }));
            const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
            fireEvent.click(within(header()).getByRole('button', { name: 'More' }));
            return items;
        };
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        // Your own record has no rail (it was a 300px column of two short cards beside a long record).
        expect(screen.queryByRole('complementary', { name: 'Actions' })).toBeNull();
        expect(document.querySelector('[data-manage]')).toBeNull();
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(within(header()).getByRole('button', { name: 'Edit profile' })).toBeInTheDocument();
        expect(await menuItems()).toEqual(['Pull my roles from Discord']);
        // People Ops shut for this member, so the record holds no casework re-reads.
        expect(watch.held.length).toBeGreaterThan(0);
        expect(watch.held.every((held) => !held)).toBe(true);
        expect(screen.queryByRole('button', { name: 'Request a transfer' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Request clearance' })).toBeNull();
        cleanup();
        h.permissions = new Set(['hr:view']);
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        // w6: the two requests are More's first items, never header buttons.
        expect(within(header()).queryByRole('button', { name: 'Request a transfer' })).toBeNull();
        expect(within(header()).queryByRole('button', { name: 'Request clearance' })).toBeNull();
        expect(await menuItems()).toEqual(['Request a transfer', 'Request clearance', 'Openings', 'Pull my roles from Discord']);
        // It can draw the transfer under review, so it holds them.
        expect(watch.held.at(-1)).toBe(true);
        // Edit profile moves to the Profile tab of the same surface.
        fireEvent.click(screen.getByRole('button', { name: 'Edit profile' }));
        expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true');
    });

    it('Record and Profile share ONE read', async () => {
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        fireEvent.click(screen.getByRole('tab', { name: 'Profile' }));
        await screen.findByTestId('profile-tab');
        fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        fireEvent.click(screen.getByRole('tab', { name: /^Service/ }));
        fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
        expect(calls.filter((u) => u.includes('personnel_record'))).toHaveLength(1);
    });
});

// =============================================================================
// Your record's Discord pull (SelfActions' More) is the ONE pull (settings/useDiscordRoleSync)
// =============================================================================
// SelfRail ran its own copy and toasted a green "Synced from Discord" when the server answered
// "User not in Discord server": nothing synced, and the app said it did.
describe('the self rail pulls roles through the shared hook', () => {
    const pull = async () => {
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        fireEvent.click(screen.getByRole('button', { name: 'More' }));
        await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: 'Pull my roles from Discord' })); });
    };
    const reopen = async () => { fireEvent.click(screen.getByRole('button', { name: 'More' })); await screen.findByRole('menu'); };
    const successToasts = () => h.addToast.mock.calls.filter((c) => (c[3] as { variant?: string } | undefined)?.variant === 'success');

    it('not in the server: says so, and never claims a sync', async () => {
        h.sync.mockImplementation(async () => 'User not in Discord server');
        await pull();
        expect(await screen.findByTestId('role-sync-note')).toHaveTextContent('You’re not in the org’s Discord server.');
        expect(successToasts()).toEqual([]);
    });

    it('at the member cap: says the role did not change, no success toast', async () => {
        h.sync.mockImplementation(async () => 'SYNC_CAP_EXCEEDED');
        await pull();
        expect(await screen.findByTestId('role-sync-note')).toHaveTextContent('The org is at its member limit, so your role didn’t change.');
        expect(successToasts()).toEqual([]);
    });

    it('a pull that ran: the success toast, and the cooldown clock with the button held', async () => {
        await pull();
        await waitFor(() => expect(successToasts()).toHaveLength(1));
        await reopen();
        // Waiting out the hour, the pull is not offered (hidden, never greyed); the line says when.
        expect(screen.getByText(/You can pull again in/)).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'Pull my roles from Discord' })).toBeNull();
        expect(screen.queryByTestId('role-sync-note')).toBeNull();
    });

    // Fold 2: the pull writes rank and role and emits no user_update, so the rail tells the record. At
    // the member cap the rank, name and picture still change; not in the server, nothing did.
    const recordReads = () => calls.filter((u) => u.includes('personnel_record')).length;

    it('a pull that wrote reads the record again', async () => {
        await pull();
        await waitFor(() => expect(recordReads()).toBe(2));
    });

    it('a pull at the member cap reads the record again too (the rank still moved)', async () => {
        h.sync.mockImplementation(async () => 'SYNC_CAP_EXCEEDED');
        await pull();
        await waitFor(() => expect(recordReads()).toBe(2));
    });

    it('a pull that changed nothing (not in the server) reads nothing more', async () => {
        h.sync.mockImplementation(async () => 'User not in Discord server');
        await pull();
        await screen.findByTestId('role-sync-note');
        await act(async () => { await Promise.resolve(); });
        expect(recordReads()).toBe(1);
    });

    it('a pull the server turned away (on cooldown) reads nothing more', async () => {
        h.sync.mockImplementation(async () => 'SYNC_COOLDOWN:12');
        await pull();
        await act(async () => { await Promise.resolve(); });
        await reopen();
        await screen.findByText(/You can pull again in/);
        await act(async () => { await Promise.resolve(); });
        expect(recordReads()).toBe(1);
    });
});

// =============================================================================
// Your own history opens the operation or request it lists
// =============================================================================
// The HR self tabs it replaced opened each row; the history drew them as plain text. A row opens
// through the gated openers (a request through its address → the gated by-id read; an operation
// through the read its record opens on, `operation:get_details`, handed over → the operation view), and only
// where the viewer may open that view.
describe('own history rows open what they list', () => {
    const OP = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
    const REQ = 'SR-ABC123';
    const withRows = () => recordFor(SELF, 'Pilot Five', {
        isSelf: true,
        counts: { requests: { state: 'ok', data: 1 }, operations: { state: 'ok', data: 1 }, certifications: 0, commendations: 0 },
        requests: { state: 'ok', data: [{ id: REQ, serviceType: 'Medical rescue', status: 'Success' as never, at: '2026-05-01T00:00:00Z' }] },
        operations: { state: 'ok', data: [{ id: OP, name: 'Operation Lantern', status: 'Concluded' as never, at: '2026-04-01T00:00:00Z', role: 'Pilot' }] },
        certifications: [], commendations: [],
    });
    const serveRows = (opts: { opVisible?: boolean } = {}) => {
        const records = recordFetch({ [SELF]: withRows() }, calls);
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (url.includes('subset=request_detail')) { calls.push(url); return new Response(JSON.stringify({ id: REQ, serviceType: 'Medical rescue' }), { status: 200 }); }
            if (url.includes('subset=operation_detail')) { calls.push(url); return new Response(JSON.stringify(opts.opVisible === false ? null : { id: OP, name: 'Operation Lantern' }), { status: 200 }); }
            const action = url.endsWith('/services') ? (JSON.parse(String(init?.body ?? '{}')) as { action?: string }).action : undefined;
            const JSON_TYPE = { 'Content-Type': 'application/json' };
            if (action === 'operation:get_details') {
                calls.push(`${url}#${action}`);
                // The ONE 404 in the guard's words for an operation the viewer may not see.
                return opts.opVisible === false
                    ? new Response(JSON.stringify({ message: 'Operation not found or access denied.', code: 'OP_NOT_FOUND' }), { status: 404, headers: JSON_TYPE })
                    : new Response(JSON.stringify({ data: { id: OP, name: 'Operation Lantern' } }), { status: 200, headers: JSON_TYPE });
            }
            return records(input);
        }));
    };
    // Overview's Latest service draws the same rows with the same openers (the Service tab's history is pinned below).
    const history = () => document.querySelector('[data-record-section="record-latest"]') as HTMLElement;

    it('a request row opens that request through its gated read', async () => {
        serveRows();
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        fireEvent.click(within(history()).getByRole('button', { name: /^Medical rescue,/ }));
        await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent(`request-detail|${REQ}|`));
        expect(calls.some((u) => u.includes(`subset=request_detail&id=${REQ}`))).toBe(true);
    });

    it('the Service tab’s history opens the same rows', async () => {
        serveRows();
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        fireEvent.click(screen.getByRole('tab', { name: /^Service/ }));
        const hist = document.querySelector('[data-record-section="record-history"]') as HTMLElement;
        fireEvent.click(within(hist).getByRole('button', { name: /^Medical rescue,/ }));
        await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent(`request-detail|${REQ}|`));
    });

    it('an operation row opens that operation on ONE read, the one its record opens on, only for a viewer who may open operations', async () => {
        h.permissions = new Set(['operations:view']);
        serveRows();
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        fireEvent.click(within(history()).getByRole('button', { name: /^Operation Lantern,/ }));
        await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent(`operation-detail||${OP}`));
        expect(calls.filter((u) => u.endsWith('#operation:get_details'))).toHaveLength(1);
        expect(calls.some((u) => u.includes('subset=operation_detail'))).toBe(false);
        takeHandedRead(OP);
        cleanup();
        // Without operations:view the operation is plain text: no control that does nothing.
        h.permissions = new Set();
        serveRows();
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        expect(within(history()).getByText('Operation Lantern')).toBeInTheDocument();
        expect(within(history()).queryByRole('button', { name: /^Operation Lantern,/ })).toBeNull();
    });

    it('an operation the server will not hand back is refused with a notice, and the record stays', async () => {
        h.permissions = new Set(['operations:view']);
        serveRows({ opVisible: false });
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        fireEvent.click(within(history()).getByRole('button', { name: /^Operation Lantern,/ }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith(expect.stringMatching(/can't be opened/), null, '', { variant: 'warning' }));
        // Nothing navigated and nothing was selected (the harness mounts MeView on the default view).
        expect(screen.getByTestId('view').textContent).toBe('dashboard||');
    });
});

// =============================================================================
// The personnel record shows the person's service only; My record's tabs move like the record.
// =============================================================================
describe('Money and kit off the personnel record', () => {
    it('My record has no Money or Q-Record section and reads no money or kit, with Finances and Quartermaster on', async () => {
        h.features = { finances: { enabled: true }, quartermaster: { enabled: true }, logistics: { enabled: true } };
        h.permissions = new Set(['finance:view', 'finance:deposit', 'finance:withdraw_request', 'qm:view', 'qm:request']);
        render(<NavigationProvider><Harness /></NavigationProvider>);
        expect(await screen.findByRole('heading', { level: 2, name: 'Pilot Five' })).toBeInTheDocument();
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(document.getElementById('record-money')).toBeNull();
        expect(document.getElementById('record-q-record')).toBeNull();
        expect(screen.queryByText(/Record a deposit|Request a withdrawal|Q-Record/)).toBeNull();
        expect(calls.filter((u) => /finance_|qm_/.test(u))).toEqual([]);
    });
    it('a rule that fails if undone: the me surface and another member\'s record mount nothing from Finances or the Quartermaster', async () => {
        const { readFileSync } = await import('node:fs');
        for (const f of ['MeView.tsx', 'MemberRecordView.tsx']) {
            const src = readFileSync(`components/views/personnel/record/${f}`, 'utf8');
            expect(src, f).not.toMatch(/from '[^']*\/(finances|quartermaster)\//);
            expect(src, f).not.toMatch(/extraSections=/);
        }
    });
});

describe('motion on My record\'s tabs', () => {
    it('a tab change runs inside the View Transition and the new tab mounts fresh, so its entrance plays', () => {
        h.features = { academy: { enabled: true } };
        h.permissions = new Set(['academy:view']);
        render(<NavigationProvider><Harness /></NavigationProvider>);
        const before = vt.calls;
        const panel = screen.getByRole('tabpanel');
        fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
        expect(vt.calls).toBe(before + 1);
        const settings = screen.getByRole('tabpanel');
        expect(settings).not.toBe(panel);
        expect(settings).toHaveAttribute('data-record-panel', 'settings');
        fireEvent.click(screen.getByRole('tab', { name: 'Learning' }));
        expect(vt.calls).toBe(before + 2);
        // Learning's blocks rise in turn (the record's stagger, one wrapper down).
        expect(screen.getByTestId('learning-tab').parentElement).toHaveClass('sf-stagger-2');
    });
    it('Profile and Settings rise in turn like the record, and the stagger folds under both reduce settings', async () => {
        const { readFileSync } = await import('node:fs');
        expect(readFileSync('components/views/personnel/profile/ProfileTab.tsx', 'utf8')).toMatch(/className="sf-stagger [^"]*" data-testid="profile-tab"/);
        expect(readFileSync('components/views/personnel/SettingsTab.tsx', 'utf8')).toMatch(/className=(?:"|{`)sf-stagger-2 /);
        const css = readFileSync('styles/surfaces.css', 'utf8').replace(/\r\n/g, '\n');
        expect(css).toMatch(/\.sf-stagger > \*,\n\.sf-stagger-2 > \* > \* \{\n {2}animation: var\(--animate-rise\);/);
        // Both reduce rules zero every animation and its delay (the device setting and data-motion="reduce").
        const index = readFileSync('index.css', 'utf8').replace(/\r\n/g, '\n');
        expect(index).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\n {2}\*,[\s\S]*?animation-delay: 0s !important;/);
        expect(index).toMatch(/:root\[data-motion='reduce'\] \*,[\s\S]*?animation-delay: 0s !important;/);
    });
    it('A risen block keeps no transform (no stacking context over the next card)', async () => {
        const { readFileSync } = await import('node:fs');
        const css = readFileSync('styles/surfaces.css', 'utf8').replace(/\r\n/g, '\n');
        expect(css).toMatch(/@keyframes sf-rise \{\n {4}from \{ opacity: 0; transform: translateY\(10px\); \}[\s\S]*?to \{ opacity: 1; transform: none; \}/);
    });

    it('The header rises once, on mount (the same element across tabs); each tab’s cards rise in turn from 0', async () => {
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        const header = document.querySelector('[data-record-header]') as HTMLElement;
        expect(header).toHaveClass('animate-rise');
        const overview = screen.getByRole('tabpanel');
        const firstCell = overview.querySelector('[data-band-cell]') as HTMLElement;
        expect(firstCell).toHaveClass('animate-rise');
        expect(firstCell.style.animationDelay).toBe('0ms');
        fireEvent.click(screen.getByRole('tab', { name: /^Awards/ }));
        // The header is not drawn again (no second entrance); the panel is new, its first card first.
        expect(document.querySelector('[data-record-header]')).toBe(header);
        const awards = screen.getByRole('tabpanel');
        expect(awards).not.toBe(overview);
        const first = awards.querySelector('[data-record-section]') as HTMLElement;
        expect(first).toHaveAttribute('data-record-section', 'record-commendations');
        expect(first.style.animationDelay).toBe('0ms');
        expect((awards.querySelector('[data-record-section="record-certifications"]') as HTMLElement).style.animationDelay).toBe('55ms');
    });
});

// away, said from your own record: the More menu offers it only once the record says whether a spell is open (`away`: null
// for none; absent while unreadable, as the fixture above is, where it is not offered); a spell still ahead is stated under
// the acts; a running one is the header's away line, the words every reader sees.
describe('away, from your own record', () => {
    const DAY = 86_400_000;
    const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
    const header = () => document.querySelector('[data-record-header]') as HTMLElement;
    const menuItems = async () => {
        fireEvent.click(within(header()).getByRole('button', { name: 'More' }));
        const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
        fireEvent.click(within(header()).getByRole('button', { name: 'More' }));
        return items;
    };
    const mount = async (over: Parameters<typeof recordFor>[2], awayUntil?: string) => {
        const rec = recordFor(SELF, 'Pilot Five', { isSelf: true, profile: PROFILE, ...over });
        if (awayUntil) rec.subject.awayUntil = awayUntil;
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [SELF]: rec }, calls)));
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
    };

    it('no spell: Set away is offered', async () => {
        await mount({ away: null });
        expect(await menuItems()).toContain('Set away');
        expect(screen.queryByTestId('away-ahead')).toBeNull();
    });

    it('a spell ahead: Change away, and the line that says when it runs', async () => {
        await mount({ away: { startsOn: day(5), endsOn: day(9) } });
        expect(await menuItems()).toContain('Change away');
        const line = screen.getByTestId('away-ahead');
        expect(line).toHaveTextContent(/^Away from .+ until .+Scheduled$/);
        expect(within(header()).queryByTestId('record-away')).toBeNull();
    });

    it('a running spell is the header\'s away line', async () => {
        await mount({ away: { startsOn: day(-1), endsOn: day(2) } }, day(2));
        expect(within(header()).getByTestId('record-away')).toHaveTextContent(/^Away\s*until \d{1,2} [A-Z][a-z]{2}( \d{4})?$/);
        expect(screen.queryByTestId('away-ahead')).toBeNull();
    });
});

// =============================================================================
// Your Requests (HR Redesign 1c): a tab of the record, drawn only while People Ops is on, never for a Client
// =============================================================================
describe('the Requests tab', () => {
    const TRANSFER = '22222222-2222-4222-8222-222222222222';
    const APPLICATION = '33333333-3333-4333-8333-333333333333';
    const CLEARANCE = '44444444-4444-4444-8444-444444444444';
    const OPEN_APP = '55555555-5555-4555-8555-555555555555';
    const MINE = {
        peopleMyRequests: {
            open: [
                { id: TRANSFER, kind: 'transfer', ladderStage: 'losing_unit', stageId: null, outcome: null, outcomeShown: null, holderId: null, reapplyAfter: null, createdAt: '2026-09-12T00:00:00Z', decidedAt: null, title: '2nd Flight → 3rd Flight', interviewAt: null },
                { id: CLEARANCE, kind: 'vetting', ladderStage: 'panel', stageId: null, outcome: null, outcomeShown: null, holderId: null, reapplyAfter: null, createdAt: '2026-09-04T00:00:00Z', decidedAt: null, title: 'L4 Secret', interviewAt: null },
                { id: OPEN_APP, kind: 'application', ladderStage: null, stageId: 's1', outcome: null, outcomeShown: null, holderId: null, reapplyAfter: null, createdAt: '2026-08-28T00:00:00Z', decidedAt: null, title: 'Flight Instructor · Training Wing', interviewAt: '2026-10-18T20:30:00Z' },
            ],
            openMeta: { cap: 100, returned: 2, saturated: false, oldestIncludedAt: null },
            closed: [
                { id: APPLICATION, kind: 'application', ladderStage: null, stageId: 's2', outcome: 'declined', outcomeShown: 'Not this time.', holderId: null, reapplyAfter: '2099-10-16T00:00:00Z', createdAt: '2026-08-01T00:00:00Z', decidedAt: '2026-08-20T00:00:00Z' },
            ],
            closedMeta: { cap: 100, returned: 1, saturated: false, oldestIncludedAt: null },
            stages: [{ id: 's1', name: 'Review', stageType: 'review', position: 0, dueDays: null }, { id: 's2', name: 'Decision', stageType: 'decision', position: 1, dueDays: null }],
        },
    };
    const withRequests = (status = 200) => {
        const records = recordFetch({ [SELF]: recordFor(SELF, 'Pilot Five', { isSelf: true, profile: PROFILE }) }, calls);
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('subset=people_my_requests') || url.includes('/services')) calls.push(url);
            if (url.includes('subset=people_my_requests')) return new Response(JSON.stringify(status === 200 ? MINE : { message: 'no' }), { status, headers: { 'Content-Type': 'application/json' } });
            if (url.includes('/services')) return new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            return records(input);
        }));
    };
    const tabWords = () => screen.getAllByRole('tab').map((t) => t.querySelector('span')?.textContent);

    it('The header\'s Request clearance and Request a transfer open Requests with that sheet docked (no v15 modal)', async () => {
        h.features = { hr: { enabled: true } };
        h.permissions = new Set(['hr:view']);
        withRequests();
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        const header = () => document.querySelector('[data-record-header]') as HTMLElement;
        fireEvent.click(within(header()).getByRole('button', { name: 'More' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Request clearance' }));
        expect(screen.getByRole('tab', { name: 'Requests' })).toHaveAttribute('aria-selected', 'true');
        expect(await screen.findByTestId('request-sheet')).toHaveAttribute('data-request-sheet', 'clearance');
        expect(screen.queryByRole('dialog')).toBeNull();
        // The hand-off is taken once: back on the record a second ask still lands, on its own kind.
        fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
        fireEvent.click(await within(await waitFor(() => header())).findByRole('button', { name: 'More' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Request a transfer' }));
        await waitFor(() => expect(screen.getByTestId('request-sheet')).toHaveAttribute('data-request-sheet', 'transfer'));
    });

    // A failed read's Try again keeps its line and spinner in place (HRContext clears `failed` at once), then moves focus to
    // the result.
    it('Try again after a failed transfers read: the spinner in place, focus kept, then on Request a transfer once they come', async () => {
        h.features = { hr: { enabled: true } };
        h.permissions = new Set(['hr:view']);
        withRequests();
        h.hrRead = { answered: false, applicants: false, interviews: false, transfers: false, failed: true };
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        const again = within(screen.getByTestId('self-transfers-unread')).getByRole('button', { name: 'Try again' });
        again.focus();
        let land: () => void = () => undefined;
        h.refreshHR.mockImplementationOnce(() => {
            h.hrRead = { answered: false, applicants: false, interviews: false, transfers: false, failed: false };
            return new Promise<undefined>((r) => { land = () => r(undefined); });
        });
        await act(async () => { fireEvent.click(again); });
        expect(screen.getByTestId('self-transfers-unread')).toBeInTheDocument();
        expect(again.getAttribute('aria-busy')).toBe('true');
        expect(document.activeElement).toBe(again);
        h.hrRead = { answered: true, applicants: true, interviews: true, transfers: true, failed: false };
        await act(async () => { land(); });
        const header = document.querySelector('[data-record-header]') as HTMLElement;
        // w6: Request a transfer is in More, so focus lands on More.
        await waitFor(() => expect(document.activeElement).toBe(within(header).getByRole('button', { name: 'More' })));
        expect(screen.queryByTestId('self-transfers-unread')).toBeNull();
    });

    it('Request a transfer and the pending line wait on the transfers; a read without them says so with Try again', async () => {
        h.features = { hr: { enabled: true } };
        h.permissions = new Set(['hr:view']);
        withRequests();
        const header = () => document.querySelector('[data-record-header]') as HTMLElement;
        // w6: the requests are More's items; whether one is offered is read by opening More.
        const inMore = async (name: string) => {
            fireEvent.click(within(header()).getByRole('button', { name: 'More' }));
            const has = (await screen.findAllByRole('menuitem')).some((i) => i.textContent === name);
            fireEvent.click(within(header()).getByRole('button', { name: 'More' }));
            return has;
        };
        const open = async () => {
            cleanup();
            render(<NavigationProvider><Harness /></NavigationProvider>);
            await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        };
        // Unread (nothing has answered): no button, no "none pending", and the record asks for them once.
        h.hrRead = { answered: false, applicants: false, interviews: false, transfers: false, failed: false };
        await open();
        expect(await inMore('Request a transfer')).toBe(false);
        expect(screen.queryByTestId('self-transfers-unread')).toBeNull();
        expect(await inMore('Request clearance')).toBe(true);
        await waitFor(() => expect(h.refreshHR).toHaveBeenCalledTimes(1));
        // An answer that came without them: the words and Try again in the button's place.
        h.refreshHR.mockClear();
        h.hrRead = { answered: true, applicants: true, interviews: true, transfers: false, failed: false };
        await open();
        const unread = screen.getByTestId('self-transfers-unread');
        expect(unread).toHaveTextContent("Couldn't read your transfers.");
        expect(await inMore('Request a transfer')).toBe(false);
        expect(h.refreshHR).not.toHaveBeenCalled();
        fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }));
        expect(h.refreshHR).toHaveBeenCalledTimes(1);
        // Landed with none: the button as before.
        h.hrRead = { answered: true, applicants: true, interviews: true, transfers: true, failed: false };
        await open();
        expect(await inMore('Request a transfer')).toBe(true);
        expect(screen.queryByTestId('self-transfers-unread')).toBeNull();
        expect(screen.queryByRole('list', { name: 'Open requests' })).toBeNull();
        // Landed with one pending: the pending line.
        h.units = [{ id: 7, name: 'Bravo Wing' }];
        h.hrTransfers = [{ id: 't1', userId: 5, status: 'Pending', targetUnitId: 7, createdAt: '2026-11-01T00:00:00Z' }];
        await open();
        expect(within(screen.getByRole('list', { name: 'Open requests' })).getByText('Transfer to Bravo Wing')).toBeInTheDocument();
    });

    it('A Client is offered neither request in the header (Requests is never theirs)', async () => {
        h.features = { hr: { enabled: true } };
        h.permissions = new Set(['hr:view']);
        h.roleId = 1;
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await screen.findByRole('heading', { level: 2, name: 'Pilot Five' });
        expect(screen.queryByRole('button', { name: 'Request a transfer' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Request clearance' })).toBeNull();
    });

    it('is drawn only while People Ops is on, and never for a Client', () => {
        h.features = { hr: { enabled: true } };
        render(<NavigationProvider><Harness /></NavigationProvider>);
        expect(tabWords()).toContain('Requests');
        cleanup();
        h.features = { hr: { enabled: false } };
        render(<NavigationProvider><Harness /></NavigationProvider>);
        expect(tabWords()).not.toContain('Requests');
        cleanup();
        h.features = { hr: { enabled: true } };
        h.roleId = 1;
        render(<NavigationProvider><Harness /></NavigationProvider>);
        expect(tabWords()).not.toContain('Requests');
    });

    it('reads your own requests: each open one on its rail with who has it, Withdraw only where it can be withdrawn here', async () => {
        h.features = { hr: { enabled: true } };
        withRequests();
        render(<NavigationProvider><Harness /></NavigationProvider>);
        fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
        const transfer = await waitFor(() => { const el = document.querySelector(`[data-request-row="${TRANSFER}"]`); if (!el) throw new Error('none'); return el as HTMLElement; });
        expect(calls.some((u) => u.includes('subset=people_my_requests'))).toBe(true);
        expect(within(transfer).getByText('With your unit lead')).toBeInTheDocument();
        expect(within(transfer).getByRole('list', { name: 'Transfer progress' })).toBeInTheDocument();
        expect(within(transfer).getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
        // A clearance request still open is withdrawn here too, said whole ("your clearance" alone is the level).
        const clearance = document.querySelector(`[data-request-row="${CLEARANCE}"]`) as HTMLElement;
        expect(within(clearance).getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/case file|\bcase\b/i);
        fireEvent.click(within(clearance).getByRole('button', { name: 'Withdraw' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Withdraw your clearance request?' })));
        await waitFor(() => expect(calls.some((u) => u.includes('/services'))).toBe(true));
        h.confirm.mockClear();
        fireEvent.click(within(transfer).getByRole('button', { name: 'Withdraw' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Withdraw your transfer?' })));
    });

    it('Closed in the last year says the outcome, the line you were shown and when you may apply again', async () => {
        h.features = { hr: { enabled: true } };
        withRequests();
        render(<NavigationProvider><Harness /></NavigationProvider>);
        fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
        fireEvent.click(await screen.findByRole('radio', { name: /Closed in the last year · 1/ }));
        const app = await waitFor(() => { const el = document.querySelector(`[data-request-row="${APPLICATION}"]`); if (!el) throw new Error('none'); return el as HTMLElement; });
        expect(within(app).getByText('Declined')).toBeInTheDocument();
        expect(within(app).getByText('Not this time.')).toBeInTheDocument();
        expect(within(app).getByText(/You may apply again from/)).toBeInTheDocument();
        expect(within(app).queryByRole('button', { name: 'Withdraw' })).toBeNull();
    });

    it('a read that fails says so with Try again, never "nothing open"', async () => {
        h.features = { hr: { enabled: true } };
        withRequests(500);
        render(<NavigationProvider><Harness /></NavigationProvider>);
        fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
        expect(await screen.findByText("Couldn't read your requests.")).toBeInTheDocument();
        expect(screen.queryByTestId('requests-empty')).toBeNull();
    });

    // Two transfers must be told apart, so each row says what was asked; an open application says when its interview
    // is.
    it('each row says what was asked, and an open application its interview', async () => {
        h.features = { hr: { enabled: true } };
        withRequests();
        render(<NavigationProvider><Harness /></NavigationProvider>);
        fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
        const row = (id: string) => document.querySelector(`[data-request-row="${id}"]`) as HTMLElement;
        await waitFor(() => { if (!row(TRANSFER)) throw new Error('none'); });
        expect(row(TRANSFER)).toHaveTextContent('2nd Flight → 3rd Flight');
        expect(row(CLEARANCE)).toHaveTextContent('L4 Secret');
        expect(row(OPEN_APP)).toHaveTextContent('Flight Instructor · Training Wing');
        expect(row(OPEN_APP).querySelector('[data-request-interview]')).toHaveTextContent(/^Interview · /);
        expect(row(TRANSFER).querySelector('[data-request-interview]')).toBeNull();
    });

    it('Request a transfer docks 1c\'s sheet beside the list and files the v16 request in one write', async () => {
        h.features = { hr: { enabled: true } };
        h.units = [{ id: 7, name: '3rd Flight' }, { id: 8, name: 'Training Wing' }];
        const bodies: string[] = [];
        withRequests();
        const base = globalThis.fetch;
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).includes('/services') && typeof init?.body === 'string') bodies.push(init.body);
            return base(input, init);
        }));
        render(<NavigationProvider><Harness /></NavigationProvider>);
        fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Request a transfer' }));
        const sheet = screen.getByTestId('request-sheet');
        expect(sheet).toHaveAttribute('data-request-sheet', 'transfer');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(within(sheet).getByRole('button', { name: 'Submit request' })).toBeDisabled();
        fireEvent.change(within(sheet).getByTestId('request-sheet-target'), { target: { value: '7' } });
        fireEvent.change(within(sheet).getByTestId('request-sheet-why'), { target: { value: 'Flying cargo most nights anyway.' } });
        fireEvent.click(within(sheet).getByRole('button', { name: 'Submit request' }));
        await waitFor(() => expect(bodies.some((b) => b.includes('"hr:request_transfer"'))).toBe(true));
        const sent = JSON.parse(bodies.find((b) => b.includes('"hr:request_transfer"')) as string) as { payload?: Record<string, unknown> };
        expect(sent.payload).toMatchObject({ targetUnitId: 7, reason: 'Flying cargo most nights anyway.' });
        await waitFor(() => expect(screen.queryByTestId('request-sheet')).toBeNull());
    });
});

// Your own Dispute sits under your own conduct entries (the record's `conductActions` slot), asked of the court only
// where a court case can open for you (Government on), naming the entry; the forecast draws the verb.
describe('Your own Dispute on your record', () => {
    const DAY = 86_400_000;
    // The server marks your own disputable entry with when its window closes (conductLinks `disputeClosesAt`).
    const ENTRY = { id: 31, type: 'Warning', reason: 'Late to the brief.', createdAt: new Date(Date.now() - 2 * DAY).toISOString(), enteredBy: null, disputeClosesAt: new Date(Date.now() + 12 * DAY).toISOString() };
    const withConduct = (bodies: string[]) => {
        const records = recordFetch({ [SELF]: recordFor(SELF, 'Pilot Five', { isSelf: true, profile: PROFILE, conduct: [ENTRY] as never }) }, calls);
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).includes('/services')) {
                if (typeof init?.body === 'string') bodies.push(init.body);
                const data = { forecast: '3 judges can sit; a bench of 3 will be drawn at random.', refusal: null, disputeClosesAt: new Date(Date.now() + 12 * DAY).toISOString() };
                return new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return records(input);
        }));
    };
    const previews = (bodies: string[]) => bodies.map((b) => JSON.parse(b) as { action?: string; payload?: Record<string, unknown> }).filter((b) => b.action === 'gov:preview_case');

    it('with Government on, the court is asked about the entry and its forecast draws Dispute', async () => {
        const bodies: string[] = [];
        withConduct(bodies);
        h.govOn = true;
        render(<NavigationProvider><Harness /></NavigationProvider>);
        expect(await screen.findByTestId('record-dispute-verb', undefined, { timeout: 5000 })).toBeInTheDocument();
        expect(previews(bodies).map((b) => b.payload)).toEqual([expect.objectContaining({ basis: 'subject', conductRecordId: 31 })]);
    });

    it('with Government off, nothing is asked and nothing is drawn', async () => {
        const bodies: string[] = [];
        withConduct(bodies);
        render(<NavigationProvider><Harness /></NavigationProvider>);
        await waitFor(() => expect(document.getElementById('record-conduct')).not.toBeNull());
        await new Promise((r) => setTimeout(r, 20));
        expect(previews(bodies)).toEqual([]);
        expect(screen.queryByTestId('record-dispute')).toBeNull();
    });
});
