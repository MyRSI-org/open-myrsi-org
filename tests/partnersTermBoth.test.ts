import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The partner set and the hosts' alliances, each in one read
// =============================================================================
// Through the REAL lib/db/alliances/terms.ts over a PostgREST evaluator (logic trees applied):
//   - partnersWithTermBoth answers both directions exactly as partnersWithTerm answers each, our pairs read once, and an org
//     that is not ours, a term not in force, another kind, a pair that is not an Active Alliance is in neither;
//   - alliesLiveAmong answers for every org exactly as allianceLives answers for one, on either side of the stored pair, in
//     at most two reads whatever the number;
//   - both throw on a failed read, whichever it is, and refuse a missing org.
// And readDoor (lib/db/readPace.ts), the bound the lists' reads share.

const h = vi.hoisted(() => ({ fake: null as null | { tables: Record<string, Array<Record<string, unknown>>>; calls: Array<{ table: string }>; supabase: { from(t: string): unknown }; failOn(t: string, n: number): void; logic: boolean; maxRows: number } }));
const fake = () => h.fake as NonNullable<typeof h.fake>;

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => fake().supabase.from(t), rpc: async () => ({ data: null, error: null }) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { alliesLiveAmong, allianceLives, partnersWithTerm, partnersWithTermBoth } from '../lib/db/alliances/terms';
import { readDoor } from '../lib/db/readPace';

const US = '80000000-0000-4000-8000-000000000008';
const org = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000001`;
/** Partners either side of ours in the stored (ordered) pair. */
const BELOW = [1, 2, 3].map(org);
const ABOVE = [0x90000000, 0x90000001, 0x90000002].map(org);
const pairOf = (a: string, b: string, extra: Record<string, unknown> = {}) => {
    const [x, y] = a < b ? [a, b] : [b, a];
    return { id: `c${x.slice(1, 8)}-${y.slice(0, 4)}-4${y.slice(5, 8)}-8000-00000000000c`, org_a_id: x, org_b_id: y, type: 'Alliance', status: 'Active', ...extra };
};
const term = (grantor: string, partner: string, extra: Record<string, unknown> = {}) =>
    ({ id: `${grantor}${partner}`, organization_id: grantor, partner_org_id: partner, alliance_id: pairOf(grantor, partner).id, kind: 'joint_ops', state: 'in_force', ...extra });

beforeEach(() => {
    h.fake = makeFakePostgrest() as unknown as typeof h.fake;
    fake().logic = true;
    fake().tables.org_alliances = [
        ...[...BELOW, ...ABOVE].map((p) => pairOf(US, p)),
        pairOf(BELOW[0], ABOVE[0]), // nothing of ours
    ];
    fake().tables.org_alliances[1].status = 'Dissolved';
    fake().tables.org_alliances[4].type = 'Neutral';
    fake().tables.alliance_terms = [
        term(US, BELOW[0]), term(BELOW[0], US), // both ways
        term(US, BELOW[1]), term(BELOW[1], US), // the pair dissolved
        term(US, BELOW[2]), // we give it, they do not
        term(ABOVE[0], US), // they give it, we do not
        term(US, ABOVE[1]), term(ABOVE[1], US), // not an Alliance
        term(US, ABOVE[2]), term(ABOVE[2], US, { state: 'proposed' }), // theirs not in force
        term(ABOVE[2], US, { id: 'other-kind', kind: 'hull_loans' }),
        term(BELOW[0], ABOVE[0]), // another pair's
    ];
});
const readsOf = (table: string): number => fake().calls.filter((c) => c.table === table).length;

describe('partnersWithTermBoth', () => {
    it('both lists are exactly partnersWithTerm\'s, and who holds it both ways is their common part', async () => {
        const both = await partnersWithTermBoth(US, 'joint_ops');
        expect(both.granted).toEqual(await partnersWithTerm(US, 'joint_ops', 'granted'));
        expect(both.received).toEqual(await partnersWithTerm(US, 'joint_ops', 'received'));
        expect(both).toEqual({ granted: [BELOW[0], BELOW[2], ABOVE[2]].sort(), received: [BELOW[0], ABOVE[0]].sort() });
    });

    it('our pairs are read once (to their empty page) and each direction once', async () => {
        await partnersWithTermBoth(US, 'joint_ops');
        expect([readsOf('org_alliances'), readsOf('alliance_terms')]).toEqual([2, 2]);
    });

    it.each([['org_alliances', 1], ['org_alliances', 2], ['alliance_terms', 1], ['alliance_terms', 2]] as const)('a failed read of %s (%i) throws', async (table, n) => {
        fake().failOn(table, n);
        await expect(partnersWithTermBoth(US, 'joint_ops')).rejects.toThrow('Failed to read');
    });
});

describe('alliesLiveAmong', () => {
    it('answers for each org as allianceLives does for one, on either side of the pair, in two reads', async () => {
        const asked = [...BELOW, ...ABOVE, org(7), US];
        const live = await alliesLiveAmong(US, asked);
        expect(readsOf('org_alliances')).toBe(2);
        for (const p of asked) expect(live.has(p), p).toBe(await allianceLives(US, p));
        expect([...live].sort()).toEqual([BELOW[0], BELOW[2], ABOVE[0], ABOVE[2]].sort());
    });

    it('one org is one read, none is no read, and a repeat is asked about once', async () => {
        expect([...await alliesLiveAmong(US, [BELOW[0], BELOW[0]])]).toEqual([BELOW[0]]);
        expect(readsOf('org_alliances')).toBe(1);
        expect((await alliesLiveAmong(US, [])).size).toBe(0);
        expect((await alliesLiveAmong(US, [US])).size).toBe(0);
        expect(readsOf('org_alliances')).toBe(1);
    });

    it.each([1, 2])('a failed read (%i) throws', async (n) => {
        fake().failOn('org_alliances', n);
        await expect(alliesLiveAmong(US, [BELOW[0], ABOVE[0]])).rejects.toThrow('Failed to read the alliance');
    });
});

describe('readDoor', () => {
    const later = <T>() => { let go!: (v: T) => void; let fail!: (e: unknown) => void; const p = new Promise<T>((r, j) => { go = r; fail = j; }); return { p, go, fail }; };
    const settle = () => new Promise((r) => setImmediate(r));

    it('holds at most its number in flight, starts the rest in order as each answers, and a failure gives its place on', async () => {
        const door = readDoor(2);
        const started: number[] = [];
        const reads = Array.from({ length: 5 }, () => later<number>());
        const all = reads.map((r, i) => door(async () => { started.push(i); return r.p; }));
        all[1].catch(() => undefined);
        await settle();
        expect(started).toEqual([0, 1]);
        reads[1].fail(new Error('down'));
        await settle();
        expect(started).toEqual([0, 1, 2]);
        reads[0].go(0);
        reads[2].go(2);
        await settle();
        expect(started).toEqual([0, 1, 2, 3, 4]);
        reads[3].go(3);
        reads[4].go(4);
        await expect(all[1]).rejects.toThrow('down');
        expect(await Promise.all([all[0], all[2], all[3], all[4]])).toEqual([0, 2, 3, 4]);
        // Every place given back: two start at once again, and no more.
        const again = Array.from({ length: 3 }, () => later<number>());
        started.length = 0;
        const next = again.map((r, i) => door(async () => { started.push(i); return r.p; }));
        await settle();
        expect(started).toEqual([0, 1]);
        again.forEach((r, i) => r.go(i));
        expect(await Promise.all(next)).toEqual([0, 1, 2]);
    });
});
