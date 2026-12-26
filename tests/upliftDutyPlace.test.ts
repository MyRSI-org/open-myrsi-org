// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React from 'react';
import { DUTY_SETTING_PLACE, DUTY_SETTING_NAME, DUTY_ADMIN_AUDIENCE, dutyAdminOnBody, DUTY_ADMIN_OFF_BODY } from '../lib/db/uplift/steps/duty';
import { labelForView } from '../lib/navManifest';
import { placeOf } from '../lib/adminConsole/pages';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The place the admin's duty notice names is the place the switch IS.
// =============================================================================
// DUTY_SETTING_PLACE is written into a FROZEN release_notices row for every org: if the Duty shifts
// setting moves, or a word on the way to it is renamed, every admin's notice names the wrong place for
// good. The nav item's label (lib/navManifest.ts labelForView; exported, read by import) › the console
// rail's row (clicked) › the Setting's switch, and the minutes beside it. Not a source grep: a label that
// stops leading to the switch fails here, whatever the files say.
//
// WHO WALKS IT: the notice's audience (admin:config:branding — the permission the duty write sits on)
// AND admin:config:features, the Modules page's own gate. Every seeded set that holds one holds both
// (Admin); a custom set holding branding alone is told a place it cannot open.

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
        brandingConfig: { name: 'Org', iconUrl: '', dutyTimeoutMinutes: 30 }, updateBrandingConfig: vi.fn(), updateSystemConfig: vi.fn(),
        updateOrgFeatures: vi.fn(), starCommsConfig: { configured: false },
    }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => null }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => false) }) }));
// The console's own reads are not the path.
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async () => { throw new Error('offline'); } } }));

const { NavigationProvider } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

afterEach(cleanup);

const segments = DUTY_SETTING_PLACE.split(' › ');

describe('DUTY_SETTING_PLACE is the live path to the Duty shifts switch', () => {
    it("is the console page's own place (placeOf): the nav item and the rail's row", () => {
        expect(DUTY_SETTING_PLACE).toBe(placeOf('modules'));
        expect(segments).toHaveLength(2);
    });

    it("its first segment is the Admin console nav item's live label", () => {
        expect(labelForView('admin')).toBe(segments[0]);
    });

    it('its rail row, clicked by a holder of the audience permission (and the page\'s own), opens the Setting named DUTY_SETTING_NAME — and the minutes beside it', async () => {
        h.held = new Set([DUTY_ADMIN_AUDIENCE, 'admin:config:features']);
        render(React.createElement(NavigationProvider, null, React.createElement(AdminPanelView)));
        const rail = screen.getByRole('navigation', { name: 'Admin console' });
        fireEvent.click(within(rail).getByRole('button', { name: segments[1] }));
        // The Modules index names the setting, with its way in; its own page holds it.
        fireEvent.click(await screen.findByRole('button', { name: `${DUTY_SETTING_NAME} settings` }, { timeout: 15_000 }));
        // The setting is the four modes' radio group now; "turn shifts off or on" is its Off row.
        const modes = await screen.findByRole('radiogroup', { name: DUTY_SETTING_NAME }, { timeout: 15_000 });
        expect(within(modes).getByRole('radio', { name: 'Off' })).toBeInTheDocument();
        expect(within(modes).getByRole('radio', { name: 'Availability' })).toBeInTheDocument();
        // "…or change the minutes in {PLACE}": the quiet-after minutes are on the same page.
        expect(document.getElementById('dutyTimeoutMinutes')).not.toBeNull();
    }, timeBudget(30_000));

    it('both admin bodies name the place — a notice that pointed nowhere would fail the walk above', () => {
        expect(dutyAdminOnBody(30)).toContain(DUTY_SETTING_PLACE);
        expect(DUTY_ADMIN_OFF_BODY).toContain(DUTY_SETTING_PLACE);
    });
});
