import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';
import { CANVAS_BUNDLE, OWNER_PERMISSIONS, canvasHome, pageMeta } from './fixtures/consoleCanvasOrg';
import { consolePagesFor, type ConsolePageId } from '../lib/adminConsole/pages';
import { moveKeysWords, readerOnMac } from '../lib/readerKeys';
import { areaTabs } from '../components/views/admin/console/shell/consoleNav';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Admin Console › People: Recruiting, Onboarding and cases, Interview protocols
// =============================================================================
// Driven through the REAL AdminPanelView and its frame with the real NavigationProvider; the setup read and the writers
// answered here. Pinned:
//   - each page opens on hr:admin (the writers' permission) and only while People Ops is on; nobody else sees it;
//   - the stage table moves a stage by the reader's keys and by its buttons, never the locked first or last stage,
//     and the save sends the new order on the pipeline's version.
//   - every writer is a compare-and-set: a stale answer drops the draft, reads again and SAYS so; any other refusal is
//     the server's words; only the fields changed are sent.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    reads: new Map<string, () => unknown>(),
    readLog: [] as string[],
    rpc: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    bundle: {} as Record<string, unknown>,
    formatDate: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC' } }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const key = decodeURIComponent(q);
            h.readLog.push(key);
            const answer = h.reads.get(key) ?? h.reads.get(key.split('&')[0]);
            if (!answer) throw new Error(`no read for ${key}`);
            return answer();
        },
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 7, name: 'Jim Halloran', roleId: 4, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: h.features, memberCount: 412, memberLimit: 500, clientRoleId: 1 },
        governmentsFeatureConfig: { enabled: false },
        rpcAction: h.rpc,
        refreshMainState: vi.fn(async () => undefined),
        refreshWiki: vi.fn(async () => undefined),
        radioChannels: [],
        isFetching: {},
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentsFeatureConfig: { enabled: false }, governmentConfig: null, governmentBranches: [], governmentPositions: [], refreshGovernment: async () => undefined }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.bundle }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '', dutyTimeoutMinutes: 30 },
        discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {}, starCommsConfig: { configured: false },
        updateOrgFeatures: vi.fn(async () => undefined), updateBrandingConfig: vi.fn(async () => undefined),
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ openIssueEamModal: vi.fn(), openAdjustReputationModal: vi.fn(), openReputationHistoryModal: vi.fn() }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => ({ debriefLockDays: 14 }) }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;
await Promise.all([import('../components/views/admin/console/registry/people'), import('../components/views/admin/console/home/HomePage')]);

function Console({ page, item = null }: { page: ConsolePageId; item?: string | null }) {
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
    const { consolePage, consoleItem } = useNavigation();
    return <span data-testid="where">{`${consolePage}:${consoleItem ?? ''}`}</span>;
}

const TIERS = { application: 'routine', transfer: 'routine', vetting: 'restricted', conduct: 'routine', ban_appeal: 'restricted' };
function setupAnswer(over: { version?: number; pipelineVersion?: number; stages?: unknown[]; checklist?: unknown[]; protocols?: unknown[]; recusalScope?: unknown } = {}) {
    return {
        peopleOpsSetup: {
            settings: {
                stored: true, sponsorshipMode: 'referral', declineCooldownDays: 30, openingsModel: 'named', probationDays: 30, caseSlaDays: 7,
                defaultTiers: { ...TIERS }, version: over.version ?? 4, pipelineVersion: over.pipelineVersion ?? 2, updatedAt: null,
                ...('recusalScope' in over ? (over.recusalScope === undefined ? {} : { recusalScope: over.recusalScope }) : { recusalScope: 'chain' }),
            },
            stages: over.stages ?? [
                { id: 's1', name: 'Applied', stageType: 'review', position: 1, dueDays: 1 },
                { id: 's2', name: 'Read', stageType: 'screening', position: 2, dueDays: 2 },
                { id: 's3', name: 'Chat', stageType: 'conversation', position: 3, dueDays: 7 },
                { id: 's4', name: 'Decided', stageType: 'decision', position: 4, dueDays: null },
            ],
            checklist: over.checklist ?? [{ id: 'c1', label: 'Read the handbook', position: 1 }, { id: 'c2', label: 'Fly a training op', position: 2 }],
            protocols: over.protocols ?? [{ id: 4, name: 'Pilot screen', description: 'For pilots', updatedAt: '2026-10-01T00:00:00Z', questions: [{ id: 41, text: 'Why us?', order: 1 }, { id: 42, text: 'Your ship?', order: 2 }] }],
        },
    };
}
let setup = setupAnswer();
const setReads = () => {
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('people.recruiting', 'hr:admin'),
        people_ops_setup: () => setup,
    }));
};
const refusal = (message: string, code: string, status = 409) => Object.assign(new Error(`${message} (ref: r-1)`), { code, status });
const rpcCalls = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).map(([, p]) => p);
const setupReads = () => h.readLog.filter((q) => q === 'people_ops_setup').length;

function arrange() {
    h.perms = new Set([...OWNER_PERMISSIONS, 'hr:admin']);
    h.features = { hr: { enabled: true } };
    h.readLog = [];
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({});
    h.addToast.mockReset();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.bundle = { ...CANVAS_BUNDLE, allUsers: CANVAS_BUNDLE.members };
    setup = setupAnswer();
    setReads();
    window.history.replaceState({}, '', '/');
}
beforeAll(async () => {
    arrange();
    render(<Console page="people.recruiting" />);
    await screen.findByTestId('console-recruiting', undefined, { timeout: 60_000 });
    cleanup();
}, timeBudget(90_000));
beforeEach(arrange);
afterEach(() => cleanup());

const moduleOn = (on: boolean) => (k: string) => (k === 'hr' ? on : true);

describe('each page on its permission, while People Ops is on', () => {
    it('hr:admin opens all three; hr:manager, hr:recruiter and an owner without hr:admin open none; People Ops off closes them', () => {
        const ids = ['people.recruiting', 'people.onboarding', 'people.protocols'];
        expect(consolePagesFor(['hr:admin'], moduleOn(true)).filter((p) => ids.includes(p))).toEqual(ids);
        for (const held of [['hr:manager'], ['hr:recruiter'], [...OWNER_PERMISSIONS]]) {
            expect(consolePagesFor(held, moduleOn(true)).filter((p) => ids.includes(p)), held.join()).toEqual([]);
        }
        expect(consolePagesFor(['hr:admin'], moduleOn(false)).filter((p) => ids.includes(p))).toEqual([]);
    });

    it('the People area lists them as its tabs for an hr:admin viewer, and not for one without it', async () => {
        render(<Console page="people.recruiting" />);
        await screen.findByTestId('console-recruiting', undefined, { timeout: 20_000 });
        // A settings page sits at the reading width.
        expect(document.querySelector('[data-console-page="people.recruiting"] [data-console-explainer]')?.parentElement?.className).toContain('max-w-[820px]');
        const current = document.querySelector('[aria-current="page"]') as HTMLElement;
        expect(current).toHaveTextContent('Recruiting');
        const row = current.closest('nav, ul, div') as HTMLElement;
        expect(within(row).getByText('Onboarding and cases')).toBeInTheDocument();
        expect(within(row).getByText('Interview protocols')).toBeInTheDocument();
        const owner = (id: ConsolePageId) => consolePagesFor([...OWNER_PERMISSIONS], moduleOn(true)).includes(id);
        expect(areaTabs('people', owner)).toEqual(['people.members', 'people.clients', 'people.bans', 'people.sets', 'people-asks']);
    });
});

describe('Recruiting (6a)', () => {
    it('the hint names the reader\'s keys: Alt on Windows, Option on a Mac', () => {
        expect(readerOnMac({ platform: 'Win32' })).toBe(false);
        expect(readerOnMac({ platform: 'MacIntel' })).toBe(true);
        expect(moveKeysWords(false)).toBe('Alt+↑ and Alt+↓');
        expect(moveKeysWords(true)).toBe('⌥↑ and ⌥↓');
    });

    it('Alt+↓ on a stage moves it, the locked first and last never move, and the save sends the new order on the pipeline version', async () => {
        render(<Console page="people.recruiting" />);
        const table = await screen.findByTestId('recruiting-stages');
        expect(within(table).getByText(/Alt\+↑ and Alt\+↓/)).toBeInTheDocument();
        const order = () => Array.from(table.querySelectorAll('[data-stage]')).map((el) => el.getAttribute('data-stage'));
        const row = (name: string) => table.querySelector(`[data-stage="${name}"]`) as HTMLElement;
        expect(order()).toEqual(['Applied', 'Read', 'Chat', 'Decided']);
        fireEvent.keyDown(row('Read'), { key: 'ArrowDown', altKey: true });
        expect(order()).toEqual(['Applied', 'Chat', 'Read', 'Decided']);
        expect(document.activeElement).toBe(row('Read'));
        // The locks: the first stage takes no move, and a middle stage never passes the last.
        fireEvent.keyDown(row('Applied'), { key: 'ArrowDown', altKey: true });
        fireEvent.keyDown(row('Read'), { key: 'ArrowDown', altKey: true });
        expect(order()).toEqual(['Applied', 'Chat', 'Read', 'Decided']);
        // A plain arrow is not a move.
        fireEvent.keyDown(row('Read'), { key: 'ArrowUp' });
        expect(order()).toEqual(['Applied', 'Chat', 'Read', 'Decided']);
        // The buttons make the same move.
        fireEvent.click(within(table).getByRole('button', { name: 'Move Read up' }));
        fireEvent.click(within(table).getByRole('button', { name: 'Move Read down' }));
        await act(async () => { fireEvent.click(within(table).getByRole('button', { name: 'Save stages' })); });
        await waitFor(() => expect(rpcCalls('hr:set_pipeline')).toHaveLength(1));
        expect(rpcCalls('hr:set_pipeline')[0]).toEqual({
            baseVersion: 2,
            stages: [
                { id: 's1', name: 'Applied', stageType: 'review', dueDays: 1 },
                { id: 's3', name: 'Chat', stageType: 'conversation', dueDays: 7 },
                { id: 's2', name: 'Read', stageType: 'screening', dueDays: 2 },
                { id: 's4', name: 'Decided', stageType: 'decision', dueDays: null },
            ],
        });
    });

    it('a stale pipeline (409 STALE_PIPELINE) drops the draft, reads again and says so; STAGE_IN_USE is the server\'s words', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'hr:set_pipeline') throw refusal('The pipeline changed while you were editing it. Reload to see it.', 'STALE_PIPELINE');
            return {};
        });
        render(<Console page="people.recruiting" />);
        const table = await screen.findByTestId('recruiting-stages');
        fireEvent.click(within(table).getByRole('button', { name: 'Remove Read' }));
        const before = setupReads();
        await act(async () => { fireEvent.click(within(table).getByRole('button', { name: 'Save stages' })); });
        expect(await within(table).findByText(/The stages changed while you were editing them, so they were read again/)).toBeInTheDocument();
        expect(setupReads()).toBeGreaterThan(before);
        expect(table.querySelector('[data-stage="Read"]')).not.toBeNull();
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'hr:set_pipeline') throw refusal('A stage with open applications on it can\'t be removed. Move them first.', 'STAGE_IN_USE');
            return {};
        });
        fireEvent.click(within(table).getByRole('button', { name: 'Remove Read' }));
        await act(async () => { fireEvent.click(within(table).getByRole('button', { name: 'Save stages' })); });
        expect(await within(table).findByText('A stage with open applications on it can\'t be removed. Move them first.')).toBeInTheDocument();
        expect(table.querySelector('[data-stage="Read"]')).toBeNull();
    });

    it('a preset is a ChoiceCard: choosing one asks first, then sends the preset on the pipeline version', async () => {
        render(<Console page="people.recruiting" />);
        await screen.findByTestId('recruiting-stages');
        expect(screen.getByRole('radio', { name: /Standard/ })).toBeChecked();
        await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /Full kit/ })); });
        await waitFor(() => expect(rpcCalls('hr:set_pipeline')).toEqual([{ preset: 'full', baseVersion: 2 }]));
        expect(h.confirm).toHaveBeenCalledTimes(1);
    });

    it('sponsorship, the cool-down and the openings model: only the fields changed, on the settings version; a stale answer is said and read again', async () => {
        render(<Console page="people.recruiting" />);
        const block = await screen.findByTestId('recruiting-settings');
        fireEvent.click(within(block).getByRole('radio', { name: 'Required' }));
        expect(within(block).getByTestId('sponsorship-sentence')).toHaveTextContent('No sponsor, no application.');
        await act(async () => { fireEvent.click(within(block).getByRole('button', { name: 'Save applying' })); });
        await waitFor(() => expect(rpcCalls('hr:update_settings')).toEqual([{ baseVersion: 4, sponsorshipMode: 'required' }]));
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'hr:update_settings') throw refusal('These settings changed while you were editing them. Reload to see them.', 'STALE_SETTINGS');
            return {};
        });
        fireEvent.change(within(block).getByRole('textbox', { name: 'After a decline' }), { target: { value: '14' } });
        const before = setupReads();
        await act(async () => { fireEvent.click(within(block).getByRole('button', { name: 'Save applying' })); });
        expect(await within(block).findByText(/These settings changed while you were editing them, so they were read again/)).toBeInTheDocument();
        expect(setupReads()).toBeGreaterThan(before);
        expect(within(block).getByRole('textbox', { name: 'After a decline' })).toHaveValue('30');
    });
});

describe('Onboarding and cases', () => {
    it('the checklist moves by the reader\'s keys and saves the whole list in order, ids kept, on the settings version', async () => {
        render(<Console page="people.onboarding" />);
        const list = await screen.findByTestId('onboarding-checklist', undefined, { timeout: 20_000 });
        const row = (label: string) => list.querySelector(`[data-item="${label}"]`) as HTMLElement;
        fireEvent.keyDown(row('Fly a training op'), { key: 'ArrowUp', altKey: true });
        fireEvent.click(within(list).getByRole('button', { name: 'Add an item' }));
        fireEvent.change(within(list).getByRole('textbox', { name: 'Item 3' }), { target: { value: 'Meet your sponsor' } });
        await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Save checklist' })); });
        await waitFor(() => expect(rpcCalls('hr:set_checklist')).toEqual([{
            baseVersion: 4, items: [{ id: 'c2', label: 'Fly a training op' }, { id: 'c1', label: 'Read the handbook' }, { label: 'Meet your sponsor' }],
        }]));
    });

    it('a case kind\'s default tier and the SLA send only what changed; a stale answer is said', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'hr:update_settings' && h.rpc.mock.calls.filter(([a]) => a === action).length > 1) throw refusal('stale', 'STALE_SETTINGS');
            return {};
        });
        render(<Console page="people.onboarding" />);
        const cases = await screen.findByTestId('onboarding-cases', undefined, { timeout: 20_000 });
        // Each kind's picker says what it sets (never a bare "Opens at").
        for (const kind of ['Applications', 'Transfers', 'Vetting', 'Conduct', 'Ban appeals']) {
            expect(within(cases).getByLabelText(kind), kind).toHaveAccessibleDescription('The tier a new case of this kind opens at.');
        }
        expect(within(cases).queryByText('Opens at')).toBeNull();
        // A self-filed kind never offers Sealed; conduct does.
        expect(within(within(cases).getByLabelText('Applications')).queryByRole('option', { name: 'Sealed' })).toBeNull();
        fireEvent.change(within(cases).getByLabelText('Conduct'), { target: { value: 'sealed' } });
        await act(async () => { fireEvent.click(within(cases).getByRole('button', { name: 'Save cases' })); });
        await waitFor(() => expect(rpcCalls('hr:update_settings')).toEqual([{ baseVersion: 4, defaultTiers: { conduct: 'sealed' } }]));
        fireEvent.change(within(cases).getByRole('textbox', { name: 'Response time' }), { target: { value: '10' } });
        await act(async () => { fireEvent.click(within(cases).getByRole('button', { name: 'Save cases' })); });
        expect(await within(cases).findByText(/These settings changed while you were editing them, so they were read again/)).toBeInTheDocument();
    });

    it('the recusal scope, to someone who may lift a recusal: two kit choices, the org\'s shown chosen, and a change saves only the scope on the settings version', async () => {
        h.perms.add('hr:case:override_recusal');
        render(<Console page="people.onboarding" />);
        const block = await screen.findByTestId('onboarding-recusal', undefined, { timeout: 20_000 });
        const whole = within(block).getByRole('radio', { name: /Whole chain/ });
        const direct = within(block).getByRole('radio', { name: /Direct lead only/ });
        expect(whole).toBeChecked();
        expect(direct).not.toBeChecked();
        // Each line carries both halves of its rule: the leads over the member and the members under them.
        expect(within(block).getByText('Every lead above a member, and everyone under them, stays out of their cases.')).toBeInTheDocument();
        expect(within(block).getByText("Only a member's direct lead, and anyone they directly lead, stay out of their cases.")).toBeInTheDocument();
        fireEvent.click(direct);
        await act(async () => { fireEvent.click(within(block).getByRole('button', { name: 'Save recusal' })); });
        await waitFor(() => expect(rpcCalls('hr:update_settings')).toEqual([{ baseVersion: 4, recusalScope: 'direct' }]));
        // The page reads again after a save, so what it then shows is the org's.
        await waitFor(() => expect(setupReads()).toBeGreaterThan(1));
    });

    it('without that permission the whole chain is read, not offered; an org on Direct lead only can still be put back on it', async () => {
        h.perms.delete('hr:case:override_recusal');
        render(<Console page="people.onboarding" />);
        const block = await screen.findByTestId('onboarding-recusal', undefined, { timeout: 20_000 });
        expect(within(block).queryAllByRole('radio')).toEqual([]);
        expect(within(block).queryByRole('button', { name: 'Save recusal' })).toBeNull();
        expect(within(block).getByTestId('onboarding-recusal-read')).toHaveTextContent('Whole chain. Every lead above a member, and everyone under them, stays out of their cases.');
        expect(within(block).getByText(/Only someone who may lift a recusal can choose direct lead only\./)).toBeInTheDocument();
        cleanup();
        setup = setupAnswer({ recusalScope: 'direct' });
        render(<Console page="people.onboarding" />);
        const again = await screen.findByTestId('onboarding-recusal', undefined, { timeout: 20_000 });
        fireEvent.click(within(again).getByRole('radio', { name: /Whole chain/ }));
        h.rpc.mockImplementation(async (action: string) => { if (action === 'hr:update_settings') setup = setupAnswer({ version: 5 }); return {}; });
        await act(async () => { fireEvent.click(within(again).getByRole('button', { name: 'Save recusal' })); });
        await waitFor(() => expect(rpcCalls('hr:update_settings')).toEqual([{ baseVersion: 4, recusalScope: 'chain' }]));
        // The choice is gone with the save that made it, and the save is still said.
        await waitFor(() => expect(within(screen.getByTestId('onboarding-recusal')).getByTestId('onboarding-recusal-read')).toHaveTextContent('Whole chain.'));
        expect(await within(screen.getByTestId('onboarding-recusal')).findByText('Saved.')).toBeInTheDocument();
        cleanup();
        // Another admin put it back first: the refusal is said though the choice went with the read.
        setup = setupAnswer({ recusalScope: 'direct' });
        render(<Console page="people.onboarding" />);
        const third = await screen.findByTestId('onboarding-recusal', undefined, { timeout: 20_000 });
        h.rpc.mockImplementation(async (action: string) => {
            if (action !== 'hr:update_settings') return {};
            setup = setupAnswer({ version: 5 });
            throw refusal('These settings changed while you were editing them. Reload to see them.', 'STALE_SETTINGS');
        });
        fireEvent.click(within(third).getByRole('radio', { name: /Whole chain/ }));
        await act(async () => { fireEvent.click(within(third).getByRole('button', { name: 'Save recusal' })); });
        expect(await within(screen.getByTestId('onboarding-recusal')).findByText(/These settings changed while you were editing them, so they were read again/)).toBeInTheDocument();
        expect(within(screen.getByTestId('onboarding-recusal')).queryAllByRole('radio')).toEqual([]);
    });

    it('an org on Direct lead only reads it chosen; an answer with no scope or an unknown one is never drawn as Whole chain', async () => {
        setup = setupAnswer({ recusalScope: 'direct' });
        render(<Console page="people.onboarding" />);
        const block = await screen.findByTestId('onboarding-recusal', undefined, { timeout: 20_000 });
        expect(within(block).getByRole('radio', { name: /Direct lead only/ })).toBeChecked();
        cleanup();
        for (const bad of [undefined, 'sideways']) {
            setup = setupAnswer({ recusalScope: bad });
            render(<Console page="people.onboarding" />);
            await waitFor(() => expect(setupReads()).toBeGreaterThan(0));
            await waitFor(() => expect(document.querySelector('[data-console-unavailable]')).not.toBeNull(), { timeout: 20_000 });
            expect(screen.queryByTestId('onboarding-recusal')).toBeNull();
            cleanup();
        }
    });
});

describe('Interview protocols', () => {
    it('a protocol opens as the item; a kept question keeps its id; the save is on its updated_at; a protocol in use refuses its delete in words', async () => {
        render(<Console page="people.protocols" />);
        fireEvent.click(await screen.findByRole('button', { name: /Pilot screen/ }, { timeout: 20_000 }));
        const form = await screen.findByTestId('protocol-editor');
        expect(screen.getByTestId('where')).toHaveTextContent('people.protocols:4');
        fireEvent.keyDown(within(form).getByRole('listitem', { name: 'Question 2' }), { key: 'ArrowUp', altKey: true });
        fireEvent.change(within(form).getAllByRole('textbox', { name: 'Question 1' })[0], { target: { value: 'Your ship, and why?' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save protocol' })); });
        await waitFor(() => expect(rpcCalls('hr:update_template')).toEqual([{
            id: 4, name: 'Pilot screen', description: 'For pilots', baseVersion: '2026-10-01T00:00:00Z',
            questions: [{ id: 42, text: 'Your ship, and why?' }, { id: 41, text: 'Why us?' }],
        }]));
        cleanup();
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'hr:delete_template') throw refusal('Interviews use this protocol, so it stays. Make a new one instead.', 'PROTOCOL_IN_USE');
            return {};
        });
        render(<Console page="people.protocols" item="4" />);
        const again = await screen.findByTestId('protocol-editor', undefined, { timeout: 20_000 });
        await act(async () => { fireEvent.click(within(again).getByRole('button', { name: 'Delete protocol' })); });
        expect(await within(again).findByRole('alert')).toHaveTextContent('Interviews use this protocol, so it stays. Make a new one instead.');
    });
});
