import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Crafting request → Discord
// =============================================================================
// The embed content here is a deliberate egress decision, not a formatting
// choice, so it is pinned rather than left to drift:
//
//   IN  — item, quantity, offered price. The in-app notification for the same
//         event carries none of these (it is one click from the board, so it can
//         afford to say nothing). A Discord post nobody can evaluate is a post
//         nobody acts on; the price is what makes a crafter open the board.
//   OUT — requester identity. `blueprint:request` is a Client-default permission,
//         so the requester can be an EXTERNAL CUSTOMER. A Discord channel has no
//         permission model.
//   OUT — the materials note. 2000 characters of free text authored by that same
//         Client-tier requester.
//
// A Discord failure must never fail the submission: the request is already
// persisted and already on the board by the time this runs.

const h = vi.hoisted(() => ({
    settingsRows: [] as Array<{ key: string; value: unknown }>,
    sent: [] as Array<{ channelId: string; payload: any; organizationId?: string }>,
    sendThrows: false,
    silent: false,
    release: (): void => undefined,
    logged: [] as Array<{ level: string; msg: string }>,
    notifications: [] as unknown[],
    createdRequest: {} as Record<string, unknown>,
}));

vi.mock('../lib/db.js', () => ({
    createBlueprintRequest: vi.fn(async () => h.createdRequest),
    getCraftNotifyIds: vi.fn(async () => [7]),
    supabase: {
        from: () => ({
            select: () => ({
                eq: () => ({
                    in: async () => ({ data: h.settingsRows, error: null }),
                }),
            }),
        }),
    },
}));

vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const at = (level: string) => (msg: string) => { h.logged.push({ level, msg }); };
    const recorder = (): import('../lib/log').Logger => ({ debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: recorder });
    return { ...actual, log: recorder() };
});

vi.mock('../lib/discord.js', () => ({
    sendDiscordChannelMessage: vi.fn(async (channelId: string, payload: any, organizationId?: string) => {
        if (h.sendThrows) throw new Error('discord is down');
        h.sent.push({ channelId, payload, organizationId });
        if (h.silent) await new Promise<void>((resolve) => { h.release = resolve; });
        return 'msg-1';
    }),
}));

// The in-app leg is ONE notify() (an action row per crafter on the subject
// blueprint:<request id>). The factory lists every export blueprints.ts imports.
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn(async (...args: unknown[]) => { h.notifications.push(args); }),
    notify: vi.fn(async (input: unknown) => { h.notifications.push(input); return { recipientIds: [7], notificationIds: [1] }; }),
    resolveNotifications: vi.fn(async () => 0),
}));

import { blueprintActions } from '../api/actions/blueprints';
import { postsSettled } from '../lib/startedPosts';

const ORG = 'org-1';
const CRAFT_CHANNEL = '100000000000000001';
const REQUEST_CHANNEL = '100000000000000002';

function seed(discordConfig: Record<string, unknown>, request: Record<string, unknown> = {}) {
    h.settingsRows = [
        { key: 'discordConfig', value: discordConfig },
        { key: 'brandingConfig', value: { name: 'Test Org' } },
    ];
    h.sent = [];
    h.sendThrows = false;
    h.silent = false;
    h.logged = [];
    h.notifications = [];
    h.createdRequest = {
        id: 42,
        itemName: 'Ballista',
        quantity: 3,
        offerPriceUec: 25000,
        materialsNote: 'SECRET-NOTE-DO-NOT-PUBLISH',
        requesterId: 99,
        requester: { id: 99, name: 'Jane Requester' },
        status: 'open',
        ...request,
    };
}

/** The post is started and not waited for: let it land before reading what was sent. */
const landed = async <T,>(answered: T): Promise<T> => {
    for (let i = 0; i < 3; i++) await new Promise((r) => { setImmediate(r); });
    return answered;
};
const create = () => answer().then(landed);
const answer = () => (blueprintActions as Record<string, (p: unknown) => Promise<unknown>>)['blueprint:create_request']({
    organizationId: ORG, userId: 99, qmCatalogId: null, itemName: 'Ballista',
    quantity: 3, materialsNote: 'SECRET-NOTE-DO-NOT-PUBLISH', offerPriceUec: 25000,
});

const flat = (payload: any) => JSON.stringify(payload);

beforeEach(() => { seed({ craftingRequestChannelId: CRAFT_CHANNEL }); });

describe('channel routing', () => {
    it('posts to the crafting channel when configured', async () => {
        await create();
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].channelId).toBe(CRAFT_CHANNEL);
        expect(h.sent[0].organizationId).toBe(ORG);
    });

    it('falls back to the service-request channel when the crafting one is unset', async () => {
        seed({ newRequestChannelId: REQUEST_CHANNEL });
        await create();
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].channelId).toBe(REQUEST_CHANNEL);
    });

    it('prefers the crafting channel over the fallback when both are set', async () => {
        seed({ craftingRequestChannelId: CRAFT_CHANNEL, newRequestChannelId: REQUEST_CHANNEL });
        await create();
        expect(h.sent[0].channelId).toBe(CRAFT_CHANNEL);
    });

    it('posts nothing when no channel is configured', async () => {
        seed({});
        await create();
        expect(h.sent).toHaveLength(0);
    });
});

describe('embed content is the egress decision', () => {
    it('carries item, quantity and offered price', async () => {
        await create();
        const body = flat(h.sent[0].payload);
        expect(body).toContain('Ballista');
        expect(body).toContain('3');
        expect(body).toContain('25,000');
    });

    it('never carries the requester identity', async () => {
        await create();
        const body = flat(h.sent[0].payload);
        expect(body).not.toContain('Jane Requester');
        expect(body).not.toMatch(/requesterId/i);
    });

    it('never carries the materials note', async () => {
        // Client-authored free text; it does not belong in an org channel.
        await create();
        expect(flat(h.sent[0].payload)).not.toContain('SECRET-NOTE-DO-NOT-PUBLISH');
    });

    it('omits the price field entirely when nothing is offered', async () => {
        seed({ craftingRequestChannelId: CRAFT_CHANNEL }, { offerPriceUec: 0 });
        await create();
        const fields = h.sent[0].payload.embeds[0].fields as Array<{ name: string }>;
        expect(fields.map(f => f.name)).not.toContain('Offered');
        // ...and the fields that always apply are still there.
        expect(fields.map(f => f.name)).toEqual(expect.arrayContaining(['Item', 'Quantity']));
    });

    it('sends an embed, never raw content that could carry a mention', async () => {
        await create();
        expect(h.sent[0].payload.embeds).toBeDefined();
        expect(h.sent[0].payload.content).toBeUndefined();
    });
});

describe('best-effort delivery', () => {
    it('a Discord failure does not fail the submission', async () => {
        h.sendThrows = true;
        await expect(create()).resolves.toBeDefined();
        expect(h.logged.filter((l) => l.level === 'warn' || l.level === 'error')).toEqual([{ level: 'error', msg: 'crafting request discord notification failed' }]);
    });

    it('the member never waits for Discord', async () => {
        h.silent = true;
        await expect(answer()).resolves.toBeDefined();
        await landed(null);
        expect(h.sent).toHaveLength(1);
        // A process told to stop now waits for the post (server.ts gracefulShutdown).
        let settled = false;
        const wait = postsSettled(60_000).then(() => { settled = true; });
        await landed(null);
        expect(settled).toBe(false);
        h.release();
        await wait;
    });

    it('still sends the in-app notification when Discord is unconfigured', async () => {
        seed({});
        await create();
        expect(h.notifications.length).toBeGreaterThan(0);
    });

    // The in-app leg is ONE notify() to every crafter — an ACTION on the subject
    // blueprint:<request id> so a claim clears every copy — and it says even
    // less than the Discord embed: no item, no price, no note.
    it('the in-app leg is one action notify to the crafters, narrower than the embed', async () => {
        await create();
        expect(h.notifications).toHaveLength(1);
        const n = h.notifications[0] as Record<string, unknown>;
        expect(n).toMatchObject({
            organizationId: ORG,
            to: { users: [7] },
            kind: 'action',
            category: 'work',
            source: 'blueprint',
            sourceId: '42',
            link: '?view=blueprints&request=42',
            metadata: { blueprintRequestId: 42 },
        });
        const body = flat(n);
        expect(body).not.toContain('Ballista');
        expect(body).not.toContain('25,000');
        expect(body).not.toContain('SECRET-NOTE-DO-NOT-PUBLISH');
        expect(body).not.toContain('Jane Requester');
    });

    it('still posts to Discord even if the in-app fan-out throws', async () => {
        // The two legs are independent on purpose — one failing must not silence
        // the other.
        const db = await import('../lib/db.js');
        (db.getCraftNotifyIds as unknown as { mockRejectedValueOnce: (e: Error) => void })
            .mockRejectedValueOnce(new Error('notify blew up'));
        await create();
        expect(h.sent).toHaveLength(1);
    });
});
