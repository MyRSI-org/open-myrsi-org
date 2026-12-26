// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Console › Structure › Positions counts holdings
// =============================================================================
// The console's Positions page (lib/db/structure.ts getStructure's positions block), its "who meets it" preview and the
// org's vacancy count read a position's holders from the OPEN holdings, never the retired users slots: a member holding
// three positions is a holder of each; an ended holding, a departed member and a Client are not; a position nobody
// holds now but somebody held is "filled on record". Run against the row-store fake (tests/fixtures/consoleDb.ts).

import type { ConsoleDb, Row } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : k === 'removeChannel' ? () => undefined : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

import { makeConsoleDb } from './fixtures/consoleDb';
import { getStructure, previewPositionRequirements } from '../lib/db/structure';
import { cache } from '../lib/cache';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const T0 = '2024-01-01T00:00:00.000Z';

const user = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `user${id}`, display_name: null, role_id: 2, unit_id: null, rank_id: 21,
    position_id: null, secondary_position_id: null, clearance_level_id: null, tenure_start_date: T0, created_at: T0, deleted_at: null, ...over,
});
const holding = (id: number, userId: number, positionId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, user_id: userId, position_id: positionId, position_label: `P${positionId}`, started_at: T0, ended_at: null,
    end_reason: null, assigned_by: null, reason: null, created_at: T0, ...over,
});

beforeEach(() => {
    cache.clear();
    h.db = makeConsoleDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: {} }, { id: OTHER, name: 'Other', slug: 'other', features: {} }],
        roles: [
            { id: 1, organization_id: ORG, name: 'Client', is_system: true },
            { id: 2, organization_id: ORG, name: 'Member', is_system: true },
        ],
        ranks: [{ id: 21, organization_id: ORG, name: 'Captain', sort_order: 10, abbreviation: null }, { id: 22, organization_id: ORG, name: 'Ensign', sort_order: 20, abbreviation: null }],
        units: [],
        personnel_positions: [
            { id: 61, organization_id: ORG, name: 'Flight Medic', unit_id: null, min_rank_id: null },
            { id: 62, organization_id: ORG, name: 'Pilot', unit_id: null, min_rank_id: null },
            { id: 63, organization_id: ORG, name: 'Quartermaster', unit_id: null, min_rank_id: null },
            { id: 64, organization_id: ORG, name: 'Recruiter', unit_id: null, min_rank_id: null },
        ],
        position_requirements: [],
        hr_job_postings: [],
        security_clearances: [],
        user_certifications: [],
        user_specializations: [],
        users: [
            user(1001), // holds three
            user(1002, { rank_id: 22 }), // holds Flight Medic
            user(1003, { role_id: 1 }), // a Client holding Pilot
            user(1004, { deleted_at: '2026-06-01T00:00:00.000Z' }), // departed, holding Pilot
            user(1009, { organization_id: OTHER, role_id: 12 }),
        ],
        user_hr_position_history: [
            holding(901, 1001, 61), holding(902, 1001, 62), holding(903, 1001, 63),
            holding(904, 1002, 61),
            holding(905, 1003, 62), holding(906, 1004, 62),
            holding(907, 1002, 64, { ended_at: '2025-01-01T00:00:00.000Z', end_reason: 'unassigned' }),
        ],
    });
});

describe('the Positions page reads holders from the open holdings', () => {
    it('a member holding three is a holder of each; Clients, the departed and ended holdings are not', async () => {
        const s = await getStructure(ORG, { permissions: [] });
        expect(s.positions.state).toBe('ok');
        const rows = s.positions.state === 'ok' ? s.positions.data : [];
        expect(rows.map((p) => [p.name, p.holders, p.filledOnRecord])).toEqual([
            ['Flight Medic', 2, true],
            ['Pilot', 1, true],
            ['Quartermaster', 1, true],
            // Nobody holds it now; somebody did (the ended holding): filled on record.
            ['Recruiter', 0, true],
        ]);
    });

    it('a holdings read that fails makes the block unavailable, never a page of zeros', async () => {
        h.db.fail = (c) => (c.table === 'user_hr_position_history' ? { code: '57014', message: 'timeout' } : null);
        const s = await getStructure(ORG, { permissions: [] });
        expect(s.positions).toEqual({ state: 'unavailable' });
    });
});

describe('the requirements preview counts the holders the same way', () => {
    it('raising the bar names the live holders below it, whatever else they hold', async () => {
        const preview = await previewPositionRequirements(ORG, 61, { minRankId: 21 });
        expect(preview.holders).toBe(2);
        expect(preview.belowAfter).toMatchObject({ count: 1, named: [{ id: 1002, name: 'user1002' }] });
        const pilot = await previewPositionRequirements(ORG, 62, null);
        expect(pilot.holders).toBe(1);
    });
});
