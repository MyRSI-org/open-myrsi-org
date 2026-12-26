import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, within } from '@testing-library/react';

// =============================================================================
// =============================================================================
// The hub lists the jobs THIS viewer can start. A job behind a permission they lack is folded into one line, there to read as another
// role's and never to start (a recruit sees Dispatch's job only there). A module that is off leaves its answers out altogether, the
// folded line included. A Client, known by the system Client ROLE ID (never the role's name), reads Getting set up and the Client's
// own answers and no staff answer at all. The real gate context (hooks/useJumpTo) over mocked contexts; the real hub.
// =============================================================================

const ALL_MODULES_ON = (): Record<string, { enabled: boolean }> =>
    new Proxy({}, { get: (_t, key) => (typeof key === 'string' ? { enabled: !h.off.has(key) } : undefined) }) as Record<string, { enabled: boolean }>;

const h = vi.hoisted(() => ({
    perms: null as Set<string> | null, // null: every permission
    off: new Set<string>(),
    user: { id: 7, roleId: 4, role: 'Member' } as { id: number; roleId: number; role: string },
    clientRoleId: 9,
    governments: true,
    voice: true,
    openLink: vi.fn(),
    openConsole: vi.fn(),
    setActiveView: vi.fn(),
    replaceActiveView: vi.fn(),
    openReport: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.user, hasPermission: (p: string) => (h.perms === null ? true : h.perms.has(p)) }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: h.clientRoleId, features: ALL_MODULES_ON() } }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.governments }, governmentConfig: null, governmentJustice: null }),
}));
vi.mock('../contexts/MarketplaceLiveWorkContext', () => ({ useMarketplaceLiveWork: () => null }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, replaceActiveView: h.replaceActiveView, openConsole: h.openConsole }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ radioConfig: { configured: h.voice }, starCommsConfig: null }),
}));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.openLink }));
vi.mock('../components/help/report/reportSheetContext', () => ({ useReportSheet: () => ({ openReport: h.openReport, filed: 0 }) }));

const HelpHub = (await import('../components/views/help/HelpHub')).default;
const { answersForViewer } = await import('../lib/help/hubModel');
const { HELP_ANSWERS } = await import('../lib/help/answers');

afterEach(() => {
    cleanup();
    h.perms = null;
    h.off = new Set();
    h.user = { id: 7, roleId: 4, role: 'Member' };
    h.governments = true;
    h.voice = true;
    vi.clearAllMocks();
});

// A recruit: the Member defaults the draft names, and nothing a dispatcher, an officer or an admin holds.
const RECRUIT = ['user:toggle_duty', 'request:complete', 'intel:create', 'hr:view', 'academy:view', 'fleet:manage_own', 'qm:request', 'marketplace:list', 'operations:view'];

const list = () => document.querySelector('[data-help-list]') as HTMLElement;
const listedIds = (root: Element | null = list()): string[] =>
    [...(root?.querySelectorAll('[data-help-band] [data-help-answer]') ?? [])].map((b) => b.getAttribute('data-help-answer') as string);
const theirIds = (): string[] =>
    [...document.querySelectorAll('[data-help-theirs] [data-help-answer]')].map((b) => b.getAttribute('data-help-answer') as string);
const openFold = () => {
    const fold = document.querySelector('[data-help-fold] button[aria-expanded]') as HTMLElement | null;
    if (fold && fold.getAttribute('aria-expanded') === 'false') fireEvent.click(fold);
};
const allShownIds = (): string[] => { openFold(); return [...listedIds(), ...theirIds()]; };

describe('a recruit', () => {
    it('opens on the question, with the jobs they can start in bands', () => {
        h.perms = new Set(RECRUIT);
        render(<HelpHub />);
        expect(screen.getByRole('heading', { level: 2, name: 'What are you trying to do?' })).toBeTruthy();
        expect(listedIds()).toContain('go-on-duty');
        expect(listedIds()).toContain('install-the-app');
    });

    it("sees Dispatch's job only in the folded line, marked as another role's, with who can and no button", () => {
        h.perms = new Set(RECRUIT);
        render(<HelpHub />);
        expect(listedIds()).not.toContain('take-a-job-with-a-team');
        const fold = document.querySelector('[data-help-fold] button[aria-expanded]') as HTMLElement;
        expect(fold.textContent).toMatch(/^\d+ jobs other roles do$/);
        expect(theirIds()).toEqual([]);
        openFold();
        expect(theirIds()).toContain('take-a-job-with-a-team');
        fireEvent.click(document.querySelector('[data-help-theirs] [data-help-answer="take-a-job-with-a-team"]') as HTMLElement);
        const card = document.querySelector('[data-help-shown="take-a-job-with-a-team"]') as HTMLElement;
        expect(card.querySelector('[data-help-aside]')?.textContent).toBe('Another role');
        expect(card.querySelector('[data-help-who]')?.textContent).toBe('Someone with Dispatch Units can.');
        expect(card.querySelector('[data-help-link]')).toBeNull();
        // Operations is a place the recruit opens (operations:view); planning one is still another role's job, so no button.
        fireEvent.click(document.querySelector('[data-help-theirs] [data-help-answer="plan-an-operation"]') as HTMLElement);
        const plan = document.querySelector('[data-help-shown="plan-an-operation"]') as HTMLElement;
        expect(plan.querySelector('[data-help-aside]')?.textContent).toBe('Another role');
        expect(plan.querySelector('[data-help-link]')).toBeNull();
    });

    it('a dispatcher has the same job in the list itself, with its button and no folded copy', () => {
        h.perms = new Set([...RECRUIT, 'request:dispatch']);
        render(<HelpHub />);
        expect(listedIds()).toContain('take-a-job-with-a-team');
        openFold();
        expect(theirIds()).not.toContain('take-a-job-with-a-team');
        fireEvent.click(within(list()).getByRole('button', { name: 'Take a job and put a crew on it' }));
        const card = document.querySelector('[data-help-shown="take-a-job-with-a-team"]') as HTMLElement;
        expect(card.querySelector('[data-help-who]')).toBeNull();
        fireEvent.click(card.querySelector('[data-help-link]') as HTMLElement);
        expect(h.openLink).toHaveBeenCalledWith('dispatch');
    });
});

describe('a module that is off', () => {
    it('leaves its answers out, the folded line included, for a member who holds everything and one who holds nothing', () => {
        for (const perms of [null, new Set<string>()]) {
            h.perms = perms;
            h.off = new Set(['intel']);
            render(<HelpHub />);
            const ids = allShownIds();
            expect(ids).not.toContain('warn-about-someone');
            expect(ids).not.toContain('log-a-sighting-or-record');
            expect(ids).toContain('take-a-job-with-a-team');
            cleanup();
        }
    });

    it('every module the registry names: off, exactly its answers go (Government by its own switch)', () => {
        const modules = [...new Set(HELP_ANSWERS.map((a) => a.module).filter((m): m is string => m !== null))];
        expect(modules.length, 'vacuity').toBeGreaterThan(8);
        for (const key of modules) {
            const on = (k: string) => k !== key;
            const { mine, theirs } = answersForViewer({ isClient: false, hasPermission: () => true, moduleOn: on });
            const kept = [...mine, ...theirs].map((a) => a.id);
            expect(kept, key).toEqual(HELP_ANSWERS.filter((a) => a.module !== key).map((a) => a.id));
        }
        h.governments = false;
        render(<HelpHub />);
        expect(allShownIds()).not.toContain('hold-an-election-or-pass-a-law');
    });
});

describe('a Client, by the system Client role id', () => {
    it('reads Getting set up and their own two answers, and no staff answer: nothing folded, nothing named', () => {
        h.user = { id: 7, roleId: 9, role: 'Member' }; // the role id is the Client role's, whatever its name
        render(<HelpHub />);
        const ids = listedIds();
        expect(ids).toEqual(HELP_ANSWERS.filter((a) => a.audience !== 'member').map((a) => a.id));
        expect(ids).toHaveLength(8);
        expect(document.querySelector('[data-help-fold]')).toBeNull();
        expect(document.body.textContent).not.toMatch(/Someone with|Another role/);
    });

    it('a member whose role is merely NAMED Client is a member', () => {
        h.user = { id: 7, roleId: 4, role: 'Client' };
        render(<HelpHub />);
        expect(listedIds()).toContain('take-a-job-with-a-team');
    });

    it("a Client's Settings link is My account's, never a member's record", () => {
        h.user = { id: 7, roleId: 9, role: 'Member' };
        render(<HelpHub />);
        fireEvent.click(within(list()).getByRole('button', { name: 'Get alerts when the app is closed' }));
        fireEvent.click(document.querySelector('[data-help-shown="alerts-when-closed"] [data-help-link]') as HTMLElement);
        expect(h.openLink).toHaveBeenCalledWith('?view=profile');
    });
});

describe('the search and the links', () => {
    it('"push" finds three', () => {
        render(<HelpHub />);
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'push' } });
        expect(listedIds()).toEqual(['alerts-when-closed', 'fix-stopped-pushes', 'push-to-talk-controller']);
        expect(document.querySelector('[data-help-count]')?.textContent).toBe('3 answers');
    });

    it('a console page opens through the console, and the radio is a link only where voice is set up', () => {
        render(<HelpHub />);
        fireEvent.click(within(list()).getByRole('button', { name: 'Give someone a permission' }));
        fireEvent.click(document.querySelector('[data-help-shown="give-a-permission"] [data-help-link]') as HTMLElement);
        expect(h.openConsole).toHaveBeenCalledWith('people.sets', null, 'record');
        fireEvent.click(within(list()).getByRole('button', { name: 'Join a net and talk on comms' }));
        expect(document.querySelector('[data-help-shown="join-a-net"] [data-help-link]')?.textContent).toBe('Open the radio');
        cleanup();
        h.voice = false;
        render(<HelpHub />);
        fireEvent.click(within(list()).getByRole('button', { name: 'Join a net and talk on comms' }));
        expect(document.querySelector('[data-help-shown="join-a-net"]')).not.toBeNull();
        expect(document.querySelector('[data-help-shown="join-a-net"] [data-help-link]')).toBeNull();
    });

    it('the band heads and the step card are headed in the accent', () => {
        render(<HelpHub />);
        const heads = [...document.querySelectorAll('[data-help-band] h3'), ...document.querySelectorAll('[data-help-shown] section h3')];
        expect(heads.length, 'vacuity: six bands and a step card').toBe(7);
        for (const head of heads) expect(head.className, head.textContent ?? '').toMatch(/\btext-accent\b/);
    });

    it('each answer says the build it was checked against', () => {
        render(<HelpHub />);
        expect(document.querySelector('[data-help-stamp]')?.textContent).toMatch(/^Checked against 16\.0(?:\.\d{1,3})? · \d{1,2} [A-Z][a-z]{2} 2026$/);
    });
});

// Help's pages are kit page tabs, each its own view (so the address names it and a tab is a history entry); only Report a problem
// and Ask for a feature stay buttons, because they start something.
describe("Help's pages are tabs", () => {
    const HelpFrame = async () => (await import('../components/views/help/HelpFrame')).default;

    it('Answers, Changelog and Terms for clients: page tabs, Answers selected, and the header holds the two acts alone', () => {
        render(<HelpHub />);
        const strip = screen.getByRole('tablist', { name: 'Help pages' });
        expect(within(strip).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Answers', 'Changelog', 'Terms for clients']);
        expect(within(strip).getByRole('tab', { name: 'Answers' })).toHaveAttribute('aria-selected', 'true');
        const header = document.querySelector('[data-module-header]') as HTMLElement;
        expect(within(header).getAllByRole('button').map((b) => b.textContent?.replace('Alt+B', '').trim())).toEqual(['Report a problem', 'Ask for a feature']);
        fireEvent.click(within(header).getByRole('button', { name: /Report a problem/ }));
        expect(h.openReport).toHaveBeenCalledWith('bug');
    });

    it('a tab is a view change (its own address, one history entry); the tab already open does nothing', () => {
        render(<HelpHub />);
        fireEvent.click(screen.getByRole('tab', { name: 'Changelog' }));
        expect(h.setActiveView).toHaveBeenCalledWith('changelog');
        fireEvent.click(screen.getByRole('tab', { name: 'Terms for clients' }));
        expect(h.setActiveView).toHaveBeenLastCalledWith('tos');
        h.setActiveView.mockClear();
        fireEvent.click(screen.getByRole('tab', { name: 'Answers' }));
        expect(h.setActiveView).not.toHaveBeenCalled();
    });

    // A tab walked to by an arrow key, Home or End swaps the entry in place, as every other page's tab strip does.
    it('an arrow key, Home or End walks the pages with the entry replaced; a press is still the history step', () => {
        render(<HelpHub />);
        const answers = screen.getByRole('tab', { name: 'Answers' });
        fireEvent.keyDown(answers, { key: 'ArrowRight' });
        expect(h.replaceActiveView).toHaveBeenCalledWith('changelog');
        fireEvent.keyDown(answers, { key: 'End' });
        expect(h.replaceActiveView).toHaveBeenLastCalledWith('tos');
        expect(h.setActiveView).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('tab', { name: 'Changelog' }));
        expect(h.setActiveView).toHaveBeenCalledWith('changelog');
    });

    it('after a tab choice the new page\'s strip takes the focus; a page opened any other way leaves the focus alone', async () => {
        const Frame = await HelpFrame();
        const first = render(<Frame tab="help"><p>answers</p></Frame>);
        fireEvent.click(screen.getByRole('tab', { name: 'Changelog' }));
        first.unmount();
        render(<Frame tab="changelog"><p>releases</p></Frame>);
        expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Changelog' }));
        cleanup();
        render(<Frame tab="whats-coming"><p>cards</p></Frame>);
        expect(document.activeElement).toBe(document.body);
    });
});

// Choosing an answer from a long list never snaps the page to the top.
describe('an answer chosen far down the list keeps the place', () => {
    const scroller = () => document.querySelector('[data-help-hub]') as HTMLElement;
    // The page's scroller sits 100px down the window, 800px tall; the answer pane's top is wherever the case puts it.
    const lay = (paneTop: () => number) => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const top = this.hasAttribute('data-help-hub') ? 100 : this.hasAttribute('data-help-pane') ? paneTop() : 0;
        const height = this.hasAttribute('data-help-hub') ? 800 : 0;
        return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('wide: the answer opens beside the list, which stays where it was; the focus goes to its heading without a scroll', () => {
        lay(() => 160); // the sticky pane, in sight below the scroller's top
        const focus = vi.spyOn(HTMLElement.prototype, 'focus');
        render(<HelpHub />);
        scroller().scrollTop = 900;
        fireEvent.click(within(list()).getByRole('button', { name: 'Give someone a permission' }));
        expect(scroller().scrollTop).toBe(900);
        const heading = screen.getByRole('heading', { level: 2, name: 'Give someone a permission' });
        expect(document.activeElement).toBe(heading);
        expect(focus.mock.contexts.at(-1)).toBe(heading);
        expect(focus.mock.calls.at(-1)?.[0]).toEqual({ preventScroll: true });
        // Wide, the pane holds its place in sight as the list scrolls (the CSS that keeps it there).
        expect(document.querySelector('[data-help-pane]')?.className).toMatch(/(?:^|\s)lg:sticky(?:\s|$)/);
        // The hub is a reading page with its list beside the answer, opened a bit (split, 1080px).
        expect(document.querySelector('[data-help-hub] [data-page-body]')).toHaveAttribute('data-page-body', 'split');
        expect(document.querySelector('[data-help-hub] [data-page-body]')?.className.split(/\s+/)).toContain('max-w-[1080px]');
    });

    it('narrow: the answer opens on its own at its top, and All answers brings the list back where it was, on the answer just read', () => {
        let paneTop = -400; // the list hidden, the answer pane above the scroller's sight
        lay(() => paneTop);
        render(<HelpHub />);
        scroller().scrollTop = 900;
        fireEvent.click(within(list()).getByRole('button', { name: 'Give someone a permission' }));
        expect(scroller().scrollTop).toBe(900 + (-400 - 100) - 16);
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Give someone a permission' }));
        paneTop = 116;
        fireEvent.click(screen.getByRole('button', { name: 'All answers' }));
        expect(scroller().scrollTop).toBe(900);
        expect(document.activeElement).toBe(within(list()).getByRole('button', { name: 'Give someone a permission' }));
    });

    it('a new search leaves the place to the search (no jump back down the old list)', () => {
        lay(() => -400);
        render(<HelpHub />);
        scroller().scrollTop = 900;
        fireEvent.click(within(list()).getByRole('button', { name: 'Give someone a permission' }));
        const after = scroller().scrollTop;
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'push' } });
        expect(scroller().scrollTop).toBe(after);
    });
});
