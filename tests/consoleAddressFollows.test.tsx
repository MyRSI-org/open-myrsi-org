import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, act, fireEvent } from '@testing-library/react';
import { COMMS_OFFICER_PERMISSIONS, OWNER_PERMISSIONS, canvasHome, canvasModules, pageMeta, scopedHome } from './fixtures/consoleCanvasOrg';

// =============================================================================
// The console's address follows what is DRAWN. Driven through the real router: NavigationProvider +
// AddressableRecords (the one address writer) + AdminPanelView, so what is checked is the bar and the history, not
// a component's props.
//   - Home drawn at `home&item=setup` for a viewer the list is not for: the item leaves the bar, REPLACED;
//   - a page withdrawn while it is open: Home is drawn and the bar says Home, REPLACED (Back never returns to it);
//   - every console page withdrawn while on one: the refusal is drawn at the console's own door, REPLACED;
//   - an ordinary page change is still a push (one entry per page).
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    reads: new Map<string, () => unknown>(),
    addToast: vi.fn(),
    formatDate: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC' } }),
    // Stable, as the app's contexts are (state, not a literal per render): the console re-reads when these move.
    data: {
        orgMeta: { features: {}, memberCount: 412, memberLimit: 500, clientRoleId: 1 },
        governmentsFeatureConfig: { enabled: false },
        rpcAction: async () => ({}),
        refreshMainState: async () => undefined,
    },
    config: {
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '', dutyTimeoutMinutes: 30 },
        discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {},
        starCommsConfig: { configured: false }, updateOrgFeatures: async () => undefined, updateBrandingConfig: async () => undefined,
    },
    members: { roles: [{ id: 4, name: 'Admin' }], allUsers: [], members: [{ id: 1 }], onDutyCount: 0, dutyMode: 'availability' },
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const answer = h.reads.get(q) ?? h.reads.get(q.split('&')[0]);
            if (!answer) throw new Error(`no read for ${q}`);
            return answer();
        },
        getServiceRequest: vi.fn(),
        getOperation: vi.fn(),
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 7, name: 'Jim Halloran', roleId: 4, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: h.data.governmentsFeatureConfig }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => h.config }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ openIssueEamModal: vi.fn() }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AddressableRecords = (await import('../components/layout/AddressableRecords')).default;
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

/** The authed shell as far as the address goes: the writer, the console when the view is `admin`, and a probe. */
function Shell() {
    const nav = useNavigation();
    const [tick, setTick] = useState(0);
    return (
        <>
            <AddressableRecords />
            {nav.activeView === 'admin' && <AdminPanelView />}
            <span data-testid="where" data-tick={tick}>{`${nav.activeView}:${nav.consolePage}:${nav.consoleItem ?? ''}`}</span>
            <button type="button" onClick={() => nav.openConsole('home', 'setup')}>open-setup</button>
            <button type="button" onClick={() => nav.openConsole('modules')}>open-modules</button>
            <button type="button" onClick={() => setTick((n) => n + 1)}>rerender</button>
        </>
    );
}
const mount = () => render(<NavigationProvider><Shell /></NavigationProvider>);
const where = () => screen.getByTestId('where').textContent;
const click = async (label: string) => { await act(async () => { fireEvent.click(screen.getByText(label)); }); };

beforeEach(() => {
    h.addToast.mockReset();
    sessionStorage.clear();
    setUrl('/');
    h.perms = new Set(OWNER_PERMISSIONS);
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('modules', 'admin:config:features'),
        console_modules: () => canvasModules(),
    }));
});
afterEach(cleanup);

describe('the console address follows what is drawn — replaced, never pushed', () => {
    it("a viewer the set-up list is not for, sent to `home&item=setup`: Home is drawn and the item leaves the bar", async () => {
        h.perms = new Set(COMMS_OFFICER_PERMISSIONS);
        h.reads.set('console_home', () => scopedHome());
        setUrl('/?view=admin&page=home&item=setup');
        const length = window.history.length;
        mount();
        await screen.findByRole('heading', { level: 1, name: 'One thing is yours, Jim' });
        await waitFor(() => expect(here()).toBe('/?view=admin'));
        expect(where()).toBe('admin:home:');
        // The boot entry was corrected, not added to.
        expect(window.history.length).toBe(length);
    });

    it('the same in the app: the push that named the item is replaced, so Back does not return to it', async () => {
        h.perms = new Set(COMMS_OFFICER_PERMISSIONS);
        h.reads.set('console_home', () => scopedHome());
        setUrl('/?view=admin');
        mount();
        await screen.findByRole('heading', { level: 1, name: 'One thing is yours, Jim' });
        const length = window.history.length;
        await click('open-setup');
        await waitFor(() => expect(here()).toBe('/?view=admin'));
        expect(where()).toBe('admin:home:');
        // One entry at most for the move (the push), and the bar never kept the item.
        expect(window.history.length).toBeLessThanOrEqual(length + 1);
        expect(here()).not.toMatch(/item=/);
    });

    it('a Modules opener keeps the item: the list is drawn at its address', async () => {
        setUrl('/?view=admin&page=home&item=setup');
        mount();
        expect(await screen.findByTestId('setup-answered')).toBeInTheDocument();
        expect(here()).toBe('/?view=admin&page=home&item=setup');
        expect(where()).toBe('admin:home:setup');
    });

    it('a page withdrawn while it is open: Home is drawn, and the bar says Home without a new entry', async () => {
        h.perms = new Set(['admin:config:features', 'admin:config:discord']);
        h.reads.set('console_home', () => scopedHome());
        setUrl('/?view=admin&page=modules');
        mount();
        await screen.findByRole('switch', { name: 'Operations' });
        expect(here()).toBe('/?view=admin&page=modules');
        const length = window.history.length;
        h.perms = new Set(['admin:config:discord']);
        await click('rerender');
        await waitFor(() => expect(where()).toBe('admin:home:'));
        await waitFor(() => expect(here()).toBe('/?view=admin'));
        expect(window.history.length).toBe(length);
        expect(screen.queryByRole('switch', { name: 'Operations' })).toBeNull();
    });

    it('every console page withdrawn while on one: the refusal is drawn at the console door, and the bar says so', async () => {
        h.perms = new Set(['admin:config:features']);
        setUrl('/?view=admin&page=modules');
        mount();
        await screen.findByRole('switch', { name: 'Operations' });
        const length = window.history.length;
        h.perms = new Set(['operations:view']);
        await click('rerender');
        expect(await screen.findByTestId('admin-console-refused')).toBeInTheDocument();
        await waitFor(() => expect(here()).toBe('/?view=admin'));
        expect(where()).toBe('admin:home:');
        expect(window.history.length).toBe(length);
    });

    it('an ordinary page change is still a navigation: one new entry', async () => {
        setUrl('/?view=admin');
        mount();
        await waitFor(() => expect(where()).toBe('admin:home:'));
        const length = window.history.length;
        await click('open-modules');
        await waitFor(() => expect(here()).toBe('/?view=admin&page=modules'));
        expect(window.history.length).toBe(length + 1);
    });
});
