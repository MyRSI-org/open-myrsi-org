import { describe, it, expect, vi, beforeEach } from 'vitest';

// Government's by-id writes on a bill or motion that is gone: a veto, a bill's vote concluded or a motion closed on a
// missing or another org's id answers the ONE 404 (its words, one audit record of ids only), nothing written and nothing
// signalled; a bill of ours not Passed still vetoes to null; the clock closing a missing motion answers null, no audit.
// Opening debate on a bill of ours already past Proposed signals nothing (nothing moved); on a Proposed one it moves and
// signals.

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { vetoLegislation, concludeLegislationVote, closeMotion, startLegislationDebate } from '../lib/db/government/legislation';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { RenderableDenial } from '../lib/errors';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const ADMIN_A = 11;
const MEMBER_B = 21;
const MISSING = 987654;

const seed = (): Record<string, Row[]> => ({
    organizations: [{ id: A, name: 'A', slug: 'a', features: {}, owner_id: null }, { id: B, name: 'B', slug: 'b', features: {}, owner_id: null }],
    users: [
        { id: ADMIN_A, organization_id: A, name: 'Admin A', role_id: 1, deleted_at: null },
        { id: MEMBER_B, organization_id: B, name: 'Member B', role_id: 2, deleted_at: null },
    ],
    government_branches: [{ id: 711, organization_id: A, name: 'Senate', archived_at: null }, { id: 811, organization_id: B, name: 'Council', archived_at: null }],
    government_positions: [
        { id: 712, organization_id: A, branch_id: 711, name: 'Chancellor', fill_method: 'Appointed', can_vote_legislation: false, can_propose_legislation: false, can_veto_legislation: true, can_call_elections: false, can_issue_orders: false, can_judge: false, permissions_granted: [], archived_at: null },
    ],
    government_position_holders: [
        { id: 713, organization_id: A, position_id: 712, user_id: ADMIN_A, ended_at: null, end_reason: null, term_ends_at: null },
    ],
    government_legislation: [
        { id: 714, organization_id: A, title: 'Proposed A', status: 'Proposed', parent_legislation_id: null, parent_action: null },
        { id: 715, organization_id: A, title: 'Passed A', status: 'Passed', parent_legislation_id: null, parent_action: null },
        { id: 716, organization_id: A, title: 'Voting A', status: 'Voting', parent_legislation_id: null, parent_action: null },
        { id: 815, organization_id: B, title: 'Passed B', status: 'Passed', parent_legislation_id: null, parent_action: null },
        { id: 816, organization_id: B, title: 'Voting B', status: 'Voting', parent_legislation_id: null, parent_action: null },
    ],
    government_motions: [
        { id: 917, organization_id: B, title: 'Motion B', status: 'Voting', closes_at: '2026-01-01T00:00:00.000Z' },
    ],
    settings: [],
    notifications: [],
});

beforeEach(() => { h.world = makeWorld(seed()); resetRealtimeCapture(); });

type Gone = { status: number; words: string; event?: string; fields?: Record<string, unknown> };
const answer = (p: Promise<unknown>): Promise<{ ok: unknown } | Gone> => p.then((v) => ({ ok: v }), (e: unknown) => ({
    status: e instanceof RenderableDenial ? e.httpStatus : 500,
    words: (e as Error).message,
    event: (e as RenderableDenial).auditEvent,
    fields: (e as RenderableDenial).auditFields,
}));
const row = (table: string, id: number) => (h.world.tables[table] ?? []).find((r) => r.id === id);
const snap = () => JSON.stringify({ l: h.world.tables.government_legislation, m: h.world.tables.government_motions });

describe("A veto on a missing or another org's bill is the one 404", () => {
    it("another org's Passed bill: 404 and the words, one audit record, B's bill unchanged, no signal", async () => {
        const before = snap();
        expect(await answer(vetoLegislation(815, ADMIN_A, 'No.', A))).toEqual({
            status: 404, words: RECORD_GONE_WORDS, event: 'authz.not_found.denied', fields: { organizationId: A, legislationId: 815 },
        });
        expect(row('government_legislation', 815)).toMatchObject({ status: 'Passed' });
        expect(snap()).toBe(before);
        expect(capturedRealtimeSignals()).toEqual([]);
    });
    it('a missing id: the same answer', async () => {
        expect(await answer(vetoLegislation(MISSING, ADMIN_A, 'No.', A))).toMatchObject({ status: 404, words: RECORD_GONE_WORDS });
        expect(capturedRealtimeSignals()).toEqual([]);
    });
    it('a bill of ours not Passed: null as today, nothing signalled', async () => {
        expect(await answer(vetoLegislation(714, ADMIN_A, 'No.', A))).toEqual({ ok: null });
        expect(row('government_legislation', 714)).toMatchObject({ status: 'Proposed' });
        expect(capturedRealtimeSignals()).toEqual([]);
    });
});

describe("Concluding a bill's vote or closing a motion on a missing or another org's id is the one 404", () => {
    it("concludeLegislationVote: a missing and another org's id answer 404 and the words, one audit record each, nothing written", async () => {
        const before = snap();
        for (const id of [MISSING, 816]) {
            expect(await answer(concludeLegislationVote(id, A))).toEqual({
                status: 404, words: RECORD_GONE_WORDS, event: 'authz.not_found.denied', fields: { organizationId: A, legislationId: id },
            });
        }
        expect(snap()).toBe(before);
        expect(capturedRealtimeSignals()).toEqual([]);
    });
    it("closeMotion by a person: a missing and another org's motion answer 404 and the words, nothing written", async () => {
        const before = snap();
        for (const id of [MISSING, 917]) {
            expect(await answer(closeMotion(A, id, `user:${ADMIN_A}`))).toEqual({
                status: 404, words: RECORD_GONE_WORDS, event: 'authz.not_found.denied', fields: { organizationId: A, motionId: id },
            });
        }
        expect(snap()).toBe(before);
    });
    it('the clock closing a missing motion: null, no audit (nothing thrown)', async () => {
        const clock = { nowIso: '2026-11-28T12:00:00.000Z', watchingSince: '2026-11-01T00:00:00.000Z' };
        expect(await answer(closeMotion(A, MISSING, 'system:clock', clock))).toEqual({ ok: null });
    });
});

describe('Opening debate signals only when the bill moved', () => {
    it('a bill of ours in Voting: refused in the state words, nothing moved, no signal', async () => {
        expect(await answer(startLegislationDebate(716, A))).toMatchObject({ status: 409, words: 'Only a proposed bill can be opened for debate.' });
        expect(row('government_legislation', 716)).toMatchObject({ status: 'Voting' });
        expect(capturedRealtimeSignals()).toEqual([]);
    });
    it('a Proposed bill: moved to Debate and signalled', async () => {
        expect(await answer(startLegislationDebate(714, A))).toEqual({ ok: undefined });
        expect(row('government_legislation', 714)).toMatchObject({ status: 'Debate' });
        expect(capturedRealtimeSignals().filter((s) => s.event === 'government_update')).toHaveLength(1);
    });
    it("a missing or another org's bill: still the one 404, no signal", async () => {
        expect(await answer(startLegislationDebate(815, A))).toMatchObject({ status: 404, words: RECORD_GONE_WORDS });
        expect(capturedRealtimeSignals()).toEqual([]);
    });
});
