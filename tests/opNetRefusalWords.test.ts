// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// An operation's net answers ONE set of words, byte-identical, for an id that is malformed, missing, another org's, hidden by
// clearance, hidden by a marker, a draft the caller is off and for a Client, so the floor never says whether an operation exists
// or what state a hidden one is in. Only a caller who passes every gate is told the status words. The real lib/radio.ts floor over
// tests/fixtures/commsVoiceDb.ts.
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
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => ({ LIVEKIT_API_KEY: 'org-key', LIVEKIT_API_SECRET: 'org-secret', LIVEKIT_URL: 'wss://livekit.example' } as Record<string, string>)[key] ?? null,
}));

const radio = await import('../lib/radio');
const { cache } = await import('../lib/cache');
const { radioTokenLimiter } = await import('../lib/authRateLimit');
const { RenderableDenial } = await import('../lib/errors');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, OP_SECRET, OP_THEIRS, M, seedWorld } = W;

const OP_DRAFT = '55555555-5555-4555-8555-555555555555';
const OP_MARKED = '66666666-6666-4666-8666-666666666666';
const OP_DRAFT_SECRET = '77777777-7777-4777-8777-777777777777';
const MISSING = '99999999-9999-4999-8999-999999999999';

const wordsOf = async (userId: number, operationId: string): Promise<string> =>
    radio.generateOpRadioToken(String(userId), operationId, ORG).then(() => 'TOKEN', (e: Error) => e.message);

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    radioTokenLimiter._reset();
    h.db.tables.operations.push(
        { id: OP_DRAFT, organization_id: ORG, name: 'Op Draft', status: 'Planning', owner_id: null, clearance_level: 0 },
        { id: OP_MARKED, organization_id: ORG, name: 'Op Marked', status: 'Active', owner_id: null, clearance_level: 0 },
        { id: OP_DRAFT_SECRET, organization_id: ORG, name: 'Op Draft Secret', status: 'Planning', owner_id: null, clearance_level: 5 },
    );
    h.db.tables.operation_limiting_markers.push({ operation_id: OP_MARKED, marker_id: 777, marker: { id: 777 } });
});

describe('the operation net refuses in one set of words', () => {
    it('malformed, missing, another org\'s, hidden by clearance, by a marker, a hidden draft and a Client: byte-identical', async () => {
        const said = {
            malformed: await wordsOf(M.onDuty, 'not-a-uuid'),
            missing: await wordsOf(M.onDuty, MISSING),
            otherOrg: await wordsOf(M.onDuty, OP_THEIRS),
            classified: await wordsOf(M.onDuty, OP_SECRET),
            marked: await wordsOf(M.onDuty, OP_MARKED),
            draftOff: await wordsOf(M.onDuty, OP_DRAFT),
            draftHidden: await wordsOf(M.onDuty, OP_DRAFT_SECRET),
            client: await wordsOf(M.client, OP_LIVE),
            clientMissing: await wordsOf(M.client, MISSING),
        };
        for (const [k, v] of Object.entries(said)) expect(v, k).toBe(radio.OP_NET_REFUSED_WORDS);
    });

    // Each refusal is plain words with 403, never the dispatcher's 500 for a bare SecurityDenial, and one status for every
    // case, so the status tells no more than the words.
    it('every refusal, the status words included, answers 403 in words (refusedDenial), the same for missing and hidden', async () => {
        const statusOf = (userId: number, operationId: string) => radio.generateOpRadioToken(String(userId), operationId, ORG)
            .then(() => 'TOKEN', (e: unknown) => (e instanceof RenderableDenial ? `${e.httpStatus} ${e.clientCode}` : 'bare'));
        const said = {
            malformed: await statusOf(M.onDuty, 'not-a-uuid'),
            missing: await statusOf(M.onDuty, MISSING),
            otherOrg: await statusOf(M.onDuty, OP_THEIRS),
            classified: await statusOf(M.onDuty, OP_SECRET),
            marked: await statusOf(M.onDuty, OP_MARKED),
            draftHidden: await statusOf(M.onDuty, OP_DRAFT_SECRET),
            client: await statusOf(M.client, OP_LIVE),
            notActive: await statusOf(M.cleared, W.OP_DONE),
        };
        for (const [k, v] of Object.entries(said)) expect(v, k).toBe('403 REFUSED');
    });

    it('the draft rule comes before the status words: a draft they are off is refused, one they are on is told it is not active', async () => {
        expect(await wordsOf(M.cleared, OP_DRAFT)).toBe(radio.OP_NET_REFUSED_WORDS);
        expect(await wordsOf(M.cleared, OP_DRAFT_SECRET)).toBe(radio.OP_NET_REFUSED_WORDS);
        h.db.tables.operation_participants.push({ operation_id: OP_DRAFT, user_id: M.cleared, rsvp_status: 'Accepted', joined_at: '2026-11-27T00:00:00Z' });
        h.db.tables.operation_participants.push({ operation_id: OP_DRAFT_SECRET, user_id: M.cleared, rsvp_status: 'Accepted', joined_at: '2026-11-27T00:00:00Z' });
        expect(await wordsOf(M.cleared, OP_DRAFT)).toBe(radio.OP_NET_CLOSED_WORDS);
        expect(await wordsOf(M.cleared, OP_DRAFT_SECRET)).toBe(radio.OP_NET_CLOSED_WORDS);
    });

    it('the twin: a cleared member is given the live net and the secret one; the status words reach only them', async () => {
        await expect(radio.generateOpRadioToken(String(M.cleared), OP_LIVE, ORG)).resolves.toMatchObject({ roomName: `op-radio-${OP_LIVE}` });
        await expect(radio.generateOpRadioToken(String(M.cleared), OP_SECRET, ORG)).resolves.toMatchObject({ roomName: `op-radio-${OP_SECRET}` });
        expect(await wordsOf(M.cleared, W.OP_DONE)).toBe(radio.OP_NET_CLOSED_WORDS);
    });
});
