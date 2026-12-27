// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { fullPermissionMap } from '../api/services';
import { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } from '../lib/db/seeder';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { permissionSatisfied } from '../lib/permissionImplications';
import { timeBudget } from './helpers/timeBudget';

// Admin › Database Tools. Repair re-grants permissions and can seat an Admin; prune deletes
// history. They sat on admin:access — a seeded DISPATCHER default. They are owner-grade:
// admin:config:roles, which no seeded non-Admin role holds.
//
// The read-only check went with them: the whole tab is gated on admin:config:roles, so a check
// left on admin:access was an RPC a Dispatcher could still call with no screen that reaches
// it. The map and the tab now say the same thing, and the second half of this file proves it
// by driving the tab: every call it makes is one the map lets its viewer make, and a seeded
// Dispatcher sees no tab and passes the map for none of them.
//
// The check and repair STAY on admin:config:roles. The old prune is RETIRED: admin:data_purge replaces it.
// Slice 2 retired the tab itself: the check and repair are Home's Health check, the purge is Platform ›
// Data & maintenance.
const DB_TOOLS = ['admin:db:check', 'admin:db:repair'] as const;
const OWNER = 'admin:config:roles';
const PURGE = 'admin:data:purge';
const GATE: Record<(typeof DB_TOOLS)[number], string> = {
    'admin:db:check': OWNER,
    'admin:db:repair': OWNER,
};

describe('Database Tools — every action is owner-grade', () => {
    it.each(DB_TOOLS)('%s requires its owner-grade permission', (action) => {
        expect(fullPermissionMap[action]).toBe(GATE[action]);
    });

    it('those two are the whole admin:db family in the map; the prune is retired, deleting old records is admin:data_purge', () => {
        const family = Object.keys(fullPermissionMap).filter(k => k.startsWith('admin:db:')).sort();
        expect(family).toEqual([...DB_TOOLS].sort());
        expect(fullPermissionMap['admin:db:prune']).toBeUndefined();
        expect(fullPermissionMap['admin:data_purge']).toBe(PURGE);
        expect(fullPermissionMap['admin:data_purge_preview']).toBe(PURGE);
    });

    it.each([
        ['Client', CLIENT_DEFAULT_PERMS],
        ['Member', MEMBER_DEFAULT_PERMS],
        ['Dispatcher', DISPATCHER_DEFAULT_PERMS],
    ] as const)('a seeded %s cannot run any of them', (_role, perms) => {
        for (const action of DB_TOOLS) {
            expect(permissionSatisfied(perms, fullPermissionMap[action]), action).toBe(false);
        }
    });

    it('a seeded Dispatcher still holds admin:access — the old gate really was open to them', () => {
        expect(DISPATCHER_DEFAULT_PERMS).toContain('admin:access');
    });
});

// --- the console, driven -------------

const h = vi.hoisted(() => {
    const state = { held: new Set<string>(), calls: [] as string[], page: 'home' as string };
    const rpcAction = async (action: string) => {
        state.calls.push(action);
        if (action === 'admin:db:check') return [{ check: 'Users Missing Role', status: 'WARNING', count: 1, action: 'Repairable' }];
        if (action === 'admin:site_state' || action === 'admin:myrsi_link') return null;
        if (action === 'admin:db:repair') return { message: 'Repaired.' };
        if (action === 'admin:data_purge_preview') {
            return {
                target: 'operations', olderThanDays: 365, cutoff: '2025-10-03T00:00:00.000Z', count: 3, cascade: [], alsoGoes: [],
                survives: ['Commendations are kept'], members: 0, phrase: 'PURGE 3 OPS', overLimit: false,
            };
        }
        if (action === 'admin:data_purge') return { target: 'operations', olderThanDays: 365, confirmed: 3, deleted: 3 };
        return {};
    };
    const noop = () => undefined;
    return {
        state,
        data: {
            hydratedServiceRequests: [],
            rpcAction,
            refreshMainState: async () => undefined,
            refreshWiki: async () => undefined,
            orgMeta: { features: { finances: { enabled: true }, quartermaster: { enabled: true } } },
        },
        members: { roles: [], allUsers: [], members: [], onDutyCount: 0, dutyMode: 'availability' },
        notification: { addToast: noop, confirm: async () => true },
        modals: {
            openAdjustReputationModal: noop, openReputationHistoryModal: noop, openIssueEamModal: noop,
        },
        reads: {
            admin_data: {
                lastExportedAt: { state: 'ok', data: null },
            },
            console_home: { pages: [], needsHuman: { items: [], unavailable: [] }, areas: {} },
        } as Record<string, unknown>,
    };
});

vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied: holds } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 7, name: 'Jim Halloran', roleId: 4, permissions: [...h.state.held] },
            hasPermission: (p: string) => holds([...h.state.held], p),
        }),
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        editingServiceType: null, setActiveView: vi.fn(),
        consolePage: h.state.page, consoleItem: null, openConsole: (p: string) => { h.state.page = p; },
    }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => h.modals }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const answer = h.reads[q.split('&')[0]];
            if (answer === undefined) throw new Error(`no read for ${q}`);
            return answer;
        },
    },
}));

const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

afterEach(() => {
    cleanup();
    h.state.calls = [];
    h.state.page = 'home';
});

const LAZY = { timeout: 15_000 };

describe('the console and the map agree (Health check · Data & maintenance)', () => {
    it('an owner reaches every call, and each one is a call the map allows them', async () => {
        h.state.held = new Set([OWNER, PURGE]);
        render(React.createElement(AdminPanelView));
        fireEvent.click(await screen.findByRole('button', { name: 'Health check' }, LAZY));
        fireEvent.click(await screen.findByRole('button', { name: 'Repair' }, LAZY));
        await waitFor(() => expect(h.state.calls).toContain('admin:db:repair'));
        cleanup();

        h.state.page = 'platform.data';
        render(React.createElement(AdminPanelView));
        const purgePanel = await screen.findByTestId('purge-panel', undefined, LAZY);
        await waitFor(() => expect(h.state.calls).toContain('admin:data_purge_preview'));
        fireEvent.change(await within(purgePanel).findByLabelText(/to confirm/, undefined, LAZY), { target: { value: 'PURGE 3 OPS' } });
        fireEvent.click(within(purgePanel).getByRole('button', { name: 'Purge 3 records' }));
        await waitFor(() => expect(h.state.calls).toContain('admin:data_purge'));
        expect(screen.queryByTestId('reset-panel')).toBeNull();

        // vacuity: the console made every call in the family, and the purge's two — and the map lets this viewer make each.
        expect([...new Set(h.state.calls)].sort()).toEqual([...DB_TOOLS, 'admin:data_purge', 'admin:data_purge_preview', 'admin:saved_keys', 'admin:connection_keys', 'admin:site_state', 'admin:import_state'].sort());
        for (const action of new Set(h.state.calls)) {
            expect(permissionSatisfied([...h.state.held], fullPermissionMap[action]), action).toBe(true);
        }
    }, timeBudget(30_000));

    it('a seeded Dispatcher sees no Health check and no deletion floor, and the map allows them none of those calls', async () => {
        h.state.held = new Set(DISPATCHER_DEFAULT_PERMS);
        render(React.createElement(AdminPanelView));
        // vacuity: the console rendered for them (admin:access opens Analytics and Data & maintenance)
        expect(await screen.findByRole('navigation', { name: 'Admin console' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Health check' })).toBeNull();
        cleanup();
        h.state.page = 'platform.data';
        render(React.createElement(AdminPanelView));
        expect(await screen.findByTestId('full-export', undefined, LAZY)).toBeInTheDocument();
        expect(screen.queryByTestId('purge-panel')).toBeNull();
        expect(screen.queryByTestId('reset-panel')).toBeNull();
        for (const action of [...DB_TOOLS, 'admin:data_purge', 'admin:data_purge_preview']) {
            expect(permissionSatisfied([...h.state.held], fullPermissionMap[action]), action).toBe(false);
        }
        expect(h.state.calls).toEqual([]);
    });
});
