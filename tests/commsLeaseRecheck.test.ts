// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row, Verb } from './fixtures/commsVoiceDb';

// =============================================================================
// Each renewal re-checks: lib/radio.ts leaseVoice, over the constraint-true fake with the real floor and the real door (the
// cut runs behind the answer, on a fake LiveKit). The short-circuit is gone: a loss with no write behind it, a term running
// out or a writer the site table missed, lands by the next renewal. Partial loss: the lost rows go, the rest renew, the
// answer names them. Any read that fails changes nothing at all. A set written after a cut (a set-change racing it) does not
// survive the next renewal.
// =============================================================================

vi.unmock('../lib/db/commsCutSignal.js');

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
    /** Holds an insert into request_responders open: the gap between a re-dispatch's two writes. */
    crewInsertGate: null as null | Promise<void>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    const base = h.db.client as { from: (t: string) => { insert: (rows: unknown) => unknown } };
    const from = base.from.bind(base);
    return {
        supabase: {
            ...base,
            from: (table: string) => {
                const b = from(table);
                if (table === 'request_responders' && h.crewInsertGate) {
                    const insert = b.insert.bind(b);
                    b.insert = (rows: unknown) => ({
                        then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => (h.crewInsertGate as Promise<void>).then(() => insert(rows)).then(ok, no),
                    });
                }
                return b;
            },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { leaseVoice, OP_NET_CLOSED_WORDS } = await import('../lib/radio');
const { dispatchMembers } = await import('../lib/db/requests');
const { VOICE_UNREADABLE_WORDS } = await import('../lib/db/commsVoice');
const { voiceLeaseLimiter } = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, M, seedWorld } = W;

const OP_ROOM = `op-radio-${OP_LIVE}`;
const leases = (id: number = M.onDuty): Row[] => (h.db.tables.comms_voice_leases ?? []).filter(l => l.user_id === id && l.organization_id === ORG);
const roomsOf = (id: number = M.onDuty): string[] => leases(id).map(l => String(l.room)).sort();
const userRow = (id: number): Row => h.db.tables.users.find(u => u.id === id)!;
const flush = () => new Promise((r) => setTimeout(r, 20));
const SET = { talk: 'radio-ops', monitors: ['radio-unit-10'] };

beforeEach(async () => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    h.audits = [];
    h.crewInsertGate = null;
    voiceLeaseLimiter._reset?.();
    await leaseVoice(ORG, M.onDuty, SET);
    await flush();
    lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
    lk.seat('org-key', 'radio-ops', String(M.onDuty));
});

describe('a renewal in the gap of a re-dispatch', () => {
    it('a responder the dispatch keeps stays on the net, whoever it drops goes', async () => {
        const REQ = 'SR-OPEN01';
        const ROOM = 'radio-req-SR-OPEN01';
        const CREW_SET = { talk: ROOM, monitors: ['radio-ops'] };
        h.db.tables.request_responders.push({ request_id: REQ, user_id: M.unit20, created_at: W.isoIn(-1_000) });
        await leaseVoice(ORG, M.onDuty, CREW_SET);
        await leaseVoice(ORG, M.unit20, { talk: ROOM, monitors: [] });
        await flush();
        lk.seat('org-key', ROOM, String(M.onDuty));
        lk.seat('org-key', ROOM, String(M.unit20));

        let open!: () => void;
        h.crewInsertGate = new Promise<void>((r) => { open = r; });
        // A delete and an insert, with this renewal between them.
        const dispatch = dispatchMembers(REQ, [M.onDuty, M.noUnit], M.dispatcher, ORG).catch(() => undefined);
        await vi.waitFor(() => { expect(h.db.writes('request_responders').some(c => c.verb === 'delete')).toBe(true); });
        voiceLeaseLimiter._reset?.();
        const answer = await leaseVoice(ORG, M.onDuty, CREW_SET);
        await flush();
        open();
        await dispatch;
        await flush();

        expect(answer.lost ?? []).toEqual([]);
        expect(roomsOf()).toContain(ROOM);
        expect(lk.in('org-key', ROOM)).toEqual([String(M.onDuty)]);
        expect(roomsOf(M.unit20)).toEqual([]);
        const crew = h.db.tables.request_responders.filter(r => r.request_id === REQ).map(r => r.user_id);
        expect(new Set(crew)).toEqual(new Set([M.onDuty, M.noUnit]));
        // The kept row is the one it always was: nothing wrote it again.
        expect(h.db.writes('request_responders').filter(c => c.verb === 'insert').flatMap(c => c.rows ?? []).map(r => r.user_id)).toEqual([M.noUnit]);
    });
});

describe('the renewal re-checks', () => {
    it('all hold: the expiry moves, the answer names nothing, nobody is touched', async () => {
        const stale = W.isoIn(10_000);
        for (const l of leases()) l.expires_at = stale;
        const out = await leaseVoice(ORG, M.onDuty, SET);
        expect(out).toEqual({ expiresAt: expect.any(String) });
        expect('lost' in out).toBe(false);
        await flush();
        expect(leases().every(l => Date.parse(String(l.expires_at)) > Date.parse(stale))).toBe(true);
        expect(lk.tried).toEqual([]);
    });

    it('it runs the floor every time, even with the same set: restore the short-circuit and this goes red', async () => {
        const before = h.db.calls.length;
        await leaseVoice(ORG, M.onDuty, SET);
        const since = h.db.calls.slice(before);
        expect(since.some(c => c.table === 'units')).toBe(true);
        expect(since.some(c => c.table === 'radio_channels')).toBe(true);
        expect(since.some(c => c.table === 'organization_bans')).toBe(true);
    });

    it('a member moved with no write that signalled: the unit net goes at the next renewal, the standing net renews', async () => {
        const stale = W.isoIn(10_000);
        for (const l of leases()) l.expires_at = stale;
        userRow(M.onDuty).unit_id = 20;

        const out = await leaseVoice(ORG, M.onDuty, SET);

        expect(out.lost).toEqual(['radio-unit-10']);
        await flush();
        expect(roomsOf()).toEqual(['radio-ops']);
        expect(Date.parse(String(leases()[0].expires_at))).toBeGreaterThan(Date.parse(stale));
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([]);
        expect(lk.in('org-key', 'radio-ops')).toEqual([String(M.onDuty)]);
        expect(h.audits.map(a => [a.event, a.reason])).toEqual([['comms.cut.removed', 'renewal']]);
    });

    it('every room lost: no row renews, the talk net clears the write-through', async () => {
        userRow(M.onDuty).voice_channel_name = 'radio-ops';
        userRow(M.onDuty).deleted_at = W.isoIn(-1000);
        const out = await leaseVoice(ORG, M.onDuty, SET);
        expect([...(out.lost ?? [])].sort()).toEqual(['radio-ops', 'radio-unit-10']);
        await flush();
        expect(roomsOf()).toEqual([]);
    });

    it('`lost` holds only rooms the member sent: it is no oracle', async () => {
        userRow(M.onDuty).unit_id = 20;
        const out = await leaseVoice(ORG, M.onDuty, SET);
        expect(out.lost?.every(room => [SET.talk, ...SET.monitors].includes(room))).toBe(true);
    });

    it('a row the cut could not take is not renewed, so it lapses by itself', async () => {
        const stale = W.isoIn(10_000);
        for (const l of leases()) l.expires_at = stale;
        userRow(M.onDuty).unit_id = 20;
        // The cut's delete fails; the answer still names the room.
        h.db.failNext.push({ table: 'comms_voice_leases', verb: 'delete' });
        const out = await leaseVoice(ORG, M.onDuty, SET);
        expect(out.lost).toEqual(['radio-unit-10']);
        await flush();
        const row = leases().find(l => l.room === 'radio-unit-10')!;
        expect(row.expires_at).toBe(stale);
    });
});

describe('any read that fails changes nothing', () => {
    const READS: Array<[string, Verb]> = [
        ['users', 'select'], ['roles', 'select'], ['organization_bans', 'select'], ['organizations', 'select'],
        ['units', 'select'], ['radio_channels', 'select'], ['office_grant_policy', 'select'],
    ];
    for (const [table, verb] of READS) {
        it(`${table}: the words, no write, no cut, and the rows left to lapse`, async () => {
            const stale = W.isoIn(10_000);
            for (const l of leases()) l.expires_at = stale;
            cache.clear();
            const writesBefore = h.db.writes('comms_voice_leases').length;
            h.db.failNext.push(...Array.from({ length: 10 }, () => ({ table, verb })));

            await expect(leaseVoice(ORG, M.onDuty, SET)).rejects.toThrow(VOICE_UNREADABLE_WORDS);
            h.db.failNext.length = 0;
            await flush();

            expect(h.db.writes('comms_voice_leases').length).toBe(writesBefore);
            expect(roomsOf()).toEqual(['radio-ops', 'radio-unit-10']);
            expect(leases().every(l => l.expires_at === stale)).toBe(true);
            expect(lk.tried).toEqual([]);
        });
    }

    it('one room unreadable and another lost: judged whole, so nothing changes', async () => {
        const stale = W.isoIn(10_000);
        for (const l of leases()) l.expires_at = stale;
        // The talk room (radio-ops) is judged first and its read fails; unit 10 would be lost.
        userRow(M.onDuty).unit_id = 20;
        h.db.failNext.push({ table: 'radio_channels', verb: 'select' });
        await expect(leaseVoice(ORG, M.onDuty, SET)).rejects.toThrow(VOICE_UNREADABLE_WORDS);
        await flush();
        expect(roomsOf()).toEqual(['radio-ops', 'radio-unit-10']);
        expect(leases().every(l => l.expires_at === stale)).toBe(true);
        expect(lk.tried).toEqual([]);
    });
});

describe('a changed set', () => {
    it('keeps its whole-set refusal, and the cut still takes the rows they no longer hold', async () => {
        userRow(M.onDuty).unit_id = 20;
        await expect(leaseVoice(ORG, M.onDuty, { talk: 'radio-unit-10', monitors: [] })).rejects.toThrow(/not authorized/);
        await flush();
        expect(roomsOf()).toEqual(['radio-ops']);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([]);
    });

    it('naming an op net they lost, the row already cut: the answer names it, nothing is written, and the dock can leave', async () => {
        await leaseVoice(ORG, M.onDuty, { talk: OP_ROOM, monitors: ['radio-ops'] });
        h.db.tables.operations.find(o => o.id === OP_LIVE)!.clearance_level = 3;
        h.db.tables.comms_voice_leases = h.db.tables.comms_voice_leases.filter(l => l.room !== OP_ROOM);
        const stale = W.isoIn(10_000);
        for (const l of leases()) l.expires_at = stale;
        const out = await leaseVoice(ORG, M.onDuty, { talk: OP_ROOM, monitors: ['radio-ops'] });
        expect(out).toEqual({ expiresAt: expect.any(String), lost: [OP_ROOM] });
        await flush();
        expect(roomsOf()).toEqual(['radio-ops']);
        expect(leases().every(l => l.expires_at === stale)).toBe(true);
        // Answered, not thrown, so the dispatcher never saw it: the refusal's one audit line is the lease's own.
        expect(h.audits.filter(a => a.event === 'authz.radio.denied')).toEqual([
            expect.objectContaining({ outcome: 'denied', action: 'radio:lease', actorUserId: M.onDuty, organizationId: ORG, operationId: OP_LIVE, reason: 'op_not_visible' }),
        ]);
    });

    it('a set with no op net still refuses in the refusal\'s words: voice_nets corrects those', async () => {
        userRow(M.onDuty).unit_id = 20;
        await expect(leaseVoice(ORG, M.onDuty, { talk: 'radio-unit-10', monitors: ['radio-ops'] })).rejects.toThrow(/not authorized/);
        await flush();
    });

    it('a refused set with an op net they still hold names nothing: the refusal stands, for voice_nets to correct the rest', async () => {
        userRow(M.onDuty).unit_id = 20;
        await expect(leaseVoice(ORG, M.onDuty, { talk: 'radio-unit-10', monitors: [OP_ROOM] })).rejects.toThrow(/not authorized/);
        await flush();
    });

    it('a refused set whose op net nobody could read names nothing: a blip never says "lost"', async () => {
        userRow(M.onDuty).unit_id = 20;
        h.db.failNext.push({ table: 'operations', verb: 'select' as Verb });
        await expect(leaseVoice(ORG, M.onDuty, { talk: 'radio-unit-10', monitors: [OP_ROOM] })).rejects.toThrow(/not authorized/);
        h.db.failNext.length = 0;
        await flush();
    });

    it('a failed read on a changed set is the words, not a refusal, and starts no cut', async () => {
        cache.clear();
        const before = h.db.calls.length;
        h.db.failNext.push(...Array.from({ length: 5 }, () => ({ table: 'roles', verb: 'select' as Verb })));
        await expect(leaseVoice(ORG, M.onDuty, { talk: 'radio-ops', monitors: [] })).rejects.toThrow(VOICE_UNREADABLE_WORDS);
        h.db.failNext.length = 0;
        await flush();
        expect(roomsOf()).toEqual(['radio-ops', 'radio-unit-10']);
        expect(lk.tried).toEqual([]);
        // A cut reads every row a member holds, lapsed included (no expiry filter). None was started.
        const cutReads = h.db.calls.slice(before).filter(c => c.table === 'comms_voice_leases' && c.verb === 'select' && !c.filters.some(f => f[1] === 'expires_at'));
        expect(cutReads).toEqual([]);
    });

    it('an operation closing mid-renewal is lost like any other room', async () => {
        h.db.tables.comms_voice_leases = [];
        await leaseVoice(ORG, M.onDuty, { talk: OP_ROOM, monitors: [] });
        await flush();
        h.db.tables.operations.find(o => o.id === OP_LIVE)!.status = 'Concluded';
        const out = await leaseVoice(ORG, M.onDuty, { talk: OP_ROOM, monitors: [] });
        expect(out.lost).toEqual([OP_ROOM]);
        expect(OP_NET_CLOSED_WORDS).toBeTruthy();
    });
});

describe('a set written after a cut does not survive the next renewal', () => {
    it('the lease that was authorised before the change, written after the cut: gone at the next renewal', async () => {
        // The race: the member's set-change passed the floor, the unit move and its cut landed, then the rows were written.
        userRow(M.onDuty).unit_id = 20;
        h.db.tables.comms_voice_leases = [];
        W.seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10', monitors: ['radio-ops'] });

        const out = await leaseVoice(ORG, M.onDuty, { talk: 'radio-unit-10', monitors: ['radio-ops'] });

        expect(out.lost).toEqual(['radio-unit-10']);
        await flush();
        expect(roomsOf()).toEqual(['radio-ops']);
    });
});
