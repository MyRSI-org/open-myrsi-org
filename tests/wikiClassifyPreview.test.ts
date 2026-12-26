import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The classification preview: who could read a page at a level with these caveats. A count over the roster's own window
// (each member's clearance as the roster reads it, the lapse applied there: tests/clearanceLapseEveryRead.test.ts),
// Clients (the system Client ROLE ID) left out, member ids only to admin:user:manage_clearance, a cut or failed window
// answers no number (never a smaller one), caveats only this org's, every page id through the read gate first, and with
// a source and a target, how many readers of the source cannot open the target.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    roster: null as unknown,
    rosterReads: 0,
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/users.js', () => ({
    readRosterCountWindow: async () => { h.rosterReads++; return h.roster; },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, ROLE, MARK } from './fixtures/wikiWorldSeed';
import { readWikiClassifyPreview, WIKI_CLASSIFY_NAMES_MAX } from '../lib/db/wikiClassify';

let org: string;
const row = (id: number, level: number | null, roleId: number = ROLE.member) => ({ id, role_id: roleId, clearance_level: level === null ? null : { level } });
const window = (rows: unknown[], saturated = false) => ({ failed: false, rows, meta: { cap: 10_000, returned: rows.length, saturated, oldestIncludedAt: null } });

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
    h.rosterReads = 0;
    // 21..24 members at levels 0, 1, 3, 5; 25 a Client cleared to 5; 26 a member at 3 holding NOFORN.
    h.roster = window([row(21, null), row(22, 1), row(23, 3), row(24, 5), row(25, 5, ROLE.client), row(26, 3)]);
    h.world.tables.user_limiting_markers = [{ user_id: 26, marker_id: MARK.noforn }, { user_id: 25, marker_id: MARK.noforn }];
});

const writer = (over = {}) => viewer(org, { permissions: ['wiki:view', 'wiki:edit_page'], ...over });

describe('the count', () => {
    it('members who clear the level, Clients left out', async () => {
        expect(await readWikiClassifyPreview(org, writer(), { level: 3, caveatIds: [] })).toEqual({ kind: 'ok', preview: { readers: 3 } });
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [] })).toEqual({ kind: 'ok', preview: { readers: 5 } });
    });

    it('and hold every caveat named', async () => {
        expect(await readWikiClassifyPreview(org, writer(), { level: 3, caveatIds: [MARK.noforn] })).toEqual({ kind: 'ok', preview: { readers: 1 } });
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [MARK.noforn, MARK.alpha] })).toEqual({ kind: 'ok', preview: { readers: 0 } });
    });

    it('names (member ids for MemberChip) only to admin:user:manage_clearance; everyone else a count', async () => {
        const named = await readWikiClassifyPreview(org, writer({ permissions: ['wiki:view', 'wiki:edit_page', 'admin:user:manage_clearance'] }), { level: 3, caveatIds: [] });
        expect(named).toEqual({ kind: 'ok', preview: { readers: 3, memberIds: [23, 24, 26] } });
        const plain = await readWikiClassifyPreview(org, writer(), { level: 3, caveatIds: [] });
        expect(plain.kind === 'ok' && 'memberIds' in plain.preview).toBe(false);
    });

    it('names past the cap leave as a count', async () => {
        h.roster = window(Array.from({ length: WIKI_CLASSIFY_NAMES_MAX + 7 }, (_v, n) => row(1000 + n, 2)));
        const named = await readWikiClassifyPreview(org, writer({ permissions: ['wiki:view', 'wiki:edit_page', 'admin:user:manage_clearance'] }), { level: 1, caveatIds: [] });
        expect(named.kind === 'ok' && named.preview.memberIds?.length).toBe(WIKI_CLASSIFY_NAMES_MAX);
        expect(named.kind === 'ok' && named.preview.memberIdsMore).toBe(7);
    });
});

describe('honest results', () => {
    it('a cut roster window answers no number ("Couldn\'t count all members")', async () => {
        h.roster = window([row(22, 1)], true);
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [] })).toEqual({ kind: 'ok', preview: { readers: null, reason: 'cut' } });
    });

    it('a failed roster answers unavailable, never 0', async () => {
        h.roster = { failed: true };
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [] })).toEqual({ kind: 'ok', preview: { readers: null, reason: 'unavailable' } });
    });

    it('a failed caveat read answers unavailable, never a count that ignored the caveats', async () => {
        h.world.failOn = (t) => (t === 'user_limiting_markers' ? { code: '57014', message: 'timeout' } : null);
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [MARK.noforn] })).toEqual({ kind: 'ok', preview: { readers: null, reason: 'unavailable' } });
    });

    it('a Client role that cannot be placed answers unavailable (it would count Clients)', async () => {
        h.world.tables.roles = [];
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [] })).toEqual({ kind: 'ok', preview: { readers: null, reason: 'unavailable' } });
    });
});

describe('caveats and pages', () => {
    it('a caveat that is not this org\'s refuses, missing and foreign alike, before the roster is read', async () => {
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [MARK.foreign] })).toEqual({ kind: 'bad', message: 'Those caveats are not available.' });
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [424242] })).toEqual({ kind: 'bad', message: 'Those caveats are not available.' });
        expect(h.rosterReads).toBe(0);
    });

    it('with a source and a target: how many readers of the source cannot open the target (a count)', async () => {
        // Source: the open page (level 0); target: the source page (level 1). Readers of the open page: 21..24 and 26; of those, 21 cannot open level 1.
        const answer = await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [], sourcePageId: P.open, targetPageId: P.source });
        expect(answer).toEqual({ kind: 'ok', preview: { readers: 5, cannotOpenTarget: 1 } });
    });

    it('an unreadable page id answers gone and the roster is never read', async () => {
        expect(await readWikiClassifyPreview(org, writer(), { level: 0, caveatIds: [], sourcePageId: P.l3, targetPageId: P.open })).toEqual({ kind: 'gone' });
        expect(h.rosterReads).toBe(0);
    });
});
