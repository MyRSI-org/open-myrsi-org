// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// A net closes with its subject: lib/db/commsVoice.ts closeNetRoom, run over the constraint-true fake
// with the real carrier settings read. The status writers call it after their org-scoped write and never
// await it (tests/requestTransitions.test.ts, tests/opConcludeScoped.test.ts); here: what it does, and
// that it NEVER throws, whatever LiveKit or the database does.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    deleted: [] as Array<{ url: string; key: string; room: string }>,
    deleteFails: null as null | Error,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', () => ({
    deleteRoom: async (url: string, key: string, _s: string, room: string) => {
        h.deleted.push({ url, key, room });
        if (h.deleteFails) throw h.deleteFails;
    },
}));

const { closeNetRoom } = await import('../lib/db/commsVoice');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, M, seedWorld, seedLease } = W;

const leases = (): Row[] => h.db.tables.comms_voice_leases ?? [];

beforeEach(() => {
    seedWorld(h.db);
    h.deleted = [];
    h.deleteFails = null;
    seedLease(h.db, M.client, ORG, { talk: 'radio-req-SR-OPEN01' });
    seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10', monitors: ['radio-req-SR-OPEN01'] });
    seedLease(h.db, M.otherMember, OTHER, { talk: 'radio-req-SR-OPEN01' });
});

describe('closeNetRoom', () => {
    it("deletes THIS org's leases on the room (no other room, no other org) and closes the room on the org's own LiveKit", async () => {
        await closeNetRoom(ORG, 'radio-req-SR-OPEN01');
        expect(leases().map(l => [l.organization_id, l.user_id, l.room])).toEqual([
            [ORG, M.onDuty, 'radio-unit-10'],
            [OTHER, M.otherMember, 'radio-req-SR-OPEN01'],
        ]);
        expect(h.deleted).toEqual([{ url: W.LK_URL, key: 'org-key', room: 'radio-req-SR-OPEN01' }]);
    });

    it("an operation's room the same way", async () => {
        seedLease(h.db, M.noUnit, ORG, { talk: `op-radio-${OP_LIVE}` });
        await closeNetRoom(ORG, `op-radio-${OP_LIVE}`);
        expect(leases().some(l => l.room === `op-radio-${OP_LIVE}`)).toBe(false);
        expect(h.deleted.map(d => d.room)).toEqual([`op-radio-${OP_LIVE}`]);
    });

    it('never throws: LiveKit failing, a room already gone, a lease delete failing, unreadable settings', async () => {
        h.deleteFails = new Error('LiveKit DeleteRoom request failed.');
        await expect(closeNetRoom(ORG, 'radio-req-SR-OPEN01')).resolves.toBeUndefined();
        h.deleteFails = Object.assign(new Error('LiveKit DeleteRoom returned 404.'), { status: 404 });
        await expect(closeNetRoom(ORG, 'radio-req-SR-OPEN01')).resolves.toBeUndefined();
        h.db.failNext.push({ table: 'comms_voice_leases', verb: 'delete' }, { table: 'settings', verb: 'select' });
        await expect(closeNetRoom(ORG, 'radio-unit-10')).resolves.toBeUndefined();
    });

    it('with no LiveKit set up it still clears the leases and calls nothing', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.key !== 'radioConfig');
        await closeNetRoom(ORG, 'radio-req-SR-OPEN01');
        expect(h.deleted).toEqual([]);
        expect(leases().filter(l => l.organization_id === ORG && l.room === 'radio-req-SR-OPEN01')).toEqual([]);
    });

    it('a missing org or a room no minter makes does nothing at all', async () => {
        const before = h.db.calls.length;
        await closeNetRoom('', 'radio-req-SR-OPEN01');
        await closeNetRoom(ORG, 'lobby');
        await closeNetRoom(ORG, 'radio-unit-010');
        expect(h.db.calls.length).toBe(before);
        expect(h.deleted).toEqual([]);
    });
});
