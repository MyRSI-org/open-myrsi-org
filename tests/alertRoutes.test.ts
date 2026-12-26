import { describe, it, expect } from 'vitest';

// =============================================================================
// lib/alertRoutes.ts — the ONE Discord routing vocabulary
// =============================================================================
// Behavioural, not a source scan: the registry and the two vocabularies it is typed
// against are all exported consts, so the actual values are asserted. The pins:
//
//   1. every `configKey` / `fallbackKey` is a TENANT-WRITABLE key — a route pointing
//      at a key `updateDiscordSettings` silently discards would look saved and never
//      persist (the exact failure lib/discordConfigKeys.ts exists to stop);
//   2. one key ↔ one route, so Admin › Discord can label a field by key unambiguously;
//   3. `resolveDestination` mirrors the server fallback order (own key → fallback →
//      nothing) and reports where an inherited channel came from;
//   4. `appeal` is locked — the only kind with no key, by design (bans.ts notifies
//      reviewers in-app and nothing else);
//   5. the spine facts (source / category / kind) match the words the call sites
//      write, read from the spine's own consts.

import {
    ALERT_ROUTES,
    ALERT_ROUTE_CONFIG_KEYS,
    MODULE_ALERT_ROUTES,
    NOTICE_ROUTES,
    NOTICE_ROUTE_CONFIG_KEYS,
    alertRouteForKey,
    noticeRouteFor,
    resolveDestination,
    type AlertRoute,
    type AlertRouteId,
} from '../lib/alertRoutes';
import { TENANT_WRITABLE_DISCORD_KEYS } from '../lib/discordConfigKeys';
import {
    NOTIFICATION_CATEGORIES,
    NOTIFICATION_CATEGORY_LABELS,
    NOTIFICATION_KINDS,
    isNotificationSource,
} from '../lib/notificationSpine';

const byId = (id: AlertRouteId): AlertRoute => {
    const route = ALERT_ROUTES.find((r) => r.id === id);
    if (!route) throw new Error(`no route ${id}`);
    return route;
};

const WRITABLE = new Set<string>(TENANT_WRITABLE_DISCORD_KEYS);

describe('ALERT_ROUTES — shape', () => {
    it('lists the six module kinds in canvas order, then the five notice kinds', () => {
        expect(MODULE_ALERT_ROUTES.map((r) => r.id)).toEqual(['request', 'op', 'eam', 'intel', 'craft', 'appeal']);
        expect(NOTICE_ROUTES.map((r) => r.id)).toEqual(['notice_work', 'notice_about_me', 'notice_ops_duty', 'notice_org_business', 'notice_trade']);
        expect(ALERT_ROUTES.map((r) => r.id)).toEqual([...MODULE_ALERT_ROUTES, ...NOTICE_ROUTES].map((r) => r.id));
        for (const route of MODULE_ALERT_ROUTES) expect(route.group, route.id).toBe('module');
        for (const route of NOTICE_ROUTES) expect(route.group, route.id).toBe('notice');
    });

    it('every row has something to say: name, desc, glyph and the empty-route sentence', () => {
        for (const route of ALERT_ROUTES) {
            expect(route.name.trim().length, route.id).toBeGreaterThan(0);
            expect(route.desc.trim().length, route.id).toBeGreaterThan(0);
            expect(route.inApp.trim().length, route.id).toBeGreaterThan(0);
            expect(route.icon, route.id).toMatch(/^fa-[a-z-]+$/);
            expect(route.icon, `${route.id}: bare glyph, the consumer adds fa-solid`).not.toMatch(/^fa-solid/);
        }
    });

    it('every configKey and fallbackKey is a tenant-writable discordConfig key', () => {
        for (const route of ALERT_ROUTES) {
            if (route.configKey !== null) {
                expect(WRITABLE.has(route.configKey), `${route.id}.configKey=${route.configKey}`).toBe(true);
            }
            if (route.fallbackKey !== undefined) {
                expect(WRITABLE.has(route.fallbackKey), `${route.id}.fallbackKey=${route.fallbackKey}`).toBe(true);
            }
        }
    });

    it('a key belongs to exactly one route, and every fallbackKey is another route’s configKey', () => {
        const keys = ALERT_ROUTES.map((r) => r.configKey).filter((k): k is NonNullable<typeof k> => k !== null);
        expect(new Set(keys).size).toBe(keys.length);
        for (const route of ALERT_ROUTES) {
            if (route.fallbackKey === undefined) continue;
            const owner = alertRouteForKey(route.fallbackKey);
            expect(owner, `${route.id} falls back to a key no route owns`).toBeDefined();
            expect(owner?.id).not.toBe(route.id);
        }
    });

    it('only the ping-role keys and the bot’s two are outside the registry — the channel keys are the routes’ (module and notice)', () => {
        const registryKeys = [...ALERT_ROUTE_CONFIG_KEYS].sort();
        expect(registryKeys).toEqual([
            'craftingRequestChannelId',
            'defaultOperationAnnounceChannelId',
            'eamChannelId',
            'intelChannelId',
            'newRequestChannelId',
        ]);
        const outside = TENANT_WRITABLE_DISCORD_KEYS.filter((k) => !ALERT_ROUTE_CONFIG_KEYS.includes(k) && !NOTICE_ROUTE_CONFIG_KEYS.includes(k));
        // The log channel and the op category are the bot's own settings (BotSection): nothing is routed to them as an alert.
        expect(outside.sort()).toEqual(['commsLogChannelId', 'eamPingRoleId', 'opChannelCategoryId', 'operationAnnouncePingRoleId']);
    });

    it('ALERT_ROUTE_CONFIG_KEYS keeps row order (request, op, eam, intel, craft)', () => {
        expect([...ALERT_ROUTE_CONFIG_KEYS]).toEqual([
            'newRequestChannelId',
            'defaultOperationAnnounceChannelId',
            'eamChannelId',
            'intelChannelId',
            'craftingRequestChannelId',
        ]);
    });

    it('alertRouteForKey finds the owner and returns undefined for a key no route owns', () => {
        expect(alertRouteForKey('newRequestChannelId')?.id).toBe('request');
        expect(alertRouteForKey('craftingRequestChannelId')?.id).toBe('craft');
        expect(alertRouteForKey('eamPingRoleId')).toBeUndefined();
    });
});

describe('ALERT_ROUTES — the spine facts', () => {
    it('every spine entry uses the spine’s own words', () => {
        const categories = new Set<string>(NOTIFICATION_CATEGORIES);
        const kinds = new Set<string>(NOTIFICATION_KINDS);
        for (const route of ALERT_ROUTES) {
            if (route.spine === null) continue;
            expect(categories.has(route.spine.category), `${route.id}.category`).toBe(true);
            expect(kinds.has(route.spine.kind), `${route.id}.kind`).toBe(true);
            expect(isNotificationSource(route.spine.source), `${route.id}.source`).toBe(true);
        }
    });

    it('pins what each call site writes today', () => {
        expect(byId('request').spine).toEqual({ source: 'request', category: 'work', kind: 'action' });
        expect(byId('eam').spine).toEqual({ source: 'eam', category: 'emergency', kind: 'fyi' });
        expect(byId('intel').spine).toEqual({ source: 'intel', category: 'org_business', kind: 'fyi' });
        expect(byId('craft').spine).toEqual({ source: 'blueprint', category: 'work', kind: 'action' });
        expect(byId('appeal').spine).toEqual({ source: 'ban', category: 'work', kind: 'action' });
    });

    it('"Operation announced" has NO spine notice and its empty-route sentence says so', () => {
        const op = byId('op');
        expect(op.spine).toBeNull();
        expect(op.inApp).toMatch(/no in-app alert/i);
        expect(op.inApp).toMatch(/creator picks a channel/i);
    });

    it('every OTHER empty-route sentence promises the app leg the spine actually has', () => {
        for (const route of ALERT_ROUTES) {
            if (route.spine === null) continue;
            expect(route.inApp, route.id).toMatch(/in the app/i);
        }
    });

    it('the EAM row carries the widening caveat: the full message body is published', () => {
        expect(byId('eam').note).toMatch(/full message/i);
        for (const route of ALERT_ROUTES) {
            if (route.id !== 'eam') expect(route.note, route.id).toBeUndefined();
        }
    });

    it('the EAM row\'s in-app sentence names who it reaches, and does not claim every member', () => {
        // The emergency message reaches the members who get emergency messages, Clients out by their
        // role id (lib/db/eam.ts) — "every member in the app" stopped being true with.
        expect(byId('eam').inApp).toBe('Still reaches everyone who gets emergency messages in the app.');
        expect(byId('eam').inApp).not.toMatch(/every member/i);
    });
});

describe('ALERT_ROUTES — the notice group (the org’s channel for each kind of notice)', () => {
    it('every notice route’s key is tenant-writable (the writer’s snowflake check applies) and its own', () => {
        for (const route of NOTICE_ROUTES) {
            expect(route.configKey, route.id).not.toBeNull();
            expect(WRITABLE.has(route.configKey as string), `${route.id}.configKey`).toBe(true);
            expect(route.fallbackKey, `${route.id}: a kind never borrows another kind's channel`).toBeUndefined();
        }
        expect([...NOTICE_ROUTE_CONFIG_KEYS]).toEqual([
            'noticeWorkChannelId', 'noticeAboutMeChannelId', 'noticeOpsDutyChannelId', 'noticeOrgBusinessChannelId', 'noticeTradeChannelId',
        ]);
    });

    it('every notice route’s category is the spine’s, its name the spine’s label; the five kinds once each, never the emergency', () => {
        const categories = NOTICE_ROUTES.map((r) => r.category);
        expect(categories).toEqual(NOTIFICATION_CATEGORIES.filter((c) => c !== 'emergency'));
        for (const route of NOTICE_ROUTES) {
            const category = route.category as keyof typeof NOTIFICATION_CATEGORY_LABELS;
            expect(NOTIFICATION_CATEGORIES as readonly string[], route.id).toContain(category);
            expect(route.name, route.id).toBe(NOTIFICATION_CATEGORY_LABELS[category]);
            expect(route.spine, `${route.id}: many modules write a kind`).toBeNull();
        }
        for (const route of MODULE_ALERT_ROUTES) expect(route.category, route.id).toBeUndefined();
        expect(noticeRouteFor('emergency')).toBeUndefined();
        expect(noticeRouteFor('work')?.configKey).toBe('noticeWorkChannelId');
        expect(noticeRouteFor('about_me')?.configKey).toBe('noticeAboutMeChannelId');
    });

    it('each says its one sentence, About me the certificates members choose to announce', () => {
        for (const route of NOTICE_ROUTES) {
            expect(route.desc.trim().length, route.id).toBeGreaterThan(0);
            expect(route.desc, `${route.id}: the row adds the full stop`).not.toMatch(/\.$/);
        }
        expect(noticeRouteFor('about_me')?.desc).toBe('Certificates members choose to announce');
    });

    it('the wizard’s keys exclude the notice group, and the notice keys are exactly the notice group’s', () => {
        for (const key of NOTICE_ROUTE_CONFIG_KEYS) expect(ALERT_ROUTE_CONFIG_KEYS, key).not.toContain(key);
        for (const route of NOTICE_ROUTES) expect(NOTICE_ROUTE_CONFIG_KEYS).toContain(route.configKey);
        for (const route of MODULE_ALERT_ROUTES) {
            if (route.configKey !== null) expect(NOTICE_ROUTE_CONFIG_KEYS, route.id).not.toContain(route.configKey);
        }
    });

    it('an empty notice route says the notices still reach their members in the app', () => {
        for (const route of NOTICE_ROUTES) {
            expect(route.inApp, route.id).toMatch(/in the app/i);
            expect(resolveDestination(route, {}), route.id).toEqual({ channelId: null, inheritedFrom: null, locked: false });
        }
        expect(resolveDestination(noticeRouteFor('trade') as AlertRoute, { noticeTradeChannelId: '111111111111111111', newRequestChannelId: '222222222222222222' }))
            .toEqual({ channelId: '111111111111111111', inheritedFrom: null, locked: false });
    });
});

describe('resolveDestination', () => {
    const REQUEST = '111111111111111111';
    const CRAFT = '222222222222222222';

    it('a set key resolves to its own channel with nothing inherited', () => {
        expect(resolveDestination(byId('request'), { newRequestChannelId: REQUEST }))
            .toEqual({ channelId: REQUEST, inheritedFrom: null, locked: false });
    });

    it('craft inherits the request channel when its own key is empty, and says so', () => {
        expect(resolveDestination(byId('craft'), { newRequestChannelId: REQUEST }))
            .toEqual({ channelId: REQUEST, inheritedFrom: 'request', locked: false });
        expect(resolveDestination(byId('craft'), { newRequestChannelId: REQUEST, craftingRequestChannelId: '' }))
            .toEqual({ channelId: REQUEST, inheritedFrom: 'request', locked: false });
    });

    it('craft prefers its own channel over the fallback', () => {
        expect(resolveDestination(byId('craft'), { newRequestChannelId: REQUEST, craftingRequestChannelId: CRAFT }))
            .toEqual({ channelId: CRAFT, inheritedFrom: null, locked: false });
    });

    it('an empty route with an empty fallback will not post', () => {
        expect(resolveDestination(byId('craft'), {}))
            .toEqual({ channelId: null, inheritedFrom: null, locked: false });
        expect(resolveDestination(byId('craft'), { newRequestChannelId: '   ', craftingRequestChannelId: '' }))
            .toEqual({ channelId: null, inheritedFrom: null, locked: false });
    });

    it('a route without a fallback never borrows another key', () => {
        const cfg = { newRequestChannelId: REQUEST, craftingRequestChannelId: CRAFT };
        for (const id of ['op', 'eam', 'intel'] as const) {
            expect(resolveDestination(byId(id), cfg), id).toEqual({ channelId: null, inheritedFrom: null, locked: false });
        }
    });

    it('whitespace is trimmed, blank is unset', () => {
        expect(resolveDestination(byId('intel'), { intelChannelId: `  ${REQUEST}  ` }).channelId).toBe(REQUEST);
        expect(resolveDestination(byId('intel'), { intelChannelId: '   ' }).channelId).toBeNull();
    });

    it('appeal is locked: no channel, nothing inherited, whatever the config says', () => {
        const appeal = byId('appeal');
        expect(appeal.configKey).toBeNull();
        expect(appeal.fallbackKey).toBeUndefined();
        expect(resolveDestination(appeal, { newRequestChannelId: REQUEST, intelChannelId: REQUEST, eamChannelId: REQUEST }))
            .toEqual({ channelId: null, inheritedFrom: null, locked: true });
        const unlocked = ALERT_ROUTES.filter((r) => resolveDestination(r, {}).locked);
        expect(unlocked.map((r) => r.id)).toEqual(['appeal']);
    });
});
