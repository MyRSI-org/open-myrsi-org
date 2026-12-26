import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';

// =============================================================================
// wiki_page_stale, the out-of-date notice (lib/db/wikiMarks.ts). Pinned over the fake world and a model of the spine's two
// calls (tests/fixtures/wikiNoticeSpine.ts).
//   - the claim: claimed first, at most one notice a page a day however often readers flag or toggle, two flags at once
//     tell once, and a member still holding the open row is never told twice;
//   - the audience: the last editor and the starter, each only while a live member, not on the Client ROLE ID,
//     holding wiki:edit_page and reading the page by their stored clearance and caveats; never the flagger; else
//     nobody.
//   - every resolve path: checked (the checker), deleted, reclassified (a save, a caveat change, an import; the claim
//     cleared), the last flag withdrawn (the claim kept), and a recipient's own failed open (their row only).
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    spine: null as unknown as ReturnType<typeof import('./fixtures/wikiNoticeSpine').wikiNoticeSpine>,
    noEdit: new Set<number>(),
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Record<string, unknown>) => h.spine.resolveNotifications(i),
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, id: number, perm: string) => perm === 'wiki:edit_page' && !h.noEdit.has(id),
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, seedClearances, viewer, P, U, MARK, ROLE } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { markWikiPage, unmarkWikiPage, markWikiPageChecked, WIKI_STALE_TYPE, WIKI_STALE_SOURCE } from '../lib/db/wikiMarks';
import { getWikiPageDetail, updateWikiPage, deleteWikiPage, importWikiPages } from '../lib/db/wiki';

const FLAGGER = 19;
let org: string;
const page = (id: string) => h.world.tables.wiki_pages.find((p) => p.id === id)!;
const member = (id: number) => h.world.tables.users.find((u) => u.id === id)!;
const FLAG = () => viewer(org, { id: FLAGGER, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }, { id: MARK.noforn }] });
const OWNER = () => viewer(org, { id: U.owner, clearanceLevel: { level: 2 } });
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });
const flag = (who: ReturnType<typeof viewer>, id = P.open) => markWikiPage(org, who, who.id, { pageId: id, kind: 'stale' });
const unflag = (who: ReturnType<typeof viewer>, id = P.open) => unmarkWikiPage(org, who, who.id, { pageId: id, kind: 'stale' });
const notices = () => h.spine.calls.filter((c) => c.fn === 'notify').map((c) => c.args);
const told = () => notices().map((n) => (n.to as { users: number[] }).users);
const rowsOn = (id = P.open) => ((h.world.tables.notifications ?? []) as Row[]).filter((r) => r.source_id === id);
const resolvedBy = (id = P.open) => Object.fromEntries(rowsOn(id).map((r) => [r.user_id, r.resolved_by]));

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    org = newOrg();
    const rows = seedWiki(org);
    rows.users.push({ id: FLAGGER, organization_id: org, name: 'Flagger Nineteen', display_name: null, role_id: ROLE.member, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null });
    h.world = makeWorld(seedClearances(rows, org, { [U.reader]: 1, [U.owner]: 2, [U.high]: 3, [FLAGGER]: 3 }, { [U.high]: [MARK.alpha], [FLAGGER]: [MARK.alpha, MARK.noforn] }));
    h.spine = wikiNoticeSpine(() => h.world);
    h.noEdit = new Set();
    // P.open: started by High Fifteen, last edited by Owner Sixteen.
    Object.assign(page(P.open), { created_by_id: U.high, updated_by_id: U.owner });
});

describe('the claim: claimed first, at most one notice a page a day', () => {
    it('the first flag tells the page\'s people once; more flags and toggling tell nobody again within the day', async () => {
        await flag(FLAG());
        expect(told()).toEqual([[U.high, U.owner]]);
        expect(notices()[0]).toMatchObject({ kind: 'action', category: 'work', source: WIKI_STALE_SOURCE, sourceId: P.open, type: WIKI_STALE_TYPE });
        await flag(viewer(org));
        for (let i = 0; i < 3; i += 1) { await unflag(viewer(org)); await flag(viewer(org)); }
        expect(told()).toHaveLength(1);
        expect(h.spine.openFor(P.open)).toEqual([U.high, U.owner]);
    });

    it('two flags at once claim once', async () => {
        await Promise.all([flag(FLAG()), flag(viewer(org))]);
        expect(told()).toHaveLength(1);
    });

    it('a day later the claim is free again, but a member still holding the open row is not told twice', async () => {
        await flag(FLAG());
        vi.setSystemTime(new Date('2026-10-21T13:00:00.000Z'));
        await flag(viewer(org));
        expect(told()).toHaveLength(1);
        expect(page(P.open).stale_told_at).toBe('2026-10-21T13:00:00.000Z');
        expect(h.spine.openFor(P.open)).toEqual([U.high, U.owner]);
    });
});

describe('the audience: the last editor and the starter, each while they edit and read the page', () => {
    const tellsAfterFlag = async (): Promise<number[]> => { await flag(FLAG()); return told()[0] ?? []; };

    it('both, when both may edit and read it', async () => { expect(await tellsAfterFlag()).toEqual([U.high, U.owner]); });
    it('above one of them: only the one who reads it (the stored clearance)', async () => {
        page(P.open).classification_level = 3;
        expect(await tellsAfterFlag()).toEqual([U.high]);
    });
    it('under a caveat one of them lacks: only the one who holds it', async () => {
        h.world.tables.wiki_page_limiting_markers.push({ page_id: P.open, marker_id: MARK.alpha });
        expect(await tellsAfterFlag()).toEqual([U.high]);
    });
    it('without wiki:edit_page: not told', async () => {
        h.noEdit.add(U.owner);
        expect(await tellsAfterFlag()).toEqual([U.high]);
    });
    it('on the system Client ROLE ID: not told, whatever the role holds', async () => {
        member(U.owner).role_id = ROLE.client;
        expect(await tellsAfterFlag()).toEqual([U.high]);
    });
    it('departed: not told', async () => {
        member(U.owner).deleted_at = '2026-10-01T00:00:00.000Z';
        expect(await tellsAfterFlag()).toEqual([U.high]);
    });
    it('the flagger is never told of their own flag', async () => {
        page(P.open).updated_by_id = FLAGGER;
        expect(await tellsAfterFlag()).toEqual([U.high]);
    });
    it('a Client role that cannot be placed: nobody', async () => {
        h.world.tables.roles = [];
        await flag(FLAG());
        expect(told()).toEqual([]);
    });
    it('neither can: nobody is told and the page stays flagged for the home\'s Needs a person', async () => {
        Object.assign(page(P.open), { classification_level: 3, created_by_id: U.owner, updated_by_id: U.reader });
        await flag(FLAG());
        expect(told()).toEqual([]);
        expect(page(P.open).stale_count).toBe(1);
    });
});

describe('every resolve path', () => {
    it('Mark as checked: every inbox, by the checker; the claim cleared, so the next flag tells again', async () => {
        await flag(FLAG());
        await markWikiPageChecked(org, HIGH(), U.high, { pageId: P.open });
        expect(resolvedBy()).toEqual({ [U.high]: `user:${U.high}`, [U.owner]: `user:${U.high}` });
        await flag(FLAG());
        expect(told()).toHaveLength(2);
    });

    it('the page deleted: system:page_deleted', async () => {
        await flag(FLAG());
        await deleteWikiPage(P.open, org, HIGH());
        expect(resolvedBy()).toEqual({ [U.high]: 'system:page_deleted', [U.owner]: 'system:page_deleted' });
    });

    it('a save that moves the level: system:reclassified and the claim cleared; the flags stay, the next flag tells who still reads it', async () => {
        await flag(FLAG());
        await updateWikiPage(P.open, { overwrite: true, classificationLevel: 3 }, U.high, org, HIGH());
        expect(resolvedBy()).toEqual({ [U.high]: 'system:reclassified', [U.owner]: 'system:reclassified' });
        expect(page(P.open)).toMatchObject({ stale_told_at: null, stale_count: 1 });
        await flag(viewer(org, { id: FLAGGER, clearanceLevel: { level: 3 }, limitingMarkers: [] }));
        // Now level 3 and last edited by High (the save): the owner is neither its last editor nor able to read it.
        expect(told()).toEqual([[U.high, U.owner], [U.high]]);
    });

    it('a save that moves the caveats resolves; a save that moves neither does not', async () => {
        await flag(FLAG());
        await updateWikiPage(P.open, { overwrite: true, title: 'Open page renamed' }, U.high, org, HIGH());
        expect(h.spine.openFor(P.open)).toEqual([U.high, U.owner]);
        await updateWikiPage(P.open, { overwrite: true, markerIds: [MARK.alpha] }, U.high, org, HIGH());
        expect(h.spine.openFor(P.open)).toEqual([]);
        expect(resolvedBy()[U.owner]).toBe('system:reclassified');
    });

    it('an import that overwrites the page at another level: system:reclassified', async () => {
        await flag(FLAG());
        const IMPORTER = viewer(org, { id: U.high, permissions: ['wiki:view', 'wiki:add_page', 'wiki:edit_page'], clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }] });
        const res = await importWikiPages({
            version: 1, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null,
            pages: [{ id: 'b0', parentPageId: null, title: 'Open page', slug: String(page(P.open).slug), content: { type: 'doc', content: [] }, classificationLevel: 2, sortOrder: 0, markerNames: [] }],
        }, 'overwrite', false, U.high, org, IMPORTER);
        expect(res.updated).toBe(1);
        expect(resolvedBy()).toEqual({ [U.high]: 'system:reclassified', [U.owner]: 'system:reclassified' });
    });

    it('the last flag withdrawn: system:flags_withdrawn, the claim kept (flagging again tells nobody within the day)', async () => {
        await flag(FLAG());
        await flag(viewer(org));
        await unflag(viewer(org));
        expect(h.spine.openFor(P.open)).toEqual([U.high, U.owner]);
        await unflag(FLAG());
        expect(resolvedBy()).toEqual({ [U.high]: 'system:flags_withdrawn', [U.owner]: 'system:flags_withdrawn' });
        expect(page(P.open).stale_told_at).not.toBeNull();
        await flag(FLAG());
        expect(told()).toHaveLength(1);
    });

    it('a recipient\'s own open failing the read gate: their row only, system:no_longer_reader; the answer is the one 404', async () => {
        await flag(FLAG());
        page(P.open).classification_level = 3;
        expect(await getWikiPageDetail(org, OWNER(), P.open)).toBeNull();
        expect(resolvedBy()).toEqual({ [U.high]: null, [U.owner]: 'system:no_longer_reader' });
        // Another member's failed open touches nobody else's row.
        expect(await getWikiPageDetail(org, viewer(org), P.open)).toBeNull();
        expect(h.spine.openFor(P.open)).toEqual([U.high]);
    });

    it('a recipient\'s own open without wiki:edit_page: their row only, and they still read the page', async () => {
        await flag(FLAG());
        const opened = await getWikiPageDetail(org, viewer(org, { id: U.owner, clearanceLevel: { level: 2 }, permissions: ['wiki:view'] }), P.open);
        expect(opened?.id).toBe(P.open);
        expect(resolvedBy()).toEqual({ [U.high]: null, [U.owner]: 'system:no_longer_reader' });
        // An editor who reads it keeps theirs.
        await getWikiPageDetail(org, HIGH(), P.open);
        expect(h.spine.openFor(P.open)).toEqual([U.high]);
    });

    it('every notice is owed work on its subject, and every resolve names the type and the page', () => {
        // (Checked over the calls the cases above made; kept as its own case so a rename of either word fails here.)
        expect(WIKI_STALE_SOURCE).toBe('wiki_page');
        expect(WIKI_STALE_TYPE).toBe('wiki_page_stale');
    });
});

describe('the resolves name their subject and type', () => {
    it('each resolve call is scoped to the page and to wiki_page_stale', async () => {
        await flag(FLAG());
        await unflag(FLAG());
        await flag(FLAG());
        await markWikiPageChecked(org, HIGH(), U.high, { pageId: P.open });
        await getWikiPageDetail(org, viewer(org, { permissions: ['wiki:view'] }), P.open);
        const resolves = h.spine.calls.filter((c) => c.fn === 'resolve').map((c) => c.args);
        expect(resolves.length).toBeGreaterThanOrEqual(3);
        for (const r of resolves) expect(r).toMatchObject({ organizationId: org, source: WIKI_STALE_SOURCE, sourceId: P.open, types: [WIKI_STALE_TYPE] });
    });
});
