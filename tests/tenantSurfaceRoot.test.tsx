import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// WHY THIS INVARIANT MATTERS (v16 Foundation 00)
// ----------------------------------------------
// Every `bg-panel` / `text-ink` / `border-line` in the tenant dashboard resolves against a
// `--sf-*` variable that exists ONLY inside an element carrying `data-surface`. Before v16 the
// dashboard had none — a token class compiled, built and rendered from nothing. The tenant
// root is <body> (see TenantSurface.tsx for why not a wrapper div: the modal layer portals to
// body). It must (a) be set, (b) be the console kind, (c) carry the org accent as inline
// `--sf-accent*` ON THAT ELEMENT — an override on <html> would lose the cascade to the
// `[data-surface='console']` declaration — and (d) be mounted by DashboardApp around the whole
// tree, which this file checks against the source because rendering DashboardApp needs the
// entire provider stack (the landing page learned (a) the hard way — landingSurfaceRoot.test).
//
// The ground: the same one root wears the effective ground, a signed-in member's own choice, else the org's, else dark
// (lib/ground.ts), with the accent fitted for THAT ground; the choice order and the first paint are pinned in
// tests/groundChoice.test.tsx. Live (lib/themeGround.ts DASHBOARD_LIGHT_LIVE true, the shipped state). Were it false (held), the
// root would be the dark console whatever the org or the member chose: the held case below sets it false (`live.on`).

const SEED = vi.hoisted(() => ({ enabled: false }));
let themeConfig: { enabled?: boolean; accent?: string; surface?: 'dark' | 'light' } = { enabled: false };
let currentUser: { id: number } | null = { id: 7 };
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ themeConfig }), THEME_CONFIG_SEED: SEED }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser }) }));
const live = vi.hoisted(() => ({ on: true }));
vi.mock('../lib/themeGround', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/themeGround')>();
    return { ...actual, get DASHBOARD_LIGHT_LIVE() { return live.on; } };
});

import TenantSurface from '../components/layout/TenantSurface';
import { accentSurfaceVars } from '../lib/orgTheme';
import { GROUND_STORE } from '../lib/ground';

const bodyVars = () => Array.from(document.body.style).filter((p) => p.startsWith('--sf-'));

describe('TenantSurface — the one console root of the tenant tree (= <body>)', () => {
    beforeEach(() => { themeConfig = { enabled: false }; currentUser = { id: 7 }; live.on = true; window.localStorage.removeItem(GROUND_STORE); });
    afterEach(() => {
        expect(document.body.hasAttribute('data-surface')).toBe(false);
        expect(document.body.hasAttribute('data-ground')).toBe(false);
        expect(bodyVars()).toEqual([]);
        window.localStorage.removeItem(GROUND_STORE);
    });

    // A tenant's document arrives with <body> already the console root. TenantSurface takes it as it is, and a theme change moves
    // only the vars: the root's attributes are never rewritten under a painted page.
    it('takes the root the server marked as it is, and a theme change never touches its attributes', () => {
        document.body.setAttribute('data-surface', 'console');
        document.body.setAttribute('data-tenant-surface', '');
        const observer = new MutationObserver(() => undefined);
        observer.observe(document.body, { attributes: true, attributeFilter: ['data-surface', 'data-tenant-surface'] });
        const { rerender, unmount } = render(<TenantSurface><section>content</section></TenantSurface>);
        themeConfig = { enabled: true, accent: '#E11D48' };
        rerender(<TenantSurface><section>content again</section></TenantSurface>);
        expect(bodyVars().length).toBeGreaterThan(0);
        expect(observer.takeRecords()).toEqual([]);
        expect(document.querySelectorAll('[data-surface]').length).toBe(1);
        observer.disconnect();
        unmount();
    });

    it('marks <body> as the console surface while mounted and cleans up on unmount', () => {
        const { unmount, getByText } = render(<TenantSurface><section>content</section></TenantSurface>);
        expect(document.body.getAttribute('data-surface')).toBe('console');
        expect(document.body.hasAttribute('data-tenant-surface')).toBe(true);
        // the child is inside the scoped element (body), and there is no second root anywhere
        expect(document.body.contains(getByText('content'))).toBe(true);
        expect(document.querySelectorAll('[data-surface]').length).toBe(1);
        unmount();
        expect(document.body.hasAttribute('data-surface')).toBe(false);
    });

    it('applies the org accent as the thirteen inline --sf-brand* / --sf-accent* tokens on <body> when the theme is enabled — the DARK fit on a dark org', () => {
        themeConfig = { enabled: true, accent: '#7c3aed' };
        const { unmount } = render(<TenantSurface><span /></TenantSurface>);
        const accent = document.body.style.getPropertyValue('--sf-accent');
        expect(accent).toMatch(/^oklch\(/);
        // the inks are concrete literals now — a var() would invert on a light ground
        expect(document.body.style.getPropertyValue('--sf-on-accent')).toMatch(/^#[0-9a-f]{6}$/);
        expect(document.body.style.getPropertyValue('--sf-on-brand')).toMatch(/^#[0-9a-f]{6}$/);
        // a violet accent lands in the violet band — the org's colour, not sky
        const hue = Number(accent.match(/^oklch\([\d.]+% [\d.]+ ([\d.]+)\)/)![1]);
        expect(hue).toBeGreaterThan(280);
        expect(hue).toBeLessThan(320);
        expect(bodyVars().sort()).toEqual([
            '--sf-accent', '--sf-accent-2', '--sf-accent-deep', '--sf-accent-glow',
            '--sf-accent-hover', '--sf-accent-line', '--sf-accent-soft',
            '--sf-brand', '--sf-brand-2', '--sf-brand-deep', '--sf-brand-hover',
            '--sf-on-accent', '--sf-on-brand',
        ]);
        // a dark org: the body is the dark console exactly as it always was (no data-ground, the dark fit)
        expect(document.body.style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-accent']);
        expect(document.body.hasAttribute('data-ground')).toBe(false);
        unmount();
    });

    it("were the switch false (held), a light org and a member's own Light leave <body> the dark console, with the accent's DARK fit", () => {
        live.on = false;
        themeConfig = { enabled: true, accent: '#7c3aed', surface: 'light' };
        window.localStorage.setItem(GROUND_STORE, 'light');
        const { unmount } = render(<TenantSurface><span /></TenantSurface>);
        expect(document.body.hasAttribute('data-ground')).toBe(false);
        expect(document.body.style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-accent']);
        unmount();
    });

    it('a light org puts data-ground="light" on <body> itself, the one root, with the accent\'s LIGHT fit; never a second root', () => {
        live.on = true;
        themeConfig = { enabled: true, accent: '#7c3aed', surface: 'light' };
        const { unmount } = render(<TenantSurface><span /></TenantSurface>);
        expect(document.body.getAttribute('data-ground')).toBe('light');
        expect(document.body.style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#7c3aed', 'light')!['--sf-accent']);
        expect(document.body.style.getPropertyValue('--sf-accent')).not.toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-accent']);
        expect(document.querySelectorAll('[data-surface]').length).toBe(1);
        expect(document.querySelectorAll('[data-ground]').length).toBe(1);
        unmount();
    });

    it("a member's own Dark on a light org takes the attribute off and fits the accent for dark; their Light on a dark org puts it on", () => {
        live.on = true;
        themeConfig = { enabled: true, accent: '#7c3aed', surface: 'light' };
        window.localStorage.setItem(GROUND_STORE, 'dark');
        const first = render(<TenantSurface><span /></TenantSurface>);
        expect(document.body.hasAttribute('data-ground')).toBe(false);
        expect(document.body.style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-accent']);
        first.unmount();
        themeConfig = { enabled: true, accent: '#7c3aed', surface: 'dark' };
        window.localStorage.setItem(GROUND_STORE, 'light');
        const second = render(<TenantSurface><span /></TenantSurface>);
        expect(document.body.getAttribute('data-ground')).toBe('light');
        expect(document.body.style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#7c3aed', 'light')!['--sf-accent']);
        second.unmount();
    });

    it('applies NO accent overrides when the theme is disabled (console defaults win)', () => {
        themeConfig = { enabled: false, accent: '#7c3aed' };
        const { unmount } = render(<TenantSurface><span /></TenantSurface>);
        expect(bodyVars()).toEqual([]);
        unmount();
    });

    it('ignores an accent that fails re-validation (defense in depth — never a caller string in CSSOM)', () => {
        themeConfig = { enabled: true, accent: 'red; background:url(x)' };
        const { unmount } = render(<TenantSurface><span /></TenantSurface>);
        expect(bodyVars()).toEqual([]);
        expect(document.body.getAttribute('style') || '').not.toContain('url(');
        unmount();
    });

    it('a later theme change replaces the vars, and disabling removes them', () => {
        themeConfig = { enabled: true, accent: '#ef4444' };
        const { rerender, unmount } = render(<TenantSurface><span /></TenantSurface>);
        const red = document.body.style.getPropertyValue('--sf-accent');
        themeConfig = { enabled: true, accent: '#22c55e' };
        rerender(<TenantSurface><span>again</span></TenantSurface>);
        expect(document.body.style.getPropertyValue('--sf-accent')).not.toBe(red);
        themeConfig = { enabled: false };
        rerender(<TenantSurface><span>off</span></TenantSurface>);
        expect(bodyVars()).toEqual([]);
        unmount();
    });
});

describe('DashboardApp mounts TenantSurface around the whole tenant tree', () => {
    // Rendering DashboardApp needs every provider and a live apiService, so this anchors on the
    // JSX itself (comments stripped, CRLF-safe) — the specific thing a refactor could drop.
    const src = readFileSync(resolve(__dirname, '..', 'DashboardApp.tsx'), 'utf8')
        .replace(/\r/g, '')
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
        .replace(/\/\/[^\n]*/g, '');

    it('imports TenantSurface and wraps <AppContent /> and <DeployUpdateBanner /> in it', () => {
        expect(src).toMatch(/import TenantSurface from '\.\/components\/layout\/TenantSurface'/);
        expect(src).toMatch(/<TenantSurface>\s*<AppContent \/>\s*<DeployUpdateBanner \/>\s*<\/TenantSurface>/);
        // exactly one mount
        expect(src.split('<TenantSurface>').length).toBe(2);
    });

    it('no other tenant component sets a second data-surface root', () => {
        // The kit's <Surface> is for the portal, the operator and the landing page only.
        expect(src).not.toMatch(/<Surface\b/);
        expect(src).not.toMatch(/data-surface=/);
    });
});
