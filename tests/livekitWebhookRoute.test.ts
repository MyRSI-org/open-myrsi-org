// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { AccessToken } from 'livekit-server-sdk';

// =============================================================================
// POST /api/livekit/webhook/:orgId, an org's own LiveKit telling us who joined (api/livekitWebhook.ts). LiveKit has no revocation, so a
// join is judged the moment it is reported (lib/commsCut.ts judgeJoin, tests/commsNetCheck.test.ts). Here: the door acts only on a delivery
// signed with the org's OWN LiveKit key and secret (LiveKit's JWT over the body's hash); a forged, unsigned or another project's delivery
// is 401 and judges nobody; an org with no LiveKit is 401 alike; only participant_joined is judged. The settings come from the door's
// memory (lib/livekitDoor.ts), filled from the comms minute pass's listing (tests/livekitJoinStatements).
// =============================================================================

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b';
const LISTED = { channelName: 'dispatch', url: 'wss://lk.example', apiKey: 'org-key', apiSecret: 'org-secret-long-enough-to-sign-with-0' };

const h = vi.hoisted(() => ({
    listing: null as null | Array<{ organizationId: string; row: unknown }>,
    judged: [] as unknown[][],
}));

vi.mock('../lib/commsCut.js', () => ({
    judgeJoin: async (...args: unknown[]) => { h.judged.push(args); return { removed: 0 }; },
    orgsWithLiveKit: async () => h.listing,
}));

const { default: livekitWebhook } = await import('../api/livekitWebhook');
const { _resetLiveKitDoor } = await import('../lib/livekitDoor');

const CONFIGURED = { state: 'configured', url: 'wss://lk.example', apiKey: 'org-key', apiSecret: 'org-secret-long-enough-to-sign-with-0' };
const ROOM = 'o0123456789abcdef0123.radio-dispatch';

async function signed(body: string, key = 'org-key', secret = 'org-secret-long-enough-to-sign-with-0'): Promise<string> {
    const at = new AccessToken(key, secret);
    at.sha256 = createHash('sha256').update(body).digest('base64');
    return at.toJwt();
}

function joined(identity = '7', event = 'participant_joined'): string {
    return JSON.stringify({ event, room: { name: ROOM }, participant: { identity, joinedAt: '1700000000' }, id: 'EV_1', createdAt: '1700000000' });
}

async function post(orgId: string, body: string, authorization?: string): Promise<{ status: number }> {
    let status = 0;
    const req = { params: { orgId }, body: Buffer.from(body), get: (name: string) => (name.toLowerCase() === 'authorization' ? authorization : undefined) };
    const res = { headersSent: false, setHeader() { return this; }, status(code: number) { status = code; return this; }, json() { this.headersSent = true; return this; } };
    await livekitWebhook(req as never, res as never);
    return { status };
}

beforeEach(() => {
    _resetLiveKitDoor();
    h.judged = [];
    h.listing = [{ organizationId: ORG, row: { organization_id: ORG, value: LISTED } }];
});

describe('the LiveKit webhook door', () => {
    it('a join signed with the org\'s own key is answered 200 and judged: the room as LiveKit names it, the identity, the join time', async () => {
        const body = joined();
        expect(await post(ORG, body, await signed(body))).toEqual({ status: 200 });
        // With the settings the delivery was checked with, so the judgment does not read them again.
        expect(h.judged).toEqual([[ORG, ROOM, '7', 1_700_000_000_000, CONFIGURED]]);
    });

    it('unsigned, forged, another project\'s key, or a body changed after signing: 401, nobody judged', async () => {
        const body = joined();
        expect((await post(ORG, body)).status).toBe(401);
        expect((await post(ORG, body, 'not-a-jwt')).status).toBe(401);
        expect((await post(ORG, body, await signed(body, 'other-key', 'other-secret-long-enough-to-sign-with'))).status).toBe(401);
        expect((await post(ORG, body, await signed(body, 'org-key', 'wrong-secret-long-enough-to-sign-with-0'))).status).toBe(401);
        expect((await post(ORG, joined('8'), await signed(body))).status).toBe(401);
        expect(h.judged).toEqual([]);
    });

    it('an org with no LiveKit, an org that does not exist, or a door that is not an org id: 401 alike, as a refused signature', async () => {
        const body = joined();
        h.listing = [{ organizationId: OTHER, row: { organization_id: OTHER, value: { channelName: 'dispatch' } } }];
        expect((await post(OTHER, body, await signed(body))).status).toBe(401);
        expect((await post(ORG, body, await signed(body))).status).toBe(401);
        expect((await post(ORG, body)).status).toBe(401);
        expect((await post('not-an-org', body, await signed(body))).status).toBe(401);
        expect(h.judged).toEqual([]);
    });

    it('settings that cannot be read are 503: no listing, or a row no writer produces', async () => {
        const body = joined();
        h.listing = null;
        expect((await post(ORG, body, await signed(body))).status).toBe(503);
        _resetLiveKitDoor();
        h.listing = [{ organizationId: ORG, row: { organization_id: ORG, value: 'not a settings blob' } }];
        expect((await post(ORG, body, await signed(body))).status).toBe(503);
        expect(h.judged).toEqual([]);
    });

    it('any other event is answered 200 and judges nobody', async () => {
        const body = joined('7', 'participant_left');
        expect((await post(ORG, body, await signed(body))).status).toBe(200);
        expect(h.judged).toEqual([]);
    });
});
