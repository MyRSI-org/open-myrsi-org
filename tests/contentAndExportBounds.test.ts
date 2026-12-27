import { describe, it, expect } from 'vitest';
import { assertTiptapWalkBudget, tiptapJsonToSafeHtml, tiptapJsonToSafeHtmlForRead } from '../lib/tiptapValidate';
import { parseRealtimeHealthReport, REALTIME_HEALTH_STATUSES } from '../lib/realtimeHealth';
import { scrubSecretishKeys, SECRET_KEY_NAME_RE } from '../lib/secretKeyNames';

// =============================================================================
// LOW batch D — content handling, exports, server endpoints
// =============================================================================

/** A doc nested `depth` levels deep, as `content[]` chains. */
function deepDoc(depth: number): any {
    let node: any = { type: 'paragraph', content: [] };
    for (let i = 0; i < depth; i++) node = { type: 'blockquote', content: [node] };
    return { type: 'doc', content: [node] };
}

/** A doc with `n` sibling paragraphs. */
const wideDoc = (n: number) => ({
    type: 'doc',
    content: Array.from({ length: n }, () => ({ type: 'paragraph', content: [] })),
});

describe('the walk budget is enforceable without sanitising', () => {
    it('accepts an ordinary document', () => {
        expect(() => assertTiptapWalkBudget(deepDoc(5))).not.toThrow();
        expect(() => assertTiptapWalkBudget(wideDoc(500))).not.toThrow();
    });

    it('refuses a document nested past the depth cap', () => {
        expect(() => assertTiptapWalkBudget(deepDoc(200))).toThrow(/nested too deeply/);
    });

    it('refuses a document past the node cap', () => {
        expect(() => assertTiptapWalkBudget(wideDoc(25_000))).toThrow(/too many nodes/);
    });

    it('refuses a pathologically deep document with the intended error, not a RangeError', () => {
        // 50k levels — far past what any editor produces, and past Node's frame budget.
        //
        // WHAT THIS DOES NOT PROVE: that the walker is iterative. The depth cap fires
        // at 61 frames, so a recursive implementation would pass this too — I wrote
        // this test believing otherwise, and a mutation that made the walker recursive
        // stayed green, which is how I found out. The iterative form is kept because
        // it costs nothing and stays correct if MAX_TIPTAP_DEPTH is ever raised, but
        // no test here distinguishes the two and none should claim to.
        //
        // What it DOES prove is the thing callers depend on.
        expect(() => assertTiptapWalkBudget(deepDoc(50_000))).toThrow(/nested too deeply/);
    });

    it('stops READING children the moment the budget is spent — the stack is bounded, not just the count', () => {
        // The node cap exists because "a wide, shallow document is cheap to send and
        // expensive to walk". The first version counted a node when it was POPPED,
        // which meant every one of the root's children was wrapped in a stack frame
        // and pushed BEFORE the 20,001st pop could throw — so on the wide axis the
        // walker's own working set was proportional to the DOCUMENT, not to the cap.
        // Measured on a 10 MB body of `{}` siblings: +216 MB of walker stack against
        // +27 MB for the recursive sanitiser it front-runs.
        //
        // Heap is not directly assertable here, so this counts the observable that
        // stands in for it: how many elements of content[] the walk ever touches. A
        // frame it never reads is a frame it never pushed.
        let reads = 0;
        const children = Array.from({ length: 25_000 }, () => ({ type: 'paragraph', content: [] }));
        const watched = new Proxy(children, {
            get(target, prop, recv) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) reads++;
                return Reflect.get(target, prop, recv);
            },
        });

        expect(() => assertTiptapWalkBudget({ type: 'doc', content: watched })).toThrow(/too many nodes/);
        expect(reads, 'the walker read the whole document before refusing it').toBeLessThan(25_000);
        expect(reads, 'and it read no more children than the cap allows nodes').toBeLessThanOrEqual(20_000);
    });

    it('is a no-op on non-objects, so a caller need not pre-check', () => {
        for (const v of [null, undefined, 'text', 42, true]) {
            expect(() => assertTiptapWalkBudget(v)).not.toThrow();
        }
    });

    it('sanitizeTiptapJson keeps its own type error ahead of the budget', () => {
        // Ordering matters: the budget check runs after the type check so the
        // long-standing "must have type 'doc'" message still wins for a non-doc.
        expect(() => tiptapJsonToSafeHtml({ type: 'paragraph' }, 'minimal')).toThrow(/type 'doc'/);
    });
});

describe('a read path degrades the CONTENT, never the page around it', () => {
    it('the read wrapper returns empty and reports, where the plain one throws', () => {
        const doc = deepDoc(200);
        expect(() => tiptapJsonToSafeHtml(doc, 'blog')).toThrow();

        let reported: unknown = null;
        expect(tiptapJsonToSafeHtmlForRead(doc, 'blog', e => { reported = e; })).toBe('');
        expect(reported, 'a refusal must still be observable — it is a stored document nobody can read')
            .toBeInstanceOf(Error);
    });

    it('renders a normal document identically to the throwing version', () => {
        const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }] };
        expect(tiptapJsonToSafeHtmlForRead(doc, 'blog')).toBe(tiptapJsonToSafeHtml(doc, 'blog'));
    });

    it('the callback is optional', () => {
        expect(tiptapJsonToSafeHtmlForRead(deepDoc(200), 'blog')).toBe('');
    });

    it('still refuses at WRITE time — the wrapper is not a way to store anything', () => {
        // tiptapJsonToSafeHtml's contract is unchanged, deliberately: refusing an
        // oversize document where somebody submits it is correct. Only reads soften.
        expect(() => tiptapJsonToSafeHtml(wideDoc(25_000), 'blog')).toThrow(/too many nodes/);
    });
});

describe('the realtime-health beacon body is allowlisted', () => {
    const ORG = '11111111-1111-4111-8111-111111111111';

    it('accepts what the client actually emits', () => {
        for (const status of REALTIME_HEALTH_STATUSES) {
            expect(parseRealtimeHealthReport({ channel: 'org', status, organizationId: ORG }))
                .toEqual({ channel: 'org', status, organizationId: ORG });
        }
        expect(parseRealtimeHealthReport({ channel: 'board', status: 'DEGRADED' }))
            .toEqual({ channel: 'board', status: 'DEGRADED', organizationId: undefined });
    });

    it('refuses an invented status instead of coercing it into the dedupe key', () => {
        // The defect: `String(body.status).slice(0, 32)` let an unauthenticated caller
        // mint unbounded distinct dedupe keys from one IP, and choose the text of a
        // production log line.
        expect(parseRealtimeHealthReport({ channel: 'org', status: 'A'.repeat(32) })).toBeNull();
        expect(parseRealtimeHealthReport({ channel: 'org', status: 'CHANNEL_ERROR' })).toBeNull();
        expect(parseRealtimeHealthReport({ channel: 'org', status: '' })).toBeNull();
        expect(parseRealtimeHealthReport({ channel: 'org' })).toBeNull();
    });

    it('refuses an unknown channel kind', () => {
        expect(parseRealtimeHealthReport({ channel: 'admin', status: 'DEGRADED' })).toBeNull();
        expect(parseRealtimeHealthReport({ status: 'DEGRADED' })).toBeNull();
    });

    it('drops a non-UUID organizationId rather than logging it', () => {
        const r = parseRealtimeHealthReport({ channel: 'org', status: 'DEGRADED', organizationId: 'not-a-uuid\n INJECTED' });
        expect(r).not.toBeNull();
        expect(r!.organizationId).toBeUndefined();
    });

    it('refuses a non-object body', () => {
        for (const v of [null, undefined, 'x', 7, []]) expect(parseRealtimeHealthReport(v)).toBeNull();
    });

    it('the key space is now 6 per IP, which is what makes IP the only wide axis', () => {
        // The comment beside the dedupe map claimed this while the status was 32
        // arbitrary characters. Now it is true, and this is what says so.
        expect(REALTIME_HEALTH_STATUSES.length * 2).toBe(6);
    });
});

describe('the secret-key failsafe is shared, not forked', () => {
    it('drops secret-named string values', () => {
        const o: Record<string, any> = {
            smtp_password: 'hunter2', apiKey: 'k', webhookUrl: 'https://x',
            clientSecret: 's', access_token: 't', vapidPrivateKey: 'p',
            name: 'Acme', channelId: '123',
        };
        scrubSecretishKeys(o);
        expect(Object.keys(o).sort()).toEqual(['channelId', 'name']);
    });

    it('recurses into nested plain objects', () => {
        const o: any = { integrations: { smtp: { password: 'x', host: 'mail.example.com' } } };
        scrubSecretishKeys(o);
        expect(o.integrations.smtp).toEqual({ host: 'mail.example.com' });
    });

    it('never touches arrays or non-string values', () => {
        // Restricted to strings so it can never reach into the big row collections
        // (users, operations, …) that share this object on the read path.
        const o: any = { users: [{ password: 'kept-because-array' }], secretCount: 3 };
        scrubSecretishKeys(o);
        expect(o.users[0].password).toBe('kept-because-array');
        expect(o.secretCount).toBe(3);
    });

    it('drops a Supabase address or key by its name: the browser holds neither (the keyless browser)', () => {
        const o: any = { nest: {} };
        const names = ['supabaseUrl', 'supabase_url', 'SUPABASE_URL', 'supabaseAnonKey', 'supabase_anon_key', 'SUPABASE_ANON_KEY', 'anonKey', 'anon_key', 'publishable', 'publishableKey', 'service_role', 'serviceRoleKey',
            'publicAnonKey', 'supabasePublicAnonKey', 'publicanon_key', 'PUBLICANONKEY'];
        for (const k of names) { o[k] = 'eyJ...'; o.nest[k] = 'eyJ...'; }
        scrubSecretishKeys(o);
        expect(o).toEqual({ nest: {} });
        for (const k of names) expect(SECRET_KEY_NAME_RE.test(k), k).toBe(true);
    });

    it('drops the key an export is sealed with, by its name', () => {
        const o: any = { nest: {}, sealedAt: 'kept' };
        const names = ['EXPORT_SEAL_PRIVATE_KEY', 'exportSealPrivateKey', 'exportSealKey', 'export_seal_key', 'sealKey', 'seal-key'];
        for (const k of names) { o[k] = 'MC4CAQAw'; o.nest[k] = 'MC4CAQAw'; }
        scrubSecretishKeys(o);
        expect(o).toEqual({ nest: {}, sealedAt: 'kept' });
    });

    it('drops a string that IS a Supabase key, whatever it is stored under; inside an array it is blanked, so a row keeps its shape', () => {
        const o: any = {
            note: 'sb_publishable_abcdefghijklmnopqrstuvwxyz0123', deep: { link: ' sb_secret_abcdefghijklmnopqrstuvwxyz0123', title: 'About sb_secret_ keys' },
            tools: [{ name: 'Tool', url: 'sb_secret_abcdefghijklmnopqrstuvwxyz0123' }, 'sb_publishable_xxxxxxxxxxxxxxxxxxxxxxxx', 'kept', { in: [{ v: 'SB_SECRET_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123' }] }],
        };
        scrubSecretishKeys(o);
        expect(o).toEqual({
            deep: { title: 'About sb_secret_ keys' },
            tools: [{ name: 'Tool', url: '' }, '', 'kept', { in: [{ v: '' }] }],
        });
    });

    it('is depth-bounded, so a pathological blob cannot hang the walk', () => {
        let o: any = { password: 'deep' };
        for (let i = 0; i < 50; i++) o = { nest: o };
        expect(() => scrubSecretishKeys(o)).not.toThrow();
    });
});
