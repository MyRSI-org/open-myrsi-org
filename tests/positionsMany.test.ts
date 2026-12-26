import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, OTHER_ORG, SUBJECT, PEER, HR, FOREIGN, seedRecordOrg } from './fixtures/personnelRecordSeed';

// =============================================================================
// Many positions: a member's positions are their OPEN holdings
// =============================================================================
// Pinned here, by what lands in the tables of a PostgREST-shaped fake (tests/fixtures/personnelRecordDb.ts) and what
// toUser hands the screens.
//   - the staff save sets the member's positions to exactly the list sent: more than two, each opened with who, why and
//     the name, each dropped one closed; the history keeps every row;
//   - toUser reads the open holdings only (closed and unlinked rows are history), in the order taken up;
//   - a position or a member of another org is refused before anything is written, and so is a list that is not a
//     list of ids or is too long.
//   - the bulk assignment ADDS a position and never closes another;
//   - no read or write on these paths names the two retired users columns.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    batches: [] as Array<Array<Record<string, unknown>>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
}));
vi.mock('../lib/db/personnelChanges', () => ({
    recordChange: async (c: Record<string, unknown>) => { h.batches.push([c]); },
    recordChanges: async (cs: Array<Record<string, unknown>>) => { h.batches.push([...cs]); },
    RECORD_CHANGES_MAX: 500,
}));

const { updateUser, bulkAssignUsersPosition, getUserPositionHistory, USER_SELECT_QUERY, USER_LIST_SELECT_QUERY } = await import('../lib/db/users');
const { toUser, heldPositionsOf } = await import('../lib/db/mappers');
const { POSITIONS_PER_MEMBER_MAX } = await import('../lib/db/positionHoldings');

const ADMIN = { id: HR, roleId: 5, permissions: ['admin:user:update'] };
const T0 = '2026-01-01T00:00:00.000Z';
const holdings = () => h.db.state.tables.user_hr_position_history;
const openOf = (userId: number) => holdings().filter((r) => r.user_id === userId && !r.ended_at).map((r) => r.position_id);

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    h.batches = [];
    h.db.state.tables.personnel_positions = [
        { id: 21, organization_id: ORG, name: 'Flight Lead' },
        { id: 22, organization_id: ORG, name: 'Medic' },
        { id: 23, organization_id: ORG, name: 'Gunner' },
        { id: 24, organization_id: ORG, name: 'Quartermaster' },
        { id: 29, organization_id: OTHER_ORG, name: 'Theirs' },
    ];
    h.db.state.tables.user_hr_position_history = [
        { id: 1, organization_id: ORG, user_id: SUBJECT, position_id: 21, position_label: 'Flight Lead', started_at: T0, ended_at: null, end_reason: null },
        { id: 2, organization_id: ORG, user_id: SUBJECT, position_id: 22, position_label: 'Medic', started_at: T0, ended_at: null, end_reason: null },
        { id: 3, organization_id: ORG, user_id: PEER, position_id: 21, position_label: 'Flight Lead', started_at: T0, ended_at: null, end_reason: null },
    ];
});

describe('the staff save holds any number of positions', () => {
    it('more than two: the list is the member\'s positions, each new one opened with who, why-less and its name', async () => {
        await updateUser(SUBJECT, { positionIds: [21, 23, 24] }, ORG, ADMIN);
        expect(openOf(SUBJECT).sort()).toEqual([21, 23, 24]);
        const opened = holdings().filter((r) => r.user_id === SUBJECT && (r.position_id === 23 || r.position_id === 24));
        expect(opened.map((r) => [r.position_id, r.position_label, r.assigned_by, r.organization_id])).toEqual([
            [23, 'Gunner', HR, ORG], [24, 'Quartermaster', HR, ORG],
        ]);
        // Medic was left: its row is closed, never deleted (the history keeps it).
        expect(holdings().find((r) => r.id === 2)).toMatchObject({ position_id: 22, end_reason: 'unassigned' });
        expect(holdings().find((r) => r.id === 2)?.ended_at).toBeTruthy();
        // One batch: one line per position taken up or left.
        expect(h.batches).toHaveLength(1);
        expect(h.batches[0].map((c) => [c.kind, c.fromLabel, c.toLabel])).toEqual([
            ['position', 'Medic', null], ['position', null, 'Gunner'], ['position', null, 'Quartermaster'],
        ]);
    });

    it('the same list again changes nothing and records nothing', async () => {
        await updateUser(SUBJECT, { positionIds: [22, 21] }, ORG, ADMIN);
        expect(h.db.state.writes.filter((w) => w.table === 'user_hr_position_history')).toEqual([]);
        expect(h.batches).toEqual([]);
    });

    it('an empty list ends every position the member holds', async () => {
        await updateUser(SUBJECT, { positionIds: [] }, ORG, ADMIN);
        expect(openOf(SUBJECT)).toEqual([]);
        expect(openOf(PEER)).toEqual([21]);
    });

    it('another org\'s position is refused before anything is written', async () => {
        await expect(updateUser(SUBJECT, { positionIds: [21, 29], jobTitle: 'Changed' }, ORG, ADMIN)).rejects.toThrow('That position is not in this organisation.');
        expect(h.db.state.writes).toEqual([]);
    });

    it('a member of another org is refused before anything is written', async () => {
        await expect(updateUser(FOREIGN, { positionIds: [21] }, ORG, ADMIN)).rejects.toThrow('That member is not in this organisation.');
        expect(h.db.state.writes).toEqual([]);
    });

    it.each([
        ['not a list', 21],
        ['a non-id', [21, 'x']],
        ['a zero', [0]],
        ['too many', Array.from({ length: POSITIONS_PER_MEMBER_MAX + 1 }, (_, i) => i + 1)],
    ])('%s is refused in words, never coerced', async (_what, raw) => {
        await expect(updateUser(SUBJECT, { positionIds: raw }, ORG, ADMIN)).rejects.toThrow(/Choose positions from the list\.|at most \d+ positions/);
        expect(h.db.state.writes).toEqual([]);
    });
});

describe('the bulk assignment adds a position', () => {
    it('each member takes it up; their other positions stay; a holder and a foreign member are skipped', async () => {
        const res = await bulkAssignUsersPosition([SUBJECT, PEER, FOREIGN], 23, ORG, HR);
        expect(res).toEqual({ updated: 2, total: 3, skipped: 1 });
        expect(openOf(SUBJECT).sort()).toEqual([21, 22, 23]);
        expect(openOf(PEER).sort()).toEqual([21, 23]);
        expect(holdings().some((r) => r.user_id === FOREIGN)).toBe(false);
        const again = await bulkAssignUsersPosition([SUBJECT], 23, ORG, HR);
        expect(again).toEqual({ updated: 0, total: 1, skipped: 1 });
        expect(holdings().filter((r) => r.user_id === SUBJECT && r.position_id === 23)).toHaveLength(1);
    });

    it('another org\'s position, or none, is refused', async () => {
        await expect(bulkAssignUsersPosition([SUBJECT], 29, ORG, HR)).rejects.toThrow('That position is not in this organisation.');
        await expect(bulkAssignUsersPosition([SUBJECT], null, ORG, HR)).rejects.toThrow('Choose a position.');
        expect(h.db.state.writes).toEqual([]);
    });
});

describe('what the screens are handed (toUser)', () => {
    const position = (id: number, name: string) => ({ id, name, description: null, icon: null, department: null });

    it('every OPEN holding, in the order taken up; closed and unlinked rows are history; both slots null', () => {
        const u = toUser({
            id: 5, organization_id: ORG, name: 'Ann', position_id: null, secondary_position_id: null,
            holdings: [
                { id: 9, started_at: '2026-03-01T00:00:00Z', ended_at: null, position: position(24, 'Quartermaster') },
                { id: 4, started_at: '2026-01-01T00:00:00Z', ended_at: null, position: position(21, 'Flight Lead') },
                { id: 5, started_at: '2026-02-01T00:00:00Z', ended_at: null, position: position(23, 'Gunner') },
                { id: 2, started_at: '2025-01-01T00:00:00Z', ended_at: '2025-02-01T00:00:00Z', position: position(22, 'Medic') },
                { id: 3, started_at: '2025-01-01T00:00:00Z', ended_at: null, position: null },
            ],
        } as never);
        expect(u?.positions?.map((p) => p.name)).toEqual(['Flight Lead', 'Gunner', 'Quartermaster']);
        expect(u?.position?.name).toBe('Flight Lead');
    });

    it('none held is an empty list and no position, never a placeholder', () => {
        expect(heldPositionsOf(null)).toEqual([]);
        const u = toUser({ id: 6, organization_id: ORG, name: 'Bo', holdings: [] } as never);
        expect(u?.positions).toEqual([]);
        expect(u?.position).toBeUndefined();
    });

    it('the users selects embed the holdings and never the retired slots', () => {
        for (const select of [USER_SELECT_QUERY, USER_LIST_SELECT_QUERY]) {
            expect(select).toContain('holdings:user_hr_position_history!user_hr_position_history_user_id_fkey(');
            expect(select).not.toMatch(/secondary_position_id|personnel_positions!position_id|\bposition_id,/);
        }
    });
});

describe('the record\'s history reads the holdings themselves', () => {
    it('a holding whose position was deleted stays, under the name it had', async () => {
        holdings().push({ id: 7, organization_id: ORG, user_id: SUBJECT, position_id: null, position_label: 'Old Post', started_at: '2024-01-01T00:00:00Z', ended_at: '2024-06-01T00:00:00Z', end_reason: 'position deleted' });
        const rows = await getUserPositionHistory(SUBJECT, ORG, { government: false });
        expect(rows.map((r) => [r.kind, r.positionId, r.positionName])).toEqual([
            ['hr', 21, 'Flight Lead'], ['hr', 22, 'Medic'], ['hr', null, 'Old Post'],
        ]);
    });
});

describe('the retired slots are never touched', () => {
    it('no request on these paths selects, filters or writes users.position_id / secondary_position_id', async () => {
        await updateUser(SUBJECT, { positionIds: [23], rankId: null }, ORG, ADMIN);
        await bulkAssignUsersPosition([PEER], 24, ORG, HR);
        const onUsers = h.db.state.requests.filter((r) => r.table === 'users');
        expect(onUsers.length).toBeGreaterThan(0);
        for (const r of onUsers) {
            const text = JSON.stringify([r.select, r.calls, r.patch]);
            expect(text).not.toMatch(/secondary_position_id|"position_id"|position_id[,)]/);
        }
    });
});
