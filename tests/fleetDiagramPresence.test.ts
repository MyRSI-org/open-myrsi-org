// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// presence
// =============================================================================
// A fleet officer with a diagram open beats every 30 s; the answer is the OTHER claims within 90 s of live members
// holding fleet:manage, never one on the system Client ROLE ID (whatever the role was given), never the beater; end_edit
// takes the actor's own claim away and no one else's; the read gives editorIds to fleet:manage readers only; the clock
// prunes claims a day old. Nothing is broadcast.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    hook: { staleNode: null as string | null, staleAt: null as { col: number; row: number } | null },
    /** Who userHoldsPermission says holds fleet:manage (the Client among them: the role id decides, not the grant). */
    managers: new Set<number>(),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { diagramExt } = await import('./fixtures/fleetDiagramWorld');
    h.db = makeFleetDb(diagramExt(h.hook));
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => permission === 'fleet:manage' && h.managers.has(userId),
}));

const W = await import('./fixtures/fleetDiagramWorld');
const { ORG, M, A, DGM } = W;
const { refusalOf } = await import('./fixtures/fleetLoanWorld');
const { cache } = await import('../lib/cache');
const D = await import('../lib/db/fleetDiagrams');
const R = await import('../lib/db/fleetDiagramReads');
const { runFleetClock } = await import('../lib/db/sweeps/fleet');
const { createBackstop } = await import('../lib/cronBackstop');
const { DIAGRAM_PRESENCE_WINDOW_MS, DIAGRAM_PRESENCE_BEAT_MS } = await import('../lib/fleet/diagrams');

const T0 = Date.parse('2026-11-02T12:00:00.000Z');
const staff = (id: number) => ({ ...A.officer, id });
let diagramId = '';
const beat = (actorId: number, nowMs: number) => D.diagramHeartbeat({ organizationId: ORG, actor: staff(actorId), diagramId, nowMs });
const claims = () => h.db.tables.fleet_diagram_editors.filter((c) => c.diagram_id === diagramId).map((c) => c.user_id).sort();

beforeEach(async () => {
    W.seedDiagramWorld(h.db);
    cache.clear();
    h.managers = new Set([M.officer, M.admin, M.peer, M.client]);
    diagramId = (await D.createDiagram({ organizationId: ORG, actor: A.officer, name: 'Live', kind: 'task', from: 'blank' })).diagramId;
});

describe('the beat and the window', () => {
    it('the model is the wiki’s: a 30 s beat, a 90 s window', () => {
        expect(DIAGRAM_PRESENCE_BEAT_MS).toBe(30_000);
        expect(DIAGRAM_PRESENCE_WINDOW_MS).toBe(90_000);
    });

    it('a beat stamps the actor’s own claim and answers the others, never the beater', async () => {
        expect(await beat(M.officer, T0)).toEqual({ editorIds: [] });
        expect(await beat(M.admin, T0 + 1_000)).toEqual({ editorIds: [M.officer] });
        expect(await beat(M.officer, T0 + 2_000)).toEqual({ editorIds: [M.admin] });
        // One claim each: a second beat moves the stamp, never a second row.
        expect(claims()).toEqual([M.officer, M.admin].sort());
    });

    it('a claim older than 90 s is no editor; a fresh beat brings it back', async () => {
        await beat(M.admin, T0);
        expect((await beat(M.officer, T0 + DIAGRAM_PRESENCE_WINDOW_MS - 1_000)).editorIds).toEqual([M.admin]);
        expect((await beat(M.officer, T0 + DIAGRAM_PRESENCE_WINDOW_MS + 1_000)).editorIds).toEqual([]);
        await beat(M.admin, T0 + DIAGRAM_PRESENCE_WINDOW_MS + 2_000);
        expect((await beat(M.officer, T0 + DIAGRAM_PRESENCE_WINDOW_MS + 3_000)).editorIds).toEqual([M.admin]);
    });
});

describe('who is shown: fleet:manage, live, never the Client role by its id', () => {
    it('a claim of a member on the Client role is never shown, though their grants answer yes', async () => {
        h.db.tables.fleet_diagram_editors.push({ organization_id: ORG, diagram_id: diagramId, user_id: M.client, seen_at: new Date(T0).toISOString() });
        expect(h.managers.has(M.client)).toBe(true);
        expect((await beat(M.officer, T0 + 1_000)).editorIds).toEqual([]);
        // The same member off the Client role is shown: the role id decided it.
        h.db.tables.users.find((u) => u.id === M.client)!.role_id = 2;
        expect((await beat(M.officer, T0 + 2_000)).editorIds).toEqual([M.client]);
    });

    it('a claim of a member without fleet:manage, or one who left, is not shown', async () => {
        for (const id of [M.peer, M.gone]) h.db.tables.fleet_diagram_editors.push({ organization_id: ORG, diagram_id: diagramId, user_id: id, seen_at: new Date(T0).toISOString() });
        h.managers.delete(M.peer);
        h.managers.add(M.gone);
        expect((await beat(M.officer, T0 + 1_000)).editorIds).toEqual([]);
        h.managers.add(M.peer);
        expect((await beat(M.officer, T0 + 2_000)).editorIds).toEqual([M.peer]);
    });

    it('the Client role unplaced shows nobody (fail closed)', async () => {
        await beat(M.admin, T0);
        h.db.tables.roles = h.db.tables.roles.filter((r) => r.organization_id !== ORG);
        cache.clear();
        expect((await beat(M.officer, T0 + 1_000)).editorIds).toEqual([]);
    });
});

describe('end_edit, the gates and the read', () => {
    it('end_edit takes the actor’s own claim away and no one else’s', async () => {
        await beat(M.officer, T0);
        await beat(M.admin, T0);
        expect(await D.endDiagramEdit({ organizationId: ORG, actor: staff(M.officer), diagramId })).toEqual({ ended: true });
        expect(claims()).toEqual([M.admin]);
    });

    it('a member without fleet:manage may neither beat nor end; another org’s diagram is the ONE not found', async () => {
        for (const p of [
            D.diagramHeartbeat({ organizationId: ORG, actor: A.owner, diagramId }),
            D.endDiagramEdit({ organizationId: ORG, actor: A.owner, diagramId }),
        ]) expect(await refusalOf(p)).toMatchObject({ kind: 'security', words: 'Only fleet staff can draw diagrams.' });
        for (const p of [
            D.diagramHeartbeat({ organizationId: ORG, actor: A.officer, diagramId: DGM.other }),
            D.endDiagramEdit({ organizationId: ORG, actor: A.officer, diagramId: DGM.other }),
        ]) expect(await refusalOf(p)).toMatchObject({ kind: 'security', words: 'Diagram not found.' });
        expect(h.db.tables.fleet_diagram_editors).toHaveLength(0);
        expect(h.db.emits.filter((e) => e.event === 'fleet_update' && (e.payload as { diagramId?: string }).diagramId === DGM.other)).toHaveLength(0);
    });

    it('the read gives editorIds to fleet:manage readers only', async () => {
        await beat(M.admin, Date.now());
        const officer = await R.readDiagram(ORG, A.officer, diagramId);
        expect(officer?.editors).toEqual({ status: 'ok', ids: [M.admin] });
        const viewer = await R.readDiagram(ORG, A.owner, diagramId);
        expect(viewer).not.toBeNull();
        expect(viewer).not.toHaveProperty('editors');
    });

    it('the clock prunes claims a day old and leaves the rest', async () => {
        h.db.tables.fleet_diagram_editors.push(
            { organization_id: ORG, diagram_id: diagramId, user_id: M.admin, seen_at: new Date(Date.now() - 25 * 3_600_000).toISOString() },
            { organization_id: ORG, diagram_id: diagramId, user_id: M.officer, seen_at: new Date(Date.now() - 60_000).toISOString() },
        );
        // A fresh process's prune memory (the prune is hourly), so the pin holds whatever ran before it.
        const result = await runFleetClock(Date.now(), { presencePrune: createBackstop(3600) });
        expect(result.presencePruned).toBe(1);
        expect(claims()).toEqual([M.officer]);
    });
});
