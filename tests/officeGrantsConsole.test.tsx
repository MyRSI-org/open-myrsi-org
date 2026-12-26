import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';
import { CANVAS_NOW, canvasHome, pageMeta } from './fixtures/consoleCanvasOrg';
import { SET, PEOPLE_ROLES } from './fixtures/consolePeopleCanvas';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import type { OfficeGrantsEditorRead, OfficePolicyPreviewRead, OfficePolicyRead } from '../lib/officeGrantContracts';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Structure › What offices carry, through the REAL console (AdminPanelView → the frame → the registry). Pinned.
//   - the page opens on either permission; each block is drawn only for its own (the policy for admin:config:roles,
//     the offices for gov:admin), and a block the viewer cannot see is never read;
//   - the released list offers the catalogue in its words, never a never-grantable or retired name, and for a
//     non-Admin editor only what their ROLE holds (the delegation rule, mirrored; the server stays the guard);
//   - every change is previewed in named people before Save; Save waits for the preview and sends ITS baseVersion;
//     a 409 STALE_PREVIEW reads the policy and the preview again and says so; Government off is said;
//   - the office editor offers only released names (and only what the editor may hand out), shows who gains and loses,
//     saves through gov:update_position with permissionsGranted ALONE, and says every refusal in the server's words;
//   - an item the read does not list is corrected back to the list in place.
// =============================================================================

const ORG_ROLE_ADMIN = SET.admin;
const ORG_ROLE_DEPUTY = SET.deputy;

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    roleId: 4,
    officePerms: [] as string[],
    reads: new Map<string, () => unknown>(),
    readLog: [] as string[],
    rpc: vi.fn<(action: string, payload: Record<string, unknown>) => Promise<unknown>>(),
    getRoleDetails: vi.fn<(id: number) => Promise<unknown>>(),
    addToast: vi.fn(),
    members: {} as Record<string, unknown>,
    data: {} as Record<string, unknown>,
    governmentOn: true,
    formatDate: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.readLog.push(q);
            const answer = h.reads.get(q) ?? h.reads.get(q.split('&')[0]);
            if (!answer) throw new Error(`no read for ${q}`);
            return answer();
        },
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 107, name: 'Jim Halloran', roleId: h.roleId, permissions: [...h.perms, ...h.officePerms], officePermissions: h.officePerms, timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.governmentOn }, governmentPositions: [], governmentPositionHolders: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Org', iconUrl: '' }, discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {}, starCommsConfig: { configured: false } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({}) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => ({ debriefLockDays: 14 }) }));

vi.setConfig({ testTimeout: timeBudget(30_000) });

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;
const { STALE_POLICY_WORDS } = await import('../components/views/admin/console/structure/officeGrants/officeGrantsModel');

// ── The catalogue and the org ──────────────────────────────────────────────────────────────────────────────────────

const CATALOGUE = [
    { id: 1, name: 'qm:manage', description: 'Run the armoury', category: 'Quartermaster' },
    { id: 2, name: 'warehouse:manage', description: 'Approve withdrawals', category: 'Warehouse' },
    { id: 3, name: 'fleet:manage', description: 'Manage the fleet', category: 'Fleet' },
    { id: 4, name: 'intel:view', description: 'Read intelligence', category: 'Intelligence' },
    { id: 5, name: 'admin:config:roles', description: 'Manage permission sets', category: 'People' },
    { id: 6, name: 'admin:data:purge', description: 'Delete old records', category: 'Maintenance' },
    { id: 7, name: 'gov:elected_official', description: 'Elected official', category: 'Government' },
];
/** The Deputy set: a custom role holding the page gates and two of the grantable names, never warehouse or fleet. */
const DEPUTY_ROLE_GRANTS = ['admin:config:roles', 'gov:admin', 'qm:manage', 'intel:view'];

const roleDetails = (roleId: number) => ({
    role: { id: roleId, organization_id: 'org', name: roleId === ORG_ROLE_ADMIN ? 'Admin' : 'Deputy', description: null, is_system: roleId === ORG_ROLE_ADMIN, permissions: roleId === ORG_ROLE_ADMIN ? CATALOGUE.map((c) => c.name) : DEPUTY_ROLE_GRANTS },
    allPermissions: CATALOGUE, clientRoleId: SET.client, holderCount: 1, holders: [], moreHolders: 0, baseVersion: 'v-role', lock: null,
});

let policy: OfficePolicyRead;
const NO_POWERS = { elected: false, propose: false, vote: false, veto: false, call: false, issue: false };
const editorRead = (over: Partial<OfficeGrantsEditorRead> = {}): OfficeGrantsEditorRead => ({
    grantsEnabled: true,
    governmentOn: true,
    released: [
        { name: 'qm:manage', label: 'Run the armoury', category: 'Quartermaster' },
        { name: 'warehouse:manage', label: 'Approve withdrawals', category: 'Warehouse' },
        { name: 'intel:view', label: 'Read intelligence', category: 'Intelligence' },
    ],
    branches: [{ id: 1, name: 'Executive', offices: [
        { id: 10, name: 'Quartermaster-General', icon: null, named: ['qm:manage'], apex: true, apexByPowers: true, powers: { ...NO_POWERS, issue: true } },
        { id: 11, name: 'Herald', icon: null, named: [], apex: false, apexByPowers: false, powers: NO_POWERS },
    ] }],
    unbranched: [],
    labels: { 'qm:manage': 'Run the armoury' },
    saturated: false,
    ...over,
});
const policyPreview = (over: Partial<OfficePolicyPreviewRead> = {}): OfficePolicyPreviewRead => ({
    grantsEnabled: true, released: ['qm:manage'], baseVersion: policy.baseVersion, governmentOn: true,
    members: [{ userId: 41, name: 'R. Okonkwo', gains: [{ permission: 'qm:manage', offices: [{ id: 10, name: 'Quartermaster-General' }], isNew: true }], loses: [] }],
    saturated: false,
    ...over,
});

function Console({ page = 'structure.office_grants', item = null }: { page?: ConsolePageId; item?: string | null }) {
    return (
        <NavigationProvider>
            <Open page={page} item={item} />
            <AdminPanelView />
            <Probe />
        </NavigationProvider>
    );
}
function Open({ page, item }: { page: ConsolePageId; item: string | null }) {
    const { openConsole } = useNavigation();
    useEffect(() => { openConsole(page, item); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- open once
    return null;
}
function Probe() {
    const { consolePage, consoleItem, activeView } = useNavigation();
    return <span data-testid="where">{`${activeView}:${consolePage}:${consoleItem ?? ''}`}</span>;
}
const where = () => screen.getByTestId('where').textContent;
const refused = (message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(`${message} (ref: r-1)`), { body: { message, ...extra }, ...extra });
const page = () => screen.findByTestId('office-grants-page', undefined, { timeout: 20_000 });
const rpcCalls = (action: string) => h.rpc.mock.calls.filter((c) => c[0] === action).map((c) => c[1]);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CANVAS_NOW);
    window.history.replaceState({}, '', '/');
    h.perms = new Set(['admin:config:roles', 'gov:admin']);
    h.roleId = ORG_ROLE_ADMIN;
    h.officePerms = [];
    h.governmentOn = true;
    policy = { grantsEnabled: false, released: ['qm:manage'], baseVersion: 'ogp1:2026-10-01T00:00:00.000+00:00', governmentOn: true };
    h.readLog = [];
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('structure.office_grants', 'admin:config:roles'),
        office_grant_policy: () => policy,
        gov_office_grants: () => editorRead(),
    }));
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'admin:preview_office_grant_policy') return policyPreview();
        if (action === 'gov:preview_office_grants') return { officeId: 10, live: true, seated: 1, members: [{ userId: 41, name: 'R. Okonkwo', gains: ['warehouse:manage'], loses: [] }], saturated: false };
        return {};
    });
    h.getRoleDetails.mockReset();
    h.getRoleDetails.mockImplementation(async (id: number) => roleDetails(id));
    h.addToast.mockClear();
    h.data = {
        orgMeta: { features: {}, memberCount: 40, memberLimit: 500, clientRoleId: SET.client },
        governmentsFeatureConfig: { enabled: true },
        rpcAction: h.rpc,
        refreshMainState: vi.fn(async () => undefined),
    };
    h.members = { allUsers: [], members: [], units: [], ranks: [], roles: PEOPLE_ROLES, clientRoleId: SET.client, rosterState: 'loaded', getRoleDetails: h.getRoleDetails };
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the page and its two blocks, each on its own permission', () => {
    it('both permissions: the opening words, the owner’s policy and every office by branch', async () => {
        render(<Console />);
        await page();
        // The loaded block (its skeleton is another element, with no rail beside it).
        await screen.findByTestId('policy-released');
        expect(screen.getByTestId('policy-block')).toBeInTheDocument();
        expect(await screen.findByTestId('offices-block')).toBeInTheDocument();
        expect(document.body.textContent).toContain('An office can give whoever holds it permissions on top of their role: they arrive with the seat and end with it.');
        const offices = await screen.findByTestId('offices-groups');
        expect(within(offices).getByText('Executive')).toBeInTheDocument();
        expect(within(offices).getByRole('button', { name: 'Quartermaster-General: change what it carries' })).toHaveTextContent('Run the armoury');
        expect(within(offices).getByRole('button', { name: 'Herald: change what it carries' })).toHaveTextContent('Carries no permissions.');
    });

    it('admin:config:roles alone: the policy only; the offices are never read', async () => {
        h.perms = new Set(['admin:config:roles']);
        render(<Console />);
        await page();
        expect(await screen.findByTestId('policy-released')).toBeInTheDocument();
        expect(screen.queryByTestId('offices-block')).toBeNull();
        expect(h.readLog.some((q) => q.startsWith('gov_office_grants'))).toBe(false);
    });

    it('gov:admin alone: the offices only; the policy is never read and its writers never called', async () => {
        h.perms = new Set(['gov:admin']);
        render(<Console />);
        await page();
        expect(await screen.findByTestId('offices-block')).toBeInTheDocument();
        expect(screen.queryByTestId('policy-block')).toBeNull();
        expect(h.readLog.some((q) => q.startsWith('office_grant_policy'))).toBe(false);
        expect(h.getRoleDetails).not.toHaveBeenCalled();
    });

    it('a read that failed says so with Try again, never an empty list', async () => {
        h.reads.set('gov_office_grants', () => { throw new Error('down'); });
        h.reads.set('office_grant_policy', () => { throw new Error('down'); });
        render(<Console />);
        await page();
        expect(await screen.findByText("Couldn't read the offices.")).toBeInTheDocument();
        expect(await screen.findByText("Couldn't read the office policy.")).toBeInTheDocument();
        expect(screen.queryByText('No offices are set up yet.')).toBeNull();
    });

    it('the console’s signed-in line says apart what reaches you only through an office (granted, not held)', async () => {
        h.officePerms = ['qm:manage', 'warehouse:manage'];
        render(<Console />);
        await page();
        expect(screen.getByTestId('console-signed-in')).toHaveTextContent('4 permissions · 2 from offices');
        cleanup();
        h.officePerms = [];
        render(<Console />);
        await page();
        expect(screen.queryByTestId('console-signed-in-offices')).toBeNull();
    });
});

describe('the owner’s policy: what is offered', () => {
    const openPicker = async () => {
        fireEvent.click(await screen.findByTestId('policy-add'));
        return screen.findByTestId('permission-picker');
    };
    const offered = (picker: HTMLElement) => Array.from(picker.querySelectorAll('[data-picker-option]')).map((el) => el.getAttribute('data-picker-option'));

    it('the system Admin role (by id): every grantable name in its words and group, never a never-grantable or retired one', async () => {
        render(<Console />);
        const picker = await openPicker();
        expect(offered(picker).sort()).toEqual(['fleet:manage', 'intel:view', 'qm:manage', 'warehouse:manage']);
        expect(within(picker).getByText('Approve withdrawals')).toBeInTheDocument();
        expect(within(picker).getByText('Warehouse')).toBeInTheDocument();
    });

    it('a custom role holding admin:config:roles: only what its ROLE holds is offered for adding (the delegation rule)', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        render(<Console />);
        const picker = await openPicker();
        // qm:manage is already released (kept, to take away); intel:view the role holds; warehouse and fleet it does not.
        expect(offered(picker).sort()).toEqual(['intel:view', 'qm:manage']);
    });

    it('turning offices on over a released name the editor’s role lacks says so before any preview could refuse it', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        policy = { ...policy, released: ['warehouse:manage'] };
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        expect(await screen.findByTestId('policy-turn-on-refused')).toHaveTextContent("Your role doesn't have Approve withdrawals, so you can't let offices give it.");
        expect(screen.getByTestId('policy-save')).toBeDisabled();
    });
});

describe('the owner’s policy: preview, save, refusals', () => {
    it('a change is previewed in named people before Save, and Save sends the preview’s version', async () => {
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        const save = screen.getByTestId('policy-save');
        expect(save).toBeDisabled();
        const people = await screen.findByTestId('policy-preview-people', undefined, { timeout: 5000 });
        expect(people).toHaveTextContent('R. Okonkwo');
        expect(people).toHaveTextContent('Run the armoury');
        expect(people).toHaveTextContent('Gains Run the armoury, through Quartermaster-General');
        expect(rpcCalls('admin:preview_office_grant_policy')).toEqual([{ grantsEnabled: true, released: ['qm:manage'] }]);
        await waitFor(() => expect(screen.getByTestId('policy-save')).not.toBeDisabled());
        fireEvent.click(screen.getByTestId('policy-save'));
        await waitFor(() => expect(rpcCalls('admin:update_office_grant_policy')).toHaveLength(1));
        expect(rpcCalls('admin:update_office_grant_policy')[0]).toEqual({ grantsEnabled: true, released: ['qm:manage'], baseVersion: policy.baseVersion });
    });

    it('turning the switch off previews too; nobody gaining or losing anything is said plainly', async () => {
        policy = { ...policy, grantsEnabled: true };
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_office_grant_policy' ? policyPreview({ grantsEnabled: false, members: [] }) : {}));
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        expect(await screen.findByTestId('policy-preview-nobody', undefined, { timeout: 5000 })).toHaveTextContent('Nobody gains or loses anything.');
        expect(rpcCalls('admin:preview_office_grant_policy')).toEqual([{ grantsEnabled: false, released: ['qm:manage'] }]);
    });

    it('409 STALE_PREVIEW: the policy is read again, the draft previewed again against it, and the page says so', async () => {
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        await waitFor(() => expect(screen.getByTestId('policy-save')).not.toBeDisabled(), { timeout: 5000 });
        const readsBefore = h.readLog.filter((q) => q === 'office_grant_policy').length;
        // Someone else saved in between: the stored version moved.
        policy = { ...policy, baseVersion: 'ogp1:2026-10-02T00:00:00.000+00:00' };
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:update_office_grant_policy') throw refused('The office policy changed while you were editing. Reload and try again.', { code: 'STALE_PREVIEW', status: 409 });
            if (action === 'admin:preview_office_grant_policy') return policyPreview();
            return {};
        });
        fireEvent.click(screen.getByTestId('policy-save'));
        expect(await screen.findByTestId('policy-stale')).toHaveTextContent(STALE_POLICY_WORDS);
        await waitFor(() => expect(h.readLog.filter((q) => q === 'office_grant_policy').length).toBe(readsBefore + 1));
        await waitFor(() => expect(rpcCalls('admin:preview_office_grant_policy').length).toBeGreaterThanOrEqual(2), { timeout: 5000 });
        // The draft stood: the switch is still on.
        expect(screen.getByRole('switch', { name: 'Offices grant permissions' })).toHaveAttribute('aria-checked', 'true');
    });

    it('Government off is said, and the preview says the change reaches nobody now', async () => {
        policy = { ...policy, governmentOn: false };
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_office_grant_policy' ? policyPreview({ governmentOn: false, members: [] }) : {}));
        render(<Console />);
        expect(await screen.findByTestId('policy-government-off')).toHaveTextContent('Government is off, so offices give nothing right now');
        fireEvent.click(screen.getByRole('switch', { name: 'Offices grant permissions' }));
        expect(await screen.findByTestId('policy-preview-government-off', undefined, { timeout: 5000 })).toHaveTextContent('this changes nothing for anyone now');
        expect(screen.queryByTestId('policy-preview-people')).toBeNull();
    });

    it('a refusal from the preview is the server’s words, and Save stays shut', async () => {
        const words = "You can't let offices give a permission your role doesn't have: Approve withdrawals.";
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:preview_office_grant_policy') throw refused(words, { code: 'POLICY_REFUSED', status: 403 });
            return {};
        });
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        expect(await screen.findByTestId('policy-preview-refused', undefined, { timeout: 5000 })).toHaveTextContent(words);
        expect(screen.getByTestId('policy-save')).toBeDisabled();
    });
});

describe('one office’s editor (item = the office id)', () => {
    it('opens on the office; offers only released names the editor may hand out; previews in named people; saves permissionsGranted ALONE', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        h.perms = new Set([...DEPUTY_ROLE_GRANTS]);
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        expect(within(ed).getByText('Run the armoury')).toBeInTheDocument();
        // The office record's own words: a named permission that gives is In force; the seat's powers ride beside it.
        expect(within(ed.querySelector('[data-grant-row="qm:manage"]') as HTMLElement).getByText('In force')).toBeInTheDocument();
        expect(ed.querySelector('[data-power-row="issue"]')).toHaveTextContent('Issues orders');
        fireEvent.click(within(ed).getByTestId('office-add'));
        const picker = await screen.findByTestId('permission-picker');
        // Released: qm (on it already), warehouse (the Deputy role lacks it: never offered), intel (offered).
        expect(Array.from(picker.querySelectorAll('[data-picker-option]')).map((el) => el.getAttribute('data-picker-option')).sort()).toEqual(['intel:view', 'qm:manage']);
        fireEvent.click(within(picker).getByRole('checkbox', { name: 'Read intelligence' }));
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        const people = await screen.findByTestId('office-preview-people', undefined, { timeout: 5000 });
        expect(people).toHaveTextContent('R. Okonkwo');
        expect(rpcCalls('gov:preview_office_grants')).toEqual([{ positionId: 10, permissions: ['qm:manage', 'intel:view'] }]);
        await waitFor(() => expect(screen.getByTestId('office-save')).not.toBeDisabled());
        fireEvent.click(screen.getByTestId('office-save'));
        await waitFor(() => expect(rpcCalls('gov:update_position')).toHaveLength(1));
        // The list it loaded rides along: a list changed in between is the writer's 409, never silently undone.
        expect(rpcCalls('gov:update_position')[0]).toEqual({ positionId: 10, updates: { permissionsGranted: ['qm:manage', 'intel:view'] }, baseNamed: ['qm:manage'] });
    });

    it('a name no longer released is shown as giving nothing and can be taken off', async () => {
        h.reads.set('gov_office_grants', () => editorRead({ branches: [{ id: 1, name: 'Executive', offices: [{ id: 10, name: 'Quartermaster-General', icon: null, named: ['fleet:manage'], apex: true, apexByPowers: false, powers: NO_POWERS }] }], labels: { 'fleet:manage': 'Manage the fleet' } }));
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        const row = ed.querySelector('[data-grant-row="fleet:manage"]') as HTMLElement;
        expect(row).toHaveTextContent('Not in force: not on the list offices may give');
        fireEvent.click(within(row).getByRole('button', { name: 'Take Manage the fleet off Quartermaster-General' }));
        await screen.findByTestId('office-preview');
    });

    it('every refusal is the server’s words: the delegation 403, and the kept-name 409 reads the office again', async () => {
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        fireEvent.click(within(ed).getByTestId('grant-remove'));
        await waitFor(() => expect(screen.getByTestId('office-save')).not.toBeDisabled(), { timeout: 5000 });
        const words = "You can't give an office a permission your role doesn't have: Run the armoury.";
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'gov:update_position') throw refused(words, { code: 'OFFICE_GRANT_REFUSED', status: 403 });
            if (action === 'gov:preview_office_grants') return { officeId: 10, live: true, seated: 1, members: [], saturated: false };
            return {};
        });
        fireEvent.click(screen.getByTestId('office-save'));
        expect(await screen.findByTestId('office-refusal')).toHaveTextContent(words);

        const readsBefore = h.readLog.filter((q) => q === 'gov_office_grants').length;
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'gov:update_position') throw refused('The office changed while you saved it. Reload and try again.', { code: 'STALE_PREVIEW', status: 409 });
            if (action === 'gov:preview_office_grants') return { officeId: 10, live: true, seated: 1, members: [], saturated: false };
            return {};
        });
        fireEvent.click(screen.getByTestId('office-save'));
        expect(await screen.findByTestId('office-stale')).toBeInTheDocument();
        await waitFor(() => expect(h.readLog.filter((q) => q === 'gov_office_grants').length).toBe(readsBefore + 1));
    });

    it('an office the read does not list is corrected back to the list, in place', async () => {
        render(<Console item="999" />);
        await page();
        await waitFor(() => expect(where()).toBe('admin:structure.office_grants:'));
        expect(screen.queryByTestId('office-grant-editor')).toBeNull();
    });

    it('a viewer without gov:admin never gets an office editor from an address', async () => {
        h.perms = new Set(['admin:config:roles']);
        render(<Console item="10" />);
        await page();
        await waitFor(() => expect(where()).toBe('admin:structure.office_grants:'));
        expect(screen.queryByTestId('office-grant-editor')).toBeNull();
    });

    it('offices that grant nothing right now say so over the list and in the editor', async () => {
        h.reads.set('gov_office_grants', () => editorRead({ grantsEnabled: false }));
        render(<Console item="10" />);
        expect(await screen.findByTestId('office-grants-off', undefined, { timeout: 20_000 })).toHaveTextContent('What this office names gives nothing until they do.');
        await act(async () => { await Promise.resolve(); });
        expect(screen.getByText('Not in force')).toBeInTheDocument();
    });
});


const { turnOnRefused, releaseOffer } = await import('../components/views/admin/console/structure/officeGrants/officeGrantsModel');
const qmOffice = (over: Record<string, unknown> = {}) => ({ id: 10, name: 'Quartermaster-General', icon: null, named: ['qm:manage'], apex: true, apexByPowers: true, powers: { ...NO_POWERS, issue: true }, ...over });

describe('the owner’s policy', () => {
    it('a preview answered against a newer version than the one read reads the policy again, says so, and Save comes back once previewed against it', async () => {
        const newer = 'ogp1:2026-10-09T00:00:00.000+00:00';
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_office_grant_policy' ? policyPreview({ baseVersion: newer }) : {}));
        render(<Console />);
        const readsBefore = () => h.readLog.filter((q) => q === 'office_grant_policy').length;
        await screen.findByTestId('policy-released');
        const first = readsBefore();
        // Another tab saved: what the server previews against is newer than what this page read.
        policy = { ...policy, baseVersion: newer };
        fireEvent.click(screen.getByRole('switch', { name: 'Offices grant permissions' }));
        expect(await screen.findByTestId('policy-stale', undefined, { timeout: 5000 })).toHaveTextContent(STALE_POLICY_WORDS);
        await waitFor(() => expect(readsBefore()).toBe(first + 1));
        await waitFor(() => expect(screen.getByTestId('policy-save')).not.toBeDisabled(), { timeout: 5000 });
        expect(screen.getByRole('switch', { name: 'Offices grant permissions' })).toHaveAttribute('aria-checked', 'true');
    });

    it('a role that could not be read is said as that, never as "your role doesn\'t have", and Save stays shut', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        policy = { ...policy, released: ['warehouse:manage'] };
        h.getRoleDetails.mockImplementation(async () => { throw new Error('down'); });
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        const line = await screen.findByTestId('policy-turn-on-refused');
        expect(line).toHaveTextContent("Couldn't check what your role has, so you can't let offices give warehouse:manage yet.");
        expect(line.textContent).not.toContain("Your role doesn't have");
        expect(screen.getByTestId('policy-save')).toBeDisabled();
    });

    it('the head says what is saved only while the switch shows a change; the rail names each change and the Save says who it affects', async () => {
        render(<Console />);
        await screen.findByTestId('policy-released');
        expect(screen.queryByTestId('policy-state')).toBeNull();
        expect(screen.getByTestId('policy-rail')).toHaveTextContent('Nothing changed yet');
        expect(screen.getByTestId('policy-count')).toHaveTextContent('1 on the list');
        fireEvent.click(screen.getByRole('switch', { name: 'Offices grant permissions' }));
        expect(screen.getByTestId('policy-state')).toHaveTextContent('Off now');
        expect(screen.getByTestId('policy-rail')).toHaveTextContent('You changed 1 thing');
        expect(screen.getByTestId('policy-rail')).toHaveTextContent('Offices will grant permissions');
        await waitFor(() => expect(screen.getByTestId('policy-save')).toHaveTextContent('Save · affects 1'), { timeout: 5000 });
        expect(screen.getByTestId('policy-preview-count')).toHaveTextContent('1 member affected on save');
        // Under 1024 the same rail opens from a sticky bar.
        expect(screen.getByTestId('policy-bar')).toHaveTextContent('You changed 1 thing');
    });

    it('a member who loses a permission is told "Loses", with the office it came from', async () => {
        policy = { ...policy, grantsEnabled: true };
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_office_grant_policy'
            ? policyPreview({ grantsEnabled: false, members: [{ userId: 41, name: 'R. Okonkwo', gains: [], loses: [{ permission: 'qm:manage', offices: [{ id: 10, name: 'Quartermaster-General' }] }] }] })
            : {}));
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        expect(await screen.findByTestId('policy-preview-people', undefined, { timeout: 5000 })).toHaveTextContent('Loses Run the armoury, from Quartermaster-General');
    });

    it('a Deputy’s picker says once that only what their own set has is listed; the system Admin’s does not', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        render(<Console />);
        fireEvent.click(await screen.findByTestId('policy-add'));
        expect(await screen.findByTestId('picker-limited')).toHaveTextContent('Only permissions your own set has are listed.');
        expect(document.body.textContent).toContain('1 chosen');
        cleanup();
        h.roleId = ORG_ROLE_ADMIN;
        render(<Console />);
        fireEvent.click(await screen.findByTestId('policy-add'));
        await screen.findByTestId('permission-picker');
        expect(screen.queryByTestId('picker-limited')).toBeNull();
    });

    it('with Government off the owner still opens the page and its switch; the offices are neither read nor drawn', async () => {
        h.governmentOn = false;
        h.data = { ...h.data, governmentsFeatureConfig: { enabled: false } };
        policy = { ...policy, governmentOn: false, grantsEnabled: true };
        render(<Console />);
        await page();
        expect(await screen.findByTestId('policy-released')).toBeInTheDocument();
        expect(screen.getByTestId('policy-government-off')).toBeInTheDocument();
        expect(screen.getByRole('switch', { name: 'Offices grant permissions' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.queryByTestId('offices-block')).toBeNull();
        expect(h.readLog.some((q) => q.startsWith('gov_office_grants'))).toBe(false);
        expect(where()).toBe('admin:structure.office_grants:');
    });

    it('Switching offices OFF never asks for the role to hold what stays released', () => {
        const deputyHolds = { editorIsAdmin: false, roleGrants: new Set(DEPUTY_ROLE_GRANTS) };
        expect(turnOnRefused({ grantsEnabled: false, released: ['warehouse:manage', 'qm:manage'] }, { grantsEnabled: false, released: ['warehouse:manage'] }, deputyHolds)).toEqual([]);
    });

    it('A stored name offices may no longer give is never offered back (never-grantable or retired, even in the draft)', () => {
        const deputyHolds = { editorIsAdmin: false, roleGrants: new Set(DEPUTY_ROLE_GRANTS) };
        const cat = ['qm:manage', 'admin:data:purge', 'gov:elected_official'].map((name) => ({ name, label: null, category: null }));
        expect(releaseOffer(cat, ['admin:data:purge', 'gov:elected_official', 'qm:manage'], deputyHolds).map((p) => p.name)).toEqual(['qm:manage']);
    });

    it('With offices off, a Deputy whose role lacks a released name can still take another off the list and save', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        policy = { ...policy, grantsEnabled: false, released: ['warehouse:manage', 'qm:manage'] };
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_office_grant_policy' ? policyPreview({ grantsEnabled: false, released: ['warehouse:manage'], members: [] }) : {}));
        render(<Console />);
        await screen.findByTestId('policy-released');
        const row = await waitFor(() => { const r = document.querySelector('[data-testid="policy-released"] [data-grant-row="qm:manage"]'); if (!r) throw new Error('no row'); return r as HTMLElement; });
        fireEvent.click(within(row).getByTestId('grant-remove'));
        await screen.findByTestId('policy-preview-nobody', undefined, { timeout: 5000 });
        expect(screen.queryByTestId('policy-turn-on-refused')).toBeNull();
        await waitFor(() => expect(screen.getByTestId('policy-save')).not.toBeDisabled());
    });

    it('The turn-on refusal keeps Save shut even once the preview has landed', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        policy = { ...policy, released: ['warehouse:manage'] };
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_office_grant_policy' ? policyPreview({ released: ['warehouse:manage'] }) : {}));
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        await screen.findByTestId('policy-turn-on-refused');
        await screen.findByTestId('policy-preview-people', undefined, { timeout: 5000 });
        expect(screen.getByTestId('policy-save')).toBeDisabled();
    });

    it('A preview answered against another version than the one read never opens Save by itself', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'admin:preview_office_grant_policy' ? policyPreview({ baseVersion: 'ogp1:2026-10-09T00:00:00.000+00:00' }) : {}));
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        await screen.findByTestId('policy-preview-people', undefined, { timeout: 5000 });
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(screen.getByTestId('policy-save')).toBeDisabled();
    });

    it('after a 409 whose re-read moved the stored version, the draft is previewed again and Save comes back', async () => {
        render(<Console />);
        fireEvent.click(await screen.findByRole('switch', { name: 'Offices grant permissions' }));
        await waitFor(() => expect(screen.getByTestId('policy-save')).not.toBeDisabled(), { timeout: 5000 });
        policy = { ...policy, baseVersion: 'ogp1:2026-10-02T00:00:00.000+00:00' };
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'admin:update_office_grant_policy') throw refused('The office policy changed while you were editing. Reload and try again.', { code: 'STALE_PREVIEW', status: 409 });
            if (action === 'admin:preview_office_grant_policy') return policyPreview();
            return {};
        });
        fireEvent.click(screen.getByTestId('policy-save'));
        expect(await screen.findByTestId('policy-stale')).toBeInTheDocument();
        await waitFor(() => expect(screen.getByTestId('policy-save')).not.toBeDisabled(), { timeout: 5000 });
    });
});

describe('one office', () => {
    it('who holds it could not be told: said in words, never "nobody holds this office"', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'gov:preview_office_grants' ? { officeId: 10, live: true, seated: null, members: [], saturated: true } : {}));
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        fireEvent.click(within(ed).getByTestId('grant-remove'));
        expect(await screen.findByTestId('office-preview-unread', undefined, { timeout: 5000 })).toHaveTextContent('Couldn’t check who holds it');
        expect(screen.queryByTestId('office-preview-empty')).toBeNull();
        expect(screen.getByTestId('office-save')).toHaveTextContent(/^Save$/);
    });

    it('a never-grantable name a legacy office carries says it can never be given, and can be taken off', async () => {
        h.reads.set('gov_office_grants', () => editorRead({ branches: [{ id: 1, name: 'Executive', offices: [qmOffice({ named: ['qm:manage', 'admin:data:purge'] })] }], labels: { 'admin:data:purge': 'Delete old records' } }));
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        const row = ed.querySelector('[data-grant-row="admin:data:purge"]') as HTMLElement;
        expect(row).toHaveTextContent('Can never be given: take it off to save');
        expect(row.querySelector('[data-grant-tag]')).toHaveAttribute('data-grant-tag', 'risk');
        fireEvent.click(within(row).getByRole('button', { name: 'Take Delete old records off Quartermaster-General' }));
        await waitFor(() => expect(rpcCalls('gov:preview_office_grants')).toEqual([{ positionId: 10, permissions: ['qm:manage'] }]), { timeout: 5000 });
    });

    it('its powers ride beside its permissions, read-only, and "Change its powers" opens the office on the Government page', async () => {
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        expect(ed.querySelector('[data-power-row="issue"]')).toHaveTextContent('Issues ordersWhile in office');
        expect(ed.querySelector('[data-power-row="issue"] button')).toBeNull();
        expect(screen.getByTestId('office-count')).toHaveTextContent('1 permission');
        fireEvent.click(screen.getByTestId('office-change-powers'));
        await waitFor(() => expect(where()).toBe('admin:structure.government:10'));
    });

    it('nothing left to add says the one reason: everything is on it already', async () => {
        h.reads.set('gov_office_grants', () => editorRead({ branches: [{ id: 1, name: 'Executive', offices: [qmOffice({ named: ['qm:manage', 'warehouse:manage', 'intel:view'] })] }] }));
        render(<Console item="10" />);
        expect(await screen.findByTestId('office-nothing-to-add', undefined, { timeout: 20_000 })).toHaveTextContent('Everything offices may give is on this office already.');
    });

    it('nothing left to add says the one reason: the editor’s role lacks the rest', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        h.perms = new Set([...DEPUTY_ROLE_GRANTS]);
        h.reads.set('gov_office_grants', () => editorRead({ branches: [{ id: 1, name: 'Executive', offices: [qmOffice({ named: ['qm:manage', 'intel:view'] })] }] }));
        render(<Console item="10" />);
        expect(await screen.findByTestId('office-nothing-to-add', undefined, { timeout: 20_000 })).toHaveTextContent('Your role doesn’t have the rest of what offices may give, so it isn’t offered.');
    });

    it('the offices list: every seat with power says so, and a name that gives nothing is marked where it stands', async () => {
        h.reads.set('gov_office_grants', () => editorRead({ branches: [{ id: 1, name: 'Executive', offices: [
            qmOffice({ named: ['qm:manage', 'fleet:manage'] }),
            { id: 11, name: 'Herald', icon: null, named: [], apex: false, apexByPowers: false, powers: NO_POWERS },
        ] }], labels: { 'qm:manage': 'Run the armoury', 'fleet:manage': 'Manage the fleet' } }));
        render(<Console />);
        const offices = await screen.findByTestId('offices-groups', undefined, { timeout: 20_000 });
        const qm = within(offices).getByRole('button', { name: 'Quartermaster-General: change what it carries' });
        // A seat with power by its own powers is one too (the editor says the same).
        expect(within(qm).getByTestId('office-row-apex')).toHaveTextContent('Seat with power');
        expect(qm.querySelector('[data-office-row-idle="fleet:manage"]')).toHaveTextContent('Manage the fleet (not on the list offices may give)');
        expect(qm.querySelector('[data-office-row-idle="qm:manage"]')).toBeNull();
        expect(within(offices).getByRole('button', { name: 'Herald: change what it carries' }).querySelector('[data-testid="office-row-apex"]')).toBeNull();
    });

    it('the Structure overview gives the page a figure from the one read the viewer has', async () => {
        render(<Console page="structure" />);
        const row = await waitFor(() => { const r = document.querySelector('[data-index-row="office_grants"]'); if (!r) throw new Error('no row'); return r as HTMLElement; }, { timeout: 20_000 });
        await waitFor(() => expect(row.querySelector('[data-row-figure]')).toHaveTextContent('Off'));
        cleanup();
        policy = { ...policy, grantsEnabled: true };
        render(<Console page="structure" />);
        const row2 = await waitFor(() => { const r = document.querySelector('[data-index-row="office_grants"]'); if (!r) throw new Error('no row'); return r as HTMLElement; }, { timeout: 20_000 });
        await waitFor(() => expect(row2.querySelector('[data-row-figure]')).toHaveTextContent('On1 may be given'));
    });

    it('The office Save stays shut, and saves nothing, until its preview has landed', async () => {
        let release: (v: unknown) => void = () => undefined;
        h.rpc.mockImplementation(async (action: string) => (action === 'gov:preview_office_grants' ? new Promise((r) => { release = r; }) : {}));
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        fireEvent.click(within(ed).getByTestId('grant-remove'));
        await waitFor(() => expect(rpcCalls('gov:preview_office_grants')).toHaveLength(1), { timeout: 5000 });
        expect(screen.getByTestId('office-save')).toBeDisabled();
        fireEvent.click(screen.getByTestId('office-save'));
        await act(async () => { await Promise.resolve(); });
        expect(rpcCalls('gov:update_position')).toEqual([]);
        release({ officeId: 10, live: true, seated: 1, members: [], saturated: false });
    });

    it('After the 409 the office is read again, the edit stands, and it is previewed again against what is stored now', async () => {
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        fireEvent.click(within(ed).getByTestId('office-add'));
        const picker = await screen.findByTestId('permission-picker');
        fireEvent.click(within(picker).getByRole('checkbox', { name: 'Read intelligence' }));
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(screen.getByTestId('office-save')).not.toBeDisabled(), { timeout: 5000 });
        const previewsBefore = rpcCalls('gov:preview_office_grants').length;
        // Someone else put warehouse:manage on the office in between.
        h.reads.set('gov_office_grants', () => editorRead({ branches: [{ id: 1, name: 'Executive', offices: [qmOffice({ named: ['qm:manage', 'warehouse:manage'] })] }] }));
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'gov:update_position') throw refused('The office changed while you saved it. Reload and try again.', { code: 'STALE_PREVIEW', status: 409 });
            if (action === 'gov:preview_office_grants') return { officeId: 10, live: true, seated: 1, members: [], saturated: false };
            return {};
        });
        fireEvent.click(screen.getByTestId('office-save'));
        expect(await screen.findByTestId('office-stale')).toBeInTheDocument();
        await waitFor(() => expect(document.querySelector('[data-grant-row="warehouse:manage"]')).not.toBeNull());
        expect(document.querySelector('[data-grant-row="intel:view"]')).not.toBeNull();
        await waitFor(() => expect(rpcCalls('gov:preview_office_grants').length).toBeGreaterThan(previewsBefore), { timeout: 5000 });
        // The next save sends the list as now read.
        h.rpc.mockImplementation(async (action: string) => (action === 'gov:preview_office_grants' ? { officeId: 10, live: true, seated: 1, members: [], saturated: false } : {}));
        await waitFor(() => expect(screen.getByTestId('office-save')).not.toBeDisabled(), { timeout: 5000 });
        fireEvent.click(screen.getByTestId('office-save'));
        await waitFor(() => expect(rpcCalls('gov:update_position').length).toBeGreaterThanOrEqual(2));
        expect((rpcCalls('gov:update_position').at(-1) as { baseNamed: string[] }).baseNamed.sort()).toEqual(['qm:manage', 'warehouse:manage']);
    });

    it('A name that reaches the editor only through an office is never offered for adding to an office', async () => {
        h.roleId = ORG_ROLE_DEPUTY;
        h.perms = new Set([...DEPUTY_ROLE_GRANTS]);
        h.officePerms = ['warehouse:manage'];
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        fireEvent.click(within(ed).getByTestId('office-add'));
        const picker = await screen.findByTestId('permission-picker');
        expect(Array.from(picker.querySelectorAll('[data-picker-option]')).map((el) => el.getAttribute('data-picker-option')).sort()).toEqual(['intel:view', 'qm:manage']);
    });

    it('after a 409 whose re-read shows the same office, the change is previewed again and Save comes back', async () => {
        render(<Console item="10" />);
        const ed = await screen.findByTestId('office-grant-editor', undefined, { timeout: 20_000 });
        fireEvent.click(within(ed).getByTestId('grant-remove'));
        await waitFor(() => expect(screen.getByTestId('office-save')).not.toBeDisabled(), { timeout: 5000 });
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'gov:update_position') throw refused('The office changed while you saved it. Reload and try again.', { code: 'STALE_PREVIEW', status: 409 });
            if (action === 'gov:preview_office_grants') return { officeId: 10, live: true, seated: 1, members: [], saturated: false };
            return {};
        });
        fireEvent.click(screen.getByTestId('office-save'));
        expect(await screen.findByTestId('office-stale')).toBeInTheDocument();
        await waitFor(() => expect(screen.getByTestId('office-save')).not.toBeDisabled(), { timeout: 5000 });
    });
});
