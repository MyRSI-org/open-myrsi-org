import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
//   - wiki:add_page by the permission map and wiki:edit_page in the handler, never admin:access (a seeded Dispatcher
//     default);
//   - every bundle page's level within the importer's clearance BEFORE anything is matched, so a refusal never depends on
//     what the org holds;
//   - a page the importer may not read is absent: its slug matches nothing (no skip, no overwrite), and no answer or count
//     depends on it;
//   - the bodies are sanitised with the Wiki page's profile (the link node kept) and walked as a save is (planWikiLinks);
//   - the home config's step passes the importer as the writer, so a featured page they were never shown is kept.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, OP, PLANTED, MARK } from './fixtures/wikiWorldSeed';
import { exportWikiPages, importWikiPages, getWikiPageDetail, wikiImportCaveatWords } from '../lib/db/wiki';
import { wikiActions } from '../api/actions/wiki';
import { fullPermissionMap } from '../api/services';
import { SecurityDenial } from '../lib/errors';
import type { WikiExportBundle } from '../types';

let org: string;
const row = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!;
const FEATURED = [P.l3, P.open, P.alpha];
const fresh = () => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org, { settings: [{ organization_id: org, key: 'wikiHomeConfig', value: { featuredPageIds: [...FEATURED], hideRecentlyUpdated: false } }] }));
    row(P.l3).slug = 'operation-nightglass-doctrine';
    row(P.alpha).slug = 'alpha-compartment-notes';
    row(P.open).slug = 'open-page';
};
beforeEach(fresh);
/** A level-1 member holding no ALPHA, with both wiki write permissions. */
const IMPORTER = () => viewer(org, { permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'] });
const bundleOf = (slug: string, over: Record<string, unknown> = {}): WikiExportBundle => ({
    version: 1, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null,
    pages: [{ id: 'x', parentPageId: null, title: 'Probe', slug, content: { type: 'doc', content: [] }, classificationLevel: 0, sortOrder: 0, markerNames: [], ...over }],
} as WikiExportBundle);

describe('the import\'s permissions', () => {
    it('the map asks wiki:add_page, never admin:access', () => {
        expect(fullPermissionMap['wiki:import_pages']).toBe('wiki:add_page');
    });

    it('the handler asks wiki:edit_page too: admin:access and wiki:add_page alone are refused before anything is read', async () => {
        const before = h.world.requests.length;
        const call = (permissions: string[]) => wikiActions['wiki:import_pages']({
            bundle: bundleOf('fresh-slug'), mode: 'new', importHomeConfig: false, userId: U.reader, organizationId: org,
            user: viewer(org, { permissions }),
        });
        await expect(call(['wiki:view', 'admin:access', 'wiki:add_page'])).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.world.requests.length).toBe(before);
        await expect(call(['wiki:view', 'wiki:add_page', 'wiki:edit_page'])).resolves.toMatchObject({ inserted: 1 });
    });
});

describe('a page the importer may not read is absent', () => {
    it('skip mode: a guessed title of a level-3 or caveated page answers as an unused one', async () => {
        for (const slug of ['operation-nightglass-doctrine', 'alpha-compartment-notes']) {
            fresh();
            const hit = await importWikiPages(bundleOf(slug), 'skip', false, U.reader, org, IMPORTER());
            const miss = await importWikiPages(bundleOf(`${slug}-not`), 'skip', false, U.reader, org, IMPORTER());
            expect(hit).toEqual(miss);
            expect(hit).toEqual({ inserted: 1, updated: 0, skipped: 0 });
        }
        // A page they may read is still matched.
        expect(await importWikiPages(bundleOf('open-page'), 'skip', false, U.reader, org, IMPORTER())).toEqual({ inserted: 0, updated: 0, skipped: 1 });
    });

    it('the clearance check runs on every bundle page before any match: a skip never hides a refusal', async () => {
        for (const slug of ['open-page', 'operation-nightglass-doctrine', 'some-unused-words']) {
            await expect(importWikiPages(bundleOf(slug, { classificationLevel: 99 }), 'skip', false, U.reader, org, IMPORTER()))
                .rejects.toThrow('You are not cleared to import a page at this classification level.');
        }
    });

    it('overwrite mode never touches a page the importer may not read; a readable one is overwritten', async () => {
        const before = JSON.stringify(row(P.alpha));
        const r = await importWikiPages(bundleOf('alpha-compartment-notes', { title: 'Defaced', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'defaced' }] }] } }), 'overwrite', false, U.reader, org, IMPORTER());
        expect(r).toEqual({ inserted: 1, updated: 0, skipped: 0 });
        expect(JSON.stringify(row(P.alpha))).toBe(before);
        expect(row(P.alpha).title).toBe(PLANTED.alphaTitle);
        const open = await importWikiPages(bundleOf('open-page', { title: 'Open page, revised' }), 'overwrite', false, U.reader, org, IMPORTER());
        expect(open).toEqual({ inserted: 0, updated: 1, skipped: 0 });
        expect(row(P.open).title).toBe('Open page, revised');
    });
});

describe('the bodies: the Wiki page\'s profile and the save\'s link walk', () => {
    it('a link the importer may see and a callout survive; a link to what they may not see keeps no id', async () => {
        const content = { type: 'doc', content: [
            { type: 'callout', attrs: { variant: 'warning' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout words' }] }] },
            { type: 'paragraph', content: [
                { type: 'wikilink', attrs: { kind: 'page', id: P.open, nid: 'nidOpenPage1' } },
                { type: 'wikilink', attrs: { kind: 'operation', id: OP.l3, nid: 'nidHiddenOp1', label: 'Some op' } },
            ] },
        ] };
        await importWikiPages(bundleOf('linked-page', { content }), 'new', false, U.reader, org, IMPORTER());
        const stored = JSON.stringify(h.world.tables.wiki_pages.find((p) => p.organization_id === org && p.title === 'Probe')!.content);
        expect(stored).toContain('Callout words');
        expect(stored).toContain('"callout"');
        expect(stored).toContain(P.open);
        expect(stored).not.toContain(OP.l3);
    });
});

describe('the home config\'s step', () => {
    const stored = () => (h.world.tables.settings.find((s) => s.key === 'wikiHomeConfig')!.value as { featuredPageIds: string[] }).featuredPageIds;

    it('an honest export and import by a lower-cleared importer keeps the featured pages they were never shown', async () => {
        const bundle = await exportWikiPages(org, IMPORTER());
        expect(bundle.wikiHomeConfig?.featuredPageIds).toEqual([P.open]);
        expect((await importWikiPages(bundle, 'skip', true, U.reader, org, IMPORTER())).homeConfigApplied).toBe(true);
        expect([...stored()].sort()).toEqual([...FEATURED].sort());
    });

    it('a bundle naming no featured page keeps those the importer may not read', async () => {
        await importWikiPages({ ...bundleOf('x'), pages: [], wikiHomeConfig: { featuredPageIds: [] } }, 'skip', true, U.reader, org, IMPORTER());
        expect(stored()).toEqual([P.l3, P.alpha]);
    });
});

// Round 2: a page's caveats travel with it. Each bundle page's markerNames are matched by name among the caveats the
// IMPORTER holds and written with the page in the same transaction; a name they do not hold and a name the org does not have
// are refused alike, before anything is read or written; an overwrite never strips a caveat.
describe('the caveats on a round trip', () => {
    const SECRET = 'NOFORN ONLY LINE';
    const HOLDER = () => viewer(org, { id: U.high, permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'], limitingMarkers: [{ id: MARK.noforn }] });
    const PLAIN = () => viewer(org, { id: U.owner });
    const caveatsOn = (id: string) => h.world.tables.wiki_page_limiting_markers.filter((m) => m.page_id === id).map((m) => Number(m.marker_id));
    const secretPage = () => {
        Object.assign(row(P.open), { classification_level: 1, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: SECRET }] }] } });
        h.world.tables.wiki_page_limiting_markers.push({ page_id: P.open, marker_id: MARK.noforn });
    };

    it('an honest export and import (new) by a holder keeps the caveat: a reader without it never reads the copy', async () => {
        secretPage();
        const bundle = await exportWikiPages(org, HOLDER());
        const page = bundle.pages.find((p) => p.id === P.open)!;
        expect(bundle.version).toBe(2);
        expect(page.caveats).toEqual([{ code: 'NOFORN', name: 'Noforn' }]);
        expect(await importWikiPages({ ...bundle, pages: [page] }, 'new', false, U.high, org, HOLDER())).toEqual({ inserted: 1, updated: 0, skipped: 0 });
        const copy = h.world.tables.wiki_pages.find((p) => p.id !== P.open && JSON.stringify(p.content).includes(SECRET))!;
        expect(caveatsOn(copy.id as string)).toEqual([MARK.noforn]);
        expect(await getWikiPageDetail(org, PLAIN(), copy.id)).toBeNull();
        expect(JSON.stringify((await getWikiPageDetail(org, HOLDER(), copy.id))?.content)).toContain(SECRET);
    });

    it('a caveat the importer does not hold and one the org does not have are refused alike, before anything is written', async () => {
        // The same file in two worlds: the org holds a caveat named Noforn (the importer does not), or it holds none so named.
        const answers: string[] = [];
        for (const orgHasIt of [true, false]) {
            for (const mode of ['new', 'skip', 'overwrite'] as const) {
                for (const version of [1, 2] as const) {
                    fresh();
                    if (!orgHasIt) h.world.tables.security_limiting_markers = h.world.tables.security_limiting_markers.filter((m) => m.id !== MARK.noforn);
                    const before = h.world.tables.wiki_pages.length;
                    const reads = h.world.requests.length;
                    const said = version === 2 ? { caveats: [{ code: 'NOFORN', name: 'Noforn' }], markerNames: undefined } : { markerNames: ['Noforn'] };
                    answers.push(await importWikiPages({ ...bundleOf('open-page', said), version }, mode, false, U.reader, org, IMPORTER())
                        .then(() => 'imported', (e: unknown) => `${(e as Error).constructor.name}: ${(e as Error).message}`));
                    expect(h.world.tables.wiki_pages.length).toBe(before);
                    // Nothing of the org's pages was read to answer it (the importer holds no caveat: nothing at all).
                    expect(h.world.requests.slice(reads).filter((r) => r.table === 'wiki_pages')).toEqual([]);
                }
            }
        }
        expect(new Set(answers)).toEqual(new Set([`SecurityDenial: ${wikiImportCaveatWords('NOFORN')}`, `SecurityDenial: ${wikiImportCaveatWords('Noforn')}`]));
        // Each file's words are the same in both worlds (v1 names it, v2 by its code).
        expect(answers.slice(0, 6)).toEqual(answers.slice(6));
    });

    it('an overwrite adds the bundle\'s caveats with the words and never strips one the page holds', async () => {
        // P.bound (no caveat) overwritten by a page marked NOFORN: it takes the caveat.
        row(P.bound).slug = 'bound-since';
        await importWikiPages(bundleOf('bound-since', { title: 'Bound since', markerNames: ['Noforn'] }), 'overwrite', false, U.high, org, HOLDER());
        expect(caveatsOn(P.bound)).toEqual([MARK.noforn]);
        // P.open (NOFORN) overwritten by a page with no caveat: it keeps NOFORN.
        secretPage();
        await importWikiPages(bundleOf('open-page', { title: 'Open page', classificationLevel: 1 }), 'overwrite', false, U.high, org, HOLDER());
        expect(caveatsOn(P.open)).toEqual([MARK.noforn]);
        expect(await getWikiPageDetail(org, PLAIN(), P.open)).toBeNull();
    });
});

// Bundle v2 and v1 both import; caveats re-applied by code, then name; links to pages of the file remapped, any other id
// the save's (live if readable here, else its words), a withheld node dropped; the home config's ids remapped to the
// pages the import landed them on, or dropped.
describe('Bundle v2, caveats by code, links and the home config remapped', () => {
    const SRC = (n: number) => `9c000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const HOLDER = () => viewer(org, { id: U.high, permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'], limitingMarkers: [{ id: MARK.noforn }] });
    const caveatsOn = (id: string) => h.world.tables.wiki_page_limiting_markers.filter((m) => m.page_id === id).map((m) => Number(m.marker_id));
    const titled = (title: string) => h.world.tables.wiki_pages.filter((p) => p.organization_id === org && p.title === title);
    const linksOf = (id: string) => h.world.tables.wiki_page_links.filter((l) => l.from_id === id).map((l) => ({ nid: l.nid, to_id: l.to_id, label: l.label }));
    const v2 = (pages: Array<Record<string, unknown>>, wikiHomeConfig: unknown = null): WikiExportBundle => ({
        version: 2, exportedAt: '2026-10-21T00:00:00Z', sourceOrg: { id: 'elsewhere', name: 'Elsewhere' }, wikiHomeConfig,
        pages: pages.map((p, n) => ({ id: SRC(n + 1), parentPageId: null, title: `Imported ${n + 1}`, slug: `imported-${n + 1}`, content: { type: 'doc', content: [] }, classificationLevel: 0, sortOrder: n, caveats: [], template: 'plain', ...p })),
    } as WikiExportBundle);
    const para = (...nodes: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: nodes }] });
    const link = (attrs: Record<string, unknown>) => ({ type: 'wikilink', attrs: { kind: 'page', ...attrs } });

    it('a caveat matches by its code first (whatever its name here), then by its name; a v1 bundle matches by name', async () => {
        await importWikiPages(v2([{ title: 'By code', caveats: [{ code: 'NOFORN', name: 'Renamed in the source' }] }]), 'new', false, U.high, org, HOLDER());
        await importWikiPages(v2([{ title: 'By name', caveats: [{ code: 'NO-SUCH-CODE', name: 'Noforn' }] }]), 'new', false, U.high, org, HOLDER());
        await importWikiPages({ ...bundleOf('v1-page', { title: 'By v1 name', markerNames: ['Noforn'] }), version: 1 }, 'new', false, U.high, org, HOLDER());
        for (const t of ['By code', 'By name', 'By v1 name']) expect(caveatsOn(titled(t)[0].id as string), t).toEqual([MARK.noforn]);
    });

    it('"Add as new" gives each copy a fresh slug of its title, whatever pages here hold the file\'s slug (readable or not)', async () => {
        for (const slug of ['open-page', 'operation-nightglass-doctrine', 'no-page-holds-this']) {
            fresh();
            await importWikiPages(v2([{ title: 'Probe', slug }]), 'new', false, U.reader, org, IMPORTER());
            expect(titled('Probe').map((p) => p.slug), slug).toEqual([expect.stringMatching(/^probe-[0-9a-f]{10}$/)]);
        }
    });

    it('one page naming a caveat the importer does not hold refuses the whole bundle: nothing is written', async () => {
        const before = h.world.tables.wiki_pages.length;
        await expect(importWikiPages(v2([{ title: 'Fine' }, { title: 'Not fine', caveats: [{ code: 'ALPHA', name: 'Alpha' }] }]), 'new', false, U.high, org, HOLDER()))
            .rejects.toThrow(wikiImportCaveatWords('ALPHA'));
        expect(h.world.tables.wiki_pages.length).toBe(before);
    });

    it('the template travels; a page the file links is remapped to the copy the import made, in either order', async () => {
        const r = await importWikiPages(v2([
            { title: 'Linker', content: para(link({ id: SRC(2), nid: 'nidToSecond', title: 'Second' }), link({ id: SRC(1), nid: 'nidToItself', title: 'Linker' })) },
            { title: 'Second', template: 'onboarding', content: para(link({ id: SRC(1), nid: 'nidBackFirst', title: 'Linker' })) },
        ]), 'new', false, U.reader, org, IMPORTER());
        expect(r).toEqual({ inserted: 2, updated: 0, skipped: 0 });
        const [linker] = titled('Linker');
        const [second] = titled('Second');
        expect(second.template).toBe('onboarding');
        expect(linker.template).toBe('plain');
        expect(linksOf(linker.id as string)).toEqual(expect.arrayContaining([
            { nid: 'nidToSecond', to_id: second.id, label: null }, { nid: 'nidToItself', to_id: linker.id, label: null },
        ]));
        expect(linksOf(second.id as string)).toEqual([{ nid: 'nidBackFirst', to_id: linker.id, label: null }]);
        expect(JSON.stringify(linker.content)).not.toContain(SRC(2));
        // Shown to a reader as live links to the copies.
        const shown = JSON.stringify((await getWikiPageDetail(org, IMPORTER(), linker.id))?.content);
        expect(shown).toContain(second.id as string);
    });

    it('in skip mode a link to a page the file names by a slug here goes to that page', async () => {
        await importWikiPages(v2([{ title: 'Points at open', content: para(link({ id: SRC(2), nid: 'nidToOpenPg', title: 'Open page' })) }, { slug: 'open-page', title: 'Open page' }]), 'skip', false, U.reader, org, IMPORTER());
        expect(linksOf(titled('Points at open')[0].id as string)).toEqual([{ nid: 'nidToOpenPg', to_id: P.open, label: null }]);
    });

    it('a link to a page the importer may not read, another org\'s and a missing one save alike, as red words; a withheld node is dropped', async () => {
        const bodies = [P.l3, P.foreign, P.missing].map((id) => para(link({ id, nid: 'nidTheLink1', title: 'Words of the link' }), link({ nid: 'nidWithheld' })));
        for (const [n, content] of bodies.entries()) await importWikiPages(v2([{ title: `Red ${n}`, content }]), 'new', false, U.reader, org, IMPORTER());
        const shapes = [0, 1, 2].map((n) => { const p = titled(`Red ${n}`)[0]; return { content: p.content, links: linksOf(p.id as string) }; });
        expect(shapes[1]).toEqual(shapes[0]);
        expect(shapes[2]).toEqual(shapes[0]);
        expect(shapes[0].links).toEqual([{ nid: 'nidTheLink1', to_id: null, label: 'Words of the link' }]);
        expect(JSON.stringify(shapes[0].content)).not.toContain('nidWithheld');
    });

    it('the home config\'s ids are remapped to the pages the import landed them on; one it cannot map is dropped', async () => {
        const r = await importWikiPages(v2([{ title: 'Start', template: 'onboarding' }, { title: 'Featured one' }, { slug: 'open-page', title: 'Open page' }],
            { featuredPageIds: [SRC(2), SRC(9), SRC(3)], startHerePageId: SRC(1), hideRecentlyUpdated: false }), 'skip', true, U.reader, org, IMPORTER());
        expect(r.homeConfigApplied).toBe(true);
        const value = h.world.tables.settings.find((s) => s.organization_id === org && s.key === 'wikiHomeConfig')!.value as { featuredPageIds: string[]; startHerePageId?: string };
        // The importer's list, remapped (the source's ids never stored), then the featured pages they were never shown.
        expect(value.featuredPageIds).toEqual([titled('Featured one')[0].id, P.open, P.l3, P.alpha]);
        expect(value.startHerePageId).toBe(titled('Start')[0].id);
        expect(JSON.stringify(value)).not.toContain('9c000000');
    });
});
