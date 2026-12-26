// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An alliance's feed delete after a fault
// =============================================================================
// A used alliance's feed is held by its imported intel (intel_reports.source_feed_id has no ON DELETE), so its delete is
// refused (23503) and the feed is stripped instead. withdrawAllianceCredentials cleared the pair's four references EARLY on
// that refusal, so a fault after it left a pair that no longer named a feed still standing: pressed again, the plain delete
// retired it and answered success, with both agreements live and the partner never told. Now the references are cleared
// LAST, so a retry always finds the pair; and the words say what is left: "try again" only while the feed still stands,
// otherwise the alliance's Withdraw, which completes the whole teardown.

type Verb = 'delete' | 'update' | 'select';
type Fault = { table: string; verb: Verb; match: (id: unknown, arg: unknown) => boolean; code: string; times: number };
const G = globalThis as unknown as { __feedFaults: Fault[] };
G.__feedFaults = [];

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/allianceWorld');
    const base = w.supabaseServerMock();
    type B = Record<string, (...a: unknown[]) => unknown>;
    const realFrom = (t: string) => (w.world.store.client as unknown as { from: (t: string) => B }).from(t);
    // A builder that records its calls and, when awaited, either answers an injected fault or replays them on the real store.
    const recorder = (t: string, verb: Verb, arg: unknown) => {
        const calls: Array<[string, unknown[]]> = [];
        const proxy: unknown = new Proxy({}, {
            get(_o, p) {
                if (p === 'then') {
                    return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
                        const id = calls.find(([m, a]) => m === 'eq' && a[0] === 'id')?.[1][1];
                        const f = G.__feedFaults.find((x) => x.table === t && x.verb === verb && x.times !== 0 && x.match(id, arg));
                        if (f) {
                            if (f.times > 0) f.times -= 1;
                            return Promise.resolve({ data: null, error: { code: f.code, message: 'injected fault' }, count: null }).then(res, rej);
                        }
                        let b = (realFrom(t)[verb] as (x?: unknown) => B)(arg);
                        for (const [m, a] of calls) b = (b[m] as (...x: unknown[]) => B)(...a);
                        return (b as unknown as Promise<unknown>).then(res, rej);
                    };
                }
                return (...a: unknown[]) => { calls.push([String(p), a]); return proxy; };
            },
        });
        return proxy;
    };
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => {
                const real = realFrom(t);
                if (t !== 'trusted_intel_feeds') return real;
                return new Proxy(real, {
                    get(o, p) {
                        if (p === 'delete') return () => recorder(t, 'delete', undefined);
                        if (p === 'update') return (patch: unknown) => recorder(t, 'update', patch);
                        if (p === 'select') return (cols: unknown) => recorder(t, 'select', cols);
                        const v = (o as Record<string | symbol, unknown>)[p];
                        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(o) : v;
                    },
                });
            },
        },
    };
});
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
        liveMembersOnRoles: w.membersOnRoles,
    };
});
vi.mock('../lib/crypto.js', () => ({
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
    SENSITIVE_FIELDS: {},
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const fw = await import('./fixtures/allianceFeedWorld');
const alliances = await import('../lib/db/alliances');
const { signSharing, withdrawSharing } = await import('../lib/db/alliances/sharing');
const { deleteOrRetireFeed, FEED_DELETED_SHARING_OPEN_WORDS, FEED_SHARING_OPEN_WORDS } = await import('../lib/db/intelSources');

const table = (t: string) => world.store.tables[t] ?? [];
const keyRow = (id: string) => table('api_keys').find((k) => k.id === id)!;
const feedRow = (id: string) => table('trusted_intel_feeds').find((f) => f.id === id);
const states = () => table('alliance_sharing').map((r) => `${r.organization_id === ORG_A ? 'A' : 'B'}:${String(r.state)}`).sort();
const toldWithdrawn = () => world.notifies.filter((n) => n.type === 'alliance_sharing_withdrawn');
const CRED_COLS = ['org_a_api_key_id', 'org_b_api_key_id', 'org_a_feed_id', 'org_b_feed_id'] as const;
const credsOf = (row: Record<string, unknown>) => Object.fromEntries(CRED_COLS.map((c) => [c, row[c] ?? null]));
const NONE = Object.fromEntries(CRED_COLS.map((c) => [c, null]));
const fail = (verb: Verb, feedId: string, code: string, times: number, also?: (arg: unknown) => boolean): void => {
    G.__feedFaults.push({ table: 'trusted_intel_feeds', verb, match: (id, arg) => id === feedId && (also ? also(arg) : true), code, times });
};
const isRetire = (arg: unknown) => (arg as { api_key?: string } | undefined)?.api_key === '';

/** The withdrawal done whole: both agreements withdrawn, a line on both timelines, the partner told, nothing left on the pair. */
function expectWithdrawnWhole(feedB: string, e0: number): void {
    expect(states()).toEqual(['A:withdrawn', 'B:withdrawn']);
    expect(table('diplomatic_events').slice(e0).map((l) => String(l.organization_id)).sort()).toEqual([ORG_A, ORG_B].sort());
    expect(toldWithdrawn().some((n) => n.organizationId === ORG_B)).toBe(true);
    expect(credsOf(fw.pairRow())).toEqual(NONE);
    // The partner's feed (it held our key) is gone or stripped: never left live-looking on their list.
    expect(feedRow(feedB)?.api_key ?? '').toBe('');
}

beforeEach(async () => {
    G.__feedFaults = [];
    resetAllianceWorld();
    fw.seedFeedIntel();
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
    await alliances.respondToAllianceRequest(fw.pairRow().id as string, ORG_B, 'alliance', U.bSigner);
    await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
    await signSharing(ORG_B, ORG_A, undefined, U.bSigner);
});

describe('an alliance feed delete after a fault: the retry finds the pair, the words name what is left', () => {
    // Mutant: clear the references on the 23503 again (before the strip) and the second press takes the plain delete:
    // both agreements stay live, no line, the partner untold, their feed still keyed.
    it('our used feed\'s retire fails once: "try again" while it stands, and pressed again the sharing ends both ways', async () => {
        const p0 = { ...fw.pairRow() };
        const feedA = p0.org_a_feed_id as string;
        const feedB = p0.org_b_feed_id as string;
        fail('delete', feedA, '23503', -1);
        fail('update', feedA, 'XX000', 1, isRetire);
        const e0 = table('diplomatic_events').length;
        world.notifies.length = 0;

        const first = await deleteOrRetireFeed(ORG_A, feedA, U.aSigner).then(() => null, (e: Error) => e.message);
        expect(first).toBe('The feed was not deleted. Try again.');
        // Both keys revoked (the security boundary, first); the pair still names everything; nothing else moved.
        expect(credsOf(fw.pairRow())).toEqual(credsOf(p0));
        for (const k of [p0.org_a_api_key_id, p0.org_b_api_key_id] as string[]) expect(keyRow(k).revoked_at).toEqual(expect.any(String));
        expect(feedRow(feedA)?.api_key).not.toBe('');
        expect(states()).toEqual(['A:live', 'B:live']);
        expect(table('diplomatic_events').length).toBe(e0);

        await expect(deleteOrRetireFeed(ORG_A, feedA, U.aSigner)).resolves.toBeUndefined();
        expect(feedRow(feedA)?.api_key).toBe('');
        expectWithdrawnWhole(feedB, e0);
        // Signing again issues a fresh pair (no reference was left behind to block it).
        expect(await signSharing(ORG_A, ORG_B, undefined, U.aSigner)).toMatchObject({ state: 'live', changed: true });
        expect(Object.values(credsOf(fw.pairRow())).every((v) => typeof v === 'string')).toBe(true);
    });

    // Mutant: answer "try again" for every fault and the feed already off the list is promised a retry nobody can press;
    // clear the references early and the alliance's Withdraw never reaches the partner's still-keyed feed.
    it('the partner\'s feed fails after ours went: said in words, and the alliance\'s Withdraw completes it', async () => {
        const p0 = { ...fw.pairRow() };
        const feedA = p0.org_a_feed_id as string;
        const feedB = p0.org_b_feed_id as string;
        fail('delete', feedA, '23503', -1);
        fail('delete', feedB, 'XX000', 1);
        const e0 = table('diplomatic_events').length;
        world.notifies.length = 0;
        world.broadcasts.length = 0;

        const first = await deleteOrRetireFeed(ORG_A, feedA, U.aSigner).then(() => null, (e: Error) => e.message);
        expect(first).toBe(FEED_DELETED_SHARING_OPEN_WORDS);
        // Ours is off the Feeds list (stripped); the pair still names what is left, the agreements still open (Withdraw offered).
        expect(feedRow(feedA)?.api_key).toBe('');
        expect(credsOf(fw.pairRow())).toEqual(credsOf(p0));
        expect(states()).toEqual(['A:live', 'B:live']);
        expect(world.broadcasts.filter((b) => b.event === 'alliance_update').map((b) => b.org).sort()).toEqual([ORG_A, ORG_B].sort());

        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        expectWithdrawnWhole(feedB, e0);
    });

    it('whether our feed still stands could not be read: the words true either way', async () => {
        const feedA = fw.pairRow().org_a_feed_id as string;
        fail('delete', feedA, '23503', -1);
        fail('update', feedA, 'XX000', 1, isRetire);
        fail('select', feedA, 'XX000', 1);
        const first = await deleteOrRetireFeed(ORG_A, feedA, U.aSigner).then(() => null, (e: Error) => e.message);
        expect(first).toBe(FEED_SHARING_OPEN_WORDS);
        expect(states()).toEqual(['A:live', 'B:live']);
    });

    it('a used alliance\'s dissolve-style withdrawal with no fault: both feeds stripped or gone, the references cleared last', async () => {
        const p0 = { ...fw.pairRow() };
        const feedA = p0.org_a_feed_id as string;
        fail('delete', feedA, '23503', -1);
        await alliances.withdrawAllianceCredentials({ ...fw.pairRow() } as never, ORG_A, U.aSigner);
        expect(credsOf(fw.pairRow())).toEqual(NONE);
        expect(feedRow(feedA)).toMatchObject({ api_key: '' });
        expect(feedRow(p0.org_b_feed_id as string)).toBeUndefined();
    });
});
