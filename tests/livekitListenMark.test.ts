// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ParticipantInfo, TrackSource } from 'livekit-server-sdk';

// =============================================================================
// The listening mark on LiveKit's own wire, through the REAL lib/livekitRooms.ts transport (Twirp
// over safeShardFetch, the SSRF string guard still first) and the real token signer.
//   - ListParticipants keeps ONLY `attributes['myrsi.listen']` ∈ {talk, monitor}: no other attribute
//     crosses, a participant with neither is listed neither way, and a body whose attributes are not a
//     map is unreadable (never read as "nobody is listening");
//   - UpdateParticipant names one room and one identity, under a roomAdmin grant for THAT room only.
// =============================================================================

const h = vi.hoisted(() => ({
    answer: { status: 200, body: '{}' } as { status: number; body: string },
    sent: [] as Array<{ url: string; body: Record<string, unknown>; auth: string }>,
}));

vi.mock('../lib/ssrfGuard.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/ssrfGuard')>();
    return {
        ...real,
        safeShardFetch: async (url: string, opts: { body?: string; headers?: Record<string, string>; allowAnyHttpsPort?: boolean }) => {
            real.assertPublicShardUrl(url, { allowAnyHttpsPort: opts.allowAnyHttpsPort });
            h.sent.push({ url, body: JSON.parse(opts.body ?? '{}'), auth: opts.headers?.Authorization ?? '' });
            return h.answer;
        },
    };
});

const { listParticipants, listRooms, updateParticipant } = await import('../lib/livekitRooms');
const { liveKitRoomName } = await import('../lib/livekitRoomName');

const URL = 'wss://livekit.example';
const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const grantOf = (auth: string): Record<string, unknown> => {
    const payload = JSON.parse(Buffer.from(auth.replace(/^Bearer /, '').split('.')[1], 'base64url').toString('utf8'));
    return payload.video;
};

beforeEach(() => {
    h.answer = { status: 200, body: '{}' };
    h.sent = [];
});

describe('ListParticipants: the mark, and nothing else of the attributes', () => {
    it('keeps talk and monitor; any other value, or none, is no mark', async () => {
        h.answer = {
            status: 200,
            body: JSON.stringify({
                participants: [
                    { identity: '1', name: 'Kael', attributes: { 'myrsi.listen': 'talk', secret: 'x' } },
                    { identity: '2', name: 'Chen', attributes: { 'myrsi.listen': 'monitor' } },
                    { identity: '3', name: 'Ada', attributes: { 'myrsi.listen': 'hidden' } },
                    { identity: '4', name: 'Tam' },
                    { identity: '5', attributes: {} },
                ],
            }),
        };
        expect(await listParticipants(URL, 'k', 's', 'radio-dispatch', { hostOrgId: ORG })).toEqual([
            { identity: '1', name: 'Kael', listen: 'talk' },
            { identity: '2', name: 'Chen', listen: 'monitor' },
            { identity: '3', name: 'Ada' },
            { identity: '4', name: 'Tam' },
            { identity: '5' },
        ]);
    });

    it('voice-x7: the join time crosses as ms, under either spelling, and nothing else of the participant does', async () => {
        h.answer = {
            status: 200,
            body: JSON.stringify({
                participants: [
                    { identity: '1', joined_at: '1700000000', sid: 'PA_x', state: 'ACTIVE' },
                    { identity: '2', joinedAtMs: '1700000000123', joinedAt: '1600000000' },
                    { identity: '3', joined_at: 'later' },
                ],
            }),
        };
        expect(await listParticipants(URL, 'k', 's', 'radio-dispatch', { hostOrgId: ORG })).toEqual([
            { identity: '1', joinedAtMs: 1_700_000_000_000 },
            { identity: '2', joinedAtMs: 1_700_000_000_123 },
            { identity: '3' },
        ]);
    });

    it('attributes that are not a map make the answer unreadable', async () => {
        for (const attributes of ['talk', ['myrsi.listen', 'talk'], 7]) {
            h.answer = { status: 200, body: JSON.stringify({ participants: [{ identity: '1', attributes }] }) };
            await expect(listParticipants(URL, 'k', 's', 'radio-dispatch', { hostOrgId: ORG })).rejects.toMatchObject({ failure: 'unreadable' });
        }
    });
});

describe('an answer is bounded before it is parsed', () => {
    const list = () => listParticipants(URL, 'k', 's', 'radio-dispatch', { hostOrgId: ORG });

    it('one padded with empty containers, or nested past any real one, is unreadable and never parsed', async () => {
        const parse = vi.spyOn(JSON, 'parse');
        try {
            for (const body of [`{"participants":[],"x":[${'[],'.repeat(20_000)}[]]}`, `{"participants":[],"x":${'['.repeat(40)}${']'.repeat(40)}}`]) {
                h.answer = { status: 200, body };
                await expect(list()).rejects.toMatchObject({ failure: 'unreadable', status: 200 });
                expect(parse.mock.calls.some(([text]) => text === body)).toBe(false);
            }
        } finally {
            parse.mockRestore();
        }
    });

    it('a long room list is read whole; one padded past it is unreadable', async () => {
        const rooms = Array.from({ length: 3_000 }, (_, i) => ({
            sid: `RM_${i}`, name: liveKitRoomName(ORG, `radio-unit-${i + 1}`), empty_timeout: 300, max_participants: 0, creation_time: '1700000000', turn_password: '',
            enabled_codecs: [{ mime: 'audio/opus', fmtp_line: '' }, { mime: 'audio/red', fmtp_line: '' }], metadata: '', num_participants: 1, num_publishers: 0, active_recording: false,
        }));
        h.answer = { status: 200, body: JSON.stringify({ rooms }) };
        expect(await listRooms(URL, 'k', 's', { hostOrgId: ORG })).toHaveLength(3_000);
        h.answer = { status: 200, body: `{"rooms":[],"x":[${'[],'.repeat(50_000)}[]]}` };
        await expect(listRooms(URL, 'k', 's', { hostOrgId: ORG })).rejects.toMatchObject({ failure: 'unreadable' });
    });

    it('a net of 500 members on their microphones is read whole, in the shape LiveKit writes with every field out', async () => {
        const participants = Array.from({ length: 500 }, (_, i) => new ParticipantInfo({
            sid: `PA_${i}`, identity: String(i), joinedAt: 1_700_000_000n, name: `Member, ${i}`, isPublisher: true, version: 4, permission: { canPublish: true, canSubscribe: true },
            tracks: [{ sid: 'TR_x', source: TrackSource.MICROPHONE, mimeType: 'audio/red', codecs: [{ mimeType: 'audio/red', mid: '0', cid: 'c' }], version: {} }], attributes: { 'myrsi.listen': 'talk' },
        }).toJson({ useProtoFieldName: true, emitDefaultValues: true }));
        h.answer = { status: 200, body: JSON.stringify({ participants }) };
        expect(await list()).toHaveLength(500);
    });
});

describe('UpdateParticipant: one room, one identity, a roomAdmin grant for that room only', () => {
    it('sends exactly the room, the identity and the attributes', async () => {
        h.answer = { status: 200, body: JSON.stringify({ identity: '2' }) };
        await updateParticipant(URL, 'api-key', 'api-secret-api-secret-api-secret', 'radio-unit-10', '2', { attributes: { 'myrsi.listen': 'monitor' } }, { hostOrgId: ORG });
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].url).toBe('https://livekit.example/twirp/livekit.RoomService/UpdateParticipant');
        // The room on LiveKit is the org's tagged name, and the grant is for that room alone.
        expect(h.sent[0].body).toEqual({ room: liveKitRoomName(ORG, 'radio-unit-10'), identity: '2', attributes: { 'myrsi.listen': 'monitor' } });
        expect(grantOf(h.sent[0].auth)).toEqual({ roomAdmin: true, room: liveKitRoomName(ORG, 'radio-unit-10') });
    });

    it('a non-2xx keeps its status (a 404: not in that room) and no upstream text; a body that is not a participant is unreadable', async () => {
        h.answer = { status: 404, body: '<<UPSTREAM SECRET>>' };
        const err = await updateParticipant(URL, 'k', 's', 'radio-unit-10', '2', { attributes: { 'myrsi.listen': 'talk' } }, { hostOrgId: ORG }).catch((e: unknown) => e);
        expect(err).toMatchObject({ status: 404 });
        expect(String((err as Error).message)).not.toContain('SECRET');
        h.answer = { status: 200, body: '[]' };
        await expect(updateParticipant(URL, 'k', 's', 'radio-unit-10', '2', { attributes: { 'myrsi.listen': 'talk' } }, { hostOrgId: ORG })).rejects.toMatchObject({ failure: 'unreadable' });
    });
});
