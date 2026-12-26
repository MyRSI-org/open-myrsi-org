import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The sign-in sound. Nothing played it. Through the real App, SessionProvider and boot, over a fetch that answers each
// read.
//   - a member back from Discord's sign-in hears it once, after the boot has landed the org's branding;
//   - the page opened from Discord's redirect has had no click or key: a browser that refuses (NotAllowedError) never
//     plays it, not even at the member's first click after the dashboard has loaded; a browser that allows it plays it as
//     the dashboard draws, at the member's volume, once.
//   - never on a reload with a live session, an arrival, or a failed sign-in.
// =============================================================================

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
const { page } = vi.hoisted(() => ({
    page: (name: string) => ({
        default: function Page() {
            return React.createElement('div', { 'data-testid': `page-${name}` });
        },
    }),
}));

vi.mock('../components/layout/Header', () => ({ default: () => null }));
vi.mock('../components/views/operations/DashboardView', () => page('home'));
vi.mock('../components/views/client/ClientHomeView', () => page('client-home'));
vi.mock('../components/public/OrgPublicPage', () => page('door'));
vi.mock('../components/views/onboarding/OnboardingWizard', () => page('arrival'));
vi.mock('../components/ui/RadioOverlay', () => ({ default: () => null }));
vi.mock('../components/ui/RadioWidget', () => ({ default: () => null }));
vi.mock('../lib/subdomain', async (orig) => ({ ...(await orig<typeof import('../lib/subdomain')>()), detectSubdomain: () => ({ kind: 'tenant', slug: 'lyra' }) }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig<typeof import('../lib/liveClient')>(), rt));

vi.setConfig({ testTimeout: timeBudget(20_000), hookTimeout: timeBudget(60_000) });

const { default: App } = await import('../App');
const { default: apiService } = await import('../services/apiService');
const { viewCodeOf } = await import('../lib/screenPreload');

const SIGN_IN = '/media/signin.mp3';

type Exchange = 'member' | 'arrival' | 'refused';
let exchange: Exchange;
let signedIn: boolean;
let calls: string[];
let host: HTMLElement;
let root: Root | null = null;
/** Each play() of the sign-in sound: the volume, and whether the browser let it sound. */
let plays: Array<{ volume: number; sounded: boolean }>;
/** Whether the browser lets the page play sound yet (a page opened from a redirect: not until a gesture). */
let allowed: boolean;

const person = () => ({
    id: 1, name: 'Vex', avatarUrl: '/x.png', role: 'Member', roleId: 3, rsiHandle: 'Vex', rsiVerified: true, organizationId: 'org-1', permissions: ['operations:view'],
    positions: [], specializationTags: [], certifications: [], commendations: [], isDuty: false, timezone: 'UTC',
});
const boot = () => ({
    slug: 'lyra', brandingConfig: { name: 'Lyra Rescue', iconUrl: '/i.png', bootSoundUrl: SIGN_IN }, discordConfig: {}, config: { buildVersion: 'v' }, platformSettings: {},
    currentUser: signedIn ? person() : null, users: [], orgMeta: { features: {}, clientRoleId: 5 }, requests: [], operations: [], operationTemplates: [], announcements: [],
    ranks: [], units: [], roles: [], securityClearances: [], limitingMarkers: [], certifications: [], commendations: [], specializationTags: [], positions: [], serviceTypes: [],
    governmentsConfig: { enabled: false },
});
const answerOf = (url: string, init?: RequestInit): { what: string; status: number; body: unknown } => {
    if (url.includes('target=initial-state')) return { what: 'boot', status: 200, body: boot() };
    const subset = /subset=([^&]+)/.exec(url)?.[1];
    if (subset) return { what: subset, status: 200, body: {} };
    const action = url.includes('/api/services') ? (JSON.parse(String(init?.body)) as { action: string }).action : url;
    if (action === 'auth:discord_callback') {
        if (exchange === 'refused') return { what: 'exchange', status: 400, body: { message: 'Authentication failed' } };
        if (exchange === 'arrival') {
            return { what: 'exchange', status: 200, body: { success: true, data: { isNewUser: true, user: { discordId: '42', name: 'New', avatarUrl: '', rsiVerificationCode: 'C', rsiCodeToken: 'T' } } } };
        }
        signedIn = true;
        return { what: 'exchange', status: 200, body: { success: true, data: { user: person(), isNewUser: false, token: 't' } } };
    }
    return { what: action, status: 200, body: { data: {} } };
};

const drawn = (name: string) => vi.waitFor(() => expect(host.querySelector(`[data-testid="page-${name}"]`)).not.toBeNull(), { timeout: timeBudget(6_000) });
const idle = () => new Promise((r) => setTimeout(r, 300));
const open = (path: string) => {
    window.history.replaceState(null, '', path);
    root = createRoot(host);
    root.render(<App />);
};
/** Back from Discord's sign-in: a full page load at the redirect address. */
const backFromDiscord = () => {
    window.sessionStorage.setItem('oauth_csrf_nonce', 'n1');
    open('/?code=abc&state=login:n1');
};
/** A gesture the browser counts: from here on the page may play sound. */
const click = () => {
    allowed = true;
    document.body.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'mouse' }));
};
const sounded = () => plays.filter((p) => p.sounded);

beforeAll(async () => {
    const matchMedia = (q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false });
    vi.stubGlobal('matchMedia', matchMedia);
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    for (const k of ['ResizeObserver', 'IntersectionObserver']) (globalThis as unknown as Record<string, unknown>)[k] = Observer;
    for (const k of ['error', 'warn', 'log'] as const) vi.spyOn(console, k).mockImplementation(() => undefined);
    await import('../DashboardApp');
    await viewCodeOf('dashboard')?.preload();
});
beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    window.sessionStorage.clear();
    // The member's own volume slider (NotificationContext).
    window.localStorage.setItem('myrsi.sound.volume.v1', '20');
    calls = [];
    plays = [];
    allowed = false;
    exchange = 'member';
    signedIn = false;
    rt.channels.length = 0;
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.appendChild(host);
    (apiService as unknown as { bootReadSpent: boolean; token: string | null }).bootReadSpent = false;
    (apiService as unknown as { token: string | null }).token = null;
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
        if (!this.src.endsWith(SIGN_IN)) return Promise.resolve();
        plays.push({ volume: this.volume, sounded: allowed });
        return allowed ? Promise.resolve() : Promise.reject(new DOMException('play() failed because the user didn\'t interact with the document first.', 'NotAllowedError'));
    });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { what, status, body } = answerOf(String(input instanceof Request ? input.url : input), init);
        calls.push(what);
        await new Promise((r) => setTimeout(r, what === 'boot' ? 40 : 5));
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }));
});
afterEach(async () => {
    root?.unmount();
    root = null;
    window.localStorage.removeItem('myrsi.sound.volume.v1');
    vi.mocked(HTMLMediaElement.prototype.play).mockRestore();
    vi.mocked(HTMLMediaElement.prototype.load).mockRestore();
    await new Promise((r) => setTimeout(r, 0));
});

describe('a member back from Discord\'s sign-in', () => {
    it('the browser holds sound for a gesture: tried once as the dashboard draws, refused, and the first click plays nothing', async () => {
        backFromDiscord();
        await drawn('home');
        expect(calls.indexOf('exchange')).toBeLessThan(calls.indexOf('boot'));
        // Tried once the boot landed the branding, and refused: no click has happened on this page.
        await vi.waitFor(() => expect(plays).toHaveLength(1), { timeout: timeBudget(3_000) });
        expect(sounded()).toHaveLength(0);
        await idle();
        expect(plays).toHaveLength(1);

        // The dashboard has loaded: a sound now would be late, so the first click and the next play nothing.
        click();
        await idle();
        click();
        await idle();
        expect(plays).toHaveLength(1);
        expect(sounded()).toHaveLength(0);
    });

    it('a browser that already allows sound: it plays at once, once, at the member\'s volume', async () => {
        allowed = true;
        backFromDiscord();
        await drawn('home');
        await vi.waitFor(() => expect(sounded()).toHaveLength(1), { timeout: timeBudget(3_000) });
        expect(sounded()[0].volume).toBeCloseTo(0.2);
        click();
        await idle();
        expect(plays).toHaveLength(1);
    });
});

describe('never', () => {
    it('a reload with a live session', async () => {
        signedIn = true;
        open('/');
        await drawn('home');
        await idle();
        click();
        await idle();
        expect(plays).toHaveLength(0);
    });

    it('an arrival (a new member, not signed in yet)', async () => {
        exchange = 'arrival';
        backFromDiscord();
        await drawn('arrival');
        await idle();
        click();
        await idle();
        expect(plays).toHaveLength(0);
    });

    it('a sign-in that failed', async () => {
        exchange = 'refused';
        backFromDiscord();
        await drawn('door');
        await idle();
        click();
        await idle();
        expect(calls).toContain('exchange');
        expect(plays).toHaveLength(0);
    });
});
