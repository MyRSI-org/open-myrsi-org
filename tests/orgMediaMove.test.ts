// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { moveAcademyQmMedia, movableKey } from '../lib/orgMediaMove';

const moveMedia = (o: { client: unknown; origin: string; apply: boolean }) => moveAcademyQmMedia(o as Parameters<typeof moveAcademyQmMedia>[0]);

// =============================================================================
// The picture move, lib/orgMediaMove.ts (phase one of the weekly media clean-up), over an in-memory client (rows and two buckets).
//   - a row moves only when its address is this project's public address of the row's OWN org and the column's OWN folder;
//   - a row is rewritten only after its copy is CHECKED in org-media (a copy that did not land leaves the row as it was);
//   - nothing is ever deleted, and a dry run copies and writes nothing.
// Mutants: drop the check after the copy, or the row's-own-org test in movableKey, and a test here goes red.
// =============================================================================


type Row = Record<string, unknown>;
const ORIGIN = 'https://proj.supabase.co';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const pub = (key: string, origin = ORIGIN) => `${origin}/storage/v1/object/public/org-public-media/${key}`;
const k = (org: string, folder: string, n: number) => `org/${org}/${folder}/aaaaaaaa-0000-4000-8000-00000000000${n}.webp`;

let tables: Record<string, Row[]>;
let buckets: Record<string, Set<string>>;
let copyLands: boolean;
let deletes: number;

function client() {
    const query = (table: string) => {
        const filters: Array<(r: Row) => boolean> = [];
        let patch: Row | null = null;
        let lim = Infinity;
        const run = () => {
            const rows = tables[table].filter((r) => filters.every((f) => f(r)));
            if (patch) { for (const r of rows) Object.assign(r, patch); return { data: rows.map((r) => ({ id: r.id })), error: null }; }
            return { data: rows.sort((x, y) => String(x.id).localeCompare(String(y.id))).slice(0, lim).map((r) => ({ ...r })), error: null };
        };
        const b = {
            select: () => b,
            like: (c: string, p: string) => { const s = p.replace(/^%|%$/g, ''); filters.push((r) => typeof r[c] === 'string' && (r[c] as string).includes(s)); return b; },
            eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
            gt: (c: string, v: unknown) => { filters.push((r) => String(r[c]) > String(v)); return b; },
            order: () => b,
            limit: (n: number) => { lim = n; return b; },
            update: (p: Row) => { patch = p; return b; },
            delete: () => { deletes += 1; return b; },
            then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
        };
        return b;
    };
    return {
        from: query,
        storage: {
            from: (bucket: string) => ({
                exists: async (key: string) => ({ data: buckets[bucket].has(key), error: null }),
                copy: async (from: string, to: string, o: { destinationBucket: string }) => {
                    if (!buckets[bucket].has(from)) return { data: null, error: { message: 'not found' } };
                    if (copyLands) buckets[o.destinationBucket].add(to);
                    return { data: { path: to }, error: null };
                },
                remove: async () => { deletes += 1; return { data: [], error: null }; },
            }),
        },
    };
}

beforeEach(() => {
    copyLands = true;
    deletes = 0;
    tables = {
        academy_courses: [
            { id: 'c1', organization_id: A, image_url: pub(k(A, 'academy', 1)) },
            { id: 'c2', organization_id: A, image_url: pub(k(B, 'academy', 2)) },          // another org's picture: never ours to move
            { id: 'c3', organization_id: A, image_url: pub(k(A, 'wiki', 3)) },             // another folder
            { id: 'c4', organization_id: A, image_url: pub(k(A, 'academy', 4), 'https://other.supabase.co') },
            { id: 'c5', organization_id: B, image_url: k(B, 'academy', 5) },               // already a key
        ],
        quartermaster_catalog: [
            { id: 1, organization_id: B, thumbnail_url: pub(k(B, 'quartermaster', 6)) },
            { id: 2, organization_id: B, thumbnail_url: pub(k(B, 'academy', 7)) },         // the other column's folder
        ],
    };
    buckets = {
        'org-public-media': new Set([k(A, 'academy', 1), k(B, 'academy', 2), k(A, 'wiki', 3), k(A, 'academy', 4), k(B, 'quartermaster', 6), k(B, 'academy', 7)]),
        'org-media': new Set([k(B, 'academy', 5)]),
    };
});

const url = (table: string, id: unknown, col: string) => tables[table].find((r) => r.id === id)![col];

describe('the media move', () => {
    it("moves only the row's own org and the column's own folder: copied, checked, rewritten to the key; the rest left; nothing deleted", async () => {
        const before = JSON.stringify(tables);
        const r = await moveMedia({ client: client(), origin: ORIGIN, apply: true });
        expect(r.moved).toBe(2);
        expect(r.left).toBe(0);
        expect(r.notOurs).toBe(4);
        expect(url('academy_courses', 'c1', 'image_url')).toBe(k(A, 'academy', 1));
        expect(url('quartermaster_catalog', 1, 'thumbnail_url')).toBe(k(B, 'quartermaster', 6));
        for (const id of ['c2', 'c3', 'c4', 'c5']) expect(url('academy_courses', id, 'image_url')).toBe((JSON.parse(before).academy_courses as Row[]).find((x) => x.id === id)!.image_url);
        expect(url('quartermaster_catalog', 2, 'thumbnail_url')).toBe(pub(k(B, 'academy', 7)));
        expect([...buckets['org-media']].sort()).toEqual([k(A, 'academy', 1), k(B, 'academy', 5), k(B, 'quartermaster', 6)].sort());
        expect(buckets['org-public-media'].size).toBe(6);
        expect(deletes).toBe(0);
    });

    it('a copy that is not there after copying leaves its row pointing at the original, counted', async () => {
        copyLands = false;
        const r = await moveMedia({ client: client(), origin: ORIGIN, apply: true });
        expect(r.moved).toBe(0);
        expect(r.left).toBe(2);
        expect(url('academy_courses', 'c1', 'image_url')).toBe(pub(k(A, 'academy', 1)));
        expect(url('quartermaster_catalog', 1, 'thumbnail_url')).toBe(pub(k(B, 'quartermaster', 6)));

    });

    it('a dry run copies nothing and writes nothing; a re-run after a move finds nothing to move', async () => {
        const before = JSON.stringify(tables);
        const dry = await moveMedia({ client: client(), origin: ORIGIN, apply: false });
        expect(dry.wouldMove).toBe(2);
        expect(JSON.stringify(tables)).toBe(before);
        expect(buckets['org-media'].size).toBe(1);
        await moveMedia({ client: client(), origin: ORIGIN, apply: true });
        const again = await moveMedia({ client: client(), origin: ORIGIN, apply: true });
        expect(again.moved).toBe(0);
        expect(again.left).toBe(0);
    });

    it('a picture in neither bucket is counted missing, never moved, and its row stays', async () => {
        buckets['org-public-media'].delete(k(A, 'academy', 1));
        const dry = await moveMedia({ client: client(), origin: ORIGIN, apply: false });
        expect(dry.missing).toBe(1);
        expect(dry.wouldMove).toBe(1);
        const r = await moveMedia({ client: client(), origin: ORIGIN, apply: true });
        expect(r.missing).toBe(1);
        expect(r.moved).toBe(1);
        expect(url('academy_courses', 'c1', 'image_url')).toBe(pub(k(A, 'academy', 1)));
    });

    it('compare-and-set: a row edited between the read and the write is left as its editor made it', async () => {
        const c = client();
        const racing = { ...c, storage: { from: (b: string) => { const o = c.storage.from(b); return { ...o, copy: async (...a: Parameters<typeof o.copy>) => { const rr = await o.copy(...a); tables.academy_courses[0].image_url = 'https://elsewhere.example/new.png'; return rr; } }; } } };
        const r = await moveMedia({ client: racing, origin: ORIGIN, apply: true });
        expect(r.left).toBe(1);
        expect(url('academy_courses', 'c1', 'image_url')).toBe('https://elsewhere.example/new.png');
    });

    it('A failed row read throws, never a confident zero', async () => {
        const c = client();
        const failing = { ...c, from: () => { const b: Record<string, unknown> = {}; for (const m of ['select', 'like', 'eq', 'gt', 'order', 'limit']) b[m] = () => b; b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'boom' } }).then(res); return b; } };
        await expect(moveMedia({ client: failing, origin: ORIGIN, apply: true })).rejects.toThrow();
    });

    it('pages past one page of rows (keyset on id)', async () => {
        tables.academy_courses = Array.from({ length: 1203 }, (_, i) => {
            const key = `org/${A}/academy/aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}.webp`;
            buckets['org-public-media'].add(key);
            return { id: `c${String(i).padStart(5, '0')}`, organization_id: A, image_url: pub(key) };
        });
        const r = await moveMedia({ client: client(), origin: ORIGIN, apply: true });
        expect(r.moved).toBe(1203 + 1);
    });

    it('movableKey: one plain name under the row\'s own org and the folder, from this project only', () => {
        const at = { origin: ORIGIN, rowOrg: A, folder: 'academy' };
        expect(movableKey(pub(k(A, 'academy', 1)), at)).toBe(k(A, 'academy', 1));
        for (const bad of [pub(k(B, 'academy', 1)), pub(`org/${A}/academy/x/y.webp`), pub(`org/${A}/academy/..%2fwiki.webp`), pub(k(A, 'academy', 1), 'https://other.supabase.co'), k(A, 'academy', 1), null]) {
            expect(movableKey(bad, at)).toBeNull();
        }
    });
});
