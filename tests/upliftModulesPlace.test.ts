// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React from 'react';
import { MODULES_SETTING_PLACE, MODULES_AUDIENCE, MODULES_BODY, MODULES_LINK, NEW_SWITCH_NAMES } from '../lib/db/uplift/steps/modules';
import { labelForView } from '../lib/navManifest';
import { placeOf } from '../lib/adminConsole/pages';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The place the modules notice names is the place the six switches ARE.
// =============================================================================
// MODULES_SETTING_PLACE is written into a FROZEN release_notices row for every org ("You can turn off any
// your org doesn't use in Admin Console › Modules"). If the switches move or a word on the way is
// renamed, every owner's notice names the wrong place for good. So this walks the words through the
// RENDERED console, as a holder of the notice's audience permission and nothing else: the nav item's
// label (lib/navManifest.ts labelForView) › the console rail's row (clicked) › one switch per module the
// body names, by the module's own name, each on (absent means on for the six). Not a source grep: a label
// that stops leading to the switches fails here, whatever the files say.

const h = vi.hoisted(() => ({ held: new Set<string>() }));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 1, name: 'Owner', roleId: 4, permissions: [...h.held] },
        hasPermission: (p: string) => h.held.has(p),
    }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: {} }, governmentsFeatureConfig: { enabled: false },
        rpcAction: vi.fn(), refreshMainState: vi.fn(),
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ roles: [], allUsers: [], members: [], onDutyCount: 0, dutyMode: 'availability' }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ openIssueEamModal: vi.fn() }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: { name: 'Org', iconUrl: '' }, updateBrandingConfig: vi.fn(), updateSystemConfig: vi.fn(),
        updateOrgFeatures: vi.fn(), starCommsConfig: { configured: false },
    }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => null }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => false) }) }));
// The console's own reads are not the path: each block then says it could not load, the switches stay.
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => { throw new Error('offline'); } } }));

const { NavigationProvider } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

afterEach(cleanup);

const segments = MODULES_SETTING_PLACE.split(' › ');

describe('MODULES_SETTING_PLACE is the live path to the six switches', () => {
    it("is the console page's own place (placeOf): the nav item and the rail's row; the link is that nav item's view", () => {
        expect(MODULES_SETTING_PLACE).toBe(placeOf('modules'));
        expect(segments).toHaveLength(2);
        expect(labelForView('admin')).toBe(segments[0]);
        expect(labelForView(MODULES_LINK)).toBe(segments[0]);
    });

    it('a holder of the audience permission alone clicks the rail row and finds one switch per module the body names — each on', async () => {
        h.held = new Set([MODULES_AUDIENCE]);
        render(React.createElement(NavigationProvider, null, React.createElement(AdminPanelView)));
        const rail = screen.getByRole('navigation', { name: 'Admin console' });
        fireEvent.click(within(rail).getByRole('button', { name: segments[1] }));
        expect(NEW_SWITCH_NAMES).toHaveLength(6);
        for (const name of NEW_SWITCH_NAMES) {
            const toggle = await screen.findByRole('switch', { name }, { timeout: 15_000 });
            expect(toggle).toHaveAttribute('aria-checked', 'true');
            expect(toggle).not.toBeDisabled();
        }
    }, timeBudget(30_000));

    it('the body names the place and every one of the six — a notice that pointed nowhere would fail the walk above', () => {
        expect(MODULES_BODY).toContain(MODULES_SETTING_PLACE);
        for (const name of NEW_SWITCH_NAMES) expect(MODULES_BODY).toContain(name);
    });
});
