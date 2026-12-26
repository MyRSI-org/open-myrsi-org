// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// The announcement through the REAL postAnnouncementToRoom, roomPostOf and sendDiscordChannelMessage, with only the
// network (global fetch) and the bot token stubbed. What reaches Discord for hostile words; and the post is never made
// twice when Discord made the message but its answer was lost: a 2xx whose body would not parse is posted, a fault after
// the request may have reached Discord keeps the claim and says so, and only a request that never connected is failed
// (the claim given back, the member may try again).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/secrets', async (importOriginal) => (await import('./helpers/secretsMock')).withOrgSecrets({
    ...(await importOriginal<typeof import('../lib/secrets')>()),
    getOrgSecret: async () => 'bot-token',
}));

const { resetAcademyWorld, world, ORG, U } = await import('./fixtures/academyWorld');
const { announceCertificate } = await import('../lib/db/academy/announce');
const { ACADEMY_WORDS } = await import('../lib/academy');

const MEDIC = 5;
const CHANNEL = '123456789012345678';
/** The messages Discord holds. */
const channel: Array<Record<string, unknown>> = [];
type Answer = 'ok' | 'cut' | 'lost' | 'dropped' | 'refused' | 'no_address';
let answer: Answer = 'ok';
const realFetch = globalThis.fetch;

const fetchFailed = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
const stamp = () => world.store.tables.user_certifications[0].announced_at;

beforeEach(() => {
    resetAcademyWorld();
    channel.length = 0;
    answer = 'ok';
    const t = world.store.tables;
    t.users.find((u) => u.id === U.student)!.display_name = 'Vance';
    t.users.find((u) => u.id === U.manager)!.display_name = 'T. Aldren';
    (t.settings ||= []).push({ organization_id: ORG, key: 'discordConfig', value: { noticeAboutMeChannelId: CHANNEL, botToken: 'stored' } });
    t.user_certifications = [
        { user_id: U.student, certification_id: MEDIC, awarded_at: '2026-09-22T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null, reviewed_by: null, announced_at: null },
    ];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
        if (!String(url).endsWith(`/channels/${CHANNEL}/messages`)) throw new Error(`unexpected fetch ${url}`);
        // Never connected: the request did not leave, so Discord holds nothing.
        if (answer === 'refused') throw fetchFailed('ECONNREFUSED');
        if (answer === 'no_address') throw fetchFailed('ENOTFOUND');
        channel.push(JSON.parse(String(init?.body)));
        if (answer === 'lost') throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
        if (answer === 'dropped') throw fetchFailed('ECONNRESET');
        if (answer === 'cut') return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } } as unknown as Response;
        return { ok: true, status: 200, json: async () => ({ id: String(900 + channel.length) }) } as unknown as Response;
    }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

describe('the words that reach Discord', () => {
    it('a hostile display name: escaped, no ping, no live link, one line naming the member, the certificate and the signer', async () => {
        world.store.tables.users.find((u) => u.id === U.student)!.display_name = '**@everyone** <@&42> [x](https://evil.example)';
        await announceCertificate(ORG, U.student, MEDIC);
        expect(channel).toHaveLength(1);
        expect(channel[0].allowed_mentions).toEqual({ parse: [] });
        expect(String(channel[0].content)).not.toMatch(/https:\/\//);
        expect(String(channel[0].content)).not.toMatch(/\n/);
        expect(String(channel[0].content)).toMatch(/holds Medic, issued by T\. Aldren$/);
    });
});

describe('never posted twice when Discord made the message but its answer was lost', () => {
    it('a 2xx whose body would not parse is posted: stamped, and a second press posts nothing', async () => {
        answer = 'cut';
        const done = await announceCertificate(ORG, U.student, MEDIC);
        expect(done.announcedAt).toEqual(stamp());
        expect(channel).toHaveLength(1);
        answer = 'ok';
        await expect(announceCertificate(ORG, U.student, MEDIC)).rejects.toThrow(ACADEMY_WORDS.CERT_ANNOUNCED.words);
        expect(channel).toHaveLength(1);
    });

    for (const how of ['lost', 'dropped'] as const) {
        it(`${how} after the request went: refused as unconfirmed, the claim kept, and a second press posts nothing`, async () => {
            answer = how;
            const first = await announceCertificate(ORG, U.student, MEDIC).catch((e: unknown) => e);
            expect((first as Error).message).toBe(ACADEMY_WORDS.ANNOUNCE_UNCONFIRMED.words);
            expect(stamp()).toEqual(expect.any(String));
            expect(channel).toHaveLength(1);
            answer = 'ok';
            await expect(announceCertificate(ORG, U.student, MEDIC)).rejects.toThrow(ACADEMY_WORDS.CERT_ANNOUNCED.words);
            expect(channel).toHaveLength(1);
        });
    }

    for (const how of ['refused', 'no_address'] as const) {
        it(`${how} (never connected): failed, the claim given back, and the member's next press posts once`, async () => {
            answer = how;
            await expect(announceCertificate(ORG, U.student, MEDIC)).rejects.toThrow(ACADEMY_WORDS.ANNOUNCE_FAILED.words);
            expect(stamp()).toBeNull();
            expect(channel).toHaveLength(0);
            answer = 'ok';
            await announceCertificate(ORG, U.student, MEDIC);
            expect(stamp()).toEqual(expect.any(String));
            expect(channel).toHaveLength(1);
        });
    }
});
