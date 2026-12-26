import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The viewer's own run grant rides the operation row's statement (`my_run:operation_grants(operation_id)`, filtered in SQL to
// their user id, the run scope and their org) on both legs of the list, the joint legs and the by-id head, so the list, the by-id
// read and the board's verdict send no grant read of their own. The rule a grant must also meet stays in code. The matrix: for
// each case the deputy flag the list, the by-id read and the verdict decide is the old per-operation rule's (hasLiveRunGrant, the
// dispatcher's bypass), and none of them reads operation_grants. Mutation-proved: each of the embed's three filters left off (the
// user id, the org, the scope), and the status rule dropped from liveRunGrantsOf; each turns a case red. Its org rule is held
// twice (the projection's deputy flag asks the operation's org again, lib/operations/projection.ts), so dropping it alone turns
// nothing red.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, HOST, ALLY, OP, U, ROLE, VIEWER } = await import('./fixtures/opGuestWorld');
const { getOperations, getOperationById, getFullOperationDetails, operationBoardVerdict } = await import('../lib/db/ops');
const { hasLiveRunGrant } = await import('../lib/db/opGrants');
const { makeM02Fake } = await import('./fixtures/m02Fake');
import type { HydratedOperation, User } from '../types';

/** A host member off the roster, the one the world's grant names. */
const HUGO = { id: U.hugo, organizationId: HOST, roleId: ROLE.hostMember, permissions: ['operations:view'], name: 'Hugo Host' } as unknown as User;
const ALICE = VIEWER.allyMember as unknown as User;
const op = () => world.rows.operations[0];
const grant = (extra: Record<string, unknown> = {}) => ({ id: 1, organization_id: HOST, operation_id: OP, user_id: U.hugo, scope: 'run', ...extra });

const CASES: Array<{ name: string; viewer: User; arrange: () => void; deputy: boolean }> = [
    { name: 'a live grant (Active)', viewer: HUGO, arrange: () => undefined, deputy: true },
    { name: 'a live grant (Scheduled)', viewer: HUGO, arrange: () => { op().status = 'Scheduled'; }, deputy: true },
    { name: 'the grant revoked', viewer: HUGO, arrange: () => { world.rows.operation_grants = []; }, deputy: false },
    { name: 'another member\'s grant', viewer: HUGO, arrange: () => { world.rows.operation_grants = [grant({ user_id: U.hana })]; }, deputy: false },
    { name: 'a grant of another scope', viewer: HUGO, arrange: () => { world.rows.operation_grants = [grant({ scope: 'view' })]; }, deputy: false },
    { name: 'a grant row of another org', viewer: HUGO, arrange: () => { world.rows.operation_grants = [grant({ organization_id: ALLY })]; }, deputy: false },
    {
        name: 'the joint leg: an ally\'s member with a grant row of their own org on the host\'s operation', viewer: ALICE,
        arrange: () => { world.rows.operation_grants = [grant({ organization_id: ALLY, user_id: U.alice })]; }, deputy: false,
    },
    {
        name: 'the joint leg: an ally\'s member with a grant row of the host org', viewer: ALICE,
        arrange: () => { world.rows.operation_grants = [grant({ user_id: U.alice })]; }, deputy: false,
    },
    { name: 'a concluded operation', viewer: HUGO, arrange: () => { op().status = 'Concluded'; op().active_end_time = '2026-10-20T21:00:00.000Z'; op().debrief_locks_at = '2099-01-01T00:00:00.000Z'; }, deputy: false },
];

const deputyOf = (read: unknown): boolean | undefined => (read as HydratedOperation | null)?.viewer?.deputy;

// An operation row answers only what its select names.
beforeEach(() => { resetOpGuestWorld(); world.projectTables.add('operations'); });

describe('the viewer\'s run grant on the row: the list, the by-id read and the verdict decide as the per-operation rule', () => {
    for (const c of CASES) {
        it(`${c.name}: ${c.deputy ? 'a deputy' : 'no deputy'}, and no grant read`, async () => {
            c.arrange();
            // The old rule, per operation (two statements: the operation's status, then the grant).
            expect(await hasLiveRunGrant(c.viewer.organizationId as string, OP, c.viewer.id)).toBe(c.deputy);
            world.reads = [];
            const listed = (await getOperations(c.viewer)).find((o) => o.id === OP);
            const byId = await getOperationById(OP, c.viewer);
            expect(await operationBoardVerdict(OP, c.viewer)).toBe('full');
            expect(world.reads).not.toContain('operation_grants');
            // The mirror an ally reads carries no flags of the host's: no deputy either way.
            expect(deputyOf(listed) === true).toBe(c.deputy);
            expect(deputyOf(byId) === true).toBe(c.deputy);
            // The by-id read carries no long text for anyone; the detail carries the commander's notes to the staff and the
            // deputies alone.
            expect((byId as HydratedOperation).commanderNotes).toBeUndefined();
            const detail = await getFullOperationDetails(OP, HOST, c.viewer);
            expect((detail as HydratedOperation).commanderNotes === 'Staff only.').toBe(c.deputy);
        });

        if (c.viewer === HUGO) {
            it(`${c.name}, a PIN operation off the roster: ${c.deputy ? 'the record' : 'the stub'} for the list, the by-id read and the verdict`, async () => {
                c.arrange();
                op().is_special = true;
                const expected = c.deputy ? 'full' : 'stub';
                world.reads = [];
                expect(await operationBoardVerdict(OP, c.viewer)).toBe(expected);
                const byId = await getOperationById(OP, c.viewer);
                const listed = (await getOperations(c.viewer)).find((o) => o.id === OP);
                for (const read of [byId, listed]) expect(Array.isArray((read as HydratedOperation).participants) ? 'full' : 'stub').toBe(expected);
                expect(world.reads).not.toContain('operation_grants');
            });
        }
    }

    it('both worlds model an embed filter or throw, never an answer with the filter dropped', async () => {
        type Read = { select: (c: string) => { eq: (c: string, v: unknown) => PromiseLike<{ data: unknown }> } };
        const m02 = makeM02Fake({ operations: [{ id: OP, organization_id: HOST }], operation_grants: [], operation_allied_orgs: [{ operation_id: OP, organization_id: ALLY }] });
        const guest = (t: string) => world.supabase.from(t) as unknown as Read;
        const m02From = (t: string) => m02.client.from(t) as unknown as Read;
        const refused = (from: (t: string) => Read, cols: string, col: string) =>
            expect(Promise.resolve().then(() => from('operations').select(cols).eq(col, ALLY))).rejects.toThrow(/unmodelled/);
        for (const from of [guest, m02From]) {
            // The grant embed: built, narrowed, the parent row kept.
            const ok = await from('operations').select('id, my_run:operation_grants(operation_id)').eq('my_run.user_id', U.hugo);
            expect(ok.data).toHaveLength(1);
            // An embed the select does not name, and one the row holds whole that the world does not build: each throws.
            await refused(from, 'id', 'vgrant.user_id');
            await refused(from, 'id, unit:units(id)', 'unit.id');
        }
        await refused(guest, 'id, ally:operation_allied_orgs!inner(organization_id)', 'ally.organization_id');
        const inner = (org: string) => m02From('operations').select('id, ally:operation_allied_orgs!inner(organization_id)').eq('ally.organization_id', org);
        expect((await inner(ALLY)).data).toHaveLength(1);
        expect((await inner(HOST)).data).toHaveLength(0);
    });

    it('the grant is asked of the viewer alone, in SQL: another grantee\'s row is never read as theirs', async () => {
        // Hana's grant beside Hugo's: Hana (staff anyway) and Hugo each read only their own row, never the other's.
        world.rows.operation_grants.push(grant({ id: 2, user_id: U.hana }));
        world.rows.operation_grants = world.rows.operation_grants.filter((g) => g.user_id !== U.hugo);
        expect(deputyOf(await getOperationById(OP, HUGO))).toBe(false);
        expect(deputyOf((await getOperations(HUGO)).find((o) => o.id === OP))).toBe(false);
    });
});
