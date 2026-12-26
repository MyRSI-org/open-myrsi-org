import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { canvasModules } from './fixtures/consoleCanvasOrg';

/**
 * Logistics 1m on the console's Modules page: Logistics is ONE family, its three features nested under it. Pinned
 * (each fails if its gate goes).
 *   - the family: the parent in its own box with "N of 3 on", the features under its rule, the one-line note;
 *   - hidden, never greyed: while Logistics is off its features are not drawn at all (no row, no switch), and a viewer
 *     without the write's permission gets no switch anywhere in the family, only the states;
 *   - every flip is its own confirm and its own write: the parent writes only itself, its confirm names what
 *     goes and what comes back; a feature's flip writes only the feature, and its confirm says when the parent
 *     goes with it.
 *   - The family's count is the org's own switches and never waits on the figures; figures that failed are said
 *     once by the page's notice, and no row repeats it or draws a 0.
 *   - what disappears for a member: the nav gates read the same switches, and a Client never reaches Logistics.
 */
const h = vi.hoisted(() => ({
    features: {} as Record<string, unknown>,
    updateOrgFeatures: vi.fn(async (_patch: Record<string, unknown>) => {}),
    perms: new Set<string>(['admin:config:features']),
    reads: null as null | (() => unknown),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 1, name: 'Owner', roleId: 4, permissions: [...h.perms] },
        hasPermission: (p: string) => h.perms.has(p),
    }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: h.features }, governmentsFeatureConfig: { enabled: false },
        rpcAction: vi.fn(async () => ({})), refreshMainState: vi.fn(async () => {}),
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ updateOrgFeatures: h.updateOrgFeatures, starCommsConfig: { configured: false }, brandingConfig: { name: 'Org' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], onDutyCount: 0, dutyMode: 'off', dutyUnknown: false }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => null }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            if (q.startsWith('console_modules')) return h.reads ? h.reads() : canvasModules();
            throw new Error('not this file');
        },
    },
}));

const ModulesPage = (await import('../components/views/admin/console/modules/ModulesPage')).default;
const { canOpenView } = await import('../lib/viewGates');

// The family in full is Logistics' own page; the index draws it as summary lines.
const mount = () => render(<ModulesPage page="modules" item="logistics" />);
const mountIndex = () => render(<ModulesPage page="modules" item={null} />);
const family = () => document.querySelector('[data-setting-family]') as HTMLElement;
const confirmDialog = () => document.querySelector('dialog') as HTMLDialogElement;
const ALL_ON = { logistics: { enabled: true }, quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true } };
const FEATURES = ['Quartermaster', 'Warehouse', 'Blueprints'];

beforeEach(() => {
    h.features = {};
    h.perms = new Set(['admin:config:features']);
    h.reads = null;
    h.updateOrgFeatures.mockClear();
});
afterEach(cleanup);

describe('Modules · the Logistics family (1m)', () => {
    it('every feature on: one family, the parent heads it with an ok "3 of 3 on" chip, the three under its rule in order, the note', () => {
        h.features = ALL_ON;
        mount();
        const fam = family();
        expect(screen.getByRole('group', { name: 'Logistics' })).toBe(fam);
        expect(fam).toHaveAttribute('data-open', 'true');
        const parentBox = fam.querySelector('[data-setting-family-parent]') as HTMLElement;
        expect(within(parentBox).getByRole('switch', { name: 'Logistics' })).toHaveAttribute('aria-checked', 'true');
        const chip = fam.querySelector('[data-setting-family-summary]') as HTMLElement;
        expect(chip).toHaveTextContent('3 of 3 on');
        // On the parent's own title line (inside its switch's label), not floating apart from it.
        expect(chip.closest('label')).toBe(within(parentBox).getByRole('switch', { name: 'Logistics' }).closest('label'));
        const list = within(fam).getByRole('list');
        expect(within(list).getAllByRole('listitem')).toHaveLength(3);
        expect(within(list).getAllByRole('region').filter((r) => r.parentElement?.tagName === 'LI').map((r) => r.getAttribute('aria-label'))).toEqual(FEATURES);
        for (const name of FEATURES) expect(within(list).getByRole('switch', { name })).toHaveAttribute('aria-checked', 'true');
        expect(fam).toHaveTextContent('Places stay when Logistics is off.');
        expect(fam).not.toHaveTextContent('Turning one off');
        // The features sit only in the family: nowhere else on the page.
        expect(screen.getAllByRole('switch', { name: 'Warehouse' })).toHaveLength(1);
    });

    it('Warehouse off: still drawn under an open family, its own switch off, and the count says 2 of 3', () => {
        h.features = { ...ALL_ON, warehouse: { enabled: false } };
        mount();
        expect(family().querySelector('[data-setting-family-summary]')).toHaveTextContent('2 of 3 on');
        expect(screen.getByRole('switch', { name: 'Warehouse' })).toHaveAttribute('aria-checked', 'false');
        expect(screen.getByRole('switch', { name: 'Quartermaster' })).toHaveAttribute('aria-checked', 'true');
    });

    it('Logistics off: its features are hidden, never greyed (no row, no switch, no count, no note), and its line names them', () => {
        h.features = { ...ALL_ON, logistics: { enabled: false } };
        mount();
        const fam = family();
        expect(fam).toHaveAttribute('data-open', 'false');
        expect(screen.getByRole('switch', { name: 'Logistics' })).toHaveAttribute('aria-checked', 'false');
        for (const name of FEATURES) {
            expect(screen.queryByRole('region', { name })).toBeNull();
            expect(screen.queryByRole('switch', { name })).toBeNull();
        }
        expect(fam.querySelector('[data-setting-family-summary]')).toBeNull();
        expect(fam).not.toHaveTextContent('Places stay');
        // An owner who comes for Warehouse finds where it is: named on the parent's line, never drawn as a row.
        expect(screen.getByRole('switch', { name: 'Logistics' })).toHaveAccessibleDescription(/Holds Quartermaster, Warehouse and Blueprints./);
        expect(document.querySelector('[disabled][role="switch"]')).toBeNull();
    });

    it('an org that never touched Logistics reads it on while one feature is (no org changes on deploy)', () => {
        h.features = { quartermaster: { enabled: true } };
        mount();
        expect(screen.getByRole('switch', { name: 'Logistics' })).toHaveAttribute('aria-checked', 'true');
        expect(family().querySelector('[data-setting-family-summary]')).toHaveTextContent('1 of 3 on');
    });

    it('turning Logistics off: the confirm names what goes with it, and only the parent is written', async () => {
        h.features = { ...ALL_ON, blueprints: { enabled: false } };
        mount();
        fireEvent.click(screen.getByRole('switch', { name: 'Logistics' }));
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
        expect(confirmDialog()).toHaveTextContent('Quartermaster and Warehouse go with it.');
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ logistics: { enabled: false } }));
    });

    it('turning Logistics back on: the confirm names what comes back with it', async () => {
        h.features = { logistics: { enabled: false }, warehouse: { enabled: true } };
        mount();
        fireEvent.click(screen.getByRole('switch', { name: 'Logistics' }));
        expect(confirmDialog()).toHaveTextContent('Warehouse comes back with it.');
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn on/ }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ logistics: { enabled: true } }));
    });

    it('a feature flip never stores the parent; turning off the last one on says Logistics goes off with it', async () => {
        h.features = { warehouse: { enabled: true } };
        mount();
        fireEvent.click(screen.getByRole('switch', { name: 'Warehouse' }));
        expect(confirmDialog()).toHaveTextContent('Logistics goes off with it.');
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ warehouse: { enabled: false } }));
    });

    it("Warehouse's own page says it too: the last feature on takes Logistics with it, and one of two does not", async () => {
        h.features = { warehouse: { enabled: true } };
        render(<ModulesPage page="modules" item="warehouse" />);
        fireEvent.click(screen.getByRole('switch', { name: 'Warehouse' }));
        expect(confirmDialog()).toHaveTextContent('Logistics goes off with it.');
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ warehouse: { enabled: false } }));
        cleanup();
        h.features = { warehouse: { enabled: true }, blueprints: { enabled: true } };
        render(<ModulesPage page="modules" item="warehouse" />);
        fireEvent.click(screen.getByRole('switch', { name: 'Warehouse' }));
        expect(confirmDialog()).not.toHaveTextContent('Logistics goes off with it.');
    });

    it('Logistics on with none of the three: a warn "0 of 3 on" chip, and its flip reaches nobody', () => {
        h.features = { logistics: { enabled: true } };
        mount();
        const chip = family().querySelector('[data-setting-family-summary]') as HTMLElement;
        expect(chip).toHaveTextContent('0 of 3 on');
        expect(chip.className).toMatch(/warn/);
        const parent = screen.getByRole('region', { name: 'Logistics' });
        expect(parent.querySelector('[data-setting-consequence]')).toHaveTextContent('No one gains or loses anything by this.');
    });

    it('with a stored parent, a feature flip writes only the feature', async () => {
        h.features = ALL_ON;
        mount();
        fireEvent.click(screen.getByRole('switch', { name: 'Quartermaster' }));
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ quartermaster: { enabled: false } }));
    });

    // Without admin:config:features the viewer is here by gov:admin, for Government's switch alone.
    it('without admin:config:features the family is not drawn at all, its states included', () => {
        h.perms = new Set(['gov:admin']);
        h.features = { ...ALL_ON, warehouse: { enabled: false } };
        mountIndex();
        for (const name of ['Logistics', ...FEATURES]) expect(screen.queryByRole('region', { name })).toBeNull();
        expect(document.querySelector('[data-setting-family-summary]')).toBeNull();
    });

    it('Figures that failed are said once by the notice; each row names who, never repeats it, never a 0', async () => {
        h.features = ALL_ON;
        h.reads = () => { throw new Error('down'); };
        mount();
        await screen.findByRole('button', { name: /Try again/ });
        const fam = family();
        expect(fam.querySelector('[data-setting-family-summary]')).toHaveTextContent('3 of 3 on');
        for (const name of ['Logistics', ...FEATURES]) {
            const region = within(fam).getByRole('region', { name });
            expect(region.querySelector('[data-setting-consequence]')).toHaveTextContent(new RegExp(`^Everyone who can open ${name} loses it\\.$`));
            expect(region.textContent).not.toMatch(/\b0 people\b|could not be counted/);
        }
    });

    it('the figures, once read, ride on the family rows: Right now and people counted from holders', async () => {
        h.features = ALL_ON;
        mount();
        const wh = screen.getByRole('region', { name: 'Warehouse' });
        await waitFor(() => expect(wh.querySelector('[data-setting-now]')).toHaveTextContent('Right now: 214 stock lines and 9 open draw requests.'));
        expect(wh).toHaveTextContent('61 people would lose Warehouse');
    });
});

describe('Modules · what disappears for a member, and the Client', () => {
    const ctx = (features: Record<string, unknown>, isClient = false) => ({
        hasPermission: () => true,
        isClient,
        features: features as Record<string, { enabled?: boolean }>,
        governmentsEnabled: false,
    });

    it('Warehouse off: its pages close for everyone, the rest of Logistics stays', () => {
        const c = ctx({ ...ALL_ON, warehouse: { enabled: false } });
        expect(canOpenView('warehouse', c)).toBe(false);
        expect(canOpenView('logistics', c)).toBe(true);
        expect(canOpenView('quartermaster', c)).toBe(true);
    });

    it('Logistics off: the hub and all three features close, whatever their own switches say', () => {
        const c = ctx({ ...ALL_ON, logistics: { enabled: false } });
        for (const view of ['logistics', 'quartermaster', 'warehouse', 'blueprints']) expect(canOpenView(view, c)).toBe(false);
    });

    it('Logistics on with none of the three: no hub and no feature for anyone (the switch and the nav agree)', () => {
        const c = ctx({ logistics: { enabled: true } });
        for (const view of ['logistics', 'quartermaster', 'warehouse', 'blueprints']) expect(canOpenView(view, c)).toBe(false);
    });

    it('a Client never reaches Logistics, its hub or Quartermaster, with every switch on', () => {
        const c = ctx(ALL_ON, true);
        for (const view of ['logistics', 'quartermaster', 'warehouse']) expect(canOpenView(view, c)).toBe(false);
    });
});

describe('Modules · the page count', () => {
    it('says how many modules are on from the org\'s switches; Logistics off takes its three features with it', () => {
        h.features = ALL_ON;
        mountIndex();
        const all = screen.getByTestId('modules-on-count').textContent ?? '';
        const [on, total] = (/^(\d+) of (\d+) on$/.exec(all) ?? []).slice(1).map(Number);
        expect(total).toBeGreaterThan(0);
        cleanup();
        h.features = { ...ALL_ON, logistics: { enabled: false } };
        mountIndex();
        expect(screen.getByTestId('modules-on-count')).toHaveTextContent(`${on - 4} of ${total} on`);
    });
});
