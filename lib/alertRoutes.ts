/**
 * The ONE vocabulary for Discord alert routing.
 *
 * Before this file the five routable kinds were five hand-named keys on the org's
 * `discordConfig` blob, each read by exactly one egress site that re-implemented the
 * settings lookup and the fallback inline (requests.ts, intel.ts, system.ts EAM,
 * blueprints.ts, operations.ts / cron_reminders.ts), and nothing linked them to the
 * notification spine's words. A routing screen with its own idea of what events
 * exist is how a new event type stays unroutable for a year — so the setup wizard's
 * alerts step, Admin › Discord and any future per-category transport (v16.x) read
 * THIS table, and the table is typed against the two vocabularies that already exist:
 * `TenantWritableDiscordKey` (the write allowlist — lib/discordConfigKeys.ts) and the
 * spine's `NotificationCategory` / `NotificationKind` (lib/notificationSpine.ts).
 *
 * Dependency-free at runtime (type-only imports) so it compiles under both programs
 * and the client can render it without dragging the server in.
 *
 * WHAT THIS FILE IS NOT. It does not move the five egress sites onto itself this turn
 * — they keep reading their keys unchanged. It records what IS true today: which key
 * each kind reads, what it falls back to, what the spine calls it, and what a member
 * still gets in the app when the route is empty. The per-category transport is the
 * notice group below: its posts are lib/db/notificationRooms.ts's, keyed here.
 *
 * Two routing inputs the registry cannot see, because they are not `discordConfig`
 * keys: the per-service-type override (`service_types.discord_channel_id`, consulted
 * BEFORE `newRequestChannelId` for a new request) and the per-operation channel
 * (`operations.discord_announcement_channel_id`, chosen by the op's creator — the
 * default here only pre-selects that picker and catches the cron start-notice for
 * UNRESTRICTED ops). `resolveDestination` therefore answers "what does the org-wide
 * setting say", which is exactly what the routing screen edits.
 */

import type { NotificationCategory, NotificationKind } from './notificationSpine.js';
import type { TenantWritableDiscordKey } from './discordConfigKeys.js';
import type { DiscordConfig } from '../types.js';

/** The six module kinds, in canvas order, then the five notice kinds. */
export type AlertRouteId =
    | 'request' | 'op' | 'eam' | 'intel' | 'craft' | 'appeal'
    | 'notice_work' | 'notice_about_me' | 'notice_ops_duty' | 'notice_org_business' | 'notice_trade';

/**
 * `module`: a module's own post (a new request, an intel bulletin, an operation, the emergency message): the setup wizard's
 * rows and the console's "Where things get posted". `notice`: the org's channel for one kind of notice (the org chooses a
 * channel per kind and nothing else), posted by lib/db/notificationRooms.ts; the console's "Notices by kind" only. The
 * emergency message stays the `eam` module route.
 */
export type AlertRouteGroup = 'module' | 'notice';

/** The five kinds of notice a member can choose about, each with an org channel (29f; never the emergency category). */
export type NoticeRouteCategory = 'work' | 'about_me' | 'ops_duty' | 'org_business' | 'trade';

/**
 * The spine notice a kind already writes today, so the screen can say what the app
 * does when Discord is empty. `null` = the kind has NO in-app notice (only `op` today —
 * `operation:create` calls no `notify()`; alerts and reminders are a different notice).
 */
export interface AlertRouteSpine {
    /** The `source` word the call site writes (`notify({ source })`) — a free module noun, not an enum. */
    source: string;
    category: NotificationCategory;
    kind: NotificationKind;
}

export interface AlertRoute {
    id: AlertRouteId;
    group: AlertRouteGroup;
    /** The row title, e.g. "New service request". A notice route's is the spine's label for its kind. */
    name: string;
    /** The one-line description under the title. */
    desc: string;
    /** Font Awesome glyph name without the style prefix, e.g. `fa-bell` (the consumer adds `fa-solid`). */
    icon: string;
    /** The `discordConfig` key this kind posts to. `null` = in-app only by design (the row is locked). */
    configKey: TenantWritableDiscordKey | null;
    /** The key the egress site falls back to when `configKey` is empty. Always another route's `configKey`. */
    fallbackKey?: TenantWritableDiscordKey;
    /** A module route's one call site. `null` on a notice route too: many modules write its kind (its `category` says which). */
    spine: AlertRouteSpine | null;
    /** A notice route's kind: the spine category (lib/notificationSpine.ts) whose group notices post in its channel. Notice group only. */
    category?: NoticeRouteCategory;
    /** The honest sentence for an EMPTY route: what still happens in the app. */
    inApp: string;
    /** A row-level caveat, e.g. EAM: the full message body is published to the channel. */
    note?: string;
}

/**
 * Canvas order: request, op, eam, intel, craft, appeal. The `op` description no longer
 * says an op "is published" to the default channel (the creator picks the channel per op),
 * and its empty-route sentence says the truth; there is no in-app alert for a new op.
 * Spine facts are read from the call sites: request → lib/db/requests.ts
 * `triageActionNotice` (action / work / 'request', to staff) eam → lib/db/eam.ts `sendEam`
 * → `notify({ to: { users } })`, the members who receive
 *             emergency messages, Clients out by role id (fyi / emergency / 'eam', voice org)
 *   intel   → api/actions/intel.ts `sendPushToPermission('intel:view')` (fyi / org_business / 'intel')
 *   craft   → api/actions/blueprints.ts `notify({ to: { users: crafters } })` (action / work / 'blueprint')
 *   appeal  → api/actions/bans.ts `notifyBanReviewers` (action / work / 'ban')
 */
/** A notice route with no channel: the notices still reach the members they are for, in the bell and as each member chose. */
const NOTICE_IN_APP = 'Still reaches the members it is for in the app.';

export const ALERT_ROUTES: readonly AlertRoute[] = [
    {
        id: 'request',
        group: 'module',
        name: 'New service request',
        desc: 'A client files a job',
        icon: 'fa-bell',
        configKey: 'newRequestChannelId',
        spine: { source: 'request', category: 'work', kind: 'action' },
        inApp: 'Still reaches staff in the app as work waiting on them.',
    },
    {
        id: 'op',
        group: 'module',
        name: 'Operation announced',
        desc: 'A published op’s default channel · the creator can pick another',
        icon: 'fa-crosshairs',
        configKey: 'defaultOperationAnnounceChannelId',
        spine: null,
        inApp: 'Posts only when the op’s creator picks a channel; there is no in-app alert for a new op today.',
    },
    {
        id: 'eam',
        group: 'module',
        name: 'Emergency message',
        desc: 'The unmutable floor',
        icon: 'fa-tower-broadcast',
        configKey: 'eamChannelId',
        spine: { source: 'eam', category: 'emergency', kind: 'fyi' },
        inApp: 'Still reaches everyone who gets emergency messages in the app.',
        note: 'The full message is published to this channel.',
    },
    {
        id: 'intel',
        group: 'module',
        name: 'Intel bulletin',
        desc: 'A bulletin is raised',
        icon: 'fa-eye',
        configKey: 'intelChannelId',
        spine: { source: 'intel', category: 'org_business', kind: 'fyi' },
        inApp: 'Still reaches everyone who can view intel, in the app.',
    },
    {
        id: 'craft',
        group: 'module',
        name: 'Crafting request',
        desc: 'Falls back to the request channel if empty',
        icon: 'fa-hammer',
        configKey: 'craftingRequestChannelId',
        fallbackKey: 'newRequestChannelId',
        spine: { source: 'blueprint', category: 'work', kind: 'action' },
        inApp: 'Still reaches the crafters in the app as work waiting on them.',
    },
    {
        id: 'appeal',
        group: 'module',
        name: 'Ban appeal submitted',
        desc: 'In-app only · reviewers, never a channel',
        icon: 'fa-gavel',
        configKey: null,
        spine: { source: 'ban', category: 'work', kind: 'action' },
        inApp: 'Reaches the ban reviewers in the app as work waiting on them, never a channel.',
    },
    // ── The notice group: the org's channel for each kind of notice. A post there is the notice's fixed title and a
    // link, nobody mentioned, at most once an hour per source and kind, only for notices sent to a group. Names are
    // the spine's labels (NOTIFICATION_CATEGORY_LABELS; tests/alertRoutes.test.ts).
    {
        id: 'notice_work',
        group: 'notice',
        name: 'Work waiting on me',
        desc: 'Finance approvals, stock withdrawals, alliance requests and member reports',
        icon: 'fa-inbox',
        configKey: 'noticeWorkChannelId',
        spine: null,
        category: 'work',
        inApp: NOTICE_IN_APP,
    },
    {
        id: 'notice_about_me',
        group: 'notice',
        name: 'About me',
        desc: 'Certificates members choose to announce',
        icon: 'fa-user',
        configKey: 'noticeAboutMeChannelId',
        spine: null,
        category: 'about_me',
        inApp: NOTICE_IN_APP,
    },
    {
        id: 'notice_ops_duty',
        group: 'notice',
        name: 'Operations and duty',
        desc: 'A duty watch that needs cover',
        icon: 'fa-clock',
        configKey: 'noticeOpsDutyChannelId',
        spine: null,
        category: 'ops_duty',
        inApp: NOTICE_IN_APP,
    },
    {
        id: 'notice_org_business',
        group: 'notice',
        name: 'Org business',
        desc: 'Government notices to the org and alliance news',
        icon: 'fa-landmark',
        configKey: 'noticeOrgBusinessChannelId',
        spine: null,
        category: 'org_business',
        inApp: NOTICE_IN_APP,
    },
    {
        id: 'notice_trade',
        group: 'notice',
        name: 'Trade',
        desc: 'Offers and confirmations on the org’s own listings',
        icon: 'fa-store',
        configKey: 'noticeTradeChannelId',
        spine: null,
        category: 'trade',
        inApp: NOTICE_IN_APP,
    },
];

/** The module group, in canvas order: the setup wizard's rows and the console's "Where things get posted". */
export const MODULE_ALERT_ROUTES: readonly AlertRoute[] = ALERT_ROUTES.filter((route) => route.group === 'module');

/** The notice group, in 29f's order: the console's "Notices by kind", and the channel each kind posts to. */
export const NOTICE_ROUTES: readonly AlertRoute[] = ALERT_ROUTES.filter((route) => route.group === 'notice');

const keysOf = (routes: readonly AlertRoute[]): readonly TenantWritableDiscordKey[] => routes
    .map((route) => route.configKey)
    .filter((key): key is TenantWritableDiscordKey => key !== null);

/**
 * The channel keys the setup wizard edits (the module group), in row order — exactly the keys
 * its save must carry (echoing the current value for an untouched one: `updateDiscordSettings`
 * reads `''` as "clear", never as "leave alone"). The two ping-role keys are NOT here;
 * they stay in Admin › Discord. The notice keys are not here either: the wizard never shows them.
 */
export const ALERT_ROUTE_CONFIG_KEYS: readonly TenantWritableDiscordKey[] = keysOf(MODULE_ALERT_ROUTES);

/** The notice group's channel keys (the console's "Notices by kind"), in row order. */
export const NOTICE_ROUTE_CONFIG_KEYS: readonly TenantWritableDiscordKey[] = keysOf(NOTICE_ROUTES);

/** The notice route for a kind of notice, or undefined for one with no channel (the emergency category). */
export function noticeRouteFor(category: string): AlertRoute | undefined {
    return NOTICE_ROUTES.find((route) => route.category === category);
}

/** The route that owns a `discordConfig` key, so Admin › Discord labels its fields from the one vocabulary. */
export function alertRouteForKey(key: TenantWritableDiscordKey): AlertRoute | undefined {
    return ALERT_ROUTES.find((route) => route.configKey === key);
}

export interface AlertDestination {
    /** The channel the kind posts to under the org-wide settings, or `null` when it will not post. */
    channelId: string | null;
    /** Set when `channelId` came from another route's key (`craft` → `request`). */
    inheritedFrom: AlertRouteId | null;
    /** `true` for a kind that has no Discord key at all (`appeal`): the row is not editable. */
    locked: boolean;
}

/** The same truthiness the egress sites apply: a blank or whitespace value is "unset". */
function readChannel(cfg: Partial<DiscordConfig>, key: TenantWritableDiscordKey): string | null {
    const value = cfg[key];
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

/**
 * Every kind shows its CURRENT destination, including an inherited fallback. Pure
 * over the client-safe `discordConfig` blob (the channel ids already ride `main` to
 * every authed member, so this widens nothing). Mirrors the server fallback order
 * verbatim — own key, then `fallbackKey`, then nothing.
 */
export function resolveDestination(route: AlertRoute, cfg: Partial<DiscordConfig>): AlertDestination {
    if (route.configKey === null) {
        return { channelId: null, inheritedFrom: null, locked: true };
    }
    const own = readChannel(cfg, route.configKey);
    if (own) return { channelId: own, inheritedFrom: null, locked: false };
    if (route.fallbackKey) {
        const inherited = readChannel(cfg, route.fallbackKey);
        if (inherited) {
            const owner = alertRouteForKey(route.fallbackKey);
            return { channelId: inherited, inheritedFrom: owner ? owner.id : null, locked: false };
        }
    }
    return { channelId: null, inheritedFrom: null, locked: false };
}
