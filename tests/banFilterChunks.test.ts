import { describe, it, expect, vi, beforeEach } from 'vitest';

// filterActivelyBanned — "which of these members are banned right now". The ban guards (the peer
// rule, the last-lifter backstop, the roles editor's holder count) hand it every holder of a
// permission — up to 2,000 ids — and the read is limited to MAX_LIST (200) rows. One read of the
// whole list could come back cut at 200 and report a banned member as not banned, so a guard
// would count them as able to lift a ban (fail OPEN). It reads in chunks of MAX_LIST ids: a
// member has at most one un-lifted ban, so a chunk can never exceed its own limit.

const h = vi.hoisted(() => ({
    bans: [] as Array<{ organization_id: string; user_id: number; lifted_at: string | null; expires_at: string | null }>,
    reads: [] as number[],
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const from = () => {
        const q = { org: '', ids: [] as number[], liftedNull: false, limit: Infinity };
        const b: Record<string, unknown> = {
            select: () => b,
            eq: (c: string, v: string) => { if (c === 'organization_id') q.org = v; return b; },
            in: (_c: string, v: number[]) => { q.ids = v; return b; },
            is: (c: string, v: null) => { if (c === 'lifted_at' && v === null) q.liftedNull = true; return b; },
            limit: (n: number) => { q.limit = n; return b; },
            then: (ok: (v: unknown) => unknown) => {
                h.reads.push(q.ids.length);
                const rows = h.bans
                    .filter((r) => r.organization_id === q.org && q.ids.includes(r.user_id) && (!q.liftedNull || r.lifted_at === null))
                    .slice(0, q.limit)
                    .map((r) => ({ user_id: r.user_id, expires_at: r.expires_at }));
                return Promise.resolve({ data: rows, error: null }).then(ok);
            },
        };
        return b;
    };
    return { ...actual, supabase: { from } };
});

const { filterActivelyBanned } = await import('../lib/db/bans');

const ORG = 'org-1';

beforeEach(() => {
    h.bans = [];
    h.reads = [];
});

describe('filterActivelyBanned reads every id, however many', () => {
    it('finds banned members past the first 200 rows — 450 holders, 300 of them banned', async () => {
        const ids = Array.from({ length: 450 }, (_, i) => i + 1);
        h.bans = ids.slice(0, 300).map((id) => ({ organization_id: ORG, user_id: id, lifted_at: null, expires_at: null }));
        const banned = await filterActivelyBanned(ORG, ids);
        expect(banned.size).toBe(300);
        expect(banned.has(300)).toBe(true);
        expect(banned.has(301)).toBe(false);
        // chunks of at most 200 ids
        expect(Math.max(...h.reads)).toBeLessThanOrEqual(200);
        expect(h.reads.reduce((a, b) => a + b, 0)).toBe(450);
    });

    it('ignores another org, lifted and expired bans; dedupes and drops bad ids', async () => {
        h.bans = [
            { organization_id: ORG, user_id: 1, lifted_at: null, expires_at: null },
            { organization_id: ORG, user_id: 2, lifted_at: '2026-01-01T00:00:00Z', expires_at: null },
            { organization_id: ORG, user_id: 3, lifted_at: null, expires_at: '2020-01-01T00:00:00Z' },
            { organization_id: 'org-2', user_id: 4, lifted_at: null, expires_at: null },
        ];
        const banned = await filterActivelyBanned(ORG, [1, 1, 2, 3, 4, -5, 0]);
        expect([...banned]).toEqual([1]);
        expect(h.reads).toEqual([4]);
    });
});
