// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Service-worker codegen injection (FLOW_CLEANUP_PLAN Phase 1.4).
//
// api/sw.ts builds the per-tenant service worker by interpolating ADMIN-CONTROLLED
// org branding (brandingConfig.name, openGraphConfig.pwaIconUrl / brandingConfig.
// iconUrl) into generated JavaScript SOURCE. That source is served at
// `Service-Worker-Allowed: /` scope to EVERY member of the org and persists across
// sessions, so a single character that breaks out of the surrounding JS string
// literal yields stored, same-origin code execution — able to intercept all
// fetches and exfiltrate session JWTs. No CSP mitigates a same-origin worker, so
// the escaping IS the only boundary.
//
// The bug: the old code escaped ONLY single quotes (`appName.replace(/'/g,"\\'")`)
// before dropping the value inside single-quoted literals (`'${safeAppName}'`).
// A backslash, backtick, `${...}`, newline, or `</script>` in a branding value
// escapes the string. The fix emits each value with JSON.stringify (a valid,
// fully-escaped JS string literal), mirroring api/index.ts.
//
// These tests drive the REAL handler and assert that, for a battery of injection
// payloads, the emitted worker (a) still parses as valid JS, (b) carries the
// payload only as inert string DATA (JSON.parse of the emitted literal round-trips
// to the EXACT input), and (c) contains no executed injected statement. They are
// load-bearing: revert the JSON.stringify fix and the single-quote-only escape
// fails the parse / round-trip / no-breakout assertions.
// ---------------------------------------------------------------------------

// State the mocked supabase query resolves with (the two settings rows).
const h = vi.hoisted(() => ({
    ctxOrgId: 'org-under-test' as string | undefined,
    ctxUnreadable: false,
    brandingConfig: {} as Record<string, unknown>,
    openGraphConfig: {} as Record<string, unknown>,
}));

// resolveContext → drive org id directly.
vi.mock('../lib/context.js', () => ({
    resolveContext: async () => (h.ctxUnreadable ? { type: 'UNKNOWN', slug: 'org', unreadable: true } : { organizationId: h.ctxOrgId }),
}));

// Mock the supabase client factory. The handler does:
//   supabase.from('settings').select('key, value').in('key', [...]).eq|is(...)
// and awaits the terminal builder for `{ data }`. We make every chain method
// return a thenable builder that resolves to the two configured settings rows.
vi.mock('@supabase/supabase-js', () => {
    const makeBuilder = () => {
        const rows = [
            { key: 'brandingConfig', value: h.brandingConfig },
            { key: 'openGraphConfig', value: h.openGraphConfig },
        ];
        const builder: any = {
            select: () => builder,
            in: () => builder,
            limit: () => builder,
            eq: () => builder,
            is: () => builder,
            then: (resolve: (v: { data: typeof rows }) => unknown) => resolve({ data: rows }),
        };
        return builder;
    };
    return {
        createClient: () => ({ from: () => makeBuilder() }),
    };
});

import handler from '../api/sw';
import { dropDocumentSettings } from '../lib/db/publicCaches';

// Minimal express req/res doubles; the handler only writes via setHeader + send.
function mockReq() {
    return { headers: {} } as any;
}
function mockRes() {
    const res: any = { statusCode: 0, body: '' as string, headers: {} as Record<string, string> };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.send = (b: string) => { res.body = b; return res; };
    res.redirect = (_c: number, _u: string) => res;
    return res;
}

async function generateWorker(branding: Record<string, unknown>, og: Record<string, unknown> = {}) {
    h.brandingConfig = branding;
    h.openGraphConfig = og;
    // Storing the branding drops the org's held document settings (lib/db/publicCaches.ts), as every settings writer does.
    if (h.ctxOrgId) dropDocumentSettings(h.ctxOrgId);
    const res = mockRes();
    await handler(mockReq(), res);
    return res.body as string;
}

// Assert the emitted source parses as a function body without throwing. We never
// EXECUTE it here — `new Function(body)` only COMPILES it, which is enough to prove
// the generated text is syntactically valid JS (a breakout produces a syntax error
// or a stray statement that fails to compile within the SW closure shape).
function assertParses(swSource: string) {
    expect(() => new Function(swSource)).not.toThrow();
}

// Extract the JS string literal assigned to APP_ICON, then JSON.parse it back.
// JSON.parse of a correctly-emitted JS-string literal is a strict round-trip ONLY
// when the value was emitted with JSON.stringify; a single-quote escape produces
// `'...'`, which is NOT valid JSON and the parse below throws — the red signal we
// want when the fix is reverted.
function appIconLiteral(swSource: string): string {
    // Match the COMPLETE double-quoted JS/JSON string literal — accounting for
    // escaped chars — so a payload containing `;`, `'`, `"` etc. inside the value
    // is not truncated by a naive `.*?;` capture.
    const m = swSource.match(/const APP_ICON = ("(?:[^"\\]|\\.)*");/s);
    if (!m) throw new Error('APP_ICON assignment not found / not a JSON string literal in generated SW');
    return m[1];
}

// A sentinel an injected breakout would assign to.
const SENTINEL = '__sw_injection_executed__';

// U+2028 LINE SEPARATOR / U+2029 PARAGRAPH SEPARATOR — built via fromCharCode so
// no raw line-terminator byte appears in this source file (which would itself be a
// parse hazard). These are the JS line terminators that historically broke string
// literals; JSON.stringify leaves them raw, but modern JS (ES2019+, the engine
// new Function uses) accepts them inside a literal, so the worker still parses.
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

describe('Service-worker codegen escaping (api/sw.ts)', () => {
    beforeEach(() => {
        h.ctxOrgId = 'org-under-test';
        h.ctxUnreadable = false;
        h.brandingConfig = {};
        h.openGraphConfig = {};
    });

    // An org lookup that failed is could-not-tell, never the platform's branding served (and cached) as this org's worker.
    it('an unreadable org lookup answers 503, uncached, with no worker', async () => {
        h.ctxUnreadable = true;
        h.brandingConfig = { name: 'Platform Default' };
        const res = mockRes();
        await handler(mockReq(), res);
        expect([res.statusCode, res.headers['Cache-Control'], res.body]).toEqual([503, 'no-store', '']);
    });

    it('benign branding still produces a parseable worker with the expected values', async () => {
        const sw = await generateWorker({ name: 'Acme Fleet', iconUrl: '/brand/icon.png' });
        assertParses(sw);
        // Values survive verbatim as string data.
        expect(JSON.parse(appIconLiteral(sw))).toBe('/brand/icon.png');
        expect(sw).toContain('Acme Fleet');
        // The fix emits JSON literals, not the legacy single-quoted form.
        expect(appIconLiteral(sw)).toBe('"/brand/icon.png"');
    });

    it("The offline page is painted on the v16 ground, never v15's slate", async () => {
        const sw = await generateWorker({});
        assertParses(sw);
        // The boot's error look on the ground (lib/bootSplashMarkup.ts), the page itself the ground behind it.
        expect(sw).toContain('html,body{margin:0;background:#060a12}');
        expect(sw).toContain('var(--sf-ground,#060a12)');
        expect(sw).not.toContain('#0f172a');
    });

    it('default branding (no name/icon) falls back to the built-in defaults', async () => {
        const sw = await generateWorker({});
        assertParses(sw);
        expect(JSON.parse(appIconLiteral(sw))).toBe('/icon.svg');
        expect(sw).toContain('Operations Terminal');
    });

    // The core injection battery: each payload, placed in BOTH the app name and
    // the icon url, must keep the worker parseable AND round-trip exactly as inert
    // string data.
    const PAYLOADS: Array<[string, string]> = [
        ['backslash', 'icon\\path'],
        ['single-quote', "O'Brien Ops"],
        ['double-quote', 'Say "hi"'],
        ['newline', 'line1\nline2'],
        ['carriage-return', 'line1\r\nline2'],
        ['backtick', 'tag`x`'],
        ['template-expr', '${alert(1)}'],
        ['backslash-quote-breakout', "\\'; " + SENTINEL + ' = true; //'],
        ['script-close', '</script><img src=x onerror=1>'],
        ['line-separator', 'a' + LS + 'b'],
        ['paragraph-separator', 'a' + PS + 'b'],
        ['quote-then-code', "x'; self." + SENTINEL + "=1; '"],
    ];

    for (const [label, payload] of PAYLOADS) {
        it(`name payload [${label}] is emitted as inert string data, worker still parses`, async () => {
            const sw = await generateWorker({ name: payload, iconUrl: '/x.png' });
            assertParses(sw);
            // The icon literal must round-trip to its (benign) value untouched.
            expect(JSON.parse(appIconLiteral(sw))).toBe('/x.png');
            // The name appears in the push handlers as JSON string literals whose
            // round-trip equals the exact payload (proves it is DATA, not code).
            const titleLits = [...sw.matchAll(/title:\s*("(?:[^"\\]|\\.)*")/g)].map(m => m[1]);
            expect(titleLits.length).toBeGreaterThan(0);
            for (const lit of titleLits) {
                expect(JSON.parse(lit)).toBe(payload);
            }
            // showNotification fallback also carries the name as a JSON literal.
            const notifLits = [...sw.matchAll(/data\.title \|\| ("(?:[^"\\]|\\.)*")/g)].map(m => m[1]);
            expect(notifLits.length).toBeGreaterThan(0);
            for (const lit of notifLits) {
                expect(JSON.parse(lit)).toBe(payload);
            }
        });

        it(`icon payload [${label}] is emitted as inert string data, worker still parses`, async () => {
            const sw = await generateWorker({ name: 'Benign', iconUrl: payload });
            assertParses(sw);
            // Exact round-trip ⇒ the payload is contained inside one string literal.
            expect(JSON.parse(appIconLiteral(sw))).toBe(payload);
        });
    }

    it('a breakout payload does NOT execute when the worker body is run in a sandbox', async () => {
        // Payloads engineered to terminate a single-quoted literal and run an
        // assignment. Under the OLD escaping they become live code; under
        // JSON.stringify they stay strings.
        const evilName = "'; self." + SENTINEL + " = true; '";
        const evilIcon = "/a'; self." + SENTINEL + " = true; '";
        const sw = await generateWorker({ name: evilName, iconUrl: evilIcon });
        assertParses(sw);

        // Sandbox the SW global surface the worker touches at module-eval time and
        // expose an observable sentinel. Benign worker code only REGISTERS handlers
        // (no fetch/push fires during eval), so nothing legit runs; an injected
        // top-level assignment to self.<sentinel> WOULD run during this eval.
        const sentinelBox: Record<string, unknown> = {};
        const noop = () => undefined;
        const selfStub: any = {
            addEventListener: noop,
            skipWaiting: noop,
            clients: { claim: noop, matchAll: async () => [], openWindow: noop },
            registration: { showNotification: noop },
            location: { hostname: 'example.com', origin: 'https://example.com' },
        };
        Object.defineProperty(selfStub, SENTINEL, {
            get: () => sentinelBox[SENTINEL],
            set: (v) => { sentinelBox[SENTINEL] = v; },
            configurable: true,
        });
        const cachesStub = {
            open: async () => ({ add: noop, put: noop, match: async () => undefined }),
            keys: async () => [],
            delete: noop,
            match: async () => undefined,
        };
        const runner = new Function(
            'self', 'caches', 'clients', 'Response', 'URL',
            sw,
        );
        expect(() =>
            runner(selfStub, cachesStub, selfStub.clients, class {}, URL),
        ).not.toThrow();
        expect(sentinelBox[SENTINEL]).toBeUndefined();
        expect((selfStub as any)[SENTINEL]).toBeUndefined();
    });

    it('round-trip invariant: for every payload the emitted icon literal JSON.parses to the exact input', async () => {
        // Belt-and-suspenders summary over the whole battery.
        for (const [, payload] of PAYLOADS) {
            const sw = await generateWorker({ name: 'n', iconUrl: payload });
            expect(JSON.parse(appIconLiteral(sw))).toBe(payload);
        }
    });
});
