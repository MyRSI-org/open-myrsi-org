import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake } from './fixtures/m02Fake';

// =============================================================================
// The server half of template first
// =============================================================================
//   - a template carries the order's ROE, its comms plan and its elements, validated and capped like
//     operation:create's own (lib/operation-template-validate.ts); an older template reads back as it was;
//   - a comms plan is rebuilt from an allowlist, never spread: a carrier the app does not know is
//     refused, a link that fails sanitizePublicLinkUrl is dropped, text is stripped and capped;
//   - operation:create writes that plan and the split with the order, so a publish at create passes
//     "A comms net"; a bad plan is refused before anything is inserted;
//   - "save as template" (from_operation) copies the ROE, the nets and the elements, host org only;
//   - the board's seat count names the element the viewer's seat sits on.

const h = vi.hoisted(() => ({ fake: null as unknown as M02Fake }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.fake.client.from(t),
        rpc: (fn: string, args?: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async () => ({ id: 1, name: 'Cmdr', organizationId: ORG }),
}));

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';
const { validateTemplatePayload, sanitizeCommsPlan } = await import('../lib/operation-template-validate');
const ops = await import('../lib/db/ops');
const templates = await import('../lib/db/operation-templates');

beforeEach(() => {
    h.fake = makeM02Fake({});
});

describe('a template carries the ROE, the nets and the elements', () => {
    it('an older template (phases only) reads back exactly as it was', () => {
        expect(validateTemplatePayload({ phases: [{ name: 'Sweep' }] })).toEqual({ phases: [{ name: 'Sweep' }] });
    });

    it('validates and keeps all three when present', () => {
        const out = validateTemplatePayload({
            phases: [],
            roe: '  <b>Return fire</b> only.  ',
            commsPlan: [{ label: 'MED-NET', provider: 'op_radio', channel: 'Net 1' }],
            elements: [{ label: 'Nightjar', shipId: 12, seats: [{ label: 'Seat 1', role: 'Pilot' }, { label: 'Seat 2' }] }, { label: 'Solo' }],
        });
        expect(out).toEqual({
            phases: [],
            roe: 'Return fire only.',
            commsPlan: [{ label: 'MED-NET', provider: 'op_radio', channel: 'Net 1' }],
            elements: [{ label: 'Nightjar', shipId: 12, seats: [{ label: 'Seat 1', role: 'Pilot' }, { label: 'Seat 2' }] }, { label: 'Solo' }],
        });
    });

    it('holds operation:create\'s caps: 30 elements, 30 seats each, 60-character names', () => {
        const el = (i: number) => ({ label: `E${i}` });
        expect(() => validateTemplatePayload({ phases: [], elements: Array.from({ length: 31 }, (_, i) => el(i)) })).toThrow('A template has 30 elements at most.');
        expect(() => validateTemplatePayload({ phases: [], elements: [{ label: 'E', seats: Array.from({ length: 31 }, (_, i) => ({ label: `S${i}` })) }] })).toThrow('"E" has 30 seats at most.');
        expect(() => validateTemplatePayload({ phases: [], elements: [{ label: 'x'.repeat(61) }] })).toThrow('Element #1 needs a name of up to 60 characters.');
        expect(() => validateTemplatePayload({ phases: [], elements: [{ label: 'E', seats: [{ label: '' }] }] })).toThrow('Seat #1 of "E" needs a name of up to 60 characters.');
        expect(() => validateTemplatePayload({ phases: [], roe: 'x'.repeat(4001) })).toThrow('Template roe is 4,000 characters at most.');
        expect(() => validateTemplatePayload({ phases: [], roe: 7 })).toThrow('Template roe must be text.');
    });
});

describe('a comms plan is rebuilt from an allowlist', () => {
    it('keeps the known fields, strips and caps text, drops a link that is not a public https one', () => {
        const [net] = sanitizeCommsPlan([{
            label: ' <i>MED</i>-NET ', provider: 'discord_voice', channel: 'x'.repeat(200), port: 64738, url: 'http://10.0.0.5/admin',
            notes: 'Keep it short.', injected: 'nope', __proto__x: 1,
        }]);
        expect(net).toEqual({ label: 'MED-NET', provider: 'discord_voice', channel: 'x'.repeat(120), port: 64738, notes: 'Keep it short.' });
        expect(sanitizeCommsPlan([{ label: 'Ops', url: 'https://discord.gg/abc' }])[0].url).toBe('https://discord.gg/abc');
    });

    it('refuses a carrier this app does not know, a net with no name, a non-list and more than twenty', () => {
        expect(() => sanitizeCommsPlan([{ label: 'X', provider: 'carrier_pigeon' }])).toThrow('Comms net #1 has a carrier this app does not know.');
        expect(() => sanitizeCommsPlan([{ provider: 'op_radio' }])).toThrow('Comms net #1 needs a name.');
        expect(() => sanitizeCommsPlan({ label: 'x' })).toThrow('The comms plan must be a list of nets.');
        expect(() => sanitizeCommsPlan(Array.from({ length: 21 }, (_, i) => ({ label: `N${i}` })))).toThrow('A comms plan has 20 nets at most.');
        expect(sanitizeCommsPlan(undefined)).toEqual([]);
        expect(() => sanitizeCommsPlan([{ label: 'X', port: 70000 }])).not.toThrow();
        expect(sanitizeCommsPlan([{ label: 'X', port: 70000 }])[0].port).toBeUndefined();
    });
});

describe('operation:create writes the plan and the split with the order', () => {
    const base = { userId: 1, organizationId: ORG, name: 'OP LANTERN', type: 'PvE', description: 'Sweep.', clearanceLevel: 0 };

    it('the sanitized comms plan and the split land on the inserted row', async () => {
        await ops.createOperation({ ...base, commsPlan: [{ label: 'MED-NET', provider: 'op_radio', url: 'javascript:alert(1)' }], payoutMode: 'weighted' });
        const insert = h.fake.calls.find((c) => c.table === 'operations' && c.verb === 'insert');
        expect(insert?.rows?.[0]).toMatchObject({ comms_plan: [{ label: 'MED-NET', provider: 'op_radio' }], payout_mode: 'weighted', status: 'Planning' });
        expect(JSON.stringify(insert?.rows?.[0].comms_plan)).not.toContain('javascript');
    });

    it('a split the server does not know is refused in words before anything is inserted; no plan and no split write no column', async () => {
        await expect(ops.createOperation({ ...base, payoutMode: 'everyone-gets-a-ship' })).rejects.toThrow('Pick Even, By time, By role weight or Custom for how the take is split.');
        expect(h.fake.calls.some((c) => c.verb === 'insert')).toBe(false);
        await ops.createOperation({ ...base });
        const insert = h.fake.calls.find((c) => c.table === 'operations' && c.verb === 'insert');
        expect(insert?.rows?.[0]).not.toHaveProperty('payout_mode');
        expect(insert?.rows?.[0]).not.toHaveProperty('comms_plan');
    });

    it('a bad plan is refused before anything is inserted', async () => {
        await expect(ops.createOperation({ ...base, commsPlan: [{ label: 'X', provider: 'carrier_pigeon' }] })).rejects.toThrow('Comms net #1 has a carrier this app does not know.');
        expect(h.fake.calls.some((c) => c.verb === 'insert')).toBe(false);
    });
});

describe('save as template copies the ROE, the nets and the elements (host org only)', () => {
    const OP = '10000000-0000-4000-8000-000000000001';
    beforeEach(() => {
        h.fake = makeM02Fake({
            operations: [{ id: OP, organization_id: ORG, scheduled_start: null, roe: 'Return fire only.', comms_plan: [{ label: 'MED-NET', provider: 'op_radio' }, { provider: 'unknown-thing' }] }],
            operation_phases: [{ id: 1, operation_id: OP, name: 'Sweep', sort_order: 0 }],
            operation_tasks: [],
            operation_schedule_entries: [],
            operation_ship_slots: [
                { id: 10, operation_id: OP, parent_slot_id: null, label: 'Nightjar', seat_role: null, ship_id: 7, sort_order: 0 },
                { id: 11, operation_id: OP, parent_slot_id: 10, label: 'Seat 1', seat_role: 'Pilot', ship_id: null, sort_order: 0 },
                { id: 12, operation_id: OP, parent_slot_id: 10, label: 'Seat 2', seat_role: null, ship_id: null, sort_order: 1 },
                { id: 20, operation_id: OP, parent_slot_id: null, label: 'Solo', seat_role: null, ship_id: null, sort_order: 1 },
            ],
        });
    });

    it('copies them, leaving behind a net the template rules would refuse', async () => {
        const payload = await templates.extractTemplatePayloadFromOperation(ORG, OP);
        expect(payload).toEqual({
            phases: [{ name: 'Sweep' }],
            roe: 'Return fire only.',
            commsPlan: [{ label: 'MED-NET', provider: 'op_radio' }],
            elements: [{ label: 'Nightjar', shipId: 7, seats: [{ label: 'Seat 1', role: 'Pilot' }, { label: 'Seat 2' }] }, { label: 'Solo' }],
        });
    });

    it('review: an older element or seat named past the cap is cut to fit, not refused (save as template still works)', async () => {
        h.fake = makeM02Fake({
            operations: [{ id: OP, organization_id: ORG, scheduled_start: null, roe: null, comms_plan: [] }],
            operation_phases: [], operation_tasks: [], operation_schedule_entries: [],
            operation_ship_slots: [
                { id: 10, operation_id: OP, parent_slot_id: null, label: 'E'.repeat(80), seat_role: null, ship_id: null, sort_order: 0 },
                { id: 11, operation_id: OP, parent_slot_id: 10, label: 'S'.repeat(75), seat_role: 'R'.repeat(55), ship_id: null, sort_order: 0 },
                { id: 12, operation_id: OP, parent_slot_id: 10, label: '<b></b>', seat_role: null, ship_id: null, sort_order: 1 },
            ],
        });
        const payload = await templates.extractTemplatePayloadFromOperation(ORG, OP);
        expect(payload.elements).toEqual([{ label: 'E'.repeat(60), seats: [{ label: 'S'.repeat(60), role: 'R'.repeat(40) }, { label: 'Seat 2' }] }]);
    });

    it('another org\'s operation is not read (the slots are read only after the org-scoped read)', async () => {
        await expect(templates.extractTemplatePayloadFromOperation(OTHER, OP)).rejects.toThrow();
        expect(h.fake.calls.some((c) => c.table === 'operation_ship_slots')).toBe(false);
    });
});

describe('review: the detail reads its seats exactly — a failed read is never "no seats" or every seat open', () => {
    const OP = '10000000-0000-4000-8000-000000000009';
    const seed = () => makeM02Fake({
        operations: [{
            id: OP, organization_id: ORG, owner_id: 1, name: 'OP LANTERN', type: 'PvE', status: 'Scheduled', description: 'x', comms_plan: [],
            is_special: false, clearance_level: 0, is_joint: false, payout_mode: 'equal', scheduled_start: '2026-09-20T20:00:00Z',
            created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z', limiting_markers: [], allied_orgs: [],
            participants: [{ operation_id: OP, user_id: 2, joined_at: '2026-09-01T00:00:00Z' }], owner: { id: 1, name: 'Cmdr' }, log: [],
        }],
        operation_grants: [],
        operation_ship_slots: [{ id: 10, operation_id: OP, parent_slot_id: null, label: 'Nightjar', capacity: 1, sort_order: 0, created_at: '2026-09-01T00:00:00Z' }],
        operation_slot_assignments: [{ id: 1, operation_id: OP, slot_id: 10, user_id: 2, status: 'assigned', created_at: '2026-09-01T00:00:00Z' }],
    });
    const viewer = { id: 2, organizationId: ORG, permissions: ['operations:view'] } as never;

    it('read: the seats and their holders, no flag', async () => {
        h.fake = seed();
        const op = await ops.getFullOperationDetails(OP, ORG, viewer) as { seatsUnavailable?: boolean; shipSlots?: Array<{ assignments: unknown[] }> };
        expect(op.seatsUnavailable).toBeUndefined();
        expect(op.shipSlots).toHaveLength(1);
        expect(op.shipSlots?.[0].assignments).toHaveLength(1);
    });

    it('the holders could not be read: seatsUnavailable, and no seat is handed over as open', async () => {
        h.fake = seed();
        h.fake.faults['operation_slot_assignments:select'] = { code: 'XX000', message: 'boom' };
        const op = await ops.getFullOperationDetails(OP, ORG, viewer) as { seatsUnavailable?: boolean; shipSlots?: unknown[] };
        expect(op.seatsUnavailable).toBe(true);
        expect(op.shipSlots).toEqual([]);
    });

    it('the seats themselves could not be read: seatsUnavailable', async () => {
        h.fake = seed();
        h.fake.faults['operation_ship_slots:select'] = { code: 'XX000', message: 'boom' };
        const op = await ops.getFullOperationDetails(OP, ORG, viewer) as { seatsUnavailable?: boolean; shipSlots?: unknown[] };
        expect(op.seatsUnavailable).toBe(true);
        expect(op.shipSlots).toEqual([]);
    });
});

describe('the board\'s seat count names the element of the viewer\'s seat', () => {
    it('mine carries the element the seat sits on, and null for a seat that is its own element', async () => {
        const OP = '10000000-0000-4000-8000-000000000002';
        const OP2 = '10000000-0000-4000-8000-000000000003';
        const opRow = (id: string) => ({
            id, organization_id: ORG, owner_id: 1, name: 'OP', type: 'PvE', status: 'Scheduled', description: 'x', comms_plan: [], is_special: false,
            clearance_level: 0, is_joint: false, payout_mode: 'equal', scheduled_start: '2026-09-20T20:00:00Z', created_at: '2026-09-01T00:00:00Z',
            updated_at: '2026-09-01T00:00:00Z', limiting_markers: [], allied_orgs: [], participants: [{ operation_id: id, user_id: 2, joined_at: '2026-09-01T00:00:00Z' }], owner: { id: 1, name: 'Cmdr' }, log: [],
        });
        h.fake = makeM02Fake({
            operations: [opRow(OP), opRow(OP2)],
            operation_grants: [],
            operation_ship_slots: [
                { id: 10, operation_id: OP, parent_slot_id: null, label: 'Nightjar', capacity: 1 },
                { id: 11, operation_id: OP, parent_slot_id: 10, label: 'Scanner', capacity: 1 },
                { id: 20, operation_id: OP2, parent_slot_id: null, label: 'Fighter 3', capacity: 1 },
            ],
            operation_slot_assignments: [
                { id: 1, operation_id: OP, slot_id: 11, user_id: 2, status: 'assigned' },
                { id: 2, operation_id: OP2, slot_id: 20, user_id: 2, status: 'assigned' },
            ],
        });
        const viewer = { id: 2, organizationId: ORG, permissions: ['operations:view'] } as never;
        const one = await ops.getOperationById(OP, viewer) as { seatSummary?: unknown };
        expect(one.seatSummary).toEqual({ total: 1, claimed: 1, mine: { slotId: 11, label: 'Scanner', element: 'Nightjar' } });
        const two = await ops.getOperationById(OP2, viewer) as { seatSummary?: unknown };
        expect(two.seatSummary).toEqual({ total: 1, claimed: 1, mine: { slotId: 20, label: 'Fighter 3', element: null } });
    });
});
