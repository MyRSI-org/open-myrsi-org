/**
 * Foundation 01 — the notification spine's vocabulary.
 *
 * A task is not a message. A notice carries a KIND (does somebody owe work?), a CATEGORY
 * (what it means to the member), and — for an action — a SUBJECT (`source` + `source_id`)
 * so that when anybody does the work, every inbox that was told resolves at once.
 *
 * Plain module, no React and no supabase, so it compiles under both tsconfigs: the server's
 * `notify()` / `resolveNotifications()` (lib/db/notifications.ts) validate against it, the push
 * wrappers (lib/push.ts) map onto it, and the bell (hooks/useActionRequired.ts) folds rows with it.
 * Adding a word means a migration, and there is deliberately no third kind.
 */

/** Could a DIFFERENT person make this notice obsolete by doing something? Then `action`. */
export const NOTIFICATION_KINDS = ['fyi', 'action'] as const;
export type NotificationKind = typeof NOTIFICATION_KINDS[number];

/**
 * 29f — six categories a member recognises, defined by what a notice MEANS to them, never by
 * which module emitted it. Preferences (v16.x) hang off these; the emergency floor is the one
 * that cannot be muted.
 */
export const NOTIFICATION_CATEGORIES = ['emergency', 'work', 'about_me', 'ops_duty', 'org_business', 'trade'] as const;
export type NotificationCategory = typeof NOTIFICATION_CATEGORIES[number];

/** The member-facing label for each category, verbatim from 29f. */
export const NOTIFICATION_CATEGORY_LABELS: Readonly<Record<NotificationCategory, string>> = {
    emergency: 'Emergency messages',
    work: 'Work waiting on me',
    about_me: 'About me',
    ops_duty: 'Operations and duty',
    org_business: 'Org business',
    trade: 'Trade',
};

/** The three broadcast senders that ride the same spine. NULL = a module notice. */
export const NOTIFICATION_VOICES = ['org', 'platform', 'build'] as const;
export type NotificationVoice = typeof NOTIFICATION_VOICES[number];

export const isNotificationKind = (v: unknown): v is NotificationKind =>
    typeof v === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(v);
export const isNotificationCategory = (v: unknown): v is NotificationCategory =>
    typeof v === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(v);
export const isNotificationVoice = (v: unknown): v is NotificationVoice =>
    typeof v === 'string' && (NOTIFICATION_VOICES as readonly string[]).includes(v);

/**
 * 180 days, and an open action survives the sweep. The sweep's predicate is "fyi OR resolved" —
 * NOT "read or resolved": an UNREAD fyi older than 180 days goes too. Only owed work is worth
 * keeping past that, and only until somebody does it.
 */
export const NOTIFICATION_RETENTION_DAYS = 180;

/** Same source, same category, within an hour → one row at read time. */
export const NOTIFICATION_GROUP_WINDOW_MS = 60 * 60 * 1000;

/**
 * Who resolved an action: a member, or the system with a reason — "withdrawn", "expired",
 * "cancelled". Stored as one text column: `user:<id>` / `system:<reason>`.
 */
export type ResolvedBy =
    | { by: 'user'; userId: number }
    | { by: 'system'; reason: string };

/** Reasons are a short lower-case word so the column stays greppable and the UI can print it. */
const SYSTEM_REASON_RE = /^[a-z][a-z0-9_-]{0,39}$/;

export function formatResolvedBy(r: ResolvedBy): string {
    if (r.by === 'user') {
        if (!Number.isInteger(r.userId) || r.userId <= 0) throw new Error('formatResolvedBy: a user resolver needs a positive user id');
        return `user:${r.userId}`;
    }
    if (!SYSTEM_REASON_RE.test(r.reason)) throw new Error('formatResolvedBy: a system reason is one short lower-case word');
    return `system:${r.reason}`;
}

/** The inverse. Anything that is not one of the two shapes is null — never a guess. */
export function parseResolvedBy(s: string | null | undefined): ResolvedBy | null {
    if (typeof s !== 'string') return null;
    const user = /^user:(\d{1,12})$/.exec(s);
    if (user) {
        const userId = Number(user[1]);
        return userId > 0 ? { by: 'user', userId } : null;
    }
    const system = /^system:([a-z][a-z0-9_-]{0,39})$/.exec(s);
    return system ? { by: 'system', reason: system[1] } : null;
}

/**
 * The words a resolved row prints for a system resolver ("cleared it" is the OwedRow default
 * for a person). Unknown reasons print as themselves — the column already constrains the shape.
 */
export const SYSTEM_RESOLUTION_WORDS: Readonly<Record<string, string>> = {
    withdrawn: 'was withdrawn',
    expired: 'expired',
    cancelled: 'was cancelled',
    completed: 'was completed',
    closed: 'was closed',
};

/**
 * Every row links to the thing it is about. A link is either a DashboardApp view key
 * (`finances`, `academy`) or a 1c address (`?view=request-detail&request=<uuid>`). The shape
 * is checked here so a link written by a module can never carry a foreign origin, a path, or a
 * script: the bell opens it through `setActiveView` / the gated by-id fetcher, nothing else.
 */
const VIEW_KEY_RE = /^[a-z][a-z0-9-]{0,40}$/;
const ADDRESS_RE = /^\?(?:[a-z][a-z0-9_-]{0,40}=[A-Za-z0-9-]{1,64})(?:&[a-z][a-z0-9_-]{0,40}=[A-Za-z0-9-]{1,64}){0,3}$/;

export function isNotificationLink(link: unknown): link is string {
    return typeof link === 'string' && (VIEW_KEY_RE.test(link) || ADDRESS_RE.test(link));
}

/** A Discord voice channel's own address (two snowflakes), the only outside address a notice carries. */
export const DISCORD_JOIN_HREF_RE = /^https:\/\/discord\.com\/channels\/[0-9]{17,20}\/[0-9]{17,20}$/;

/**
 * An invite onto a net that lives in Discord is joined there, not in the dock (which draws no Discord invite), so its bell row
 * carries the channel's address in `metadata.discordJoinHref` and opening the row opens that channel. Anything but that exact
 * shape is no address (the row then opens its link as any other).
 */
export function discordJoinHrefOf(metadata: unknown): string | null {
    const href = metadata !== null && typeof metadata === 'object' ? (metadata as { discordJoinHref?: unknown }).discordJoinHref : undefined;
    return typeof href === 'string' && DISCORD_JOIN_HREF_RE.test(href) ? href : null;
}

/**
 * Source words are module nouns (`finance`, `qm`, `academy`, …), never free text. A subject id
 * is TEXT: uuids, bigints and composite keys across modules all fit, and the pair is only ever
 * compared, never joined.
 */
const SOURCE_RE = /^[a-z][a-z0-9_]{0,39}$/;
const SOURCE_ID_RE = /^[A-Za-z0-9:_.-]{1,128}$/;
export const isNotificationSource = (v: unknown): v is string => typeof v === 'string' && SOURCE_RE.test(v);
export const isNotificationSourceId = (v: unknown): v is string => typeof v === 'string' && SOURCE_ID_RE.test(v);

/** The minimum a row needs for the read-time rules below. */
export interface SpineRowLike {
    id: number;
    kind: NotificationKind;
    category: NotificationCategory;
    source: string | null;
    sourceId: string | null;
    resolvedAt: string | null;
    createdAt: string;
}

/** Only an OPEN action ages, counts toward the badge, and refuses deletion. */
export const isOpenAction = (row: Pick<SpineRowLike, 'kind' | 'resolvedAt'>): boolean =>
    row.kind === 'action' && row.resolvedAt === null;

/**
 * What the bell's Clear read takes, the server's own predicate (lib/db/notifications.ts clearReadNotifications); a notice
 * (fyi) the member has read. An action row, owed or done, is never one.
 */
export const isClearableRead = (row: { kind: NotificationKind; readAt: string | null }): boolean =>
    row.kind === 'fyi' && row.readAt !== null;

/**
 * Clear read hides, it does not delete: a cleared notice is stamped resolved `system:cleared` (a notice is otherwise never
 * resolved) and stays until the retention sweep, because several "already told" checks read these rows (an order, a
 * deputy, a supply bell, a fleet ask), and a cleared notice must not tell the member again.
 */
export const CLEARED_REASON = 'cleared';

/**
 * The review notice's title by what waits (lib/db/intelNotices.ts noticeReportFiled), so the bell's fold names reports and
 * encounters apart (components/layout/bellIntelFold.ts). Words, never an id; the same notice type for both.
 */
export const INTEL_REVIEW_TITLES = { report: 'A report is waiting for review', encounter: 'An encounter is waiting for review' } as const;

/** PostgREST `or()` over the notifications table: what the member's inbox shows, every row but a cleared notice. */
export const INBOX_SHOWN_FILTER = 'kind.eq.action,resolved_at.is.null';

/** A group as the centre renders it: the newest row leads, the rest are folded under it. */
export interface HappenedGroup<T extends SpineRowLike> {
    head: T;
    /** Every row in the group, newest first, `head` included. */
    rows: T[];
    /** `rows.length` — shown by OwedRow only above 1. */
    count: number;
}

/**
 * Grouping is a READ-time property of the system. Rows exist individually; the centre folds
 * them. Same source, same category, created within an hour of the group's newest row → one line.
 * Never grouped: an action (open or resolved — a resolved row names who acted and that name must
 * stay legible), a row with no source (a legacy row, or a personal fyi that named no subject),
 * and rows across different sources or categories.
 *
 * Input order is not assumed; output is newest-first by `createdAt`, groups placed at their
 * head's position. An unparseable `createdAt` sorts last and never joins a group.
 */
export function groupHappened<T extends SpineRowLike>(rows: readonly T[]): HappenedGroup<T>[] {
    const stamp = (r: T): number => {
        const t = new Date(r.createdAt).getTime();
        return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
    };
    const sorted = [...rows].sort((a, b) => stamp(b) - stamp(a));
    const out: HappenedGroup<T>[] = [];
    const open = new Map<string, HappenedGroup<T>>();
    for (const row of sorted) {
        const groupable = row.kind === 'fyi' && row.source !== null && Number.isFinite(stamp(row));
        if (!groupable) {
            out.push({ head: row, rows: [row], count: 1 });
            continue;
        }
        const key = `${row.source}\u0000${row.category}`;
        const existing = open.get(key);
        if (existing && stamp(existing.head) - stamp(row) <= NOTIFICATION_GROUP_WINDOW_MS) {
            existing.rows.push(row);
            existing.count = existing.rows.length;
            continue;
        }
        const group: HappenedGroup<T> = { head: row, rows: [row], count: 1 };
        open.set(key, group);
        out.push(group);
    }
    return out;
}

/** The permanent line under the centre. One sentence, no module may reword it. */
export const NOTIFICATION_POINTER_LINE =
    'Notifications are kept for 180 days. Ledger entries, case files, contracts and service records are permanent and live in their own modules.';

/** The server's refusal, verbatim, so the UI and the API say the same thing. */
export const OPEN_ACTION_DELETE_REFUSAL = 'This is still owed work. It clears when somebody does it.';

/**
 * What a push call site adds to its payload so the wrapper in lib/push.ts can write an honest row
 * (the old helpers become thin wrappers over `notify()`). Stripped before anything reaches the
 * wire — a device never sees it. Every field is optional so an untouched site still becomes
 * durable; a site that carries none is logged by the wrapper as a regression.
 */
export interface PushNotice {
    kind?: NotificationKind;
    category?: NotificationCategory;
    source?: string;
    sourceId?: string;
    link?: string | null;
    voice?: NotificationVoice;
    metadata?: Record<string, unknown>;
    excludeUserIds?: number[];
    /** Also post the title and link in the org's channel for the kind (lib/db/notifications.ts NotifyInput.room). */
    room?: NoticeRoom;
}

/**
 * A notice that also posts in the org's channel for its kind declares the permission its recipient list was drawn from.
 * Every other name, a catalogue permission or not, is refused by notify() before a row is written.
 */
export const ROOM_GROUPS = Object.freeze([
    'finance:approve',
    'warehouse:manage',
    'alliance:sign',
    'request:dispatch',
    'gov:participate',
    'gov:view',
    'marketplace:sell_as_org',
    // A member report owed to the org's triage holders (lib/db/support/notices.ts).
    'support:triage',
] as const);
export type RoomGroup = typeof ROOM_GROUPS[number];

export const isRoomGroup = (v: unknown): v is RoomGroup => typeof v === 'string' && (ROOM_GROUPS as readonly string[]).includes(v);

/** The kinds' channels a declared post may name (never the emergency category: the emergency message has its own). */
export const ROOM_CATEGORIES = Object.freeze(['work', 'about_me', 'ops_duty', 'org_business', 'trade'] as const);
export type RoomCategory = typeof ROOM_CATEGORIES[number];
export const isRoomCategory = (v: unknown): v is RoomCategory => typeof v === 'string' && (ROOM_CATEGORIES as readonly string[]).includes(v);

/**
 * What a declaring caller passes: the permission its recipient list was drawn from, and the kind's channel when it is not
 * the notice's own category (Government's owed votes stay Work on the bell and post in Org business).
 */
export interface NoticeRoom { group: string; category?: RoomCategory }
