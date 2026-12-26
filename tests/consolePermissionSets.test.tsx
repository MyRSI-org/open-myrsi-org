import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import { CANVAS_NOW, OWNER_PERMISSIONS, canvasHome, pageMeta } from './fixtures/consoleCanvasOrg';
import {
    ALUKO, DEPUTY_CATALOGUE, OKONKWO, PEOPLE_MEMBERS, PEOPLE_OWNER_EXTRA, PEOPLE_RANKS, PEOPLE_ROLES, PEOPLE_UNITS, PEOPLE_USERS, SET,
    canvasRoleDetails, canvasRolePreview, canvasRoleTest, canvasRolesOverview,
} from './fixtures/consolePeopleCanvas';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import type { RoleDetails, RoleEditorPermission, RolePermissionsPreview } from '../types';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Pinned.
//   - A custom set may be deleted, a refusal said in the server's words.
//   - the editor: the running diff (JUST ADDED / JUST REMOVED), the rail from `admin:preview_role_permissions` (effects,
//     the blast radius in NAMED people, the zero-holder line), the test on one member (`admin:test_role_change`),
//     "Save — affects {n}" against the loaded baseVersion; STALE_PREVIEW and ZERO_HOLDER said in words;
//   - the escalation guard as the server has it: a non-Admin editor is offered only the grants their own set holds
//     exactly, a set at or above their own is read-only in words, and the server's refusal is said in its words;
//   - An overview or a set that could not be read says so with Try again — never an empty list or "not found".
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    roleId: 4,
    reads: new Map<string, () => unknown>(),
    members: {} as Record<string, unknown>,
    data: {} as Record<string, unknown>,
    getRolesOverview: vi.fn<() => Promise<unknown>>(),
    getRoleDetails: vi.fn<(id: number) => Promise<unknown>>(),
    previewRolePermissions: vi.fn<(id: number, perms: string[]) => Promise<unknown>>(),
    testRoleChange: vi.fn<(id: number, perms: string[], target: number) => Promise<unknown>>(),
    updateRolePermissions: vi.fn<(id: number, perms: string[], baseVersion: string) => Promise<unknown>>(),
    deleteRole: vi.fn<(id: number) => Promise<unknown>>(),
    addRole: vi.fn(async () => undefined),
    updateRole: vi.fn(async () => undefined),
    addToast: vi.fn(),
    confirm: vi.fn<(opts: Record<string, unknown>) => Promise<boolean>>(),
    formatDate: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => `D(${String(s ?? '')})`, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const answer = h.reads.get(q) ?? h.reads.get(q.split('&')[0]);
            if (!answer) throw new Error(`no read for ${q}`);
            return answer();
        },
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 107, name: 'Jim Halloran', roleId: h.roleId, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '' },
        discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {}, starCommsConfig: { configured: false },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: () => undefined }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => ({ debriefLockDays: 14 }) }));

// The first render loads the People area's lazy chunk: on a loaded machine it can take longer than vitest's 5 s.
vi.setConfig({ testTimeout: timeBudget(30_000) });

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;
const { CLIENT_SET_SENTENCE } = await import('../components/views/admin/console/people/SetsPage');

function Console({ item = null }: { item?: string | null }) {
    const page: ConsolePageId = 'people.sets';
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
const grid = () => screen.findByTestId('set-grid', undefined, { timeout: 20_000 });
const rail = () => screen.getByTestId('set-rail');
const card = (label: string) => screen.getByText(label, { selector: '[id$="-label"]' }).closest('label, div') as HTMLElement;
const box = (label: string) => screen.queryByRole('checkbox', { name: label });

/** The Comms Officer set, as a non-Admin editor on the Deputy set would open it. */
const commsDetails = (): RoleDetails => ({
    role: { id: SET.comms, organization_id: 'org-canvas', name: 'Comms Officer', description: 'Announcements, EAM, Discord', is_system: false, permissions: ['admin:config:notices', 'admin:broadcast:eam'] },
    allPermissions: DEPUTY_CATALOGUE, clientRoleId: SET.client, holderCount: 1, holders: [{ id: 106, label: 'Ana Okonkwo' }], moreHolders: 0, baseVersion: 'v-comms', lock: null,
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CANVAS_NOW);
    window.history.replaceState({}, '', '/');
    h.perms = new Set([...OWNER_PERMISSIONS, ...PEOPLE_OWNER_EXTRA]);
    h.roleId = SET.admin;
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('people.sets', 'admin:config:roles'),
    }));
    h.getRolesOverview.mockReset();
    h.getRolesOverview.mockImplementation(async () => canvasRolesOverview());
    h.getRoleDetails.mockReset();
    h.getRoleDetails.mockImplementation(async (id: number) => (id === SET.comms ? commsDetails() : canvasRoleDetails(id === SET.client ? SET.client : SET.deputy)));
    h.previewRolePermissions.mockReset();
    h.previewRolePermissions.mockImplementation(async () => canvasRolePreview());
    h.testRoleChange.mockReset();
    h.testRoleChange.mockImplementation(async () => canvasRoleTest());
    h.updateRolePermissions.mockReset();
    h.updateRolePermissions.mockResolvedValue({ affectedCount: 2, baseVersion: 'v-deputy-2' });
    h.deleteRole.mockReset();
    h.deleteRole.mockResolvedValue(undefined);
    h.addToast.mockClear();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.data = {
        orgMeta: { features: {}, memberCount: 412, memberLimit: 500, clientRoleId: SET.client },
        governmentsFeatureConfig: { enabled: false },
        rpcAction: vi.fn(async () => ({})),
        refreshMainState: vi.fn(async () => undefined),
    };
    h.members = {
        allUsers: PEOPLE_USERS, members: PEOPLE_MEMBERS, units: PEOPLE_UNITS, ranks: PEOPLE_RANKS, roles: PEOPLE_ROLES, clientRoleId: SET.client,
        rosterState: 'loaded', dutyMode: 'availability',
        getRolesOverview: h.getRolesOverview, getRoleDetails: h.getRoleDetails, previewRolePermissions: h.previewRolePermissions,
        testRoleChange: h.testRoleChange, updateRolePermissions: h.updateRolePermissions, deleteRole: h.deleteRole, addRole: h.addRole, updateRole: h.updateRole,
    };
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('Permission sets — the list (1h)', () => {
    const rows = async () => {
        const table = await screen.findByRole('table', { name: 'Permission sets' }, { timeout: 20_000 });
        return within(table).getAllByRole('row').slice(1);
    };

    it('Admin first, the org’s own sets, the built-in ones, the Client set last and locked with ’s sentence; no Owner', async () => {
        render(<Console />);
        const r = await rows();
        expect(r.map((x) => x.querySelector('.font-semibold')?.textContent)).toEqual(['Admin', 'Deputy', 'Comms Officer', 'Dispatcher', 'Member', 'Client']);
        const client = r[5];
        expect(client).toHaveTextContent('System · locked');
        expect(client).toHaveTextContent(CLIENT_SET_SENTENCE);
        expect(client).toHaveTextContent('6 fixed');
        expect(within(client).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['See what Client can do']);
        expect(r[0]).toHaveTextContent('47 of 47');
        expect(r.filter((x) => /System(?! ·)/.test(x.textContent ?? '')).length).toBe(3);
        expect(document.body.textContent).not.toMatch(/\bOwner\b|billing integrity/i);
    });

    /** The overview with nobody on Comms Officer: the one set of the canvas that may go. */
    const commsEmpty = () => {
        const o = canvasRolesOverview();
        return { ...o, roles: o.roles.map((r) => (r.id === SET.comms ? { ...r, holderCount: 0 } : r)) };
    };

    it('a system set can be edited and renamed, never deleted; a custom set nobody holds can be deleted', async () => {
        h.getRolesOverview.mockImplementation(async () => commsEmpty());
        render(<Console />);
        await rows();
        for (const name of ['Admin', 'Dispatcher', 'Member']) {
            expect(screen.getByRole('button', { name: `Edit ${name}'s permissions` })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: `Rename ${name}` })).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: `Delete ${name}` })).toBeNull();
        }
        expect(screen.getByRole('button', { name: 'Delete Comms Officer' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: "Edit Client's permissions" })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Rename Client' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: "Edit Deputy's permissions" }));
        await waitFor(() => expect(where()).toBe(`admin:people.sets:${SET.deputy}`));
    });

    it('Delete asks, then deletes a set nobody holds; a refusal the server still makes is said in its words', async () => {
        h.getRolesOverview.mockImplementation(async () => commsEmpty());
        render(<Console />);
        await rows();
        fireEvent.click(screen.getByRole('button', { name: 'Delete Comms Officer' }));
        await waitFor(() => expect(h.deleteRole).toHaveBeenCalledWith(SET.comms));
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Delete Comms Officer?', message: 'The set goes for good. Nobody holds it, so nobody loses anything.' });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Permission set deleted', null, '', { variant: 'success' }));

        // Somebody was given the set after the list was read: the server refuses, in its words.
        h.deleteRole.mockRejectedValueOnce(refused('Move its 1 member to another permission set first.'));
        fireEvent.click(screen.getByRole('button', { name: 'Delete Comms Officer' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Not deleted', null, '', { variant: 'error', description: 'Move its 1 member to another permission set first.' }));
    });

    it('a held set says its delete is blocked on its row, before any click, with the way out beside it; no Delete', async () => {
        render(<Console />);
        const r = await rows();
        const deputy = r.find((x) => x.querySelector('.font-semibold')?.textContent === 'Deputy') as HTMLElement;
        const comms = r.find((x) => x.querySelector('.font-semibold')?.textContent === 'Comms Officer') as HTMLElement;
        expect(within(deputy).getByTestId('set-delete-blocked')).toHaveTextContent('Blocked. 2 members hold Deputy.');
        expect(within(comms).getByTestId('set-delete-blocked')).toHaveTextContent('Blocked. 1 member holds Comms Officer.');
        expect(within(comms).getByRole('button', { name: 'Move 1 holder in the roster' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Delete Deputy' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Delete Comms Officer' })).toBeNull();
        // A system set is never deleted, so never "blocked".
        for (const x of r.filter((y) => /System/.test(y.textContent ?? ''))) expect(within(x).queryByTestId('set-delete-blocked')).toBeNull();
        // The way out: Members, filtered to the set (the roster as Members draws it).
        h.members = { ...h.members, shiftFor: () => null, dutyMode: 'off', refreshRoster: async () => undefined, usersMeta: { cap: 1000, returned: 412, saturated: false, oldestIncludedAt: null } };
        fireEvent.click(within(deputy).getByRole('button', { name: 'Move 2 holders in the roster' }));
        await waitFor(() => expect(where()).toBe('admin:people.members:'));
        await screen.findByTestId('members-roster', undefined, { timeout: 20_000 });
        expect(screen.getByText('R. Okonkwo')).toBeInTheDocument();
        expect(screen.getByText('T. Aluko')).toBeInTheDocument();
        expect(screen.queryByText('Mira Kovač')).toBeNull();
        expect(h.confirm).not.toHaveBeenCalled();
        expect(h.deleteRole).not.toHaveBeenCalled();
    });

    it('a viewer who cannot open Members is told the block, with no way out offered', async () => {
        h.perms = new Set([...OWNER_PERMISSIONS, ...PEOPLE_OWNER_EXTRA].filter((p) => p !== 'admin:view:roster'));
        render(<Console />);
        const r = await rows();
        const deputy = r.find((x) => x.querySelector('.font-semibold')?.textContent === 'Deputy') as HTMLElement;
        expect(within(deputy).getByTestId('set-delete-blocked')).toHaveTextContent('Blocked. 2 members hold Deputy.');
        expect(within(deputy).queryByRole('button', { name: /holders in the roster/ })).toBeNull();
    });

    it('an overview that could not be read is "Couldn’t read this." with Try again — never an empty list', async () => {
        h.getRolesOverview.mockRejectedValueOnce(refused('Could not check who holds these permissions.'));
        render(<Console />);
        const status = await screen.findByText("Couldn't read this.", undefined, { timeout: 20_000 });
        expect(screen.queryByText('No permission sets yet.')).toBeNull();
        fireEvent.click(within(status.closest('[data-console-unavailable]') as HTMLElement).getByRole('button', { name: 'Try again' }));
        expect(await screen.findByRole('table', { name: 'Permission sets' })).toBeInTheDocument();
    });
});

describe('The set editor — a permission a ticked rung already gives', () => {
    // The catalogue's own words (lib/db/system.ts).
    const INTEL: RoleEditorPermission[] = [
        { id: 31, name: 'intel:view', description: 'View Intelligence Hub', category: 'Intelligence' },
        { id: 32, name: 'intel:manage', description: 'Manage/Delete Reports', category: 'Intelligence' },
        { id: 33, name: 'intel:verify', description: 'Accept and review intel', category: 'Intelligence' },
    ];
    const deputyWith = (permissions: string[]): RoleDetails => {
        const d = canvasRoleDetails(SET.deputy);
        return { ...d, role: { ...d.role, permissions }, allPermissions: [...DEPUTY_CATALOGUE, ...INTEL] };
    };
    const included = (label: string) => within(card(label)).queryByText(/^Included in /)?.textContent ?? null;

    it('Manage ticked and Verify not: the Verify card says Manage includes it, follows the draft, and the grant is never written', async () => {
        h.getRoleDetails.mockImplementation(async () => deputyWith(['admin:view:roster', 'intel:manage']));
        render(<Console item={String(SET.deputy)} />);
        await grid();
        expect(included('Accept and review intel')).toBe('Included in Manage/Delete Reports');
        expect(included('View Intelligence Hub')).toBe('Included in Manage/Delete Reports');
        expect(box('Accept and review intel')).not.toBeChecked();
        expect(box('Accept and review intel')).toHaveAccessibleDescription('intel:verify Included in Manage/Delete Reports');
        // A permission granted itself, or one nothing ticked gives, carries no line.
        expect(included('Manage/Delete Reports')).toBeNull();
        expect(included('Read the member roster')).toBeNull();
        expect(included('Ban members')).toBeNull();

        // Verify ticked too: its card states its own grant; the read names the first rung held, as the rail does.
        fireEvent.click(box('Accept and review intel') as HTMLElement);
        expect(included('Accept and review intel')).toBeNull();
        expect(included('View Intelligence Hub')).toBe('Included in Accept and review intel');

        // Both unticked: nothing gives it any more, and the cards say nothing.
        fireEvent.click(box('Accept and review intel') as HTMLElement);
        fireEvent.click(box('Manage/Delete Reports') as HTMLElement);
        expect(included('Accept and review intel')).toBeNull();
        expect(included('View Intelligence Hub')).toBeNull();
        expect(box('Accept and review intel')).toHaveAccessibleDescription('intel:verify');
    });

    it('a set at or above the editor’s own (read-only) says it too: the line is a fact about the set, not an offer', async () => {
        h.getRoleDetails.mockImplementation(async () => deputyWith(['admin:view:roster', 'intel:manage']));
        h.roleId = SET.comms;
        h.previewRolePermissions.mockImplementation(async () => canvasRolePreview({ escalation: { refused: true, reason: 'tier', permissions: [] } } as Partial<RolePermissionsPreview>));
        render(<Console item={String(SET.deputy)} />);
        await grid();
        await screen.findByTestId('set-tier-locked');
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
        expect(included('Accept and review intel')).toBe('Included in Manage/Delete Reports');
    });
});

describe('The set editor — the running diff and the rail from the server (1h)', () => {
    const changeDeputy = async () => {
        render(<Console item={String(SET.deputy)} />);
        await grid();
        fireEvent.click(box('Ban members') as HTMLElement);
        fireEvent.click(box('Send an emergency message') as HTMLElement);
        await waitFor(() => expect(within(rail()).getByRole('button', { name: 'Save · affects 2' })).toBeEnabled());
    };

    it('the grid by category in the catalogue’s words; JUST ADDED and JUST REMOVED; the preview asked for this draft', async () => {
        render(<Console item={String(SET.deputy)} />);
        const g = await grid();
        expect(within(g).getAllByRole('heading', { level: 3 }).map((x) => x.textContent)).toEqual(['People', 'Broadcast', 'Maintenance']);
        // The permission list filters on the kit FilterBar, over the grid (never a box in the title row).
        const bar = within(g).getByRole('search', { name: 'Filter permissions' });
        fireEvent.change(within(bar).getByRole('searchbox'), { target: { value: 'roster' } });
        expect(within(g).getByText('admin:view:roster')).toBeInTheDocument();
        expect(within(g).queryByText('Delete old records')).toBeNull();
        fireEvent.change(within(bar).getByRole('searchbox'), { target: { value: '' } });
        expect(within(card('Read the member roster')).getByText('admin:view:roster')).toBeInTheDocument();
        expect(within(card('Delete old records')).getByRole('img', { name: 'Deletes records for good' })).toBeInTheDocument();
        expect(within(rail()).getByText('Nothing changed yet')).toBeInTheDocument();
        expect(within(rail()).getByRole('button', { name: 'Save' })).toBeDisabled();

        fireEvent.click(box('Ban members') as HTMLElement);
        fireEvent.click(box('Send an emergency message') as HTMLElement);
        expect(within(card('Ban members')).getByText('Just added')).toBeInTheDocument();
        expect(within(card('Send an emergency message')).getByText('Just removed')).toBeInTheDocument();
        await waitFor(() => expect(h.previewRolePermissions).toHaveBeenCalledWith(SET.deputy, ['admin:config:notices', 'admin:user:ban', 'admin:user:update', 'admin:view:clients', 'admin:view:roster']));
    });

    it('the rail says who gains and loses, the blast radius in named people, who would be left, and the test on one member', async () => {
        await changeDeputy();
        const r = rail();
        expect(r).toHaveTextContent('You changed 2 things');
        expect(r).toHaveTextContent('R. Okonkwo and T. Aluko gain it.');
        expect(r).toHaveTextContent('R. Okonkwo and T. Aluko lose it. Ana Okonkwo (Comms Officer) still holds it.');
        const blast = within(r).getByTestId('set-blast-radius');
        expect(blast).toHaveTextContent('2 members affected on save');
        expect(within(blast).getByText('R. Okonkwo')).toBeInTheDocument();
        expect(within(blast).getByText('T. Aluko')).toBeInTheDocument();
        expect(within(r).getByTestId('set-zero-holder')).toHaveTextContent("Every permission you're removing is still held by someone else.");
        await waitFor(() => expect(h.testRoleChange).toHaveBeenCalledWith(SET.deputy, expect.any(Array), OKONKWO));
        const results = await within(r).findByTestId('set-test-results');
        expect(within(results).getAllByRole('listitem').map((x) => x.textContent)).toEqual([
            'Ban membersafter save', 'Send an emergency messagewas yes', 'Delete old recordsnever',
        ]);
        fireEvent.change(within(r).getByRole('combobox', { name: 'Member to test' }), { target: { value: String(ALUKO) } });
        await waitFor(() => expect(h.testRoleChange).toHaveBeenLastCalledWith(SET.deputy, expect.any(Array), ALUKO));
    });

    // While the office line was read, each row names the offices that still give it and until when, and a permission the
    // set loses but an office gives is kept, never "was yes"; an unread line says so in words.
    it('Test it on someone names "granted by office X until <date>", keeps what an office gives, and says when it could not tell', async () => {
        const base = canvasRoleTest();
        const qm = { id: 2, name: 'Quartermaster-General', until: '2027-03-12T00:00:00Z' };
        h.testRoleChange.mockImplementation(async () => ({
            ...base,
            officeLine: 'on',
            results: base.results.map((x) => (x.permission === 'admin:broadcast:eam' ? { ...x, offices: [qm] } : x.permission === 'admin:data:purge' ? { ...x, offices: [{ id: 5, name: 'Herald', until: null }] } : { ...x, offices: [] })),
        }));
        await changeDeputy();
        const results = await within(rail()).findByTestId('set-test-results');
        expect(within(results).getAllByRole('listitem').map((x) => x.textContent)).toEqual([
            'Ban membersafter save',
            'Send an emergency messagean office keeps itGranted by office Quartermaster-General until D(2027-03-12T00:00:00Z)',
            'Delete old recordsfrom an officeGranted by office Herald',
        ]);
        expect(within(results).getAllByRole('listitem')[1].querySelector('i')?.className).toContain('text-ok');
        cleanup();
        h.testRoleChange.mockImplementation(async () => ({ ...base, officeLine: 'unavailable' }));
        await changeDeputy();
        const unread = await within(rail()).findByTestId('set-test-office-unread');
        expect(unread).toHaveTextContent("Couldn't check what their offices give them, so this is their permission set's answer alone.");
        expect(within(rail()).getByTestId('set-test-results')).toHaveTextContent('Send an emergency messagewas yes');
        expect(within(rail()).queryByTestId('set-test-office')).toBeNull();
    });

    // Sweep (gov-readings): a permission the set gives that an office already gives gains the member nothing, so it never
    // says "after save"; an office's hyphenated name is kept whole on a phone.
    it('a gain an office already gives says so, never "after save"; a hyphenated office name never breaks at its hyphen', async () => {
        const base = canvasRoleTest();
        const qm = { id: 2, name: 'Quartermaster-General', until: null };
        h.testRoleChange.mockImplementation(async () => ({
            ...base,
            officeLine: 'on',
            results: base.results.map((x) => (x.permission === 'admin:user:ban' ? { ...x, offices: [qm] } : { ...x, offices: [] })),
        }));
        await changeDeputy();
        const results = await within(rail()).findByTestId('set-test-results');
        const gain = within(results).getAllByRole('listitem')[0];
        expect(gain.textContent).toBe('Ban membersalready from an officeGranted by office Quartermaster-General');
        expect(gain.textContent).not.toContain('after save');
        const whole = within(gain).getByText('Quartermaster-General');
        expect(whole.tagName).toBe('SPAN');
        expect(whole.className).toContain('whitespace-nowrap');
    });

    // Sweep (gov-readings): offices are drawn only while the line was read ('on'); rows that carry offices under 'off' or
    // 'unavailable' draw none and keep the set's own words.
    it('a row that carries offices draws none while the office line is off or unavailable', async () => {
        const base = canvasRoleTest();
        const qm = { id: 2, name: 'Quartermaster-General', until: null };
        for (const officeLine of ['off', 'unavailable'] as const) {
            h.testRoleChange.mockImplementation(async () => ({ ...base, officeLine, results: base.results.map((x) => ({ ...x, offices: [qm] })) }));
            await changeDeputy();
            const results = await within(rail()).findByTestId('set-test-results');
            expect(within(results).queryByTestId('set-test-office')).toBeNull();
            expect(results).not.toHaveTextContent('Quartermaster');
            expect(results).toHaveTextContent('Send an emergency messagewas yes');
            cleanup();
        }
    });

    it('Save sends the draft against the version it loaded, says how many it changed for, and reads the set again', async () => {
        await changeDeputy();
        const before = h.getRoleDetails.mock.calls.length;
        fireEvent.click(within(rail()).getByRole('button', { name: 'Save · affects 2' }));
        await waitFor(() => expect(h.updateRolePermissions).toHaveBeenCalledTimes(1));
        const [id, perms, version] = h.updateRolePermissions.mock.calls[0];
        expect([id, [...perms].sort(), version]).toEqual([SET.deputy, ['admin:config:notices', 'admin:user:ban', 'admin:user:update', 'admin:view:clients', 'admin:view:roster'], 'v-deputy-1']);
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Permission set saved', null, '', { variant: 'success', description: 'It changed for 2 members, at once.' }));
        await waitFor(() => expect(h.getRoleDetails.mock.calls.length).toBeGreaterThan(before));
    });

    it('STALE_PREVIEW is said in words, and Load it again reads the set again', async () => {
        h.updateRolePermissions.mockRejectedValueOnce(refused('This role changed since you loaded it.', { code: 'STALE_PREVIEW' }));
        await changeDeputy();
        fireEvent.click(within(rail()).getByRole('button', { name: 'Save · affects 2' }));
        const alert = await within(rail()).findByRole('alert');
        expect(alert).toHaveTextContent('This permission set changed while you were editing. Load it again to see the change, then make yours.');
        const before = h.getRoleDetails.mock.calls.length;
        fireEvent.click(within(alert).getByRole('button', { name: 'Load it again' }));
        await waitFor(() => expect(h.getRoleDetails.mock.calls.length).toBe(before + 1));
    });

    it('a set that moved on the server since it was loaded is said before the click: no save, Load it again', async () => {
        // Another officer saved Deputy after this editor read it: the server's preview is of THAT set (its version and
        // a diff that is not this draft's). Before, Save stayed off for good with no word why.
        h.previewRolePermissions.mockImplementation(async () => canvasRolePreview({
            baseVersion: 'v-deputy-2',
            grants: { added: [DEPUTY_CATALOGUE[3]], removed: [DEPUTY_CATALOGUE[6], DEPUTY_CATALOGUE[0]] },
        }));
        render(<Console item={String(SET.deputy)} />);
        await grid();
        fireEvent.click(box('Ban members') as HTMLElement);
        fireEvent.click(box('Send an emergency message') as HTMLElement);
        const alert = await within(rail()).findByRole('alert');
        expect(alert).toHaveTextContent('This permission set changed while you were editing. Load it again to see the change, then make yours.');
        expect(within(rail()).getByRole('button', { name: /^Save/ })).toBeDisabled();
        expect(within(rail()).queryByTestId('set-blast-radius')).toBeNull();
        const before = h.getRoleDetails.mock.calls.length;
        fireEvent.click(within(alert).getByRole('button', { name: 'Load it again' }));
        await waitFor(() => expect(h.getRoleDetails.mock.calls.length).toBe(before + 1));
        expect(h.updateRolePermissions).not.toHaveBeenCalled();
    });

    it('ZERO_HOLDER from the save names what nobody would have', async () => {
        h.updateRolePermissions.mockRejectedValueOnce(refused('Nobody would hold it.', {
            code: 'ZERO_HOLDER', permissions: [{ name: 'admin:broadcast:eam', description: 'Send an emergency message' }],
        }));
        await changeDeputy();
        fireEvent.click(within(rail()).getByRole('button', { name: 'Save · affects 2' }));
        expect(await within(rail()).findByRole('alert')).toHaveTextContent('Nobody else would have Send an emergency message. Give it to another permission set first.');
    });

    it('a draft that would leave a permission with nobody is said before the click, and cannot be saved', async () => {
        h.previewRolePermissions.mockImplementation(async () => canvasRolePreview({
            zeroHolder: { refused: true, permissions: [{ name: 'admin:broadcast:eam', description: 'Send an emergency message' }] },
        }));
        render(<Console item={String(SET.deputy)} />);
        await grid();
        fireEvent.click(box('Ban members') as HTMLElement);
        fireEvent.click(box('Send an emergency message') as HTMLElement);
        const zero = await within(rail()).findByTestId('set-zero-holder');
        await waitFor(() => expect(zero).toHaveTextContent('Nobody else would have Send an emergency message. Give it to another permission set first'));
        expect(within(rail()).getByRole('button', { name: 'Save · affects 2' })).toBeDisabled();
    });

    it('the blast radius names six, then "and {n} more" opens the rest; past the server’s list it says how many more', async () => {
        const many = PEOPLE_MEMBERS.slice(10, 18).map((m) => ({ id: m.id, label: m.name }));
        h.previewRolePermissions.mockImplementation(async () => canvasRolePreview({
            grants: { added: [DEPUTY_CATALOGUE[3]], removed: [] },
            affected: { count: 48, members: many, more: 40 },
        }));
        render(<Console item={String(SET.deputy)} />);
        await grid();
        fireEvent.click(box('Ban members') as HTMLElement);
        const blast = await within(rail()).findByTestId('set-blast-radius');
        await waitFor(() => expect(within(blast).getAllByRole('listitem')).toHaveLength(6));
        fireEvent.click(within(blast).getByRole('button', { name: 'and 2 more' }));
        expect(within(blast).getAllByRole('listitem')).toHaveLength(8);
        expect(blast).toHaveTextContent('and 40 more past the first 8.');
    });

    it('Discard puts the draft back; a category’s All gives every permission there', async () => {
        render(<Console item={String(SET.deputy)} />);
        await grid();
        fireEvent.click(screen.getByRole('button', { name: 'Give every Maintenance permission you can' }));
        expect(box('Delete old records')).toBeChecked();
        expect(box('Export and import the wiki')).toBeChecked();
        expect(within(rail()).getByText('You changed 2 things')).toBeInTheDocument();
        fireEvent.click(within(rail()).getByRole('button', { name: 'Discard' }));
        expect(box('Delete old records')).not.toBeChecked();
        expect(within(rail()).getByText('Nothing changed yet')).toBeInTheDocument();
    });
});

describe('The set editor — the escalation guard is the server’s, and the editor offers only what it allows', () => {
    it('a non-Admin editor is offered only the grants their own set holds exactly', async () => {
        h.roleId = SET.deputy;
        render(<Console item={String(SET.comms)} />);
        await grid();
        await waitFor(() => expect(box('Read the member roster')).not.toBeNull());
        expect(h.getRoleDetails).toHaveBeenCalledWith(SET.deputy);
        // On the set already: theirs to keep or remove.
        expect(box('Post announcements')).toBeChecked();
        // Their own set holds these exactly: offered.
        expect(box('Edit member records')).not.toBeChecked();
        // Their own set lacks these: no box, said in words.
        for (const lacking of ['Ban members', 'Delete old records', 'Change a member’s permission set']) {
            expect(box(lacking)).toBeNull();
            expect(card(lacking)).toHaveTextContent("Your own set doesn't have this, so you can't give it.");
        }
    });

    it('the server’s escalation answer on a draft is said, and the draft cannot be saved', async () => {
        h.roleId = SET.deputy;
        // Previews of the Comms Officer set carry ITS version (a preview of a set that moved is said differently, below).
        h.previewRolePermissions.mockImplementation(async (_id: number, perms: string[]) => (perms.includes('admin:user:update')
            ? canvasRolePreview({ baseVersion: 'v-comms', escalation: { refused: true, reason: 'not_held', permissions: ['admin:user:update'] } } as Partial<RolePermissionsPreview>)
            : canvasRolePreview({ baseVersion: 'v-comms', grants: { added: [], removed: [] }, effects: [], affected: { count: 0, members: [], more: 0 } })));
        render(<Console item={String(SET.comms)} />);
        await grid();
        await waitFor(() => expect(box('Edit member records')).not.toBeNull());
        h.previewRolePermissions.mockImplementation(async () => canvasRolePreview({
            baseVersion: 'v-comms',
            grants: { added: [DEPUTY_CATALOGUE[2]], removed: [] },
            escalation: { refused: true, reason: 'not_held', permissions: ['admin:user:update'] },
        } as Partial<RolePermissionsPreview>));
        fireEvent.click(box('Edit member records') as HTMLElement);
        await waitFor(() => expect(rail()).toHaveTextContent('You can’t give a permission your own set doesn’t have: Edit member records.'));
        expect(within(rail()).getByRole('button', { name: /^Save/ })).toBeDisabled();
    });

    it('a set at or above the editor’s own is read-only, said in words', async () => {
        h.roleId = SET.deputy;
        h.previewRolePermissions.mockImplementation(async () => canvasRolePreview({ escalation: { refused: true, reason: 'tier', permissions: [] } } as Partial<RolePermissionsPreview>));
        render(<Console item={String(SET.comms)} />);
        await grid();
        expect(await screen.findByTestId('set-tier-locked')).toHaveTextContent("This set is at or above your own, so you can't change it. Someone on a higher set can.");
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /Give every/ })).toBeNull();
    });

    it('a save the server refuses on its guard is said in the server’s words', async () => {
        h.updateRolePermissions.mockRejectedValueOnce(refused('You can’t give a permission your own role doesn’t hold.'));
        render(<Console item={String(SET.deputy)} />);
        await grid();
        fireEvent.click(box('Ban members') as HTMLElement);
        fireEvent.click(box('Send an emergency message') as HTMLElement);
        const save = await within(rail()).findByRole('button', { name: 'Save · affects 2' });
        await waitFor(() => expect(save).toBeEnabled());
        fireEvent.click(save);
        expect(await within(rail()).findByRole('alert')).toHaveTextContent(/^You can’t give a permission your own role doesn’t hold\.$/);
    });
});

describe('The set editor — the Client set and a set that could not be read', () => {
    it('the Client set is read-only by its ROLE ID, in one sentence, showing only what it holds', async () => {
        render(<Console item={String(SET.client)} />);
        await grid();
        expect(screen.getByTestId('client-set-locked')).toHaveTextContent('Nothing here can be changed. Client holds this permission and never any other.');
        expect(screen.getByText(CLIENT_SET_SENTENCE)).toBeInTheDocument();
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
        expect(screen.getByText('Read the member roster')).toBeInTheDocument();
        expect(screen.queryByText('Ban members')).toBeNull();
        expect(screen.queryByTestId('set-rail')).toBeNull();
        expect(h.previewRolePermissions).not.toHaveBeenCalled();
    });

    it('locked by the Client ROLE ID even when the server’s lock flag is missing', async () => {
        h.getRoleDetails.mockImplementation(async () => ({ ...canvasRoleDetails(SET.client), lock: null }));
        render(<Console item={String(SET.client)} />);
        await grid();
        expect(screen.getByTestId('client-set-locked')).toBeInTheDocument();
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    });

    it('a set that could not be read says the server’s words with Try again and the way back — never "not found"', async () => {
        h.getRoleDetails.mockRejectedValueOnce(refused('Could not check who holds these permissions.'));
        render(<Console item={String(SET.deputy)} />);
        expect(await screen.findByText('Could not check who holds these permissions.', undefined, { timeout: 20_000 })).toBeInTheDocument();
        expect(screen.queryByText(/not found/i)).toBeNull();
        expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await grid();
        expect(screen.queryByText('Could not check who holds these permissions.')).toBeNull();
    });

    it('a refusal with no words of its own is said in the page’s, and All permission sets goes back', async () => {
        h.getRoleDetails.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        render(<Console item={String(SET.deputy)} />);
        expect(await screen.findByText('Couldn’t read this permission set.', undefined, { timeout: 20_000 })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'All permission sets' }));
        await waitFor(() => expect(where()).toBe('admin:people.sets:'));
    });
});
