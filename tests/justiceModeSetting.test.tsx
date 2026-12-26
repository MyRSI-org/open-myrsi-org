import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { canvasModules } from './fixtures/consoleCanvasOrg';

/**
 * The Justice mode setting. Driven through the real Modules page over a mocked read and write. Pinned.
 *   - it is Government's nested slot: drawn only while Government is on, only for gov:admin (hidden, never greyed), and
 *     nothing is read for anyone else;
 *   - it draws only `gov_justice_setup`'s answer: a failed read is Unavailable in words, never Off;
 *   - a pick asks first, in the server's facts, then writes the mode alone.
 *   - every refusal is the server's words, the confirm left open; with no government saved it says so and offers nothing;
 *   - the removal switch is there only under a hearing mode, confirmed, and writes the mode with hearsRemoval.
 */
const h = vi.hoisted(() => ({
    perms: new Set<string>(['admin:config:features', 'gov:admin']),
    govOn: true,
    rpcAction: vi.fn(async (_a: string, _p?: unknown) => ({}) as unknown),
    refreshGovernment: vi.fn(async () => {}),
    addToast: vi.fn(),
    reads: [] as string[],
    setup: (): unknown => null,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Owner', roleId: 4, permissions: [...h.perms] }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: {} }, governmentsFeatureConfig: { enabled: h.govOn }, rpcAction: h.rpcAction, refreshMainState: vi.fn(async () => {}) }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.govOn }, governmentConfig: null, refreshGovernment: h.refreshGovernment }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ updateOrgFeatures: vi.fn(async () => {}), starCommsConfig: { configured: false }, brandingConfig: { name: 'Org' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], onDutyCount: 0, dutyMode: 'off', dutyUnknown: false }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => null }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            if (q.startsWith('console_modules')) return canvasModules();
            if (q === 'gov_justice_setup') return h.setup();
            throw new Error('not this file');
        },
    },
}));

const ModulesPage = (await import('../components/views/admin/console/modules/ModulesPage')).default;
const { JUSTICE_UNREAD_WORDS, JUSTICE_WORDS } = await import('../lib/justice');

const setup = (over: Record<string, unknown> = {}) => ({
    mode: 'off', hearsRemoval: false, saved: true,
    offices: { state: 'ok', data: [] }, judges: { state: 'ok', data: 0 }, openCases: { state: 'ok', data: 0 },
    ...over,
});
// The Justice mode is on Government's own page.
const mount = () => render(<ModulesPage page="modules" item="government" />);
const slot = () => screen.findByTestId('justice-mode-table');
const radio = (mode: string) => document.querySelector(`[data-mode="${mode}"] input[type="radio"]`) as HTMLInputElement;
const dialog = () => document.querySelector('dialog') as HTMLDialogElement;
const writes = () => h.rpcAction.mock.calls.filter(([a]) => a === 'gov:set_justice_mode').map(([, p]) => p);

beforeEach(() => {
    h.perms = new Set(['admin:config:features', 'gov:admin']);
    h.govOn = true;
    h.reads = [];
    h.setup = () => setup();
    h.rpcAction.mockReset().mockResolvedValue({});
    h.refreshGovernment.mockClear();
    h.addToast.mockClear();
});
afterEach(cleanup);

describe('where it is drawn', () => {
    it('Government\'s nested slot, for gov:admin while Government is on; nobody else sees it or reads it', async () => {
        mount();
        const gov = screen.getByRole('region', { name: 'Government' });
        await waitFor(() => expect(within(gov).getByTestId('justice-mode-setting')).toBeInTheDocument());
        cleanup();

        h.reads = [];
        h.perms = new Set(['admin:config:features']);
        mount();
        await waitFor(() => expect(h.reads.some((r) => r.startsWith('console_modules'))).toBe(true));
        expect(screen.queryByTestId('justice-mode-setting')).toBeNull();
        expect(h.reads).not.toContain('gov_justice_setup');
        cleanup();

        h.reads = [];
        h.perms = new Set(['admin:config:features', 'gov:admin']);
        h.govOn = false;
        mount();
        await waitFor(() => expect(h.reads.some((r) => r.startsWith('console_modules'))).toBe(true));
        expect(screen.queryByTestId('justice-mode-setting')).toBeNull();
        expect(h.reads).not.toContain('gov_justice_setup');
    });

    it('a read that failed says so in words with Try again, and never draws Off', async () => {
        h.setup = () => { throw Object.assign(new Error('down'), { status: 503 }); };
        mount();
        expect(await screen.findByTestId('justice-mode-unavailable')).toHaveTextContent(JUSTICE_UNREAD_WORDS.mode);
        expect(screen.queryByTestId('justice-mode-table')).toBeNull();
        expect(within(screen.getByTestId('justice-mode-setting')).queryAllByRole('radio')).toHaveLength(0);
        h.setup = () => setup({ mode: 'court' });
        fireEvent.click(within(screen.getByTestId('justice-mode-unavailable')).getByRole('button', { name: 'Try again' }));
        await slot();
        expect(radio('court')).toBeChecked();
    });

    it('with no government saved it says so in the server\'s words and offers no mode', async () => {
        h.setup = () => setup({ saved: false });
        mount();
        expect(await screen.findByTestId('justice-mode-unsaved')).toHaveTextContent(JUSTICE_WORDS.NO_GOVERNMENT.words);
        expect(within(screen.getByTestId('justice-mode-setting')).queryAllByRole('radio')).toHaveLength(0);
    });
});

describe('a move', () => {
    it('the three modes as 24q draws them, the server\'s mode chosen; a pick asks first, then writes the mode alone', async () => {
        mount();
        await slot();
        expect(screen.getByTestId('justice-mode-table')).toHaveTextContent(/Off.*Default.*Tribunal.*Court/);
        expect(document.querySelector('[data-mode="court"]')).toHaveTextContent('Real effort.');
        expect(radio('off')).toBeChecked();
        fireEvent.click(radio('tribunal'));
        expect(writes()).toEqual([]);
        expect(radio('off')).toBeChecked();
        const body = within(dialog()).getByTestId('justice-mode-confirm-body');
        expect(body).toHaveTextContent('This creates a Tribunal member office with 3 seats, in a judicial branch.');
        expect(body).toHaveTextContent('Its seats start empty: a government administrator seats them.');
        fireEvent.click(within(dialog()).getByTestId('justice-mode-confirm'));
        await waitFor(() => expect(writes()).toEqual([{ mode: 'tribunal' }]));
        await waitFor(() => expect(h.refreshGovernment).toHaveBeenCalled());
    });

    it('Keep it writes nothing', async () => {
        mount();
        await slot();
        fireEvent.click(radio('court'));
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Keep it off' }));
        await waitFor(() => expect(document.querySelector('dialog')).toBeNull());
        expect(writes()).toEqual([]);
    });

    it('with a judging office in place, it names who can sit, and says when nobody does yet', async () => {
        h.setup = () => setup({ mode: 'tribunal', offices: { state: 'ok', data: [{ id: 3, name: 'Judge', abolished: false, seats: 1, holders: 0 }] }, judges: { state: 'ok', data: 0 } });
        mount();
        await slot();
        fireEvent.click(radio('court'));
        expect(within(dialog()).getByTestId('justice-mode-confirm-body')).toHaveTextContent('No one sits in a seat that can judge cases yet.');
        expect(within(dialog()).getByTestId('justice-mode-confirm-body')).not.toHaveTextContent('This creates');
    });

    it('to Off: open cases finish, judgments stand, and how many are being heard', async () => {
        h.setup = () => setup({ mode: 'court', openCases: { state: 'ok', data: 2 } });
        mount();
        await slot();
        fireEvent.click(radio('off'));
        const body = within(dialog()).getByTestId('justice-mode-confirm-body');
        expect(body).toHaveTextContent('Open cases finish. Judgments stand. No new case can be raised.');
        expect(body).toHaveTextContent('2 cases are being heard.');
        fireEvent.click(within(dialog()).getByTestId('justice-mode-confirm'));
        await waitFor(() => expect(writes()).toEqual([{ mode: 'off' }]));
    });

    it('each refusal is the server\'s words, in the confirm, which stays open', async () => {
        mount();
        await slot();
        fireEvent.click(radio('court'));
        h.rpcAction.mockRejectedValueOnce(new Error(`${JUSTICE_WORDS.OFFICE_NAME_TAKEN.words} (ref: abc123)`));
        fireEvent.click(within(dialog()).getByTestId('justice-mode-confirm'));
        expect(await within(dialog()).findByTestId('justice-mode-refusal')).toHaveTextContent(JUSTICE_WORDS.OFFICE_NAME_TAKEN.words);
        expect(within(dialog()).getByTestId('justice-mode-refusal')).not.toHaveTextContent('ref:');
        h.rpcAction.mockRejectedValueOnce(new Error(JUSTICE_WORDS.NO_GOVERNMENT.words));
        fireEvent.click(within(dialog()).getByTestId('justice-mode-confirm'));
        await waitFor(() => expect(within(dialog()).getByTestId('justice-mode-refusal')).toHaveTextContent(JUSTICE_WORDS.NO_GOVERNMENT.words));
        expect(radio('off')).toBeChecked();
        expect(h.refreshGovernment).not.toHaveBeenCalled();
    });
});

describe('removal from office', () => {
    it('only under a hearing mode; confirmed, then the mode with hearsRemoval', async () => {
        mount();
        await slot();
        expect(screen.queryByRole('switch', { name: 'The court hears removal from office' })).toBeNull();
        cleanup();

        h.setup = () => setup({ mode: 'court' });
        mount();
        await slot();
        fireEvent.click(screen.getByRole('switch', { name: 'The court hears removal from office' }));
        expect(writes()).toEqual([]);
        fireEvent.click(within(dialog()).getByRole('button', { name: /^Turn on/ }));
        await waitFor(() => expect(writes()).toEqual([{ mode: 'court', hearsRemoval: true }]));
    });
});
