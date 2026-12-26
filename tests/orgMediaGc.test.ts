import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Fixed clock; GRACE_MS in the module is 48h.
const NOW = 1_700_000_000_000;
const H = 3_600_000;

const h = vi.hoisted(() => {
    const state: any = { rowData: {}, listData: {}, errors: {}, reads: {}, removed: [], maxRows: 1000, orgPages: 0, countSkew: {}, schema: null };
    // Resolves `.from(t).select(c)` (awaitable) and `.from(t).select(c).eq(...)`. Reads state.* dynamically so beforeEach
    // reassignment is seen at query time. EVERY table answers as PostgREST does: ordered by the `.order()` column, after the
    // `.gt()` cursor, and trimmed at the server's max-rows (state.maxRows) WITHOUT an error, whatever `.limit()` asked. A `{
    // count: 'exact', head: true }` select answers the count of every row (`not(c, 'is', null)` applied), plus
    // state.countSkew[table] (a row added while paging). The fake knows the schema (state.schema: table -> its Row columns in
    // lib/database.types.ts, set below the imports): a select, filter or order on a column the table does not have answers
    // PostgREST's 42703, as production does. A fake that took any column name hid a pager keyed on an `id`
    // org_directory_profiles does not have.
    const unknownColumn = (table: string, cols: string[]) => {
        const known: string[] | undefined = state.schema?.[table];
        if (!known) return { code: '42P01', message: `relation "public.${table}" does not exist` };
        const bad = cols.find((c) => !known.includes(c));
        return bad ? { code: '42703', message: `column ${table}.${bad} does not exist` } : null;
    };
    const makeResult = (table: string, selected: string, opts?: { count?: string; head?: boolean }) => {
        const used = selected.split(',').map((c) => c.trim()).filter(Boolean);
        let cursor: { col: string; v: unknown } | null = null;
        let orderCol = 'id';
        let lim = Infinity;
        const notNull: string[] = [];
        const equal: Array<[string, unknown]> = [];
        const among: Array<[string, unknown[]]> = [];
        const settle = () => {
            state.reads[table] = (state.reads[table] || 0) + 1;
            // afterReads: the error starts after that many reads of the table.
            if (state.errors[table] && state.reads[table] > (state.errors[table].afterReads || 0)) return { data: null, count: null, error: state.errors[table] };
            const missing = unknownColumn(table, used);
            if (missing) return { data: null, count: null, error: missing };
            let rows = (state.rowData[table] || []).filter((r: any) => notNull.every((c) => r[c] !== null && r[c] !== undefined)
                && equal.every(([c, v]) => r[c] === v) && among.every(([c, vs]) => vs.includes(r[c])));
            if (opts?.head) return { data: null, count: rows.length + (state.countSkew[table] || 0), error: null };
            if (table === 'organizations') state.orgPages += 1;
            rows = [...rows].sort((a: any, b: any) => (a[orderCol] < b[orderCol] ? -1 : a[orderCol] > b[orderCol] ? 1 : 0));
            if (cursor !== null) { const { col, v } = cursor; rows = rows.filter((r: any) => r[col] > (v as any)); }
            rows = rows.slice(0, lim).slice(0, state.maxRows);
            return { data: rows, error: null };
        };
        const b: any = {
            // The fixtures carry no organization_id (one org); any other equality filters as PostgREST does.
            eq: (c: string, v: unknown) => { used.push(c); if (c !== 'organization_id') equal.push([c, v]); return b; },
            like: () => b,
            not: (c: string, op: string, v: unknown) => { used.push(c); if (op === 'is' && v === null) notNull.push(c); return b; },
            in: (c: string, vs: unknown[]) => { used.push(c); among.push([c, vs]); return b; },
            gt: (c: string, v: unknown) => { used.push(c); cursor = { col: c, v }; return b; },
            order: (c: string) => { used.push(c); orderCol = c; return b; },
            limit: (n: number) => { lim = n; return b; },
            then: (onF: any, onR: any) => Promise.resolve(settle()).then(onF, onR),
        };
        return b;
    };
    state.supabase = {
        from: (table: string) => ({ select: (cols: string, opts?: { count?: string; head?: boolean }) => makeResult(table, cols, opts) }),
        storage: {
            from: (bucket: string) => ({
                list: async (path: string) => ({ data: state.listData[`${bucket}:${path}`] || [], error: null }),
                remove: async (keys: string[]) => { state.removed.push({ bucket, keys }); return { data: {}, error: null }; },
            }),
        },
    };
    return state;
});
vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));

import { runOrgMediaGc, ROW_IMAGE_SURFACES, DOC_SURFACES, REFERENCE_TABLES, SETTINGS_SURFACE, SETTINGS_REFERENCE_KEYS } from '../lib/orgMediaGc';
import { ORG_MEDIA_FEATURES, type OrgMediaFeature } from '../lib/storage';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const typesSrc = fs.readFileSync(path.join(ROOT, 'lib/database.types.ts'), 'utf8').replace(/\r\n/g, '\n');
/** A table's Row keys in lib/database.types.ts. */
function rowColumns(table: string): string[] {
    const marker = `\n      ${table}: {\n`;
    const i = typesSrc.indexOf(marker);
    if (i < 0) throw new Error(`database.types.ts: table not found: ${table}`);
    const rowMarker = '        Row: {\n';
    const j = typesSrc.indexOf(rowMarker, i);
    if (j < 0 || j > i + marker.length + 2) throw new Error(`database.types.ts: Row not first child of ${table}`);
    const body = typesSrc.slice(j + rowMarker.length, typesSrc.indexOf('\n        }', j));
    return body.split('\n').map((line) => /^ {10}([A-Za-z_][A-Za-z0-9_]*): /.exec(line)?.[1]).filter((c): c is string => !!c);
}
const ALL_SURFACES = [SETTINGS_SURFACE, ...ROW_IMAGE_SURFACES, ...DOC_SURFACES];
h.schema = Object.fromEntries(['organizations', ...ALL_SURFACES.map((t) => t.table)].map((t) => [t, rowColumns(t)]));

const PUB = 'org-public-media';
const PRIV = 'org-media';
const pubUrl = (key: string) => `https://proj.supabase.co/storage/v1/object/public/${PUB}/${key}`;
const doc = (srcs: string[]) => ({ type: 'doc', content: srcs.map((s) => ({ type: 'image', attrs: { src: s } })) });
const file = (name: string, createdMs: number) => ({ name, id: `i-${name}`, created_at: new Date(createdMs).toISOString(), metadata: {} });
const folder = (name: string) => ({ name, id: null, metadata: null });
const deletedKeys = () => h.removed.flatMap((r: { keys: string[] }) => r.keys);

/**
 * Seed the `academy` feature folder in the PUBLIC bucket with two past-grace objects: a
 * course cover and a true orphan.
 */
const seedAcademyObjects = () => {
    h.listData[`${PUB}:org/ORG1`].push(folder('academy'));
    h.listData[`${PUB}:org/ORG1/academy`] = [
        file('cover.webp', NOW - 100 * H),
        file('orphan.webp', NOW - 100 * H),
    ];
};

beforeEach(() => {
    h.rowData = {}; h.listData = {}; h.errors = {}; h.reads = {}; h.removed = []; h.maxRows = 1000; h.orgPages = 0; h.countSkew = {};
    h.rowData['organizations'] = [{ id: 'ORG1' }];
    // Referenced: branding logo (public) + one wiki image (private). Settings are read
    // as raw {key, value} rows now (no getAllSettings dependency).
    h.rowData['settings'] = [
        { key: 'brandingConfig', value: { iconUrl: pubUrl('org/ORG1/branding/keep.webp') } },
        { key: 'openGraphConfig', value: {} },
        { key: 'publicPageConfig', value: {} },
        { key: 'heroCardConfig', value: {} },
        { key: 'wikiHomeConfig', value: {} },
    ];
    h.rowData['ranks'] = []; h.rowData['units'] = []; h.rowData['specialization_tags'] = [];
    h.rowData['certifications'] = []; h.rowData['commendations'] = []; h.rowData['org_directory_profiles'] = [];
    h.rowData['quartermaster_catalog'] = []; h.rowData['academy_courses'] = [];
    h.rowData['wiki_pages'] = [{ id: 'w1', content: doc(['org/ORG1/wiki/keep.webp']) }];
    h.rowData['government_configs'] = []; h.rowData['government_legislation'] = [];
    h.rowData['government_motions'] = []; h.rowData['government_legislation_comments'] = [];
    // Objects on disk: a referenced one, an OLD orphan, a YOUNG orphan (per bucket).
    h.listData[`${PUB}:org/ORG1`] = [folder('branding')];
    h.listData[`${PUB}:org/ORG1/branding`] = [
        file('keep.webp', NOW - 100 * H),
        file('orphan-old.webp', NOW - 100 * H),
        file('orphan-young.webp', NOW - 1 * H),
    ];
    h.listData[`${PRIV}:org/ORG1`] = [folder('wiki')];
    h.listData[`${PRIV}:org/ORG1/wiki`] = [
        file('keep.webp', NOW - 100 * H),
        file('orphan-old.webp', NOW - 100 * H),
    ];
});

describe('runOrgMediaGc', () => {
    it('deletes ONLY unreferenced objects older than the grace window', async () => {
        await runOrgMediaGc(NOW);
        const del = deletedKeys();
        expect(del).toContain('org/ORG1/branding/orphan-old.webp');
        expect(del).toContain('org/ORG1/wiki/orphan-old.webp');
        // referenced kept
        expect(del).not.toContain('org/ORG1/branding/keep.webp');
        expect(del).not.toContain('org/ORG1/wiki/keep.webp');
        // within grace kept
        expect(del).not.toContain('org/ORG1/branding/orphan-young.webp');
        expect(del).toHaveLength(2);
    });

    it('FAIL-SAFE: a reference-gathering query error skips the org — deletes NOTHING', async () => {
        h.errors['ranks'] = { message: 'boom' };
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });

    it('FAIL-SAFE: a settings-read error skips the org — deletes NOTHING', async () => {
        h.errors['settings'] = { message: 'settings unavailable' };
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });

    it('keeps a private image referenced ONLY via a TEXT-column Tiptap doc (motion description JSON string)', async () => {
        // government_motions.description is a text column storing the doc as a JSON string;
        // the GC must parse it or it would delete the still-referenced image.
        h.listData[`${PRIV}:org/ORG1/wiki`].push(file('motion-ref.webp', NOW - 100 * H));
        h.rowData['government_motions'] = [{ id: 1, description: JSON.stringify(doc(['org/ORG1/wiki/motion-ref.webp'])) }];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).not.toContain('org/ORG1/wiki/motion-ref.webp');
    });

    it('keeps objects with no readable age (fail-safe on missing timestamp)', async () => {
        h.listData[`${PUB}:org/ORG1/branding`] = [{ name: 'noage.webp', id: 'i-noage', metadata: {} }];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).not.toContain('org/ORG1/branding/noage.webp');
    });

    it('keeps an Academy course cover referenced by academy_courses.image_url', async () => {
        // Academy was the ONLY one of the 15 ORG_MEDIA_FEATURES with no reference surface
        // here, so every course cover was reclaimed 48h after upload — a live image on the
        // catalogue card silently 404ing. The cover is a PUBLIC-bucket URL (not a bare key),
        // so this also pins that the public-URL → key parse feeds the public ref set.
        seedAcademyObjects();
        h.rowData['academy_courses'] = [{ id: 'c1', image_url: pubUrl('org/ORG1/academy/cover.webp') }];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).not.toContain('org/ORG1/academy/cover.webp');
    });

    it('still reclaims an Academy object no course references', async () => {
        // Control for the fix above: the reference surface must be a real lookup, not a
        // blanket "skip anything under academy/" exemption — a course row with a NULL cover
        // protects nothing, and the abandoned upload is still collected.
        seedAcademyObjects();
        h.rowData['academy_courses'] = [{ id: 'c1', image_url: null }, { id: 'c2', image_url: pubUrl('org/ORG1/academy/cover.webp') }];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).toContain('org/ORG1/academy/orphan.webp');
        expect(deletedKeys()).not.toContain('org/ORG1/academy/cover.webp');
    });

    it('FAIL-SAFE: an academy_courses read error skips the org — deletes NOTHING', async () => {
        // The new query has to participate in the same "throw ⇒ skip the org" contract as
        // every other gathering query.
        h.errors['academy_courses'] = { message: 'academy_courses unavailable', afterReads: 1 };
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });

    it('Sweeps every org past the 1,000-row server cap — the listing pages to an EMPTY page', async () => {
        // 1,300 orgs; the real one sorts LAST, past the first 1,000 an unpaged select returned.
        h.maxRows = 200;
        h.rowData['organizations'] = [
            ...Array.from({ length: 1299 }, (_, i) => ({ id: `AAA${String(i).padStart(5, '0')}` })),
            { id: 'ORG1' },
        ];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).toContain('org/ORG1/branding/orphan-old.webp');
        expect(h.orgPages).toBe(Math.ceil(1300 / 200) + 1);
    });

    it('The old logo and banner the move recorded stay until Done; after Done they are reclaimed like any orphan', async () => {
        h.listData[`${PUB}:org/ORG1`].push(folder('alliance'));
        h.listData[`${PUB}:org/ORG1/alliance`] = [file('old-logo.webp', NOW - 100 * H), file('old-banner.webp', NOW - 100 * H)];
        const move = (dismissedAt: string | null) => ({ key: 'brandingMove', value: {
            version: 1, rev: 2, state: 'moved', startedAt: null, movedAt: '2026-12-08T10:00:00.000Z', dismissedAt, hadRow: true, cleanedTags: [], target: null,
            rows: [
                { field: 'logo', kind: 'replaced', old: pubUrl('org/ORG1/alliance/old-logo.webp'), kept: pubUrl('org/ORG1/branding/keep.webp'), audiences: ['others'], undoable: true, undoneAt: null },
                { field: 'banner', kind: 'replaced', old: pubUrl('org/ORG1/alliance/old-banner.webp'), kept: '', audiences: ['others'], undoable: true, undoneAt: null },
            ],
        } });
        h.rowData['settings'].push(move(null));
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).toContain('org/ORG1/branding/orphan-old.webp');
        expect(deletedKeys()).not.toContain('org/ORG1/alliance/old-logo.webp');
        expect(deletedKeys()).not.toContain('org/ORG1/alliance/old-banner.webp');
        h.removed = [];
        h.rowData['settings'] = h.rowData['settings'].filter((r: { key: string }) => r.key !== 'brandingMove').concat(move('2026-12-09T10:00:00.000Z'));
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).toEqual(expect.arrayContaining(['org/ORG1/alliance/old-logo.webp', 'org/ORG1/alliance/old-banner.webp']));
    });

    it('A filed report picture survives (support_reports.frame_path); a picture no report holds is reclaimed', async () => {
        h.listData[`${PRIV}:org/ORG1`].push(folder('support'));
        h.listData[`${PRIV}:org/ORG1/support`] = [file('11-filed.webp', NOW - 100 * H), file('11-never-filed.webp', NOW - 100 * H)];
        h.rowData['support_reports'] = [{ id: 'r1', frame_path: 'org/ORG1/support/11-filed.webp' }];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).not.toContain('org/ORG1/support/11-filed.webp');
        expect(deletedKeys()).toContain('org/ORG1/support/11-never-filed.webp');
    });

    it('Every report holding a picture is read, past a response the server trims', async () => {
        h.maxRows = 200;
        h.listData[`${PRIV}:org/ORG1`].push(folder('support'));
        h.listData[`${PRIV}:org/ORG1/support`] = [file('11-last.webp', NOW - 100 * H)];
        h.rowData['support_reports'] = [
            ...Array.from({ length: 1100 }, (_v, i) => ({ id: `r${String(i).padStart(5, '0')}`, frame_path: `org/ORG1/support/x${i}.webp` })),
            { id: 'r99999', frame_path: 'org/ORG1/support/11-last.webp' },
        ];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).not.toContain('org/ORG1/support/11-last.webp');
    });

    it('A support_reports read error skips the org, deletes NOTHING', async () => {
        h.errors['support_reports'] = { message: 'down' };
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });

    it('A failed page of the org listing sweeps nothing', async () => {
        h.errors['organizations'] = { message: 'down' };
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });

    it('DRY-RUN logs but deletes nothing', async () => {
        process.env.ORG_MEDIA_GC_DRY_RUN = 'true';
        try {
            await runOrgMediaGc(NOW);
            expect(h.removed).toEqual([]);
        } finally {
            delete process.env.ORG_MEDIA_GC_DRY_RUN;
        }
    });
});

// Every reference read is keyset-paged to an EMPTY page and count-checked. The fake trims EVERY table at max-rows without an
// error, as PostgREST does; an unpaged read saw only the first 1,000 rows, and the GC deleted the images the rows past the cut
// still referenced.
describe('The referenced set is read whole, past the 1,000-row cap, or the org is skipped', () => {
    const OVER = 1001;
    const rowId = (i: number) => `m${String(i).padStart(6, '0')}`;
    const seedLive = (table: string) => {
        h.listData[`${PRIV}:org/ORG1`].push(folder('m15'));
        h.listData[`${PRIV}:org/ORG1/m15`] = [file(`${table}.webp`, NOW - 100 * H), file('orphan.webp', NOW - 100 * H)];
        return `org/ORG1/m15/${table}.webp`;
    };

    for (const s of [...ROW_IMAGE_SURFACES, ...DOC_SURFACES]) {
        it(`${s.table}: an image only row ${OVER} references survives (the read pages past the cap)`, async () => {
            const live = seedLive(s.table);
            // Keyed on the surface's own key column (org_directory_profiles: organization_id; the fake ignores the org filter, so
            // the 1,001 rows stand for one org's rows past the cut).
            const rows: Array<Record<string, unknown>> = Array.from({ length: OVER }, (_v, i) => ({
                [s.key]: rowId(i), ...Object.fromEntries([...s.refs, ...s.docs].map((c) => [c, null])),
            }));
            // A row past the cut holds a value in every column the surface filters on (support_reports: frame_path set).
            for (const r of rows) for (const c of s.refs) r[c] = `org/ORG1/m15/filler-${String(r[s.key])}.webp`;
            const last = rows[OVER - 1];
            if (s.refs.length > 0) last[s.refs[0]] = live;
            else last[s.docs[0]] = doc([live]);
            h.rowData[s.table] = rows;
            await runOrgMediaGc(NOW);
            expect(deletedKeys()).not.toContain(live);
            expect(deletedKeys()).toContain('org/ORG1/m15/orphan.webp');
        });
    }

    it('settings: a branding image survives beside 1,001 other settings rows, and only the named keys are read', async () => {
        h.rowData['settings'] = [
            ...Array.from({ length: OVER }, (_v, i) => ({ key: `a${String(i).padStart(5, '0')}`, value: {} })),
            { key: 'brandingConfig', value: { iconUrl: pubUrl('org/ORG1/branding/keep.webp') } },
        ];
        const answered: string[] = [];
        const real = h.supabase.from;
        h.supabase.from = (t: string) => ({ select: (c: string, o?: object) => {
            const b = real(t).select(c, o);
            const then = b.then;
            b.then = (onF: any, onR: any) => then((r: any) => { if (t === 'settings') answered.push(...(r.data ?? []).map((x: { key: string }) => x.key)); return onF(r); }, onR);
            return b;
        } });
        try {
            await runOrgMediaGc(NOW);
        } finally {
            h.supabase.from = real;
        }
        expect(deletedKeys()).not.toContain('org/ORG1/branding/keep.webp');
        expect(deletedKeys()).toContain('org/ORG1/branding/orphan-old.webp');
        // The 1,001 other rows never travel: the reference read answers the one named row, the move record's read none.
        expect(answered).toEqual(['brandingConfig']);
    });

    it('a server cap below the page size still reads every row (a short page is never the end)', async () => {
        h.maxRows = 200;
        const live = seedLive('wiki_pages');
        h.rowData['wiki_pages'] = [
            ...Array.from({ length: 1100 }, (_v, i) => ({ id: rowId(i), content: null, cover_image_url: null })),
            { id: rowId(99999), content: doc([live]), cover_image_url: null },
        ];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).not.toContain(live);
        expect(deletedKeys()).toContain('org/ORG1/m15/orphan.webp');
    });

    it('a count that is not the rows read (a row added while paging) skips the org: deletes NOTHING', async () => {
        h.countSkew['government_legislation_comments'] = 1;
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });

    it('a failed count skips the org: deletes NOTHING', async () => {
        // The page read is the first read of the table, the count the second.
        h.errors['commendations'] = { message: 'count down', afterReads: 1 };
        await runOrgMediaGc(NOW);
        expect(h.removed).toEqual([]);
    });

    it('a listing that does not advance (a repeated key) skips the org: deletes NOTHING', async () => {
        h.rowData['ranks'] = [{ id: 7, icon_url: null }];
        // The fake ignores the cursor for this table, so its first row comes back on every page.
        const real = h.supabase.from;
        h.supabase.from = (t: string) => (t !== 'ranks' ? real(t) : { select: (c: string, o?: object) => {
            const b = real(t).select(c, o);
            b.gt = () => b;
            return b;
        } });
        try {
            await runOrgMediaGc(NOW);
        } finally {
            h.supabase.from = real;
        }
        expect(h.removed).toEqual([]);
    });

    it('every reference table is read with a page size under the cap and a key order', () => {
        expect(REFERENCE_TABLES).toEqual(expect.arrayContaining(['settings', 'wiki_page_drafts', 'support_reports']));
        expect(new Set(REFERENCE_TABLES).size).toBe(REFERENCE_TABLES.length);
        // No reference read is left unpaged: the only `.from(...)` reads in the gathering pass are the pager's and the keyed
        // brandingMove read (one row by its key).
        const gather = gcSrc.slice(gcSrc.indexOf('async function readEveryRow'), gcSrc.indexOf('async function sweepOrg'));
        const fromCalls = gather.match(/\.from\(/g) ?? [];
        expect(fromCalls.length).toBe(3);
        expect(gather).toContain(".eq('key', 'brandingMove').limit(1)");
    });
});

// The pager reads each surface on its declared key and columns, so each must be a column of that table, and the key unique
// within one org. org_directory_profiles has no id (its primary key is organization_id). The fake above now answers an unknown
// column as PostgREST does; this holds the declarations against the schema directly.
const sqlFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sqlFiles(path.join(dir, e.name)) : e.name.endsWith('.sql') ? [path.join(dir, e.name)] : []);

describe('Every reference surface names real columns and pages on a per-org unique key', () => {

    it('org_directory_profiles is paged on organization_id (it has no id column)', () => {
        expect(rowColumns('org_directory_profiles')).not.toContain('id');
        expect(ROW_IMAGE_SURFACES.find((s) => s.table === 'org_directory_profiles')?.key).toBe('organization_id');
    });

    it('an org with a directory profile is swept, and the profile logo it shows is kept', async () => {
        h.listData[`${PUB}:org/ORG1`].push(folder('alliance'));
        h.listData[`${PUB}:org/ORG1/alliance`] = [file('logo.webp', NOW - 100 * H), file('orphan.webp', NOW - 100 * H)];
        h.rowData['org_directory_profiles'] = [{ organization_id: 'ORG1', logo_url: pubUrl('org/ORG1/alliance/logo.webp'), banner_url: null }];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).toContain('org/ORG1/alliance/orphan.webp');
        expect(deletedKeys()).toContain('org/ORG1/branding/orphan-old.webp');
        expect(deletedKeys()).not.toContain('org/ORG1/alliance/logo.webp');
    });

    it('the fake answers a column the table does not have as PostgREST does (42703), and the org is skipped', async () => {
        const res = await h.supabase.from('org_directory_profiles').select('id, logo_url').eq('organization_id', 'ORG1');
        expect(res.error?.code).toBe('42703');
        h.schema = { ...h.schema, ranks: rowColumns('ranks').filter((c) => c !== 'icon_url') };
        try {
            await runOrgMediaGc(NOW);
        } finally {
            h.schema = { ...h.schema, ranks: rowColumns('ranks') };
        }
        expect(h.removed).toEqual([]);
    });
});

// Drift guard — the generalisation of the academy bug. ORG_MEDIA_FEATURES (lib/storage.ts)
// is the list of prefixes the GC WILL sweep; gatherReferencedKeys is the list of surfaces
// that can save an object from it. A feature present in the first and absent from the
// second is a data-destruction bug that ships silently and only bites 48h later, in
// production, on someone else's org. `academy` shipped exactly that way. So: every feature
// must name the query/config blob that reads back its persisted ref.
const gcSrc = fs.readFileSync(path.join(ROOT, 'lib/orgMediaGc.ts'), 'utf8');

/**
 * feature → where lib/orgMediaGc.ts reads its persisted refs back: a settings blob (a token in the gathering pass) or a
 * table in REFERENCE_TABLES, the list the pager reads whole.
 */
const FEATURE_REFERENCE_SURFACE: Record<OrgMediaFeature, { setting: string } | { table: string }> = {
    branding: { setting: 'brandingConfig' },
    'site-metadata': { setting: 'openGraphConfig' },
    'public-page': { setting: 'publicPageConfig' },
    'hero-card': { setting: 'heroCardConfig' },
    rank: { table: 'ranks' },
    unit: { table: 'units' },
    specialization: { table: 'specialization_tags' },
    certification: { table: 'certifications' },
    commendation: { table: 'commendations' },
    quartermaster: { table: 'quartermaster_catalog' },
    wiki: { table: 'wiki_pages' },
    government: { table: 'government_configs' }, // constitution Tiptap doc
    legislation: { table: 'government_legislation' },
    academy: { table: 'academy_courses' },
    support: { table: 'support_reports' }, // A filed report's picture (frame_path)
};

// The settings read names its keys (SETTINGS_REFERENCE_KEYS), on its pages and its exact count alike. A key
// gatherReferencedKeys reads a reference from and the list leaves out would never be read, so its images would read as
// unreferenced and be DELETED: every `cfg.<key>` in the source must be in the list, and `cfg` is read only by name.
describe('The settings rows the reference set reads, by key', () => {
    const gather = gcSrc.slice(gcSrc.indexOf('async function gatherReferencedKeys('), gcSrc.indexOf('type Listing ='));
    it('every settings key the GC reads a reference from is in SETTINGS_REFERENCE_KEYS, and the list holds no other', () => {
        expect(gather.length).toBeGreaterThan(0);
        const read = [...new Set([...gather.matchAll(/\bcfg\??\.(\w+)/g)].map((m) => m[1]))].sort();
        expect(read).toEqual(['brandingConfig', 'heroCardConfig', 'openGraphConfig', 'publicPageConfig', 'wikiHomeConfig']);
        expect([...SETTINGS_REFERENCE_KEYS].sort()).toEqual(read);
        // `cfg` is read by name alone: an indexed read (`cfg[...]`) would slip past the list. The one write is the page's fold.
        expect([...gather.matchAll(/\bcfg\[/g)].length).toBe(1);
        expect(gather).toContain('cfg[row.key as SettingsReferenceKey] = row.value');
        // Nor is `cfg` handed on whole (a helper typed to any string key could read a key the list left out): outside comments,
        // every use is its declaration, the fold, or a read by name.
        const code = gather.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        const uses = [...code.matchAll(/\bcfg\b(.{0,2})/g)].map((m) => m[1]);
        expect(uses.length).toBeGreaterThan(2);
        for (const next of uses) expect(['?.', ': ', '[r'].some((ok) => next.startsWith(ok)) || next.startsWith('.')).toBe(true);
        expect(code.match(/\bconst cfg\b/g)).toHaveLength(1);
    });

    it('the page read and its exact count both carry the key filter', async () => {
        const seen: Array<{ head: boolean; in: unknown[] | null; keyEq: unknown }> = [];
        const real = h.supabase.from;
        h.supabase.from = (t: string) => ({ select: (c: string, o?: { head?: boolean }) => {
            const b = real(t).select(c, o);
            if (t !== 'settings') return b;
            const entry: { head: boolean; in: unknown[] | null; keyEq: unknown } = { head: o?.head === true, in: null, keyEq: null };
            seen.push(entry);
            const inner = b.in;
            b.in = (col: string, vs: unknown[]) => { if (col === 'key') entry.in = vs; return inner(col, vs); };
            const eq = b.eq;
            b.eq = (col: string, v: unknown) => { if (col === 'key') entry.keyEq = v; return eq(col, v); };
            return b;
        } });
        try {
            await runOrgMediaGc(NOW);
        } finally {
            h.supabase.from = real;
        }
        // The reference read's pages (to an empty one) and its count; the move record's own keyed read (2b) apart.
        const reference = seen.filter((e) => e.keyEq !== 'brandingMove');
        expect(seen.filter((e) => e.keyEq === 'brandingMove')).toHaveLength(1);
        expect(reference.map((e) => e.head)).toEqual([false, false, true]);
        for (const e of reference) expect(e.in).toEqual([...SETTINGS_REFERENCE_KEYS]);
    });

    // Each key in the list saves the image it names (a list that dropped one would delete that image).
    const IMAGE_UNDER: Array<[string, (url: string) => unknown]> = [
        ['brandingConfig', (url) => ({ iconUrl: url })],
        ['openGraphConfig', (url) => ({ imageUrl: url })],
        ['publicPageConfig', (url) => ({ heroImageUrl: url })],
        ['heroCardConfig', (url) => ({ backgroundImageUrl: url })],
        ['wikiHomeConfig', (url) => ({ welcomeContent: { type: 'doc', content: [{ type: 'image', attrs: { src: url } }] } })],
    ];
    it('the list is every key below', () => {
        expect(IMAGE_UNDER.map(([k]) => k).sort()).toEqual([...SETTINGS_REFERENCE_KEYS].sort());
    });
    for (const [key, value] of IMAGE_UNDER) {
        it(`an image only ${key} names survives`, async () => {
            h.rowData['settings'] = [{ key, value: value(pubUrl('org/ORG1/branding/keep.webp')) }];
            await runOrgMediaGc(NOW);
            expect(deletedKeys()).not.toContain('org/ORG1/branding/keep.webp');
            expect(deletedKeys()).toContain('org/ORG1/branding/orphan-old.webp');
        });
    }
});

describe('org media GC reference-surface coverage', () => {
    it('declares a surface for EVERY ORG_MEDIA_FEATURES entry (add a new feature ⇒ add its surface)', () => {
        expect(Object.keys(FEATURE_REFERENCE_SURFACE).sort()).toEqual(Object.keys(ORG_MEDIA_FEATURES).sort());
    });

    for (const [feature, where] of Object.entries(FEATURE_REFERENCE_SURFACE)) {
        const label = 'setting' in where ? where.setting : where.table;
        it(`${feature}: gatherReferencedKeys reads its refs back (${label})`, () => {
            const why = `no reference surface for uploads under org/{orgId}/${feature}/ — the daily sweep will delete them after the 48h grace window`;
            if ('setting' in where) expect(gcSrc, why).toContain(`cfg.${where.setting}`);
            else expect(REFERENCE_TABLES, why).toContain(where.table);
        });
    }
});

// Past the grace with a readable age, not under the move's hold). The gate and the delete are the one predicate. Reference pages
// are folded in as they arrive; a surface with a Tiptap doc column pages 100 rows (a 100 KB body made a page of 500 a 50 MB
// response).
describe('16.0.6: Storage first, references only when something could go', () => {
    const tableReadsOf = (reads: Record<string, number>) => Object.entries(reads).filter(([t]) => t !== 'organizations').reduce((n, [, c]) => n + c, 0);
    /**
     * Supabase requests one run makes for ORG1: every table read and every Storage list call, less the org listing and the
     * picture move's own reads (phase one, once a run for every org: measured by the same run with no org).
     */
    async function runCounting(): Promise<{ tableReads: number; storageLists: number }> {
        const orgs = h.rowData['organizations'];
        h.rowData['organizations'] = [];
        h.reads = {};
        await runOrgMediaGc(NOW);
        const moveReads = tableReadsOf(h.reads);
        h.rowData['organizations'] = orgs;
        const real = h.supabase.storage.from;
        let storageLists = 0;
        h.supabase.storage.from = (bucket: string) => {
            const api = real(bucket);
            return { ...api, list: async (...a: [string]) => { storageLists++; return api.list(...a); } };
        };
        h.reads = {};
        try {
            await runOrgMediaGc(NOW);
        } finally {
            h.supabase.storage.from = real;
        }
        return { tableReads: tableReadsOf(h.reads) - moveReads, storageLists };
    }

    it('an org with no media: two Storage lists and no reference read (it was 35 reads beside the lists, measured on the code before)', async () => {
        h.listData = {};
        const run = await runCounting();
        expect(run).toEqual({ tableReads: 0, storageLists: 2 });
        expect(h.removed).toEqual([]);
    });

    it('an org whose objects are all referenced or young: the lists alone, nothing deleted', async () => {
        h.listData[`${PUB}:org/ORG1/branding`] = [file('orphan-young.webp', NOW - 1 * H)];
        h.listData[`${PRIV}:org/ORG1/wiki`] = [file('fresh.webp', NOW - 47 * H)];
        const run = await runCounting();
        expect(run).toEqual({ tableReads: 0, storageLists: 4 });
        expect(h.removed).toEqual([]);
    });

    it('an object with no readable age never opens the gate', async () => {
        h.listData[`${PUB}:org/ORG1/branding`] = [{ name: 'noage.webp', id: 'i-noage', metadata: {} }];
        h.listData[`${PRIV}:org/ORG1/wiki`] = [];
        expect((await runCounting()).tableReads).toBe(0);
        expect(h.removed).toEqual([]);
    });

    it('one old object opens it: the whole reference set is read and a referenced old object is still kept', async () => {
        const run = await runCounting();
        expect(run.tableReads).toBeGreaterThan(REFERENCE_TABLES.length);
        expect(deletedKeys().sort()).toEqual(['org/ORG1/branding/orphan-old.webp', 'org/ORG1/wiki/orphan-old.webp']);
    });

    it('a failed Storage listing skips the org before any reference read or delete', async () => {
        const real = h.supabase.storage.from;
        h.supabase.storage.from = (bucket: string) => ({ ...real(bucket), list: async () => ({ data: null, error: { message: 'storage down' } }) });
        const orgs = h.rowData['organizations'];
        h.rowData['organizations'] = [];
        h.reads = {};
        await runOrgMediaGc(NOW);
        const moveReads = tableReadsOf(h.reads);
        h.rowData['organizations'] = orgs;
        h.reads = {};
        try {
            await runOrgMediaGc(NOW);
        } finally {
            h.supabase.storage.from = real;
        }
        expect(h.removed).toEqual([]);
        expect(tableReadsOf(h.reads)).toBe(moveReads);
    });

    // A gate on another rule than the delete's (a different grace, the hold forgotten, unknown ages let through) goes
    // red here.
    const AGES: Array<[string, number | null]> = [
        ['young', NOW - 1 * H], ['just under the grace', NOW - 48 * H + 1], ['exactly the grace', NOW - 48 * H],
        ['old', NOW - 100 * H], ['no age', null],
    ];
    const entry = (name: string, created: number | null) => (created === null ? { name, id: `i-${name}`, metadata: {} } : file(name, created));
    for (const [label, created] of AGES) {
        for (const bucket of [PUB, PRIV]) {
            it(`parity: one ${label} object in ${bucket}, nothing referenced`, async () => {
                h.rowData['settings'] = [];
                h.rowData['wiki_pages'] = [];
                h.listData = { [`${PUB}:org/ORG1`]: [], [`${PRIV}:org/ORG1`]: [] };
                h.listData[`${bucket}:org/ORG1`] = [folder('rank')];
                h.listData[`${bucket}:org/ORG1/rank`] = [entry('x.webp', created)];
                const expected = created !== null && NOW - created >= 48 * H ? ['org/ORG1/rank/x.webp'] : [];
                const run = await runCounting();
                expect(deletedKeys()).toEqual(expected);
                expect(run.tableReads > 0).toBe(expected.length > 0);
            });
        }
    }

    it('parity: a public original under the move\'s hold (its copy young) neither opens the gate nor goes', async () => {
        h.rowData['settings'] = [];
        h.rowData['wiki_pages'] = [];
        h.listData = {
            [`${PUB}:org/ORG1`]: [folder('academy')], [`${PUB}:org/ORG1/academy`]: [file('held.webp', NOW - 100 * H)],
            [`${PRIV}:org/ORG1`]: [folder('academy')], [`${PRIV}:org/ORG1/academy`]: [file('held.webp', NOW - 2 * 24 * H)],
        };
        const run = await runCounting();
        // The private copy itself is old enough (2 days) and unreferenced, so the gate opens for it, and only it goes.
        expect(run.tableReads).toBeGreaterThan(0);
        expect(deletedKeys()).toEqual(['org/ORG1/academy/held.webp']);
        expect(h.removed.map((r: { bucket: string }) => r.bucket)).toEqual([PRIV]);
    });

    it('a Tiptap doc surface pages 100 rows, a row-image surface 500', async () => {
        const limits: Record<string, number[]> = {};
        const real = h.supabase.from;
        h.supabase.from = (t: string) => ({ select: (c: string, o?: object) => {
            const b = real(t).select(c, o);
            const lim = b.limit;
            b.limit = (n: number) => { (limits[t] ??= []).push(n); return lim(n); };
            return b;
        } });
        try {
            await runOrgMediaGc(NOW);
        } finally {
            h.supabase.from = real;
        }
        // A surface holding a doc column pages 100; one holding refs alone (support_reports' frame_path) pages 500 like the rows.
        const docSurfaces = DOC_SURFACES.filter((s) => s.docs.length > 0);
        expect(docSurfaces.map((s) => s.table)).toEqual(expect.arrayContaining(['wiki_pages', 'wiki_page_drafts', 'government_motions']));
        for (const s of docSurfaces) expect([...new Set(limits[s.table])], s.table).toEqual([100]);
        for (const s of [...ROW_IMAGE_SURFACES, ...DOC_SURFACES.filter((d) => d.docs.length === 0)]) expect([...new Set(limits[s.table])], s.table).toEqual([500]);
    });

    it('a doc surface past many pages is still read whole (the last of 1,001 wiki pages keeps its image)', async () => {
        h.rowData['wiki_pages'] = [
            ...Array.from({ length: 1000 }, (_v, i) => ({ id: `w${String(i).padStart(5, '0')}`, content: null, cover_image_url: null })),
            { id: 'w99999', content: doc(['org/ORG1/wiki/keep.webp']), cover_image_url: null },
        ];
        await runOrgMediaGc(NOW);
        expect(deletedKeys()).not.toContain('org/ORG1/wiki/keep.webp');
        expect(deletedKeys()).toContain('org/ORG1/wiki/orphan-old.webp');
    });
});
