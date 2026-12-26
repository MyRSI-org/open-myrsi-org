import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, within } from '@testing-library/react';

// WHY THIS INVARIANT MATTERS
// --------------------------
// The shell's ⌘K is NAVIGATION ONLY and it lists destinations from the one manifest the
// sidebar renders and the deep-link gate answers from. Two things a static render would
// not show.
//
//   - A destination the viewer cannot open must never appear; not greyed, not on a typed
//     match, not at all
//   - the shortcut must stay out of the way: a ⌘K while typing, or while another dialog is
//     up, must do nothing (never a dialog from a dialog).
//
// So the harness drives the real window listeners, a real NavigationProvider, and the kit's
// native <dialog> (tests/setup.ts stubs showModal/close; `cancel` is dispatched by hand).

const { gate } = vi.hoisted(() => ({
    gate: { perms: new Set<string>(), role: 'Member', features: {} as Record<string, unknown>, governmentsEnabled: false },
}));
// The session's hasPermission reads the implication ladder (contexts/SessionContext.tsx).
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { role: gate.role }, hasPermission: (p: string) => permissionSatisfied([...gate.perms], p) }) };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: gate.features } }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentsFeatureConfig: { enabled: gate.governmentsEnabled } }),
}));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { useShellFlags } from '../contexts/useShellFlags';
import { SearchProvider, useSearch } from '../contexts/SearchContext';
import JumpTo from '../components/layout/JumpTo';
import { preloadJumpToCode } from '../components/layout/jumpToCode';
import { JUMP_TO_EVENT, isEditableTarget, isJumpToShortcut } from '../hooks/useJumpTo';
// The palette is code of its own: here, as a first ⌘K leaves it.
await preloadJumpToCode();

function Probe() {
    const nav = useNavigation();
    const { isOnlyCitizensOpen } = useShellFlags();
    const { globalSearchQuery } = useSearch();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="intel-has">{nav.intelHas ?? ''}</span>
            <span data-testid="intel-act">{nav.intelAct ?? ''}</span>
            <span data-testid="query">{globalSearchQuery}</span>
            <span data-testid="onlycitizens">{isOnlyCitizensOpen ? 'open' : 'closed'}</span>
            <input aria-label="a field" type="text" />
            <textarea aria-label="a textarea" />
            <div aria-label="an editor" contentEditable="true" tabIndex={0} />
        </div>
    );
}

function Authed({ children }: { children?: React.ReactNode }) {
    return (
        <NavigationProvider>
            <SearchProvider>
                <JumpTo />
                <Probe />
                {children}
            </SearchProvider>
        </NavigationProvider>
    );
}

const view = () => screen.getByTestId('view').textContent;
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]');
const optionLabels = () => screen.queryAllByRole('option').map(o => o.textContent?.replace(/\s+/g, ' ').trim());
const combobox = () => screen.getByRole('combobox');

const pressCtrlK = (target: Element | Window = window) => fireEvent.keyDown(target, { key: 'k', ctrlKey: true });
const pressCmdK = (target: Element | Window = window) => fireEvent.keyDown(target, { key: 'k', metaKey: true });
const fireJumpTo = async () => { await act(async () => { window.dispatchEvent(new CustomEvent(JUMP_TO_EVENT)); }); };
const pressEsc = () => {
    const d = dialog();
    if (!d) throw new Error('no open dialog');
    fireEvent(d, new Event('cancel', { cancelable: true }));
};

beforeEach(() => {
    gate.perms = new Set();
    gate.role = 'Member';
    gate.features = {};
    gate.governmentsEnabled = false;
});

describe('JumpTo — opening', () => {
    it('renders nothing until asked, then opens on Ctrl+K with focus in the filter', () => {
        render(<Authed />);
        expect(document.querySelector('dialog')).toBeNull();
        expect(screen.queryByRole('listbox')).toBeNull();

        pressCtrlK();
        expect(dialog()).not.toBeNull();
        expect(screen.getByRole('listbox')).toBeInTheDocument();
        expect(document.activeElement).toBe(combobox());
    });

    // rel-screen: the list's cap is a share of the visible viewport, as the kit body's 60dvh is, so on a phone the list
    // never outgrows the body and the body never scrolls as well.
    it('caps its list at a share of the visible viewport (dvh), never of the one behind the browser bars (vh)', () => {
        render(<Authed />);
        pressCtrlK();
        const caps = [...screen.getByRole('listbox').classList].filter((c) => /^max-h-/.test(c));
        expect(caps).toEqual(['max-h-[min(320px,calc(60dvh-120px))]']);
    });

    it('opens on ⌘K too, and the plain key, Shift+Ctrl+K and Alt+Ctrl+K do nothing', () => {
        render(<Authed />);
        fireEvent.keyDown(window, { key: 'k' });
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true, shiftKey: true });
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true, altKey: true });
        expect(dialog()).toBeNull();
        pressCmdK();
        expect(dialog()).not.toBeNull();
    });

    it("opens on the sidebar's app:jump-to event", async () => {
        render(<Authed />);
        await fireJumpTo();
        expect(dialog()).not.toBeNull();
    });

    it('is ignored while the viewer is typing in an input, a textarea or a contenteditable', () => {
        render(<Authed />);
        for (const name of ['a field', 'a textarea', 'an editor']) {
            const el = screen.getByLabelText(name);
            el.focus();
            pressCtrlK(el);
            expect(dialog()).toBeNull();
        }
        // The same chord from the page itself opens it.
        (document.activeElement as HTMLElement | null)?.blur();
        pressCtrlK(document.body);
        expect(dialog()).not.toBeNull();
    });

    it('is ignored while another dialog is already open — the shortcut and the event alike', async () => {
        render(
            <Authed>
                <dialog open aria-label="another">already up</dialog>
            </Authed>,
        );
        pressCtrlK();
        await fireJumpTo();
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('treats a legacy modal (role=dialog + aria-modal) as an open dialog too', () => {
        render(
            <Authed>
                <div role="dialog" aria-modal="true" aria-label="legacy">already up</div>
            </Authed>,
        );
        pressCtrlK();
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    // A closed legacy sheet that stays mounted with role=dialog aria-modal=true under an aria-hidden wrapper.
    const closedSheet = <div aria-hidden="true"><div role="dialog" aria-modal="true" aria-label="closed sheet">tree</div></div>;
    it('a closed sheet (a legacy modal under aria-hidden) does not hold it shut: Ctrl+K opens it', () => {
        render(<Authed>{closedSheet}</Authed>);
        pressCtrlK();
        expect(screen.getByRole('listbox')).toBeInTheDocument();
    });
    it('a closed sheet does not hold it shut: the app:jump-to event opens it', async () => {
        render(<Authed>{closedSheet}</Authed>);
        await fireJumpTo();
        expect(screen.getByRole('listbox')).toBeInTheDocument();
    });

    it('does not open twice: a second Ctrl+K while open is absorbed by the open dialog', () => {
        render(<Authed />);
        pressCtrlK();
        pressCtrlK();
        expect(document.querySelectorAll('dialog').length).toBe(1);
    });
});

describe('JumpTo — what it lists (only what the viewer can open)', () => {
    it('lists the pinned destinations first, then grouped ones with the group word, and only those the gates allow', () => {
        gate.perms = new Set(['operations:view', 'admin:access', 'wiki:view']);
        render(<Authed />);
        pressCtrlK();
        expect(optionLabels()).toEqual([
            'Dashboard',
            'Service requests',
            'Operations',
            // Option A: Wiki is ORG's, External tools under it; Help and the console are the foot row's, after the
            // groups, with no group word.
            'Wiki, Org',
            'External tools, Org',
            'Help',
            'Admin console',
        ]);
        expect(screen.queryByText('Dispatch')).toBeNull();
        // The arrow-key hint is a keyboard's; a coarse pointer (a phone, a tablet) never sees it.
        expect(screen.getByTestId('jump-keys-hint').className.split(/\s+/)).toContain('pointer-coarse:hidden');
        expect(screen.queryByText('HR Hub')).toBeNull();
        expect(screen.queryByText(/locked/i)).toBeNull();
    });

    it("a viewer with no permissions sees Dashboard, Service requests, External tools and Help only", () => {
        render(<Authed />);
        pressCtrlK();
        expect(optionLabels()).toEqual(['Dashboard', 'Service requests', 'External tools, Org', 'Help']);
    });

    it('External tools is a row under the Wiki: listed for a member holding nothing, found by its word, and it opens', () => {
        render(<Authed />);
        pressCtrlK();
        expect(optionLabels()).toContain('External tools, Org');
        fireEvent.change(combobox(), { target: { value: 'external' } });
        expect(optionLabels()[0]).toBe('External tools, Org');
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(view()).toBe('external-tools');
    });

    it('External tools stays out with its module off, typed or not', () => {
        gate.features = { externalTools: { enabled: false } };
        render(<Authed />);
        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'external' } });
        expect(optionLabels()).toEqual(['Search everything for “external”⏎']);
    });

    it('a gated-out destination never appears, even when its name is typed', () => {
        render(<Authed />);
        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'admin' } });
        // Only the one search action remains — never the destination the viewer cannot open.
        expect(optionLabels()).toEqual(['Search everything for “admin”⏎']);
        expect(screen.queryByRole('option', { name: /admin console/i })).toBeNull();
    });

    it('a typed query always ends with ONE search action that opens the search view with the query (the header box is gone)', () => {
        gate.perms = new Set(['admin:access']);
        render(<Authed />);
        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'adm' } });
        expect(optionLabels()).toEqual(['Admin console', 'Search everything for “adm”⏎']);
        fireEvent.keyDown(combobox(), { key: 'End' });
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(view()).toBe('search');
        expect(screen.getByTestId('query')).toHaveTextContent('adm');
        expect(dialog()).toBeNull();
    });

    it('an empty filter offers no search action, and /onlycitizens is the one command', () => {
        render(<Authed />);
        pressCtrlK();
        expect(optionLabels().some(l => /search everything/i.test(l ?? ''))).toBe(false);
        fireEvent.change(combobox(), { target: { value: '/onlycitizens' } });
        expect(optionLabels()).toEqual(['Open the OnlyCitizens feed']);
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(screen.getByTestId('onlycitizens')).toHaveTextContent('open');
        expect(view()).toBe('dashboard');
        expect(dialog()).toBeNull();
    });

    it('a feature switched off removes its destination as the sidebar would', () => {
        gate.perms = new Set(['finance:view', 'fleet:view']);
        render(<Authed />);
        pressCtrlK();
        expect(optionLabels()).toContain('Fleet, Assets');
        expect(optionLabels()).not.toContain('Finances, Assets');
        pressEsc();
        gate.features = { finances: { enabled: true } };
        pressCtrlK();
        expect(optionLabels()).toContain('Finances, Assets');
    });
});

describe('JumpTo — filtering and navigating', () => {
    it("typing filters by the label or an old name it keeps as a keyword; each opening starts empty", () => {
        gate.perms = new Set(['operations:view', 'admin:access']);
        render(<Authed />);
        pressCtrlK();
        const navOnly = () => optionLabels().filter(l => !/^Search everything/.test(l ?? ''));
        fireEvent.change(combobox(), { target: { value: 'adm' } });
        expect(navOnly()).toEqual(['Admin console']);
        // The label is the page's own word; the old one ("Operations Center") still finds it.
        fireEvent.change(combobox(), { target: { value: 'operations' } });
        expect(navOnly()).toEqual(['Operations']);
        fireEvent.change(combobox(), { target: { value: 'operations center' } });
        expect(navOnly()).toEqual(['Operations']);
        fireEvent.change(combobox(), { target: { value: 'SERVICE' } });
        expect(navOnly()).toEqual(['Service requests']);

        pressEsc();
        expect(dialog()).toBeNull();
        pressCtrlK();
        expect((combobox() as HTMLInputElement).value).toBe('');
        expect(optionLabels().length).toBe(6); // Dashboard · Service Requests · Operations · External tools · Admin · Help
    });

    it('a renamed destination is still found by its old name: "radio" finds Comms (once Radio Control)', () => {
        gate.perms = new Set(['radio:manage']);
        render(<Authed />);
        pressCtrlK();
        // The sidebar's destinations; the admin console's pages ride under them and are pinned below.
        const navOnly = () => optionLabels().filter(l => !/^Search everything/.test(l ?? '') && !/, Admin console( ·|$)/.test(l ?? ''));
        for (const typed of ['radio', 'Radio Control', 'comms']) {
            fireEvent.change(combobox(), { target: { value: typed } });
            expect(navOnly(), typed).toEqual(['Comms, Org']);
        }
        // "radio" also finds the console's Radio page, which radio:manage opens — after the sidebar's own row.
        fireEvent.change(combobox(), { target: { value: 'radio' } });
        expect(optionLabels()).toEqual(['Comms, Org', 'Radio, Admin console · Connections', 'Search everything for “radio”⏎']);
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(view()).toBe('radio-control');
    });

    it('"caution notes" finds the Advisories row of Intelligence first, and it opens the advisory filter itself', () => {
        gate.perms = new Set(['intel:view']);
        gate.features = { intel: { enabled: true } };
        render(<Authed />);
        pressCtrlK();
        for (const typed of ['caution notes', 'Cautions', 'advisories']) {
            fireEvent.change(combobox(), { target: { value: typed } });
            expect(optionLabels()[0], typed).toMatch(/^Advisories/);
        }
        fireEvent.change(combobox(), { target: { value: 'caution notes' } });
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(view()).toBe('intel');
        expect(screen.getByTestId('intel-has').textContent).toBe('advisory');
    });

    // ⌘K is one of the encounter gesture's doors. "Log sighting" opens Intelligence with the sheet up (the shell runs the
    // act once the page is there), for a viewer who may log one; nobody else is offered it.
    it('"log sighting" is a row for an intel:create holder, and it opens Intelligence with the encounter sheet\'s act', () => {
        gate.perms = new Set(['intel:create']);
        gate.features = { intel: { enabled: true } };
        render(<Authed />);
        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'log sighting' } });
        expect(optionLabels()[0]).toMatch(/^Log sighting/);
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(view()).toBe('intel');
        expect(screen.getByTestId('intel-act').textContent).toBe('sighting');
    });

    it('"log sighting" offers nothing to a viewer who may not log one', () => {
        gate.perms = new Set(['intel:view']);
        gate.features = { intel: { enabled: true } };
        render(<Authed />);
        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'log sighting' } });
        expect(optionLabels()).toEqual(['Search everything for “log sighting”⏎']);
    });

    it('"caution notes" offers no Advisories row to a viewer who cannot read them', () => {
        // The advisory read is intel:view (warrant:view is retired): a viewer who opens Intelligence on intel:create alone reads none.
        gate.perms = new Set(['intel:create']);
        gate.features = { intel: { enabled: true } };
        render(<Authed />);
        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'caution notes' } });
        expect(optionLabels()).toEqual(['Search everything for “caution notes”⏎']);
    });

    it('the old name finds nothing the viewer cannot open', () => {
        render(<Authed />);
        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'radio' } });
        expect(optionLabels()).toEqual(['Search everything for “radio”⏎']);
    });

    it('arrow keys move the active option (wrapping), aria-activedescendant follows, Enter navigates and closes', () => {
        gate.perms = new Set(['operations:view']);
        render(<Authed />);
        pressCtrlK();
        const input = combobox();
        const options = screen.getAllByRole('option');
        expect(options[0]).toHaveAttribute('aria-selected', 'true');
        expect(input).toHaveAttribute('aria-activedescendant', options[0].id);

        fireEvent.keyDown(input, { key: 'ArrowDown' });
        expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
        expect(input).toHaveAttribute('aria-activedescendant', options[1].id);

        fireEvent.keyDown(input, { key: 'ArrowUp' });
        fireEvent.keyDown(input, { key: 'ArrowUp' });
        // Wrapped to the last: Help.
        const last = screen.getAllByRole('option').at(-1);
        expect(last).toHaveAttribute('aria-selected', 'true');
        expect(last).toHaveTextContent('Help');

        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        expect(screen.getAllByRole('option')[2]).toHaveTextContent('Operations');
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(view()).toBe('operations');
        expect(dialog()).toBeNull();
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('Enter goes to the first match after filtering; with no destination match Enter is the search action', () => {
        gate.perms = new Set(['admin:access']);
        render(<Authed />);
        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'zzz' } });
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(view()).toBe('search');
        expect(screen.getByTestId('query')).toHaveTextContent('zzz');
        expect(dialog()).toBeNull();

        pressCtrlK();
        fireEvent.change(combobox(), { target: { value: 'admin' } });
        fireEvent.keyDown(combobox(), { key: 'Enter' });
        expect(view()).toBe('admin');
        expect(dialog()).toBeNull();
    });

    it('clicking an option navigates and closes', () => {
        render(<Authed />);
        pressCtrlK();
        fireEvent.click(within(screen.getByRole('listbox')).getByText('Service requests'));
        expect(view()).toBe('requests');
        expect(dialog()).toBeNull();
    });

    it('Esc closes without navigating', () => {
        render(<Authed />);
        pressCtrlK();
        fireEvent.keyDown(combobox(), { key: 'ArrowDown' });
        pressEsc();
        expect(dialog()).toBeNull();
        expect(view()).toBe('dashboard');
    });
});

// The owner's tour: "a mile long scroll wheel and the inner scroll". Measured in headless Edge: the
// list scrolled (809 px of rows in 320), and so did the DIALOG, 962 px tall in 514, because each
// grouped row's sr-only text is absolutely positioned and the list was not: its containing block was
// the dialog, so the hidden text of the rows below the fold hung past the list and grew the dialog.
// jsdom has no layout, so this pins the rule that decides it: every absolutely positioned box in the
// dialog has its containing block INSIDE its nearest scroll container, and the dialog never scrolls.
const tokens = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
const isPositioned = (el: Element) => el.tagName === 'DIALOG' || tokens(el).some(t => ['relative', 'absolute', 'fixed', 'sticky'].includes(t));
const isScroller = (el: Element) => tokens(el).some(t => /^overflow(-y)?-(auto|scroll)$/.test(t));
const nearest = (from: Element, test: (el: Element) => boolean): Element | null => {
    for (let el = from.parentElement; el; el = el.parentElement) if (test(el)) return el;
    return null;
};

describe('JumpTo — one scroll: the list', () => {
    it('the dialog clips and never scrolls; the list is the scroll container, and every row’s hidden text is contained by it', () => {
        gate.perms = new Set(['operations:view', 'admin:access', 'wiki:view', 'hr:view', 'request:dispatch']);
        render(<Authed />);
        pressCtrlK();
        const d = dialog() as HTMLDialogElement;
        const list = screen.getByRole('listbox');
        expect(tokens(d)).toContain('overflow-clip');
        expect(isScroller(d)).toBe(false);
        expect(isScroller(list)).toBe(true);

        const hidden = Array.from(list.querySelectorAll('.sr-only'));
        expect(hidden.length).toBeGreaterThan(0);
        for (const el of hidden) {
            const scroller = nearest(el, isScroller);
            const block = nearest(el, isPositioned);
            expect(scroller).toBe(list);
            // The containing block is the scroller or inside it, never the dialog outside it.
            expect(block !== null && scroller !== null && scroller.contains(block)).toBe(true);
        }
    });
});

describe('useJumpTo — the pure predicates', () => {
    it('isJumpToShortcut accepts exactly ⌘K / Ctrl+K', () => {
        const k = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);
        expect(isJumpToShortcut(k({ key: 'k', ctrlKey: true }))).toBe(true);
        expect(isJumpToShortcut(k({ key: 'K', metaKey: true }))).toBe(true);
        expect(isJumpToShortcut(k({ key: 'k' }))).toBe(false);
        expect(isJumpToShortcut(k({ key: 'k', ctrlKey: true, shiftKey: true }))).toBe(false);
        expect(isJumpToShortcut(k({ key: 'k', ctrlKey: true, altKey: true }))).toBe(false);
        expect(isJumpToShortcut(k({ key: 'j', ctrlKey: true }))).toBe(false);
    });

    it('isEditableTarget names the things a viewer types into', () => {
        const input = document.createElement('input');
        const textarea = document.createElement('textarea');
        const select = document.createElement('select');
        const editor = document.createElement('div');
        editor.setAttribute('contenteditable', 'true');
        const inner = document.createElement('span');
        editor.appendChild(inner);
        const button = document.createElement('button');
        expect(isEditableTarget(input)).toBe(true);
        expect(isEditableTarget(textarea)).toBe(true);
        expect(isEditableTarget(select)).toBe(true);
        expect(isEditableTarget(editor)).toBe(true);
        expect(isEditableTarget(inner)).toBe(true);
        expect(isEditableTarget(button)).toBe(false);
        expect(isEditableTarget(document.body)).toBe(false);
        expect(isEditableTarget(null)).toBe(false);
        expect(isEditableTarget(window)).toBe(false);
    });
});

describe("JumpTo — a row starts its screen's code before it is opened", () => {
    it('a press starts its own view at once, and the row Enter would open starts its own after 150 ms, never one typed past', async () => {
        const { registerConsoleCode, registerViewCode } = await import('../lib/screenPreload');
        const calls: string[] = [];
        const code = (k: string) => ({ preload: async () => { calls.push(k); }, isLoaded: () => false });
        registerViewCode(Object.fromEntries(['dashboard', 'requests', 'help', 'admin', 'search'].map((k) => [k, code(k)])), {});
        registerConsoleCode({ home: code('console home') });
        vi.useFakeTimers();
        try {
            render(<Authed />);
            pressCtrlK();
            fireEvent.change(combobox(), { target: { value: 'h' } });
            act(() => { vi.advanceTimersByTime(100); });
            fireEvent.change(combobox(), { target: { value: 'help' } });
            act(() => { vi.advanceTimersByTime(149); });
            expect(calls).toEqual([]);
            act(() => { vi.advanceTimersByTime(1); });
            expect(calls).toEqual(['help']);
            fireEvent.change(combobox(), { target: { value: '' } });
            const row = screen.getAllByRole('option').find((o) => o.textContent?.includes('Service requests'))!;
            fireEvent.pointerDown(row);
            expect(calls).toEqual(['help', 'requests']);
            expect(view()).toBe('dashboard');
        } finally {
            vi.useRealTimers();
            registerViewCode({}, {});
            registerConsoleCode({});
        }
    });
});
