// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TokenVerifier } from 'livekit-server-sdk';

// =============================================================================
// RemoveParticipant on the wire: lib/livekitRooms.ts over the real signer, with only the socket faked (Twirp over
// safeShardFetch). `roomAdmin` for THAT room only, the same fixed messages as every other method, and a 404 is `absent`, which
// the cut reads as success (a caller holding a second identity can still try it).
// =============================================================================

const h = vi.hoisted(() => ({
    sent: [] as Array<{ url: string; body: string; authorization: string; timeoutMs?: number }>,
    answer: { status: 200, body: '{}' } as { status: number; body: string } | Error,
}));

vi.mock('../lib/ssrfGuard.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/ssrfGuard.js')>()),
    safeShardFetch: async (url: string, opts: { body?: string; headers?: Record<string, string>; timeoutMs?: number }) => {
        h.sent.push({ url, body: opts.body ?? '', authorization: opts.headers?.Authorization ?? '', timeoutMs: opts.timeoutMs });
        if (h.answer instanceof Error) throw h.answer;
        return h.answer;
    },
}));

const { removeParticipant, LiveKitUpstreamError } = await import('../lib/livekitRooms');
const { liveKitRoomName } = await import('../lib/livekitRoomName');

const URL_ = 'wss://livekit.example';
const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';

beforeEach(() => {
    h.sent = [];
    h.answer = { status: 200, body: '{}' };
});

describe('removeParticipant', () => {
    it('requests for that identity in that room, with a roomAdmin grant for that room and nothing wider', async () => {
        await expect(removeParticipant(URL_, 'key', 'a-secret-long-enough-to-sign-with', 'radio-ops', '42', { hostOrgId: ORG, timeoutMs: 1234 })).resolves.toBe('removed');
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].url).toBe('https://livekit.example/twirp/livekit.RoomService/RemoveParticipant');
        expect(JSON.parse(h.sent[0].body)).toEqual({ room: liveKitRoomName(ORG, 'radio-ops'), identity: '42' });
        expect(h.sent[0].timeoutMs).toBe(1234);
        const claims = await new TokenVerifier('key', 'a-secret-long-enough-to-sign-with').verify(h.sent[0].authorization.replace(/^Bearer /, ''));
        expect(claims.video).toEqual({ roomAdmin: true, room: liveKitRoomName(ORG, 'radio-ops') });
    });

    it('a 404 is `absent`: not in that room, or no such room, is the outcome wanted', async () => {
        h.answer = { status: 404, body: '{"code":"not_found","msg":"participant not found"}' };
        await expect(removeParticipant(URL_, 'key', 'a-secret-long-enough-to-sign-with', 'radio-ops', '42', { hostOrgId: ORG })).resolves.toBe('absent');
    });

    it('any other failure throws a fixed message, with no upstream text in it', async () => {
        h.answer = { status: 500, body: 'INTERNAL <<UPSTREAM-TEXT>>' };
        const e = await removeParticipant(URL_, 'key', 'a-secret-long-enough-to-sign-with', 'radio-ops', '42', { hostOrgId: ORG }).catch((err) => err);
        expect(e).toBeInstanceOf(LiveKitUpstreamError);
        expect(e.message).toBe('LiveKit RemoveParticipant returned 500.');
        expect(e.message).not.toContain('UPSTREAM-TEXT');

        h.answer = { status: 401, body: 'nope' };
        const refused = await removeParticipant(URL_, 'key', 'a-secret-long-enough-to-sign-with', 'radio-ops', '42', { hostOrgId: ORG }).catch((err) => err);
        expect(refused.failure).toBe('refused');

        h.answer = new Error('connect ETIMEDOUT 10.0.0.1');
        const down = await removeParticipant(URL_, 'key', 'a-secret-long-enough-to-sign-with', 'radio-ops', '42', { hostOrgId: ORG }).catch((err) => err);
        expect(down.message).toBe('LiveKit RemoveParticipant request failed.');
        expect(down.message).not.toContain('10.0.0.1');
    });
});
