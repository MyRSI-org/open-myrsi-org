// The 015 seat functions, modelled over tests/fixtures/m02Fake.ts for the server tests. Their SQL —
// the lock, the trigger and the unique index included — is proven on PGlite 17/18 and real Postgres
// 17/18; these models give the server's callers the same answers and refusals (P0001 op_missing /
// op_concluded / operation_settled / seat_missing / seat_is_ship / seat_full, 23505 for a second
// hold) so the wiring can be tested end to end.
import type { M02Fake, Result, Row, RpcHandler } from './m02Fake';

const p0001 = (message: string): Result => ({ data: null, error: { code: 'P0001', message } });
const opIn = (fake: M02Fake, org: unknown, op: unknown): Row | undefined =>
    (fake.tables.operations ?? []).find((o) => o.id === op && o.organization_id === org);

function event(fake: M02Fake, org: unknown, op: unknown, slot: unknown, user: unknown, kind: 'claim' | 'release', actor: unknown) {
    (fake.tables.operation_seat_events ??= []).push({
        id: fake.nextId(), organization_id: org, operation_id: op, slot_id: slot, user_id: user, kind, actor_id: actor ?? null,
        created_at: new Date().toISOString(),
    });
}

export const takeSeatModel: RpcHandler = (args, fake) => {
    const { p_org, p_op, p_slot, p_user, p_actor } = args;
    if (p_org == null || p_op == null || p_slot == null || p_user == null) return { data: null, error: { code: '22004', message: 'missing' } };
    const op = opIn(fake, p_org, p_op);
    if (!op) return p0001('op_missing');
    if (op.settled_at) return p0001('operation_settled');
    if (op.status === 'Concluded') return p0001('op_concluded');
    const slots = fake.tables.operation_ship_slots ?? [];
    const slot = slots.find((s) => s.id === p_slot && s.operation_id === p_op);
    if (!slot) return p0001('seat_missing');
    const holds = (fake.tables.operation_slot_assignments ??= []);
    const mine = holds.find((h) => h.operation_id === p_op && h.user_id === p_user && h.status === 'assigned');
    if (mine && mine.slot_id === p_slot) return { data: [{ slot_id: p_slot, moved_from: null }], error: null };
    if (slots.some((s) => s.parent_slot_id === p_slot)) return p0001('seat_is_ship');
    const held = holds.filter((h) => h.slot_id === p_slot && h.status === 'assigned').length;
    if (held >= Number(slot.capacity ?? 1)) return p0001('seat_full');
    let movedFrom: unknown = null;
    if (mine) {
        movedFrom = mine.slot_id;
        fake.tables.operation_slot_assignments = holds.filter((h) => h !== mine);
        event(fake, p_org, p_op, movedFrom, p_user, 'release', p_actor);
    }
    const list = fake.tables.operation_slot_assignments;
    const applied = list.find((h) => h.slot_id === p_slot && h.user_id === p_user);
    if (applied) Object.assign(applied, { status: 'assigned', assigned_by: p_actor ?? null });
    else list.push({ id: fake.nextId(), operation_id: p_op, slot_id: p_slot, user_id: p_user, status: 'assigned', assigned_by: p_actor ?? null });
    event(fake, p_org, p_op, p_slot, p_user, 'claim', p_actor);
    const parts = (fake.tables.operation_participants ??= []);
    const part = parts.find((x) => x.operation_id === p_op && x.user_id === p_user);
    const live = op.status === 'Active';
    if (!part) parts.push({ operation_id: p_op, user_id: p_user, attendance_status: 'Registered', is_ready: false, rsvp_status: live ? 'Pending' : 'Accepted', joined_at: new Date().toISOString() });
    else if (!live) part.rsvp_status = 'Accepted';
    return { data: [{ slot_id: p_slot, moved_from: movedFrom }], error: null };
};

export const leaveSeatModel: RpcHandler = (args, fake) => {
    const { p_org, p_op, p_user, p_actor } = args;
    const op = opIn(fake, p_org, p_op);
    if (!op) return p0001('op_missing');
    if (op.settled_at) return p0001('operation_settled');
    if (op.status === 'Concluded') return p0001('op_concluded');
    const holds = (fake.tables.operation_slot_assignments ??= []);
    const mine = holds.find((h) => h.operation_id === p_op && h.user_id === p_user && h.status === 'assigned');
    if (!mine) return { data: null, error: null };
    fake.tables.operation_slot_assignments = holds.filter((h) => h !== mine);
    event(fake, p_org, p_op, mine.slot_id, p_user, 'release', p_actor);
    return { data: mine.slot_id, error: null };
};

export const snapshotModel: RpcHandler = (args, fake) => {
    const { p_org, p_op } = args;
    if (!opIn(fake, p_org, p_op)) return p0001('op_missing');
    let n = 0;
    for (const h of (fake.tables.operation_slot_assignments ?? []).filter((x) => x.operation_id === p_op && x.status === 'assigned')) {
        const last = (fake.tables.operation_seat_events ?? []).filter((e) => e.operation_id === p_op && e.user_id === h.user_id).at(-1);
        if (!last || last.kind !== 'claim' || last.slot_id !== h.slot_id) { event(fake, p_org, p_op, h.slot_id, h.user_id, 'claim', null); n++; }
    }
    return { data: n, error: null };
};

export const SEAT_RPC: Record<string, RpcHandler> = {
    operation_take_seat: takeSeatModel,
    operation_leave_seat: leaveSeatModel,
    operation_seat_snapshot: snapshotModel,
};
