// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { OperationFullLegQuery } from '../lib/db/memberRecord';

// =============================================================================
// The Operations verdict, held by every reader of lib/db/memberRecord.ts operationFullLegs
// =============================================================================
// A member's record (its took-part rows and their count), its operations history page and the unit page's "what it has
// done" name an operation only where the Operations module's own verdict (lib/operations/projection.ts operationVerdict)
// gives the viewer that operation in FULL. A PIN operation (is_special) the viewer neither commands (operations:manage, the
// owner) nor sits on nor deputises (a live run grant) is a stub there: here it takes no row, no name, no role and no count.
// Each caller is driven against the verdict over the PostgREST-shaped fake (tests/fixtures/personnelRecordDb.ts, which
// evaluates the embeds, the anti-join, the or() trees and the exact head counts), for an off-roster viewer, an on-roster
// viewer, a deputy, the owner and operations:manage, and the legs alone (a draft and a Scheduled PIN operation, where a
// deputy's grant is live) against the verdict for every viewer shape.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb> }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async () => true,
}));

import { makeRecordDb, type Row } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, PEER, CLIENT_ROLE, VIEWERS, viewerOf, seedRecordOrg } from './fixtures/personnelRecordSeed';
import type { User } from '../types';
const { getPersonnelRecord, getPersonnelHistoryPage, operationFullLegs } = await import('../lib/db/memberRecord');
/** The fake's builder, typed as the legs read it (it is a PostgREST-shaped chain). */
type FakeLegQuery = OperationFullLegQuery<FakeLegQuery>;
const operationsQuery = () => h.db.client.from('operations') as unknown as { select(columns: string, options?: { count: 'exact'; head: true }): FakeLegQuery };
const { readUnitOperations } = await import('../lib/db/unitPage');
const { USER_SELECT_QUERY } = await import('../lib/db/users');
const { operationVerdict, operationViewerFlags } = await import('../lib/operations/projection');

const CTX = { clientRoleId: CLIENT_ROLE };
const PIN_NAME = 'OPERATION NIGHTFALL (PIN)';
const UNIT = 12;
const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const tables = (): Record<string, Row[]> => h.db.state.tables as Record<string, Row[]>;
const opRow = (id: string): Row => tables().operations.find((o) => o.id === id) as Row;

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    tables().operation_grants = [];
    // A is the subject's PIN operation (they flew it as Pilot), in the unit, open to the peer's clearance and caveats.
    Object.assign(opRow('A'), { is_special: true, name: PIN_NAME, unit_id: UNIT });
    Object.assign(opRow('C'), { unit_id: UNIT });
});

/** The verdict for this viewer on one seeded operation, from its own rows. */
function verdictOf(opId: string, viewer: User): 'hidden' | 'stub' | 'full' {
    const o = opRow(opId);
    const src = {
        id: String(o.id), status: String(o.status), type: 'Combat' as never, organizationId: String(o.organization_id),
        ownerId: Number(o.owner_id), isSpecial: o.is_special === true, clearanceLevel: (o.clearance_level as number | null) ?? null,
        limitingMarkers: tables().operation_limiting_markers.filter((m) => m.operation_id === opId).map((m) => ({ id: Number(m.marker_id) })),
    };
    const onRoster = tables().operation_participants.some((p) => p.operation_id === opId && p.user_id === viewer.id);
    const liveRunGrant = tables().operation_grants.some((g) => g.operation_id === opId && g.user_id === viewer.id && g.scope === 'run' && g.organization_id === ORG)
        && ['Scheduled', 'Active'].includes(String(o.status));
    return operationVerdict(src, viewer, operationViewerFlags(src, viewer, { onRoster, liveRunGrant }));
}

/** What each caller shows the viewer of op A: its record row, the record's count delta, the history page's row, the unit's. */
async function shownEverywhere(viewer: User) {
    const rec = wire(await getPersonnelRecord(ORG, SUBJECT, viewer, CTX)) as unknown as {
        operations: { state: string; data: Array<{ id: string; name: string; role: string | null }> };
        counts: { operations: { state: string; data: number } };
    };
    const page = wire(await getPersonnelHistoryPage(ORG, SUBJECT, viewer, 'operations', { before: '2030-01-01T00:00:00.000Z', beforeId: 'ffffffff-ffff-4fff-bfff-ffffffffffff' }, CTX)) as unknown as {
        kind: string; page: { state: string; data: { rows: Array<{ id: string; name: string }> } };
    };
    const unit = await readUnitOperations(ORG, UNIT, viewer);
    expect(rec.operations.state).toBe('ok');
    expect(page.kind === 'page' && page.page.state === 'ok').toBe(true);
    return {
        record: rec.operations.data.find((r) => r.id === 'A') ?? null,
        recordIds: rec.operations.data.map((r) => r.id).sort(),
        count: rec.counts.operations.data,
        page: page.page.data.rows.find((r) => r.id === 'A') ?? null,
        unit: unit.rows.find((r) => r.id === 'A') ?? null,
        all: JSON.stringify([rec.operations, page, unit]),
    };
}

const peer = (): User => viewerOf(VIEWERS.peer());

describe('a PIN operation on the record, its count, the history page and the unit page', () => {
    it('off its roster: the verdict is a stub, so no caller names it, counts it or gives the subject\'s role', async () => {
        const v = peer();
        expect(verdictOf('A', v)).toBe('stub');
        const got = await shownEverywhere(v);
        expect(got.record).toBeNull();
        expect(got.page).toBeNull();
        expect(got.unit).toBeNull();
        expect(got.all).not.toContain(PIN_NAME);
        // The count is exactly the rows the verdict gives in full (the record's other fixtures: A, D, E, H, I less A).
        expect(got.count).toBe(got.recordIds.length);
        expect(got.recordIds).not.toContain('A');
    });

    it('on its roster: the verdict is full, and every caller names it', async () => {
        tables().operation_participants.push({ operation_id: 'A', user_id: PEER, role_requested: null, attendance_status: 'Registered' });
        const v = peer();
        expect(verdictOf('A', v)).toBe('full');
        const got = await shownEverywhere(v);
        expect(got.record).toMatchObject({ id: 'A', name: PIN_NAME, role: 'Pilot' });
        expect(got.page).toMatchObject({ id: 'A', name: PIN_NAME });
        expect(got.unit).toMatchObject({ id: 'A', name: PIN_NAME });
        expect(got.count).toBe(got.recordIds.length);
    });

    it('a run grant on a concluded operation is not live: still a stub, still never named', async () => {
        tables().operation_grants.push({ id: 1, organization_id: ORG, operation_id: 'A', user_id: PEER, scope: 'run', granted_by: 1, created_at: '2026-01-01T00:00:00.000Z' });
        const v = peer();
        expect(verdictOf('A', v)).toBe('stub');
        expect((await shownEverywhere(v)).all).not.toContain(PIN_NAME);
    });

    it('its owner and operations:manage read it in full, everywhere', async () => {
        opRow('A').owner_id = PEER;
        const owner = peer();
        expect(verdictOf('A', owner)).toBe('full');
        expect((await shownEverywhere(owner)).record).toMatchObject({ name: PIN_NAME });
        opRow('A').owner_id = 1;
        const manager = viewerOf(VIEWERS.dispatcher());
        expect(verdictOf('A', manager)).toBe('full');
        const got = await shownEverywhere(manager);
        expect(got.record).toMatchObject({ name: PIN_NAME });
        expect(got.unit).toMatchObject({ name: PIN_NAME });
    });
});

describe('the legs alone equal the verdict\'s full set, for every viewer shape (drafts and live deputies included)', () => {
    it('over open, PIN and draft operations in each status, on and off the roster, with and without a run grant', async () => {
        const extra: Row[] = [];
        let n = 0;
        for (const status of ['Planning', 'Scheduled', 'Active', 'Concluded']) {
            for (const special of [false, true]) {
                for (const fact of ['none', 'roster', 'deputy', 'both']) {
                    n += 1;
                    const id = `X${n}`;
                    extra.push({ id, organization_id: ORG, name: `Op ${id}`, status, created_at: '2026-03-01T00:00:00.000Z', owner_id: 1, clearance_level: 0, is_special: special });
                    if (fact === 'roster' || fact === 'both') tables().operation_participants.push({ operation_id: id, user_id: PEER, role_requested: null, attendance_status: null });
                    if (fact === 'deputy' || fact === 'both') tables().operation_grants.push({ id: n, organization_id: ORG, operation_id: id, user_id: PEER, scope: 'run', granted_by: 1, created_at: '2026-01-01T00:00:00.000Z' });
                }
            }
        }
        // A grant of another scope, or recorded in another org, is no deputy.
        extra.push({ id: 'Y1', organization_id: ORG, name: 'Op Y1', status: 'Active', created_at: '2026-03-01T00:00:00.000Z', owner_id: 1, clearance_level: 0, is_special: true });
        tables().operation_grants.push({ id: 900, organization_id: ORG, operation_id: 'Y1', user_id: PEER, scope: 'debrief', granted_by: 1, created_at: '2026-01-01T00:00:00.000Z' });
        tables().operations.push(...extra);
        for (const v of [peer(), viewerOf(VIEWERS.dispatcher()), viewerOf(VIEWERS.hr()), viewerOf(VIEWERS.self())]) {
            const legs = operationFullLegs(ORG, v, (gated, head, embeds) => operationsQuery()
                .select(`id${gated ? ', unheld:operation_limiting_markers(marker_id)' : ''}${embeds}`, head ? { count: 'exact', head: true } : undefined)
                .eq('organization_id', ORG));
            const rows: string[] = [];
            let counted = 0;
            for (const leg of legs) {
                const res = await leg(false) as unknown as { data: Array<{ id: string }> | null; error: unknown };
                expect(res.error).toBeNull();
                rows.push(...(res.data ?? []).map((r) => r.id));
                const head = await leg(true) as unknown as { count: number | null; error: unknown };
                expect(head.error).toBeNull();
                counted += head.count ?? 0;
            }
            // Disjoint: no operation on two legs, and the counts add to the union.
            expect(new Set(rows).size, `viewer ${v.id}`).toBe(rows.length);
            expect(counted, `viewer ${v.id}`).toBe(rows.length);
            const full = tables().operations.filter((o) => o.organization_id === ORG).map((o) => String(o.id)).filter((id) => verdictOf(id, v) === 'full');
            expect(rows.sort(), `viewer ${v.id}`).toEqual(full.sort());
        }
    });
});
