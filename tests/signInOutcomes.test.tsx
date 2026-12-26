import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { ReadableStream as StreamOf } from 'node:stream/web';
import { timeBudget } from './helpers/timeBudget';
import { DISCORD_SIGN_IN_CREDENTIALS_WORDS, discordSignInRedirectWords } from '../lib/discordSignInWords';

// =============================================================================
// What a page draws for every answer the boot and a sign-in can give
// =============================================================================
// The real App, DashboardApp and SessionProvider over a fetch that answers each read as the server does; only the header, the
// radio and the live stream are stubs. A sign-in exchanges its code FIRST and reads the boot ONCE, with the session that made;
// what it found is applied last, because the boot always assigns the ban notice and, on a live cookie, clears a pending
// identity. A boot refused 429 holds the splash. A document with no page in it asks for the door's the moment the boot finds
// no member, and the splash stands until it lands or 3 s have passed: never a blank, never a door that cannot open.
//
// Mutation-proved: the boot read before the exchange (two reads); the outcome applied before the boot (the terminal wall and
// the arrival beside another member's session); the 429 drawn as the door; a third wait; the page asked for when the door
// mounts; a suspended or closed boot asking for it; the failed state check exchanging; the blank while the page is read; the
// page waited for without end; a refusal's words waiting for it; an aged boot's stream opened with nothing owed; its own record
// not read again, or read at every recovery.

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../components/layout/Header', () => ({ default: () => null }));
vi.mock('../components/ui/RadioOverlay', () => ({ default: () => null }));
vi.mock('../components/ui/RadioWidget', () => ({ default: () => null }));
vi.mock('../lib/subdomain', async (orig) => ({ ...(await orig<typeof import('../lib/subdomain')>()), detectSubdomain: () => ({ kind: 'tenant', slug: 'lyra' }) }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig<typeof import('../lib/liveClient')>(), rt));

vi.setConfig({ testTimeout: timeBudget(20_000), hookTimeout: timeBudget(60_000) });

const { default: App } = await import('../App');
const { default: apiService, DISCORD_EXCHANGE_TIMEOUT_MS } = await import('../services/apiService');
const { takePublicPageRead, PAGE_WAIT_MS } = await import('../lib/publicPageRead');
const { BOOT_READ_SCRIPT } = await import('../lib/bootRead');
const { lastLive } = await import('./helpers/fakeLiveClient');
const { BOOT_GIVE_UP_MS, BOOT_SLOW_MS } = await import('../lib/bootSplashMarkup');
const { BOOT_BODY_STALL_MS } = await import('../lib/bootRead');

/** `rest`: half the body at once and the rest that many ms later, or never: an answer still arriving. */
interface Answer { status?: number; body?: unknown; headers?: Record<string, string>; fails?: boolean; gate?: Promise<unknown>; rest?: number | 'never' }
interface Win { __PUBLIC_PAGE__?: unknown; __BOOT_READ__?: { at: number } }
const win = window as unknown as Win;

const PERMS = ['operations:view', 'request:view', 'user:view'];
const person = (id: number, name: string) => ({
    id, name, avatarUrl: '/x.png', role: 'Member', roleId: 3, rsiHandle: name, rsiVerified: true, organizationId: 'org-1', permissions: PERMS,
    positions: [], specializationTags: [], certifications: [], commendations: [], isDuty: false, timezone: 'UTC',
});
const PUBLIC_BOOT = { slug: 'lyra', brandingConfig: { name: 'Lyra Rescue', iconUrl: '/i.png' }, discordConfig: {}, config: { buildVersion: 'v' }, platformSettings: {} };
const memberBoot = (id = 1, name = 'Vex') => ({
    ...PUBLIC_BOOT, currentUser: person(id, name), users: [], orgMeta: { features: {}, clientRoleId: 5 }, requests: [], operations: [], operationTemplates: [], announcements: [],
    ranks: [], units: [], roles: [], securityClearances: [], limitingMarkers: [], certifications: [], commendations: [], specializationTags: [], positions: [], serviceTypes: [],
    governmentsConfig: { enabled: false },
});
const NOTICE = { banId: 4, reason: 'Repeated no-shows on accepted contracts.', expiresAt: null, bannedAt: '2026-09-01T00:00:00.000Z', decidedBy: 'Olsen', appealStatus: null, canAppeal: true, appealedAt: null, appealDecidedAt: null, declineReason: null };
const ORG_PAGE = { enabled: true, org: { name: 'Lyra Rescue From The Page', iconUrl: '' }, motto: 'Nobody stays stranded', heroImageUrl: '', profileImageUrl: '', notices: [], modules: {}, links: [], tags: [], openings: [], events: [], purpose: 'client_services' };

/** Every request in order, by name, with what was on screen when it was sent. */
let calls: Array<{ what: string; drawn: string; signal?: AbortSignal | null }>;
let boots: Answer[];
let exchange: Answer;
let publicPage: Answer;
let status: Answer;
let host: HTMLElement;
let root: Root | null = null;

const has = (id: string) => host.querySelector(`[data-testid="${id}"]`) !== null;
const drawn = () => (has('member-home') ? 'home' : has('platform-outage') ? 'outage' : has('platform-down') ? 'closed' : has('door-refusal-card') ? `refusal:${host.querySelector('[data-testid="door-refusal-card"]')!.getAttribute('data-refusal')}`
    : has('setup-claimed-chip') ? 'setup' : has('claim-step') ? 'claim' : has('handle-step') ? 'handle' : has('verify-step') ? 'verify' : has('door-signin-card') ? 'door' : host.querySelector('[data-boot-splash][data-state="error"]') ? 'boot-error' : host.querySelector('[data-boot-splash]') ? 'splash' : 'other');
const count = (what: string) => calls.filter((c) => c.what === what).length;
const order = () => calls.map((c) => c.what).filter((w) => ['boot', 'exchange', 'page'].includes(w));

// A screen test's window has no ReadableStream of its own: Node's, which its Response reads.
function halfThenRest(text: string, rest: number | 'never'): BodyInit {
    const bytes = new TextEncoder().encode(text);
    const half = Math.floor(bytes.length / 2);
    let sent = false;
    return new StreamOf<Uint8Array>({
        async pull(c) {
            if (!sent) { sent = true; c.enqueue(bytes.slice(0, half)); return; }
            if (rest === 'never') return new Promise<void>(() => undefined);
            await new Promise((r) => setTimeout(r, rest));
            c.enqueue(bytes.slice(half));
            c.close();
        },
    }) as unknown as BodyInit;
}

async function answer(a: Answer): Promise<Response> {
    await (a.gate ?? Promise.resolve());
    if (a.fails) throw new TypeError('Failed to fetch');
    const text = JSON.stringify(a.body ?? {});
    return new Response(a.rest === undefined ? text : halfThenRest(text, a.rest), { status: a.status ?? 200, headers: { 'content-type': 'application/json', ...a.headers } });
}

function stubFetch() {
    let boot = 0;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const what = url.includes('target=initial-state') ? 'boot' : url.includes('auth:discord_callback') ? 'exchange' : url.includes('resource=page') ? 'page' : url.includes('/api/status') ? 'status' : url;
        calls.push({ what, drawn: drawn(), signal: init?.signal ?? null });
        if (what === 'boot') return answer(boots[Math.min(boot++, boots.length - 1)]);
        // The exchange honours its signal as a browser's fetch does.
        if (what === 'exchange') {
            const signal = init?.signal;
            return new Promise<Response>((resolve, reject) => {
                signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')), { once: true });
                answer(exchange).then(resolve, reject);
            });
        }
        if (what === 'page') return answer(publicPage);
        if (what === 'status') return answer(status);
        return answer({ body: { data: {} } });
    }));
}

const until = async (wanted: string, ms = timeBudget(6_000)) => {
    const t0 = performance.now();
    const seen: string[] = [];
    let reached = false;
    const note = () => {
        if (reached) return;
        const now = drawn();
        if (seen[seen.length - 1] !== now) seen.push(now);
        if (now === wanted) reached = true;
    };
    // Every change to the page is noted as it lands (one record per commit), so a state drawn for less than one poll under
    // load (the splash before a door) is never missed; the poll only bounds the wait.
    const observer = new MutationObserver(note);
    observer.observe(host, { childList: true, subtree: true, attributes: true, characterData: true });
    try {
        while (performance.now() - t0 < ms) {
            note();
            if (reached) return seen;
            await new Promise((r) => setTimeout(r, 5));
        }
    } finally {
        observer.disconnect();
    }
    throw new Error(`never drew ${wanted}: ${seen.join(' -> ')} (${order().join(', ')})`);
};
/** What was drawn from the splash on (the first sample may be taken before the first render). */
const sinceSplash = (seen: string[]) => seen.slice(Math.max(seen.indexOf('splash'), 0));
const open = (path = '/') => {
    window.history.replaceState(null, '', path);
    root = createRoot(host);
    root.render(<App />);
};
const back = () => {
    window.sessionStorage.setItem('oauth_csrf_nonce', 'n1');
    open('/?code=abc&state=login:n1');
};

beforeAll(async () => {
    const matchMedia = (q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false });
    vi.stubGlobal('matchMedia', matchMedia);
    class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
    for (const k of ['ResizeObserver', 'IntersectionObserver']) (globalThis as unknown as Record<string, unknown>)[k] = Observer;
    (globalThis as unknown as Record<string, unknown>).matchMedia = matchMedia;
    for (const k of ['error', 'warn', 'log'] as const) vi.spyOn(console, k).mockImplementation(() => undefined);
    // The screens' own code, so a case times the order of its reads and not a module's first load.
    await Promise.all([import('../DashboardApp'), import('../components/views/operations/DashboardView'), import('../components/public/OrgPublicPage'), import('../components/views/onboarding/OnboardingWizard')]);
});
beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    window.sessionStorage.clear();
    delete win.__PUBLIC_PAGE__;
    delete win.__BOOT_READ__;
    calls = [];
    rt.channels.length = 0;
    boots = [{ body: PUBLIC_BOOT }];
    exchange = { body: { success: true, data: {} } };
    publicPage = { body: ORG_PAGE };
    status = { body: { state: 'open', window: null, rev: 0, checked: '2026-11-24T00:00:00Z' } };
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.appendChild(host);
    // Each page load's own service: the first boot read of the page, no bearer held.
    (apiService as unknown as { bootReadSpent: boolean; token: string | null }).bootReadSpent = false;
    (apiService as unknown as { token: string | null }).token = null;
    stubFetch();
});
afterEach(async () => {
    root?.unmount();
    root = null;
    publicPage = { body: ORG_PAGE };
    await takePublicPageRead('clear').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
});

describe('a page opened', () => {
    it('a member: Home, on one boot read, and the door is never asked for', async () => {
        boots = [{ body: memberBoot() }];
        open();
        await until('home');
        expect(order()).toEqual(['boot']);
    });

    it('the document started the boot read: Home on that one, none of the app own', async () => {
        boots = [{ body: memberBoot() }];
        (0, eval)(BOOT_READ_SCRIPT);
        expect(order()).toEqual(['boot']);
        open();
        await until('home');
        expect(order()).toEqual(['boot']);
    });

    it('a banned member: the wall, drawn on the boot branding at once, then in the org own page, which was asked for before the door was drawn', async () => {
        let land = () => undefined as void;
        publicPage = { body: ORG_PAGE, gate: new Promise<void>((r) => { land = r; }) };
        boots = [{ body: { ...PUBLIC_BOOT, banNotice: NOTICE } }];
        open();
        await until('refusal:banned');
        expect(host.textContent).toContain('Repeated no-shows on accepted contracts.');
        expect(host.querySelector('[data-testid="door-name"]')!.textContent).toContain('Lyra Rescue');
        expect(host.textContent).not.toContain('Lyra Rescue From The Page');
        // Asked for once, as the boot answered: the splash was still up.
        expect(order()).toEqual(['boot', 'page']);
        expect(calls.find((c) => c.what === 'page')!.drawn).toBe('splash');
        land();
        await vi.waitFor(() => expect(host.textContent).toContain('Lyra Rescue From The Page'));
        expect(drawn()).toBe('refusal:banned');
        expect(has('door-main')).toBe(false);
        expect(order()).toEqual(['boot', 'page']);
    });

    it('a dead cookie: the door in the org own page, asked for as the boot answered, once', async () => {
        open();
        await until('door');
        expect(host.textContent).toContain('Lyra Rescue From The Page');
        expect(order()).toEqual(['boot', 'page']);
        expect(calls.find((c) => c.what === 'page')!.drawn).toBe('splash');
    });

    it('a dead cookie while the page is on its way: the splash and never a blank, then the door in the org own page', async () => {
        let land = () => undefined as void;
        publicPage = { body: ORG_PAGE, gate: new Promise<void>((r) => { land = r; }) };
        open();
        await vi.waitFor(() => expect(order()).toEqual(['boot', 'page']));
        const seen = new Set<string>();
        for (let i = 0; i < 60; i += 1) { seen.add(drawn()); await new Promise((r) => setTimeout(r, 5)); }
        expect([...seen]).toEqual(['splash']);
        expect(host.textContent).toContain('Lyra Rescue');
        land();
        expect(await until('door')).toEqual(['splash', 'door']);
        expect(host.textContent).toContain('Lyra Rescue From The Page');
        expect(order()).toEqual(['boot', 'page']);
    });

    it('a dead cookie where the page never answers: the splash for 3 s, then a door that signs in, on the boot branding; a page that lands at last is worn', async () => {
        let land = () => undefined as void;
        publicPage = { body: ORG_PAGE, gate: new Promise<void>((r) => { land = r; }) };
        open();
        expect(sinceSplash(await until('door'))).toEqual(['splash', 'door']);
        expect(host.querySelector('[data-testid="door-name"]')!.textContent).toContain('Lyra Rescue');
        expect(host.querySelector('[data-testid="door-signin-card"] button')).not.toBeNull();
        land();
        await vi.waitFor(() => expect(host.textContent).toContain('Lyra Rescue From The Page'));
        expect(order()).toEqual(['boot', 'page']);
    });

    it('a visitor whose document carried the page: the door, asking nothing', async () => {
        win.__PUBLIC_PAGE__ = ORG_PAGE;
        open();
        await until('door');
        expect(order()).toEqual(['boot']);
    });

    it('an org with no admin yet: the claim step, and no page asked for', async () => {
        boots = [{ body: { ...PUBLIC_BOOT, needsSetup: true } }];
        open();
        await until('claim');
        expect(order()).toEqual(['boot']);
    });

    it('a suspended org: ORG OFFLINE, and no page asked for', async () => {
        boots = [{ body: { suspended: true, brandingConfig: PUBLIC_BOOT.brandingConfig } }];
        open();
        await until('refusal:org_offline');
        expect(order()).toEqual(['boot']);
    });

    it('MyRSI closed: the closed page, and no page asked for', async () => {
        boots = [{ body: { ...PUBLIC_BOOT, maintenance: { on: true, bypass: false, phase: 'closed' } } }];
        open();
        await until('closed');
        expect(order()).toEqual(['boot']);
    });

    it.each([['the server has no database', { body: { ...PUBLIC_BOOT, error: 'DATABASE_UNAVAILABLE' } }], ['nothing answers', { fails: true }], ['a 502', { status: 502 }]] as Array<[string, Answer]>)('%s: the outage page', async (_name, a) => {
        boots = [a];
        status = { fails: true };
        open();
        await until('outage');
        expect(order()).toEqual(['boot']);
    });
});

describe('what was signalled between the document read and the stream', () => {
    const openAged = async (ms: number) => {
        boots = [{ body: memberBoot() }];
        (0, eval)(BOOT_READ_SCRIPT);
        await new Promise((r) => setTimeout(r, 20));
        win.__BOOT_READ__!.at = Date.now() - ms;
        open();
        await until('home');
        await vi.waitFor(() => expect(rt.channels).toHaveLength(1));
        expect(order()).toEqual(['boot']);
        return lastLive(rt);
    };
    const asked = (part: string) => calls.filter((c) => c.what.includes(part)).length;

    it('an answer the app took within 2 s: the stream opens owing nothing', async () => {
        expect((await openAged(1_000)).startedWith).toEqual([undefined]);
    });

    it('an older one: the stream owes its first open the recovery, which reads the member own record again, once', async () => {
        const stream = await openAged(9_000);
        expect(stream.startedWith).toEqual([{ recover: true }]);
        const before = { main: asked('subset=main'), self: asked('subset=user_detail&id=1') };
        stream.opts.onRecover();
        await vi.waitFor(() => expect(asked('subset=user_detail&id=1')).toBe(before.self + 1));
        expect(asked('subset=main')).toBe(before.main + 1);
        stream.opts.onRecover();
        await new Promise((r) => setTimeout(r, 50));
        expect(asked('subset=user_detail&id=1')).toBe(before.self + 1);
    });
});

describe('a boot refused 429', () => {
    it('holds the splash for the wait the server named, then draws what the boot says: never the door', async () => {
        boots = [{ status: 429, headers: { 'Retry-After': '0' } }, { body: memberBoot() }];
        open();
        const seen = await until('home');
        expect(seen).toEqual(expect.not.arrayContaining(['door', 'other', 'outage']));
        expect(order()).toEqual(['boot', 'boot']);
        // Never at once, whatever the server named.
        expect(calls.filter((c) => c.what === 'boot')[1].drawn).toBe('splash');
    });

    it('the document own read refused 429 is held the same way: the app does not ask again at once', async () => {
        boots = [{ status: 429, headers: { 'Retry-After': '0' } }, { body: memberBoot() }];
        (0, eval)(BOOT_READ_SCRIPT);
        open();
        await new Promise((r) => setTimeout(r, 400));
        expect(order()).toEqual(['boot']);
        expect(drawn()).toBe('splash');
        await until('home');
        expect(order()).toEqual(['boot', 'boot']);
    });

    it('twice at most, then as any refusal is', async () => {
        boots = [{ status: 429, headers: { 'Retry-After': '0' } }];
        open();
        const seen = await until('door');
        expect(seen[0]).not.toBe('door');
        expect(order().filter((w) => w === 'boot')).toHaveLength(3);
        await new Promise((r) => setTimeout(r, 1_300));
        expect(order().filter((w) => w === 'boot')).toHaveLength(3);
    });
});

// The boot spec: from navigation start, the line and Try again at 6 s, and at 12 s the boot read is ended and the same node says
// it could not reach the org (bootError): never the door, never the outage page, never a splash for ever.
describe('a boot read that never answers', () => {
    it('the splash, the line at 6 s, then at 12 s the same node becomes the error state', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
        try {
            boots = [{ gate: new Promise(() => undefined) }];
            open();
            await until('splash');
            await vi.advanceTimersByTimeAsync(BOOT_SLOW_MS);
            await vi.waitFor(() => expect(host.querySelector('[data-boot-splash]')).toHaveAttribute('data-state', 'slow'));
            await vi.advanceTimersByTimeAsync(BOOT_GIVE_UP_MS - BOOT_SLOW_MS);
            const seen = await until('boot-error');
            expect(seen).toEqual(expect.not.arrayContaining(['door', 'outage', 'other']));
            expect(host.querySelector('[role="alert"]')).toBe(host.querySelector('[data-boot-splash]'));
            expect(order()).toEqual(['boot']);
            expect(count('status')).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
});

// The give-up bounds a read in flight and nothing else: each boot read is armed as it is sent, so neither a slow Discord exchange
// before it nor a wait a 429 named spends its budget, and a read sent late still gets the span between the line and the error.
describe('the give-up ends only a read in flight', () => {
    const member = () => ({ body: { success: true, data: { user: person(1, 'Vex'), isNewUser: false, sessionIssued: true } } });
    const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });

    it('an exchange that takes 12.5 s: the boot read is sent after it and the member lands on Home', async () => {
        fake();
        try {
            let land = () => undefined as void;
            exchange = { ...member(), gate: new Promise<void>((r) => { land = r; }) };
            boots = [{ body: memberBoot() }];
            back();
            await until('splash');
            await vi.advanceTimersByTimeAsync(12_500);
            land();
            const seen = await until('home');
            expect(seen).not.toContain('boot-error');
            expect(order()).toEqual(['exchange', 'boot']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a code that arrived at 6 s and an exchange of 6.5 s: the boot read is still sent', async () => {
        fake();
        try {
            await vi.advanceTimersByTimeAsync(6_000);
            let land = () => undefined as void;
            exchange = { ...member(), gate: new Promise<void>((r) => { land = r; }) };
            boots = [{ body: memberBoot() }];
            back();
            await until('splash');
            // The cold boot's node runs from navigation start: a page whose code took 6 s already says so.
            expect(host.querySelector('[data-boot-splash]')).toHaveAttribute('data-state', 'slow');
            await vi.advanceTimersByTimeAsync(6_500);
            land();
            await until('home');
            expect(order()).toEqual(['exchange', 'boot']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a read sent at 12.5 s that never answers is ended no sooner than 6 s after it was sent', async () => {
        fake();
        try {
            let land = () => undefined as void;
            exchange = { ...member(), gate: new Promise<void>((r) => { land = r; }) };
            boots = [{ gate: new Promise(() => undefined) }];
            back();
            await until('splash');
            await vi.advanceTimersByTimeAsync(12_500);
            land();
            await vi.waitFor(() => expect(count('boot')).toBe(1));
            await vi.advanceTimersByTimeAsync(BOOT_GIVE_UP_MS - BOOT_SLOW_MS - 1_000);
            expect(drawn()).toBe('splash');
            await vi.advanceTimersByTimeAsync(1_500);
            await until('boot-error');
            expect(order()).toEqual(['exchange', 'boot']);
        } finally {
            vi.useRealTimers();
        }
    });

    // verify (MEDIUM 1): an answer whose headers are in has been given. The give-up does not end it: a body still arriving at
    // 12 s keeps the slow line and lands; only one that brings nothing for BOOT_BODY_STALL_MS becomes the error state.
    it('a 200 whose body is whole at 13 s: the slow line past 12 s, never the error, then Home', async () => {
        fake();
        try {
            boots = [{ body: memberBoot(), rest: 13_000 }];
            open();
            await until('splash');
            await vi.advanceTimersByTimeAsync(BOOT_GIVE_UP_MS + 500);
            expect(drawn()).toBe('splash');
            expect(host.querySelector('[data-boot-splash]')).toHaveAttribute('data-state', 'slow');
            await vi.advanceTimersByTimeAsync(1_000);
            const seen = await until('home');
            expect(seen).not.toContain('boot-error');
            expect(order()).toEqual(['boot']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a 200 whose body stops arriving: the error state BOOT_BODY_STALL_MS after its last part, never the door or the outage page', async () => {
        fake();
        try {
            boots = [{ body: memberBoot(), rest: 'never' }];
            open();
            await until('splash');
            await vi.advanceTimersByTimeAsync(BOOT_BODY_STALL_MS - 1_000);
            expect(drawn()).toBe('splash');
            await vi.advanceTimersByTimeAsync(1_500);
            const seen = await until('boot-error');
            expect(seen).toEqual(expect.not.arrayContaining(['door', 'outage', 'other']));
            expect(order()).toEqual(['boot']);
            expect(count('status')).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a 429 naming 15 s: the boot waits it out, reads again and lands on Home, never the error', async () => {
        fake();
        try {
            boots = [{ status: 429, headers: { 'Retry-After': '15' } }, { body: memberBoot() }];
            open();
            await until('splash');
            await vi.advanceTimersByTimeAsync(16_000);
            const seen = await until('home');
            expect(seen).not.toContain('boot-error');
            expect(order()).toEqual(['boot', 'boot']);
        } finally {
            vi.useRealTimers();
        }
    });
});

// A Discord exchange that never answers is ended, and the boot is read; a page closed mid-boot ends its read and its timer.
describe('a boot that cannot finish never holds the splash for good', () => {
    it('an exchange that never answers: ended at DISCORD_EXCHANGE_TIMEOUT_MS, then the boot read and the door with the sign-in words', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'], shouldAdvanceTime: true });
        try {
            exchange = { gate: new Promise(() => undefined) };
            win.__PUBLIC_PAGE__ = ORG_PAGE;
            back();
            await until('splash');
            await vi.advanceTimersByTimeAsync(DISCORD_EXCHANGE_TIMEOUT_MS - 1_000);
            expect(order()).toEqual(['exchange']);
            await vi.advanceTimersByTimeAsync(1_500);
            await until('door');
            expect(host.textContent).toContain('Authentication failed. Please try again');
            expect(order()).toEqual(['exchange', 'boot']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a page closed while its boot read is in flight: the read is ended at once, never left to its give-up', async () => {
        boots = [{ gate: new Promise(() => undefined) }];
        open();
        await vi.waitFor(() => expect(count('boot')).toBe(1));
        const read = calls.find((c) => c.what === 'boot')!;
        expect(read.signal?.aborted).toBe(false);
        root?.unmount();
        root = null;
        expect(read.signal?.aborted).toBe(true);
    });
});

const REDIRECT_WORDS = discordSignInRedirectWords('https://acme.myrsi.test');

describe('a sign-in back from Discord: the exchange, then one boot read, then what the exchange found', () => {
    it('a member: Home on one boot read, on the new session cookie (no bearer, 16.0.6); the address is clean', async () => {
        exchange = { body: { success: true, data: { user: person(1, 'Vex'), isNewUser: false, sessionIssued: true } } };
        boots = [{ body: memberBoot() }];
        win.__PUBLIC_PAGE__ = ORG_PAGE;
        window.history.replaceState(null, '', '/?code=abc&state=login:n1');
        (0, eval)(BOOT_READ_SCRIPT); // the document's script, on the address it was served at
        back();
        await until('home');
        expect(order()).toEqual(['exchange', 'boot']);
        expect(new URLSearchParams(window.location.search).get('code')).toBeNull();
        const sent = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([u]) => String(u).includes('initial-state'));
        // The session is the cookie the exchange set; the page holds no token and sends no Authorization.
        expect(sent[0][1].headers.Authorization).toBeUndefined();
        expect(JSON.stringify(sent)).not.toContain('Bearer');
    });

    it('a banned member with an appeal session: the wall, on the exchange own notice', async () => {
        exchange = { body: { success: true, data: { isNewUser: false, banNotice: NOTICE, sessionIssued: true } } };
        boots = [{ body: { ...PUBLIC_BOOT, banNotice: { ...NOTICE, reason: 'the boot words' } } }];
        back();
        await until('refusal:banned');
        expect(host.textContent).toContain('Repeated no-shows on accepted contracts.');
        expect(order().slice(0, 2)).toEqual(['exchange', 'boot']);
        expect(count('boot')).toBe(1);
    });

    it('a terminal ORG_BANNED with no member row keeps its wall after the boot, which knows of no ban', async () => {
        exchange = { status: 403, body: { code: 'ORG_BANNED', message: 'banned', ban: { banId: 9, reason: 'Sold a client hull.', expiresAt: null, bannedAt: '2026-09-01T00:00:00.000Z', decidedBy: 'Olsen' } } };
        back();
        await until('refusal:banned');
        expect(count('boot')).toBe(1);
        await new Promise((r) => setTimeout(r, 50));
        expect(drawn()).toBe('refusal:banned');
        expect(host.textContent).toContain('Sold a client hull.');
    });

    const arrival = { discordId: '42', name: 'Newcomer', avatarUrl: '/n.png', rsiVerificationCode: 'RSI-1', rsiCodeToken: 'rct', isAdminSetup: false };
    it('a new arrival: the wizard', async () => {
        exchange = { body: { success: true, data: { user: arrival, isNewUser: true } } };
        back();
        await until('handle');
        expect(order().slice(0, 2)).toEqual(['exchange', 'boot']);
        expect(count('boot')).toBe(1);
    });

    it('a new arrival while the browser holds ANOTHER member live cookie keeps the arrival identity', async () => {
        exchange = { body: { success: true, data: { user: arrival, isNewUser: true } } };
        boots = [{ body: memberBoot(7, 'SomebodyElse') }];
        back();
        await until('handle');
        await new Promise((r) => setTimeout(r, 50));
        expect(drawn()).toBe('handle');
        expect(JSON.stringify({ ...window.sessionStorage })).toContain('Newcomer');
        expect(host.textContent).toContain('Newcomer');
    });

    it('a new arrival where the org has no admin yet: the founding journey', async () => {
        exchange = { body: { success: true, data: { user: { ...arrival, isAdminSetup: true }, isNewUser: true } } };
        boots = [{ body: { ...PUBLIC_BOOT, needsSetup: true } }];
        back();
        await until('claim');
        expect(count('boot')).toBe(1);
    });

    it("the org's Discord app refused its credentials: those words on the door, as they are", async () => {
        exchange = { status: 500, body: { message: DISCORD_SIGN_IN_CREDENTIALS_WORDS } };
        win.__PUBLIC_PAGE__ = ORG_PAGE;
        back();
        await until('door');
        expect(host.textContent).toContain(DISCORD_SIGN_IN_CREDENTIALS_WORDS);
    });

    it('an OAuth refusal: its words on the door', async () => {
        exchange = { status: 400, body: { message: REDIRECT_WORDS } };
        win.__PUBLIC_PAGE__ = ORG_PAGE;
        back();
        await until('door');
        expect(host.textContent).toContain(REDIRECT_WORDS);
        expect(order()).toEqual(['exchange', 'boot']);
        expect(window.location.search).toBe('');
    });

    it('an OAuth refusal in a browser with a dead cookie: its words at once, not after the page', async () => {
        exchange = { status: 400, body: { message: REDIRECT_WORDS } };
        let land = () => undefined as void;
        publicPage = { body: ORG_PAGE, gate: new Promise<void>((r) => { land = r; }) };
        // At once, whatever the load: the door never held its splash for the page (PAGE_WAIT_MS), the only way its words
        // could come after it; a wall-clock bound stood in for that and failed on a busy machine.
        const timers = vi.spyOn(window, 'setTimeout');
        try {
            back();
            expect(sinceSplash(await until('door'))).toEqual(['splash', 'door']);
            expect(timers.mock.calls.filter(([, ms]) => ms === PAGE_WAIT_MS)).toEqual([]);
        } finally {
            timers.mockRestore();
        }
        expect(host.textContent).toContain(REDIRECT_WORDS);
        land();
        await vi.waitFor(() => expect(host.textContent).toContain('Lyra Rescue From The Page'), { timeout: timeBudget(6_000) });
        expect(host.textContent).toContain(REDIRECT_WORDS);
    });

    it.each([['no stored nonce', null], ['another nonce', 'other']])('a failed state check (%s) exchanges nothing and reads the boot as a page opened does', async (_name, nonce) => {
        if (nonce) window.sessionStorage.setItem('oauth_csrf_nonce', nonce);
        win.__PUBLIC_PAGE__ = ORG_PAGE;
        open('/?code=abc&state=login:n1');
        await until('door');
        expect(order()).toEqual(['boot']);
        expect(window.location.search).toBe('');
        expect(window.sessionStorage.getItem('oauth_csrf_nonce')).toBeNull();
    });

    it('a suspended org, MyRSI closed, and MyRSI not answering each still draw', async () => {
        const cases: Array<[string, Answer, Answer]> = [
            ['refusal:org_offline', { status: 403, body: { message: 'suspended' } }, { body: { suspended: true, brandingConfig: PUBLIC_BOOT.brandingConfig } }],
            ['closed', { status: 503, body: { code: 'PLATFORM_CLOSED', message: 'closed', window: null } }, { body: { ...PUBLIC_BOOT, maintenance: { on: true, bypass: false, phase: 'closed' } } }],
            ['outage', { fails: true }, { fails: true }],
        ];
        for (const [wanted, exchanged, boot] of cases) {
            root?.unmount();
            calls = [];
            exchange = exchanged;
            boots = [boot];
            status = { fails: true };
            stubFetch();
            back();
            await until(wanted);
            expect(order(), wanted).toEqual(['exchange', 'boot']);
        }
    });
});

// With the org's page off the door is the sign-in door, never the page, and every pre-member path that reaches it today
// still does, through the same gates: the claim, the setup after it, RSI handle verification, the ban wall and ORG
// OFFLINE, a failed sign-in and a signed-out return.
describe('the page off: the sign-in door and every path from it', () => {
    const ORG_PAGE_OFF = { enabled: false, org: { name: 'Lyra Rescue From The Page', iconUrl: '' }, motto: 'Nobody stays stranded', heroImageUrl: '/banner.png', profileImageUrl: '', notices: [] };
    const face = () => host.querySelector('[data-testid="door-shell"]')?.getAttribute('data-door-face') ?? null;
    const noPage = () => {
        expect(has('door-hero')).toBe(false);
        expect(has('door-band-row')).toBe(false);
        expect(host.querySelector('img[src="/banner.png"]')).toBeNull();
    };
    const arrival = { discordId: '42', name: 'Newcomer', avatarUrl: '/n.png', rsiVerificationCode: 'RSI-1', rsiCodeToken: 'rct', isAdminSetup: false };

    it('a visitor whose document carried the OFF projection: the sign-in door in the org own name, asking nothing', async () => {
        win.__PUBLIC_PAGE__ = ORG_PAGE_OFF;
        open();
        await until('door');
        expect(face()).toBe('sign-in');
        expect(host.querySelector('[data-testid="door-name"]')!.textContent).toBe('Lyra Rescue From The Page');
        noPage();
        expect(order()).toEqual(['boot']);
    });

    it('a signed-out return (the cookie dead): the splash, then the sign-in door when the page answers off', async () => {
        publicPage = { body: ORG_PAGE_OFF };
        open();
        expect(sinceSplash(await until('door'))).toEqual(['splash', 'door']);
        expect(face()).toBe('sign-in');
        expect(host.textContent).toContain('Lyra Rescue From The Page');
        noPage();
        expect(order()).toEqual(['boot', 'page']);
    });

    it('no admin yet: the claim, never the door', async () => {
        win.__PUBLIC_PAGE__ = ORG_PAGE_OFF;
        boots = [{ body: { ...PUBLIC_BOOT, needsSetup: true } }];
        open();
        await until('claim');
        expect(has('door-shell')).toBe(false);
    });

    it('back from Discord, a new arrival: RSI handle verification', async () => {
        win.__PUBLIC_PAGE__ = ORG_PAGE_OFF;
        exchange = { body: { success: true, data: { user: arrival, isNewUser: true } } };
        back();
        await until('handle');
        expect(has('door-shell')).toBe(false);
    });

    it('back from Discord where the org has no admin yet: the founding journey', async () => {
        win.__PUBLIC_PAGE__ = ORG_PAGE_OFF;
        exchange = { body: { success: true, data: { user: { ...arrival, isAdminSetup: true }, isNewUser: true } } };
        boots = [{ body: { ...PUBLIC_BOOT, needsSetup: true } }];
        back();
        await until('claim');
        expect(has('door-shell')).toBe(false);
    });

    it('back from Discord, the founder with setup started: the setup after the claim', async () => {
        win.__PUBLIC_PAGE__ = ORG_PAGE_OFF;
        const founder = { ...person(1, 'Vex'), permissions: [...PERMS, 'admin:config:branding', 'admin:config:features'] };
        exchange = { body: { success: true, data: { user: founder, isNewUser: false, sessionIssued: true } } };
        boots = [{ body: { ...memberBoot(), currentUser: founder, setupState: { startedAt: '2026-11-29T10:00:00.000Z', completedAt: null } } }];
        back();
        await until('setup');
        // The identity step previews the door inside the wizard, in either face, under its preview strip; the visitor's own
        // door (a door with no strip) is not drawn.
        const visitorDoors = [...host.querySelectorAll('[data-testid="door-shell"]')].filter((d) => !d.querySelector('[data-testid="door-preview-strip"]'));
        expect(visitorDoors).toEqual([]);
    });

    it('a banned member: the wall on the sign-in door, across its one column, and it stays there when the page answers', async () => {
        publicPage = { body: ORG_PAGE_OFF };
        boots = [{ body: { ...PUBLIC_BOOT, banNotice: NOTICE } }];
        open();
        await until('refusal:banned');
        expect(face()).toBe('sign-in');
        expect(host.querySelector('[data-testid="door-sign-in-grid"]')!.getAttribute('data-door-layout')).toBe('wall');
        await vi.waitFor(() => expect(host.textContent).toContain('Lyra Rescue From The Page'));
        expect(drawn()).toBe('refusal:banned');
        expect(face()).toBe('sign-in');
        expect(has('door-signin-card')).toBe(false);
        noPage();
    });

    it('a suspended org: ORG OFFLINE on the sign-in door, and no page asked for', async () => {
        boots = [{ body: { suspended: true, brandingConfig: PUBLIC_BOOT.brandingConfig } }];
        open();
        await until('refusal:org_offline');
        expect(face()).toBe('sign-in');
        expect(host.querySelector('[data-testid="door-name"]')!.textContent).toBe('Lyra Rescue');
        noPage();
        expect(order()).toEqual(['boot']);
    });

    it('a failed sign-in: its words in the card on the sign-in door', async () => {
        exchange = { status: 400, body: { message: REDIRECT_WORDS } };
        win.__PUBLIC_PAGE__ = ORG_PAGE_OFF;
        back();
        await until('door');
        expect(face()).toBe('sign-in');
        expect(host.querySelector('[data-testid="door-auth-error"]')!.textContent).toContain(REDIRECT_WORDS);
        noPage();
    });
});

// On a published org the face of a refusal or a failed sign-in is chosen from the refusal, never from what the document
// carried. A callback document carries the page (no cookie yet); a reload on the appeal cookie, or a dead one, carries
// none and reads it later. Each meets the sign-in door, drawn at once and kept when the page lands.
describe('a published org: a refusal or a failed sign-in meets the sign-in door, whether the page was injected or lands later', () => {
    const face = () => {
        const s = host.querySelector('[data-testid="door-shell"]');
        return s ? `${s.getAttribute('data-door-face') ?? 'page'}${has('door-hero') ? '+hero' : ''}` : 'none';
    };
    const name = () => host.querySelector('[data-testid="door-name"]')?.textContent ?? null;

    it('a banned member back from Discord, the page in the callback document', async () => {
        win.__PUBLIC_PAGE__ = ORG_PAGE;
        exchange = { body: { success: true, data: { isNewUser: false, banNotice: NOTICE, sessionIssued: true } } };
        boots = [{ body: { ...PUBLIC_BOOT, banNotice: NOTICE } }];
        back();
        await until('refusal:banned');
        expect(face()).toBe('sign-in');
        expect(name()).toBe('Lyra Rescue From The Page');
        expect(host.querySelector('[data-testid="door-sign-in-grid"]')!.getAttribute('data-door-layout')).toBe('wall');
    });

    it('the same member reloading on the appeal cookie, no page in the document: the sign-in door at once, and after the page lands', async () => {
        let land = () => undefined as void;
        publicPage = { body: ORG_PAGE, gate: new Promise<void>((r) => { land = r; }) };
        boots = [{ body: { ...PUBLIC_BOOT, banNotice: NOTICE } }];
        open();
        await until('refusal:banned');
        expect(face()).toBe('sign-in');
        expect(name()).toBe('Lyra Rescue');
        land();
        await vi.waitFor(() => expect(name()).toBe('Lyra Rescue From The Page'));
        expect(face()).toBe('sign-in');
        expect(drawn()).toBe('refusal:banned');
    });

    it('an OAuth refusal with no cookie, the page in the callback document', async () => {
        win.__PUBLIC_PAGE__ = ORG_PAGE;
        exchange = { status: 400, body: { message: REDIRECT_WORDS } };
        back();
        await until('door');
        expect(face()).toBe('sign-in');
        expect(host.querySelector('[data-testid="door-auth-error"]')!.textContent).toContain(REDIRECT_WORDS);
    });

    it('the same refusal with a dead cookie, no page in the document: the sign-in door at once, and after the page lands', async () => {
        let land = () => undefined as void;
        publicPage = { body: ORG_PAGE, gate: new Promise<void>((r) => { land = r; }) };
        exchange = { status: 400, body: { message: REDIRECT_WORDS } };
        back();
        await until('door');
        expect(face()).toBe('sign-in');
        land();
        await vi.waitFor(() => expect(name()).toBe('Lyra Rescue From The Page'));
        expect(face()).toBe('sign-in');
        expect(host.querySelector('[data-testid="door-auth-error"]')!.textContent).toContain(REDIRECT_WORDS);
    });
});
