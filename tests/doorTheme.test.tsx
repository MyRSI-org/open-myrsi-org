import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { accentSurfaceVars, SURFACE_VAR_NAMES } from '../lib/orgTheme';
import { publicWindow } from '../lib/maintenanceWindow';
import type { MaintenanceBootAnswer } from '../types';
import { normalizeDoorPayload } from '../components/public/doorCopy';

// =============================================================================
// The door wears the org on its OWN root. What is pinned.
//   - `theme` on DoorShell spreads `data-ground` + that ground's fit inline on the shell root,
//     and nothing for null.
//   - a DARK door drafted INSIDE a LIGHT wizard is its own ground root: `closest('[data-ground]')`
//     from inside the door is the door, not the wizard (the identity step's live preview after
//     Light → save → back → Dark used to inherit the light ground under dark-fitted accents);
//   - <body> is never touched (the one body root is TenantSurface's — tests/tenantSurfaceRoot);
//   - The plate and the hero wash are BRAND shapes (`from-brand to-brand-deep`, `text-on-brand`,
//     `from-brand/25`) while the motto stays a fitted ACCENT mark (`text-accent`)
//   - every Discord fill carries `text-on-discord`, never the ground-relative `text-ink`.
//   - OrgPublicPage passes `theme` through to the shell, refusal or not, and to the column the maintenance strip shares with
//     the door, so nothing of the door stands on a member's own ground the body may wear (lib/ground.ts).
// =============================================================================

const h = vi.hoisted(() => ({ logout: vi.fn(), rpcAction: vi.fn() }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ logout: h.logout }) }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));

const DoorShell = (await import('../components/public/DoorShell')).default;
const OrgPublicPage = (await import('../components/public/OrgPublicPage')).default;
const WizardShell = (await import('../components/views/onboarding/WizardShell')).default;

type Win = Window & { __PUBLIC_PAGE__?: unknown };
const win = window as Win;

const offPayload = () => normalizeDoorPayload({
    enabled: false,
    org: { name: 'Lodestar', iconUrl: '' },
    motto: 'Escort & convoy security',
    heroImageUrl: '',
    profileImageUrl: '',
    notices: [],
})!;

const classesOf = (el: Element) => el.className.split(/\s+/);
const shell = () => screen.getByTestId('door-shell');
const rootVars = () => Array.from(shell().style).filter((p) => p.startsWith('--sf-'));
const bodyVars = () => Array.from(document.body.style).filter((p) => p.startsWith('--sf-'));

beforeEach(() => {
    delete win.__PUBLIC_PAGE__;
    window.sessionStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'not_found' }) })));
});
afterEach(() => {
    vi.unstubAllGlobals();
    expect(document.body.hasAttribute('data-ground')).toBe(false);
    expect(bodyVars()).toEqual([]);
});

describe('DoorShell `theme` — the shell root is the ground root', () => {
    it('a LIGHT theme sets data-ground="light" and the thirteen LIGHT-fit vars inline on the shell root, and nothing on <body>', () => {
        render(<DoorShell payload={offPayload()} preview theme={{ accent: '#7c3aed', surface: 'light' }} />);
        expect(shell().getAttribute('data-ground')).toBe('light');
        expect(rootVars().sort()).toEqual([...SURFACE_VAR_NAMES].sort());
        const light = accentSurfaceVars('#7c3aed', 'light')!;
        for (const k of SURFACE_VAR_NAMES) expect(shell().style.getPropertyValue(k), k).toBe(light[k]);
        // the light fit differs from the dark fit for a violet — the root carries the LIGHT one
        expect(shell().style.getPropertyValue('--sf-accent')).not.toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-accent']);
        expect(document.body.hasAttribute('data-ground')).toBe(false);
        expect(bodyVars()).toEqual([]);
        // the ground utilities stay token classes — the attribute re-scopes them, no literal appears
        expect(classesOf(shell())).toContain('bg-ground');
        expect(classesOf(shell())).toContain('text-ink');
    });

    // CHANGED DELIBERATELY: a dark theme used to set NO data-ground. Killed by restoring
    // groundRootProps' `if (ground === 'light')` guard.
    it('a DARK theme sets the DARK-fit vars inline AND data-ground="dark" — its own ground root, so a light ancestor cannot bleed in', () => {
        render(<DoorShell payload={offPayload()} preview theme={{ accent: '#7c3aed', surface: 'dark' }} />);
        expect(shell().getAttribute('data-ground')).toBe('dark');
        const dark = accentSurfaceVars('#7c3aed', 'dark')!;
        for (const k of SURFACE_VAR_NAMES) expect(shell().style.getPropertyValue(k), k).toBe(dark[k]);
    });

    it('a DARK door drafted INSIDE a LIGHT wizard is its own ground root: the nearest [data-ground] from inside the door is the door, wearing dark; the wizard keeps light', () => {
        render(
            <WizardShell org={{ name: 'Lodestar' }} theme={{ accent: '#1a2a6c', surface: 'light' }}>
                <DoorShell payload={offPayload()} preview theme={{ accent: '#1a2a6c', surface: 'dark' }} />
            </WizardShell>,
        );
        const wizard = screen.getByTestId('wizard-shell');
        const door = shell();
        expect(wizard.getAttribute('data-ground')).toBe('light');
        expect(door.getAttribute('data-ground')).toBe('dark');
        // From a leaf inside the door, the ground root is the door — not the light wizard above it.
        expect(screen.getByTestId('door-name').closest('[data-ground]')).toBe(door);
        expect(door.closest('[data-ground]')).toBe(door);
        // Each root carries ITS ground's fit: the navy is lightened for the door, as-is for the wizard.
        expect(door.style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#1a2a6c', 'dark')!['--sf-accent']);
        expect(wizard.style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#1a2a6c', 'light')!['--sf-accent']);
        expect(door.style.getPropertyValue('--sf-accent')).not.toBe(wizard.style.getPropertyValue('--sf-accent'));
        // neither root leaks to <body>
        expect(document.body.hasAttribute('data-ground')).toBe(false);
    });

    it('the reverse direction: a LIGHT door drafted inside a DARK wizard — each root its own ground', () => {
        render(
            <WizardShell org={{ name: 'Lodestar' }} theme={{ accent: '#f0b429', surface: 'dark' }}>
                <DoorShell payload={offPayload()} preview theme={{ accent: '#f0b429', surface: 'light' }} />
            </WizardShell>,
        );
        expect(screen.getByTestId('wizard-shell').getAttribute('data-ground')).toBe('dark');
        expect(shell().getAttribute('data-ground')).toBe('light');
        expect(screen.getByTestId('door-name').closest('[data-ground]')).toBe(shell());
    });

    it('no theme (the default) leaves the root bare — it inherits the body\'s console', () => {
        render(<DoorShell payload={offPayload()} preview />);
        expect(shell().hasAttribute('data-ground')).toBe(false);
        expect(rootVars()).toEqual([]);
        expect(shell().getAttribute('style')).toBeNull();
    });

    it('an accent that fails re-validation sets NO vars (never a caller string in CSSOM) but a light ground still flips', () => {
        render(<DoorShell payload={offPayload()} preview theme={{ accent: 'red; background:url(x)', surface: 'light' }} />);
        expect(shell().getAttribute('data-ground')).toBe('light');
        expect(rootVars()).toEqual([]);
        expect(shell().getAttribute('style') || '').not.toContain('url(');
    });

    it('a theme change re-scopes the root and removing the theme clears it', () => {
        const { rerender } = render(<DoorShell payload={offPayload()} preview theme={{ accent: '#ef4444', surface: 'light' }} />);
        const red = shell().style.getPropertyValue('--sf-brand');
        rerender(<DoorShell payload={offPayload()} preview theme={{ accent: '#22c55e', surface: 'light' }} />);
        expect(shell().style.getPropertyValue('--sf-brand')).not.toBe(red);
        rerender(<DoorShell payload={offPayload()} preview theme={{ accent: '#22c55e', surface: 'dark' }} />);
        expect(shell().getAttribute('data-ground')).toBe('dark');
        rerender(<DoorShell payload={offPayload()} preview theme={null} />);
        expect(shell().hasAttribute('data-ground')).toBe(false);
        expect(rootVars()).toEqual([]);
    });
});

// Killed by: `text-ink` back on the DiscordButton or the identity pill's disc (the pre-fold
// pairing — 3.95:1 on dark, 3.79:1 on light against blurple).
describe('every Discord fill carries text-on-discord, never the ground-relative ink', () => {
    it('the door’s sign-in button and the band’s — the two Discord fills on the door', () => {
        render(<DoorShell payload={offPayload()} preview />);
        for (const id of ['door-signin-button', 'door-band-signin']) {
            const el = screen.getByTestId(id);
            expect(classesOf(el), id).toContain('bg-discord');
            expect(classesOf(el), id).toContain('text-on-discord');
            expect(classesOf(el), id).not.toContain('text-ink');
        }
    });
    it('the wizard’s identity pill disc (the 9px initials on blurple)', () => {
        render(<WizardShell org={{ name: 'Lodestar' }} identity={{ name: 'Mira Vale' }}>x</WizardShell>);
        const disc = screen.getByTestId('wizard-identity').firstElementChild as HTMLElement;
        expect(disc).toHaveTextContent('MV');
        expect(classesOf(disc)).toContain('bg-discord');
        expect(classesOf(disc)).toContain('text-on-discord');
        expect(classesOf(disc)).not.toContain('text-ink');
    });
});

describe('the split on the door: brand shapes, accent marks', () => {
    it('the plates carry the BRAND gradient with computed ink; the hero wash is the brand; the motto is the fitted accent', () => {
        render(<DoorShell payload={offPayload()} preview />);
        for (const size of ['band', 'hero']) {
            const plate = screen.getByTestId(`door-plate-${size}`);
            expect(classesOf(plate)).toContain('from-brand');
            expect(classesOf(plate)).toContain('to-brand-deep');
            expect(classesOf(plate)).not.toContain('from-accent');
            // no icon ⇒ the glyph, in the ink computed for the brand
            expect(classesOf(plate.querySelector('i')!)).toContain('text-on-brand');
        }
        const hero = screen.getByTestId('door-hero');
        expect(Array.from(hero.querySelectorAll('div')).some((d) => classesOf(d).includes('from-brand/25'))).toBe(true);
        expect(classesOf(screen.getByTestId('door-motto'))).toContain('text-accent');
        expect(classesOf(screen.getByTestId('door-motto'))).not.toContain('text-brand');
    });
});

describe('OrgPublicPage passes `theme` through to the shell', () => {
    const branding = { name: 'Boot Org', iconUrl: '' };

    it('the live door (payload injected) wears the light theme on its root', async () => {
        win.__PUBLIC_PAGE__ = offPayload();
        render(<OrgPublicPage onLoginClick={vi.fn()} branding={branding} theme={{ accent: '#f0b429', surface: 'light' }} />);
        expect((await screen.findByTestId('door-shell')).getAttribute('data-ground')).toBe('light');
        expect(shell().style.getPropertyValue('--sf-brand')).toBe(accentSurfaceVars('#f0b429', 'light')!['--sf-brand']);
    });

    it('the ORG OFFLINE refusal still wears the org: the theme reaches the root under the refusal card', () => {
        render(<OrgPublicPage onLoginClick={vi.fn()} branding={branding} refusal={{ kind: 'org_offline' }} theme={{ accent: '#f0b429', surface: 'light' }} />);
        expect(shell().getAttribute('data-ground')).toBe('light');
        expect(shell().style.getPropertyValue('--sf-brand')).toBe(accentSurfaceVars('#f0b429', 'light')!['--sf-brand']);
        expect(screen.getByTestId('door-refusal-card')).toBeInTheDocument();
    });

    it('no theme ⇒ a bare root, as before', () => {
        render(<OrgPublicPage onLoginClick={vi.fn()} branding={branding} refusal={{ kind: 'org_offline' }} />);
        expect(shell().hasAttribute('data-ground')).toBe(false);
        expect(rootVars()).toEqual([]);
    });

    // Killed by: the door's column (the maintenance strip above the door) back to a bare div, so the strip stands on the
    // ground the body wears, which may be a member's own (lib/ground.ts), not the org's.
    it('under the maintenance strip the column is the door\'s too: it declares the org\'s ground, so the strip never wears a member\'s own', () => {
        const T_CLOSE = Date.parse('2026-11-17T02:00:00.000Z');
        const now = T_CLOSE - 6 * 3_600_000;
        const w = publicWindow({ maintenance_window: {
            v: 1, id: 'w-1', rev: 1, notice_id: 'n-1', scope: 'platform_wide',
            pause_at: '2026-11-17T01:30:00.000Z', close_at: '2026-11-17T02:00:00.000Z',
            expected_end: '2026-11-17T04:00:00.000Z', first_expected_end: '2026-11-17T04:00:00.000Z',
            paused_at: null, closed_at: null, title: 'The database moves tonight', still_works: 'Requests you file before then are safe.',
            update: null, created_at: null, created_by: 'operator-uid',
        } }, now);
        const maintenance = { on: false, bypass: false, phase: w?.phase ?? 'none', window: w } as MaintenanceBootAnswer;
        // A member's own light ground on the body; the org's door is dark.
        document.body.setAttribute('data-ground', 'light');
        try {
            render(<OrgPublicPage onLoginClick={vi.fn()} branding={branding} refusal={{ kind: 'org_offline' }} maintenance={maintenance} now={now} theme={{ accent: null, surface: 'dark' }} />);
            const column = screen.getByTestId('door-column');
            const strip = column.firstElementChild!;
            expect(strip).toHaveAttribute('data-maintenance-strip', 'heads-up');
            expect(column.getAttribute('data-ground')).toBe('dark');
            expect(strip.closest('[data-ground]')).toBe(column);
            expect(shell().getAttribute('data-ground')).toBe('dark');
            cleanup();
            // A light org: the column and the door are light, with the door's fit on both.
            render(<OrgPublicPage onLoginClick={vi.fn()} branding={branding} refusal={{ kind: 'org_offline' }} maintenance={maintenance} now={now} theme={{ accent: '#f0b429', surface: 'light' }} />);
            const lightColumn = screen.getByTestId('door-column');
            expect(lightColumn.getAttribute('data-ground')).toBe('light');
            expect(lightColumn.style.getPropertyValue('--sf-accent')).toBe(accentSurfaceVars('#f0b429', 'light')!['--sf-accent']);
            expect(shell().style.getPropertyValue('--sf-accent')).toBe(lightColumn.style.getPropertyValue('--sf-accent'));
        } finally {
            document.body.removeAttribute('data-ground');
        }
    });
});
