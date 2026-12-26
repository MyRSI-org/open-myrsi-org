import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeM02Fake, type M02Fake, type Row } from './fixtures/m02Fake';
import { SEAT_RPC } from './fixtures/m02Seats';
import { ALLY, CLIENT_ROLE, MANAGERS, OP, ORG, SEAT, USERS, VIEWERS, iso, mockRes, participant, seed, sessionOf } from './fixtures/opReworkWorld';
import { SEAT_CERT_WORDS } from '../lib/operations/seatCertificate';

// =============================================================================
// A seat can name a certificate
// =============================================================================
// Through the REAL dispatcher, write guard and writers. A certificate is a client-supplied key into a structure table: a foreign
// one is denied on every writer, the wizard's inline tree too, with one audit line and no write. The seat warns in words with the
// seat left free; a confirm takes it and a CHANGE line says who decided. Never a refusal in effect, and the Academy off is silent.

const h = vi.hoisted(() => ({
    fake: null as unknown as M02Fake,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    users: {} as Record<number, Record<string, unknown>>,
    viewers: [] as number[],
    managers: {} as Record<string, number[]>,
    academyOn: true,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.fake.client.from(t),
        rpc: (fn: string, args?: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }) },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/auth')>()),
    verifyToken: () => ({ userId: h.user?.id }),
    tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined }));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    notify: async (input: { to: { users?: number[] } }) => ({ recipientIds: input.to.users ?? [] }),
    resolveNotifications: async () => 1,
    createNotification: async () => null,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => h.users[id] ?? null,
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, id: number) => h.viewers.includes(id),
    usersHoldingPermission: async (org: string, perm: string) => ({ ids: perm === 'operations:manage' ? (h.managers[org] ?? []) : [], saturated: false }),
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    isModuleOn: async (_org: string, key: string) => (key === 'academy' ? h.academyOn : true),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
    isClientCallerFailClosed: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    resolveActingUser: async (u: unknown) => u,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => false,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
}));

const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');

async function as(userId: number, action: string, payload: Record<string, unknown> = {}) {
    const s = sessionOf(userId);
    h.user = s.user;
    h.ctx = s.ctx;
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}

const SAR = 71;
const THEIRS = 900; // another org's certificate
const MEMBER = 2;
const MEMBER_TWO = 3;
const CMDR = 1;
const ALLY_MEMBER = 9;

const slotOf = (id: number) => h.fake.tables.operation_ship_slots.find((s) => s.id === id) as Row;
const held = (id: number) => (h.fake.tables.operation_slot_assignments ?? []).filter((a) => a.slot_id === id && a.status === 'assigned').map((a) => a.user_id);
const changeLines = () => (h.fake.tables.operation_log_entries ?? []).filter((l) => l.entry_type === 'CHANGE');
const reads = (table: string) => h.fake.calls.filter((c) => c.table === table && c.verb === 'select').length;
const denials = () => h.audits.filter((a) => a.event === 'authz.cross_org.denied');
const opIds = () => (h.fake.tables.operations ?? []).map((o) => o.id);
const asksFor = (slot: number) => { slotOf(slot).required_certification_id = SAR; };

beforeEach(() => {
    h.fake = makeM02Fake({
        ...seed(),
        certifications: [
            { id: SAR, organization_id: ORG, name: 'SAR', refresh_months: null, refresh_set_at: null },
            { id: 72, organization_id: ORG, name: 'Gunner', refresh_months: null, refresh_set_at: null },
            { id: THEIRS, organization_id: ALLY, name: 'Theirs', refresh_months: null, refresh_set_at: null },
        ],
        user_certifications: [],
        operation_templates: [],
    }, { rpc: SEAT_RPC });
    h.users = Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, { ...u }]));
    h.viewers = [...VIEWERS];
    h.managers = { ...MANAGERS };
    h.audits = [];
    h.academyOn = true;
    cache.clear();
    perUserActionLimiter._reset();
});

describe('a foreign certificate is denied on every writer: one audit line, no write', () => {
    it('add a seat: denied by the org assert; this org\'s id is written', async () => {
        const before = h.fake.tables.operation_ship_slots.length;
        const res = await as(CMDR, 'operation:add_ship_slot', { operationId: OP.sched, data: { label: 'Medic', requiredCertificationId: THEIRS } });
        expect(res.statusCode).toBe(500);
        expect(res.body?.message).toContain(SEAT_CERT_WORDS.notInOrg);
        expect(h.fake.tables.operation_ship_slots).toHaveLength(before);
        expect(denials()).toHaveLength(1);
        expect(denials()[0]).toMatchObject({ certificationId: THEIRS });

        const ok = await as(CMDR, 'operation:add_ship_slot', { operationId: OP.sched, data: { label: 'Medic', requiredCertificationId: SAR } });
        expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
        expect(h.fake.tables.operation_ship_slots.find((s) => s.label === 'Medic')?.required_certification_id).toBe(SAR);
    });

    it('change a seat: denied with the seat as it was; this org\'s id is written and null clears it', async () => {
        const res = await as(CMDR, 'operation:update_ship_slot', { operationId: OP.sched, slotId: SEAT.open, data: { requiredCertificationId: THEIRS } });
        expect(res.statusCode).toBe(500);
        expect(slotOf(SEAT.open).required_certification_id).toBeUndefined();
        expect(denials()).toHaveLength(1);

        expect((await as(CMDR, 'operation:update_ship_slot', { operationId: OP.sched, slotId: SEAT.open, data: { requiredCertificationId: SAR } })).statusCode).toBe(200);
        expect(slotOf(SEAT.open).required_certification_id).toBe(SAR);
        expect((await as(CMDR, 'operation:update_ship_slot', { operationId: OP.sched, slotId: SEAT.open, data: { requiredCertificationId: null } })).statusCode).toBe(200);
        expect(slotOf(SEAT.open).required_certification_id).toBeNull();
    });

    it('a change that does not name a certificate leaves it alone', async () => {
        asksFor(SEAT.open);
        expect((await as(CMDR, 'operation:update_ship_slot', { operationId: OP.sched, slotId: SEAT.open, data: { label: 'Renamed' } })).statusCode).toBe(200);
        expect(slotOf(SEAT.open).required_certification_id).toBe(SAR);
        expect(reads('certifications')).toBe(0);
    });

    it('a deleted certificate is the same denial (no id the org lacks ever lands)', async () => {
        const res = await as(CMDR, 'operation:add_ship_slot', { operationId: OP.sched, data: { label: 'Medic', requiredCertificationId: 123456 } });
        expect(res.statusCode).toBe(500);
        expect(denials()).toHaveLength(1);
    });

    it('a value that is no id is refused in words, not repaired: nothing written, no read', async () => {
        const before = h.fake.tables.operation_ship_slots.length;
        for (const bad of ['71', -1, 1.5, true, {}]) {
            const res = await as(CMDR, 'operation:add_ship_slot', { operationId: OP.sched, data: { label: 'Medic', requiredCertificationId: bad } });
            expect(res.statusCode, String(bad)).not.toBe(200);
            expect(res.body?.message, String(bad)).toContain(SEAT_CERT_WORDS.pick);
        }
        expect(h.fake.tables.operation_ship_slots).toHaveLength(before);
    });

    const create = (over: Record<string, unknown>) => ({ name: 'New op', type: 'PvE', ...over });
    const before = () => opIds().length;

    const noDraftWritten = () => expect(h.fake.calls.filter((c) => c.table === 'operations' && c.verb !== 'select')).toEqual([]);

    it("the wizard's tree: a foreign seat certificate refuses the whole create, no draft made", async () => {
        const n = before();
        const res = await as(CMDR, 'operation:create', create({ elements: [{ label: 'Nightjar', seats: [{ label: 'Seat 1', role: 'Medic', requiredCertificationId: THEIRS }] }] }));
        expect(res.statusCode).toBe(500);
        expect(opIds()).toHaveLength(n);
        noDraftWritten();
        expect(denials()).toHaveLength(1);
    });

    it("the wizard's tree: an element that is a seat of its own too", async () => {
        const n = before();
        const res = await as(CMDR, 'operation:create', create({ elements: [{ label: 'Solo', seats: [], requiredCertificationId: THEIRS }] }));
        expect(res.statusCode).toBe(500);
        expect(opIds()).toHaveLength(n);
        noDraftWritten();
    });

    it("the wizard's inline tree: inlinePhases carrying a foreign certificate refuses the create before anything is written", async () => {
        const n = before();
        const res = await as(CMDR, 'operation:create', create({ inlinePhases: { phases: [{ name: 'One' }], elements: [{ label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: THEIRS }] }] } }));
        expect(res.statusCode).toBe(500);
        expect(opIds()).toHaveLength(n);
        noDraftWritten();
        expect(denials()).toHaveLength(1);
    });

    describe('the writer a series instance comes through (createOperationElements)', () => {
        const GONE = 123456;
        const madeOn = async (tree: unknown) => {
            const { createOperationElements } = await import('../lib/db/ops');
            const already = new Set(h.fake.tables.operation_ship_slots.map((s) => s.id));
            const outcome = await createOperationElements(OP.draft, tree).then((made) => ({ made, error: null as Error | null }), (error: Error) => ({ made: null, error }));
            const rows = h.fake.tables.operation_ship_slots.filter((s) => !already.has(s.id));
            return { outcome, asks: rows.map((s) => [s.label, s.required_certification_id ?? null]) };
        };

        it('a certificate gone since is not written and the rest of the tree is: every seat stands, the others keep theirs, and it still refuses', async () => {
            const { outcome, asks } = await madeOn([
                { label: 'Alpha', seats: [{ label: 'A1', requiredCertificationId: SAR }, { label: 'A2' }] },
                { label: 'Bravo', seats: [{ label: 'B1' }, { label: 'Medic', requiredCertificationId: GONE }] },
                { label: 'Solo', seats: [], requiredCertificationId: GONE },
                { label: 'Charlie', seats: [], requiredCertificationId: 72 },
            ]);
            expect(asks).toEqual([['Alpha', null], ['A1', SAR], ['A2', null], ['Bravo', null], ['B1', null], ['Medic', null], ['Solo', null], ['Charlie', 72]]);
            // The refusal is what keeps a series instance a draft.
            expect(outcome.error?.message).toBe(SEAT_CERT_WORDS.notInOrg);
        });

        it("another org's id never lands either", async () => {
            const { outcome, asks } = await madeOn([{ label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: THEIRS }, { label: 'Seat 2', requiredCertificationId: SAR }] }]);
            expect(asks).toEqual([['Nightjar', null], ['Seat 1', null], ['Seat 2', SAR]]);
            expect(outcome.error?.message).toBe(SEAT_CERT_WORDS.notInOrg);
        });

        it('every certificate still the org\'s: all written, no refusal', async () => {
            const { outcome, asks } = await madeOn([{ label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: SAR }] }]);
            expect(asks).toEqual([['Nightjar', null], ['Seat 1', SAR]]);
            expect(outcome).toEqual({ made: 2, error: null });
        });

        it('a read that fails cannot tell which have gone: it throws and writes nothing, no id dropped on a guess', async () => {
            h.fake.faults['certifications:select'] = { code: '57014', message: 'canceling statement' };
            const { outcome, asks } = await madeOn([{ label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: SAR }] }]);
            expect(asks).toEqual([]);
            expect(outcome.error?.message).toBeTruthy();
            expect(outcome.error?.message).not.toBe(SEAT_CERT_WORDS.notInOrg);
        });

        it('the same id deleted between the create\'s check and this writer: operation:create is still all or nothing, one denial, no draft left', async () => {
            const n = before();
            const from = h.fake.client.from;
            let readsOfCertificates = 0;
            h.fake.client.from = (table: string) => {
                if (table === 'certifications' && ++readsOfCertificates === 2) h.fake.tables.certifications = h.fake.tables.certifications.filter((c) => c.id !== SAR);
                return from(table);
            };
            const res = await as(CMDR, 'operation:create', create({ elements: [{ label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: SAR }, { label: 'Seat 2' }] }] }));
            expect(readsOfCertificates).toBe(2);
            expect(res.statusCode).toBe(500);
            expect(res.body?.message).toContain(SEAT_CERT_WORDS.notInOrg);
            expect(opIds()).toHaveLength(n);
            expect(denials()).toHaveLength(1);
        });
    });

    it("this org's certificates land on the seats the wizard made; an element with seats keeps none of its own", async () => {
        const res = await as(CMDR, 'operation:create', create({ elements: [
            { label: 'Nightjar', requiredCertificationId: 72, seats: [{ label: 'Seat 1', role: 'Medic', requiredCertificationId: SAR }, { label: 'Seat 2' }] },
            { label: 'Solo', seats: [], requiredCertificationId: 72 },
        ] }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const made = h.fake.tables.operation_ship_slots.filter((s) => s.operation_id === (res.body as { data: { id: string } }).data.id);
        const of = (label: string) => made.find((s) => s.label === label)?.required_certification_id ?? null;
        expect([of('Nightjar'), of('Seat 1'), of('Seat 2'), of('Solo')]).toEqual([null, SAR, null, 72]);
    });

    it('a template: create and update each denied with nothing stored; this org\'s id is kept', async () => {
        const payload = (id: number) => ({ phases: [], elements: [{ label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: id }] }] });
        const bad = await as(CMDR, 'operation:template:create', { name: 'T', payload: payload(THEIRS) });
        expect(bad.statusCode).toBe(500);
        expect(h.fake.tables.operation_templates).toEqual([]);
        expect(denials()).toHaveLength(1);

        const good = await as(CMDR, 'operation:template:create', { name: 'T', payload: payload(SAR) });
        expect(good.statusCode, JSON.stringify(good.body)).toBe(200);
        const row = h.fake.tables.operation_templates[0] as { id: number; payload: { elements: Array<{ seats: Array<{ requiredCertificationId?: number }> }> } };
        expect(row.payload.elements[0].seats[0].requiredCertificationId).toBe(SAR);

        const update = await as(CMDR, 'operation:template:update', { id: row.id, name: 'T', payload: payload(THEIRS) });
        expect(update.statusCode).toBe(500);
        expect((h.fake.tables.operation_templates[0] as typeof row).payload.elements[0].seats[0].requiredCertificationId).toBe(SAR);
    });

    it("a template file: its certificate ids are another org's, so none lands and the import is no denial", async () => {
        const res = await as(CMDR, 'operation:template:import', { name: 'From a file', payload: { phases: [], elements: [
            { label: 'Solo', requiredCertificationId: THEIRS },
            { label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: THEIRS }] },
        ] } });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(denials()).toEqual([]);
        expect(JSON.stringify(h.fake.tables.operation_templates[0].payload)).not.toContain('requiredCertificationId');
    });

    it('a template made from an operation carries its seats\' certificates', async () => {
        slotOf(SEAT.open).required_certification_id = SAR;
        const res = await as(CMDR, 'operation:template:from_operation', { operationId: OP.sched });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const body = res.body as { data: { elements: Array<{ label: string; requiredCertificationId?: number }> } };
        expect(body.data.elements.find((e) => e.label === 'Open seat')?.requiredCertificationId).toBe(SAR);
    });
});

describe('claim_seat: warn in words, the seat left free; a confirm takes it and the log says who decided', () => {
    const CLAIM = { operationId: OP.sched, slotId: SEAT.open };
    beforeEach(() => asksFor(SEAT.open));

    it('without it and no confirm: 409 SEAT_NEEDS_CERT in words naming the certificate, the seat free, nothing logged', async () => {
        const res = await as(MEMBER, 'operation:claim_seat', CLAIM);
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_NEEDS_CERT', message: SEAT_CERT_WORDS.needs('SAR') });
        expect(held(SEAT.open)).toEqual([]);
        expect(h.fake.rpcs).toEqual([]);
        expect(changeLines()).toEqual([]);
    });

    it('with the confirm: the claim lands and one CHANGE line names who decided', async () => {
        const res = await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        const lines = changeLines();
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ author_id: MEMBER, log_entry: 'Member decided to take Open seat without SAR.', operation_id: OP.sched, section: 'admin' });
    });

    it('it is never a refusal in effect: only the true flag confirms, and it can never be forged for another member', async () => {
        for (const notYes of [1, 'true', {}, null]) {
            const res = await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: notYes });
            expect(res.statusCode, String(notYes)).toBe(409);
        }
        const res = await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true, userId: MEMBER_TWO });
        expect(res.statusCode).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        expect(changeLines()[0]).toMatchObject({ author_id: MEMBER });
    });

    it('a holder is not warned and nothing is logged', async () => {
        h.fake.tables.user_certifications.push({ user_id: MEMBER, certification_id: SAR, awarded_at: iso(-100), reviewed_at: null });
        const res = await as(MEMBER, 'operation:claim_seat', CLAIM);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        expect(changeLines()).toEqual([]);
    });

    it("holding someone else's, or another certificate, is not holding this one", async () => {
        h.fake.tables.user_certifications.push({ user_id: MEMBER_TWO, certification_id: SAR, awarded_at: iso(-100), reviewed_at: null });
        h.fake.tables.user_certifications.push({ user_id: MEMBER, certification_id: 72, awarded_at: iso(-100), reviewed_at: null });
        expect((await as(MEMBER, 'operation:claim_seat', CLAIM)).statusCode).toBe(409);
    });

    it("Held past its refresh interval warns as needing review, and the line says so", async () => {
        const cert = h.fake.tables.certifications.find((c) => c.id === SAR) as Row;
        cert.refresh_months = 12;
        cert.refresh_set_at = iso(-24 * 365 * 3);
        h.fake.tables.user_certifications.push({ user_id: MEMBER, certification_id: SAR, awarded_at: iso(-24 * 365 * 2), reviewed_at: null });
        const res = await as(MEMBER, 'operation:claim_seat', CLAIM);
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_NEEDS_CERT', message: SEAT_CERT_WORDS.stale('SAR') });
        expect((await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true })).statusCode).toBe(200);
        expect(changeLines()[0].log_entry).toBe('Member decided to take Open seat with SAR needing review.');
        // A review clears it: reviewed since the interval's start, within it.
        h.fake.tables.user_certifications[0].reviewed_at = iso(-24);
        h.fake.tables.operation_slot_assignments = [];
        expect((await as(MEMBER_TWO, 'operation:claim_seat', CLAIM)).statusCode).toBe(409);
        expect((await as(MEMBER, 'operation:claim_seat', CLAIM)).statusCode).toBe(200);
    });

    it('the Academy off is silent: no warning, no line, and nothing of the Academy read', async () => {
        h.academyOn = false;
        const res = await as(MEMBER, 'operation:claim_seat', CLAIM);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        expect(changeLines()).toEqual([]);
        expect(reads('certifications')).toBe(0);
        expect(reads('user_certifications')).toBe(0);
    });

    it('a seat naming no certificate reads no certificate', async () => {
        slotOf(SEAT.open).required_certification_id = null;
        expect((await as(MEMBER, 'operation:claim_seat', CLAIM)).statusCode).toBe(200);
        expect(reads('certifications')).toBe(0);
        expect(reads('user_certifications')).toBe(0);
    });

    it('a read that fails refuses nobody and warns nobody: the seat is taken', async () => {
        h.fake.faults['user_certifications:select'] = { code: '57014', message: 'canceling statement' };
        const res = await as(MEMBER, 'operation:claim_seat', CLAIM);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        expect(changeLines()).toEqual([]);
    });

    it('a CHANGE line that cannot be written never undoes the seat', async () => {
        h.fake.faults['operation_log_entries:insert'] = { code: '57014', message: 'canceling statement' };
        const res = await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
    });

    it("an ally's member is never assessed: no warning, no line, nothing of theirs read", async () => {
        const res = await as(ALLY_MEMBER, 'operation:claim_seat', CLAIM);
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(changeLines()).toEqual([]);
        expect(reads('user_certifications')).toBe(0);
    });

    it('the named seat on an element: the line says which', async () => {
        h.fake.tables.operation_ship_slots.push(
            { id: 600, operation_id: OP.sched, parent_slot_id: null, label: 'Nightjar', capacity: 1 },
            { id: 601, operation_id: OP.sched, parent_slot_id: 600, label: 'Seat 2', seat_role: 'Medic', capacity: 1, required_certification_id: SAR },
        );
        expect((await as(MEMBER, 'operation:claim_seat', { operationId: OP.sched, slotId: 601, acceptUncertified: true })).statusCode).toBe(200);
        expect(changeLines()[0].log_entry).toBe('Member decided to take Seat 2 · Medic on Nightjar without SAR.');
    });
});

describe('an officer who seats a member short of it decided it', () => {
    beforeEach(() => asksFor(SEAT.open));

    it('assign_slot: no warning (the officer chose), one line naming the officer and the member', async () => {
        const res = await as(CMDR, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: MEMBER });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        expect(changeLines()).toHaveLength(1);
        expect(changeLines()[0]).toMatchObject({ author_id: CMDR, log_entry: 'Cmdr decided to seat Member in Open seat without SAR.' });
    });

    it('assign_slot: a holder, the Academy off, or an ally\'s member: no line', async () => {
        h.fake.tables.user_certifications.push({ user_id: MEMBER, certification_id: SAR, awarded_at: iso(-100), reviewed_at: null });
        expect((await as(CMDR, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: MEMBER })).statusCode).toBe(200);
        expect(changeLines()).toEqual([]);
        h.academyOn = false;
        expect((await as(CMDR, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: MEMBER_TWO })).statusCode).toBe(200);
        expect(changeLines()).toEqual([]);
        h.academyOn = true;
        (slotOf(SEAT.open) as { capacity: number }).capacity = 3;
        const before = reads('user_certifications');
        const ally = await as(4, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.open, targetUserId: ALLY_MEMBER });
        expect(ally.statusCode, JSON.stringify(ally.body)).toBe(200);
        expect(changeLines()).toEqual([]);
        expect(reads('user_certifications')).toBe(before);
    });

    it('approving a request for an Ask-first seat: the line names who approved', async () => {
        h.fake.tables.operation_ship_slots.find((s) => s.id === SEAT.ask)!.required_certification_id = SAR;
        const ask = await as(MEMBER, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask });
        expect(ask.statusCode, JSON.stringify(ask.body)).toBe(200);
        const res = await as(CMDR, 'operation:answer_seat_request', { operationId: OP.sched, askId: (ask.body as { data: { askId: number } }).data.askId, approve: true });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(changeLines()).toHaveLength(1);
        expect(changeLines()[0]).toMatchObject({ author_id: CMDR, log_entry: 'Cmdr decided to seat Member in Ask seat without SAR.' });
    });
});

describe('the second press: already in this seat, nothing moves, so nothing is warned of and nothing is logged', () => {
    const CLAIM = { operationId: OP.sched, slotId: SEAT.open };
    beforeEach(() => asksFor(SEAT.open));

    it('a confirm sent twice (a retry, a second tab, a press before the board refreshed) writes one line', async () => {
        expect((await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true })).statusCode).toBe(200);
        const again = await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true });
        expect(again.statusCode, JSON.stringify(again.body)).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        expect(changeLines()).toHaveLength(1);
    });

    it('a plain press on the seat you already hold is no warning', async () => {
        expect((await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true })).statusCode).toBe(200);
        const again = await as(MEMBER, 'operation:claim_seat', CLAIM);
        expect(again.statusCode, JSON.stringify(again.body)).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        expect(changeLines()).toHaveLength(1);
    });

    it('an officer seating the same member twice writes one line; seating a member who confirmed for themselves writes none', async () => {
        expect((await as(CMDR, 'operation:assign_slot', { ...CLAIM, targetUserId: MEMBER })).statusCode).toBe(200);
        expect((await as(CMDR, 'operation:assign_slot', { ...CLAIM, targetUserId: MEMBER })).statusCode).toBe(200);
        expect(changeLines()).toHaveLength(1);
        expect((await as(MEMBER_TWO, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true })).statusCode).toBe(200);
        expect(changeLines()).toHaveLength(2);
        expect((await as(CMDR, 'operation:assign_slot', { ...CLAIM, targetUserId: MEMBER_TWO })).statusCode).toBe(200);
        expect(changeLines()).toHaveLength(2);
    });

    it('a seat held elsewhere is not this seat: the move warns, and the confirm is a line', async () => {
        expect((await as(CMDR, 'operation:assign_slot', { operationId: OP.sched, slotId: SEAT.ask, targetUserId: MEMBER })).statusCode).toBe(200);
        const warned = await as(MEMBER, 'operation:claim_seat', CLAIM);
        expect(warned.statusCode).toBe(409);
        expect(warned.body).toMatchObject({ code: 'SEAT_NEEDS_CERT' });
        expect(held(SEAT.ask)).toEqual([MEMBER]);
        expect((await as(MEMBER, 'operation:claim_seat', { ...CLAIM, acceptUncertified: true })).statusCode).toBe(200);
        expect(held(SEAT.open)).toEqual([MEMBER]);
        expect(changeLines()).toHaveLength(1);
    });

    it('someone else in the seat is not your hold: you are still warned', async () => {
        expect((await as(CMDR, 'operation:assign_slot', { ...CLAIM, targetUserId: MEMBER_TWO })).statusCode).toBe(200);
        const res = await as(MEMBER, 'operation:claim_seat', CLAIM);
        expect(res.statusCode).toBe(409);
        expect(res.body).toMatchObject({ code: 'SEAT_NEEDS_CERT' });
    });

    it('a request on the seat is no hold: the officer who approves it still has a decision to log', async () => {
        const { seatCertificateShort } = await import('../lib/db/opSeats');
        h.fake.tables.operation_ship_slots.find((s) => s.id === SEAT.ask)!.required_certification_id = SAR;
        expect((await as(MEMBER, 'operation:request_seat', { operationId: OP.sched, slotId: SEAT.ask })).statusCode).toBe(200);
        expect(await seatCertificateShort(ORG, OP.sched, SEAT.ask, MEMBER)).toMatchObject({ certificationId: SAR });
    });

    it('the hold read failing refuses nobody and warns nobody, as every read here', async () => {
        const { seatCertificateShort } = await import('../lib/db/opSeats');
        h.fake.faults['operation_slot_assignments:select'] = { code: '57014', message: 'canceling statement' };
        await expect(seatCertificateShort(ORG, OP.sched, SEAT.open, MEMBER)).resolves.toBeNull();
    });
});

describe("readSeatHoldings: 's verdict for the members asked about, and nobody else", () => {
    it("reads only the asked members' holdings of only this org's certificates", async () => {
        const { readSeatHoldings } = await import('../lib/db/certCurrency');
        h.fake.tables.user_certifications.push(
            { user_id: MEMBER, certification_id: SAR, awarded_at: iso(-100), reviewed_at: null },
            { user_id: MEMBER_TWO, certification_id: SAR, awarded_at: iso(-100), reviewed_at: null },
            { user_id: MEMBER_TWO, certification_id: THEIRS, awarded_at: iso(-100), reviewed_at: null },
        );
        const { held } = await readSeatHoldings(ORG, [SAR, THEIRS], [MEMBER_TWO]);
        expect([...held.keys()]).toEqual([MEMBER_TWO]);
        expect([...(held.get(MEMBER_TWO) ?? [])]).toEqual([SAR]);
    });
});

describe('operation:get_seat_holdings: holders first, for whoever fills the seats', () => {
    const ASK = { operationId: OP.sched, memberIds: [MEMBER, MEMBER_TWO, ALLY_MEMBER, 12345] };
    beforeEach(() => {
        asksFor(SEAT.open);
        h.fake.tables.operation_participants.push(participant(OP.sched, MEMBER), participant(OP.sched, MEMBER_TWO), participant(OP.sched, ALLY_MEMBER));
        h.fake.tables.user_certifications.push(
            { user_id: MEMBER, certification_id: SAR, awarded_at: iso(-100), reviewed_at: null },
            // Not a certificate this operation's seats name: never answered.
            { user_id: MEMBER_TWO, certification_id: 72, awarded_at: iso(-100), reviewed_at: null },
            // An ally's member: never asked about.
            { user_id: ALLY_MEMBER, certification_id: SAR, awarded_at: iso(-100), reviewed_at: null },
        );
    });

    it("answers the host's members on this roster, the certificates the seats name, for the staff and a live deputy", async () => {
        for (const who of [CMDR, 6]) {
            const res = await as(who, 'operation:get_seat_holdings', ASK);
            expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
            expect((res.body as { data: unknown }).data).toEqual({ holdings: [{ userId: MEMBER, certificationId: SAR, stale: false }] });
        }
    });

    it('a member, or an ally\'s officer, is refused and reads nothing', async () => {
        const member = await as(MEMBER, 'operation:get_seat_holdings', ASK);
        expect(member.statusCode).not.toBe(200);
        const ally = await as(4, 'operation:get_seat_holdings', ASK);
        expect(ally.statusCode).not.toBe(200);
        expect(reads('user_certifications')).toBe(0);
    });

    it('the Academy off: null, and nothing of it read', async () => {
        h.academyOn = false;
        const res = await as(CMDR, 'operation:get_seat_holdings', ASK);
        expect((res.body as { data: unknown }).data).toEqual({ holdings: null });
        expect(reads('user_certifications')).toBe(0);
    });

    it('a failed read is a failure, never an empty list', async () => {
        h.fake.faults['user_certifications:select'] = { code: '57014', message: 'canceling statement' };
        expect((await as(CMDR, 'operation:get_seat_holdings', ASK)).statusCode).toBeGreaterThanOrEqual(400);
    });
});
