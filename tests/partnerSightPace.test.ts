import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Alliances' sight of a partner, at a search's pace (lib/db/alliances/reads/intelSight.ts readPartnerSight with
// SEQUENCED). The board, the strip, the inbox and the partner record read it at once (unchanged); a search reads it one
// statement at a time. Through the REAL readers against the generic PostgREST evaluator, for readers at four clearances.
//   - the same sight either way: each org's subjects, the withheld set and the blocked sources;
//   - SEQUENCED holds one statement at a time, where the screens' pace holds several (so the option is what changes it).
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown } } }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { cache } from '../lib/cache';
import { readPartnerSight, type NamedOrg, type PartnerSight } from '../lib/db/alliances/reads/intelSight';
import { SEQUENCED, readDoor } from '../lib/db/readPace';
import { orgsWithheldFrom } from '../lib/db/alliances/reads/partners';
import { intelReaderOf } from '../lib/intelReader';
import { baseWorld, fakeOf, VIEWERS, uuid, partnerOf, pairRow, type World } from './fixtures/searchWorld';
import { watchStatements } from './helpers/statementWatch';
import type { User } from '../types';

beforeEach(() => { cache.clear(); });

/** The base partners and four more: subjects at levels 0 to 5, one cleared, one listed by a cleared record beside one above. */
function world(): World {
    const w = baseWorld();
    w.partners.push(
        partnerOf(uuid(1611), 'Osprey Line', 'osprey', pairRow(uuid(1661), uuid(1611)), { id: uuid(1711), level: 3 }),
        partnerOf(uuid(1612), 'Heron Works', 'heron', pairRow(uuid(1662), uuid(1612)), { id: uuid(1712), level: 2 }),
        partnerOf(uuid(1613), 'Tern Group', 'tern', pairRow(uuid(1663), uuid(1613)), { id: uuid(1713), level: 4 }),
        partnerOf(uuid(1614), 'Gull Freight', 'gull', pairRow(uuid(1664), uuid(1614)), { id: uuid(1714), level: 1 }),
    );
    return w;
}

const named = (w: World): NamedOrg[] => w.partners.map((p) => ({ orgId: p.id, name: p.name, code: p.slug.toUpperCase() }));

const at = (level: number): User => ({ ...VIEWERS.officer, clearanceLevel: { id: level, level, name: `L${level}`, description: '' } } as User);
const READERS: Record<string, User> = { member: VIEWERS.member, officer: VIEWERS.officer, level1: at(1), level5: at(5) };

/** A sight as plain data, every collection sorted, so two reads compare by value. */
const plain = (s: PartnerSight) => ({
    subjectsOf: [...s.subjectsOf].map(([k, v]) => [k, [...v].sort()]).sort(),
    withheld: [...s.withheld].sort(),
    blocked: s.blocked,
});

async function sightOf(reader: User, sequenced: boolean) {
    const w = world();
    const fake = fakeOf(w);
    const watch = watchStatements(fake.client);
    h.fake = fake;
    const sight = await readPartnerSight('00000000-0000-4000-8000-0000000000a1', intelReaderOf(reader), named(w), sequenced ? SEQUENCED : undefined);
    return { sight: plain(sight), most: watch.most() };
}

describe("the partner sight at a search's pace", () => {
    for (const [name, reader] of Object.entries(READERS)) {
        it(`${name}: the same subjects, the same withheld partners and blocked sources, one statement at a time`, async () => {
            const screens = await sightOf(reader, false);
            const search = await sightOf(reader, true);
            expect(search.sight).toEqual(screens.sight);
            expect(search.most).toBe(1);
        });
    }

    it('the readers really differ (the parity is over different answers), and the screens hold several statements at once', async () => {
        const member = await sightOf(READERS.member, false);
        const level5 = await sightOf(READERS.level5, false);
        expect(member.sight.withheld).toEqual([uuid(1602), uuid(1611), uuid(1612), uuid(1613), uuid(1614)].sort());
        expect(level5.sight.withheld).toEqual([]);
        expect((await sightOf(READERS.officer, false)).sight.withheld).toEqual([uuid(1602), uuid(1613)].sort());
        expect(member.most).toBeGreaterThan(1);
    });
});

// The operations list asks who is withheld (orgsWithheldFrom) inside ONE place of its door (lib/db/ops.ts
// LIST_READS_MOST). That place reads the sight one statement at a time, so the door's count holds; the answer is the same.
describe("the partner sight inside one place of a list's door", () => {
    for (const name of ['member', 'officer', 'level5'] as const) {
        it(`${name}: one place holds one statement at a time, and the withheld set is the one read without a door`, async () => {
            const w = world();
            const ids = w.partners.map((p) => p.id);
            const reader = READERS[name];
            h.fake = fakeOf(w);
            const free = await orgsWithheldFrom('00000000-0000-4000-8000-0000000000a1', reader, ids);
            const fake = fakeOf(w);
            const watch = watchStatements(fake.client);
            h.fake = fake;
            const doored = await orgsWithheldFrom('00000000-0000-4000-8000-0000000000a1', reader, ids, readDoor(1));
            expect([...doored].sort()).toEqual([...free].sort());
            expect(watch.most()).toBe(1);
            // The member's sight reads several unlisted subjects (the case the door's count missed).
            if (name === 'member') expect(doored.size).toBeGreaterThan(1);
        });
    }
});
