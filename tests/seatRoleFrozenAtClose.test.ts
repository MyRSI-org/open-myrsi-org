import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// A seat's role is fixed once the operation closes (the phase rules, no new refusal)
// =============================================================================
// By role weight reads each member's seat role, so a role edited after the close would move a split worked out on it.
// The phase rules already hold it: adding or changing a seat (its role with it) is class `live`, refused on a Concluded
// operation and admitted while it runs; deleting one is `plan`, refused once it has gone live; and a settled operation
// cannot reopen (025's guard, tests/opSettledGuards). This pins the classes through the handlers themselves: the write
// guard is replaced by the REAL class rule over a Concluded (or Active) row, so a handler whose class changed, or that
// stopped taking the guard under its own name, turns this red.

const OP = '20000000-0000-4000-8000-0000000000aa';
const ORG = 'org-seat-roles';
const h = vi.hoisted(() => ({ status: 'Concluded', reached: [] as string[] }));
vi.mock('../lib/db/opPhase', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/opPhase')>();
    const { OPERATION_ACTION_RULES } = await import('../lib/operations/phase');
    return {
        ...actual,
        loadOpForWrite: async (input: { action: string; cls?: string }) => {
            h.reached.push(input.action);
            const cls = (input.cls ?? OPERATION_ACTION_RULES[input.action].cls) as Parameters<typeof actual.assertClassAdmits>[0];
            actual.assertClassAdmits(cls, { id: OP, status: h.status as never }, { locksAt: null, locked: false }, null);
            throw new Error('ADMITTED');
        },
    };
});

const { operationActions } = await import('../api/actions/operations');
const { OperationStatus } = await import('../types');
const { OPERATION_PHASE_WORDS } = await import('../lib/operations/phase');

const USER = { id: 1, organizationId: ORG, permissions: ['operations:view', 'operations:manage'] };
const call = (action: 'operation:add_ship_slot' | 'operation:update_ship_slot' | 'operation:delete_ship_slot', status: string) => {
    h.status = status;
    h.reached = [];
    const payload = { operationId: OP, organizationId: ORG, userId: USER.id, user: USER, slotId: 50, data: { seatRole: 'Pilot' } };
    return (operationActions[action] as unknown as (p: typeof payload) => Promise<unknown>)(payload).then(
        () => { throw new Error('the handler wrote past the guard'); },
        (e: unknown) => e as { message: string; clientCode?: string },
    );
};

describe("a seat's role, once the operation has closed", () => {
    for (const action of ['operation:add_ship_slot', 'operation:update_ship_slot'] as const) {
        it(`${action} is refused on a Concluded operation (OP_CONCLUDED), in its words`, async () => {
            const e = await call(action, OperationStatus.Concluded);
            expect(h.reached).toEqual([action]);
            expect(e).toMatchObject({ message: OPERATION_PHASE_WORDS.concluded, clientCode: 'OP_CONCLUDED' });
        });

        it(`${action} is admitted while it runs (class live, not plan)`, async () => {
            for (const status of [OperationStatus.Active, OperationStatus.Planning]) {
                expect((await call(action, status)).message, status).toBe('ADMITTED');
            }
        });
    }

    it('operation:delete_ship_slot is refused once it has gone live, and on a Concluded operation', async () => {
        for (const status of [OperationStatus.Active, OperationStatus.Concluded]) {
            expect(await call('operation:delete_ship_slot', status), status).toMatchObject({ clientCode: 'OP_ORDER_FROZEN' });
        }
        expect((await call('operation:delete_ship_slot', OperationStatus.Planning)).message).toBe('ADMITTED');
    });
});
