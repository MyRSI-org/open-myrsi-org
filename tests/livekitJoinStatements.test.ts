// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { AccessToken } from 'livekit-server-sdk';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// A judged join reads the org's LiveKit settings once
// =============================================================================
// The LiveKit door (api/livekitWebhook.ts) reads the org's LiveKit settings to check a delivery's signature, then judgeJoin read
// them again before it judged anyone. Now the route hands its read to the judgment (the walk is seeded with it), and a join with
// nobody left to judge (an identity MyRSI did not mint, or a member whose live lease judged them at their renewal) stops before the
// session ends and the settings. The verdicts, the removals and their audit lines are the same. Every statement a whole delivery
// sends is counted, through the real route and the real judgment over the constraint-true voice fake.

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { default: livekitWebhook } = await import('../api/livekitWebhook');
const { judgeJoin, netCheckPlaces, orgsWithLiveKit, runNetChecks } = await import('../lib/commsCut');
const { liveKitRoomName } = await import('../lib/livekitRoomName');
const { cache } = await import('../lib/cache');
const { _resetLiveKitDoor, forgetLiveKitDoor, JOINS_PER_MINUTE, LISTING_RETRY_MS, liveKitDoorConfig } = await import('../lib/livekitDoor');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, LK_URL, seedWorld, seedLease } = W;

// The world's key, with a secret long enough to sign a delivery with.
const KEY = 'org-key';
const SECRET = 'org-secret-long-enough-to-sign-with-0';

async function signedJoin(identity: string, room: string, key = KEY, secret = SECRET): Promise<{ body: string; authorization: string }> {
    const body = JSON.stringify({
        event: 'participant_joined', room: { name: liveKitRoomName(ORG, room) }, participant: { identity, joinedAt: '1700000000' }, id: 'EV_1', createdAt: '1700000000',
    });
    const at = new AccessToken(key, secret);
    at.sha256 = createHash('sha256').update(body).digest('base64');
    return { body, authorization: await at.toJwt() };
}

async function post(signed: { body: string; authorization: string }, orgId = ORG): Promise<number> {
    let status = 0;
    const req = { params: { orgId }, body: Buffer.from(signed.body), get: (name: string) => (name.toLowerCase() === 'authorization' ? signed.authorization : undefined) };
    const res = { setHeader() { return this; }, status(code: number) { status = code; return this; }, json() { return this; } };
    await livekitWebhook(req as never, res as never);
    return status;
}

const deliver = async (identity: string, room: string): Promise<number> => post(await signedJoin(identity, room));

const shape = () => h.db.calls.map((c) => `${c.verb} ${c.table}`);
const settingsReads = () => h.db.calls.filter((c) => c.table === 'settings').length;

beforeEach(() => {
    seedWorld(h.db);
    const own = h.db.tables.settings.find((r) => r.organization_id === ORG && r.key === 'radioConfig')!;
    own.value = { channelName: 'dispatch', url: LK_URL, apiKey: KEY, apiSecret: SECRET };
    cache.clear();
    _resetLiveKitDoor();
    lk.reset();
    netCheckPlaces.reset();
    h.audits = [];
    h.db.calls.length = 0;
});

describe('a signed join reads the settings once', () => {
    it('a leased member (the common case): 3 statements, was 4; nothing taken out', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        lk.seat(KEY, 'radio-unit-10', String(M.onDuty));
        h.db.calls.length = 0;
        expect(await deliver(String(M.onDuty), 'radio-unit-10')).toBe(200);
        expect(shape()).toEqual(['select settings', 'select users', 'select comms_voice_leases']);
        expect(lk.tried).toEqual([]);
    });

    it('an identity MyRSI did not mint: 1 statement, was 2; left alone', async () => {
        lk.seat(KEY, 'radio-unit-10', 'not-ours');
        expect(await deliver('not-ours', 'radio-unit-10')).toBe(200);
        expect(settingsReads()).toBe(1);
        expect(h.db.calls).toHaveLength(1);
        expect(lk.tried).toEqual([]);
    });

    it('an unleased member who still holds the net, warm: no settings read, 8 statements, was 9 (one settings read); stays', async () => {
        lk.seat(KEY, 'radio-unit-10', String(M.onDuty));
        await deliver(String(M.onDuty), 'radio-unit-10');
        h.db.calls.length = 0;
        expect(await deliver(String(M.onDuty), 'radio-unit-10')).toBe(200);
        expect(settingsReads()).toBe(0);
        expect(h.db.calls).toHaveLength(8);
        expect(lk.tried).toEqual([]);
    });

    it('an unleased member who lost the net: taken out on the LiveKit the delivery was checked with, one settings read, audited as before', async () => {
        lk.seat(KEY, 'radio-unit-20', String(M.onDuty));
        expect(await deliver(String(M.onDuty), 'radio-unit-20')).toBe(200);
        expect(settingsReads()).toBe(1);
        expect(lk.removed).toEqual([{ key: KEY, room: 'radio-unit-20', identity: String(M.onDuty) }]);
        expect(h.audits).toEqual([{ event: 'comms.cut.removed', outcome: 'removed', organizationId: ORG, actorUserId: M.onDuty, targetUserId: M.onDuty, room: 'radio-unit-20', reason: 'join' }]);
    });
});

// The door answers from memory. The minute pass's listing (or the door's own, past its age) fills it; a write of the org's LiveKit
// settings drops the org, whose next delivery reads them alone. A forged delivery, a door with no LiveKit and a delivery past the
// org's ceiling cost no statement once the memory is warm.
describe('the door holds every org\'s LiveKit settings in memory', () => {
    it('a leased member at a warm door: 2 statements, was 3; the settings are not read again', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        lk.seat(KEY, 'radio-unit-10', String(M.onDuty));
        await deliver(String(M.onDuty), 'radio-unit-10');
        h.db.calls.length = 0;
        expect(await deliver(String(M.onDuty), 'radio-unit-10')).toBe(200);
        expect(shape()).toEqual(['select users', 'select comms_voice_leases']);
    });

    it('at a warm door, a forged delivery (a wrong secret, or another org\'s door) and a door with no LiveKit: 401 alike, 0 statements, was 1 each (the last 404)', async () => {
        await deliver('not-ours', 'radio-unit-10');
        h.db.calls.length = 0;
        expect(await post(await signedJoin(String(M.onDuty), 'radio-unit-20', KEY, 'not-the-org-secret-long-enough-to-sign-0'))).toBe(401);
        expect(await post(await signedJoin(String(M.onDuty), 'radio-unit-20'), W.OTHER)).toBe(401);
        expect(await post(await signedJoin(String(M.onDuty), 'radio-unit-20'), 'cccccccc-0000-4000-8000-0000000000c3')).toBe(401);
        expect(h.db.calls).toHaveLength(0);
        expect(lk.tried).toEqual([]);
    });

    it('the minute pass\'s listing is the door\'s: a delivery after a pass, 0 statements, was 1', async () => {
        await runNetChecks();
        lk.seat(KEY, 'radio-unit-10', 'not-ours');
        h.db.calls.length = 0;
        expect(await deliver('not-ours', 'radio-unit-10')).toBe(200);
        expect(h.db.calls).toHaveLength(0);
    });

    it('a write of the org\'s LiveKit settings drops it: the next delivery reads the org alone, once, with the new key', async () => {
        lk.seat(KEY, 'radio-unit-10', 'not-ours');
        await deliver('not-ours', 'radio-unit-10');
        const own = h.db.tables.settings.find((r) => r.organization_id === ORG && r.key === 'radioConfig')!;
        own.value = { channelName: 'dispatch', url: LK_URL, apiKey: 'new-key', apiSecret: 'new-secret-long-enough-to-sign-with-00' };
        forgetLiveKitDoor(ORG);
        h.db.calls.length = 0;
        expect(await post(await signedJoin('not-ours', 'radio-unit-10'))).toBe(401);
        expect(shape()).toEqual(['select settings']);
        h.db.calls.length = 0;
        expect(await post(await signedJoin('not-ours', 'radio-unit-10', 'new-key', 'new-secret-long-enough-to-sign-with-00'))).toBe(200);
        expect(h.db.calls).toHaveLength(0);
    });

    it('after a write, an org whose own read fails answers 503 for 5 s on that one read: 0 statements a delivery meanwhile, was 1; then read again', async () => {
        await deliver('not-ours', 'radio-unit-10');
        forgetLiveKitDoor(ORG);
        const t0 = Date.now();
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        h.db.calls.length = 0;
        expect((await liveKitDoorConfig(ORG, orgsWithLiveKit, t0)).state).toBe('unreadable');
        expect(shape()).toEqual(['select settings']);
        h.db.calls.length = 0;
        expect((await liveKitDoorConfig(ORG, orgsWithLiveKit, t0 + LISTING_RETRY_MS - 1)).state).toBe('unreadable');
        expect(h.db.calls).toHaveLength(0);
        expect((await liveKitDoorConfig(ORG, orgsWithLiveKit, t0 + LISTING_RETRY_MS)).state).toBe('configured');
        expect(shape()).toEqual(['select settings']);
    });

    it(`a flood of signed joins: ${JOINS_PER_MINUTE} for the org cost 1 statement (the listing), was 600; past them 429, 0 statements, was 200 and 14 with a removal`, async () => {
        lk.seat(KEY, 'radio-unit-20', String(M.onDuty));
        const stray = await signedJoin('not-ours', 'radio-unit-10');
        h.db.calls.length = 0;
        for (let n = 0; n < JOINS_PER_MINUTE; n++) expect(await post(stray)).toBe(200);
        expect(shape()).toEqual(['select settings']);
        h.db.calls.length = 0;
        // A member who lost the net would be judged and taken out within the ceiling.
        expect(await deliver(String(M.onDuty), 'radio-unit-20')).toBe(429);
        expect(await deliver(String(M.onDuty), 'radio-unit-20')).toBe(429);
        expect(h.db.calls).toHaveLength(0);
        expect(lk.tried).toEqual([]);
        expect(h.audits).toEqual([]);
    });
});

describe('judgeJoin called without the route still reads the settings itself', () => {
    it('the same removal, its own settings read', async () => {
        lk.seat(KEY, 'radio-unit-20', String(M.onDuty));
        const out = await judgeJoin(ORG, liveKitRoomName(ORG, 'radio-unit-20'), String(M.onDuty), Date.now());
        expect(out.removed).toBe(1);
        expect(settingsReads()).toBe(1);
    });

    it('a seeded config whose URL is not a public LiveKit host is unreadable: nobody removed, counted unreached', async () => {
        lk.seat(KEY, 'radio-unit-20', String(M.onDuty));
        const out = await judgeJoin(ORG, liveKitRoomName(ORG, 'radio-unit-20'), String(M.onDuty), Date.now(),
            { state: 'configured', url: 'ws://127.0.0.1:7880', apiKey: KEY, apiSecret: SECRET });
        expect(out).toMatchObject({ removed: 0, unreached: 1, failed: true });
        expect(settingsReads()).toBe(0);
        expect(lk.tried).toEqual([]);
    });
});
