import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { canvasModules } from './fixtures/consoleCanvasOrg';

/**
 * The admin console's Modules page. Pinned.
 *   - a flip is the kit Setting's: the consequence in people first, nothing written until the confirm, then
 *     exactly `{ key: { enabled } }` (never a bare boolean — deepMerge would replace the siblings);
 *     "Keep it" writes nothing; Government goes through gov:update_feature_config and lands, MAIN following;
 *   - a module's sub-switches are drawn only while it is on (Marketplace's three, Blueprints' one);
 */
const h = vi.hoisted(() => ({
    features: {} as Record<string, unknown>,
    govOn: true,
    updateOrgFeatures: vi.fn(async (_patch: Record<string, unknown>) => {}),
    rpcAction: vi.fn(async (_a: string, _p?: unknown) => ({})),
    refreshMainState: vi.fn(async () => {}),
    land: vi.fn(),
    saveSetting: async (_order: string, send: () => Promise<unknown>, accepted: (answer: unknown) => unknown) => { h.land(accepted(await send())); },
    addToast: vi.fn(),
    openConsole: vi.fn(),
    replaceConsole: vi.fn(),
    operationsConfig: null as null | { debriefLockDays: number },
    perms: new Set<string>(['admin:config:features', 'operations:view']),
    /** What console_modules answers (a function, so a test can fail it or hold it out); null = the canvas org. */
    reads: null as null | (() => unknown),
    /** MembersContext as the page reads it: the roster, the one on-duty reading and its honesty flag. */
    members: { members: [] as unknown[], onDutyCount: 0, dutyMode: 'availability', dutyUnknown: false } as Record<string, unknown>,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 1, name: 'Owner', roleId: 4, permissions: [...h.perms] },
        hasPermission: (p: string) => h.perms.has(p),
    }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: h.features }, governmentsFeatureConfig: { enabled: h.govOn },
        rpcAction: h.rpcAction, refreshMainState: h.refreshMainState,
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.govOn } }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ updateOrgFeatures: h.updateOrgFeatures, saveSetting: h.saveSetting, starCommsConfig: { configured: false }, brandingConfig: { name: 'Org' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: vi.fn(), consolePage: 'modules', consoleItem: null, openConsole: h.openConsole, replaceConsole: h.replaceConsole }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => h.operationsConfig }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            if (q.startsWith('console_modules')) return h.reads ? h.reads() : canvasModules();
            throw new Error('not this file');
        },
    },
}));

const ModulesPage = (await import('../components/views/admin/console/modules/ModulesPage')).default;
const { MODULES, NEW_FEATURE_KEYS } = await import('../lib/modules');
const { MARKETPLACE_ON_WORDS } = await import('../components/views/admin/console/modules/marketplaceSwitchesModel');

const REGISTRY_ROWS = MODULES.filter((m) => (NEW_FEATURE_KEYS as readonly string[]).includes(m.key));
const mount = () => render(<ModulesPage page="modules" item={null} />);
/** A module's own page: its full row, its door and its own settings nested under it; `duty` is Duty shifts'. */
const mountAt = (item: string) => render(<ModulesPage page="modules" item={item} />);
const switchOf = (name: string) => screen.getByRole('switch', { name });
const confirmDialog = () => document.querySelector('dialog') as HTMLDialogElement;

beforeEach(() => {
    h.features = {};
    h.govOn = true;
    h.operationsConfig = null;
    h.perms = new Set(['admin:config:features', 'operations:view']);
    h.reads = null;
    h.members = { members: [], onDutyCount: 0, dutyMode: 'availability', dutyUnknown: false };
    h.updateOrgFeatures.mockClear();
    h.rpcAction.mockReset().mockResolvedValue({});
    h.refreshMainState.mockClear();
    h.land.mockClear();
    h.addToast.mockClear();
    h.openConsole.mockClear();
    h.replaceConsole.mockClear();
});
afterEach(cleanup);

describe('Modules — the registry rows', () => {
    it('draws every module in order, each with the registry\'s name and `does` words', () => {
        // Logistics on, so its three features are drawn under it (they are hidden while it is off).
        h.features = { logistics: { enabled: true } };
        mount();
        const order = Array.from(document.querySelectorAll('[data-module]')).map((el) => el.getAttribute('data-module'));
        expect(order).toEqual(MODULES.map((m) => m.key));
        for (const m of MODULES) {
            const region = screen.getByRole('region', { name: m.name });
            // The Marketplace row states what it commits the org to, on this page alone.
            expect(within(region).getByText(m.key === 'marketplace' ? MARKETPLACE_ON_WORDS : m.does)).toBeInTheDocument();
        }
        expect(REGISTRY_ROWS.map((m) => m.key)).toEqual(['operations', 'hr', 'wiki', 'alliances', 'fleet', 'intel']);
    });

    it('an org at `features = {}` shows the six ON — the default-on reading, never `!!enabled`', () => {
        mount();
        for (const m of REGISTRY_ROWS) expect(switchOf(m.name)).toHaveAttribute('aria-checked', 'true');
    });

    it('only `enabled: false` shows one OFF; an unrelated key does not', () => {
        h.features = { fleet: { enabled: false }, marketplace: { enabled: true } };
        mount();
        expect(switchOf('Fleet')).toHaveAttribute('aria-checked', 'false');
        expect(switchOf('Operations')).toHaveAttribute('aria-checked', 'true');
        expect(switchOf('Intelligence')).toHaveAttribute('aria-checked', 'true');
    });

    it('switching one OFF confirms first, then writes exactly `{ key: { enabled: false } }`', async () => {
        mount();
        fireEvent.click(switchOf('People Ops'));
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ hr: { enabled: false } }));
    });

    it('Keep it writes nothing', () => {
        mount();
        fireEvent.click(switchOf('Operations'));
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: 'Keep it on' }));
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
    });

    it('switching one back ON writes `{ key: { enabled: true } }` after the confirm', async () => {
        h.features = { fleet: { enabled: false } };
        mount();
        fireEvent.click(switchOf('Fleet'));
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn on/ }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ fleet: { enabled: true } }));
    });

    it("Government's switch goes through gov:update_feature_config and lands what was stored, MAIN following (the government subset is feature-gated)", async () => {
        // gov:update_feature_config sits on gov:admin: the switch is drawn only for a holder.
        h.perms = new Set(['admin:config:features', 'operations:view', 'gov:admin']);
        mount();
        fireEvent.click(switchOf('Government'));
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('gov:update_feature_config', { config: { enabled: false } }));
        await waitFor(() => expect(h.land).toHaveBeenCalledTimes(1));
        expect(h.land).toHaveBeenCalledWith({ governmentsConfig: { enabled: false } });
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
    });

    it("a refused Government flip lands nothing", async () => {
        h.perms = new Set(['admin:config:features', 'operations:view', 'gov:admin']);
        h.rpcAction.mockRejectedValue(new Error('The Government switch was not saved. Try again.'));
        mount();
        fireEvent.click(switchOf('Government'));
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalled());
        expect(h.land).not.toHaveBeenCalled();
    });

    // Modules opens for gov:admin; without admin:config:features the page is Government's switch and its Justice mode, and
    // nothing else (no other module, no duty, no count of what is on).
    it("a gov:admin without admin:config:features sees only Government's switch and its Justice mode", async () => {
        h.perms = new Set(['gov:admin', 'admin:config:branding']);
        h.reads = () => ({ modules: canvasModules().modules.filter((m: { key: string }) => m.key === 'government') });
        mount();
        expect(Array.from(document.querySelectorAll('[data-module]')).map((el) => el.getAttribute('data-module'))).toEqual(['government']);
        expect(switchOf('Government')).not.toBeDisabled();
        expect(screen.queryByRole('region', { name: 'Duty' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Duty shifts settings' })).toBeNull();
        expect(screen.queryByTestId('modules-on-count')).toBeNull();
        // Its own page holds the Justice mode.
        cleanup();
        mountAt('government');
        expect(screen.getByTestId('justice-mode-setting')).toBeInTheDocument();
        fireEvent.click(switchOf('Government'));
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn off/ }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('gov:update_feature_config', { config: { enabled: false } }));
        expect(h.updateOrgFeatures).not.toHaveBeenCalled();
        // Government off: the switch is still there to turn it back on; still nothing else.
        cleanup();
        h.govOn = false;
        mount();
        expect(Array.from(document.querySelectorAll('[data-module]')).map((el) => el.getAttribute('data-module'))).toEqual(['government']);
        expect(switchOf('Government')).not.toBeDisabled();
        cleanup();
        mountAt('government');
        expect(switchOf('Government')).not.toBeDisabled();
        expect(screen.queryByTestId('justice-mode-setting')).toBeNull();
    });

    it('a sub-switch is drawn only while its module is on, and writes its own key', async () => {
        mountAt('marketplace');
        expect(screen.queryByRole('switch', { name: 'Can clients use the marketplace?' })).toBeNull();
        cleanup();
        h.features = { marketplace: { enabled: true } };
        mountAt('marketplace');
        fireEvent.click(switchOf('Accept part-trade in goods'));
        fireEvent.click(within(confirmDialog()).getByRole('button', { name: /^Turn on/ }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ marketplace: { barter_enabled: true } }));
    });

    it("what it holds right now is the server's, only while on; who a flip reaches is counted from the holders", async () => {
        h.features = { warehouse: { enabled: true } };
        mountAt('warehouse');
        const warehouse = screen.getByRole('region', { name: 'Warehouse' });
        await waitFor(() => expect(warehouse.querySelector('[data-setting-now]')).toHaveTextContent('Right now: 214 stock lines and 9 open draw requests.'));
        expect(within(warehouse).getByText('On · in use')).toBeInTheDocument();
        expect(warehouse).toHaveTextContent('61 people would lose Warehouse.');
        cleanup();
        mountAt('academy');
        const academy = screen.getByRole('region', { name: 'Academy' });
        expect(academy.querySelector('[data-status]')).toHaveAttribute('data-status', 'Off · never turned on');
        expect(academy).not.toHaveTextContent(/published courses|Right now/);
    });
});

// =============================================================================
// The page as drawn; ONE card of compact kit rows, each module's state chip said only from facts the page was given
// (the server's figures, the org's own record), and every number the server's.
// =============================================================================
describe('Modules — one compact card, as drawn (1m)', () => {
    const chipOf = (name: string) => screen.getByRole('region', { name }).querySelector('[data-status]')?.getAttribute('data-status');

    it('every module is a compact row of the kit Setting inside one card; there is no save bar and nothing to save', () => {
        // Logistics on, so its three features are drawn under it (they are hidden while it is off).
        h.features = { logistics: { enabled: true } };
        mount();
        const card = screen.getByTestId('modules-card');
        const rows = Array.from(card.querySelectorAll('[data-module]'));
        expect(rows.map((r) => r.getAttribute('data-module'))).toEqual(MODULES.map((m) => m.key));
        for (const r of rows) expect(r).toHaveAttribute('data-setting-density', 'compact');
        expect(screen.queryByText('What it is doing now')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Save —|^Discard/ })).toBeNull();
        expect(document.body.textContent).not.toMatch(/unsaved change|next page load/i);
        // The page says what turning one off does and that no data goes; no plan stands behind a switch.
        expect(document.body.textContent).toMatch(/Turning a module off hides it and stops its notifications\. No data is deleted\./);
        expect(document.body.textContent).not.toMatch(/upgrade|unlock|available on/i);
    });

    it("the chip: ON · IN USE only when the server counted something it holds; OFF · NEVER TURNED ON only when the org's record holds no switch", async () => {
        h.features = { warehouse: { enabled: true }, marketplace: { enabled: false }, fleet: { enabled: false } };
        mount();
        await waitFor(() => expect(chipOf('Warehouse')).toBe('On · in use'));
        // On, and nothing counted for it (Alliances has no figures at all): plain On.
        expect(chipOf('Alliances')).toBe('On');
        // Off, and switched on once (its record keeps `enabled`): plain Off.
        expect(chipOf('Marketplace')).toBe('Off');
        // Off by default, never switched: the record holds nothing for it.
        expect(chipOf('Quartermaster')).toBe('Off · never turned on');
        // A module that arrives ON and was switched off is never "never turned on".
        expect(chipOf('Fleet')).toBe('Off');
        // Government's switch lives in the settings the client reads without that history: only ever Off.
        cleanup();
        h.govOn = false;
        mount();
        expect(chipOf('Government')).toBe('Off');
    });

    it('a module the server counted as holding nothing, or could not count, is never "in use"', async () => {
        const modules = canvasModules().modules.map((m) => (m.key === 'wiki' ? { ...m, now: { state: 'ok' as const, data: [{ count: 0, words: 'pages' }] } }
            : m.key === 'fleet' ? { ...m, now: { state: 'unavailable' as const } } : m));
        h.reads = () => ({ modules });
        mount();
        // The index's one line says what it holds, as the module's own page does.
        await waitFor(() => expect(screen.getByRole('region', { name: 'Wiki' })).toHaveTextContent('Right now: 0 pages.'));
        expect(chipOf('Wiki')).toBe('On');
        expect(chipOf('Fleet')).toBe('On');
        expect(screen.getByRole('region', { name: 'Fleet' })).toHaveTextContent('Right now: couldn’t be counted.');
        expect(chipOf('Operations')).toBe('On · in use');
    });

    it('the door to a module is drawn only for a viewer its view opens for, and only while it is on', () => {
        h.perms = new Set(['admin:config:features', 'operations:view', 'warehouse:view']);
        h.features = { logistics: { enabled: true }, warehouse: { enabled: false } };
        // The doors are on the module's own page; the index carries none.
        mount();
        expect(within(screen.getByTestId('modules-card')).queryByRole('button', { name: /^Open / })).toBeNull();
        cleanup();
        mountAt('operations');
        expect(within(screen.getByTestId('modules-card')).getByRole('button', { name: 'Open Operations' })).toBeInTheDocument();
        cleanup();
        mountAt('wiki');
        expect(within(screen.getByTestId('modules-card')).queryByRole('button', { name: 'Open Wiki' })).toBeNull();
        // The Warehouse page IS drawn (its family is open), Off, and offers no door.
        cleanup();
        mountAt('warehouse');
        const card = within(screen.getByTestId('modules-card'));
        expect(card.getByRole('switch', { name: 'Warehouse' })).toHaveAttribute('aria-checked', 'false');
        expect(card.queryByRole('button', { name: 'Open Warehouse' })).toBeNull();
    });

    it('while the figures are still out nothing is claimed: no count, and no "could not be counted"', () => {
        h.reads = () => new Promise(() => undefined);
        mountAt('operations');
        const ops = screen.getByRole('region', { name: 'Operations' });
        expect(ops.querySelector('[data-setting-consequence]')).toHaveTextContent(/^Everyone who can open Operations loses it\.$/);
        expect(document.body.textContent).not.toMatch(/could not be counted|Couldn't read this/);
    });

    it("figures that could not be read: the card says so with Try again, every switch still works, each row's people in words", async () => {
        let calls = 0;
        h.reads = () => { calls += 1; throw new Error('down'); };
        mount();
        const card = screen.getByTestId('modules-card');
        expect(await within(card).findByText("Couldn't read this.")).toBeInTheDocument();
        expect(card.textContent).not.toMatch(/could not be counted/);
        expect(switchOf('Operations')).toBeEnabled();
        const before = calls;
        fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(calls).toBe(before + 1));
        // The module's own page says it too. Said once, by the card's notice: the row names who and does not repeat it.
        cleanup();
        mountAt('operations');
        const page = screen.getByTestId('modules-card');
        expect(await within(page).findByText("Couldn't read this.")).toBeInTheDocument();
        expect(screen.getByRole('region', { name: 'Operations' }).querySelector('[data-setting-consequence]')).toHaveTextContent(/^Everyone who can open Operations loses it\.$/);
        expect(page.textContent).not.toMatch(/could not be counted/);
    });

    it("a module's own settings sit nested under it, compact, only while it is on", async () => {
        h.features = { marketplace: { enabled: true }, blueprints: { enabled: true } };
        // On the index, none of them: each module's own settings are on its own page.
        mount();
        expect(screen.queryByRole('switch', { name: 'Accept part-trade in goods' })).toBeNull();
        expect(screen.queryByTestId('debrief-window')).toBeNull();
        cleanup();
        mountAt('marketplace');
        const market = screen.getByRole('region', { name: 'Marketplace' });
        // The four switches, each stating its commitment, then Clients' access, kept.
        for (const name of ['Accept part-trade in goods', 'The org can trade as itself', 'Can clients use the marketplace?']) {
            const sub = within(market).getByRole('region', { name });
            expect(sub).toHaveAttribute('data-setting-density', 'compact');
            expect(within(sub).getByRole('switch', { name })).toBeInTheDocument();
        }
        cleanup();
        h.features = { marketplace: { enabled: true }, logistics: { enabled: true }, blueprints: { enabled: true } };
        mountAt('blueprints');
        expect(within(screen.getByRole('region', { name: 'Blueprints' })).getByRole('switch', { name: 'Can clients see what the org crafts?' })).toBeInTheDocument();
        // The debrief window rides inside the Operations row.
        cleanup();
        mountAt('operations');
        expect(within(screen.getByRole('region', { name: 'Operations' })).getByTestId('debrief-window')).toBeInTheDocument();
    });
});

// The debrief window, 7-60 days, on the Operations row.
describe('Modules — the Operations row\'s debrief window', () => {
    const windowBlock = () => within(document.querySelector('[data-module="operations"]') as HTMLElement).getByTestId('debrief-window');
    const daysBox = () => within(windowBlock()).getByLabelText('Days');

    it('sits on the Operations row while Operations is on, and is gone when it is off', () => {
        mountAt('operations');
        expect(windowBlock()).toBeInTheDocument();
        expect(screen.getAllByTestId('debrief-window')).toHaveLength(1);
        cleanup();
        h.features = { operations: { enabled: false } };
        mountAt('operations');
        expect(screen.queryByTestId('debrief-window')).toBeNull();
    });

    it("reads the org's window, or — for a viewer the bundle sends it to — the default 14 when the org never set one", () => {
        mountAt('operations');
        expect(within(windowBlock()).getByTestId('debrief-window-now')).toHaveTextContent('Now: debriefs lock 14 days after an operation closes.');
        expect(daysBox()).toHaveValue('14');
        cleanup();
        h.operationsConfig = { debriefLockDays: 30 };
        mountAt('operations');
        expect(daysBox()).toHaveValue('30');
    });

    it('an admin the bundle never sends the window to (no operations:view) is told nothing about it — until they save one', async () => {
        h.perms = new Set(['admin:config:features']);
        h.rpcAction.mockResolvedValueOnce({ debriefLockDays: 21 });
        mountAt('operations');
        expect(within(windowBlock()).queryByTestId('debrief-window-now')).toBeNull();
        expect(windowBlock()).not.toHaveTextContent(/14 days/);
        expect(daysBox()).toHaveValue('');
        expect(within(windowBlock()).getByRole('button', { name: 'Save' })).toBeDisabled();
        fireEvent.change(daysBox(), { target: { value: '21' } });
        fireEvent.click(within(windowBlock()).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.refreshMainState).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(within(windowBlock()).getByTestId('debrief-window-now')).toHaveTextContent('Now: debriefs lock 21 days after an operation closes.'));
        expect(daysBox()).toHaveValue('21');
    });

    it('writes admin:update_operations_config, then refreshes main', async () => {
        mountAt('operations');
        fireEvent.change(daysBox(), { target: { value: '30' } });
        fireEvent.click(within(windowBlock()).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('admin:update_operations_config', { debriefLockDays: 30 }));
        await waitFor(() => expect(h.refreshMainState).toHaveBeenCalledTimes(1));
        expect(h.rpcAction.mock.invocationCallOrder[0]).toBeLessThan(h.refreshMainState.mock.invocationCallOrder[0]);
    });

    it('takes only a whole number of days from 7 to 60 — anything else is refused in words and never sent', () => {
        mountAt('operations');
        for (const v of ['6', '61', '14.5', 'abc']) {
            fireEvent.change(daysBox(), { target: { value: v } });
            expect(within(windowBlock()).getByRole('alert')).toHaveTextContent('The debrief window is a whole number of days from 7 to 60.');
            expect(within(windowBlock()).getByRole('button', { name: 'Save' })).toBeDisabled();
        }
        for (const v of ['7', '60']) {
            fireEvent.change(daysBox(), { target: { value: v } });
            expect(within(windowBlock()).queryByRole('alert')).toBeNull();
            expect(within(windowBlock()).getByRole('button', { name: 'Save' })).toBeEnabled();
        }
        expect(h.rpcAction).not.toHaveBeenCalledWith('admin:update_operations_config', expect.anything());
    });

    it('a refusal from the server is shown in its words', async () => {
        h.rpcAction.mockRejectedValueOnce(new Error('The debrief window is a whole number of days from 7 to 60. (ref: 3c)'));
        mountAt('operations');
        fireEvent.change(daysBox(), { target: { value: '21' } });
        fireEvent.click(within(windowBlock()).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(within(windowBlock()).getByRole('alert')).toHaveTextContent('The debrief window is a whole number of days from 7 to 60.'));
        expect(h.refreshMainState).not.toHaveBeenCalled();
    });
});

// =============================================================================
// Duty shifts on the Modules page; every number the server's. Who a flip reaches is the server's count of the people
// holding user:toggle_duty (the duty control's permission — the set-up list counts the same), never the length of the
// roster this browser happens to hold: a roster that did not load is not "no one", and a capped one is not everybody. A
// duty reading the server could not take is never "0 on duty".
// =============================================================================
describe("Modules — Duty shifts, every number the server’s", () => {
    const duty = () => screen.getByRole('region', { name: 'Duty shifts' });
    const line = () => duty().querySelector('[data-setting-consequence]') as HTMLElement;
    const withDuty = (holders: unknown) => () => ({ ...canvasModules(), duty: { permission: 'user:toggle_duty', holders } });
    beforeEach(() => { h.perms = new Set(['admin:config:features', 'admin:config:branding']); });

    it("who a flip reaches is the server's count of user:toggle_duty holders, whatever the roster holds", async () => {
        // The roster did not load: this browser holds nobody. The server counted 40.
        h.members = { members: [], onDutyCount: 3, dutyMode: 'availability', dutyUnknown: false };
        h.reads = withDuty({ state: 'ok', data: 40 });
        mountAt('duty');
        await waitFor(() => expect(line()).toHaveTextContent('40 people would lose the duty control.'));
        expect(duty()).not.toHaveTextContent(/No one gains or loses/);
        // The four modes' radio group; Off is the flip that takes the duty control.
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Duty shifts' })).getByRole('radio', { name: 'Off' }));
        expect(within(confirmDialog()).getByRole('button', { name: 'Turn off for 40 people' })).toBeInTheDocument();
    });

    it("a count the server could not take is said in words: never no one, never the roster’s length", async () => {
        h.members = { members: [{ id: 1 }, { id: 2 }], onDutyCount: 0, dutyMode: 'availability', dutyUnknown: false };
        h.reads = () => { throw new Error('down'); };
        mountAt('duty');
        await within(screen.getByTestId('modules-card')).findByText("Couldn't read this.");
        expect(line()).toHaveTextContent(/^Everyone with the duty control loses it\.$/);
        expect(duty()).not.toHaveTextContent(/No one gains or loses|2 people/);
        // The four modes' radio group; Off is the flip that takes the duty control.
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Duty shifts' })).getByRole('radio', { name: 'Off' }));
        expect(within(confirmDialog()).getByRole('button', { name: 'Turn off' })).toBeInTheDocument();
    });

    it("past the holder cap it is named, not a capped number; a holder walk that failed is said; while the read is out nothing is claimed", async () => {
        h.members = { members: Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 })), onDutyCount: 0, dutyMode: 'availability', dutyUnknown: false };
        h.reads = withDuty({ state: 'ok', data: 'many' });
        mountAt('duty');
        await waitFor(() => expect(line()).toHaveTextContent('Everyone with the duty control loses it. That is more people than this page counts.'));
        expect(duty()).not.toHaveTextContent(/1,000 people/);
        cleanup();
        h.reads = withDuty({ state: 'unavailable' });
        mountAt('duty');
        await waitFor(() => expect(line()).toHaveTextContent('How many people that is could not be counted.'));
        cleanup();
        h.reads = () => new Promise(() => undefined);
        mountAt('duty');
        expect(line()).toHaveTextContent(/^Everyone with the duty control loses it\.$/);
    });

    it('a duty reading the server could not take is never a count, and never "in use"', () => {
        // The board failed after an earlier reading: the count this browser still holds is not a reading any more.
        h.members = { members: [], onDutyCount: 3, dutyMode: 'availability', dutyUnknown: true };
        mountAt('duty');
        expect(duty().querySelector('[data-setting-now]')).toHaveTextContent('Right now: couldn’t be counted.');
        expect(duty()).not.toHaveTextContent(/d on duty/);
        expect(duty().querySelector('[data-status]')).toHaveAttribute('data-status', 'On');
    });

    it("an answer whose duty block is not the server's shape is not landed (never a count of -1 or 2.5 people)", async () => {
        const { landConsoleModules } = await import('../components/views/admin/console/modules/modulesModel');
        const ok = canvasModules();
        expect(landConsoleModules(ok)).not.toBeNull();
        expect(landConsoleModules({ modules: ok.modules })).not.toBeNull();
        for (const holders of [{ state: 'ok', data: -1 }, { state: 'ok', data: 2.5 }, { state: 'ok', data: '40' }, null, { state: 'maybe' }]) {
            expect(landConsoleModules({ ...ok, duty: { permission: 'user:toggle_duty', holders } })).toBeNull();
        }
        expect(landConsoleModules({ ...ok, duty: { holders: { state: 'ok', data: 4 } } })).toBeNull();
    });
});

// "Off · never turned on" claims a history, so it is said only when the org's record holds nothing for the module. A
// record written before the features allowlist could hold a bare `true` (the exporter still reads that form as on):
// that module WAS turned on, so it is plain "Off", never "never turned on".
describe('Modules — "never turned on" only when the record holds nothing', () => {
    it('a bare boolean in the record is a switch that was set: plain Off', async () => {
        const { moduleStateNote } = await import('../components/views/admin/console/modules/modulesModel');
        const market = MODULES.find((m) => m.key === 'marketplace');
        if (!market) throw new Error('no marketplace row');
        expect(moduleStateNote(market, false, undefined, {})).toBe('never-on');
        expect(moduleStateNote(market, false, undefined, { marketplace: { client_visible: true } })).toBe('never-on');
        expect(moduleStateNote(market, false, undefined, { marketplace: { enabled: false } })).toBeUndefined();
        expect(moduleStateNote(market, false, undefined, { marketplace: true } as never)).toBeUndefined();
        expect(moduleStateNote(market, false, undefined, { marketplace: false } as never)).toBeUndefined();
    });
});

describe('Modules — where Intelligence opens', () => {
    afterEach(cleanup);

    it('sits on the Intelligence row while it is on, and writes only `{ intel: { defaultView } }`', async () => {
        h.features = { intel: { enabled: true } };
        mountAt('intel');
        // A card header in the accent.
        expect(screen.getByRole('heading', { name: 'Where Intelligence opens' })).toHaveClass('text-accent');
        const group = within(screen.getByTestId('intel-landing-setting')).getByRole('radiogroup', { name: 'Where Intelligence opens' });
        expect(within(group).getByRole('radio', { name: 'Subject index' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(within(group).getByRole('radio', { name: 'Watch board' }));
        await waitFor(() => expect(h.updateOrgFeatures).toHaveBeenCalledWith({ intel: { defaultView: 'watch' } }));
    });

    it("reads the org's stored landing, and is gone while Intelligence is off", () => {
        h.features = { intel: { enabled: true, defaultView: 'watch' } };
        const on = mountAt('intel');
        expect(screen.getByRole('radio', { name: 'Watch board' })).toHaveAttribute('aria-checked', 'true');
        on.unmount();
        h.features = { intel: { enabled: false, defaultView: 'watch' } };
        mountAt('intel');
        expect(screen.queryByTestId('intel-landing-setting')).toBeNull();
    });
});

// =============================================================================
// An index of modules, each its switch, its state and one line, with a way in to its own page; the module's own
// settings live there, at an address that names it.
// =============================================================================
describe('Modules — the index and a page per module', () => {
    it('the index is one line per module: no consequence line, no door, no module setting drawn', () => {
        h.features = { marketplace: { enabled: true }, logistics: { enabled: true }, blueprints: { enabled: true } };
        mount();
        const card = screen.getByTestId('modules-card');
        const rows = Array.from(card.querySelectorAll('[data-module]'));
        expect(rows.length).toBeGreaterThan(10);
        for (const r of rows) expect(r).toHaveAttribute('data-setting-summary');
        expect(card.querySelector('[data-setting-consequence]')).toBeNull();
        expect(card.querySelector('[data-setting-now]')).toBeNull();
        for (const name of ['Accept part-trade in goods', 'Can clients see what the org crafts?']) expect(screen.queryByRole('switch', { name })).toBeNull();
        expect(screen.queryByTestId('debrief-window')).toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'Duty shifts' })).toBeNull();
        // Its one line: what it holds while on, else what it does.
        const academy = MODULES.find((m) => m.key === 'academy');
        expect(screen.getByRole('region', { name: 'Academy' })).toHaveTextContent(academy?.does ?? '');
        // The switch still flips from the index, through its consequence confirm.
        fireEvent.click(switchOf('Wiki'));
        expect(confirmDialog()).toHaveTextContent(/Turn off: Wiki/);
    });

    // A grid of cards, Settings only where the module's own page holds settings of its own, a parent's features, or Duty
    // shifts' modes. Hidden, never greyed.
    it('a grid of cards: Settings only on a module whose own page holds settings or features, and only while that is so', () => {
        h.perms = new Set([...h.perms, 'admin:config:branding']);
        h.features = { marketplace: { enabled: true }, logistics: { enabled: true }, blueprints: { enabled: true } };
        mount();
        const card = screen.getByTestId('modules-card');
        const doors = () => within(card).queryAllByRole('button', { name: / settings$/ }).map((b) => b.getAttribute('aria-label')).sort();
        expect(doors()).toEqual(['Blueprints settings', 'Duty shifts settings', 'Intelligence settings', 'Logistics settings', 'Marketplace settings', 'Operations settings']);
        // A module with nothing of its own on its page carries no Settings, hidden, never greyed.
        for (const name of ['People Ops', 'Wiki', 'Fleet', 'Academy', 'Finances', 'Government', 'Quartermaster', 'Warehouse', 'External Tools']) {
            expect(within(card).queryByRole('button', { name: `${name} settings` })).toBeNull();
        }
        expect(card.querySelector('button[disabled][aria-label$=" settings"]')).toBeNull();
        // Every top-level module is its own card in a group's grid; the Logistics family is one card across it.
        const grids = card.querySelectorAll('[data-modules-grid]');
        expect(grids.length).toBeGreaterThanOrEqual(3);
        const wiki = screen.getByRole('region', { name: 'Wiki' }).closest('[data-module-card]');
        expect(wiki?.parentElement).toHaveAttribute('data-modules-grid');
        expect(document.querySelector('[data-setting-family]')?.closest('[data-module-card]')).toHaveClass('col-span-full');
        // A module whose settings mean nothing while it is off offers no way in while it is off.
        cleanup();
        h.features = { marketplace: { enabled: false }, blueprints: { enabled: true }, logistics: { enabled: true }, intel: { enabled: false } };
        mount();
        expect(screen.queryByRole('button', { name: 'Marketplace settings' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Intelligence settings' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Blueprints settings' })).toBeInTheDocument();
        // Government's page holds the Justice mode for gov:admin alone.
        cleanup();
        h.perms = new Set([...h.perms, 'gov:admin']);
        mount();
        expect(screen.getByRole('button', { name: 'Government settings' })).toBeInTheDocument();
    });

    // Help's "Turn a module on or off" names the way in the grid draws, Settings on the module's card and Duty shifts' own
    // card on the same page, never "under its switch" (the index draws no setting there).
    it("Help's answer names the controls the grid draws: Settings on a module's card, and Duty shifts' own card", async () => {
        const { HELP_ANSWER_WORDS } = await import('../lib/help/answers');
        const answer = HELP_ANSWER_WORDS.find((a) => a.id === 'turn-a-module-on-or-off');
        expect(answer?.body).toContain('press Settings on its card');
        expect(answer?.body).toContain('Duty shifts has its own card on the same page');
        expect(answer?.body).not.toContain('under its switch');
        expect(String(answer?.checked.on) >= '2026-12-01').toBe(true);
        h.perms = new Set([...h.perms, 'admin:config:branding']);
        h.features = { marketplace: { enabled: true } };
        mount();
        const marketplace = screen.getByRole('region', { name: 'Marketplace' }).closest('[data-module-card]') as HTMLElement;
        expect(within(marketplace).getByRole('button', { name: 'Marketplace settings' })).toHaveTextContent(/^Settings$/);
        const duty = screen.getByRole('button', { name: 'Duty shifts settings' }).closest('[data-module-card]') as HTMLElement;
        expect(duty).toHaveTextContent('Duty shifts');
        expect(duty).not.toBe(marketplace);
        expect(screen.getByTestId('modules-card')).toContainElement(duty);
    });

    it("a module with no settings of its own still answers at its address (old links keep working)", () => {
        mountAt('wiki');
        expect(h.replaceConsole).not.toHaveBeenCalled();
        expect(screen.getByRole('switch', { name: 'Wiki' })).toBeInTheDocument();
    });

    it("the way in is a history step to the module's own page; its crumb is the way back and the page's one h1", () => {
        h.perms = new Set([...h.perms, 'admin:config:branding']);
        h.features = { marketplace: { enabled: true } };
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Marketplace settings' }));
        expect(h.openConsole).toHaveBeenCalledWith('modules', 'marketplace');
        fireEvent.click(screen.getByRole('button', { name: 'Duty shifts settings' }));
        expect(h.openConsole).toHaveBeenCalledWith('modules', 'duty');
        cleanup();
        h.openConsole.mockClear();
        mountAt('marketplace');
        const h1s = screen.getAllByRole('heading', { level: 1 });
        expect(h1s).toHaveLength(1);
        expect(h1s[0]).toHaveTextContent('Marketplace');
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Modules' }));
        expect(h.openConsole).toHaveBeenCalledWith('modules', null);
        expect(h.replaceConsole).not.toHaveBeenCalled();
    });

    it("an address naming no module this viewer is drawn goes back to the index by a replace, never a push", () => {
        // A feature whose parent is off is not on the index, so not at its address either.
        mountAt('warehouse');
        expect(h.replaceConsole).toHaveBeenCalledWith('modules', null);
        expect(screen.queryByRole('switch', { name: 'Warehouse' })).toBeNull();
        cleanup();
        h.replaceConsole.mockClear();
        mountAt('nothing-here');
        expect(h.replaceConsole).toHaveBeenCalledWith('modules', null);
        // A gov:admin alone is drawn Government only: Marketplace's page and Duty's are not theirs.
        for (const item of ['marketplace', 'duty']) {
            cleanup();
            h.replaceConsole.mockClear();
            h.perms = new Set(['gov:admin']);
            mountAt(item);
            expect(h.replaceConsole).toHaveBeenCalledWith('modules', null);
        }
        expect(h.openConsole).not.toHaveBeenCalled();
    });
});
