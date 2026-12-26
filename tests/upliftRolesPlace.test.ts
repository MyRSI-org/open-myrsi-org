// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import React from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import ts from 'typescript';
import {
    ROLES_SETTING_PLACE, EAM_PERMISSION_LABEL, EMERGENCY_PERMISSION, ROLES_AUDIENCE, EMERGENCY_SENDERS_BODY,
} from '../lib/db/uplift/steps/roles';
import { labelForView } from '../lib/navManifest';
import { placeOf } from '../lib/adminConsole/pages';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The place the emergency-alert notice names is the place the grant IS, in the words the admin
// will see there.
// =============================================================================
// ROLES_SETTING_PLACE and EAM_PERMISSION_LABEL are written into a FROZEN release_notices row for every org. If the editor moves again, or the
// permission is renamed again, every admin's notice points at nothing for good. So this walks the words through the RENDERED console, as a
// holder of the notice's audience permission and nothing else: the nav item's label (lib/navManifest.ts labelForView) › the rail's area › its
// page › a permission set (its key: "Edit {set}'s permissions") › the permission's checkbox, named by its catalogue description, and reads
// that description out of the code catalogue (lib/db/system.ts GLOBAL_PERMISSIONS, which repairDatabase syncs onto every org's `permissions`
// rows) through the TypeScript AST — the catalogue is data in the source, not a word to grep for.

/** GLOBAL_PERMISSIONS, as data: every `{ name, description, category }` literal in the array. */
function globalPermissions(): Array<{ id: number; name: string; description: string; category: string }> {
    const file = join(__dirname, '..', 'lib/db/system.ts');
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    let found: ts.ArrayLiteralExpression | null = null;
    const visit = (n: ts.Node): void => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'GLOBAL_PERMISSIONS'
            && n.initializer && ts.isArrayLiteralExpression(n.initializer)) found = n.initializer;
        else ts.forEachChild(n, visit);
    };
    visit(sf);
    if (!found) throw new Error('GLOBAL_PERMISSIONS was not found in lib/db/system.ts');
    const out: Array<{ id: number; name: string; description: string; category: string }> = [];
    (found as ts.ArrayLiteralExpression).elements.forEach((el, i) => {
        if (!ts.isObjectLiteralExpression(el)) return;
        const prop = (key: string): string => {
            const p = el.properties.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && ts.isIdentifier(x.name) && x.name.text === key);
            return p && ts.isStringLiteral(p.initializer) ? p.initializer.text : '';
        };
        out.push({ id: i + 1, name: prop('name'), description: prop('description'), category: prop('category') });
    });
    return out;
}
const CATALOGUE = globalPermissions();

const h = vi.hoisted(() => {
    const roles = [
        { id: 11, name: 'Client', description: '', is_system: true, permissions: [] as string[] },
        { id: 13, name: 'Dispatcher', description: '', is_system: true, permissions: [] as string[] },
    ];
    const state = {
        held: new Set<string>(),
        catalogue: [] as unknown[],
    };
    const getRoleDetails = async (roleId: number) => ({
        role: { ...roles.find((r) => r.id === roleId), permissions: ['admin:broadcast:eam'] },
        allPermissions: state.catalogue,
        clientRoleId: 11,
        holderCount: 1,
        holders: [{ id: 1, label: 'Owner' }],
        moreHolders: 0,
        baseVersion: 'test',
        lock: roleId === 11 ? 'client' : null,
    });
    // The set list and the editor's guard answer: the Dispatcher set, editable by this viewer.
    const getRolesOverview = async () => ({
        catalogueSize: state.catalogue.length,
        roles: roles.map((r) => ({ id: r.id, name: r.name, description: r.description, isSystem: r.is_system, lock: r.id === 11 ? 'client' : null, grantCount: 1, holderCount: 1 })),
        unheld: [], soleHeld: [],
    });
    const previewRolePermissions = async (roleId: number) => ({
        roleId, baseVersion: 'test', grants: { added: [], removed: [] }, effects: [], impliedNoChange: [],
        affected: { count: 0, members: [], more: 0 }, zeroHolder: { refused: false, permissions: [] },
        escalation: { refused: false, reason: null, permissions: [] }, tierChange: null,
    });
    const members = {
        roles, allUsers: [], members: [], onDutyCount: 0, dutyMode: 'availability', clientRoleId: 11,
        deleteRole: () => undefined, getRoleDetails, getRolesOverview, previewRolePermissions,
        testRoleChange: async () => ({ target: { id: 1, label: 'Owner', roleName: 'Dispatcher', onRole: true }, results: [], more: 0 }),
        updateRolePermissions: async () => undefined,
    };
    const noop = () => undefined;
    const notification = { addToast: noop, confirm: async () => false };
    const modals = {
        openAdjustReputationModal: noop, openReputationHistoryModal: noop,
        openAwardSingleCertModal: noop, openAwardSingleCommendModal: noop, openAddConductEntryModal: noop,
    };
    return { state, members, notification, modals };
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 1, name: 'Owner', roleId: 13, permissions: [...h.state.held] },
        hasPermission: (p: string) => h.state.held.has(p),
    }),
    useFormatDate: () => Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC' } }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: {}, clientRoleId: 11 }, governmentsFeatureConfig: { enabled: false } }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => h.modals }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Org', iconUrl: '' }, updateBrandingConfig: vi.fn(), updateSystemConfig: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));
// The console's own reads are not the path: each block then says it could not load.
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => { throw new Error('offline'); } } }));
// A leaf the path does not pass through: the service-type modal.

const { NavigationProvider } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

afterEach(cleanup);

const segments = ROLES_SETTING_PLACE.split(' › ');

describe('ROLES_SETTING_PLACE and EAM_PERMISSION_LABEL are the live path to the grant', () => {
    it("three segments, the console page's own place (placeOf): the nav item, the area, the page", () => {
        expect(ROLES_SETTING_PLACE).toBe(placeOf('people.sets'));
        expect(segments).toHaveLength(3);
    });

    it("its first segment is the Admin console nav item's live label", () => {
        expect(labelForView('admin')).toBe(segments[0]);
    });

    it('the code catalogue describes the alert\'s permission as EAM_PERMISSION_LABEL', () => {
        expect(CATALOGUE.length, 'vacuity: the catalogue parsed').toBeGreaterThan(50);
        const eam = CATALOGUE.filter((p) => p.name === EMERGENCY_PERMISSION);
        expect(eam).toHaveLength(1);
        expect(eam[0].description).toBe(EAM_PERMISSION_LABEL);
        // One label, one permission: the words cannot point at two checkboxes.
        expect(CATALOGUE.filter((p) => p.description === EAM_PERMISSION_LABEL)).toHaveLength(1);
    });

    it('a holder of the audience permission alone walks the rail to the page, then a role, and finds the grant\'s checkbox under that label — ticked, and theirs to untick', async () => {
        h.state.held = new Set([ROLES_AUDIENCE]);
        h.state.catalogue = CATALOGUE;
        render(React.createElement(NavigationProvider, null, React.createElement(AdminPanelView)));
        const rail = screen.getByRole('navigation', { name: 'Admin console' });
        fireEvent.click(within(rail).getByRole('button', { name: segments[1] }));
        // The rail lists areas; an area's pages are its header's tabs, and with one page its row lands there.
        await waitFor(() => expect(document.querySelector('[data-console-page]')).not.toBeNull(), { timeout: 15_000 });
        const tabs = screen.queryByRole('navigation', { name: segments[1] });
        if (tabs) fireEvent.click(within(tabs).getByRole('link', { name: new RegExp(`^${segments[2]}`) }));
        await waitFor(() => expect(document.querySelector('[data-console-page]')?.getAttribute('data-console-page')).toBe('people.sets'));
        const here = document.querySelector('[data-console-page="people.sets"]') as HTMLElement;
        // The page says where it is in the place's own words: the area as its heading, the page beside it (or its tab).
        expect(within(here).getByRole('heading', { level: 1 }).textContent).toBe(segments[1]);
        expect((here.querySelector('[aria-current="page"]') ?? here.querySelector('[data-module-here]'))?.textContent?.trim()).toBe(segments[2]);
        fireEvent.click(await screen.findByRole('button', { name: "Edit Dispatcher's permissions" }, { timeout: 15_000 }));
        const box = await screen.findByRole('checkbox', { name: new RegExp(`^${EAM_PERMISSION_LABEL}\\b`) }, { timeout: 15_000 });
        expect(box).toBeChecked();
        expect(box).not.toBeDisabled();
        // The accessible name carries the permission string too: the label and the grant are one row.
        expect(box.closest('label')?.textContent ?? '').toContain(EMERGENCY_PERMISSION);
    }, timeBudget(30_000));

    it('the body is the action, naming both — a notice that pointed nowhere would fail the walk above', () => {
        expect(EMERGENCY_SENDERS_BODY).toBe(`To narrow it, remove “${EAM_PERMISSION_LABEL}” from a permission set in ${ROLES_SETTING_PLACE}.`);
    });
});
