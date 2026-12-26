// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A position deleted while someone takes it up. A holding opened between the delete's holders read and its delete loses
// its position to 028's SET NULL; open with no position, it counted toward the member's holding cap and never closed.
// After the delete, every open holding of the org with no position is ended ('position deleted'), another org's
// untouched. A delete with no race ends nothing more than before. The REAL deletePositionChecked over the console row
// store, which models 028's SET NULL key and lands the racing insert just before the delete.
// =============================================================================

import type { ConsoleDb, Row } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

import { makeConsoleDb } from './fixtures/consoleDb';
import { deletePositionChecked } from '../lib/db/structure';
import { cache } from '../lib/cache';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const T0 = '2024-01-01T00:00:00.000Z';
const ENDED = '2025-01-01T00:00:00.000Z';

const holding = (id: number, userId: number, positionId: number | null, over: Row = {}): Row => ({
    id, organization_id: ORG, user_id: userId, position_id: positionId, position_label: 'Flight Medic', started_at: T0, ended_at: null,
    end_reason: null, assigned_by: null, reason: null, created_at: T0, ...over,
});
const history = () => h.db.rows('user_hr_position_history');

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
        users: [1001, 1002].map((id) => ({ id, organization_id: ORG, name: `user${id}`, display_name: null, role_id: 2, unit_id: null, rank_id: null, created_at: T0, deleted_at: null })),
        user_hr_position_history: [
            holding(901, 1001, 61, { ended_at: ENDED, end_reason: 'unassigned' }),
            holding(902, 1001, 62, { position_label: 'Pilot' }),
            // Another org's open holding with no position is never this org's to end.
            holding(950, 1009, null, { organization_id: OTHER }),
        ],
    });
});

describe('a position deleted while someone takes it up', () => {
    it('a holding opened after the holders read is ended after the delete; another org\'s is untouched', async () => {
        h.db.beforeWrite = (call) => {
            if (call.table === 'personnel_positions' && call.verb === 'delete' && !history().some((r) => r.id === 903)) {
                history().push(holding(903, 1002, 61));
            }
        };
        await deletePositionChecked(ORG, 61);
        expect(h.db.rows('personnel_positions').map((p) => p.id)).toEqual([62]);
        expect(history().find((r) => r.id === 903)).toMatchObject({ position_id: null, ended_at: expect.any(String), end_reason: 'position deleted' });
        expect(history().find((r) => r.id === 950)).toMatchObject({ ended_at: null });
        expect(history().find((r) => r.id === 902)).toMatchObject({ position_id: 62, ended_at: null });
    });

    it('a delete with no race: as before, the ended history unlinked and nothing else moved', async () => {
        await deletePositionChecked(ORG, 61);
        expect(history().find((r) => r.id === 901)).toMatchObject({ position_id: null, ended_at: ENDED, end_reason: 'unassigned' });
        expect(history().find((r) => r.id === 902)).toMatchObject({ position_id: 62, ended_at: null });
    });
});
