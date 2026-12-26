import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import postcss, { type AtRule, type Rule } from 'postcss';
import { arbitraryValue, cssPx } from './helpers/cssLength';

// =============================================================================
// Navigation option A's phone board (build the phone bottom bar for 16.0, surface only). Below md the foot of the screen
// holds the first four of the viewer's pinned rows and More, which opens the drawer. The bar is the sidebar's own: the REAL
// Sidebar draws it from its `visibleNav`, so for an Admin, a Member and a Client it shows exactly the sidebar's first rows
// on their own gates, the Client's count where the sidebar shows it, and nothing else. Its height is published as
// --shell-bottom-nav on a phone, and the layers pinned to the foot sit above it.
// =============================================================================

const { auth, data, gov } = vi.hoisted(() => ({
    auth: { perms: new Set<string>(), role: 'Member' },
    data: { features: {} as Record<string, unknown>, requests: [] as Array<{ id: string; clientId: number; status: string }> },
    gov: { enabled: false },
}));

vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 7, name: 'Cdr. Vale', avatarUrl: '', role: auth.role, isDuty: false },
            hasPermission: (p: string) => permissionSatisfied([...auth.perms], p),
        }),
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: data.features, clientRoleId: null }, hydratedServiceRequests: data.requests }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Test Org', iconUrl: '' }, serverBuildVersion: null }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentsFeatureConfig: { enabled: gov.enabled } }),
}));
vi.mock('../hooks/usePWAInstall', () => ({ usePWAInstall: () => ({ canInstall: false, isInstalled: false, promptInstall: () => undefined }) }));

import Sidebar from '../components/layout/Sidebar';
import ToastHost from '../components/shared/ui/surface/Toast';
import { PHONE_BAR_QUERY } from '../components/layout/shellIds';
import { CLIENT_NAV, PINNED, PHONE_BAR_TABS } from '../lib/navManifest';

const ALL_PERMS = [
    'request:dispatch', 'operations:view', 'intel:view', 'user:toggle_duty', 'user:view:roster', 'hr:view', 'fleet:view',
    'alliance:view', 'gov:view', 'marketplace:view', 'blueprint:view', 'finance:view', 'qm:view', 'warehouse:view',
    'academy:view', 'wiki:view', 'radio:manage', 'admin:access', 'admin:broadcast:eam',
];
const ALL_FEATURES = Object.fromEntries(
    ['marketplace', 'blueprints', 'finances', 'quartermaster', 'warehouse', 'academy'].map(k => [k, { enabled: true, client_visible: true }]),
);
const CLIENT_PERMS = ['request:create', 'request:cancel', 'request:rate', 'marketplace:view', 'marketplace:contract', 'blueprint:view', 'blueprint:request'];

const asAdmin = () => { auth.role = 'Admin'; auth.perms = new Set(ALL_PERMS); data.features = ALL_FEATURES; gov.enabled = true; };
const asMember = (perms: string[]) => { auth.role = 'Member'; auth.perms = new Set(perms); data.features = ALL_FEATURES; };
const asClient = () => { auth.role = 'Client'; auth.perms = new Set(CLIENT_PERMS); data.features = ALL_FEATURES; };

function mount(props: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
    const setActiveView = vi.fn();
    const setIsMobileOpen = vi.fn();
    const el = (p: Partial<React.ComponentProps<typeof Sidebar>>) => (
        <Sidebar activeView="dashboard" setActiveView={setActiveView} isSidebarCollapsed={false} setIsSidebarCollapsed={() => undefined}
            isMobileOpen={false} setIsMobileOpen={setIsMobileOpen} {...props} {...p} />
    );
    const utils = render(el({}));
    return { ...utils, setActiveView, setIsMobileOpen, rerenderWith: (p: Partial<React.ComponentProps<typeof Sidebar>>) => utils.rerender(el(p)) };
}

const bar = () => screen.getByRole('navigation', { name: 'Main sections' });
const more = () => within(bar()).getByRole('button', { name: 'More' });
const tabs = () => within(bar()).getAllByRole('button').filter(b => !b.hasAttribute('data-shell-more'));
const tabNames = () => tabs().map(b => b.getAttribute('aria-label'));
const tabWords = () => tabs().map(b => b.textContent?.trim());
/** The sidebar's rows, in the order it draws them (pinned first). */
const sidebarRows = () => within(screen.getByRole('navigation', { name: 'Primary' })).getAllByRole('button').map(b => b.textContent?.trim() ?? '');
const current = () => tabs().filter(b => b.getAttribute('aria-current') === 'page').map(b => b.getAttribute('aria-label'));
const lit = (b: HTMLElement) => (b.firstElementChild as HTMLElement).classList.contains('bg-accent-soft');

beforeEach(() => {
    data.requests = [];
    asMember([]);
    gov.enabled = false;
});
afterEach(cleanup);

describe('the bar is the sidebar\'s own: the same rows on the same gates', () => {
    it.each([
        ['an Admin', asAdmin, ['Dashboard', 'Service requests', 'Dispatch', 'Operations']],
        ['a Member with Intelligence and the roster', () => asMember(['intel:view', 'user:view:roster']), ['Dashboard', 'Service requests', 'Intelligence']],
        ['a Member who dispatches, with Operations switched off', () => { asMember(['request:dispatch', 'operations:view', 'intel:view']); data.features = { ...ALL_FEATURES, operations: { enabled: false } }; }, ['Dashboard', 'Service requests', 'Dispatch', 'Intelligence']],
        ['a Member with no permissions', () => asMember([]), ['Dashboard', 'Service requests']],
        ['a Client', asClient, ['Home', 'My requests', 'Marketplace', 'Blueprints']],
        ['a Client whose org hides Marketplace from clients', () => { asClient(); data.features = { ...ALL_FEATURES, marketplace: { enabled: true, client_visible: false } }; }, ['Home', 'My requests', 'Blueprints', 'My account']],
    ])('%s: the tabs are the sidebar\'s first rows, four at most, then More', (_who, as, expected) => {
        as();
        mount();
        expect(tabNames()).toEqual(expected);
        // Parity with what the sidebar draws for the same viewer: its first rows, in its order.
        expect(tabNames()).toEqual(sidebarRows().slice(0, expected.length));
        expect(within(bar()).getAllByRole('button').at(-1)).toBe(more());
        // The CSSOM reads a zero length back as `0px`, as a browser does.
        expect(bar().style.gridTemplateColumns).toBe(`repeat(${expected.length + 1}, minmax(0px, 1fr))`);
    });

    it('a Client never sees a member\'s destination on the bar, whatever their row still carries', () => {
        auth.role = 'Client';
        auth.perms = new Set(ALL_PERMS);
        data.features = ALL_FEATURES;
        mount();
        expect(tabNames()).toEqual(['Home', 'My requests', 'Marketplace', 'Blueprints']);
        for (const word of ['Dashboard', 'Service requests', 'Dispatch', 'Operations', 'Intelligence']) expect(tabNames()).not.toContain(word);
    });

    it('a tab shows the bar\'s shorter word where the manifest gives one, and is named by the sidebar\'s word', () => {
        asAdmin();
        mount();
        expect(tabWords()).toEqual(['Dashboard', 'Requests', 'Dispatch', 'Operations']);
        expect(within(bar()).getByRole('button', { name: 'Service requests' })).toHaveTextContent('Requests');
    });

    it('the Client\'s My requests count is on the tab as it is on the sidebar\'s row, and nowhere at zero or for a member', () => {
        asClient();
        data.requests = [{ id: 'r1', clientId: 7, status: 'Open' }, { id: 'r2', clientId: 7, status: 'Completed' }, { id: 'r3', clientId: 9, status: 'Open' }];
        const a = mount();
        expect(screen.getByTestId('nav-count-requests')).toHaveTextContent('2');
        expect(screen.getByTestId('phone-count-requests')).toHaveTextContent('2');
        expect(within(bar()).getByRole('button', { name: 'My requests 2' })).toBeInTheDocument();
        a.unmount();

        asClient();
        data.requests = [];
        const b = mount();
        expect(screen.queryByTestId('phone-count-requests')).toBeNull();
        expect(tabNames()).toContain('My requests');
        b.unmount();

        asAdmin();
        data.requests = [{ id: 'r1', clientId: 7, status: 'Open' }];
        mount();
        expect(screen.queryByTestId('phone-count-requests')).toBeNull();
        expect(within(bar()).queryAllByText(/\d/)).toHaveLength(0);
    });
});

describe('the active tab follows the view', () => {
    it('aria-current is on the tab that owns the view, a detail view included; More is lit for a drawer row and while open', () => {
        asAdmin();
        const m = mount({ activeView: 'request-detail' });
        expect(current()).toEqual(['Service requests']);
        expect(lit(more())).toBe(false);
        m.rerenderWith({ activeView: 'operation-detail' });
        expect(current()).toEqual(['Operations']);
        expect(lit(tabs()[3])).toBe(true);
        expect(lit(tabs()[0])).toBe(false);
        // A page the drawer holds (Fleet, a group row): no tab is current, and More is lit.
        m.rerenderWith({ activeView: 'fleet' });
        expect(current()).toEqual([]);
        expect(lit(more())).toBe(true);
        expect(more()).not.toHaveAttribute('aria-current');
        // A page that is no row at all (the Needs-you page): nothing is lit.
        m.rerenderWith({ activeView: 'needs-you' });
        expect(current()).toEqual([]);
        expect(lit(more())).toBe(false);
        m.rerenderWith({ activeView: 'dashboard', isMobileOpen: true });
        expect(current()).toEqual(['Dashboard']);
        expect(lit(more())).toBe(true);
    });

    it('a tab navigates as the sidebar\'s row does', () => {
        asAdmin();
        const { setActiveView, setIsMobileOpen } = mount();
        fireEvent.click(within(bar()).getByRole('button', { name: 'Operations' }));
        expect(setActiveView).toHaveBeenCalledWith('operations');
        expect(setIsMobileOpen).toHaveBeenLastCalledWith(false);
    });
});

describe('More opens the drawer', () => {
    it('More is a button that controls the drawer and says whether it is open', () => {
        asMember([]);
        const m = mount();
        const drawer = screen.getByRole('complementary', { name: 'Sidebar', hidden: true });
        expect(more()).toHaveAttribute('aria-controls', drawer.id);
        expect(more()).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(more());
        expect(m.setIsMobileOpen).toHaveBeenCalledWith(true);
        m.rerenderWith({ isMobileOpen: true });
        expect(more()).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(more());
        expect(m.setIsMobileOpen).toHaveBeenLastCalledWith(false);
    });
});

describe('keyboard and landmark', () => {
    it('a labelled nav landmark; every tab and More a button in order, in the Tab order, with a visible focus ring', () => {
        asAdmin();
        mount();
        const buttons = within(bar()).getAllByRole('button');
        expect(buttons.map(b => b.textContent?.trim())).toEqual(['Dashboard', 'Requests', 'Dispatch', 'Operations', 'More']);
        for (const b of buttons) {
            expect(b.tagName).toBe('BUTTON');
            expect(b).not.toHaveAttribute('tabindex');
            expect(b.className.split(/\s+/)).toEqual(expect.arrayContaining(['focus-visible:outline-2', 'focus-visible:outline-accent-line']));
            b.focus();
            expect(document.activeElement).toBe(b);
        }
        // Its name is its own: the drawer's landmark is Primary, and the two never share a name when the drawer opens.
        expect(screen.getAllByRole('navigation', { name: 'Primary' })).toHaveLength(1);
    });
});

const surfaces = postcss.parse(readFileSync(path.join(__dirname, '..', 'styles', 'surfaces.css'), 'utf8'));
const phone = { '--shell-inset-bottom': 34 };

describe('a phone, and only a phone, makes room for the bar', () => {
    it('the bar is not drawn from md; its height (the home indicator included) is --shell-bottom-nav below md and 0 off a phone', () => {
        asAdmin();
        mount();
        expect(bar().classList).toContain('md:hidden');
        const found: { base?: string; raised?: string; media?: string } = {};
        surfaces.walkDecls('--shell-bottom-nav', (d) => {
            const rule = d.parent as Rule;
            if (rule.selector === ':root' && rule.parent?.type === 'root') found.base = d.value;
            if (rule.selector === ':root:has([data-shell-bottom-nav])') {
                found.raised = d.value;
                found.media = (rule.parent as AtRule).params;
            }
        });
        expect(found.base).toBe('0px');
        // The bar's breakpoint is the one the pill and the focus hand-back read (shellIds), in rem as Tailwind's md is.
        expect(found.media).toBe(PHONE_BAR_QUERY);
        // The room is the bar's own height, for a phone with a home indicator and one without.
        const height = arbitraryValue(bar(), 'h-') as string;
        for (const inset of [0, 34]) expect(cssPx(String(found.raised), { '--shell-inset-bottom': inset })).toBe(cssPx(height, { '--shell-inset-bottom': inset }));
        expect(cssPx(height, { '--shell-inset-bottom': 0 })).toBe(64);
        expect(bar().classList).toContain('pb-(--shell-inset-bottom)');
        // Raised while the bar is in the document, on its root, so a layer portalled out of the shell reads it too.
        expect(document.documentElement.matches(':root:has([data-shell-bottom-nav])')).toBe(true);
        cleanup();
        expect(document.documentElement.matches(':root:has([data-shell-bottom-nav])')).toBe(false);
    });

    it('the bar sits under the drawer, a full-screen sheet, the dock line and every dialog', () => {
        asAdmin();
        mount();
        const scale: Record<string, number> = {};
        surfaces.walkDecls(/^--z-index-/, (d) => { scale[d.prop.slice('--z-index-'.length)] = Number(d.value); });
        expect(bar().classList).toContain('z-sticky');
        for (const over of ['sheet', 'overlay', 'modal', 'toast']) expect(scale.sticky, over).toBeLessThan(scale[over]);
        // The drawer's scrim and panel (z-90, z-100) cover it too.
        expect(scale.sticky).toBeLessThan(90);
    });

    it('the toast stack sits 1rem above the bar on a phone, and where it always sat without one', () => {
        const { container } = render(<ToastHost toasts={[{ id: 't1', message: 'Saved', variant: 'success', durationMs: 5000, persistent: true, createdAt: 0 }]} onDismiss={() => undefined} />);
        const at = arbitraryValue(container.firstElementChild as Element, 'bottom-') as string;
        for (const inset of [0, 34]) {
            const barH = 64 + inset;
            expect(cssPx(at, { '--shell-inset-bottom': inset, '--shell-bottom-nav': barH })).toBe(barH + 16);
            expect(cssPx(at, { '--shell-inset-bottom': inset, '--shell-bottom-nav': 0 })).toBe(Math.max(16, inset));
        }
        expect(cssPx(at, phone)).toBe(34);
    });
});

// A word on the bar is never cut. Every word any viewer can have there (each pinned row's and each of a Client's rows', by its
// bar word where the manifest gives one, and More) is measured in the shipped Space Grotesk at both the weights a tab draws
// (500 idle, 600 lit; advance widths without kerning, which only narrows a word), at the size the tab draws at that width,
// against a fifth of the width (the most columns a bar has) less the tab's side padding there: every width from 320 to 430. The
// size and the padding are read off the rendered tab's classes, a `max-[Nrem]:` one applying below N.
const FONT_DIR = path.join(__dirname, '..', 'node_modules', '@fontsource', 'space-grotesk', 'files');
/** A word's advance width in px in the woff at `file`, at `px` (its hmtx advances through its format 4 cmap). */
function advanceWidth(file: string): (word: string, px: number) => number {
    const b = readFileSync(path.join(FONT_DIR, file));
    const tables: Record<string, Buffer> = {};
    for (let i = 0; i < b.readUInt16BE(12); i++) {
        const o = 44 + i * 20;
        const off = b.readUInt32BE(o + 4), comp = b.readUInt32BE(o + 8), orig = b.readUInt32BE(o + 12);
        const raw = b.subarray(off, off + comp);
        tables[b.toString('ascii', o, o + 4)] = comp < orig ? inflateSync(raw) : raw;
    }
    const upem = tables.head.readUInt16BE(18);
    const longMetrics = tables.hhea.readUInt16BE(34);
    const cmap = tables.cmap;
    let sub = -1;
    for (let i = 0; i < cmap.readUInt16BE(2); i++) {
        const off = cmap.readUInt32BE(4 + i * 8 + 4);
        if (cmap.readUInt16BE(off) === 4) { sub = off; break; }
    }
    expect(sub, `a format 4 cmap in ${file}`).toBeGreaterThan(-1);
    const segX2 = cmap.readUInt16BE(sub + 6);
    const ends = sub + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
    const glyph = (c: number): number => {
        for (let s = 0; s < segX2 / 2; s++) {
            if (c > cmap.readUInt16BE(ends + 2 * s)) continue;
            const start = cmap.readUInt16BE(starts + 2 * s);
            if (c < start) return 0;
            const delta = cmap.readInt16BE(deltas + 2 * s), ro = cmap.readUInt16BE(ranges + 2 * s);
            if (ro === 0) return (c + delta) & 0xffff;
            const gi = cmap.readUInt16BE(ranges + 2 * s + ro + 2 * (c - start));
            return gi ? (gi + delta) & 0xffff : 0;
        }
        return 0;
    };
    return (word, px) => [...word].reduce((w, ch) => {
        const g = glyph(ch.charCodeAt(0));
        expect(g, `"${ch}" in ${file}`).toBeGreaterThan(0);
        return w + tables.hmtx.readUInt16BE(4 * Math.min(g, longMetrics - 1));
    }, 0) / upem * px;
}
/** The value of a utility (`match` captures it) on `el` at a viewport `vw` px wide: a `max-[Nrem]:` class applies below N and
 *  wins over the plain one (Tailwind emits it after), the narrowest that applies winning over a wider one. */
function utilityAt(el: Element, match: RegExp, vw: number): string | undefined {
    let plain: string | undefined;
    let narrow: { below: number; value: string } | undefined;
    for (const c of el.classList) {
        const m = /^(?:max-\[([\d.]+)rem\]:)?(.+)$/.exec(c)!;
        const value = match.exec(m[2])?.[1];
        if (value === undefined) continue;
        if (m[1] === undefined) { plain = value; continue; }
        const below = Number(m[1]) * 16;
        if (vw < below && (!narrow || below < narrow.below)) narrow = { below, value };
    }
    return narrow?.value ?? plain;
}

describe('every word fits its tab', () => {
    it('no word any viewer can have on the bar is cut, at any width from 320 to 430, idle or lit', () => {
        asAdmin();
        mount();
        const tab = tabs()[0];
        const word = tab.lastElementChild as HTMLElement;
        expect(word.classList).toContain('truncate');
        const width = { idle: advanceWidth('space-grotesk-latin-500-normal.woff'), lit: advanceWidth('space-grotesk-latin-600-normal.woff') };
        expect(tab.classList).toContain('font-semibold'); // the current tab (Dashboard) is lit
        expect(tabs()[1].classList).toContain('font-medium');
        const words = [...new Set([...PINNED, ...CLIENT_NAV].map(i => i.barLabel ?? i.label)), 'More'];
        const columns = PHONE_BAR_TABS + 1;
        const cut: string[] = [];
        for (let vw = 320; vw <= 430; vw++) {
            const sizeOf = utilityAt(word, /^text-(xs|\[\d+(?:\.\d+)?px\])$/, vw) ?? utilityAt(tab, /^text-(xs|\[\d+(?:\.\d+)?px\])$/, vw);
            expect(sizeOf, `the word's size at ${vw}`).toBeDefined();
            const size = sizeOf === 'xs' ? 12 : Number(/\[([\d.]+)px\]/.exec(String(sizeOf))![1]);
            const pad = Number(utilityAt(tab, /^px-([\d.]+)$/, vw)) * 4;
            expect(Number.isFinite(pad), `the tab's side padding at ${vw}`).toBe(true);
            const room = vw / columns - 2 * pad;
            for (const w of words) {
                const wide = Math.max(width.idle(w, size), width.lit(w, size));
                if (wide > room) cut.push(`${w} at ${vw}px: ${wide.toFixed(1)}px in ${room.toFixed(1)}px`);
            }
        }
        expect(cut).toEqual([]);
        // The measure is the real one: the sidebar's longer words would be cut at a phone's width.
        expect(width.lit('Intelligence', 12)).toBeGreaterThan(360 / columns - 8);
        expect(width.lit('My requests', 12)).toBeGreaterThan(390 / columns - 8);
    });
});
