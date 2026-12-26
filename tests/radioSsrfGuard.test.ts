import { describe, it, expect, vi, beforeEach } from 'vitest';
import { assertPublicLiveKitUrl } from '../lib/ssrfGuard';
import { isOpaqueServerError } from '../lib/errors';
import { liveKitRoomName } from '../lib/livekitRoomName';

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';

/**
 * updateRadioConfig's owner-portal branch stored radioConfig.url verbatim while its
 * twin updateStarCommsConfig, twenty lines below, has always run
 * assertPublicShardUrl on baseUrl. The stored value is dialed server-side, and on a
 * non-2xx non-JSON response livekit-server-sdk put the upstream RESPONSE BODY into
 * the thrown error's message — which isOpaqueServerError did not match, so
 * api/services.ts forwarded it to the caller. A read primitive, not a blind SSRF.
 */
describe('assertPublicLiveKitUrl', () => {
    it('accepts a real LiveKit Cloud project URL and returns it UNCHANGED', () => {
        // Not URL.toString(): that appends a trailing slash, and this exact string is
        // handed to the browser where livekit-client expects wss://.
        expect(assertPublicLiveKitUrl('wss://proj.livekit.cloud')).toBe('wss://proj.livekit.cloud');
    });

    it('accepts https and a self-hosted non-443 port', () => {
        expect(assertPublicLiveKitUrl('https://lk.example.com')).toBe('https://lk.example.com');
        expect(assertPublicLiveKitUrl('wss://lk.example.com:7880')).toBe('wss://lk.example.com:7880');
    });

    it('trims but does not otherwise rewrite', () => {
        expect(assertPublicLiveKitUrl('  wss://proj.livekit.cloud  ')).toBe('wss://proj.livekit.cloud');
    });

    it('REFUSES loopback, link-local and private space', () => {
        for (const url of [
            'wss://localhost', 'wss://127.0.0.1', 'wss://[::1]', 'wss://169.254.169.254',
            'wss://10.0.0.5', 'wss://192.168.1.1', 'wss://172.16.0.1',
        ]) {
            expect(() => assertPublicLiveKitUrl(url), `${url} must be refused`).toThrow();
        }
    });

    it('REFUSES internal-only suffixes and dotless hosts', () => {
        for (const url of ['wss://box.local', 'wss://svc.internal', 'wss://host.intranet', 'wss://nodot']) {
            expect(() => assertPublicLiveKitUrl(url), `${url} must be refused`).toThrow();
        }
    });

    it('REFUSES cleartext — the request carries a bearer JWT signed with the org secret', () => {
        expect(() => assertPublicLiveKitUrl('ws://lk.example.com')).toThrow(/wss:\/\/ or https:\/\//);
        expect(() => assertPublicLiveKitUrl('http://lk.example.com')).toThrow(/wss:\/\/ or https:\/\//);
    });

    it('REFUSES embedded credentials and non-strings', () => {
        expect(() => assertPublicLiveKitUrl('wss://user:pass@lk.example.com')).toThrow();
        for (const bad of [undefined, null, 42, {}, '']) {
            expect(() => assertPublicLiveKitUrl(bad)).toThrow();
        }
    });
});

describe('the upstream response body is never reflected', () => {
    beforeEach(() => { vi.resetModules(); });

    /** Load livekitRooms with safeShardFetch stubbed to a scripted response. */
    async function withUpstream(res: { status: number; body: string } | Error) {
        vi.doMock('../lib/ssrfGuard.js', async (importOriginal) => ({
            ...(await importOriginal<typeof import('../lib/ssrfGuard')>()),
            safeShardFetch: async () => { if (res instanceof Error) throw res; return res; },
        }));
        vi.doMock('livekit-server-sdk', () => ({
            AccessToken: class {
                addGrant() { /* noop */ }
                async toJwt() { return 'jwt'; }
            },
        }));
        return import('../lib/livekitRooms.js');
    }

    const SECRET = '<<<INTERNAL METADATA BODY>>>';

    it('a non-2xx upstream body does NOT appear in the thrown message', async () => {
        const lk = await withUpstream({ status: 403, body: SECRET });
        await expect(lk.listRooms('wss://p.livekit.cloud', 'k', 's', { hostOrgId: ORG })).rejects.toThrow(/returned 403/);
        await lk.listRooms('wss://p.livekit.cloud', 'k', 's', { hostOrgId: ORG }).catch((e: Error) => {
            expect(e.message, 'the body must never reach the message').not.toContain(SECRET);
        });
    });

    it('an unparseable 200 body does not appear either', async () => {
        const lk = await withUpstream({ status: 200, body: SECRET });
        await lk.listRooms('wss://p.livekit.cloud', 'k', 's', { hostOrgId: ORG }).catch((e: Error) => {
            expect(e.message).not.toContain(SECRET);
            expect(e.message).toMatch(/unreadable response/);
        });
    });

    it('the thrown error carries a numeric status, so isOpaqueServerError refuses to forward it', async () => {
        // Belt and braces: even if one of these escaped a handler, the dispatcher
        // replaces the message rather than relaying it. This is the arm that closes
        // the blind spot a TwirpError walked through.
        const lk = await withUpstream({ status: 500, body: SECRET });
        const err = await lk.listRooms('wss://p.livekit.cloud', 'k', 's', { hostOrgId: ORG }).catch((e: unknown) => e);
        expect((err as { status?: number }).status).toBe(500);
        expect(isOpaqueServerError(err)).toBe(true);
    });

    it('a transport refusal is reported without the guard\'s own internals', async () => {
        const lk = await withUpstream(new Error('SSRF: host resolves to a private/reserved address.'));
        await expect(lk.listRooms('wss://p.livekit.cloud', 'k', 's', { hostOrgId: ORG })).rejects.toThrow(/request failed/);
    });

    it('parses a well-formed room list', async () => {
        // LiveKit holds the org's room behind its tag; the list answers the app's name, and only this org's rooms.
        const lk = await withUpstream({ status: 200, body: JSON.stringify({ rooms: [
            { name: liveKitRoomName(ORG, 'r1'), numParticipants: 2 },
            { name: liveKitRoomName('bbbbbbbb-0000-4000-8000-00000000000b', 'r1'), numParticipants: 5 },
            { name: 'r1', numParticipants: 7 },
        ] }) });
        expect(await lk.listRooms('wss://p.livekit.cloud', 'k', 's', { hostOrgId: ORG })).toEqual([{ name: 'r1', numParticipants: 2 }]);
    });

    it('dials the https twin of a wss host, on the Twirp path', async () => {
        const calls: string[] = [];
        vi.doMock('../lib/ssrfGuard.js', async (importOriginal) => ({
            ...(await importOriginal<typeof import('../lib/ssrfGuard')>()),
            safeShardFetch: async (url: string) => { calls.push(url); return { status: 200, body: '{}' }; },
        }));
        vi.doMock('livekit-server-sdk', () => ({
            AccessToken: class { addGrant() { /* noop */ } async toJwt() { return 'jwt'; } },
        }));
        const lk = await import('../lib/livekitRooms.js');
        await lk.listRooms('wss://proj.livekit.cloud', 'k', 's', { hostOrgId: ORG });
        expect(calls[0]).toBe('https://proj.livekit.cloud/twirp/livekit.RoomService/ListRooms');
    });
});

describe('isOpaqueServerError treats a relayed HTTP status as opaque', () => {
    it('matches an error carrying a numeric status', () => {
        expect(isOpaqueServerError(Object.assign(new Error('upstream body'), { status: 404 }))).toBe(true);
    });

    it('does NOT match an ordinary Error — the arm is narrow on purpose', () => {
        // A blanket default-deny would silently turn BanCheckUnavailable's deliberate
        // user-facing copy into an opaque 500.
        expect(isOpaqueServerError(new Error('Your appeal is still being reviewed.'))).toBe(false);
    });

    it('ignores a non-numeric status', () => {
        expect(isOpaqueServerError(Object.assign(new Error('x'), { status: 'weird' }))).toBe(false);
    });
});
