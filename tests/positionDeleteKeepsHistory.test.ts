// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// Deleting a position keeps its history
// =============================================================================
// 028 moved user_hr_position_history.position_id from CASCADE to ON DELETE SET NULL and gave every row a
// position_label snapshot. The delete (lib/db/structure.ts deletePositionChecked) against the row-store fake
// (tests/fixtures/consoleDb.ts, which models 028's SET NULL key):
//   - is refused in words while a LIVE member (Clients aside) holds it OPEN (POSITION_IN_USE counts open holdings; a
//     member's ended holding, a departed member and a Client never block);
//   - ends the open holdings of the departed and of Clients first;
//   - leaves EVERY history row of everyone who held it: unlinked, with the name it had; none is deleted.

import type { ConsoleDb, Row } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.db.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : k === 'removeChannel' ? () => undefined : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

import { makeConsoleDb } from './fixtures/consoleDb';
import { deletePositionChecked, getStructureReads } from '../lib/db/structure';
import { RenderableDenial } from '../lib/errors';
import { cache } from '../lib/cache';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const T0 = '2024-01-01T00:00:00.000Z';
const ENDED = '2025-01-01T00:00:00.000Z';

const user = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `user${id}`, display_name: null, role_id: 2, unit_id: null, rank_id: null,
    position_id: null, secondary_position_id: null, tenure_start_date: T0, created_at: T0, deleted_at: null, ...over,
});
const holding = (id: number, userId: number, positionId: number, label: string, over: Row = {}): Row => ({
    id, organization_id: ORG, user_id: userId, position_id: positionId, position_label: label, started_at: T0, ended_at: null,
    end_reason: null, assigned_by: null, reason: null, created_at: T0, ...over,
});

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.db.broadcasts.push(asSent(s)); });

beforeEach(() => {
    cache.clear();
    h.db = makeConsoleDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: {} }],
        roles: [
            { id: 1, organization_id: ORG, name: 'Client', is_system: true },
            { id: 2, organization_id: ORG, name: 'Member', is_system: true },
        ],
        personnel_positions: [
            { id: 61, organization_id: ORG, name: 'Flight Medic', unit_id: null, min_rank_id: null },
            { id: 62, organization_id: ORG, name: 'Pilot', unit_id: null, min_rank_id: null },
        ],
        position_requirements: [],
        hr_job_postings: [],
        users: [
            user(1001), // held Flight Medic once, then left it; holds Pilot now
            user(1002), // holds Flight Medic now
            user(1003, { role_id: 1 }), // a Client still holding Flight Medic
            user(1004, { deleted_at: '2026-06-01T00:00:00.000Z' }), // departed, still holding Flight Medic
        ],
        user_hr_position_history: [
            holding(901, 1001, 61, 'Flight Medic', { ended_at: ENDED, end_reason: 'unassigned' }),
            holding(902, 1001, 62, 'Pilot'),
            holding(903, 1002, 61, 'Flight Medic'),
            holding(904, 1003, 61, 'Flight Medic'),
            holding(905, 1004, 61, 'Flight Medic'),
        ],
    });
});

const history = () => h.db.rows('user_hr_position_history');

describe('POSITION_IN_USE counts OPEN holdings of live members', () => {
    it('one live member holding it open refuses the delete in words, and nothing is written', async () => {
        const e = await deletePositionChecked(ORG, 61).then(() => null, (err: unknown) => err);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'POSITION_IN_USE', clientData: { positionId: 61, holders: 1, openings: 0 } });
        expect((e as Error).message).toBe("Flight Medic can't be deleted while 1 member holds it. Move them first.");
        expect(h.db.writes()).toEqual([]);
    });

    it('the "what reads this" panel says the same: one member holding it, the second slot counts nothing', async () => {
        const reads = await getStructureReads(ORG, 'position', 61);
        expect(reads?.readers.find((r) => r.table === 'users' && r.column === 'position_id')).toMatchObject({ effect: 'blocks', count: 1 });
        expect(reads?.readers.find((r) => r.table === 'users' && r.column === 'secondary_position_id')?.count).toBe(0);
        expect(reads?.readers.find((r) => r.table === 'user_hr_position_history')).toMatchObject({ effect: 'unlink' });
    });
});

describe('the delete keeps every holder\'s history', () => {
    it('with the live holder moved off, it goes: every row stays, unlinked, under the name it had', async () => {
        h.db.rows('user_hr_position_history').find((r) => r.id === 903)!.ended_at = ENDED;
        await deletePositionChecked(ORG, 61);
        expect(h.db.rows('personnel_positions').map((p) => p.id)).toEqual([62]);
        // Five rows before, five after: nothing is deleted.
        expect(history().map((r) => r.id)).toEqual([901, 902, 903, 904, 905]);
        for (const id of [901, 903, 904, 905]) {
            expect(history().find((r) => r.id === id)).toMatchObject({ position_id: null, position_label: 'Flight Medic' });
        }
        // The Client's and the departed member's holdings were still open: the delete ended them.
        for (const id of [904, 905]) {
            const row = history().find((r) => r.id === id)!;
            expect(row.ended_at).toBeTruthy();
            expect(row.end_reason).toBe('position deleted');
        }
        // Another position's holding is untouched.
        expect(history().find((r) => r.id === 902)).toMatchObject({ position_id: 62, ended_at: null });
        // No users row was written: the retired slots are not part of it.
        expect(h.db.writes('users')).toEqual([]);
    });

    it('an ENDED holding of a live member never blocks', async () => {
        h.db.tables.user_hr_position_history = history().filter((r) => r.id !== 903);
        await deletePositionChecked(ORG, 61);
        expect(history().find((r) => r.id === 901)).toMatchObject({ user_id: 1001, position_id: null, position_label: 'Flight Medic', end_reason: 'unassigned' });
    });
});
