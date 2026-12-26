// Ask for access. The words and the lists, pure.
//
// HOLDER_NAMEABLE is an ALLOWLIST, never "everything but admin": a permission added next year cannot be enumerated until
// someone lists it here by hand. Never an admin, console or clearance name, never a retired one
// (tests/accessAskList.test.ts). An ask's key is a widget of the Home registry (components/views/home/widgetRegistry.ts, the
// same names and module, held by the same test) or `view:<view>` for a page whose nav gate asks only nameable names.

/** The permission names whose holders a member may read (permission_holders) and ask for. */
export const HOLDER_NAMEABLE: readonly string[] = Object.freeze([
    'operations:view',
    'request:triage',
    'request:dispatch',
    'request:manage_responders',
    'intel:view',
    'hr:view',
    'marketplace:view',
    'gov:view',
    'academy:view',
]);

export const isHolderNameable = (name: unknown): name is string =>
    typeof name === 'string' && HOLDER_NAMEABLE.includes(name);

/** The most names one permission_holders read may ask about. */
export const HOLDER_NAMES_MAX = 9;
/** The most holders the screens draw for a name; the read asks one more, so `more` is known. */
export const HOLDERS_SHOWN = 5;
export const HOLDERS_READ_CAP = HOLDERS_SHOWN + 1;

/** The module switch an ask rides (lib/modules.ts keys; `government` is Government's own switch). */
export type AskModule = 'operations' | 'intel' | 'hr' | 'marketplace' | 'academy' | 'government';

export interface AskTarget {
    /** The stored ask_key (045's shape: `^[a-z][a-z0-9_:.-]{0,79}$`). */
    key: string;
    /** The plain word the console and the member's own row print for it. */
    word: string;
    /** ANY of these opens it: the widget's or the view's own gate. Every one is on HOLDER_NAMEABLE. */
    names: readonly string[];
    /** The switch it rides; absent when it rides none. */
    module?: AskModule;
}

/** The seven held-able Home widgets, keyed by their HomeWidgetKey: the registry's permissions and switch, exactly. */
export const ASKABLE_WIDGETS: Readonly<Record<string, AskTarget>> = Object.freeze({
    operations: { key: 'operations', word: 'Operations', names: ['operations:view'], module: 'operations' },
    open_queue: { key: 'open_queue', word: 'Open queue', names: ['request:triage', 'request:dispatch', 'request:manage_responders'] },
    intel: { key: 'intel', word: 'Intel and cautions', names: ['intel:view'], module: 'intel' },
    recruitment: { key: 'recruitment', word: 'People Ops', names: ['hr:view'], module: 'hr' },
    marketplace: { key: 'marketplace', word: 'Marketplace', names: ['marketplace:view'], module: 'marketplace' },
    government: { key: 'government', word: 'Government', names: ['gov:view'], module: 'government' },
    my_courses: { key: 'my_courses', word: 'My courses', names: ['academy:view'], module: 'academy' },
});

/**
 * The pages a followed link may offer the ask for: a view whose nav gate (lib/navManifest.ts) asks only nameable
 * names, keyed `view:<view>`. Never an admin, console or clearance gate; not Finances (it opens for every member).
 */
export const ASKABLE_VIEWS: Readonly<Record<string, AskTarget>> = Object.freeze({
    operations: { key: 'view:operations', word: 'Operations', names: ['operations:view'], module: 'operations' },
    'people-ops': { key: 'view:people-ops', word: 'People Ops', names: ['hr:view'], module: 'hr' },
    academy: { key: 'view:academy', word: 'Academy', names: ['academy:view'], module: 'academy' },
    government: { key: 'view:government', word: 'Government', names: ['gov:view'], module: 'government' },
    marketplace: { key: 'view:marketplace', word: 'Marketplace', names: ['marketplace:view'], module: 'marketplace' },
});

/** The target an ask key names, or null for any key off both lists. */
export function askTargetOf(key: unknown): AskTarget | null {
    if (typeof key !== 'string' || key.length > 80) return null;
    if (key.startsWith('view:')) {
        const view = key.slice(5);
        return Object.prototype.hasOwnProperty.call(ASKABLE_VIEWS, view) ? ASKABLE_VIEWS[view] : null;
    }
    return Object.prototype.hasOwnProperty.call(ASKABLE_WIDGETS, key) ? ASKABLE_WIDGETS[key] : null;
}

/** Every askable key, both lists. */
export const ASK_KEYS: readonly string[] = Object.freeze([
    ...Object.values(ASKABLE_WIDGETS).map((t) => t.key),
    ...Object.values(ASKABLE_VIEWS).map((t) => t.key),
]);

/**
 * The access a target opens: its names, sorted. A widget and a page behind the same gate (People Ops and `view:people-ops`,
 * My courses and `view:academy`, and so on) are one access, so the cool-down, the one open ask and the row's state are per
 * access, never per key: asking through the other key never asks twice.
 */
export const accessOf = (target: AskTarget): string => [...target.names].sort().join(',');

/** Every askable key for the same access as `target`, its own key included. */
export function sameAccessKeys(target: AskTarget): string[] {
    const access = accessOf(target);
    return ASK_KEYS.filter((k) => {
        const t = askTargetOf(k);
        return t !== null && accessOf(t) === access;
    });
}

// ── The record ───────────────────────────────────────────────────────────────

export const ASK_STATUSES = ['open', 'granted', 'declined', 'withdrawn', 'closed'] as const;
export type AskStatus = typeof ASK_STATUSES[number];
export const isAskStatus = (v: unknown): v is AskStatus => typeof v === 'string' && (ASK_STATUSES as readonly string[]).includes(v);

/** 045's bounds on the reason and a decline's words. */
export const ASK_TEXT_MAX = 300;

/** Reading 5: how long after a decline, and after a withdrawal, the same ask is refused. */
export const ASK_COOLDOWN_DAYS: Readonly<Partial<Record<AskStatus, number>>> = Object.freeze({ declined: 7, withdrawn: 1 });

/** Reading 5 (and NOTIFICATION_RETENTION_DAYS): a closed ask, its reason and words, are kept this long. */
export const ASK_RETENTION_DAYS = 180;

/** When the member may ask again after this closed ask, or null when they may now (or it never cools). ISO. */
export function askAgainAt(status: AskStatus, closedAt: string | null, nowMs: number): string | null {
    const days = ASK_COOLDOWN_DAYS[status];
    if (!days || !closedAt) return null;
    const closed = Date.parse(closedAt);
    if (!Number.isFinite(closed)) return null;
    const at = closed + days * 86_400_000;
    return at > nowMs ? new Date(at).toISOString() : null;
}

/** A reason or a decline's words, trimmed: the text, or the words of its refusal. */
export function askTextOf(raw: unknown, missing: string): { text: string } | { problem: string } {
    if (typeof raw !== 'string') return { problem: missing };
    const text = raw.trim();
    if (text === '') return { problem: missing };
    if ([...text].length > ASK_TEXT_MAX) return { problem: ACCESS_ASK_WORDS.tooLong };
    return { text };
}

// ── The answers (api/query.ts) ───────────────────────────────────────────────

/** One name's holders: up to HOLDERS_SHOWN ids in the holder read's order and whether more exist, or not read. */
export type HolderAnswer = { state: 'ok'; ids: number[]; more: boolean } | { state: 'unavailable' };

/** `permission_holders`: per name asked, and one row per person named. */
export interface PermissionHoldersAnswer {
    holders: Record<string, HolderAnswer>;
    people: Array<{ id: number; name: string; avatarUrl: string | null }>;
}

/** `my_access_asks`: the session member's last asks, newest first. Never who decided, never who was told. */
export interface MyAccessAsk {
    id: string;
    key: string;
    status: AskStatus;
    /** Open: when it was asked; closed: when it closed. */
    at: string;
    /** A decline's words (the member's own record). */
    words?: string;
    /** After a decline or a withdrawal still cooling: when the member may ask again. */
    askAgainAt?: string;
}
export const MY_ASKS_MAX = 20;

/** `access_asks` (admin:config:roles): open asks, oldest first, a keyset page. */
export interface AccessAskRow {
    id: string;
    member: { id: number; name: string; avatarUrl: string | null } | null;
    memberId: number;
    key: string;
    reason: string;
    at: string;
}
export const ASK_QUEUE_PAGE = 50;

// ── Words ────────────────────────────────────────────────────────────────────

export const ACCESS_ASK_WORDS = Object.freeze({
    offList: 'That cannot be asked for here.',
    moduleOff: 'That module is switched off here.',
    alreadyHeld: 'You already have this.',
    unavailable: 'Could not check who can give this. Try again.',
    coolingDown: 'You asked for this recently. You can ask again later.',
    nobody: 'Nobody here can give this yet.',
    alreadyAsked: 'You already asked.',
    reasonMissing: 'Say why you need it.',
    wordsMissing: 'Say why it was declined.',
    tooLong: 'Keep it to 300 characters.',
    notFound: 'This ask was already closed.',
    ownAsk: 'You cannot decline your own ask.',
    nowHeld: 'They have it now, so the ask was closed.',
    failed: 'Could not save the ask. Try again.',
    namesOffList: 'Those names cannot be read.',
    namesTooMany: 'Ask about at most 9 names.',
});

/** The notices. No name, widget, reason or words in any. */
export const ACCESS_ASK_NOTICES = Object.freeze({
    owed: { type: 'access_ask', title: 'A member asked for access', body: 'Open it to see who and why.' },
    granted: { type: 'access_ask_granted', title: 'You have the access you asked for', body: 'Open your Home layout to see it.' },
    declined: { type: 'access_ask_declined', title: 'Your access request was declined', body: 'Open your Home layout to read why.' },
    closed: { type: 'access_ask_closed', title: 'Your access request was closed', body: 'Open your Home layout to see it.' },
});

/** The owed row's source (its subject the ask's uuid) and the two links. Undotted, so notify() keeps them. */
export const ACCESS_ASK_SOURCE = 'access_ask';
export const ACCESS_ASKS_PAGE_LINK = '?view=admin&page=people-asks';
export const MY_ASKS_LINK = '?view=dashboard&arrange=1';
/** The permission that gives: the People › Access asks page, its read and its decline. */
export const ASK_GIVER_PERMISSION = 'admin:config:roles';
