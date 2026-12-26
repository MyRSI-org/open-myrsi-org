// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Discord link lost and the worker's rows: told once per incident through notify() only, after 15 minutes down (a deploy or a
// 2-minute drop tells nobody), token_rejected and url_lost at once; the claims and the worker's writes as conditional statements
// over an in-memory comms_discord_links, so a Turn off, a told row or a fault is never written over.
// =============================================================================

const h = vi.hoisted(() => ({
    links: [] as Array<Record<string, unknown>>,
    voice: [] as Array<Record<string, unknown>>,
    notices: [] as any[],
}));

vi.mock('../lib/db/notifications', () => ({ notify: async (input: unknown) => { h.notices.push(input); return { recipientIds: [1] }; } }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    // A small PostgREST stand-in: the filters this file's writers use, applied to the rows, so a condition dropped is a row written.
    const table = (name: string) => {
        const rows = () => (name === 'comms_discord_voice' ? h.voice : h.links);
        const preds: Array<(r: Record<string, unknown>) => boolean> = [];
        let op: 'select' | 'update' | 'delete' = 'select';
        let patch: Record<string, unknown> = {};
        let returning = false;
        const b: any = {
            select: () => { returning = true; return b; },
            update: (p: Record<string, unknown>) => { op = 'update'; patch = p; return b; },
            delete: () => { op = 'delete'; return b; },
            eq: (k: string, v: unknown) => { preds.push((r) => r[k] === v); return b; },
            is: (k: string, v: unknown) => { preds.push((r) => (r[k] ?? null) === v); return b; },
            in: (k: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[k])); return b; },
            gt: (k: string, v: string) => { preds.push((r) => String(r[k]) > v); return b; },
            order: () => b,
            limit: () => b,
            then: (resolve: (v: unknown) => unknown) => {
                const hit = rows().filter((r) => preds.every((p) => p(r)));
                if (op === 'update') for (const r of hit) Object.assign(r, patch);
                if (op === 'delete') { const keep = rows().filter((r) => !hit.includes(r)); rows().length = 0; rows().push(...keep); }
                return resolve({ data: op === 'select' || returning ? hit.map((r) => ({ ...r })) : null, error: null });
            },
        };
        return b;
    };
    return { ...actual, supabase: { from: table } };
});

const store = await import('../lib/db/commsDiscord');
const words = await import('../lib/commsBot/words');
const { isNotificationLink } = await import('../lib/notificationSpine');
const { createGatewaySupervisor, LINK_LOST_AFTER_MS } = await import('../lib/discordGateway/supervisor');
const { FakeGateway } = await import('./helpers/fakeGateway');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const APP = '100000000000000001';
const GUILD = '200000000000000002';
const AT = '2026-11-17T10:00:00.000Z';

function row(org: string, extra: Record<string, unknown> = {}) {
    return { organization_id: org, enabled: true, application_id: APP, guild_id: GUILD, state: 'live', last_heartbeat_at: null, reconnects: 0, last_close_code: null, told_lost_at: null, updated_at: '2026-11-17T09:00:00.000Z', ...extra };
}

beforeEach(() => {
    h.links = [];
    h.voice = [];
    h.notices = [];
});

describe('the notice', () => {
    it('is fyi to the holders of admin:config:discord, one generic title, the reason\'s generic body, Connections as the link', async () => {
        for (const reason of ['down', 'token_rejected', 'url_lost'] as const) await store.notifyLinkLost(ORG, reason);
        expect(h.notices).toHaveLength(3);
        for (const [i, reason] of (['down', 'token_rejected', 'url_lost'] as const).entries()) {
            const n = h.notices[i];
            expect(n).toMatchObject({ organizationId: ORG, to: { permission: 'admin:config:discord' }, kind: 'fyi', type: 'discord_link_lost', title: words.LINK_LOST_TITLE, body: words.LINK_LOST_BODY[reason], link: '?view=admin&page=connections' });
            expect(isNotificationLink(n.link)).toBe(true);
            // Generic: no id, no org, no Discord number in the words.
            expect(`${n.title} ${n.body} ${JSON.stringify(n.metadata ?? {})}`).not.toMatch(/\d{5,}|11111111|discord\.com/);
            expect(n.title).not.toMatch(/[—]/);
            expect(n.body).not.toMatch(/[—]/);
        }
    });
});

describe('the claims', () => {
    it('the 15-minute claim wins once, and never on a row turned off or already told', async () => {
        h.links = [row(ORG, { state: 'unavailable' }), row(OTHER, { enabled: false, state: 'unavailable' })];
        expect(await store.claimLinkLost(ORG, AT)).toBe(true);
        expect(await store.claimLinkLost(ORG, AT)).toBe(false);
        expect(await store.claimLinkLost(OTHER, AT)).toBe(false);
        expect(h.links[1].told_lost_at).toBeNull();
    });

    it('a fault is entered once (the move is the claim), stamped told, and never over the other fault', async () => {
        h.links = [row(ORG)];
        expect(await store.enterGatewayFault(ORG, 'token_rejected', AT, 4004)).toBe(true);
        expect(h.links[0]).toMatchObject({ state: 'token_rejected', told_lost_at: AT, last_close_code: 4004 });
        expect(await store.enterGatewayFault(ORG, 'token_rejected', AT, 4004)).toBe(false);
        expect(await store.enterGatewayFault(ORG, 'url_lost', AT)).toBe(false);
        h.links = [row(ORG, { enabled: false })];
        expect(await store.enterGatewayFault(ORG, 'url_lost', AT)).toBe(false);
    });

    it('the worker\'s own writes never land on a fault or on a row turned off; live clears told_lost_at for the next incident', async () => {
        h.links = [row(ORG, { state: 'token_rejected', told_lost_at: AT }), row(OTHER, { enabled: false, state: 'connecting' })];
        await store.writeGatewayState(ORG, { state: 'live' }, AT);
        await store.writeGatewayState(OTHER, { state: 'live' }, AT);
        expect(h.links.map((r) => r.state)).toEqual(['token_rejected', 'connecting']);
        h.links = [row(ORG, { state: 'unavailable', told_lost_at: AT })];
        await store.writeGatewayState(ORG, { state: 'live', reconnects: 3, lastCloseCode: 4000 }, AT);
        expect(h.links[0]).toMatchObject({ state: 'live', told_lost_at: null, reconnects: 3, last_close_code: 4000, last_heartbeat_at: AT });
    });

    it('stale: unavailable from connecting or live only, and the voice rows of those orgs deleted', async () => {
        h.links = [row(ORG), row(OTHER, { state: 'url_lost' })];
        h.voice = [{ organization_id: ORG, discord_user_id: '1' }, { organization_id: OTHER, discord_user_id: '2' }, { organization_id: '33333333-3333-4333-8333-333333333333', discord_user_id: '3' }];
        await store.markGatewayStale([ORG, OTHER]);
        expect(h.links.map((r) => r.state)).toEqual(['unavailable', 'url_lost']);
        expect(h.voice.map((r) => r.discord_user_id)).toEqual(['3']);
    });

    it('the heartbeat is one statement for every live org, and never on a row turned off', async () => {
        h.links = [row(ORG), row(OTHER, { enabled: false })];
        await store.stampGatewayHeartbeats([ORG, OTHER], AT);
        expect(h.links.map((r) => r.last_heartbeat_at)).toEqual([AT, null]);
    });
});

describe('when the supervisor tells', () => {
    let gw: InstanceType<typeof FakeGateway>;
    const supervisor = () => createGatewaySupervisor({
        holdLease: async () => true,
        releaseLease: async () => undefined,
        readSettings: async () => ({ settings: {}, fresh: true }),
        listLinks: () => store.listEnabledGatewayLinks(),
        stampHeartbeats: (ids, at) => store.stampGatewayHeartbeats(ids, at),
        writeState: (org, patch, at) => store.writeGatewayState(org, patch, at),
        enterFault: (org, state, at, code) => store.enterGatewayFault(org, state, at, code ?? null),
        markStale: (ids) => store.markGatewayStale(ids),
        markUnseen: (ids) => store.markGatewayUnseen(ids),
        claimLinkLost: (org, at) => store.claimLinkLost(org, at),
        notifyLinkLost: (org, reason) => store.notifyLinkLost(org, reason),
        readToken: async () => 'tok',
        readApplication: async () => ({ ok: false, status: null }),
        interactionsAddress: () => null,
        hooksFor: () => undefined,
        openSocket: gw.openSocket,
        fetch: gw.fetch,
        now: () => Date.now(),
        random: () => 0.99,
    });
    const minutes = async (s: ReturnType<typeof supervisor>, n: number) => { for (let i = 0; i < n; i++) { await vi.advanceTimersByTimeAsync(60_000); await s.tick(); } };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(AT));
        gw = new FakeGateway();
    });
    afterEach(() => { vi.useRealTimers(); });

    it(`a link down ${LINK_LOST_AFTER_MS / 60_000} minutes is told once, and told again only after it came back and went down again`, async () => {
        h.links = [row(ORG, { last_heartbeat_at: new Date(Date.now() - 60_000).toISOString() })];
        gw.answerIdentify = false;
        const s = supervisor();
        await s.tick();
        await minutes(s, 15);
        expect(h.notices).toEqual([]); // 15 minutes since this process took over: not yet past it
        await minutes(s, 1);
        expect(h.notices.map((n) => n.body)).toEqual([words.LINK_LOST_BODY.down]);
        await minutes(s, 30);
        expect(h.notices).toHaveLength(1);
        // Back: live clears the stamp; down again for 15 minutes tells again.
        gw.answerIdentify = true;
        await minutes(s, 2);
        expect(h.links[0]).toMatchObject({ state: 'live', told_lost_at: null });
        gw.answerIdentify = false;
        for (const ws of gw.open()) ws.hangUp(1006);
        await minutes(s, 17);
        expect(h.notices).toHaveLength(2);
        await s.shutdown();
    });

    it('a link just turned on is given its 15 minutes from the Turn on, not from an old heartbeat of before it was off', async () => {
        const s = supervisor();
        await s.tick();
        await minutes(s, 20);
        h.links = [row(ORG, { state: 'connecting', last_heartbeat_at: new Date(Date.now() - 40 * 60_000).toISOString(), updated_at: new Date().toISOString() })];
        gw.answerIdentify = false;
        await minutes(s, 3);
        expect(h.notices).toEqual([]);
        await minutes(s, 13);
        expect(h.notices.map((n) => n.body)).toEqual([words.LINK_LOST_BODY.down]);
        await s.shutdown();
    });

    it('a 2-minute drop, or a deploy handing over, tells nobody', async () => {
        h.links = [row(ORG, { last_heartbeat_at: new Date(Date.now() - 30_000).toISOString() })];
        const s = supervisor();
        await s.tick();
        await minutes(s, 1);
        gw.answerIdentify = false;
        for (const ws of gw.open()) ws.hangUp(1006);
        await minutes(s, 2);
        gw.answerIdentify = true;
        await minutes(s, 30);
        expect(h.notices).toEqual([]);
        expect(h.links[0].state).toBe('live');
        await s.shutdown();
    });

    it('a takeover tells nobody, even over rows never stamped (the first deploy of the worker): down is counted from when this process took the lease', async () => {
        h.links = [row(ORG, { state: 'connecting', last_heartbeat_at: null, updated_at: '2026-11-01T00:00:00.000Z' })];
        gw.answerIdentify = false;
        const s = supervisor();
        await s.tick();
        await minutes(s, 2);
        expect(h.notices).toEqual([]);
        gw.answerIdentify = true;
        await minutes(s, 20);
        expect(h.notices).toEqual([]);
        expect(h.links[0].state).toBe('live');
        await s.shutdown();
    });

    it('a rejected token is told at once, with no 15-minute wait, once', async () => {
        h.links = [row(ORG)];
        const s = supervisor();
        await s.tick();
        await vi.advanceTimersByTimeAsync(1_000);
        gw.sockets[0].hangUp(4014);
        await vi.advanceTimersByTimeAsync(0);
        expect(h.notices.map((n) => n.body)).toEqual([words.LINK_LOST_BODY.token_rejected]);
        expect(h.links[0]).toMatchObject({ state: 'token_rejected', last_close_code: 4014 });
        await minutes(s, 30);
        expect(h.notices).toHaveLength(1);
        await s.shutdown();
    });
});
