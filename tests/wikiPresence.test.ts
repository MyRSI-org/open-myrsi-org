import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Editor presence (lib/db/wikiDrafts.ts; `wiki:edit_heartbeat`, `wiki:end_edit`).
//   - the heartbeat asks wiki:edit_page and the page's gate (missing, another org's and unreadable answer alike), stamps
//     the member's own claim and answers the OTHER live claims of members who may edit and read the page: a live member,
//     not on the system Client ROLE ID, holding wiki:edit_page, reading it (their stored clearance, every caveat held);
//   - the TTL: a claim older than 90 seconds is not read;
//   - ending the edit removes the member's own claim alone;
//   - nothing is broadcast.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    broadcasts: [] as unknown[],
    editors: [] as number[],
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    broadcastToOrg: (...a: unknown[]) => { h.broadcasts.push(a); },
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, id: number, perm: string) => perm === 'wiki:edit_page' && h.editors.includes(id),
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, seedClearances, viewer, P, U, MARK } from './fixtures/wikiWorldSeed';
import { heartbeatWikiEdit, endWikiEdit, readWikiEditors, WIKI_EDIT_CLAIM_LIVE_MS, WIKI_EDITOR_PERMISSION_WORDS } from '../lib/db/wikiDrafts';
import { WIKI_WRITE_GONE_WORDS } from '../lib/db/wikiGate';

const NOW = Date.parse('2026-10-21T12:00:00.000Z');
const KEEPER = 18;
let org: string;
const LOW = () => viewer(org);
const said = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => `${(e as Error).constructor.name}: ${(e as Error).message}`);
const claim = (pageId: string, user: number, agoMs: number): Row => ({ organization_id: org, page_id: pageId, user_id: user, heartbeat_at: new Date(NOW - agoMs).toISOString() });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    org = newOrg();
    const rows = seedWiki(org);
    rows.users.push({ id: KEEPER, organization_id: org, name: 'Keeper', display_name: null, role_id: 902, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null });
    // Stored clearances: the reader 1, high 3, the owner 2, the keeper 1 holding Alpha; the Client and the departed 3.
    seedClearances(rows, org, { [U.reader]: 1, [U.high]: 3, [U.owner]: 2, [KEEPER]: 1, [U.client]: 3, [U.departed]: 3 }, { [KEEPER]: [MARK.alpha], [U.high]: [] });
    rows.wiki_page_edit_claims = [];
    h.world = makeWorld(rows);
    h.broadcasts = [];
    h.editors = [U.reader, U.high, U.owner, KEEPER, U.client, U.departed];
});
afterEach(() => { vi.useRealTimers(); });
const claims = () => (h.world.tables.wiki_page_edit_claims as Row[]).map((c) => `${String(c.page_id).slice(-2)}:${String(c.user_id)}`).sort();

describe('who the heartbeat answers: members who may edit and read the page', () => {
    it('a live member reading it is shown; the Client, the departed, one who may not read it and one without wiki:edit_page are not', async () => {
        h.world.tables.wiki_page_edit_claims.push(
            claim(P.source, U.high, 10_000), claim(P.source, U.client, 10_000), claim(P.source, U.departed, 10_000), claim(P.source, U.owner, 10_000),
        );
        // P.source is level 1: high (3) and the owner (2) read it; take the owner's wiki:edit_page away.
        h.editors = h.editors.filter((id) => id !== U.owner);
        const answer = await heartbeatWikiEdit(org, LOW(), U.reader, { pageId: P.source });
        expect(answer).toEqual({ editorIds: [U.high] });
        expect(claims()).toContain(`01:${U.reader}`);
        // On a caveated page: the keeper (Alpha) reads it; high (no Alpha) does not.
        h.world.tables.wiki_pages.find((p) => p.id === P.alpha)!.classification_level = 0;
        h.world.tables.wiki_page_edit_claims.push(claim(P.alpha, U.high, 5_000), claim(P.alpha, KEEPER, 5_000));
        const keeper = viewer(org, { id: KEEPER, limitingMarkers: [{ id: MARK.alpha }] });
        expect(await readWikiEditors(org, keeper, P.alpha)).toEqual({ editorIds: [] });
        const alphaHigh = viewer(org, { id: U.reader, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });
        expect(await readWikiEditors(org, alphaHigh, P.alpha)).toEqual({ editorIds: [KEEPER] });
        expect(h.broadcasts).toEqual([]);
    });

    it('a level-3 page: only members cleared for it are shown, to a member cleared for it', async () => {
        h.world.tables.wiki_page_edit_claims.push(claim(P.l3, U.high, 1_000), claim(P.l3, U.owner, 1_000));
        const cleared = viewer(org, { id: U.owner, clearanceLevel: { level: 3 } });
        expect(await readWikiEditors(org, cleared, P.l3)).toEqual({ editorIds: [U.high] });
    });
});

describe('the TTL: a claim older than 90 seconds is not read', () => {
    it('89 seconds is live, 91 is not', async () => {
        expect(WIKI_EDIT_CLAIM_LIVE_MS).toBe(90_000);
        h.world.tables.wiki_page_edit_claims.push(claim(P.source, U.high, 89_000), claim(P.source, U.owner, 91_000));
        expect(await readWikiEditors(org, LOW(), P.source)).toEqual({ editorIds: [U.high] });
        vi.setSystemTime(NOW + 2_000);
        expect(await readWikiEditors(org, LOW(), P.source)).toEqual({ editorIds: [] });
        // A heartbeat brings a member back.
        await heartbeatWikiEdit(org, viewer(org, { id: U.owner, clearanceLevel: { level: 2 } }), U.owner, { pageId: P.source });
        expect(await readWikiEditors(org, LOW(), P.source)).toEqual({ editorIds: [U.owner] });
    });
});

describe('the gate, and ending the edit', () => {
    it('missing, another org\'s and unreadable pages answer alike, nothing written; no wiki:edit_page is refused', async () => {
        const gone = [];
        for (const pageId of [P.l3, P.foreign, P.missing, 'nope']) {
            gone.push(await said(heartbeatWikiEdit(org, LOW(), U.reader, { pageId })));
            gone.push(await said(endWikiEdit(org, LOW(), U.reader, { pageId })));
            expect(await readWikiEditors(org, LOW(), pageId)).toBeNull();
        }
        expect(new Set(gone)).toEqual(new Set([`SecurityDenial: ${WIKI_WRITE_GONE_WORDS}`]));
        const reader = viewer(org, { permissions: ['wiki:view'] });
        expect(await said(heartbeatWikiEdit(org, reader, U.reader, { pageId: P.open }))).toBe(`SecurityDenial: ${WIKI_EDITOR_PERMISSION_WORDS}`);
        expect(await readWikiEditors(org, reader, P.open)).toBeNull();
        expect(claims()).toEqual([]);
    });

    it('ending the edit removes the member\'s own claim alone; nothing is broadcast', async () => {
        h.world.tables.wiki_page_edit_claims.push(claim(P.open, U.high, 1_000));
        await heartbeatWikiEdit(org, LOW(), U.reader, { pageId: P.open });
        expect(claims()).toEqual([`02:${U.high}`, `02:${U.reader}`].sort());
        await endWikiEdit(org, LOW(), U.reader, { pageId: P.open });
        expect(claims()).toEqual([`02:${U.high}`]);
        expect(h.broadcasts).toEqual([]);
    });
});
