// A member's draft (wiki_page_drafts.content) is one too, read to an empty page (max-rows trims a page without an error), so a draft's images live while it
// does.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const NOW = 1_700_000_000_000;
const H = 3_600_000;

const h = vi.hoisted(() => {
    const state: any = { rowData: {}, listData: {}, errors: {}, removed: [], maxRows: 1000 };
    const project = (rows: any[], cols: string): any[] => {
        const names = cols.split(',').map((c) => c.trim()).filter(Boolean);
        return rows.map((r) => Object.fromEntries(names.filter((n) => n in r).map((n) => [n, r[n]])));
    };
    // A `{ count: 'exact', head: true }` select answers the count of every row, as PostgREST does.
    const result = (table: string, cols: string, opts?: { head?: boolean }) => {
        let cursor: string | null = null;
        let lim = Infinity;
        let among: [string, unknown[]] | null = null;
        const rowsOf = () => (state.rowData[table] || []).filter((r: any) => among === null || among[1].includes(r[among[0]]));
        const settle = () => (state.errors[table]
            ? { data: null, error: state.errors[table] }
            : opts?.head ? { data: null, count: rowsOf().length, error: null }
            : { data: project([...rowsOf()].sort((x: any, y: any) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
                .filter((r: any) => cursor === null || r.id > cursor).slice(0, lim).slice(0, state.maxRows), cols), error: null });
        const b: any = {
            eq: () => b,
            like: () => b,
            not: () => b,
            in: (c: string, vs: unknown[]) => { among = [c, vs]; return b; },
            gt: (_c: string, v: string) => { cursor = v; return b; },
            order: () => b,
            limit: (n: number) => { lim = n; return b; },
            then: (onF: any, onR: any) => Promise.resolve(settle()).then(onF, onR),
        };
        return b;
    };
    state.supabase = {
        from: (table: string) => ({ select: (cols: string, opts?: { head?: boolean }) => result(table, cols, opts) }),
        storage: {
            from: (bucket: string) => ({
                list: async (path: string, o?: { limit?: number; offset?: number }) => ({ data: (state.listData[`${bucket}:${path}`] || []).slice(o?.offset ?? 0, (o?.offset ?? 0) + (o?.limit ?? Infinity)), error: null }),
                remove: async (keys: string[]) => { state.removed.push({ bucket, keys }); return { data: {}, error: null }; },
            }),
        },
    };
    return state;
});
vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));

import { runOrgMediaGc } from '../lib/orgMediaGc';

const PUB = 'org-public-media';
const PRIV = 'org-media';
const pubUrl = (key: string): string => `https://proj.supabase.co/storage/v1/object/public/${PUB}/${key}`;
const file = (name: string, createdMs: number) => ({ name, id: `i-${name}`, created_at: new Date(createdMs).toISOString(), metadata: {} });
const folder = (name: string) => ({ name, id: null, metadata: null });
const deleted = (): string[] => h.removed.flatMap((r: { keys: string[] }) => r.keys);

beforeEach(() => {
    h.rowData = {}; h.listData = {}; h.errors = {}; h.removed = []; h.maxRows = 1000;
    h.rowData.wiki_page_drafts = [];
    h.rowData.organizations = [{ id: 'ORG1' }];
    h.rowData.settings = [];
    for (const t of ['ranks', 'units', 'specialization_tags', 'certifications', 'commendations', 'org_directory_profiles',
        'quartermaster_catalog', 'academy_courses', 'government_configs', 'government_legislation', 'government_motions',
        'government_legislation_comments']) h.rowData[t] = [];
    h.rowData.wiki_pages = [
        { id: 'w1', content: { type: 'doc', content: [] }, cover_image_url: 'org/ORG1/wiki/cover-key.webp' },
        { id: 'w2', content: null, cover_image_url: pubUrl('org/ORG1/wiki/cover-public.webp') },
        { id: 'w3', content: { type: 'doc', content: [{ type: 'image', attrs: { src: 'org/ORG1/wiki/body.webp' } }] }, cover_image_url: null },
    ];
    h.listData[`${PRIV}:org/ORG1`] = [folder('wiki')];
    h.listData[`${PRIV}:org/ORG1/wiki`] = [
        file('cover-key.webp', NOW - 100 * H),
        file('body.webp', NOW - 100 * H),
        file('orphan.webp', NOW - 100 * H),
    ];
    h.listData[`${PUB}:org/ORG1`] = [folder('wiki')];
    h.listData[`${PUB}:org/ORG1/wiki`] = [file('cover-public.webp', NOW - 100 * H), file('orphan-public.webp', NOW - 100 * H)];
});

describe("a wiki page's cover survives the sweep", () => {
    it('a cover held as a private key and one held as a public URL are kept beside the body\'s images', async () => {
        await runOrgMediaGc(NOW);
        expect(deleted()).not.toContain('org/ORG1/wiki/cover-key.webp');
        expect(deleted()).not.toContain('org/ORG1/wiki/cover-public.webp');
        expect(deleted()).not.toContain('org/ORG1/wiki/body.webp');
    });

    it('an upload no page names is still reclaimed (the cover is a lookup, not an exemption)', async () => {
        await runOrgMediaGc(NOW);
        expect(deleted().sort()).toEqual(['org/ORG1/wiki/orphan-public.webp', 'org/ORG1/wiki/orphan.webp']);
    });

    it('a failed read of the pages deletes nothing', async () => {
        h.errors.wiki_pages = { message: 'down' };
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });
});

describe("A draft's images survive the sweep", () => {
    const draftKey = (n: number) => `org/ORG1/wiki/draft-${String(n).padStart(4, '0')}.webp`;
    const seedDrafts = (n: number) => {
        h.rowData.wiki_page_drafts = Array.from({ length: n }, (_v, i) => ({
            id: `d${String(i + 1).padStart(6, '0')}`, organization_id: 'ORG1',
            content: { type: 'doc', content: [{ type: 'image', attrs: { src: draftKey(i + 1) } }] },
        }));
        h.listData[`${PRIV}:org/ORG1/wiki`].push(...Array.from({ length: n }, (_v, i) => file(`draft-${String(i + 1).padStart(4, '0')}.webp`, NOW - 100 * H)));
    };

    it("an image only a draft names is kept, held as a private key or as a public URL; the true orphans still go", async () => {
        seedDrafts(1);
        h.rowData.wiki_page_drafts.push({ id: 'd999999', organization_id: 'ORG1', content: { type: 'doc', content: [{ type: 'image', attrs: { src: pubUrl('org/ORG1/wiki/orphan-public.webp') } }] } });
        await runOrgMediaGc(NOW);
        expect(deleted()).not.toContain(draftKey(1));
        expect(deleted().sort()).toEqual(['org/ORG1/wiki/orphan.webp']);
    });

    it('every draft is read, past a response the server trims (pages to an empty one)', async () => {
        h.maxRows = 200;
        seedDrafts(1100);
        await runOrgMediaGc(NOW);
        for (const n of [1, 200, 201, 500, 501, 1100]) expect(deleted(), String(n)).not.toContain(draftKey(n));
        expect(deleted().sort()).toEqual(['org/ORG1/wiki/orphan-public.webp', 'org/ORG1/wiki/orphan.webp']);
    });

    it('a failed read of the drafts deletes nothing', async () => {
        seedDrafts(1);
        h.errors.wiki_page_drafts = { message: 'down' };
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });
});
