// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
//   - an order writes from_net_name on its moved and asked lines (the order's from_room, by that net's name), never on an invite;
//   - an operation's or a request's net is named only on a line of that same operation or request (never a classified net's name
//     on a line anyone may read);
//   - the reader, the record and the mirror carry and say it;
//   - The reader fails in its words, never a page without the column.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const voiceDb = await import('../lib/db/commsVoice');
const { logComms, getCommsLog, copyOperationCommsRecord, readOperationCommsRecord, COMMS_LOG_UNREADABLE_WORDS } = await import('../lib/db/commsLog');
const { mirrorLineText } = await import('../lib/db/sweeps/commsLogMirror');
const { lineSegs, parseCommsLogAnswer } = await import('../components/views/operations/dispatch/commsLogModel');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, OP_SECRET, M, seedWorld, seedLease, COMMS } = W;

const lines = (): Row[] => h.db.tables.comms_log ?? [];
const order = (room: string, netName: string, targets: number[]) =>
    voiceDb.createMoves(ORG, { actorId: M.dispatcher, room, netName, reason: null, targetUserIds: targets });

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    h.db.tables.comms_log = [];
    h.db.tables.comms_log_sessions = [];
    h.db.tables.operation_comms_record = [];
});

describe('an order writes where each member was taken from (054)', () => {
    it('moved and asked lines carry the from net by name; an invite (on no net) carries none', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        await order('radio-dispatch', 'Dispatch', [M.onDuty, M.offDuty, M.unit20]);
        const byKind = Object.fromEntries(lines().map((l) => [String(l.kind), l.from_net_name ?? null]));
        expect(byKind).toEqual({ moved: 'Ops', asked: 'Ops', invited: null });
    });

    it('a line on a plain net never names the classified operation net the member was taken from', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: `op-radio-${OP_SECRET}` });
        await order('radio-dispatch', 'Dispatch', [M.onDuty]);
        const moved = lines().find((l) => l.kind === 'moved');
        expect(moved).toBeDefined();
        expect(moved?.from_net_name ?? null).toBeNull();
        expect(JSON.stringify(lines())).not.toContain('Blackbox');
    });

    it('a request net is named only on that request\'s own lines', async () => {
        await logComms(ORG, { kind: 'moved', room: 'radio-dispatch', netName: 'Dispatch', actorId: M.dispatcher, subjectId: M.onDuty, fromRoom: 'radio-req-SR-OPEN01' });
        expect(lines().find((l) => l.kind === 'moved')?.from_net_name ?? null).toBeNull();
    });

    it('Only a moved or asked line takes the column', async () => {
        await logComms(ORG, [
            { kind: 'accepted', room: 'radio-dispatch', netName: 'Dispatch', actorId: M.dispatcher, subjectId: M.onDuty, fromRoom: 'radio-ops' },
            { kind: 'joined', room: 'radio-dispatch', netName: 'Dispatch', subjectId: M.onDuty, listen: 'talk', fromRoom: 'radio-ops' },
        ]);
        expect(lines().length).toBeGreaterThan(0);
        const sent = h.db.writes('comms_log').flatMap((c) => c.rows ?? []);
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.some((r) => Object.prototype.hasOwnProperty.call(r, 'from_net_name'))).toBe(false);
    });
});

describe('the reader, the record and the mirror say it', () => {
    it('the log reader carries fromNetName and the page sentence reads "moved from Ops to Dispatch"', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        await order('radio-dispatch', 'Dispatch', [M.onDuty]);
        const page = await getCommsLog(ORG, { id: M.dispatcher, permissions: COMMS } as never, {});
        const moved = page.lines.find((l) => l.kind === 'moved');
        expect(moved?.fromNetName).toBe('Ops');
        const words = lineSegs(moved!).map((s) => (s.t === 'member' ? '@' : s.v)).join('');
        expect(words).toBe('@ moved from Ops to Dispatch, ordered by @');
        const asked = lineSegs({ ...moved!, kind: 'asked' }).map((s) => (s.t === 'member' ? '@' : s.v)).join('');
        expect(asked).toBe('@ asked @ to move from Ops to Dispatch');
        expect(lineSegs({ ...moved!, fromNetName: null }).map((s) => (s.t === 'member' ? '@' : s.v)).join('')).toBe('@ moved to Dispatch, ordered by @');
        // The page lands the answer with the from kept (JSON round trip, as the wire carries it); a from of the wrong type is no page.
        const wire = JSON.parse(JSON.stringify({ commsLog: page }));
        expect(parseCommsLogAnswer(wire)?.lines.find((l) => l.kind === 'moved')?.fromNetName).toBe('Ops');
        const bad = JSON.parse(JSON.stringify({ commsLog: page }));
        bad.commsLog.lines[0].fromNetName = 7;
        expect(parseCommsLogAnswer(bad)).toBeNull();
    });

    it('an operation\'s record copies the from net at conclude and the debrief reads it', async () => {
        const opRoom = `op-radio-${OP_LIVE}`;
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        await logComms(ORG, { kind: 'moved', room: opRoom, netName: 'Op Nightfall', actorId: M.dispatcher, subjectId: M.onDuty, fromRoom: 'radio-ops' });
        expect(lines().find((l) => l.kind === 'moved')?.from_net_name).toBe('Ops');
        await copyOperationCommsRecord(ORG, OP_LIVE);
        expect((h.db.tables.operation_comms_record ?? []).map((r) => r.from_net_name)).toEqual(['Ops']);
        const record = await readOperationCommsRecord(ORG, OP_LIVE);
        expect(record.lines.find((l) => l.kind === 'moved')?.fromNetName).toBe('Ops');
    });

    it('the Discord mirror says MOVED from, and a line without one as before', () => {
        const base = { id: 'x', at: '2026-11-21T14:00:00.000Z', net_name: 'Rescue 1', listen: null, actor_id: 2, subject_id: 3, reached: null, words: null };
        const nameOf = (id: number | null) => (id === 2 ? 'Okonkwo' : 'Adeyemi');
        expect(mirrorLineText({ ...base, kind: 'moved', from_net_name: 'Command' }, nameOf)).toMatch(/MOVED Adeyemi moved from Command to Rescue 1, ordered by Okonkwo$/);
        expect(mirrorLineText({ ...base, kind: 'asked', from_net_name: 'Command' }, nameOf)).toMatch(/ASKED Adeyemi asked to join Rescue 1 from Command by Okonkwo$/);
        expect(mirrorLineText({ ...base, kind: 'moved', from_net_name: null }, nameOf)).toMatch(/MOVED Adeyemi moved to Rescue 1, ordered by Okonkwo$/);
    });
});

describe('yet applied', () => {
    it('the reader fails in its words, never a page without the column', async () => {
        await logComms(ORG, { kind: 'joined', room: 'radio-dispatch', netName: 'Dispatch', subjectId: M.onDuty, listen: 'talk' });
        h.db.failNext.push({ table: 'comms_log', verb: 'select', error: { code: '42703', message: 'column comms_log.from_net_name does not exist' } });
        await expect(getCommsLog(ORG, { id: M.dispatcher, permissions: COMMS } as never, {})).rejects.toThrow(COMMS_LOG_UNREADABLE_WORDS);
    });

    const without054 = () => {
        h.db.missingColumns.add('comms_log.from_net_name');
        h.db.missingColumns.add('operation_comms_record.from_net_name');
    };

    it('an order still writes every line, invited and moved alike, each without its from', async () => {
        without054();
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        await order('radio-dispatch', 'Dispatch', [M.onDuty, M.unit20]);
        // The first insert named the column (one row carried it) and was refused whole; the second went without it.
        const inserts = h.db.writes('comms_log').filter((c) => c.verb === 'insert');
        expect(inserts.some((c) => (c.rows ?? []).some((r) => Object.prototype.hasOwnProperty.call(r, 'from_net_name')))).toBe(true);
        expect(lines().map((l) => String(l.kind)).sort()).toEqual(['invited', 'moved']);
        expect(lines().every((l) => (l.from_net_name ?? null) === null)).toBe(true);
    });

    it('a refusal for any other reason is not retried: the lines are not written twice or without their from', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        h.db.failNext.push({ table: 'comms_log', verb: 'insert', error: { code: '23514', message: 'new row violates check constraint "comms_log_from_net_name_shape"' } });
        await order('radio-dispatch', 'Dispatch', [M.onDuty]);
        expect(h.db.writes('comms_log').filter((c) => c.verb === 'insert')).toHaveLength(1);
        expect(lines()).toEqual([]);
    });

    it('a missing column that is not from_net_name is not taken for 054: no second insert', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        h.db.failNext.push({ table: 'comms_log', verb: 'insert', error: { code: 'PGRST204', message: "Could not find the 'session_id' column of 'comms_log' in the schema cache" } });
        await order('radio-dispatch', 'Dispatch', [M.onDuty]);
        expect(h.db.writes('comms_log').filter((c) => c.verb === 'insert')).toHaveLength(1);
        expect(lines()).toEqual([]);
    });

    it('the conclude copy makes the record without the column, and the debrief\'s read says it could not be read', async () => {
        const opRoom = `op-radio-${OP_LIVE}`;
        await logComms(ORG, [
            { kind: 'joined', room: opRoom, netName: 'Op Nightfall', subjectId: M.onDuty, listen: 'talk' },
            { kind: 'moved', room: opRoom, netName: 'Op Nightfall', actorId: M.dispatcher, subjectId: M.unit20 },
        ]);
        expect(lines().length).toBeGreaterThan(0);
        without054();
        const copied = await copyOperationCommsRecord(ORG, OP_LIVE);
        const record = h.db.tables.operation_comms_record ?? [];
        expect(copied).toBe(lines().length);
        expect(record.map((r) => String(r.kind)).sort()).toEqual(lines().map((l) => String(l.kind)).sort());
        const sent = h.db.writes('operation_comms_record').flatMap((c) => c.rows ?? []);
        expect(sent.some((r) => Object.prototype.hasOwnProperty.call(r, 'from_net_name'))).toBe(false);
        await expect(readOperationCommsRecord(ORG, OP_LIVE)).rejects.toThrow();
    });

    it('the copy on a record table without the column (the log has it) writes the record without it', async () => {
        const opRoom = `op-radio-${OP_LIVE}`;
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        await logComms(ORG, { kind: 'moved', room: opRoom, netName: 'Op Nightfall', actorId: M.dispatcher, subjectId: M.onDuty, fromRoom: 'radio-ops' });
        h.db.missingColumns.add('operation_comms_record.from_net_name');
        await expect(copyOperationCommsRecord(ORG, OP_LIVE)).resolves.toBe(1);
        expect((h.db.tables.operation_comms_record ?? []).map((r) => String(r.kind))).toEqual(['moved']);
    });
});
