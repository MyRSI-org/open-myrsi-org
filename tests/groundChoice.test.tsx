import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// Light mode in the member dashboard. The org sets the default (Branding › Colour, `themeConfig.surface`); each member may keep
// it or choose Dark or Light for themselves, per browser, the way Reduce motion is their own (tests/motionHelper.test.tsx is
// the sibling). Behaviour, not source.
//   - the choice order: a signed-in member's own, else the org's, else dark; a visitor always the org's;
//   - the first paint: the server's org ground on <body>, the body script's member ground over it, and TenantSurface landing on
//     the same ground (nothing is acted on until the boot answers), so a light choice never flashes dark;
//   - the switch (Settings › Theme) moves the open page, every tab, the status bar where it is the house default, and the
//     offline page's copy in Cache Storage;
//   - a degraded boot (the member and no theme) keeps the org's ground the server marked, never the seed's dark;
//   - the switch (lib/themeGround.ts DASHBOARD_LIGHT_LIVE) ships true; were it false (held), the body would be dark
//     whatever the org's ground or the member's stored choice, and the worker's copy left alone (`live.on`).
// =============================================================================

const h = vi.hoisted(() => ({
    seed: { enabled: false } as { enabled?: boolean; accent?: string; surface?: 'dark' | 'light' },
    theme: null as null | { enabled?: boolean; accent?: string; surface?: 'dark' | 'light' },
    user: null as null | { id: number },
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ themeConfig: h.theme ?? h.seed }), THEME_CONFIG_SEED: h.seed }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser: h.user }) }));
const live = vi.hoisted(() => ({ on: true }));
vi.mock('../lib/themeGround', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/themeGround')>();
    return { ...actual, get DASHBOARD_LIGHT_LIVE() { return live.on; } };
});

import TenantSurface from '../components/layout/TenantSurface';
import GroundCard from '../components/views/personnel/settings/GroundCard';
import {
    GROUND_ATTR, GROUND_CHANGE_EVENT, GROUND_STORE, applyDocumentGround, documentGround, effectiveGround, mirrorGroundForWorker,
    readGroundChoice, setGroundChoice, writeThemeColour,
} from '../lib/ground';
import { GROUND_BODY_SCRIPT } from '../lib/bootSplashMarkup';
import {
    GROUND_PREF_CACHE, GROUND_PREF_PATH, HOUSE_CHROME_ATTR, ORG_GROUND_ATTR, THEME_CHROME, THEME_CHROME_LIGHT, orgGroundOf,
} from '../lib/themeGround';
import { accentSurfaceVars } from '../lib/orgTheme';

const body = () => document.body;
const meta = (name: string) => document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);

/** The tenant document as api/index.ts writes it: the body root on the org's ground, the browser's parts and the status bar. */
function serverDocument(orgGround: 'dark' | 'light', ownThemeColour: string | null = null) {
    body().setAttribute('data-surface', 'console');
    body().setAttribute('data-tenant-surface', '');
    if (orgGround === 'light') { body().setAttribute(GROUND_ATTR, 'light'); body().setAttribute(ORG_GROUND_ATTR, 'light'); }
    else { body().removeAttribute(GROUND_ATTR); body().removeAttribute(ORG_GROUND_ATTR); }
    for (const name of ['color-scheme', 'theme-color']) meta(name)?.remove();
    const scheme = document.createElement('meta');
    scheme.setAttribute('name', 'color-scheme');
    scheme.setAttribute('content', orgGround);
    const bar = document.createElement('meta');
    bar.setAttribute('name', 'theme-color');
    bar.setAttribute('content', ownThemeColour ?? (orgGround === 'light' ? THEME_CHROME_LIGHT : THEME_CHROME));
    if (!ownThemeColour) bar.setAttribute(HOUSE_CHROME_ATTR, '');
    document.head.append(scheme, bar);
}

const runBodyScript = () => new Function(GROUND_BODY_SCRIPT)();

beforeEach(() => {
    window.localStorage.removeItem(GROUND_STORE);
    h.theme = null;
    h.user = null;
    live.on = true;
});
afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
    window.localStorage.removeItem(GROUND_STORE);
    for (const a of ['data-surface', 'data-tenant-surface', GROUND_ATTR, ORG_GROUND_ATTR, 'style']) body().removeAttribute(a);
    for (const name of ['color-scheme', 'theme-color']) meta(name)?.remove();
});

describe('the choice and its order', () => {
    it("absent is Org default; Dark or Light is the member's own, remembered on this browser and announced", () => {
        expect(readGroundChoice()).toBe('org');
        const heard: unknown[] = [];
        const listen = (e: Event) => heard.push((e as CustomEvent).detail);
        window.addEventListener(GROUND_CHANGE_EVENT, listen);
        setGroundChoice('light');
        expect(window.localStorage.getItem(GROUND_STORE)).toBe('light');
        expect(readGroundChoice()).toBe('light');
        setGroundChoice('org');
        expect(window.localStorage.getItem(GROUND_STORE)).toBeNull();
        expect(readGroundChoice()).toBe('org');
        window.removeEventListener(GROUND_CHANGE_EVENT, listen);
        expect(heard).toEqual(['light', 'org']);
        // anything else in the store is no choice at all
        window.localStorage.setItem(GROUND_STORE, 'sepia');
        expect(readGroundChoice()).toBe('org');
    });

    it("the member's own, else the org's, else dark", () => {
        expect(effectiveGround('light', 'dark')).toBe('light');
        expect(effectiveGround('dark', 'light')).toBe('dark');
        expect(effectiveGround('org', 'light')).toBe('light');
        expect(effectiveGround('org', orgGroundOf(undefined))).toBe('dark');
        expect(orgGroundOf({ surface: 'light' })).toBe('light');
        expect(orgGroundOf({ enabled: true, accent: '#f0b429' })).toBe('dark');
        expect(orgGroundOf({ surface: 'LIGHT' })).toBe('dark');
        expect(orgGroundOf('light')).toBe('dark');
    });

    it("a signed-in member wears their own on the body; a visitor (the door, the wizard before a session) the org's, whatever is stored", () => {
        h.theme = { enabled: false, surface: 'dark' };
        window.localStorage.setItem(GROUND_STORE, 'light');
        const visitor = render(<TenantSurface><span /></TenantSurface>);
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        visitor.unmount();
        h.user = { id: 7 };
        render(<TenantSurface><span /></TenantSurface>);
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
    });

    it('the switch moves the open page at once, the accent refitted for the new ground; Org default goes back to the org', () => {
        h.theme = { enabled: true, accent: '#7c3aed', surface: 'light' };
        h.user = { id: 7 };
        render(<TenantSurface><GroundCard /></TenantSurface>);
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
        expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Org default' })).toBeChecked();
        expect(screen.getByText('This device only')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
        expect(window.localStorage.getItem(GROUND_STORE)).toBe('dark');
        expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked();
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        expect(body().style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-accent']);

        fireEvent.click(screen.getByRole('radio', { name: 'Org default' }));
        expect(window.localStorage.getItem(GROUND_STORE)).toBeNull();
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
        expect(body().style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#7c3aed', 'light')!['--sf-accent']);
    });

    it('a choice made in another tab of the same org reaches this one', () => {
        h.theme = { enabled: false };
        h.user = { id: 7 };
        render(<TenantSurface><span /></TenantSurface>);
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        act(() => {
            window.localStorage.setItem(GROUND_STORE, 'light');
            window.dispatchEvent(new StorageEvent('storage', { key: GROUND_STORE }));
        });
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
    });
});

describe('the first paint', () => {
    it('the body script literals are the store, the attribute and the two chromes', () => {
        expect(GROUND_BODY_SCRIPT).toContain(`localStorage.getItem('${GROUND_STORE}')`);
        expect(GROUND_BODY_SCRIPT).toContain(`'${GROUND_ATTR}'`);
        expect(GROUND_BODY_SCRIPT).toContain(`[${HOUSE_CHROME_ATTR}]`);
        expect(GROUND_BODY_SCRIPT).toContain(`g==='light'?'${THEME_CHROME_LIGHT}':'${THEME_CHROME}'`);
    });

    it("a member's Light on a dark org: the body script puts it on the body, the browser's parts and the house status bar", () => {
        serverDocument('dark');
        window.localStorage.setItem(GROUND_STORE, 'light');
        runBodyScript();
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
        expect(meta('color-scheme')!.getAttribute('content')).toBe('light');
        expect(meta('theme-color')!.getAttribute('content')).toBe(THEME_CHROME_LIGHT);
    });

    it("a member's Dark on a light org takes it off; an org's own status bar colour is never touched", () => {
        serverDocument('light', '#123456');
        window.localStorage.setItem(GROUND_STORE, 'dark');
        runBodyScript();
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        expect(meta('color-scheme')!.getAttribute('content')).toBe('dark');
        expect(meta('theme-color')!.getAttribute('content')).toBe('#123456');
    });

    it("Org default (nothing stored) leaves the server's ground as it is; a refused storage throws nothing", () => {
        serverDocument('light');
        runBodyScript();
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
        expect(meta('theme-color')!.getAttribute('content')).toBe(THEME_CHROME_LIGHT);
        vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); } });
        expect(() => runBodyScript()).not.toThrow();
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
    });

    it('TenantSurface acts on nothing until the boot answers, then lands on the ground the script painted: no frame of the other one', () => {
        // a light org, a member who chose Dark: the server's light, the script's dark
        serverDocument('light');
        window.localStorage.setItem(GROUND_STORE, 'dark');
        runBodyScript();
        const watch = new MutationObserver(() => undefined);
        watch.observe(body(), { attributes: true, attributeFilter: [GROUND_ATTR] });
        // the seed config and no session yet: the body stands as the script left it
        const view = render(<TenantSurface><span /></TenantSurface>);
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        // the boot answers (config and member in one commit)
        h.theme = { enabled: false, surface: 'light' };
        h.user = { id: 7 };
        view.rerender(<TenantSurface><span /></TenantSurface>);
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        // not one change of the ground on the body from the script's paint to the shell's: never light, not even for a frame
        const changes = watch.takeRecords();
        watch.disconnect();
        expect(changes).toEqual([]);
    });

    it("a degraded boot (the member, no theme) on a light org keeps the ground the server marked for an Org default member", () => {
        // api/query.ts answers the member with no themeConfig when the full read fails: the seed stays, the server's mark stands
        serverDocument('light');
        h.user = { id: 7 };
        const watch = new MutationObserver(() => undefined);
        watch.observe(body(), { attributes: true, attributeFilter: [GROUND_ATTR] });
        const view = render(<TenantSurface><span /></TenantSurface>);
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
        expect(watch.takeRecords()).toEqual([]);
        watch.disconnect();
        // an explicit choice still wins over it, and Org default comes back to the mark
        act(() => setGroundChoice('dark'));
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        act(() => setGroundChoice('org'));
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
        // the theme lands later: the org's own from then on
        h.theme = { enabled: false, surface: 'dark' };
        view.rerender(<TenantSurface><span /></TenantSurface>);
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
    });

    it("a member's boot that carries no theme (an org that never saved one) is still an answer: the org's dark", () => {
        serverDocument('dark');
        window.localStorage.setItem(GROUND_STORE, 'light');
        h.user = { id: 7 };
        render(<TenantSurface><span /></TenantSurface>);
        expect(body().getAttribute(GROUND_ATTR)).toBe('light');
        act(() => setGroundChoice('org'));
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
    });
});

describe('the document around the body', () => {
    it("applyDocumentGround moves the body, the browser's parts and the house status bar, never an org's own colour", () => {
        serverDocument('dark');
        applyDocumentGround('light');
        expect(documentGround()).toBe('light');
        expect(meta('color-scheme')!.getAttribute('content')).toBe('light');
        expect(meta('theme-color')!.getAttribute('content')).toBe(THEME_CHROME_LIGHT);
        applyDocumentGround('dark');
        expect(documentGround()).toBe('dark');
        expect(meta('theme-color')!.getAttribute('content')).toBe(THEME_CHROME);
        serverDocument('dark', '#123456');
        applyDocumentGround('light');
        expect(meta('theme-color')!.getAttribute('content')).toBe('#123456');
    });

    it("writeThemeColour: the org's own colour unmarked; none, the chrome of the body's ground, marked as the house default", () => {
        serverDocument('light');
        writeThemeColour('#abcdef');
        expect(meta('theme-color')!.getAttribute('content')).toBe('#abcdef');
        expect(meta('theme-color')!.hasAttribute(HOUSE_CHROME_ATTR)).toBe(false);
        writeThemeColour(null);
        expect(meta('theme-color')!.getAttribute('content')).toBe(THEME_CHROME_LIGHT);
        expect(meta('theme-color')!.hasAttribute(HOUSE_CHROME_ATTR)).toBe(true);
        expect(document.head.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
    });

    it("the offline page's copy: Dark or Light written to the worker's cache, Org default taken out of it", async () => {
        const store = new Map<string, string>();
        const cache = {
            put: vi.fn(async (key: string, res: Response) => { store.set(key, await res.text()); }),
            delete: vi.fn(async (key: string) => store.delete(key)),
        };
        const open = vi.fn(async () => cache);
        vi.stubGlobal('caches', { open, has: vi.fn(async () => store.size > 0) });
        const settle = () => new Promise((r) => setTimeout(r, 0));
        setGroundChoice('light');
        await settle();
        expect(open).toHaveBeenCalledWith(GROUND_PREF_CACHE);
        expect(store.get(GROUND_PREF_PATH)).toBe('light');
        mirrorGroundForWorker('dark');
        await settle();
        expect(store.get(GROUND_PREF_PATH)).toBe('dark');
        setGroundChoice('org');
        await settle();
        expect(store.has(GROUND_PREF_PATH)).toBe(false);
    });
});

describe('the switch', () => {
    it('ships on: the member dashboard wears the light ground', async () => {
        const actual = await vi.importActual<typeof import('../lib/themeGround')>('../lib/themeGround');
        expect(actual.DASHBOARD_LIGHT_LIVE).toBe(true);
    });
});

describe('were the switch false (held), the dashboard would stay dark (DASHBOARD_LIGHT_LIVE false)', () => {
    it("a light org's member with Light stored: the body is dark, the accent's dark fit, and nothing is mirrored for the worker", () => {
        live.on = false;
        const open = vi.fn(async () => ({ put: vi.fn(), delete: vi.fn() }));
        vi.stubGlobal('caches', { open, has: vi.fn(async () => false) });
        serverDocument('dark');
        window.localStorage.setItem(GROUND_STORE, 'light');
        h.theme = { enabled: true, accent: '#7c3aed', surface: 'light' };
        h.user = { id: 7 };
        render(<TenantSurface><span /></TenantSurface>);
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        expect(meta('color-scheme')!.getAttribute('content')).toBe('dark');
        expect(meta('theme-color')!.getAttribute('content')).toBe(THEME_CHROME);
        expect(body().style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-accent']);
        expect(open).not.toHaveBeenCalled();
    });

    it('a visitor and a degraded boot are dark too, whatever the document says', () => {
        live.on = false;
        serverDocument('light');
        const visitor = render(<TenantSurface><span /></TenantSurface>);
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
        visitor.unmount();
        serverDocument('light');
        h.user = { id: 7 };
        render(<TenantSurface><span /></TenantSurface>);
        expect(body().hasAttribute(GROUND_ATTR)).toBe(false);
    });
});
