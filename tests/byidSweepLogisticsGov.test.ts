import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Each writer runs against the PostgREST-shaped fake holding two orgs, A (the caller's) and B: a missing id and another
// org's id get the SAME answer (the one 404, its words), nothing of B's changes, and nothing is signalled; the caller's own
// row is written as before. Fleet's two live in tests/fleetServer.test.ts (its world).
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { archiveWarehouseCatalogItem } from '../lib/db/warehouse';
import { deleteCatalogItem, updateInventoryItem } from '../lib/db/quartermaster';
import { updateGovernmentBranch, updateGovernmentPosition, removePositionHolder } from '../lib/db/government/structure';
import { startLegislationDebate, startLegislationVote, startMotionVote, deleteLegislationComment, vetoLegislation, DEBATE_WORDS } from '../lib/db/government/legislation';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { RenderableDenial } from '../lib/errors';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const ADMIN_A = 11;
const MEMBER_B = 21;
const MISSING = 987654;
const GOV_ADMIN = { id: ADMIN_A, permissions: ['gov:manage', 'gov:admin'] };

const seed = (): Record<string, Row[]> => ({
    organizations: [{ id: A, name: 'A', slug: 'a', features: {}, owner_id: null }, { id: B, name: 'B', slug: 'b', features: {}, owner_id: null }],
    users: [
        { id: ADMIN_A, organization_id: A, name: 'Admin A', role_id: 1, deleted_at: null },
        { id: MEMBER_B, organization_id: B, name: 'Member B', role_id: 2, deleted_at: null },
    ],
    warehouse_catalog: [
        { id: 701, organization_id: A, name: 'Ore', archived_at: null },
        { id: 801, organization_id: B, name: 'Ore', archived_at: null },
    ],
    warehouse_stock: [],
    quartermaster_catalog: [
        { id: 702, organization_id: A, name: 'Medpen', source: 'custom' },
        { id: 802, organization_id: B, name: 'Medpen', source: 'custom' },
        { id: 902, organization_id: null, name: 'Platform rifle', source: 'platform' },
    ],
    quartermaster_inventory: [
        { id: 703, organization_id: A, catalog_id: 902, custom_name: null, notes: 'a' },
        { id: 803, organization_id: B, catalog_id: 802, custom_name: null, notes: 'b' },
    ],
    quartermaster_levels: [],
    government_branches: [{ id: 711, organization_id: A, name: 'Senate' }, { id: 811, organization_id: B, name: 'Council' }],
    government_positions: [
        { id: 712, organization_id: A, branch_id: 711, name: 'Senator', fill_method: 'Appointed', can_vote_legislation: true, can_veto_legislation: true, permissions_granted: [], archived_at: null },
        { id: 812, organization_id: B, branch_id: 811, name: 'Councillor', fill_method: 'Appointed', can_vote_legislation: true, permissions_granted: [], archived_at: null },
    ],
    government_position_holders: [
        { id: 713, organization_id: A, position_id: 712, user_id: ADMIN_A, ended_at: null, end_reason: null, term_ends_at: null },
        { id: 813, organization_id: B, position_id: 812, user_id: MEMBER_B, ended_at: null, end_reason: null, term_ends_at: null },
    ],
    government_legislation: [
        { id: 714, organization_id: A, title: 'Proposed A', status: 'Proposed' },
        { id: 715, organization_id: A, title: 'Passed A', status: 'Passed' },
        { id: 814, organization_id: B, title: 'Proposed B', status: 'Proposed' },
        { id: 815, organization_id: B, title: 'Passed B', status: 'Passed' },
    ],
    government_legislation_comments: [
        { id: 716, organization_id: A, legislation_id: 714, user_id: ADMIN_A, content: 'a' },
        { id: 816, organization_id: B, legislation_id: 814, user_id: MEMBER_B, content: 'b' },
    ],
    government_motions: [
        { id: 717, organization_id: A, title: 'Open A', status: 'Open', restricted_to_position_ids: null },
        { id: 718, organization_id: A, title: 'Passed A', status: 'Passed', restricted_to_position_ids: null },
        { id: 817, organization_id: B, title: 'Open B', status: 'Open', restricted_to_position_ids: null },
    ],
    settings: [],
    notifications: [],
});

beforeEach(() => {
    h.world = makeWorld(seed());
    resetRealtimeCapture();
});

type Answer = 'ok' | { status: number; words: string };
const answer = (p: Promise<unknown>): Promise<Answer> => p.then(() => 'ok' as const, (e: unknown) => ({
    status: e instanceof RenderableDenial ? e.httpStatus : 500,
    words: (e as Error).message,
}));
const GONE: Answer = { status: 404, words: RECORD_GONE_WORDS };
const row = (table: string, id: unknown) => (h.world.tables[table] ?? []).find((r) => String(r.id) === String(id));
const snapshot = (table: string, id: unknown) => JSON.stringify(row(table, id) ?? null);
const signals = () => capturedRealtimeSignals().length;

describe('edits and deletes answer success only for a row of this org', () => {
    const cases: Array<{ name: string; table: string; own: number; foreign: number; run: (id: never) => Promise<unknown> }> = [
        { name: 'warehouse:archive_catalog_item', table: 'warehouse_catalog', own: 701, foreign: 801, run: (id) => archiveWarehouseCatalogItem(A, id, true) },
        { name: 'qm:update_inventory', table: 'quartermaster_inventory', own: 703, foreign: 803, run: (id) => updateInventoryItem(A, { id, notes: 'N' } as never) },
        { name: 'gov:update_branch', table: 'government_branches', own: 711, foreign: 811, run: (id) => updateGovernmentBranch(id, { name: 'N' }, A) },
        { name: 'gov:update_position', table: 'government_positions', own: 712, foreign: 812, run: (id) => updateGovernmentPosition(id, { name: 'N' }, A, GOV_ADMIN) },
        { name: 'gov:delete_legislation_comment', table: 'government_legislation_comments', own: 716, foreign: 816, run: (id) => deleteLegislationComment(id, A) },
        { name: 'gov:start_legislation_debate', table: 'government_legislation', own: 714, foreign: 814, run: (id) => startLegislationDebate(id, A) },
    ];
    for (const c of cases) {
        it(`${c.name}: B's id and a missing id get the one 404, nothing of B's changes and nothing is signalled; A's own is written`, async () => {
            const before = snapshot(c.table, c.foreign);
            const foreign = await answer(c.run(c.foreign as never));
            expect(foreign).toEqual(GONE);
            expect(await answer(c.run(MISSING as never))).toEqual(foreign);
            expect(snapshot(c.table, c.foreign)).toBe(before);
            expect(signals()).toBe(0);
            const own = snapshot(c.table, c.own);
            expect(await answer(c.run(c.own as never))).toBe('ok');
            expect(snapshot(c.table, c.own)).not.toBe(own);
            expect(signals()).toBeGreaterThan(0);
        });
    }

    it('qm:delete_catalog_item: B\'s item, a platform item and a missing id get the one 404 before anything is written; A\'s line on the platform item keeps its name and link', async () => {
        const foreign = await answer(deleteCatalogItem(A, 802));
        expect(foreign).toEqual(GONE);
        expect(await answer(deleteCatalogItem(A, 902))).toEqual(foreign);
        expect(await answer(deleteCatalogItem(A, MISSING))).toEqual(foreign);
        expect(row('quartermaster_inventory', 703)).toMatchObject({ catalog_id: 902, custom_name: null });
        expect(row('quartermaster_catalog', 802)).toBeDefined();
        expect(h.world.requests.filter((r) => r.calls.some((c) => c[0] === 'update' || c[0] === 'delete'))).toEqual([]);
        expect(signals()).toBe(0);
    });

    it('gov:remove_holder: B\'s seat and a missing one get the one 404, B\'s seat stays live, nothing is signalled', async () => {
        const foreign = await answer(removePositionHolder(813, 'removed', A, GOV_ADMIN));
        expect(foreign).toEqual(GONE);
        expect(await answer(removePositionHolder(MISSING, 'removed', A, GOV_ADMIN))).toEqual(foreign);
        expect(row('government_position_holders', 813)).toMatchObject({ ended_at: null, end_reason: null });
        expect(signals()).toBe(0);
    });

    it('gov:start_legislation_vote and gov:start_motion_vote: B\'s and a missing id get the one 404; A\'s past its state is still null; A\'s own opens', async () => {
        const bill = await answer(startLegislationVote(814, A));
        expect(bill).toEqual(GONE);
        expect(await answer(startLegislationVote(MISSING, A))).toEqual(bill);
        expect(row('government_legislation', 814)).toMatchObject({ status: 'Proposed' });
        expect(await startLegislationVote(715, A)).toBeNull();
        const motion = await answer(startMotionVote(817, A, 24));
        expect(motion).toEqual(GONE);
        expect(await answer(startMotionVote(MISSING, A, 24))).toEqual(motion);
        expect(row('government_motions', 817)).toMatchObject({ status: 'Open' });
        expect(await startMotionVote(718, A, 24)).toBeNull();
        expect(signals()).toBe(0);
        expect(await startLegislationVote(714, A)).toMatchObject({ id: 714, status: 'Voting' });
        expect(await startMotionVote(717, A, 24)).toMatchObject({ id: 717, status: 'Voting' });
        expect(signals()).toBeGreaterThan(0);
    });

    // The veto and the debate opener, the sweep's follow-ups.
    it('gov:veto_legislation: B\'s Passed bill and a missing id get the one 404, B\'s bill stays Passed; A\'s bill that is not Passed is still null; nothing is signalled', async () => {
        const vetoB = await answer(vetoLegislation(815, ADMIN_A, 'No.', A));
        expect(vetoB).toEqual(GONE);
        expect(await answer(vetoLegislation(MISSING, ADMIN_A, 'No.', A))).toEqual(vetoB);
        expect(row('government_legislation', 815)).toMatchObject({ status: 'Passed' });
        expect(await vetoLegislation(714, ADMIN_A, 'No.', A)).toBeNull();
        expect(row('government_legislation', 714)).toMatchObject({ status: 'Proposed' });
        expect(signals()).toBe(0);
    });

    it('gov:start_legislation_debate on A\'s bill past Proposed: refused in the state words, nothing written or signalled', async () => {
        const before = snapshot('government_legislation', 715);
        expect(await answer(startLegislationDebate(715, A))).toEqual({ status: 409, words: DEBATE_WORDS.notProposed });
        expect(snapshot('government_legislation', 715)).toBe(before);
        expect(signals()).toBe(0);
    });
});
