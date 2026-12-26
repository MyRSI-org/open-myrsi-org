import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The dossier's Cited by (lib/db/wikiCitedBy.ts readWikiCitedBy): the wiki pages holding a live link to the subject that THIS
// reader may read, the gate in the query, at most 10, the most recently updated first. A page they may not read is dropped in
// the server and leaves nothing behind: the answer is the same as if it did not exist (no count, no place, no meta). A reader
// who does not read the Wiki (no wiki:view, the Wiki off, a Client by the role id) gets null and nothing is read. The
// subject's own gate coming first is dossierCitedByGate.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, MARK, OTHER, ROLE, SUBJ, U } from './fixtures/wikiWorldSeed';
import { readWikiCitedBy, WIKI_CITED_BY_MAX } from '../lib/db/wikiCitedBy';

const ID = (n: number) => `c1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const day = (d: number) => `2026-07-${String(d).padStart(2, '0')}T00:00:00.000Z`;
let org: string;
let nextLink = 500;
const pageRow = (id: string, title: string, level: number, updatedAt: string, orgId?: string): Row => ({
    id, organization_id: orgId ?? org, parent_page_id: null, title, slug: `s-${id.slice(-4)}`, content: { type: 'doc', content: [] }, classification_level: level,
    sort_order: 0, created_by_id: U.high, updated_by_id: U.high, created_at: '2026-01-01T00:00:00.000Z', updated_at: updatedAt, menu_structure_locked: false,
    template: 'reference', doctrine_status: null, summary: null, cover_image_url: null, facts: [], checked_at: null, checked_by_id: null, reading_minutes: null,
    excerpt: '', word_count: 0, helped_count: 0, stale_count: 0, stale_told_at: null, search_tsv: null,
});
const cite = (from: string, to: string | null, extra: Row = {}, orgId?: string): Row => ({
    id: nextLink++, organization_id: orgId ?? org, from_kind: 'page', from_page_id: from, from_id: from, nid: `nidC${nextLink}x`, to_kind: 'subject', to_id: to,
    label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z', ...extra,
});

const READER = () => viewer(org);
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });
const ABOVE = ID(901); const CAVEAT = ID(902); const OTHER_SUBJECT = ID(903); const FOREIGN = ID(904); const TWICE = ID(905);

/** `readable` open pages citing the subject (day 1, 2, …) and one citing it twice; unless `bare`, the rows a level-1 reader may not see or that do not cite it. */
function seed(readable: number, opts: { bare?: boolean; wikiOff?: boolean } = {}) {
    org = newOrg();
    nextLink = 500;
    const rows = seedWiki(org);
    if (opts.wikiOff) (rows.organizations[0].features as Record<string, unknown>).wiki = { enabled: false };
    for (let i = 1; i <= readable; i++) {
        rows.wiki_pages.push(pageRow(ID(i), `Open ${i}`, 0, day(i)));
        rows.wiki_page_links.push(cite(ID(i), SUBJ.open));
    }
    rows.wiki_pages.push(pageRow(TWICE, 'Cites it twice', 0, day(26)));
    rows.wiki_page_links.push(cite(TWICE, SUBJ.open), cite(TWICE, SUBJ.open));
    if (!opts.bare) {
        // Newer than every open page, so a cut taken before the gate would put them in the ten.
        rows.wiki_pages.push(
            pageRow(ABOVE, 'Above the reader', 3, day(28)), pageRow(CAVEAT, 'Under a caveat', 0, day(29)),
            pageRow(OTHER_SUBJECT, 'Another subject', 0, day(27)), pageRow(FOREIGN, 'Their page', 0, day(30), OTHER),
        );
        rows.wiki_page_limiting_markers.push({ page_id: CAVEAT, marker_id: MARK.alpha });
        rows.wiki_page_links.push(
            cite(ABOVE, SUBJ.open), cite(CAVEAT, SUBJ.open), cite(OTHER_SUBJECT, SUBJ.hidden), cite(FOREIGN, SUBJ.open, {}, OTHER),
            // A red link (no target) and a page link to a page: neither cites the subject.
            cite(ID(1), null, { to_kind: 'page', label: 'A red link' }),
        );
    }
    h.world = makeWorld(rows);
}

beforeEach(() => seed(2));

describe('readable only, newest first, at most 10', () => {
    it('a level-1 reader: the open pages citing the subject, newest first; above, caveated, another subject\'s and another org\'s absent', async () => {
        const out = await readWikiCitedBy(org, READER(), SUBJ.open);
        expect(out).toEqual({
            pages: [
                { kind: 'page', id: TWICE, title: 'Cites it twice', template: 'reference', updatedAt: day(26) },
                { kind: 'page', id: ID(2), title: 'Open 2', template: 'reference', updatedAt: day(2) },
                { kind: 'page', id: ID(1), title: 'Open 1', template: 'reference', updatedAt: day(1) },
            ],
            meta: { cap: WIKI_CITED_BY_MAX, returned: 3, saturated: false, oldestIncludedAt: day(1) },
        });
    });

    it('a reader who clears them reads the classified and caveated pages too', async () => {
        const out = await readWikiCitedBy(org, HIGH(), SUBJ.open);
        expect(out?.pages.map((p) => p.id)).toEqual([CAVEAT, ABOVE, TWICE, ID(2), ID(1)]);
    });

    it('cuts at 10, the newest ten readable pages, taken after the gate; the meta says the read was cut', async () => {
        seed(14);
        const out = await readWikiCitedBy(org, READER(), SUBJ.open);
        expect(WIKI_CITED_BY_MAX).toBe(10);
        expect(out?.pages.map((p) => p.id)).toEqual([TWICE, ...[14, 13, 12, 11, 10, 9, 8, 7, 6].map(ID)]);
        expect(out?.meta).toEqual({ cap: 10, returned: 10, saturated: true, oldestIncludedAt: day(6) });
    });
});

describe('uncounted: a page the reader may not read leaves nothing behind', () => {
    it.each([[2], [14]])('with %i open pages, the answer is the one a world without the unreadable pages gives', async (n) => {
        seed(n);
        const withThem = await readWikiCitedBy(org, READER(), SUBJ.open);
        seed(n, { bare: true });
        expect(await readWikiCitedBy(org, READER(), SUBJ.open)).toEqual(withThem);
        expect(Object.keys(withThem ?? {}).sort()).toEqual(['meta', 'pages']);
        expect(JSON.stringify(withThem)).not.toMatch(/Above the reader|Under a caveat|Their page|withheld/);
        expect(withThem?.meta.returned).toBe(withThem?.pages.length);
    });

    it('the gate is in the query: the cut is asked of the database over readable pages, never trimmed after', async () => {
        await readWikiCitedBy(org, READER(), SUBJ.open);
        const reads = h.world.reads('wiki_pages');
        expect(reads).toHaveLength(1);
        expect(reads[0].calls).toEqual(expect.arrayContaining([['limit', 10], ['eq', 'organization_id', org], ['eq', 'inbound.to_kind', 'subject'], ['eq', 'inbound.to_id', SUBJ.open]]));
        expect(reads[0].calls.some(([verb, arg]) => verb === 'or' && String(arg).includes('classification_level.lte.1'))).toBe(true);
    });
});

describe('a reader who does not read the Wiki gets null, and nothing is read', () => {
    it.each([
        ['no wiki:view', () => viewer(org, { permissions: ['intel:view'] }), {}],
        ['a Client (the role id)', () => viewer(org, { id: U.client, roleId: ROLE.client }), {}],
        ['the Wiki switched off', () => READER(), { wikiOff: true }],
    ] as const)('%s', async (_why, who, opts) => {
        seed(2, opts);
        expect(await readWikiCitedBy(org, who(), SUBJ.open)).toBeNull();
        expect(h.world.reads('wiki_pages')).toEqual([]);
        expect(h.world.reads('wiki_page_links')).toEqual([]);
    });

    it('no reader at all is null; no org throws', async () => {
        expect(await readWikiCitedBy(org, null, SUBJ.open)).toBeNull();
        await expect(readWikiCitedBy('', READER(), SUBJ.open)).rejects.toThrow('organizationId is required');
    });
});
