import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// Help here, the panel keyed to the screen you are on.
//   - Non-modal: no scrim, no focus trap, nothing over the page: the page beside it takes clicks and keeps its focus. Narrow,
//     the kit's ModelessSheet (no backdrop, no scroll lock, not aria-modal, pointer events pass).
//   - Remembered for the session; the header icon and `?` (never while typing) open and close it.
//   - The screen's answers the viewer can start; a job here behind a permission they lack names that permission in words
//     and, for a member, who holds it; never for an admin or a clearance permission; a Client reads the words and never a
//     name (no holders read at all).
//   - House rules (Wiki pages pinned to the screen) under the answer they name, the platform's answer first; the Wiki off or
//     a Client: no read, none drawn; a failed read says so with Try again.
// =============================================================================

const h = vi.hoisted(() => ({
    view: 'dispatch',
    perms: [] as string[],
    isClient: false,
    off: new Set<string>(),
    hidden: new Set<string>(),
    setActiveView: vi.fn(),
    openLink: vi.fn(),
    readHolders: vi.fn(),
    getStateSubset: vi.fn(),
}));

const gate = () => ({
    hasPermission: (p: string) => h.perms.includes(p),
    isClient: h.isClient,
    features: new Proxy({}, { get: (_t, k) => ({ enabled: !h.off.has(String(k)), ...(h.hidden.has(String(k)) ? { client_visible: false } : {}) }) }),
    governmentsEnabled: true,
});
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ activeView: h.view, setActiveView: h.setActiveView, openConsole: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => gate() }));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.openLink }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7 }, hasPermission: (p: string) => h.perms.includes(p) }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: null, starCommsConfig: null }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: gate().features } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (...a: unknown[]) => h.getStateSubset(...a), rpc: vi.fn() } }));
vi.mock('../components/views/home/accessAskClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/home/accessAskClient')>()),
    readHolders: (...a: unknown[]) => h.readHolders(...a),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person: { name: string } }) => <span data-chip="">{person.name}</span>,
}));

const { HelpPanelProvider, useHelpPanel } = await import('../components/help/panel/helpPanelContext');
const HelpPanel = (await import('../components/help/HelpPanel')).default;
const { HelpAnswers } = await import('../components/help/panel/helpAnswersCode');
const { isUnnamedPermission, panelAnswers } = await import('../lib/help/panelModel');
const { PANEL_SESSION_KEY } = await import('../lib/help/panelKeys');
const { HELP_ANSWERS } = await import('../lib/help/answers');

// The answers' code is here, as it is once the idle pass has taken it.
await HelpAnswers.preload();

const onPage = vi.fn();
function Door() {
    const panel = useHelpPanel();
    return <button type="button" onClick={() => panel?.toggle()}>Help icon</button>;
}
function App() {
    return (
        <HelpPanelProvider>
            <div className="flex">
                <main><button type="button" onClick={onPage}>Refuse request</button><input aria-label="Search" /></main>
                <HelpPanel activeView={h.view} />
            </div>
            <Door />
        </HelpPanelProvider>
    );
}
const opened = () => window.sessionStorage.setItem(PANEL_SESSION_KEY, 'open');
const panelEl = () => document.querySelector('[data-help-panel-body]') as HTMLElement | null;
const narrow = (on: boolean) => {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true, writable: true,
        value: (q: string) => ({ matches: on && q.includes('max-width'), media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
};

beforeEach(() => {
    h.view = 'dispatch';
    h.perms = ['user:toggle_duty', 'wiki:view'];
    h.isClient = false;
    h.off = new Set();
    h.hidden = new Set();
    h.readHolders.mockReset().mockResolvedValue({
        holders: { 'request:dispatch': { state: 'ok', ids: [3, 4], more: false } },
        people: [{ id: 3, name: 'Mercer', avatarUrl: null }, { id: 4, name: 'Holland', avatarUrl: null }],
    });
    h.getStateSubset.mockReset().mockResolvedValue({ rules: [] });
    onPage.mockReset();
    window.sessionStorage.clear();
    narrow(false);
});
afterEach(() => { cleanup(); document.body.style.overflow = ''; });

describe('non-modal', () => {
    it('wide: a rail beside the page, no scrim, no modal, no scroll lock; the page takes clicks and keeps its focus', async () => {
        opened();
        render(<App />);
        const rail = document.querySelector('aside[data-help-panel]') as HTMLElement;
        expect(rail).not.toBeNull();
        expect(rail.getAttribute('aria-label')).toBe('Help here');
        expect(document.querySelector('[aria-modal]')).toBeNull();
        expect(document.querySelector('[class*="inset-0"]')).toBeNull();
        expect(document.body.style.overflow).not.toBe('hidden');
        // It did not take focus on opening, and does not take it back.
        expect(rail.contains(document.activeElement)).toBe(false);
        const page = screen.getByRole('button', { name: 'Refuse request' });
        page.focus();
        fireEvent.click(page);
        expect(onPage).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(page, { key: 'Tab' });
        expect(document.activeElement).toBe(page);
        await waitFor(() => expect(h.readHolders).toHaveBeenCalled());
    });

    it('narrow: the ModelessSheet: no backdrop, not aria-modal, no scroll lock, pointer events pass outside it', () => {
        narrow(true);
        opened();
        render(<App />);
        expect(document.querySelector('aside[data-help-panel]')).toBeNull();
        const sheet = screen.getByRole('dialog', { name: 'Help here' });
        expect(sheet.hasAttribute('aria-modal')).toBe(false);
        expect(sheet.className).toMatch(/pointer-events-auto/);
        const host = sheet.parentElement as HTMLElement;
        expect(host.className).toMatch(/pointer-events-none/);
        expect(host.querySelector('[class*="bg-slate-950/80"]')).toBeNull();
        expect(document.body.style.overflow).not.toBe('hidden');
        expect(within(sheet).getByRole('heading', { name: /Help · Dispatch/ })).toBeInTheDocument();
    });

    it("narrow: Escape meant for the page leaves the sheet open; Escape inside the sheet closes it", () => {
        narrow(true);
        opened();
        render(<App />);
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(screen.getByRole('dialog', { name: 'Help here' })).toBeInTheDocument();
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Help here' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Help here' })).toBeNull();
    });
});

describe('remembered for the session; the icon and ? open and close it', () => {
    it('closed until opened, never opening itself; open survives a remount; ? while typing is a character', () => {
        const first = render(<App />);
        expect(panelEl()).toBeNull();
        fireEvent.keyDown(window, { key: '?' });
        expect(panelEl()).not.toBeNull();
        expect(window.sessionStorage.getItem(PANEL_SESSION_KEY)).toBe('open');
        first.unmount();
        render(<App />);
        expect(panelEl()).not.toBeNull();
        // In a text field `?` types; the panel stays as it was.
        const search = screen.getByRole('textbox', { name: 'Search' });
        search.focus();
        fireEvent.keyDown(search, { key: '?' });
        expect(panelEl()).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
        expect(panelEl()).toBeNull();
        expect(window.sessionStorage.getItem(PANEL_SESSION_KEY)).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Help icon' }));
        expect(panelEl()).not.toBeNull();
    });

    it("on a request, ? is the request's own cheatsheet, never the panel's; the icon still opens it", () => {
        h.view = 'request-detail';
        render(<App />);
        fireEvent.keyDown(window, { key: '?' });
        expect(panelEl()).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Help icon' }));
        expect(panelEl()).not.toBeNull();
    });

    it('draws nothing on Help itself (the hub is the same answers)', () => {
        h.view = 'help';
        opened();
        render(<App />);
        expect(panelEl()).toBeNull();
    });

    it('? on Help changes nothing: the panel does not appear on the next screen', () => {
        h.view = 'help';
        const first = render(<App />);
        fireEvent.keyDown(window, { key: '?' });
        expect(window.sessionStorage.getItem(PANEL_SESSION_KEY)).toBeNull();
        first.unmount();
        h.view = 'dispatch';
        render(<App />);
        expect(panelEl()).toBeNull();
    });
});

describe('the permission behind a job here, and who holds it', () => {
    it('on Dispatch a recruit reads Dispatch Units in words and its holders by name; the code never', async () => {
        opened();
        render(<App />);
        const body = panelEl()!;
        expect(within(body).getByRole('button', { name: 'Go on duty and take calls' })).toBeInTheDocument();
        const line = body.querySelector('[data-help-locked="take-a-job-with-a-team"]') as HTMLElement;
        expect(line.textContent).toContain('Take a job and put a crew on it');
        expect(line.textContent).toContain('Someone with Dispatch Units can.');
        await waitFor(() => expect(within(line).getAllByText(/Mercer|Holland/)).toHaveLength(2));
        expect(h.readHolders).toHaveBeenCalledWith(['request:dispatch']);
        expect(body.textContent).not.toMatch(/request:dispatch|user:toggle_duty/);
        // The card-header rule: the panel's heads are the accent.
        expect(within(body).getByRole('heading', { name: 'Other roles here' }).className).toMatch(/\btext-accent\b/);
        expect(within(body).getByRole('button', { name: 'How it works' }).className).toMatch(/\btext-accent\b/);
        // A job they hold is theirs, never a locked line.
        expect(body.querySelector('[data-help-locked="go-on-duty"]')).toBeNull();
    });

    it('never for an admin or a clearance permission: no line, no holders read', async () => {
        h.view = 'broadcasts';
        opened();
        render(<App />);
        expect(panelEl()!.querySelector('[data-help-locked]')).toBeNull();
        cleanup();
        h.view = 'admin';
        opened();
        render(<App />);
        // The console's jobs (each behind an admin:* permission) are never named here; Member reports' support:triage is no
        // admin or clearance permission, so its words show, and no name.
        const body = panelEl()!;
        for (const id of ['give-a-permission', 'turn-a-module-on-or-off', 'connect-discord', 'ban-and-lift-a-ban']) {
            expect(body.querySelector(`[data-help-locked="${id}"]`), id).toBeNull();
        }
        expect(body.querySelector('[data-help-locked="answer-member-reports"]')?.textContent).toContain('Someone with Answer member reports for the org can.');
        expect(body.textContent).not.toContain('Held by');
        expect(h.readHolders).not.toHaveBeenCalled();
    });

    it('a Client (by the role id) reads only the Client topics: no member job behind a permission, no name, no holders read, no house rules read (11-22)', async () => {
        h.isClient = true;
        h.perms = ['wiki:view', 'request:create', 'marketplace:view'];
        h.view = 'requests';
        opened();
        render(<App />);
        const body = panelEl()!;
        expect(within(body).getByRole('button', { name: 'Raise a request for help' })).toBeInTheDocument();
        expect(body.querySelector('[data-help-locked]')).toBeNull();
        expect(body.textContent).not.toContain('Someone with Complete Mission can.');
        expect(body.textContent).not.toContain('Held by');
        expect(h.readHolders).not.toHaveBeenCalled();
        expect(h.getStateSubset).not.toHaveBeenCalled();
        cleanup();
        // Home: going on duty is a member's job, never offered to a Client as a permission to ask for.
        h.view = 'dashboard';
        render(<App />);
        expect(panelEl()!.querySelector('[data-help-locked]')).toBeNull();
        expect(panelEl()!.textContent).not.toContain('Go on and off duty');
    });

    it('a Client reads only the Client cards: account and the Marketplace while open to them, never the member manual (11-22); their requests are answers, no card (dispatch-6)', () => {
        h.isClient = true;
        opened();
        const foldOn = (view: string) => {
            h.view = view;
            const r = render(<App />);
            const on = panelEl()?.querySelector('section[aria-label="How it works"]') != null;
            r.unmount();
            return on;
        };
        expect(['account', 'marketplace'].map(foldOn)).toEqual([true, true]);
        expect(['requests', 'dashboard', 'request-detail'].map(foldOn)).toEqual([false, false, false]);
        expect(['me', 'people-ops', 'academy', 'government', 'operations', 'intel', 'radio-control', 'search'].map(foldOn))
            .toEqual([false, false, false, false, false, false, false, false]);
        h.hidden.add('marketplace');
        expect(foldOn('marketplace')).toBe(false);
        // A member keeps the manual.
        h.isClient = false;
        expect(['me', 'academy', 'operations'].map(foldOn)).toEqual([true, true, true]);
    });
});

describe('the panel\'s model', () => {
    const viewerOf = (isClient: boolean, perms: string[]) => ({ isClient, hasPermission: (p: string) => perms.includes(p), moduleOn: () => true });
    it('an admin or a clearance permission is never named; any other is', () => {
        for (const p of ['admin:broadcast:eam', 'admin:config:roles', 'admin:user:manage_clearance', 'intel:view:clearance']) expect(isUnnamedPermission(p), p).toBe(true);
        for (const p of ['request:dispatch', 'operations:create', 'support:triage']) expect(isUnnamedPermission(p), p).toBe(false);
    });
    it('a Client is offered no member job behind a permission on any screen (11-22)', () => {
        for (const view of ['dashboard', 'requests', 'request-detail', 'marketplace', 'dispatch', 'account']) {
            expect(panelAnswers(view, viewerOf(true, [])).locked, view).toEqual([]);
        }
        expect(panelAnswers('dashboard', viewerOf(false, [])).locked.map((l) => l.answer.id)).toContain('go-on-duty');
    });
    it('a Client is asked about no holder, even for a name on the allowlist; a member is', () => {
        const forClients = HELP_ANSWERS.map((a) => (a.id === 'take-a-job-with-a-team' ? { ...a, audience: 'client' as const } : a));
        const client = panelAnswers('dispatch', viewerOf(true, []), forClients);
        expect(client.locked.find((l) => l.answer.id === 'take-a-job-with-a-team')?.named).toBe(false);
        expect(client.holderNames).toEqual([]);
        const member = panelAnswers('dispatch', viewerOf(false, ['user:toggle_duty']));
        expect(member.holderNames).toEqual(['request:dispatch']);
    });
});

describe('house rules', () => {
    beforeEach(() => { h.perms = ['user:toggle_duty', 'request:dispatch', 'wiki:view']; });

    it('under the answer it names, the platform answer first; a rule naming none after the answers; a classified one marked', async () => {
        h.getStateSubset.mockResolvedValue({ rules: [
            { id: 'r1', title: 'Two ships for Extreme Caution', blurb: 'Never one.', answers: ['take-a-job-with-a-team'], classified: true },
            { id: 'r2', title: 'Shift change at 20:00', blurb: '', answers: [] },
        ] });
        opened();
        render(<App />);
        const r1 = (await screen.findByText('Two ships for Extreme Caution')).closest('[data-help-house-rule]') as HTMLElement;
        expect(r1.getAttribute('data-help-house-rule')).toBe('r1');
        expect(h.getStateSubset).toHaveBeenCalledWith('help_house_rules&screen=dispatch');
        const answer = document.querySelector('[data-help-panel-answer="take-a-job-with-a-team"]') as HTMLElement;
        expect(answer.contains(r1)).toBe(true);
        const answerButton = within(answer).getByRole('button', { name: 'Take a job and put a crew on it' });
        expect(answerButton.compareDocumentPosition(r1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(r1.getAttribute('data-capture')).toBe('classified');
        const after = document.querySelector('[data-help-house-rules]') as HTMLElement;
        expect(within(after).getByText('Shift change at 20:00')).toBeInTheDocument();
        expect(within(after).getByRole('heading', { name: 'House rules' }).className).toMatch(/\btext-accent\b/);
        expect(document.querySelector('[data-help-house-rule="r2"]')?.hasAttribute('data-capture')).toBe(false);
        // Every answer of the screen sits above the rules that follow them.
        const answers = document.querySelector('section[aria-label="Answers for this screen"]') as HTMLElement;
        expect(answers.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        fireEvent.click(within(r1).getByRole('button', { name: 'Two ships for Extreme Caution' }));
        expect(h.openLink).toHaveBeenCalledWith('?view=wiki&page=r1');
    });

    it('the Wiki off, or no wiki:view: nothing read, nothing drawn', async () => {
        h.off = new Set(['wiki']);
        opened();
        render(<App />);
        await waitFor(() => expect(panelEl()).not.toBeNull());
        expect(h.getStateSubset).not.toHaveBeenCalled();
        cleanup();
        h.off = new Set();
        h.perms = ['request:dispatch'];
        opened();
        render(<App />);
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(document.querySelector('[data-help-house-rules]')).toBeNull();
    });

    it('a failed read says so with Try again, never an empty list', async () => {
        h.getStateSubset.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ rules: [{ id: 'r9', title: 'Back again', blurb: '', answers: [] }] });
        opened();
        render(<App />);
        const failed = await waitFor(() => screen.getByText("Couldn't load the house rules."));
        fireEvent.click(within(failed.parentElement as HTMLElement).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(screen.getByText('Back again')).toBeInTheDocument());
    });
});

describe('the rest of the panel', () => {
    it('opens the module\'s How it works, the report door is drawn only with a host, and All answers opens Help', () => {
        opened();
        render(<App />);
        const fold = screen.getByRole('button', { name: 'How it works' });
        expect(fold.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(fold);
        expect(document.querySelector('[data-help-note="dispatch"]')).not.toBeNull();
        expect(screen.queryByRole('button', { name: /Something's broken here/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'All answers' }));
        expect(h.setActiveView).toHaveBeenCalledWith('help');
    });
});
