// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The picture move is PHASE ONE of the weekly media clean-up (runOrgMediaGc).
//   - the move runs before the reference read, so a row it rewrote is read as its new key;
//   - a dry run (ORG_MEDIA_GC_DRY_RUN=true) copies nothing and writes nothing;
//   - the public original of a moved picture is held until its copy is 7 days old, then reclaimed;
//   - a failed read in the move fails the run: nothing is cleaned up on it.
// Mutants: run the move after the reference read, apply it in a dry run, drop the hold, or swallow a failed read, and a test here goes red.
// =============================================================================

const NOW = 1_700_000_000_000;
const H = 3_600_000;
const D = 24 * H;
const ORIGIN = String(process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
const ORG = '11111111-1111-4111-8111-111111111111';
const KEY = `org/${ORG}/academy/aaaaaaaa-0000-4000-8000-000000000001.webp`;
const PUB = 'org-public-media';
const PRIV = 'org-media';

const h = vi.hoisted(() => {
    const s: any = { rows: {}, objects: {}, removed: [], calls: [], failMoveRead: false, updates: 0, copies: 0 };
    const objectsIn = (bucket: string, prefix: string) => (s.objects[bucket] as Array<{ key: string; created: number }>).filter((o) => o.key.startsWith(prefix + '/'));
    s.supabase = {
        from: (table: string) => {
            const filters: Array<(r: any) => boolean> = [];
            let patch: any = null;
            let cursor: any = null;
            let lim = Infinity;
            let head = false;
            const settle = () => {
                s.calls.push(patch ? `${table}:update` : table);
                if (s.failMoveRead && (table === 'academy_courses') && !patch) return { data: null, error: { message: 'boom' } };
                let rows = (s.rows[table] ?? []).filter((r: any) => filters.every((f) => f(r)));
                if (head) return { data: null, count: rows.length, error: null };
                if (patch) { s.updates += rows.length; for (const r of rows) Object.assign(r, patch); return { data: rows.map((r: any) => ({ id: r.id })), error: null }; }
                rows = [...rows].sort((a: any, b: any) => (a.id < b.id ? -1 : 1));
                if (cursor !== null) rows = rows.filter((r: any) => r.id > cursor);
                return { data: rows.slice(0, lim).map((r: any) => ({ ...r })), error: null };
            };
            const b: any = {
                select: (_c: string, o?: { head?: boolean }) => { head = o?.head === true; return b; }, not: () => b, order: () => b,
                like: (c: string, p: string) => { const t = p.replace(/^%|%$/g, ''); filters.push((r) => typeof r[c] === 'string' && r[c].includes(t)); return b; },
                eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
                in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
                gt: (_c: string, v: unknown) => { cursor = v; return b; },
                limit: (n: number) => { lim = n; return b; },
                update: (p: any) => { patch = p; return b; },
                then: (res: any, rej: any) => Promise.resolve(settle()).then(res, rej),
            };
            return b;
        },
        storage: {
            from: (bucket: string) => ({
                list: async (path: string) => {
                    const parts = path.split('/');
                    if (parts.length === 2) {
                        const names = new Set(s.objects[bucket].filter((o: any) => o.key.startsWith(path + '/')).map((o: any) => o.key.split('/')[2]));
                        return { data: [...names].map((name) => ({ name, id: null, metadata: null })), error: null };
                    }
                    return { data: objectsIn(bucket, path).map((o) => ({ name: o.key.split('/').pop(), id: 'i', created_at: new Date(o.created).toISOString(), metadata: {} })), error: null };
                },
                exists: async (key: string) => ({ data: s.objects[bucket].some((o: any) => o.key === key), error: null }),
                copy: async (from: string, to: string, o: { destinationBucket: string }) => {
                    s.copies += 1;
                    s.objects[o.destinationBucket].push({ key: to, created: s.now });
                    return { data: { path: to }, error: null };
                },
                remove: async (keys: string[]) => { s.removed.push({ bucket, keys }); return { data: {}, error: null }; },
            }),
        },
    };
    return s;
});
vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));

import { runOrgMediaGc } from '../lib/orgMediaGc';

const deleted = () => h.removed.flatMap((r: { keys: string[] }) => r.keys);

beforeEach(() => {
    h.now = NOW;
    h.removed = []; h.calls = []; h.failMoveRead = false; h.updates = 0; h.copies = 0;
    h.rows = {
        organizations: [{ id: ORG }],
        settings: [], ranks: [], units: [], specialization_tags: [], certifications: [], commendations: [], org_directory_profiles: [],
        quartermaster_catalog: [], wiki_pages: [], government_configs: [], government_legislation: [], government_motions: [],
        government_legislation_comments: [], wiki_page_drafts: [], support_reports: [],
        academy_courses: [{ id: 'c1', organization_id: ORG, image_url: `${ORIGIN}/storage/v1/object/public/${PUB}/${KEY}` }],
    };
    h.objects = { [PUB]: [{ key: KEY, created: NOW - 100 * D }], [PRIV]: [] };
});

describe('the picture move inside the media clean-up', () => {
    it('the move runs BEFORE the reference read: the first table read is the move\'s own, and the row it rewrote is read as its key', async () => {
        // An org with nothing reclaimable reads no reference at all).
        const orphan = `org/${ORG}/wiki/orphan-old.webp`;
        h.objects[PRIV].push({ key: orphan, created: NOW - 100 * D });
        await runOrgMediaGc(NOW);
        expect(deleted()).toEqual([orphan]);
        expect(h.calls[0]).toBe('academy_courses');
        expect(h.calls.indexOf('academy_courses:update')).toBeGreaterThan(-1);
        expect(h.calls.indexOf('academy_courses:update')).toBeLessThan(h.calls.indexOf('organizations'));
        expect(h.calls.indexOf('academy_courses:update')).toBeLessThan(h.calls.indexOf('settings'));
        expect(h.rows.academy_courses[0].image_url).toBe(KEY);
        expect(h.objects[PRIV].map((o: any) => o.key).filter((k: string) => k !== orphan)).toEqual([KEY]);
    });

    it('a dry run previews: no copy, no write, no delete', async () => {
        process.env.ORG_MEDIA_GC_DRY_RUN = 'true';
        try { await runOrgMediaGc(NOW); } finally { delete process.env.ORG_MEDIA_GC_DRY_RUN; }
        expect(h.copies).toBe(0);
        expect(h.updates).toBe(0);
        expect(h.objects[PRIV]).toEqual([]);
        expect(h.rows.academy_courses[0].image_url).toContain(PUB);
        expect(h.removed).toEqual([]);
    });

    it('the public original of a moved picture is HELD while its copy is younger than 7 days', async () => {
        await runOrgMediaGc(NOW);
        expect(deleted()).not.toContain(KEY);
        // six days on: still held
        h.removed = [];
        await runOrgMediaGc(NOW + 6 * D);
        expect(deleted()).not.toContain(KEY);
    });

    it('the held original is deleted once the copy is older than 7 days (the key row names is the private one, which stays)', async () => {
        await runOrgMediaGc(NOW);
        h.removed = [];
        await runOrgMediaGc(NOW + 8 * D);
        expect(h.removed).toEqual([{ bucket: PUB, keys: [KEY] }]);
    });

    it('A failed read in the move fails the run, and nothing is cleaned up on it', async () => {
        h.failMoveRead = true;
        await expect(runOrgMediaGc(NOW)).rejects.toThrow();
        expect(h.removed).toEqual([]);
        expect(h.calls).not.toContain('organizations');
    });
});
