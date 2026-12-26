import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';
import type { SetupState } from '../types';
import { SETUP_STEPS } from '../components/views/onboarding/setup/setupTypes';
import { isSetupWizardHeld, releaseSetupWizard } from '../hooks/useSetupWizardHold';
import { AUTHED_SETUP_STEPS, DONE_ROWS, doneLede, initialAuthedStep } from '../components/views/onboarding/setup/setupWizardCopy';
import { placeOf } from '../lib/adminConsole/pages';

// =============================================================================
// The SetupWizard — the signed-in half of first-time setup. Driven through the DOM against
// mocked Session / Config / Data / Navigation hooks and STUB steps (each real step has its own
// file of tests; this file pins the ROUTING).
//   - opens on IDENTITY with CLAIM and VERIFY drawn done on the six-step rail, the org + CLAIMED
//     in the header, the identity pill, SIGN OUT, and the 1020px slot for the two-column step;
//   - IDENTITY has no BACK; ALERTS and FEATURES do; continue/back walk the rail both ways and
//     every step receives its rail index and the count;
//   - FINISH (features → continue) lands on the real DONE step
//   - the DONE step's links go through the view gate (hidden, not disabled), open Admin and
//     release the hold; GO TO THE DASHBOARD sets the view and releases the hold;
//   - the HOLD: raised on mount, lowered on unmount; a wizard mounted onto a completed setup
//     opens on DONE;
//   - FINISH LATER: `admin:complete_setup { skipped: true }` → refresh → dashboard + release; a
//     refusal keeps the wizard, shows the message and keeps the hold;
//   - the org's theme reaches the shell root (its `data-ground`, light or dark: never the member's own ground the body may wear).
// =============================================================================

type Theme = { enabled: boolean; accent?: string; surface?: 'dark' | 'light' };

const h = vi.hoisted(() => ({
    currentUser: { id: 7, name: 'mira.vaunt', avatarUrl: '' } as { id: number; name: string; avatarUrl: string } | null,
    logout: vi.fn(),
    branding: { name: 'Jim’s Rescue', iconUrl: '' } as { name: string; iconUrl: string },
    theme: { enabled: false } as { enabled: boolean; accent?: string; surface?: 'dark' | 'light' },
    setupState: { startedAt: '2026-09-22T10:00:00.000Z', fresh: true } as { startedAt: string; completedAt?: string; completedBy?: number; skipped?: boolean; fresh?: boolean } | null,
    publicPage: { enabled: false } as { enabled: boolean },
    rpcAction: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    refreshMain: vi.fn<() => Promise<void>>(),
    setActiveView: vi.fn<(view: string) => void>(),
    openConsole: vi.fn<(page: string) => void>(),
    // A founding admin: every permission the four DONE rows' console pages sit on.
    perms: new Set<string>(['admin:access', 'admin:config:branding', 'admin:config:theme', 'admin:config:discord', 'admin:config:features']),
}));

vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({ currentUser: h.currentUser, logout: h.logout }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.branding, themeConfig: h.theme, setupState: h.setupState, publicPageConfig: h.publicPage }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpcAction, refreshMainState: h.refreshMain }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, openConsole: h.openConsole }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({
        hasPermission: (p: string) => h.perms.has(p),
        isClient: false,
        features: undefined,
        governmentsEnabled: false,
    }),
}));

// The three real steps are pinned in their own files; here each is a stub that reports its
// props and offers continue / back, so this file tests the ROUTING and nothing else.
type StepProps = { onBack?: () => void; onContinue: () => void; stepIndex: number; stepCount: number };
const stub = (key: string) => ({
    default: (p: StepProps) => (
        <div data-testid={`step-${key}`} data-index={p.stepIndex} data-count={p.stepCount} data-has-back={p.onBack ? 'yes' : 'no'}>
            <button type="button" onClick={p.onContinue}>{`${key}-continue`}</button>
            {p.onBack && <button type="button" onClick={p.onBack}>{`${key}-back`}</button>}
        </div>
    ),
});
vi.mock('../components/views/onboarding/setup/IdentityStep', () => stub('identity'));
vi.mock('../components/views/onboarding/setup/AlertsStep', () => stub('alerts'));
vi.mock('../components/views/onboarding/setup/FeaturesStep', () => stub('features'));

const SetupWizard = (await import('../components/views/onboarding/setup/SetupWizard')).default;

const railItems = () => within(screen.getByRole('list', { name: 'Setup progress' })).getAllByRole('listitem');
const railState = () => railItems().map(li => li.getAttribute('data-state'));
const current = () => railItems().findIndex(li => li.getAttribute('aria-current') === 'step');
const cardSlot = () => screen.getByTestId('wizard-card-slot');
const mainOf = () => screen.getByTestId('wizard-shell').querySelector('main');
const step = (key: string) => screen.getByTestId(`step-${key}`);
const go = (label: string) => fireEvent.click(screen.getByRole('button', { name: label }));
const flush = async () => { await act(async () => { await Promise.resolve(); }); };

beforeEach(() => {
    h.currentUser = { id: 7, name: 'mira.vaunt', avatarUrl: '' };
    h.branding = { name: 'Jim’s Rescue', iconUrl: '' };
    h.theme = { enabled: false };
    h.setupState = { startedAt: '2026-09-22T10:00:00.000Z', fresh: true };
    h.publicPage = { enabled: false };
    h.perms = new Set(['admin:access', 'admin:config:branding', 'admin:config:theme', 'admin:config:discord', 'admin:config:features']);
    h.openConsole.mockReset();
    h.logout.mockReset();
    h.rpcAction.mockReset();
    h.rpcAction.mockResolvedValue({ startedAt: 'x', completedAt: 'y', skipped: true });
    h.refreshMain.mockReset();
    h.refreshMain.mockResolvedValue();
    h.setActiveView.mockReset();
});
afterEach(() => {
    cleanup();
    // The module-level hold must not leak between tests (a real unmount lowers it; belt).
    releaseSetupWizard();
});

describe('the words and the pure helpers', () => {
    it('the four signed-in steps are the tail of the six-step rail, in order', () => {
        expect(AUTHED_SETUP_STEPS).toEqual(['identity', 'alerts', 'features', 'done']);
        expect(SETUP_STEPS.slice(2).map(s => s.key)).toEqual([...AUTHED_SETUP_STEPS]);
    });
    it('a completed setup opens on DONE, an open one on IDENTITY', () => {
        expect(initialAuthedStep(true)).toBe('done');
        expect(initialAuthedStep(false)).toBe('identity');
    });
    it('the lede says the truth for all four org states', () => {
        expect(doneLede({ fresh: true, pageOn: false })).toBe('An empty org, ready to recruit. The public page is still off.');
        expect(doneLede({ fresh: false, pageOn: false })).toBe('Your members are already here. The public page is still off.');
        expect(doneLede({ fresh: true, pageOn: true })).toBe('An empty org, ready to recruit. The public page is on. Visitors already see it.');
        expect(doneLede({ fresh: false, pageOn: true })).toBe('Your members are already here. The public page is on. Visitors already see it.');
    });
    it('the rows name the three steps and the public page, each with an Admin location', () => {
        // The identity step's two halves keep a row each, both on Identity, each with its own permission.
        expect(DONE_ROWS.map(r => r.key)).toEqual(['identity', 'colour', 'alerts', 'modules', 'publicPage']);
        for (const row of DONE_ROWS) expect(row.where).toBe(placeOf(row.page));
        for (const row of DONE_ROWS) expect(row.where).toMatch(/^Admin console › /);
        expect(DONE_ROWS.find(r => r.key === 'publicPage')?.note).toBe('What the page is for and the cards it carries. Turn it on when you’ve written an About.');
    });

    // The stated location must be the REAL one; the name, the logo, the tagline and the banner are Identity's; the Public
    // page holds its own settings.
    it('each row names its real console page and lists only what that page holds', () => {
        const byKey = Object.fromEntries(DONE_ROWS.map(r => [r.key, r]));
        expect(byKey.identity.where).toBe('Admin console › Branding › Identity');
        expect(byKey.colour.where).toBe('Admin console › Branding › Identity');
        expect(byKey.colour.note).toBe('The accent and the ground, on Identity.');
        expect(byKey.alerts.where).toBe('Admin console › Connections › Discord');
        expect(byKey.modules.where).toBe('Admin console › Modules');
        expect(byKey.publicPage.where).toBe('Admin console › Branding › Public page');
        expect(byKey.identity.note).toBe('The name, logo, tagline, banner, About and links.');
        expect(byKey.publicPage.note).not.toMatch(/motto|banner|tagline/i);
        // No row names a place that does not exist (the old panel's tab names are gone).
        expect(DONE_ROWS.map(r => r.where).join(' ')).not.toMatch(/Appearance|Public Landing Page|Identity & theme/);
    });
});

describe('routing — opens on IDENTITY with the first two steps done', () => {
    it('draws the six-step rail: CLAIM + VERIFY done, IDENTITY current, three pending; the org + CLAIMED in the header', () => {
        render(<SetupWizard />);
        expect(railItems()).toHaveLength(SETUP_STEPS.length);
        expect(railState()).toEqual(['done', 'done', 'current', 'pending', 'pending', 'pending']);
        expect(current()).toBe(2);
        expect(screen.getByTestId('wizard-org-name')).toHaveTextContent('Jim’s Rescue');
        expect(screen.getByTestId('wizard-plate').getAttribute('data-plate')).toBe('org');
        expect(screen.getByTestId('setup-claimed-chip')).toHaveTextContent('CLAIMED');
        expect(screen.getByTestId('wizard-identity')).toHaveTextContent('mira.vaunt');
        expect(screen.getByRole('button', { name: 'SIGN OUT' })).toBeInTheDocument();
        expect(screen.getByTestId('setup-finish-later')).toHaveTextContent('Finish later in Admin →');
    });

    it('mounts IDENTITY with index 2 of 6, NO back, in the 1020px slot', () => {
        render(<SetupWizard />);
        const s = step('identity');
        expect(within(cardSlot()).getByTestId('step-identity')).toBe(s);
        expect(s.getAttribute('data-index')).toBe('2');
        expect(s.getAttribute('data-count')).toBe('6');
        expect(s.getAttribute('data-has-back')).toBe('no');
        expect(mainOf()?.className.split(/\s+/)).toContain('max-w-[1020px]');
    });

    it('SIGN OUT calls logout', () => {
        render(<SetupWizard />);
        go('SIGN OUT');
        expect(h.logout).toHaveBeenCalledTimes(1);
    });
});

describe('routing — continue and back walk the rail', () => {
    it('identity → alerts (index 3, back present, 600px slot) → features (index 4) and back again', () => {
        render(<SetupWizard />);
        go('identity-continue');
        expect(step('alerts').getAttribute('data-index')).toBe('3');
        expect(step('alerts').getAttribute('data-has-back')).toBe('yes');
        expect(railState()).toEqual(['done', 'done', 'done', 'current', 'pending', 'pending']);
        expect(mainOf()?.className.split(/\s+/)).toContain('max-w-[600px]');

        go('alerts-continue');
        expect(step('features').getAttribute('data-index')).toBe('4');
        expect(step('features').getAttribute('data-count')).toBe('6');
        expect(railState()).toEqual(['done', 'done', 'done', 'done', 'current', 'pending']);

        go('features-back');
        expect(step('alerts')).toBeInTheDocument();
        go('alerts-back');
        expect(step('identity')).toBeInTheDocument();
        expect(current()).toBe(2);
        // Routing never writes.
        expect(h.rpcAction).not.toHaveBeenCalled();
    });
});

describe('DONE — step 6 of 6', () => {
    const toDone = () => {
        render(<SetupWizard />);
        go('identity-continue');
        go('alerts-continue');
        go('features-continue');
    };

    it('features → continue lands on the real DONE card: eyebrow, title, the fresh + page-off lede, DONE current', () => {
        toDone();
        const done = screen.getByTestId('done-step');
        expect(within(done).getByTestId('done-step-eyebrow')).toHaveTextContent('STEP 6 OF 6');
        // The card's title is the page's h1 (one heading register per shell).
        const title = within(done).getByRole('heading', { level: 1 });
        expect(title).toHaveTextContent('Your org is set up.');
        expect(done).toHaveAttribute('aria-labelledby', title.id);
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
        expect(within(done).getByTestId('done-step-lede')).toHaveTextContent('An empty org, ready to recruit. The public page is still off.');
        expect(done.getAttribute('data-page-on')).toBe('false');
        expect(done.hasAttribute('data-fresh')).toBe(true);
        expect(railState()).toEqual(['done', 'done', 'done', 'done', 'done', 'current']);
        // Setup is complete on this card: no "Finish later".
        expect(screen.queryByTestId('setup-finish-later')).toBeNull();
    });

    it('lists the rows in order (the identity step\'s two pages each with its own, ), each linking to Admin, and the foot', () => {
        toDone();
        const list = screen.getByRole('list', { name: 'Where each thing lives now' });
        const rows = within(list).getAllByRole('listitem');
        expect(rows.map(r => r.getAttribute('data-testid'))).toEqual(['done-row-identity', 'done-row-colour', 'done-row-alerts', 'done-row-modules', 'done-row-publicPage']);
        expect(rows[0]).toHaveTextContent('Identity');
        expect(rows[0]).toHaveTextContent('The name, logo, tagline, banner, About and links.');
        expect(within(rows[0]).getByRole('button', { name: 'Admin console › Branding › Identity' })).toBeInTheDocument();
        expect(within(rows[1]).getByRole('button', { name: 'Admin console › Branding › Identity' })).toBeInTheDocument();
        expect(within(rows[2]).getByRole('button', { name: 'Admin console › Connections › Discord' })).toBeInTheDocument();
        expect(within(rows[3]).getByRole('button', { name: 'Admin console › Modules' })).toBeInTheDocument();
        // The page's REAL place, with the two fields that live there.
        expect(within(rows[4]).getByRole('button', { name: 'Admin console › Branding › Public page' })).toBeInTheDocument();
        expect(rows[4]).toHaveTextContent('What the page is for and the cards it carries. Turn it on when you’ve written an About.');
        expect(screen.getByTestId('done-step-foot')).toHaveTextContent('FINISHING SETUP PUBLISHED NOBODY · THE PUBLIC PAGE IS A SEPARATE SWITCH');
    });

    it('a row link opens ITS console page and releases the hold', () => {
        toDone();
        expect(isSetupWizardHeld()).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Admin console › Connections › Discord' }));
        expect(h.openConsole).toHaveBeenCalledWith('connections.discord');
        expect(h.setActiveView).not.toHaveBeenCalled();
        expect(isSetupWizardHeld()).toBe(false);
        expect(h.rpcAction).not.toHaveBeenCalled();
    });

    it('GO TO THE DASHBOARD sets the dashboard view and releases the hold', () => {
        toDone();
        fireEvent.click(screen.getByRole('button', { name: 'Go to the dashboard' }));
        expect(h.setActiveView).toHaveBeenCalledWith('dashboard');
        expect(isSetupWizardHeld()).toBe(false);
    });

    it('says that people who sign in arrive as Clients, and where they are made members', () => {
        toDone();
        expect(screen.getByTestId('done-step-arrivals')).toHaveTextContent('People who sign in arrive as Clients. Make them members in Admin console › People › Clients.');
    });

    it('a row whose page the viewer cannot open is its place in words, not a link (hide, never disable)', () => {
        // Identity and the Public page open for admin:config:branding; the colour row is admin:config:theme's (its own
        // permission, though the page is Identity), and Discord and Modules do not open for them: words, no link.
        h.perms = new Set(['admin:config:branding']);
        toDone();
        expect(screen.getAllByTestId('done-row-link').map((b) => b.textContent)).toEqual([
            'Admin console › Branding › Identity', 'Admin console › Branding › Public page',
        ]);
        expect(screen.getAllByTestId('done-row-where').map((w) => w.textContent)).toEqual([
            'Admin console › Branding › Identity', 'Admin console › Connections › Discord', 'Admin console › Modules',
        ]);
        cleanup();
        // The Discord routing's holder: the Alerts row is a link.
        h.perms = new Set(['admin:config:discord']);
        toDone();
        expect(screen.getAllByTestId('done-row-link').map((b) => b.textContent)).toEqual(['Admin console › Connections › Discord']);
        cleanup();
        // Nothing in the console opens for them: every place is words.
        h.perms = new Set(['request:dispatch']);
        toDone();
        expect(screen.queryAllByTestId('done-row-link')).toHaveLength(0);
        const words = screen.getAllByTestId('done-row-where');
        expect(words).toHaveLength(DONE_ROWS.length);
        expect(words[0]).toHaveTextContent('Admin console › Branding › Identity');
        expect(screen.getByRole('button', { name: 'Go to the dashboard' })).toBeInTheDocument();
    });

    it('an org claimed with members and a page already on gets the honest lede and foot', () => {
        h.setupState = { startedAt: 'x', fresh: false };
        h.publicPage = { enabled: true };
        toDone();
        expect(screen.getByTestId('done-step-lede')).toHaveTextContent('Your members are already here. The public page is on. Visitors already see it.');
        expect(screen.getByTestId('done-step').getAttribute('data-page-on')).toBe('true');
        expect(screen.getByTestId('done-step-foot')).toHaveTextContent('THE PUBLIC PAGE WAS ALREADY ON · FINISHING SETUP CHANGED NOTHING ABOUT THAT');
    });
});

describe('the hold', () => {
    it('is raised on mount and lowered on unmount', () => {
        expect(isSetupWizardHeld()).toBe(false);
        const { unmount } = render(<SetupWizard />);
        expect(isSetupWizardHeld()).toBe(true);
        unmount();
        expect(isSetupWizardHeld()).toBe(false);
    });

    it('a wizard mounted onto a COMPLETED setup opens on DONE (held through FINISH, or a sibling admin finished)', () => {
        h.setupState = { startedAt: 'x', completedAt: 'y', completedBy: 3, fresh: true } satisfies SetupState;
        render(<SetupWizard />);
        expect(screen.getByTestId('done-step')).toBeInTheDocument();
        expect(screen.queryByTestId('step-identity')).toBeNull();
        expect(current()).toBe(5);
    });
});

describe('FINISH LATER — the quiet header link', () => {
    it('completes setup as skipped, refreshes main, goes to the dashboard and releases the hold — in that order', async () => {
        // What the world looked like at the moment of the refresh: the wizard must still be held
        // and the view untouched (a leave BEFORE the refresh would unmount the wizard mid-refetch).
        const atRefresh = { held: null as boolean | null, leaves: -1 };
        h.refreshMain.mockImplementation(async () => { atRefresh.held = isSetupWizardHeld(); atRefresh.leaves = h.setActiveView.mock.calls.length; });
        render(<SetupWizard />);
        go('identity-continue');
        expect(isSetupWizardHeld()).toBe(true);
        fireEvent.click(screen.getByTestId('setup-finish-later'));
        await flush();
        await flush();
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(h.rpcAction).toHaveBeenCalledWith('admin:complete_setup', { skipped: true });
        expect(h.refreshMain).toHaveBeenCalledTimes(1);
        // The refresh happens AFTER the write (Refresh-after-CRUD), and the leave after both.
        expect(h.refreshMain.mock.invocationCallOrder[0]).toBeGreaterThan(h.rpcAction.mock.invocationCallOrder[0]);
        expect(atRefresh).toEqual({ held: true, leaves: 0 });
        expect(h.setActiveView).toHaveBeenCalledWith('dashboard');
        expect(isSetupWizardHeld()).toBe(false);
    });

    it('a refusal keeps the wizard where it was, names the failure with the server message, and keeps the hold', async () => {
        h.rpcAction.mockRejectedValueOnce(new Error('Setup has not been started for this organization.'));
        render(<SetupWizard />);
        go('identity-continue');
        fireEvent.click(screen.getByTestId('setup-finish-later'));
        await flush();
        await flush();
        const banner = screen.getByTestId('setup-finish-later-failed');
        expect(banner.getAttribute('role')).toBe('alert');
        expect(banner).toHaveTextContent('Setup couldn’t be marked finished.');
        expect(banner).toHaveTextContent('Setup has not been started for this organization.');
        expect(step('alerts')).toBeInTheDocument();
        expect(h.refreshMain).not.toHaveBeenCalled();
        expect(h.setActiveView).not.toHaveBeenCalled();
        expect(isSetupWizardHeld()).toBe(true);
    });

    it('a failed refresh after a landed write still leaves for the dashboard (the write is the fact; the refetch is best-effort)', async () => {
        h.refreshMain.mockRejectedValueOnce(new Error('offline'));
        render(<SetupWizard />);
        fireEvent.click(screen.getByTestId('setup-finish-later'));
        await flush();
        await flush();
        expect(h.rpcAction).toHaveBeenCalledWith('admin:complete_setup', { skipped: true });
        expect(h.setActiveView).toHaveBeenCalledWith('dashboard');
        expect(isSetupWizardHeld()).toBe(false);
    });
});

describe('the org wears its theme on the shell root', () => {
    it('a Light org sets data-ground="light" on the wizard root, with its own accent or without; a dark org on the platform accent declares dark and no colour', () => {
        h.theme = { enabled: true, accent: '#4cc3f5', surface: 'light' } satisfies Theme;
        const first = render(<SetupWizard />);
        expect(screen.getByTestId('wizard-shell').getAttribute('data-ground')).toBe('light');
        expect(screen.getByTestId('wizard-shell').style.getPropertyValue('--sf-accent')).toMatch(/^oklch\(/);
        first.unmount();
        h.theme = { enabled: false, accent: '#d94f5c', surface: 'light' };
        const second = render(<SetupWizard />);
        expect(screen.getByTestId('wizard-shell').getAttribute('data-ground')).toBe('light');
        expect(screen.getByTestId('wizard-shell').style.getPropertyValue('--sf-accent')).toMatch(/^oklch\(/);
        second.unmount();
        h.theme = { enabled: false, accent: '#d94f5c', surface: 'dark' };
        render(<SetupWizard />);
        // the org's dark, declared on the root (the body may be a member's light), on the console's own colours
        expect(screen.getByTestId('wizard-shell').getAttribute('data-ground')).toBe('dark');
        expect(screen.getByTestId('wizard-shell').style.getPropertyValue('--sf-accent')).toBe('');
    });
});
