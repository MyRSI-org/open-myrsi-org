import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Each writer runs against the PostgREST-shaped fake holding two orgs, A (the caller's) and B, as
// tests/byidMissingRecordA does.
//   - A read that failed is a fault, never that 404.
//   - The nest is refused in words, nothing moves (it read as no seats).
//   - One lands, the other is told it changed (both used to land one way).
//   - The one 404 (was the cross-org denial's own words); a location edit naming no field reads the row (an empty patch
//     answered the 404 for a row that is there).
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    /** When set, the duty reading and the partner stamp wait here, and each records that it started. */
    hold: null as null | { started: string[]; release: () => void; gate: Promise<void> },
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/opPhase', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opPhase')>()),
    loadOpForWrite: async (input: { operationId: unknown; callerOrg: unknown }) => ({
        operationId: input.operationId, hostOrgId: input.callerOrg, callerOrg: input.callerOrg, isJoint: false,
        op: { status: 'Planning' }, flags: {}, hostMember: true, lock: { locksAt: null, locked: false }, pinLocked: false,
        rule: {}, cls: 'plan', allyOwn: false,
    }),
}));
vi.mock('../lib/db/opGuests', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opGuests')>()),
    withGuestTargets: async (_op: string, _host: string, _caller: string, p: unknown) => p,
    guestKeysInAnswer: async (answer: unknown) => answer,
}));
vi.mock('../lib/db/duty.js', async (io) => ({
    ...(await io<object>()),
    getDutyReading: async () => {
        if (h.hold) { h.hold.started.push('duty'); await h.hold.gate; }
        return { mode: 'availability', onDutyCount: 1 };
    },
}));
vi.mock('../lib/db/alliances/priority.js', async (io) => ({
    ...(await io<object>()),
    partnerStampAtFiling: async () => {
        if (h.hold) { h.hold.started.push('stamp'); await h.hold.gate; }
        return null;
    },
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: async () => undefined, sendPushToUsers: async () => undefined }));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { updateCertification, updateLocation } from '../lib/db/system';
import { deleteOperation, RUN_WORDS, SLOT_SEATS_UNCHECKED_WORDS } from '../lib/db/ops';
import { createAdHocServiceRequest } from '../lib/db/requests';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { RenderableDenial } from '../lib/errors';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

const { operationActions } = await import('../api/actions/operations');

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const OP_A = 'aaaaaaaa-00ae-4000-8111-000000000070';
const OP_A2 = 'aaaaaaaa-00ae-4000-8111-000000000071';
const OP_B = 'bbbbbbbb-00ae-4000-8111-000000000070';
const ADMIN_A = 11;
const MEMBER_A = 12;
const MISSING = 987654;

const seed = (): Record<string, Row[]> => ({
    organizations: [{ id: A, name: 'A', slug: 'a', features: {}, owner_id: null }, { id: B, name: 'B', slug: 'b', features: {}, owner_id: null }],
    users: [
        { id: ADMIN_A, organization_id: A, name: 'Admin A', role_id: 1, deleted_at: null, rsi_handle: 'admin_a', reputation: 50 },
        { id: MEMBER_A, organization_id: A, name: 'Member A', role_id: 1, deleted_at: null, rsi_handle: 'walk_in', reputation: 50 },
    ],
    roles: [{ id: 1, organization_id: A, name: 'Member', description: null, is_system: true }],
    locations: [{ id: 52, organization_id: A, name: 'Hangar A', type: 'hangar', parent_id: null }, { id: 62, organization_id: B, name: 'Hangar B', type: 'hangar', parent_id: null }],
    certifications: [{ id: 53, organization_id: A, name: 'EVA', refresh_months: null, refresh_set_at: null }, { id: 63, organization_id: B, name: 'Gunnery', refresh_months: null, refresh_set_at: null }],
    operations: [{ id: OP_A, organization_id: A, is_joint: false, status: 'Planning' }, { id: OP_A2, organization_id: A, is_joint: false }, { id: OP_B, organization_id: B, is_joint: false }],
    operation_ship_slots: [
        { id: 1701, operation_id: OP_A, label: 'Nightjar', parent_slot_id: null },
        { id: 1708, operation_id: OP_A, label: 'Pisces', parent_slot_id: null },
    ],
    operation_logistics: [
        { id: 1801, operation_id: OP_A, item_name: 'Medpen', quantity_needed: 4, quantity_fulfilled: 1, status: 'Partial' },
        { id: 1802, operation_id: OP_A2, item_name: 'Other', quantity_needed: 4, quantity_fulfilled: 0, status: 'Needed' },
        { id: 1803, operation_id: OP_B, item_name: 'B', quantity_needed: 4, quantity_fulfilled: 0, status: 'Needed' },
    ],
    operation_participants: [{ operation_id: OP_A, user_id: ADMIN_A, is_ready: false }],
    operation_slot_assignments: [],
    comms_log: [],
    service_types: [{ id: 33, organization_id: A, name: 'Medical', is_active: true }],
    service_requests: [],
    status_history: [],
    settings: [],
    notifications: [],
});

beforeEach(() => {
    h.world = makeWorld(seed());
    h.hold = null;
    resetRealtimeCapture();
});

type Answer = 'ok' | { status: number; words: string };
const answer = (p: Promise<unknown>): Promise<Answer> => p.then(() => 'ok' as const, (e: unknown) => ({
    status: e instanceof RenderableDenial ? e.httpStatus : 500,
    words: (e as Error).message,
}));
const GONE: Answer = { status: 404, words: RECORD_GONE_WORDS };
const row = (table: string, id: unknown) => (h.world.tables[table] ?? []).find((r) => String(r.id) === String(id));
const signals = () => capturedRealtimeSignals().length;
const act = (action: string, p: Record<string, unknown>): Promise<unknown> =>
    (operationActions as unknown as Record<string, (x: Record<string, unknown>) => Promise<unknown>>)[action]({
        operationId: OP_A, organizationId: A, userId: ADMIN_A, user: { id: ADMIN_A, organizationId: A, permissions: ['operations:view', 'operations:manage'] }, ...p,
    });

describe('A logistics line fulfilled that is not on this operation is the one 404', () => {
    it("B's, another operation's and a missing line answer alike, nothing of theirs changes, nothing is signalled; this operation's own is fulfilled", async () => {
        const fulfil = (itemId: number) => answer(act('operation:fulfill_logistics', { itemId, quantity: 2 }));
        const before = JSON.stringify([row('operation_logistics', 1802), row('operation_logistics', 1803)]);
        expect(await fulfil(1803)).toEqual(GONE);
        expect(await fulfil(1802)).toEqual(GONE);
        expect(await fulfil(MISSING)).toEqual(GONE);
        expect(JSON.stringify([row('operation_logistics', 1802), row('operation_logistics', 1803)])).toBe(before);
        expect(signals()).toBe(0);
        expect(await fulfil(1801)).toBe('ok');
        expect(row('operation_logistics', 1801)).toMatchObject({ quantity_fulfilled: 3, status: 'Partial', fulfilled_by_user_id: ADMIN_A, fulfilled_by_org_id: A });
        expect(signals()).toBeGreaterThan(0);
    });

    it('a read of the line that failed is a fault in words, never the 404', async () => {
        h.world.failOn = (table, verb) => (table === 'operation_logistics' && verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        expect(await answer(act('operation:fulfill_logistics', { itemId: 1801, quantity: 1 }))).toEqual({ status: 500, words: "The logistics line couldn't be read. Nothing was changed." });
        expect(signals()).toBe(0);
    });
});

describe('Whether a ship has seats could not be read, so it is not nested', () => {
    it('the seat count failing: refused in words, the ship stays where it was, nothing signalled', async () => {
        h.world.failOn = (table, verb) => (table === 'operation_ship_slots' && verb === 'select' && h.world.requests.at(-1)?.head
            ? { code: 'XX000', message: 'boom' } : null);
        const nest = await answer(act('operation:update_ship_slot', { slotId: 1708, data: { parentSlotId: 1701 } }));
        expect(nest).toEqual({ status: 500, words: SLOT_SEATS_UNCHECKED_WORDS });
        expect(row('operation_ship_slots', 1708)!.parent_slot_id).toBeNull();
        expect(signals()).toBe(0);
    });

    it('the count answering: a bare ship nests as before', async () => {
        expect(await answer(act('operation:update_ship_slot', { slotId: 1708, data: { parentSlotId: 1701 } }))).toBe('ok');
        expect(row('operation_ship_slots', 1708)!.parent_slot_id).toBe(1701);
    });
});

describe('An operation delete signals only when it removed the row', () => {
    it('a delete that matched nothing (another delete won the race) signals nothing; one that removed the row signals', async () => {
        const rows = h.world.tables.operations;
        Object.defineProperty(h.world.tables, 'operations', {
            configurable: true,
            get: () => (h.world.requests.some((r) => r.table === 'operations' && r.calls.some((c) => c[0] === 'delete')) ? [] : rows),
            set: () => undefined,
        });
        await deleteOperation(OP_A, ADMIN_A, A);
        expect(signals()).toBe(0);

        h.world = makeWorld(seed());
        await deleteOperation(OP_A, ADMIN_A, A);
        expect(row('operations', OP_A)).toBeUndefined();
        expect(signals()).toBeGreaterThan(0);
    });
});

describe('Two ready toggles from one read land once', () => {
    it('sent together: one lands, the other is told the status changed; the member is ready', async () => {
        const toggle = () => answer(act('operation:toggle_ready', {}));
        const both = await Promise.all([toggle(), toggle()]);
        expect(both.filter((a) => a === 'ok')).toHaveLength(1);
        expect(both.filter((a) => a !== 'ok')).toEqual([{ status: 500, words: RUN_WORDS.readyChanged }]);
        expect(h.world.tables.operation_participants[0]!.is_ready).toBe(true);
    });

    it('one at a time each lands, and a member not on the roster is told so', async () => {
        expect(await answer(act('operation:toggle_ready', {}))).toBe('ok');
        expect(await answer(act('operation:toggle_ready', {}))).toBe('ok');
        expect(h.world.tables.operation_participants[0]!.is_ready).toBe(false);
        h.world.tables.operation_participants = [];
        expect(await answer(act('operation:toggle_ready', {}))).toEqual({ status: 500, words: RUN_WORDS.selfNotOnRoster });
    });
});

describe("The console's certificate months and an empty location edit answer as the rest of the save", () => {
    it("refresh months on B's, a missing and a malformed certificate: the one 404 alike, nothing of B's changes; this org's saves", async () => {
        const months = (id: unknown) => answer(updateCertification({ id, name: 'N', refreshMonths: 6 } as never, A));
        const before = JSON.stringify(row('certifications', 63));
        expect(await months(63)).toEqual(GONE);
        expect(await months(MISSING)).toEqual(GONE);
        expect(await months('x')).toEqual(GONE);
        expect(JSON.stringify(row('certifications', 63))).toBe(before);
        expect(signals()).toBe(0);
        expect(await months(53)).toBe('ok');
        expect(row('certifications', 53)).toMatchObject({ name: 'N', refresh_months: 6 });
    });

    it('a location edit naming no field: this org\'s row answers success with nothing written or signalled; B\'s and a missing one the 404', async () => {
        const before = JSON.stringify(h.world.tables.locations);
        expect(await answer(updateLocation({ id: 52 } as never, A))).toBe('ok');
        expect(await answer(updateLocation({ id: 62 } as never, A))).toEqual(GONE);
        expect(await answer(updateLocation({ id: MISSING } as never, A))).toEqual(GONE);
        expect(JSON.stringify(h.world.tables.locations)).toBe(before);
        expect(h.world.requests.some((r) => r.table === 'locations' && r.calls.some((c) => c[0] === 'update'))).toBe(false);
        expect(signals()).toBe(0);
    });
});

describe("The ad-hoc filing's reads start together", () => {
    it('the queued reason and the partner stamp are both asked before either answers; the filing then lands', async () => {
        let release = () => undefined as void;
        const gate = new Promise<void>((res) => { release = res; });
        h.hold = { started: [], release, gate };
        const filing = createAdHocServiceRequest({ serviceType: 'Medical', unregisteredClientRsiHandle: 'walk_in', location: 'Port', description: 'help' } as never, ADMIN_A, A);
        await vi.waitFor(() => expect(h.hold!.started).toContain('duty'));
        // Both in flight while neither has answered.
        await new Promise((r) => setTimeout(r, 0));
        expect([...h.hold.started].sort()).toEqual(['duty', 'stamp']);
        h.hold.release();
        const filed = await filing;
        expect(filed).toMatchObject({ serviceType: 'Medical', clientId: MEMBER_A });
        expect(h.world.tables.service_requests).toHaveLength(1);
    });
});
