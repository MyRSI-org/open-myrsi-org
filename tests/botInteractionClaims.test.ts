import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// 065: the bot door's stored claim, lib/commsBot/claims.ts, on a store that keeps bot_interaction_claims as the database does (the
// id the key, an insert that does nothing on a conflict). The first claim of an id is the one run; a second, from this process or a
// fresh one (a restart), is the replay; a claim that fails or is late is 'failed', which the door refuses; the org's claims past 10
// minutes are cleared after a first claim, its own and nobody else's. The door's use of it is tests/discordInteractionRoute.test.ts
// ("the replay guard").
// =============================================================================

type Claim = { interaction_id: string; organization_id: string; claimed_at: string };
const h = vi.hoisted(() => ({
    rows: [] as Array<{ interaction_id: string; organization_id: string; claimed_at: string }>,
    upserts: [] as unknown[],
    deletes: [] as Array<Array<[string, string, unknown]>>,
    insertError: null as null | { code: string },
    insertThrows: false,
    insertHangs: false,
    deleteError: null as null | { code: string },
    logged: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }>,
}));

vi.mock('../lib/db/common', () => ({
    supabase: {
        from: (table: string) => {
            if (table !== 'bot_interaction_claims') throw new Error(`unexpected table ${table}`);
            return {
                upsert: (row: Claim, options: unknown) => {
                    h.upserts.push({ row, options });
                    return {
                        select: () => ({
                            then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
                                if (h.insertHangs) return new Promise(() => undefined);
                                if (h.insertThrows) return Promise.reject(new Error('socket hang up')).then(ok, bad);
                                if (h.insertError) return Promise.resolve({ data: null, error: h.insertError }).then(ok, bad);
                                if (h.rows.some((r) => r.interaction_id === row.interaction_id)) return Promise.resolve({ data: [], error: null }).then(ok, bad);
                                h.rows.push({ ...row });
                                return Promise.resolve({ data: [{ interaction_id: row.interaction_id }], error: null }).then(ok, bad);
                            },
                        }),
                    };
                },
                delete: () => {
                    const filters: Array<[string, string, unknown]> = [];
                    const b = {
                        eq: (c: string, v: unknown) => { filters.push(['eq', c, v]); return b; },
                        lt: (c: string, v: unknown) => { filters.push(['lt', c, v]); return b; },
                        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
                            h.deletes.push(filters);
                            if (h.deleteError) return Promise.resolve({ error: h.deleteError }).then(ok, bad);
                            const keep = (r: Claim) => !filters.every(([op, c, v]) => (op === 'eq' ? r[c as keyof Claim] === v : String(r[c as keyof Claim]) < String(v)));
                            h.rows = h.rows.filter(keep);
                            return Promise.resolve({ error: null }).then(ok, bad);
                        },
                    };
                    return b;
                },
            };
        },
    },
}));
vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => { h.logged.push({ level, msg, fields }); };
    const recorder = (): import('../lib/log').Logger => ({ debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: recorder });
    return { ...actual, log: recorder() };
});

const { claimInteraction, _resetInteractionClaims, CLAIM_KEPT_MS, CLAIM_BOUND_MS } = await import('../lib/commsBot/claims');

const ORG = '06500000-0000-4000-8000-000000000001';
const ORG2 = '06500000-0000-4000-8000-000000000002';
const T0 = Date.parse('2026-11-28T12:00:00.000Z');
const ID = '400000000000000001';
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    _resetInteractionClaims();
    h.rows = [];
    h.upserts = [];
    h.deletes = [];
    h.insertError = null;
    h.insertThrows = false;
    h.insertHangs = false;
    h.deleteError = null;
    h.logged = [];
});
afterEach(() => { vi.useRealTimers(); });

describe('one claim per interaction id', () => {
    it('the first claim writes one row with its org and when; a second is the replay and writes nothing', async () => {
        expect(await claimInteraction(ORG, ID, T0)).toBe('first');
        expect(h.rows).toEqual([{ interaction_id: ID, organization_id: ORG, claimed_at: new Date(T0).toISOString() }]);
        expect(await claimInteraction(ORG, ID, T0 + 1000)).toBe('replay');
        expect(h.rows).toHaveLength(1);
    });

    it('one insert that does nothing on a conflict, keyed on the id', async () => {
        await claimInteraction(ORG, ID, T0);
        expect(h.upserts).toEqual([{ row: { interaction_id: ID, organization_id: ORG, claimed_at: new Date(T0).toISOString() }, options: { onConflict: 'interaction_id', ignoreDuplicates: true } }]);
    });

    it('a restart (this process\'s memory gone) inside the window: the stored claim still answers replay', async () => {
        expect(await claimInteraction(ORG, ID, T0)).toBe('first');
        _resetInteractionClaims();
        expect(await claimInteraction(ORG, ID, T0 + 4 * 60_000)).toBe('replay');
    });

    it('refuses to run without an org', async () => {
        await expect(claimInteraction('', ID, T0)).rejects.toThrow('claimInteraction: organizationId is required');
    });
});

describe('a claim that cannot be written fails closed, its code alone logged', () => {
    it('an error from the database is failed', async () => {
        h.insertError = { code: '42P01' };
        expect(await claimInteraction(ORG, ID, T0)).toBe('failed');
        expect(h.logged).toEqual([{ level: 'warn', msg: 'a bot interaction could not be claimed: refused', fields: { organizationId: ORG, code: '42P01' } }]);
    });

    it('a throw is failed', async () => {
        h.insertThrows = true;
        expect(await claimInteraction(ORG, ID, T0)).toBe('failed');
        expect(h.logged).toEqual([{ level: 'warn', msg: 'a bot interaction could not be claimed: refused', fields: { organizationId: ORG, code: 'threw' } }]);
    });

    it('a claim with no answer is failed at the bound, never waited on past Discord\'s 3 s', async () => {
        vi.useFakeTimers();
        h.insertHangs = true;
        const answer = claimInteraction(ORG, ID, T0);
        await vi.advanceTimersByTimeAsync(CLAIM_BOUND_MS);
        expect(await answer).toBe('failed');
        expect(CLAIM_BOUND_MS).toBeLessThanOrEqual(1500);
        expect(h.logged.at(-1)?.fields).toEqual({ organizationId: ORG, code: 'timeout' });
    });

    it('nothing logged holds the interaction id', async () => {
        h.insertError = { code: '08006' };
        await claimInteraction(ORG, ID, T0);
        expect(JSON.stringify(h.logged)).not.toContain(ID);
    });
});

describe('the org\'s old claims are cleared after a first claim', () => {
    const seed = (id: string, org: string, agoMs: number) => h.rows.push({ interaction_id: id, organization_id: org, claimed_at: new Date(T0 - agoMs).toISOString() });

    it('its own claims past 10 minutes go; a younger one and another org\'s stay', async () => {
        seed('400000000000000010', ORG, CLAIM_KEPT_MS + 1000);
        seed('400000000000000011', ORG, CLAIM_KEPT_MS - 1000);
        seed('400000000000000012', ORG2, CLAIM_KEPT_MS + 60_000);
        expect(await claimInteraction(ORG, ID, T0)).toBe('first');
        await settle();
        expect(h.deletes).toEqual([[['eq', 'organization_id', ORG], ['lt', 'claimed_at', new Date(T0 - CLAIM_KEPT_MS).toISOString()]]]);
        expect(h.rows.map((r) => r.interaction_id).sort()).toEqual([ID, '400000000000000011', '400000000000000012']);
        expect(CLAIM_KEPT_MS).toBeGreaterThan(5 * 60_000);
    });

    it('a replay and a failed claim clear nothing; a first claim clears at most once a minute per org', async () => {
        await claimInteraction(ORG, ID, T0);
        await claimInteraction(ORG, ID, T0 + 1000);
        h.insertError = { code: '08006' };
        await claimInteraction(ORG, '400000000000000002', T0 + 2000);
        h.insertError = null;
        await claimInteraction(ORG, '400000000000000003', T0 + 30_000);
        await settle();
        expect(h.deletes).toHaveLength(1);
        await claimInteraction(ORG2, '400000000000000004', T0 + 30_000);
        await claimInteraction(ORG, '400000000000000005', T0 + 61_000);
        await settle();
        expect(h.deletes.map((d) => d[0][2])).toEqual([ORG, ORG2, ORG]);
    });

    it('a clear that fails is quiet: the claim stands, its code alone logged', async () => {
        h.deleteError = { code: '57014' };
        expect(await claimInteraction(ORG, ID, T0)).toBe('first');
        await settle();
        expect(h.logged).toEqual([{ level: 'warn', msg: 'old bot interaction claims could not be cleared', fields: { organizationId: ORG, code: '57014' } }]);
    });
});
