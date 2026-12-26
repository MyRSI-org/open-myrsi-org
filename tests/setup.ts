import { beforeEach, vi } from 'vitest';
import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers';
import { resetRealtimeCapture } from './helpers/realtimeCapture';
import { resetCutCapture } from './helpers/commsCutCapture';
import { resetPlatformAlertCapture } from './helpers/platformAlertCapture';
import { _resetDiscordRestGuard } from '../lib/discordRestGuard';
import { _resetSharedReads } from '../lib/sharedRead';
import { cache as memoryCache, SWEEP_TIER_CAPS_KEY } from '../lib/cache';

// No org signal leaves a test. lib/db/realtimePublish.ts (the only transport for an org signal) is replaced, in every test
// file, by the shared sink in tests/helpers/realtimeCapture.ts: broadcastToOrg runs for real and its signal is recorded
// there, never sent. A suite asserting the transport itself unmocks it (tests/realtimePrivateChannels.test.ts).
vi.mock('../lib/db/realtimePublish.js', async () => {
    const { captureOrgSignal } = await import('./helpers/realtimeCapture');
    return { publishOrgSignal: captureOrgSignal };
});
// No cut leaves a writer's test. lib/db/commsCutSignal.ts is replaced in every test file by the capture in
// tests/helpers/commsCutCapture.ts: a writer runs for real and its signal is recorded, never run behind it (it would start an
// un-awaited pass that outlives the test). A suite asserting the door itself unmocks it (tests/commsCutOff.test.ts).
vi.mock('../lib/db/commsCutSignal.js', async () => (await import('./helpers/commsCutCapture')).commsCutSignalMock);
// Every door asks the platform's Discord ban list on every request (lib/db/platformBanList.ts). Here it answers "nobody", so a
// suite's own database needs no row for it; a suite about it unmocks it (tests/platformBanList.test.ts).
vi.mock('../lib/db/platformBanList.js', () => ({ platformBanned: async () => false, forgetPlatformBans: () => undefined }));
// The platform's Discord alerts: no alert leaves a test. lib/platformAlertBus.ts is replaced in every test file by the capture in
// tests/helpers/platformAlertCapture.ts: a writer runs for real and its alert is recorded, never handed to a sink (the real server's
// boot registration sets nothing). A suite about the bus or the sink unmocks it (tests/platformAlertBus.test.ts).
vi.mock('../lib/platformAlertBus.js', async (importOriginal) =>
    (await import('./helpers/platformAlertCapture')).platformAlertBusMock(await importOriginal<Record<string, unknown>>()));
// Every lean session member a test reads (the session read, re-judging, the voice re-check, lib/sessionUser.ts toSessionUser) throws on a read of a field
// the lean read leaves out, and the acting user resolved from one (resolveActingUser, which copies the row) carries the same tripwire onward, so a gate,
// a handler or a projection that reads a dropped field goes red in whatever suite drives it (tests/helpers/sessionTripwire.ts,
// tests/sessionLeanRead.test.ts).
vi.mock('../lib/sessionUser.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/sessionUser')>();
    const { sessionTripwire } = await import('./helpers/sessionTripwire');
    const toSessionUser = (user: Parameters<typeof actual.toSessionUser>[0]) => sessionTripwire(actual.toSessionUser(user), actual.SESSION_READ_OMITS);
    // Re-judging's member, leaner still (LIVE_RECHECK_OMITS), armed the same way.
    const toLiveRecheckUser = (user: Parameters<typeof actual.toLiveRecheckUser>[0]) => sessionTripwire(actual.toLiveRecheckUser(user), actual.LIVE_RECHECK_OMITS);
    return { ...actual, toSessionUser, toLiveRecheckUser };
});
vi.mock('../lib/db/officeGrants.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/officeGrants')>();
    const { carryTripwire } = await import('./helpers/sessionTripwire');
    const resolveActingUser: typeof actual.resolveActingUser = async (user, opts) => carryTripwire(user, await actual.resolveActingUser(user, opts));
    return { ...actual, resolveActingUser };
});
// The start-up looks at the database and holds the server closed until it is ready (lib/setup/startUp.ts). A test that starts the
// real server wants it open; tests/openStart*.test.ts are about it and ask for the real one.
vi.mock('../lib/setup/startUp.js', () => ({ startUp: () => undefined, finishTheRest: async () => undefined }));
beforeEach(() => {
    resetRealtimeCapture();
    resetCutCapture();
    resetPlatformAlertCapture();
    // The Discord REST guard (lib/discordRestGuard.ts) is process state: each test starts with no token rejected and no hold.
    _resetDiscordRestGuard();
    // The sweeps' shared reads (lib/sharedRead.ts, the org gate's facts and caps) are process state: each test reads its own world.
    _resetSharedReads();
    // ...and so is the sweeps' held price ladder (lib/cache.ts SWEEP_TIER_CAPS_KEY, 10 minutes): each test reads its own ladder.
    memoryCache.invalidate(SWEEP_TIER_CAPS_KEY);
});

// The jest-dom matchers' TYPES. Vitest 4's Assertion extended the global `jest.Matchers`, which jest-dom's main entry
// augments; Vitest 5 dropped that link (its augmentation point is `Matchers<R, T>`), and jest-dom 7.0.1's own `/vitest` entry
// still declares the one-parameter `Assertion<T>`, which no longer merges. This is the augmentation jest-dom's main entry
// makes, on Vitest 5's interface: R is the matcher's return type. The first argument is the asymmetric-matcher type a text
// matcher also accepts; jest-dom names it `ReturnType<typeof expect.stringContaining>`, which is `any` in Vitest and here
// would reference this interface through ExpectStatic, so it is `unknown`: the same "any value" for a caller, without the
// cycle. Runtime is unchanged (tests/helpers/domSetup.ts registers the matchers, loaded only where there is a DOM). jest-dom 8
// ships Vitest 5 types (its `/vitest` entry); moving to it is its own change, since that entry also augments the asymmetric
// matchers: re-measure the full typecheck when it lands.
declare module 'vitest' {
    interface Matchers<R, T> extends TestingLibraryMatchers<unknown, R> {}
    // Build memory: `expect(x)` is typed as ONE assertion object, not one per type of x. No matcher reads the received
    // type (each takes its own `<E>`), so the generic overload checked nothing, and every distinct x built the whole
    // assertion surface again. `expect<T>(x)` with a type argument still takes the generic overload.
    // tests/expectOneAssertion.test.ts holds it.
    interface ExpectStatic {
        (actual: unknown, message?: string): Assertion<void, unknown>;
    }
}

// Stub env vars consumed at module-load time by server-side modules
// (e.g. lib/supabaseServer.ts throws if these are absent). Real DB access
// in tests should mock the supabase client; these stubs only get the
// import graph past the boot-time guard.
process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test-service-role-key';
process.env.JWT_SECRET ??= 'test-jwt-secret-for-vitest-only';
// The same fail-closed rule encryptSecret already had.
process.env.SECRETS_ENCRYPTION_KEY ??= 'test-secrets-encryption-key-for-vitest-only';

// Silence the structured logger by default — tests that exercise the
// logger directly (tests/log.test.ts) override this in their own
// beforeEach. Without this, code paths under test that emit info/warn
// would pollute the vitest console with JSON lines.
process.env.LOG_LEVEL ??= 'silent';

// No emit reaches the network. A request to a Supabase Realtime endpoint (the org transport run for real, or supabase-js
// httpSend on an unmocked client) is refused here, before any socket opens. A suite asserting a transport stubs fetch
// itself, over this.
const networkFetch = globalThis.fetch;
if (typeof networkFetch === 'function') {
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/realtime/v1/')) return Promise.reject(new TypeError('tests: the Realtime network is closed'));
        // A read that reaches the real client on the stub URL fails at once. Refused by the socket it is retried by
        // postgrest-js (1 s, then 2 s) until the caller's 3 s bound cuts it, so eight boot tests sat 3 s each on that
        // bound. An AbortError is the one failure it does not retry; the caller takes the same failed-read path, now.
        if (url.startsWith('http://localhost:54321/rest/v1/')) return Promise.reject(new DOMException('tests: the database network is closed', 'AbortError'));
        return networkFetch(input, init);
    }) as typeof fetch;
}

// The DOM half, only where there is a DOM (a screen test file, or a .test.ts that names jsdom): the jest-dom matchers, and
// Testing Library's cleanup after each test case (tests/helpers/domSetup.ts). A server test file runs in node, renders
// nothing, and skips the import.
if (typeof document !== 'undefined') await import('./helpers/domSetup');

// jsdom has no <dialog> behaviour: HTMLDialogElement exists but showModal()/close() are
// missing, and the kit's Modal (on the native element) calls both. The stub is the
// platform contract at its smallest — `open` flips, `close` fires the event the
// component listens to, `cancel` is dispatched by tests themselves (jsdom never maps Esc
// to it). Focus trapping and the inert backdrop are the browser's; tests assert the
// attributes and the focus moves the component makes, not the platform's.
if (typeof HTMLDialogElement !== 'undefined') {
    const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal?: () => void; close?: (v?: string) => void };
    if (typeof proto.showModal !== 'function') {
        proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    }
    if (typeof proto.close !== 'function') {
        proto.close = function (this: HTMLDialogElement, returnValue?: string) {
            if (returnValue !== undefined) this.returnValue = returnValue;
            this.removeAttribute('open');
            this.dispatchEvent(new Event('close'));
        };
    }
}
