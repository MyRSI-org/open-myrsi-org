// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The console's org chart writers (lib/db/structure.ts).
//
// Run against the row-store fake (tests/fixtures/consoleDb.ts), so the REAL writers, filters and keys run:
//   - EVERY client-supplied id is asserted this org's BEFORE anything is written: a position, a unit, a rank,
//     a certification, a specialisation, a reorder's parent — a foreign or malformed one is a SecurityDenial
//     (`authz.cross_org.denied`) and the table is untouched.
//   - a position's requirements are written with it (taken back out when they cannot be) and diffed on update
//     (added before removed; a changed service time swapped);
//   - the preview names who a raised bar leaves below it, Clients and departed members aside — advice, no write;
//   - a delete still in use is refused IN WORDS (409, with its counts), departed members unlinked first;
//   - the reorders go through structure_reorder: exactly the set, or 409 STALE_LIST and nothing written.
// =============================================================================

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
import {
    createPosition, updatePosition, deletePositionChecked, deleteUnitChecked, deleteRankChecked, deleteCertificationChecked,
    deleteSpecialisationChecked, reorderRanks, reorderUnits, previewPositionRequirements, updateRankChecked, addRankChecked,
    getStructureReads, getStructure, parseReadsParam, STRUCTURE_STALE_WORDS, REQUIREMENTS_STALE_WORDS, REQUIREMENTS_BASE_WORDS,
    STRUCTURE_UNREADABLE,
} from '../lib/db/structure';
import { RenderableDenial, SecurityDenial } from '../lib/errors';
import { BadRequest } from '../api/actions/badRequest';
import { cache } from '../lib/cache';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const NOW = Date.UTC(2026, 9, 3, 12, 0, 0);
const LONG_AGO = '2024-01-01T00:00:00.000Z';
const GONE = '2026-06-01T00:00:00.000Z';

const user = (id: number, org: string, over: Row = {}): Row => ({
    id, organization_id: org, name: `user${id}`, display_name: null, role_id: 2, unit_id: null, rank_id: null,
    tenure_start_date: LONG_AGO, created_at: LONG_AGO, deleted_at: null, ...over,
});
const holding = (id: number, userId: number, positionId: number, label: string, over: Row = {}): Row => ({
    id, organization_id: ORG, user_id: userId, position_id: positionId, position_label: label, started_at: LONG_AGO, ended_at: null,
    end_reason: null, assigned_by: null, reason: null, created_at: LONG_AGO, ...over,
});

function seed(extra: Record<string, Row[]> = {}) {
    h.db = makeConsoleDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: {} }, { id: OTHER, name: 'Other', slug: 'other', features: {} }],
        roles: [
            { id: 1, organization_id: ORG, name: 'Client', is_system: true },
            { id: 2, organization_id: ORG, name: 'Member', is_system: true },
            { id: 3, organization_id: ORG, name: 'Dispatcher', is_system: true },
            { id: 4, organization_id: ORG, name: 'Admin', is_system: true },
        ],
        ranks: [
            { id: 21, organization_id: ORG, name: 'Captain', sort_order: 10, abbreviation: 'Capt' },
            { id: 22, organization_id: ORG, name: 'Lieutenant', sort_order: 20, abbreviation: null },
            { id: 23, organization_id: ORG, name: 'Ensign', sort_order: 30, abbreviation: null },
            { id: 29, organization_id: OTHER, name: 'Theirs', sort_order: 10, abbreviation: null },
        ],
        units: [
            { id: 31, organization_id: ORG, name: 'Command', parent_unit_id: null, sort_order: 10 },
            { id: 32, organization_id: ORG, name: 'Rescue 3', parent_unit_id: 31, sort_order: 10 },
            { id: 33, organization_id: ORG, name: 'Medical', parent_unit_id: 31, sort_order: 20 },
            { id: 34, organization_id: ORG, name: 'Reserve', parent_unit_id: null, sort_order: 20 },
            { id: 39, organization_id: OTHER, name: 'Theirs', parent_unit_id: null, sort_order: 10 },
        ],
        certifications: [
            { id: 41, organization_id: ORG, name: 'Medic' }, { id: 42, organization_id: ORG, name: 'Pilot' },
            { id: 49, organization_id: OTHER, name: 'Theirs' },
        ],
        specialization_tags: [{ id: 51, organization_id: ORG, name: 'Search' }, { id: 59, organization_id: OTHER, name: 'Theirs' }],
        personnel_positions: [
            { id: 61, organization_id: ORG, name: 'Flight Medic', unit_id: 32, min_rank_id: 22 },
            { id: 62, organization_id: ORG, name: 'Pilot', unit_id: null, min_rank_id: null },
            { id: 63, organization_id: ORG, name: 'Quartermaster', unit_id: null, min_rank_id: null },
            { id: 69, organization_id: OTHER, name: 'Theirs', unit_id: null, min_rank_id: null },
        ],
        position_requirements: [{ id: 71, organization_id: ORG, position_id: 61, kind: 'certification', certification_id: 41, specialisation_id: null, tenure_days: null }],
        users: [
            user(1001, ORG, { name: 'Ana', unit_id: 32, rank_id: 21 }),
            user(1002, ORG, { name: 'Ben', unit_id: 32, rank_id: 23 }),
            user(1003, ORG, { name: 'Cy', role_id: 1, unit_id: 32, rank_id: 23 }),
            user(1004, ORG, { name: 'Dee', unit_id: 33, rank_id: 22, deleted_at: GONE }),
            user(1009, OTHER, { name: 'Them', role_id: 12 }),
        ],
        user_certifications: [{ user_id: 1001, certification_id: 41 }, { user_id: 1004, certification_id: 42 }],
        user_specializations: [],
        hr_job_postings: [{ id: 81, organization_id: ORG, position_id: 63, status: 'Open', title: 'QM' }],
        rank_mappings: [{ organization_id: ORG, discord_role_id: 'dr1', rank_id: 23 }],
        // Positions are open holdings (028 nulled the two users slots).
        user_hr_position_history: [
            holding(901, 1001, 61, 'Flight Medic'), holding(902, 1002, 61, 'Flight Medic'),
            holding(903, 1003, 61, 'Flight Medic'), holding(904, 1004, 62, 'Pilot'),
        ],
        ...extra,
    });
}

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.db.broadcasts.push(asSent(s)); });

beforeEach(() => {
    // getSystemRoles and the module switches are cached per org; each test reads its own seed.
    cache.clear();
    seed();
});

const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };
const crossOrg = (e: unknown, message: string) => {
    expect(e).toBeInstanceOf(SecurityDenial);
    expect(e).not.toBeInstanceOf(RenderableDenial);
    expect((e as SecurityDenial).message).toBe(message);
    expect((e as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
};
const untouched = (...tables: string[]) => {
    for (const t of tables) expect(h.db.writes(t), t).toEqual([]);
};

describe('in-org asserts — every client-supplied id, before anything is written', () => {
    it('createPosition: a foreign unit, rank, certification or specialisation is refused; nothing is written', async () => {
        crossOrg(await caught(createPosition(ORG, { name: 'X', unitId: 39 })), 'That unit is not in this organization.');
        crossOrg(await caught(createPosition(ORG, { name: 'X', minRankId: 29 })), 'That rank is not in this organization.');
        crossOrg(await caught(createPosition(ORG, { name: 'X', requirements: [{ kind: 'certification', certificationId: 49 }] })), 'That certification is not in this organization.');
        crossOrg(await caught(createPosition(ORG, { name: 'X', requirements: [{ kind: 'specialisation', specialisationId: 59 }] })), 'That specialisation is not in this organization.');
        // the last requirement foreign, the first fine: still nothing written
        crossOrg(await caught(createPosition(ORG, { name: 'X', unitId: 33, requirements: [{ kind: 'certification', certificationId: 41 }, { kind: 'certification', certificationId: 49 }] })),
            'That certification is not in this organization.');
        untouched('personnel_positions', 'position_requirements');
    });

    it('a malformed id (a string, zero, negative, fractional, an object) is refused the same way, never coerced', async () => {
        for (const bad of ['33', 0, -33, 33.5, { id: 33 }, true]) {
            crossOrg(await caught(createPosition(ORG, { name: 'X', unitId: bad })), 'That unit is not in this organization.');
            crossOrg(await caught(updatePosition(ORG, bad, { name: 'X' })), 'That position is not in this organization.');
        }
        untouched('personnel_positions', 'position_requirements');
    });

    it('updatePosition: a foreign position, or a foreign binding on our own, is refused before the update', async () => {
        crossOrg(await caught(updatePosition(ORG, 69, { name: 'Mine now' })), 'That position is not in this organization.');
        crossOrg(await caught(updatePosition(ORG, 62, { name: 'Pilot', unitId: 39 })), 'That unit is not in this organization.');
        crossOrg(await caught(updatePosition(ORG, 62, { minRankId: 29 })), 'That rank is not in this organization.');
        crossOrg(await caught(updatePosition(ORG, 62, { requirements: [{ kind: 'specialisation', specialisationId: 59 }] })), 'That specialisation is not in this organization.');
        untouched('personnel_positions', 'position_requirements');
        expect(h.db.rows('personnel_positions').find((p) => p.id === 69)?.name).toBe('Theirs');
    });

    it('the preview: a foreign position or a foreign proposed binding is refused', async () => {
        crossOrg(await caught(previewPositionRequirements(ORG, 69, null, NOW)), 'That position is not in this organization.');
        crossOrg(await caught(previewPositionRequirements(ORG, 61, { minRankId: 29 }, NOW)), 'That rank is not in this organization.');
        crossOrg(await caught(previewPositionRequirements(ORG, 61, { unitId: 39 }, NOW)), 'That unit is not in this organization.');
        crossOrg(await caught(previewPositionRequirements(ORG, 61, { requirements: [{ kind: 'certification', certificationId: 49 }] }, NOW)), 'That certification is not in this organization.');
    });

    it('the deletes: a foreign unit, rank, position, certification or specialisation is refused; nothing is deleted or unlinked', async () => {
        crossOrg(await caught(deleteUnitChecked(ORG, 39)), 'That unit is not in this organization.');
        crossOrg(await caught(deleteRankChecked(ORG, 29)), 'That rank is not in this organization.');
        crossOrg(await caught(deletePositionChecked(ORG, 69)), 'That position is not in this organization.');
        crossOrg(await caught(deleteCertificationChecked(ORG, 49)), 'Certification does not belong to this organization.');
        crossOrg(await caught(deleteSpecialisationChecked(ORG, 59)), 'Specialisation does not belong to this organization.');
        expect(h.db.writes()).toEqual([]);
    });

    it('reorderUnits: a foreign parent is refused before the function is called', async () => {
        crossOrg(await caught(reorderUnits(ORG, [39], 39)), 'That unit is not in this organization.');
        expect(h.db.rpcs()).toEqual([]);
    });

    it('updateRankChecked: a foreign rank changes nothing and is refused (never a quiet no-op)', async () => {
        crossOrg(await caught(updateRankChecked(ORG, { id: 29, name: 'Mine now' })), 'That rank is not in this organization.');
        expect(h.db.rows('ranks').find((r) => r.id === 29)?.name).toBe('Theirs');
    });

    it('fails closed without an org', async () => {
        await expect(createPosition('', { name: 'X' })).rejects.toThrow('organizationId is required');
        await expect(reorderRanks('', [21])).rejects.toThrow('organizationId is required');
        await expect(deleteUnitChecked('', 31)).rejects.toThrow('organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

describe('positions — written with their requirements, on no module switch', () => {
    it('creates the position with its bindings and requirement rows, all in this org', async () => {
        const { id } = await createPosition(ORG, {
            name: '  Rescue <b>Lead</b> ', description: 'Leads the shift', icon: 'shield', unitId: 33, minRankId: 22,
            requirements: [{ kind: 'certification', certificationId: 42 }, { kind: 'specialisation', specialisationId: 51 }, { kind: 'tenure_days', days: 30 }],
        });
        const p = h.db.rows('personnel_positions').find((x) => x.id === id);
        expect(p).toMatchObject({ organization_id: ORG, name: 'Rescue Lead', unit_id: 33, min_rank_id: 22, description: 'Leads the shift', icon: 'shield' });
        const reqs = h.db.rows('position_requirements').filter((r) => r.position_id === id);
        expect(reqs.map((r) => [r.organization_id, r.kind, r.certification_id, r.specialisation_id, r.tenure_days])).toEqual([
            [ORG, 'certification', 42, null, null], [ORG, 'specialisation', null, 51, null], [ORG, 'tenure_days', null, null, 30],
        ]);
        expect(h.db.broadcasts.map((b) => b.event)).toEqual(['reference_update', 'hr_update']);
        expect(h.db.broadcasts[1].payload).toEqual({ positionId: id });
    });

    it('takes the position back out when its requirements cannot be written (never a position missing its bar)', async () => {
        h.db.fail = (c) => (c.table === 'position_requirements' && c.verb === 'insert' ? { code: '23505', message: 'duplicate' } : null);
        await expect(createPosition(ORG, { name: 'Lead', requirements: [{ kind: 'tenure_days', days: 30 }] }))
            .rejects.toThrow("The position's requirements could not be saved, so it was not created. Try again.");
        expect(h.db.rows('personnel_positions').map((p) => p.name)).not.toContain('Lead');
    });

    it('refuses a missing or long name, a malformed or long requirement list, in words', async () => {
        await expect(createPosition(ORG, { name: '   ' })).rejects.toThrow('A position needs a name.');
        await expect(createPosition(ORG, { name: 'x'.repeat(81) })).rejects.toThrow('A name is at most 80 characters.');
        await expect(createPosition(ORG, { name: 'X', requirements: 'cert' })).rejects.toThrow('Requirements must be a list.');
        await expect(createPosition(ORG, { name: 'X', requirements: Array.from({ length: 21 }, (_, i) => ({ kind: 'tenure_days', days: i + 1 })) }))
            .rejects.toThrow('A position can have at most 20 requirements.');
        await expect(createPosition(ORG, { name: 'X', requirements: [{ kind: 'tenure_days', days: 0 }] })).rejects.toThrow('Time in the org is 1 to 3650 days.');
        await expect(createPosition(ORG, { name: 'X', requirements: [{ kind: 'certification', certificationId: 41 }, { kind: 'certification', certificationId: 41 }] }))
            .rejects.toThrow('A requirement is listed twice.');
        untouched('personnel_positions', 'position_requirements');
    });

    it('update: only what is sent changes; null clears a binding', async () => {
        await updatePosition(ORG, 61, { unitId: null });
        expect(h.db.rows('personnel_positions').find((p) => p.id === 61)).toMatchObject({ name: 'Flight Medic', unit_id: null, min_rank_id: 22 });
        await expect(updatePosition(ORG, 61, {})).rejects.toThrow('Nothing to change.');
    });

    it('update: the requirement list is diffed — added before removed', async () => {
        await updatePosition(ORG, 61, {
            requirements: [{ kind: 'certification', certificationId: 42 }, { kind: 'tenure_days', days: 30 }],
            baseRequirements: [{ kind: 'certification', certificationId: 41 }],
        });
        const rows = h.db.rows('position_requirements').filter((r) => r.position_id === 61);
        expect(rows.map((r) => r.kind === 'certification' ? `c${r.certification_id}` : `t${r.tenure_days}`).sort()).toEqual(['c42', 't30']);
        const writes = h.db.writes('position_requirements').map((c) => c.verb);
        expect(writes).toEqual(['insert', 'delete']);
    });

    it('update: a changed service time is swapped — the old row deleted before the new one goes in (one per position)', async () => {
        const first = [{ kind: 'certification', certificationId: 41 }, { kind: 'tenure_days', days: 30 }];
        await updatePosition(ORG, 61, { requirements: first, baseRequirements: [{ kind: 'certification', certificationId: 41 }] });
        h.db.calls.length = 0;
        await updatePosition(ORG, 61, { requirements: [{ kind: 'certification', certificationId: 41 }, { kind: 'tenure_days', days: 90 }], baseRequirements: first });
        const writes = h.db.writes('position_requirements');
        expect(writes.map((c) => c.verb)).toEqual(['delete', 'insert']);
        expect(h.db.rows('position_requirements').filter((r) => r.position_id === 61 && r.kind === 'tenure_days').map((r) => r.tenure_days)).toEqual([90]);
    });

    // It is now a compare-and-set on the list the editor loaded.
    it('two editors who loaded the same list: the first save wins, the second is 409 STALE_LIST and writes nothing', async () => {
        await updatePosition(ORG, 62, { requirements: [{ kind: 'certification', certificationId: 41 }], baseRequirements: [] });
        h.db.calls.length = 0;
        const e = await caught(updatePosition(ORG, 62, { name: 'Pilot II', requirements: [{ kind: 'certification', certificationId: 42 }], baseRequirements: [] }));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'STALE_LIST', httpStatus: 409, auditEvent: 'structure.position.requirements_stale_refused' });
        expect((e as Error).message).toBe(REQUIREMENTS_STALE_WORDS);
        expect(h.db.writes()).toEqual([]);
        expect(h.db.rows('position_requirements').filter((r) => r.position_id === 62).map((r) => r.certification_id)).toEqual([41]);
        expect(h.db.rows('personnel_positions').find((p) => p.id === 62)?.name).toBe('Pilot');
    });

    it('a different service time is a different list (the days are compared, not only the kind)', async () => {
        await updatePosition(ORG, 62, { requirements: [{ kind: 'tenure_days', days: 30 }], baseRequirements: [] });
        const e = await caught(updatePosition(ORG, 62, { requirements: [{ kind: 'tenure_days', days: 90 }], baseRequirements: [{ kind: 'tenure_days', days: 60 }] }));
        expect(e).toMatchObject({ clientCode: 'STALE_LIST' });
    });

    it('a new list without the one it replaces is refused in words; the other fields alone need none', async () => {
        await expect(updatePosition(ORG, 62, { requirements: [] })).rejects.toThrow(REQUIREMENTS_BASE_WORDS);
        await updatePosition(ORG, 62, { name: 'Pilot II' });
        expect(h.db.rows('personnel_positions').find((p) => p.id === 62)?.name).toBe('Pilot II');
    });

    it('a service time written by another save between the compare and the insert is the same stale refusal, not a 500 — and the fields stay unwritten', async () => {
        h.db.fail = (c) => (c.table === 'position_requirements' && c.verb === 'insert' ? { code: '23505', message: 'duplicate key value violates unique constraint "uq_position_requirements_tenure"' } : null);
        const e = await caught(updatePosition(ORG, 62, { name: 'Pilot II', requirements: [{ kind: 'tenure_days', days: 30 }], baseRequirements: [] }));
        expect(e).toMatchObject({ clientCode: 'STALE_LIST', httpStatus: 409 });
        expect(h.db.rows('personnel_positions').find((p) => p.id === 62)?.name).toBe('Pilot');
    });
});

describe('the preview — who a changed bar leaves below it, advice only', () => {
    it('names the holders below the raised rank, counts who meets before and after; Clients and departed members aside; writes nothing', async () => {
        const p = await previewPositionRequirements(ORG, 61, { minRankId: 21 }, NOW);
        // holders of 61: Ana (Captain) and Ben (Ensign); Cy is a Client; Dee has left
        expect(p.positionId).toBe(61);
        expect(p.holders).toBe(2);
        expect(p.belowAfter).toEqual({ count: 1, named: [{ id: 1002, name: 'Ben' }], more: 0 });
        // before: unit 32 + Lieutenant or above + Medic → Ana only; after: Captain → Ana only
        expect(p.meeting).toEqual({ before: 1, after: 1 });
        expect(h.db.writes()).toEqual([]);
    });

    it('with no proposal, the bar is the current one', async () => {
        const p = await previewPositionRequirements(ORG, 61, null, NOW);
        expect(p.belowAfter.named.map((n) => n.name)).toEqual(['Ben']);
        expect(p.meeting.before).toBe(p.meeting.after);
    });
});

describe('guarded deletes — refused in words while in use', () => {
    const refused = async (p: Promise<unknown>, code: string, message: string, data: Record<string, unknown>) => {
        const e = await caught(p);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: code, httpStatus: 409, auditEvent: 'structure.delete.in_use_refused', clientData: data });
        expect((e as Error).message).toBe(message);
    };

    it('a unit with live members posted, or units under it (Cy, on the Client role, is not a member here either)', async () => {
        await refused(deleteUnitChecked(ORG, 32), 'UNIT_IN_USE', "Rescue 3 can't be deleted while 2 members are posted here. Move them first.", { unitId: 32, members: 2, childUnits: 0 });
        await refused(deleteUnitChecked(ORG, 31), 'UNIT_IN_USE', "Command can't be deleted while 2 units sit under it. Move them first.", { unitId: 31, members: 0, childUnits: 2 });
        expect(h.db.writes()).toEqual([]);
    });

    it('a unit only departed members point at: they are unlinked, then it goes; its positions are unlinked by the key', async () => {
        h.db.rows('personnel_positions').push({ id: 64, organization_id: ORG, name: 'Medic lead', unit_id: 33, min_rank_id: null });
        await deleteUnitChecked(ORG, 33);
        expect(h.db.rows('units').map((u) => u.id)).not.toContain(33);
        expect(h.db.rows('users').find((u) => u.id === 1004)?.unit_id).toBeNull();
        expect(h.db.rows('personnel_positions').find((p) => p.id === 64)?.unit_id).toBeNull();
        expect(h.db.broadcasts.map((b) => b.event)).toEqual(['reference_update']);
    });

    // An order IN FORCE, or a DRAFT (it can still be published), that names the unit in its scope blocks the delete, in
    // words with the way out; only the scope rows of SETTLED orders (revoked, expired, expired at read time included) are
    // unlinked, and keep their label. A settled order never comes back into force, so no order is ever published, or left
    // in force, naming a unit it lost; and none ever widens to everyone.
    const order = (id: string, over: Row = {}): Row => ({ id, organization_id: ORG, status: 'active', expires_at: null, applies_to_all: false, ...over });
    const scope = (id: number, orderId: string): Row => ({ id, organization_id: ORG, order_id: orderId, unit_id: 33, unit_label: 'Medical' });

    it('a unit an order in force or a draft names is refused, with the way out; settled orders\' rows are unlinked, never widened', async () => {
        (h.db.tables.government_orders ||= []).push(
            order('o-live'),
            order('o-draft', { status: 'draft' }),
            order('o-revoked', { status: 'revoked' }),
            order('o-lapsed', { expires_at: '2020-01-01T00:00:00.000Z' }),
        );
        (h.db.tables.government_order_scopes ||= []).push(scope(1, 'o-live'), scope(2, 'o-draft'), scope(3, 'o-revoked'), scope(4, 'o-lapsed'));
        await refused(deleteUnitChecked(ORG, 33), 'UNIT_IN_USE',
            "Medical can't be deleted while 1 order in force applies to it and 1 draft order names it. Revoke the order or let it expire and take the unit off the draft first.",
            { unitId: 33, members: 0, childUnits: 0, ordersInForce: 1, draftOrders: 1 });
        expect(h.db.writes()).toEqual([]);

        // The order in force is revoked: the draft alone still holds the unit (it could be published naming nothing).
        h.db.rows('government_orders').find((o) => o.id === 'o-live')!.status = 'revoked';
        await refused(deleteUnitChecked(ORG, 33), 'UNIT_IN_USE',
            "Medical can't be deleted while 1 draft order names it. Take the unit off the draft first.",
            { unitId: 33, members: 0, childUnits: 0, ordersInForce: 0, draftOrders: 1 });
        expect(h.db.writes()).toEqual([]);

        // The draft is deleted (its scope row goes with it): the delete runs, and only settled orders' rows lose the unit.
        h.db.tables.government_orders = h.db.rows('government_orders').filter((o) => o.id !== 'o-draft');
        h.db.tables.government_order_scopes = h.db.rows('government_order_scopes').filter((s) => s.order_id !== 'o-draft');
        await deleteUnitChecked(ORG, 33);
        expect(h.db.rows('units').map((u) => u.id)).not.toContain(33);
        expect(h.db.rows('government_order_scopes').map((s) => [s.id, s.unit_id, s.unit_label])).toEqual([[1, null, 'Medical'], [3, null, 'Medical'], [4, null, 'Medical']]);
        expect(h.db.rows('government_orders').every((o) => o.applies_to_all === false)).toBe(true);
    });

    it('a draft that names the unit after the read is never unlinked (the unlink names only the settled orders it read)', async () => {
        (h.db.tables.government_orders ||= []).push(order('o-revoked', { status: 'revoked' }));
        (h.db.tables.government_order_scopes ||= []).push(scope(3, 'o-revoked'));
        let raced = false;
        h.db.beforeWrite = (call) => {
            if (raced || call.table !== 'government_order_scopes') return;
            raced = true;
            h.db.tables.government_orders.push(order('o-new', { status: 'draft' }));
            h.db.tables.government_order_scopes.push(scope(9, 'o-new'));
        };
        // The new draft's row still holds the key, so the delete itself refuses in words and the unit stays.
        await expect(deleteUnitChecked(ORG, 33)).rejects.toThrow('Medical is still in use somewhere. Reload and try again.');
        expect(raced).toBe(true);
        expect(h.db.rows('government_order_scopes').map((s) => [s.id, s.unit_id])).toEqual([[3, null], [9, 33]]);
        expect(h.db.rows('units').map((u) => u.id)).toContain(33);
    });

    it('a unit whose orders cannot be read is refused in words and left whole: it never deletes on a guess', async () => {
        (h.db.tables.government_orders ||= []).push(order('o-live'));
        (h.db.tables.government_order_scopes ||= []).push(scope(1, 'o-live'));
        for (const failing of ['government_order_scopes', 'government_orders']) {
            h.db.fail = (c) => (c.table === failing && c.verb === 'select' ? { code: '57014', message: 'timeout' } : null);
            await expect(deleteUnitChecked(ORG, 33)).rejects.toThrow(STRUCTURE_UNREADABLE);
            expect(h.db.writes()).toEqual([]);
            expect(h.db.rows('units').map((u) => u.id)).toContain(33);
            expect(h.db.rows('users').find((u) => u.id === 1004)?.unit_id).toBe(33);
            expect(h.db.rows('government_order_scopes').map((s) => [s.id, s.unit_id])).toEqual([[1, 33]]);
        }
    });

    it('the "what reads this unit" panel counts the orders in force and the drafts, never a settled one', async () => {
        (h.db.tables.government_orders ||= []).push(
            order('o-live'), order('o-draft', { status: 'draft' }), order('o-old', { status: 'expired' }),
            order('o-lapsed', { expires_at: '2020-01-01T00:00:00.000Z' }),
        );
        (h.db.tables.government_order_scopes ||= []).push(scope(1, 'o-live'), scope(2, 'o-draft'), scope(3, 'o-old'), scope(4, 'o-lapsed'));
        const reads = await getStructureReads(ORG, 'unit', 33);
        expect(reads?.readers.find((r) => r.table === 'government_order_scopes')).toMatchObject({ effect: 'blocks', count: 2 });
    });

    it('a rank held by live members, named as a minimum, or mapped from Discord', async () => {
        await refused(deleteRankChecked(ORG, 22), 'RANK_IN_USE', 'Blocked. Lieutenant: 1 position names it as the minimum. Move them to another rank first.', { rankId: 22, holders: 0, positions: 1, mappings: 0 });
        await refused(deleteRankChecked(ORG, 23), 'RANK_IN_USE', 'Blocked. Ensign: 1 member holds it, 1 Discord role maps to it. Move them to another rank first.', { rankId: 23, holders: 1, positions: 0, mappings: 1 });
        expect(h.db.writes()).toEqual([]);
    });

    it('a position held by live members, or named by an OPEN listing — with the way out', async () => {
        await refused(deletePositionChecked(ORG, 61), 'POSITION_IN_USE', "Flight Medic can't be deleted while 2 members hold it. Move them first.", { positionId: 61, holders: 2, openings: 0 });
        await refused(deletePositionChecked(ORG, 63), 'POSITION_IN_USE', "Quartermaster can't be deleted while 1 open listing names it. Close the listing in People Ops first.", { positionId: 63, holders: 0, openings: 1 });
        expect(h.db.writes()).toEqual([]);
    });

    // Every posting counted as an "opening", so a position that ever had one could never be deleted — and with Desk &
    // Openings off nothing could edit or remove the posting. Only an OPEN listing (the one HR's page shows) blocks.
    it('a draft, closed or filled posting never blocks: it is unlinked and the position goes', async () => {
        h.db.tables.hr_job_postings = [
            { id: 82, organization_id: ORG, position_id: 62, status: 'Filled', title: 'P1' },
            { id: 83, organization_id: ORG, position_id: 62, status: 'Closed', title: 'P2' },
            { id: 84, organization_id: ORG, position_id: 62, status: 'Draft', title: 'P3' },
            { id: 81, organization_id: ORG, position_id: 63, status: 'Open', title: 'QM' },
        ];
        // the reads count what blocks the delete: open listings only
        const reads = await getStructureReads(ORG, 'position', 62);
        expect(reads?.readers.find((x) => x.table === 'hr_job_postings')?.count).toBe(0);
        expect((await getStructureReads(ORG, 'position', 63))?.readers.find((x) => x.table === 'hr_job_postings')?.count).toBe(1);
        await deletePositionChecked(ORG, 62);
        expect(h.db.rows('personnel_positions').map((p) => p.id)).not.toContain(62);
        expect(h.db.rows('hr_job_postings').map((p) => [p.id, p.position_id])).toEqual([[82, null], [83, null], [84, null], [81, 63]]);
    });

    it('with People Ops off, an open listing\'s refusal names the switch — the one way to reach it', async () => {
        h.db.tables.organizations = [{ id: ORG, name: 'Org', slug: 'org', features: { hr: { enabled: false } } }];
        await refused(deletePositionChecked(ORG, 63), 'POSITION_IN_USE',
            "Quartermaster can't be deleted while 1 open listing names it. Switch People Ops on in Modules and close the listing first.", { positionId: 63, holders: 0, openings: 1 });
    });

    // A member demoted to Client keeps their unit, rank and position, and is on no roster the console shows — every
    // Structure figure leaves them out, so the deletes must too, or nothing in the console could clear them.
    it('a Client alone on a unit, a rank and a position: the page counts nobody, the reads say nothing blocks, and each delete goes', async () => {
        h.db.tables.ranks.push({ id: 24, organization_id: ORG, name: 'Corpsman', sort_order: 40, abbreviation: null });
        h.db.tables.personnel_positions.push({ id: 64, organization_id: ORG, name: 'Ward Medic', unit_id: null, min_rank_id: null });
        h.db.tables.users.push(user(1005, ORG, { name: 'Cal', role_id: 1, unit_id: 34, rank_id: 24 }));
        h.db.tables.user_hr_position_history.push(holding(905, 1005, 64, 'Ward Medic'));
        const s = await getStructure(ORG, { permissions: [] });
        expect(s.units.state === 'ok' && s.units.data.find((u) => u.id === 34)?.members).toBe(0);
        expect(s.ranks.state === 'ok' && s.ranks.data.find((r) => r.id === 24)?.holders).toBe(0);
        expect(s.positions.state === 'ok' && s.positions.data.find((p) => p.id === 64)?.holders).toBe(0);
        const reads = await getStructureReads(ORG, 'unit', 34);
        expect(reads?.readers.find((x) => x.table === 'users' && x.column === 'unit_id')?.count).toBe(0);
        await deleteUnitChecked(ORG, 34);
        await deleteRankChecked(ORG, 24);
        await deletePositionChecked(ORG, 64);
        expect(h.db.rows('users').find((u) => u.id === 1005)).toMatchObject({ unit_id: null, rank_id: null, role_id: 1 });
        // The Client's holding ended, and stays on their record unlinked with its name (028's SET NULL).
        expect(h.db.rows('user_hr_position_history').find((r) => r.id === 905)).toMatchObject({ position_id: null, position_label: 'Ward Medic', end_reason: 'position deleted' });
        expect(h.db.rows('user_hr_position_history').find((r) => r.id === 905)?.ended_at).not.toBeNull();
        expect(h.db.rows('units').map((u) => u.id)).not.toContain(34);
        expect(h.db.rows('ranks').map((r) => r.id)).not.toContain(24);
        expect(h.db.rows('personnel_positions').map((p) => p.id)).not.toContain(64);
    });

    it('a Client holding a certification nobody else holds: not a holder, and their award row goes with it', async () => {
        h.db.tables.user_certifications.push({ user_id: 1003, certification_id: 42 });
        const reads = await getStructureReads(ORG, 'certification', 42);
        expect(reads?.readers.find((x) => x.table === 'user_certifications')?.count).toBe(0);
        await deleteCertificationChecked(ORG, 42);
        expect(h.db.rows('user_certifications').map((r) => [r.user_id, r.certification_id])).toEqual([[1001, 41]]);
    });

    it('a delete whose Client role cannot be placed refuses in words — it never guesses who is a member', async () => {
        h.db.fail = (c) => (c.table === 'roles' ? { code: '57014', message: 'timeout' } : null);
        await expect(deleteUnitChecked(ORG, 34)).rejects.toThrow(STRUCTURE_UNREADABLE);
        expect(h.db.rows('units').map((u) => u.id)).toContain(34);
        expect(h.db.writes()).toEqual([]);
    });

    it('a position only a departed member held: unlinked, deleted, its requirement rows with it', async () => {
        h.db.rows('position_requirements').push({ id: 72, organization_id: ORG, position_id: 62, kind: 'tenure_days', certification_id: null, specialisation_id: null, tenure_days: 10 });
        await deletePositionChecked(ORG, 62);
        expect(h.db.rows('personnel_positions').map((p) => p.id)).not.toContain(62);
        // The departed member's holding ended and stays, unlinked, with the name it had.
        expect(h.db.rows('user_hr_position_history').find((r) => r.id === 904)).toMatchObject({ user_id: 1004, position_id: null, position_label: 'Pilot', end_reason: 'position deleted' });
        expect(h.db.rows('position_requirements').map((r) => r.id)).toEqual([71]);
    });

    it('a certification a live member holds or a position requires; one only a departed member held goes, with that award row', async () => {
        await refused(deleteCertificationChecked(ORG, 41), 'CERTIFICATION_IN_USE', "Medic can't be deleted while 1 member holds it and 1 position requires it. Revoke it or change the positions first.",
            { certificationId: 41, holders: 1, positions: 1 });
        await deleteCertificationChecked(ORG, 42);
        expect(h.db.rows('certifications').map((c) => c.id)).toEqual([41, 49]);
        expect(h.db.rows('user_certifications').map((r) => [r.user_id, r.certification_id])).toEqual([[1001, 41]]);
    });

    it('a specialisation a position requires', async () => {
        h.db.rows('position_requirements').push({ id: 73, organization_id: ORG, position_id: 62, kind: 'specialisation', certification_id: null, specialisation_id: 51, tenure_days: null });
        await refused(deleteSpecialisationChecked(ORG, 51), 'SPECIALISATION_IN_USE', "Search can't be deleted while 1 position requires it. Remove it from them first.", { specialisationId: 51, holders: 0, positions: 1 });
    });

    // A course's minimum rank and the certificates and specialisations a course asks for are RESTRICT keys; the
    // refusals count them in words (with the way out), and the "what reads this" panel counts them the same.
    it('a rank a course names as its minimum; a certificate and a specialisation a course asks for', async () => {
        h.db.tables.academy_courses = [{ id: 'c1', organization_id: ORG, title: 'Field Medicine', min_rank_id: 21 }, { id: 'c9', organization_id: OTHER, title: 'Theirs', min_rank_id: 29 }];
        h.db.tables.academy_course_requirements = [
            { id: 'r1', organization_id: ORG, course_id: 'c1', kind: 'certification', certification_id: 42, specialisation_id: null, tenure_days: null },
            { id: 'r2', organization_id: ORG, course_id: 'c1', kind: 'specialisation', certification_id: null, specialisation_id: 51, tenure_days: null },
        ];
        h.db.tables.ranks.push({ id: 25, organization_id: ORG, name: 'Cadet', sort_order: 50, abbreviation: null });
        h.db.tables.academy_courses.push({ id: 'c2', organization_id: ORG, title: 'Basics', min_rank_id: 25 });
        await refused(deleteRankChecked(ORG, 25), 'RANK_IN_USE', 'Blocked. Cadet: 1 course names it as the minimum. Move them to another rank first.', { rankId: 25, holders: 0, positions: 0, mappings: 0, courses: 1 });
        await refused(deleteRankChecked(ORG, 21), 'RANK_IN_USE', 'Blocked. Captain: 1 member holds it, 1 course names it as the minimum. Move them to another rank first.', { rankId: 21, holders: 1, courses: 1 });
        await refused(deleteCertificationChecked(ORG, 42), 'CERTIFICATION_IN_USE', "Pilot can't be deleted while 1 course asks for it. Revoke it or change the courses first.", { certificationId: 42, holders: 0, positions: 0, courses: 1 });
        await refused(deleteSpecialisationChecked(ORG, 51), 'SPECIALISATION_IN_USE', "Search can't be deleted while 1 course asks for it. Remove it from them first.", { specialisationId: 51, holders: 0, positions: 0, courses: 1 });
        expect(h.db.writes()).toEqual([]);
        expect((await getStructureReads(ORG, 'certification', 42))?.readers.find((x) => x.table === 'academy_course_requirements')).toMatchObject({ effect: 'blocks', count: 1 });
        // Another org's course never counts.
        h.db.tables.ranks.push({ id: 26, organization_id: ORG, name: 'Recruit', sort_order: 60, abbreviation: null });
        h.db.tables.academy_courses.push({ id: 'c8', organization_id: OTHER, title: 'Theirs too', min_rank_id: 26 });
        await deleteRankChecked(ORG, 26);
        expect(h.db.rows('ranks').map((r) => r.id)).not.toContain(26);
    });

    it('a count that cannot be read refuses in words, never reads as nobody', async () => {
        h.db.fail = (c) => (c.table === 'users' && c.head ? { code: '57014', message: 'timeout' } : null);
        await expect(deleteUnitChecked(ORG, 34)).rejects.toThrow("This couldn't be checked. Try again.");
        expect(h.db.rows('units').map((u) => u.id)).toContain(34);
    });
});

describe('reorders — exactly the set, in one statement', () => {
    it('the ladder: structure_reorder with the org, the kind and the ids; sort orders ten apart', async () => {
        const r = await reorderRanks(ORG, [23, 21, 22]);
        expect(r).toEqual({ count: 3 });
        expect(h.db.rpcs('structure_reorder').map((c) => c.args)).toEqual([{ p_org: ORG, p_kind: 'ranks', p_ids: [23, 21, 22] }]);
        expect(h.db.rows('ranks').filter((x) => x.organization_id === ORG).map((x) => [x.id, x.sort_order])).toEqual([[21, 20], [22, 30], [23, 10]]);
        expect(h.db.broadcasts.map((b) => b.event)).toEqual(['reference_update']);
    });

    it('a set that is not the ladder — one left out, or another org\'s rank in it — is 409 STALE_LIST and nothing moves', async () => {
        for (const ids of [[21, 22], [21, 22, 23, 29], [21, 22, 29]]) {
            const e = await caught(reorderRanks(ORG, ids));
            expect(e, String(ids)).toBeInstanceOf(RenderableDenial);
            expect(e).toMatchObject({ clientCode: 'STALE_LIST', httpStatus: 409 });
            expect((e as Error).message).toBe(STRUCTURE_STALE_WORDS);
        }
        expect(h.db.rows('ranks').map((x) => x.sort_order)).toEqual([10, 20, 30, 10]);
        expect(h.db.broadcasts).toEqual([]);
    });

    // Another org's id answered and audited as a benign stale screen, with no id on the line — a cross-org probe could
    // not be told from a race. The answer stays the stale screen's (no oracle about another org's ids); the audit line
    // is the cross-org one, naming the id, and the function is never called.
    it('another org\'s rank or unit in a reorder is audited cross-org, naming it — the client sees only a stale list', async () => {
        const e = await caught(reorderRanks(ORG, [21, 22, 23, 29]));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'STALE_LIST', httpStatus: 409, auditEvent: 'authz.cross_org.denied' });
        expect((e as SecurityDenial).auditFields).toEqual({ organizationId: ORG, kind: 'ranks', rankId: 29, notInOrg: 1 });
        expect((e as Error).message).toBe(STRUCTURE_STALE_WORDS);
        const u = await caught(reorderUnits(ORG, [32, 39], 31));
        expect(u).toMatchObject({ clientCode: 'STALE_LIST', auditEvent: 'authz.cross_org.denied' });
        expect((u as SecurityDenial).auditFields).toEqual({ organizationId: ORG, kind: 'units', unitId: 39, notInOrg: 1 });
        expect(h.db.rpcs()).toEqual([]);
        // A same-org set change is still the plain stale refusal, from the function.
        const stale = await caught(reorderRanks(ORG, [21, 22]));
        expect(stale).toMatchObject({ auditEvent: 'structure.reorder.stale_refused' });
    });

    it('one set of siblings under a parent; the parent travels to the function', async () => {
        await reorderUnits(ORG, [33, 32], 31);
        expect(h.db.rpcs('structure_reorder').map((c) => c.args)).toEqual([{ p_org: ORG, p_kind: 'units', p_ids: [33, 32], p_parent: 31 }]);
        expect(h.db.rows('units').filter((u) => u.parent_unit_id === 31).map((u) => [u.id, u.sort_order])).toEqual([[32, 20], [33, 10]]);
        // the top level is its own set
        await reorderUnits(ORG, [34, 31], null);
        expect(h.db.rpcs('structure_reorder')[1].args).toEqual({ p_org: ORG, p_kind: 'units', p_ids: [34, 31] });
        const e = await caught(reorderUnits(ORG, [32, 33, 34], 31));
        expect(e).toMatchObject({ clientCode: 'STALE_LIST' });
    });

    it('a move made from an order somebody else has changed since is 409 STALE_LIST, and theirs stands', async () => {
        const places = (table: string) => h.db.rows(table).filter((r) => r.organization_id === ORG).map((r) => [r.id, r.sort_order]);
        await reorderRanks(ORG, [23, 21, 22]);
        await reorderUnits(ORG, [33, 32], 31);
        const [ranks, units] = [places('ranks'), places('units')];
        const called = h.db.rpcs('structure_reorder').length;
        for (const e of [await caught(reorderRanks(ORG, [22, 21, 23], [21, 22, 23])), await caught(reorderUnits(ORG, [32, 33], 31, [32, 33]))]) {
            expect(e).toBeInstanceOf(RenderableDenial);
            expect(e).toMatchObject({ clientCode: 'STALE_LIST', httpStatus: 409, auditEvent: 'structure.reorder.stale_refused' });
            expect((e as Error).message).toBe(STRUCTURE_STALE_WORDS);
        }
        // A base that is not the set being ordered is no better.
        expect(await caught(reorderRanks(ORG, [22, 21, 23], [23, 21]))).toMatchObject({ clientCode: 'STALE_LIST' });
        expect(await caught(reorderRanks(ORG, [22, 21, 23], [23, 21, 29]))).toMatchObject({ clientCode: 'STALE_LIST' });
        expect(h.db.rpcs('structure_reorder')).toHaveLength(called);
        expect([places('ranks'), places('units')]).toEqual([ranks, units]);
        // Made from the order as it is now, they go; an older page's, with no base, as before.
        await reorderRanks(ORG, [22, 23, 21], [23, 21, 22]);
        await reorderUnits(ORG, [32, 33], 31, [33, 32]);
        await reorderRanks(ORG, [21, 22, 23]);
        expect(h.db.rpcs('structure_reorder')).toHaveLength(called + 3);
    });

    it('rows never put in order share a place: tied ranks go by id, tied units in whichever order the browser\'s language gave them', async () => {
        for (const r of [...h.db.rows('ranks'), ...h.db.rows('units')]) r.sort_order = r.id === 22 ? null : 0;
        expect(await caught(reorderRanks(ORG, [23, 21, 22], [22, 21, 23]))).toMatchObject({ clientCode: 'STALE_LIST' });
        await reorderRanks(ORG, [23, 21, 22], [21, 22, 23]);
        await reorderUnits(ORG, [33, 32], 31, [33, 32]);
        for (const r of h.db.rows('units')) r.sort_order = 0;
        await reorderUnits(ORG, [33, 32], 31, [32, 33]);
    });

    it('a malformed list is refused in words before the function is called', async () => {
        // Plain words, never a label and a colon: `Ranks: ...` reads as one of our own names and answers the generic words.
        const cases: Array<[unknown, string]> = [
            [[], 'The new order of ranks is missing.'],
            [[21, 21, 22], 'The new order names a rank twice.'],
            [['21', 22, 23], 'The new order holds something that is not a rank.'],
            [[21, -2], 'The new order holds something that is not a rank.'],
            ['all', 'The new order of ranks is missing.'],
            [null, 'The new order of ranks is missing.'],
        ];
        for (const [ids, words] of cases) {
            await expect(reorderRanks(ORG, ids)).rejects.toThrow(words);
        }
        await expect(reorderUnits(ORG, [32, 32], null)).rejects.toThrow('The new order names a unit twice.');
        expect(h.db.rpcs()).toEqual([]);
    });
});

describe('ranks — the short name', () => {
    it('is trimmed, 1-8 characters, no control character; empty clears it; refused, never truncated', async () => {
        await updateRankChecked(ORG, { id: 22, abbreviation: '  Lt  ' });
        expect(h.db.rows('ranks').find((r) => r.id === 22)?.abbreviation).toBe('Lt');
        await updateRankChecked(ORG, { id: 22, abbreviation: '' });
        expect(h.db.rows('ranks').find((r) => r.id === 22)?.abbreviation).toBeNull();
        await expect(updateRankChecked(ORG, { id: 22, abbreviation: 'Lieutenant' })).rejects.toThrow('A short name is at most 8 characters.');
        await expect(updateRankChecked(ORG, { id: 22, abbreviation: 'L\u0007' })).rejects.toThrow('A short name cannot hold a control character.');
        await expect(updateRankChecked(ORG, { id: 22, abbreviation: 7 })).rejects.toThrow('A short name is text.');
    });

    it('a new rank goes to the bottom of the ladder, ten below the lowest', async () => {
        const { id } = await addRankChecked(ORG, { name: 'Cadet', abbreviation: 'Cdt' });
        expect(h.db.rows('ranks').find((r) => r.id === id)).toMatchObject({ organization_id: ORG, name: 'Cadet', abbreviation: 'Cdt', sort_order: 40 });
    });

    // sort_order is nullable and a descending order puts NULLs first — one unordered rank made the "lowest" read as
    // 0, and the new rank landed at 10, mid-ladder.
    it('a rank with no order does not decide where the bottom is', async () => {
        h.db.tables.ranks.push({ id: 25, organization_id: ORG, name: 'Unsorted', sort_order: null, abbreviation: null });
        const { id } = await addRankChecked(ORG, { name: 'Cadet' });
        expect(h.db.rows('ranks').find((r) => r.id === id)?.sort_order).toBe(40);
    });
});

describe('ranks — the insignia', () => {
    const HELD = 'https://cdn.example.org/lt.webp';
    const icon = (id: number) => h.db.rows('ranks').find((r) => r.id === id)?.icon_url;

    it('an address that would not be kept is refused in words: the one held stays, and no rank is made', async () => {
        await updateRankChecked(ORG, { id: 22, iconUrl: HELD });
        const before = h.db.rows('ranks').length;
        for (const bad of ['http://cdn.example.org/lt.png', 'https://cdn.example.org/lt.svg', 'https://cdn.example.org/lt', '/etc/lt.png', 7]) {
            for (const write of [updateRankChecked(ORG, { id: 22, name: 'Renamed', iconUrl: bad }), addRankChecked(ORG, { name: 'Cadet', iconUrl: bad })]) {
                const err = await caught(write);
                expect(err, String(bad)).toBeInstanceOf(BadRequest);
                expect((err as Error).message).toBe('That image link would not be kept: use an https link to a PNG, JPEG, WEBP, GIF or AVIF.');
            }
        }
        expect(icon(22)).toBe(HELD);
        expect(h.db.rows('ranks').find((r) => r.id === 22)?.name).not.toBe('Renamed');
        expect(h.db.rows('ranks')).toHaveLength(before);
    });

    it('an upload and a default insignia are kept as sent, on both writes; empty clears it', async () => {
        const { id } = await addRankChecked(ORG, { name: 'Cadet', iconUrl: HELD });
        expect(icon(id)).toBe(HELD);
        await updateRankChecked(ORG, { id, iconUrl: '/media/rank-2.png' });
        expect(icon(id)).toBe('/media/rank-2.png');
        await updateRankChecked(ORG, { id, iconUrl: null });
        expect(icon(id)).toBeNull();
        await updateRankChecked(ORG, { id, iconUrl: HELD });
        await updateRankChecked(ORG, { id, iconUrl: '' });
        expect(icon(id)).toBeNull();
    });
});

describe('what reads one object', () => {
    it('parses only kind:id', () => {
        expect(parseReadsParam('unit:32')).toEqual({ kind: 'unit', id: 32 });
        for (const bad of ['unit:0', 'unit:-1', 'unit:', 'units:32', 'unit:32;drop', 'rank:1e3', 32, null]) expect(parseReadsParam(bad), String(bad)).toBeNull();
    });

    it('another org\'s object is null (one 404), and our own is counted per reader (members as the delete counts them)', async () => {
        expect(await getStructureReads(ORG, 'unit', 39)).toBeNull();
        const r = await getStructureReads(ORG, 'rank', 23);
        // Ben holds Ensign; Cy (a Client) does not count.
        expect(r?.readers.find((x) => x.table === 'users' && x.column === 'rank_id')?.count).toBe(1);
        expect(r?.readers.find((x) => x.table === 'rank_mappings')?.count).toBe(1);
        expect(r?.readers.find((x) => x.table === 'personnel_positions')?.count).toBe(0);
    });

    // An award held only by a member who has LEFT read "members holding it: 1 (blocks)" — and then the delete went
    // through. The reads count holders exactly as the delete does. A course requirement keys on (organization_id,
    // certification_id); its reader counts by the certification, in this org only.
    it('an org-pair reader counts by its own column, this org\'s rows only', async () => {
        h.db.tables.academy_course_requirements = [
            { id: 'q1', organization_id: ORG, course_id: 'c1', kind: 'certification', certification_id: 41, specialisation_id: null, tenure_days: null },
            { id: 'q2', organization_id: ORG, course_id: 'c2', kind: 'certification', certification_id: 42, specialisation_id: null, tenure_days: null },
            { id: 'q3', organization_id: OTHER, course_id: 'c9', kind: 'certification', certification_id: 41, specialisation_id: null, tenure_days: null },
        ];
        const r = await getStructureReads(ORG, 'certification', 41);
        expect(r?.readers.find((x) => x.table === 'academy_course_requirements')).toMatchObject({ effect: 'blocks', count: 1, words: 'courses requiring it' });
    });

    it('an award only a departed member held reads 0 holders, and the delete agrees', async () => {
        const r = await getStructureReads(ORG, 'certification', 42);
        expect(r?.readers.find((x) => x.table === 'user_certifications')?.count).toBe(0);
        await deleteCertificationChecked(ORG, 42);
        expect(h.db.rows('certifications').map((c) => c.id)).not.toContain(42);
    });
});

describe('the structure subset — a failed read is unavailable, never empty', () => {
    it('reads every block when every read works; "listed in HR" only for hr:view', async () => {
        const s = await getStructure(ORG, { permissions: ['hr:view'] });
        expect(s.units.state).toBe('ok');
        expect(s.ranks.state).toBe('ok');
        expect(s.positions.state).toBe('ok');
        expect(s.unassigned).toEqual({ state: 'ok', data: 0 });
        expect(s.hrListings).toBe('shown');
        const positions = s.positions.state === 'ok' ? s.positions.data : [];
        expect(positions.find((p) => p.id === 63)).toMatchObject({ holders: 0, listedInHr: true, filledOnRecord: false });
        expect(positions.find((p) => p.id === 61)).toMatchObject({ holders: 2, requirements: [{ kind: 'certification', certificationId: 41 }] });
        const without = await getStructure(ORG, { permissions: [] });
        expect(without.hrListings).toBe('withheld');
        const p63 = without.positions.state === 'ok' ? without.positions.data.find((p) => p.id === 63) : null;
        expect(p63 && 'listedInHr' in p63).toBe(false);
    });

    it('the members read failing makes every member-counted block unavailable', async () => {
        h.db.fail = (c) => (c.table === 'users' ? { code: '57014', message: 'timeout' } : null);
        const s = await getStructure(ORG, { permissions: [] });
        expect(s.units).toEqual({ state: 'unavailable' });
        expect(s.ranks).toEqual({ state: 'unavailable' });
        expect(s.positions).toEqual({ state: 'unavailable' });
        expect(s.unassigned).toEqual({ state: 'unavailable' });
    });

    // 2e draws "holders · live reports" per clearance level, and no read supplied either — a client counting them from the
    // roster (clearance narrowed) or from intel lists (clearance-filtered) would show silently smaller numbers.
    it('the clearance levels, counted on the server, only for Classification & vetting — and report counts only for a viewer who reads every level', async () => {
        h.db.tables.security_clearances = [
            { id: 91, organization_id: ORG, level: 0, name: 'Open' }, { id: 92, organization_id: ORG, level: 1, name: 'Internal' },
            { id: 93, organization_id: ORG, level: 3, name: 'Confidential' }, { id: 99, organization_id: OTHER, level: 3, name: 'Theirs' },
        ];
        const set = (id: number, clearance: number) => { const u = h.db.rows('users').find((x) => x.id === id); if (u) u.clearance_level_id = clearance; };
        set(1001, 93); set(1002, 92); set(1003, 93); set(1004, 93);
        h.db.tables.intel_reports = [
            { id: 'i1', organization_id: ORG, classification_level: 3 }, { id: 'i2', organization_id: ORG, classification_level: 3 },
            { id: 'i3', organization_id: ORG, classification_level: 1 }, { id: 'i4', organization_id: OTHER, classification_level: 3 },
        ];
        expect(await getStructure(ORG, { permissions: ['admin:config:units'] })).not.toHaveProperty('classification');
        // Ana and Ben are the live members; Cy is a Client, Dee has left.
        const policy = await getStructure(ORG, { permissions: ['admin:config:clearance'] });
        expect(policy.classification).toEqual({ state: 'ok', data: [
            { id: 91, level: 0, name: 'Open', holders: 2 }, { id: 92, level: 1, name: 'Internal', holders: 2 }, { id: 93, level: 3, name: 'Confidential', holders: 1 },
        ] });
        const intel = await getStructure(ORG, { permissions: ['admin:config:clearance', 'intel:manage'] });
        expect(intel.classification?.state === 'ok' && intel.classification.data.map((l) => [l.level, l.reports])).toEqual([[0, 0], [1, 1], [3, 2]]);
        // admin:access no longer reads every level (lib/intelAccess.ts; the mirror of intel.ts canBypassClearance).
        const admin = await getStructure(ORG, { permissions: ['admin:config:clearance', 'admin:access'] });
        expect(admin.classification?.state === 'ok' && admin.classification.data.map((l) => l.reports)).toEqual([undefined, undefined, undefined]);
        h.db.fail = (c) => (c.table === 'security_clearances' ? { code: '57014', message: 'timeout' } : null);
        expect((await getStructure(ORG, { permissions: ['admin:config:clearance'] })).classification).toEqual({ state: 'unavailable' });
    });

    // A Client role that cannot be placed made readLiveMembers keep everyone — every member count included the Clients,
    // as if nothing had failed. It is unknown now: the member-counted blocks are unavailable.
    it('the Client role failing to place makes every member-counted block unavailable, never a count with Clients in it', async () => {
        h.db.fail = (c) => (c.table === 'roles' ? { code: '57014', message: 'timeout' } : null);
        const s = await getStructure(ORG, { permissions: [] });
        expect(s.units).toEqual({ state: 'unavailable' });
        expect(s.ranks).toEqual({ state: 'unavailable' });
        expect(s.positions).toEqual({ state: 'unavailable' });
        expect(s.unassigned).toEqual({ state: 'unavailable' });
    });

    it('each whole list is one statement, its count on the page (a save reads this chart again: it was two, one after the other)', async () => {
        h.db.calls.length = 0;
        const s = await getStructure(ORG, { permissions: ['admin:config:clearance', 'intel:manage'] });
        expect([s.units.state, s.ranks.state, s.positions.state, s.classification?.state]).toEqual(['ok', 'ok', 'ok', 'ok']);
        const statements = (table: string) => h.db.calls.filter((c) => c.table === table).length;
        expect(Object.fromEntries(['units', 'ranks', 'personnel_positions', 'position_requirements', 'security_clearances', 'users'].map((t) => [t, statements(t)])))
            .toEqual({ units: 1, ranks: 1, personnel_positions: 1, position_requirements: 1, security_clearances: 1, users: 1 });
    });

    it('the requirements read failing takes the positions block only', async () => {
        h.db.fail = (c) => (c.table === 'position_requirements' ? { code: '42P01', message: 'missing' } : null);
        const s = await getStructure(ORG, { permissions: [] });
        expect(s.positions).toEqual({ state: 'unavailable' });
        expect(s.units.state).toBe('ok');
        expect(s.ranks.state).toBe('ok');
    });
});

// A position's WANT (null = No cap) and where its vacancies are advertised.
describe('a position\'s WANT and advertising', () => {
    it('create and update store them; a row without them reads as No cap, not advertised', async () => {
        const { id } = await createPosition(ORG, { name: 'Ward Medic', want: 3, advertise: 'external' });
        expect(h.db.rows('personnel_positions').find((p) => p.id === id)).toMatchObject({ want: 3, advertise: 'external' });
        await updatePosition(ORG, id, { want: null, advertise: 'internal' });
        expect(h.db.rows('personnel_positions').find((p) => p.id === id)).toMatchObject({ want: null, advertise: 'internal' });
        const s = await getStructure(ORG, { permissions: [] });
        if (s.positions.state !== 'ok') throw new Error('expected positions');
        expect(s.positions.data.find((p) => p.id === id)).toMatchObject({ want: null, advertise: 'internal' });
        expect(s.positions.data.find((p) => p.id === 62)).toMatchObject({ want: null, advertise: 'none' });
    });

    it('a WANT that is not a whole number from 1 to 999, or advertising off the list, is refused in words; nothing is written', async () => {
        for (const want of [0, -1, 1000, 2.5, '3']) {
            await expect(createPosition(ORG, { name: 'X', want })).rejects.toThrow('Wanted is a whole number from 1 to 999, or no cap.');
            await expect(updatePosition(ORG, 62, { want })).rejects.toThrow('Wanted is a whole number from 1 to 999, or no cap.');
        }
        for (const advertise of ['public', null, 1]) {
            await expect(updatePosition(ORG, 62, { advertise })).rejects.toThrow('Advertise is not at all, internally, externally or both.');
        }
        untouched('personnel_positions');
    });
});
