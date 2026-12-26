import type { OwedItem } from '../../../hooks/useActionRequired';
import { NOTIFICATION_CATEGORY_LABELS, type NotificationCategory } from '../../../lib/notificationSpine';

/**
 * Needs you at scale: the page's grouping of the ONE feed the bell and Home already read (`useActionRequired`), and nothing
 * more. The page grows with kinds, not items.
 *
 *   Owed work   above the notices, one group per kind, the groups holding the most pressing work first (a critical row, then
 *               an urgent one, then the oldest wait); in a group the most urgent first: critical, then urgent (Emergency
 *               messages, Operations and duty), then the rest, each part oldest first
 *   Notices     one group per kind, the groups holding something unread first, then the newest; in a group unread first,
 *               then the feed's order (newest first)
 *   Done        the resolved rows the inbox page holds, naming who acted; the latest only
 *
 * A row's KIND is the module its subject lives in (the spine row's `source`, a computed row's type), named as the reader knows
 * the module; a source no kind names falls back to its category's label (29f), never a guess.
 *
 * Filters: the bell's tabs (All, Needs you, Unread), a search over the titles held, and over owed work a kind and an age.
 */
export type NeedsFilter = 'all' | 'needs' | 'unread';

/** How long owed work has waited at least: any, a day, three days, a week. */
export type NeedsAge = 'any' | 'day' | 'three' | 'week';

const DAY_MS = 24 * 60 * 60 * 1000;

export const AGE_FLOOR_MS: Readonly<Record<Exclude<NeedsAge, 'any'>, number>> = { day: DAY_MS, three: 3 * DAY_MS, week: 7 * DAY_MS };

export const AGE_LABELS: Readonly<Record<Exclude<NeedsAge, 'any'>, string>> = {
    day: 'Over a day',
    three: 'Over 3 days',
    week: 'Over a week',
};

export type NeedsSection = 'owed' | 'notices';

export interface NeedsGroup {
    /** `owed:<kind>`, `notice:<kind>` or `done`: unique on the page. */
    key: string;
    kind: string;
    label: string;
    section: NeedsSection;
    /** Done recently is the latest only and names who acted. */
    done?: true;
    /** The group's rows in its order, after the filters. */
    items: OwedItem[];
    /** What the group holds: owed rows, or notices (a fold counts every notice in it, never its head alone). */
    count: number;
    /** Of those, the unread (a fold's unread rows, its head's included). */
    unread: number;
}

export interface NeedsKind {
    key: string;
    label: string;
    /** Owed rows of the kind held, before the kind and age filters. */
    held: number;
}

export interface NeedsGrouping {
    owed: NeedsGroup[];
    notices: NeedsGroup[];
    /** The kinds of owed work held, for the Kind filter, in the owed groups' order. */
    owedKinds: NeedsKind[];
    /** Rows the filters leave, across every group drawn. */
    shown: number;
    /** Rows before the filters narrow them (the owed rows alone under Needs you). */
    total: number;
}

export interface NeedsOptions {
    filter: NeedsFilter;
    search: string;
    /** An owed kind's key, or null for any. Narrows owed work only. */
    kind?: string | null;
    age?: NeedsAge;
    /** The page's one clock, for the age filter. */
    now?: number;
}

/** The categories whose owed work is urgent by its kind. */
const URGENT_CATEGORIES: ReadonlySet<NotificationCategory> = new Set<NotificationCategory>(['emergency', 'ops_duty']);

export const isUrgent = (item: OwedItem): boolean =>
    item.critical === true || (item.category !== undefined && URGENT_CATEGORIES.has(item.category));

/**
 * Most pressing first: the critical rows (a Critical request the member is crewed on, People Ops with something overdue), then
 * the rest of the urgent rows (`isUrgent`), then the rest, each part in the order it arrived. Home's capped Needs you takes
 * its tiles from the head of this, and the page's groups order their rows the same way (each part oldest first there).
 */
export const urgentFirst = (items: readonly OwedItem[]): OwedItem[] => [
    ...items.filter((i) => i.critical === true),
    ...items.filter((i) => i.critical !== true && isUrgent(i)),
    ...items.filter((i) => !isUrgent(i)),
];

/**
 * Nobody else can clear it: no other holder is named (`others` 0, or absent: a computed row, the member's own). Holders not
 * counted (`others` null) are not known to be nobody, so never yours alone.
 */
export const isYoursAlone = (item: OwedItem): boolean => item.others !== null && (item.others ?? 0) === 0;

const stamp = (iso: string): number => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};

/** Oldest first, stable; an unparseable stamp last. */
export const oldestFirst = (items: readonly OwedItem[]): OwedItem[] => [...items].sort((a, b) => stamp(a.at) - stamp(b.at));

const newestStamp = (iso: string): number => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
};

/** Newest first, stable; an unparseable stamp last. The bell's three newest notices are the head of this. */
export const newestFirst = (items: readonly OwedItem[]): OwedItem[] => [...items].sort((a, b) => newestStamp(b.at) - newestStamp(a.at));

/** The notices a row stands for: a fold every row in it, a computed row one. */
export const noticesIn = (item: OwedItem): number => Math.max(1, item.notificationIds.length);

/** Of those, the unread: a fold's unread rows (its head's included), a single row one or none. */
export const unreadIn = (item: OwedItem): number => item.groupedUnread ?? (item.unread ? 1 : 0);

/** A group's owed rows, most urgent first: critical, urgent, the rest, each part oldest first. */
export const mostUrgentFirst = (items: readonly OwedItem[]): OwedItem[] => urgentFirst(oldestFirst(items));

/** Unread first, each part in the order it arrived. */
const unreadFirst = (items: readonly OwedItem[]): OwedItem[] => [...items.filter((i) => i.unread), ...items.filter((i) => !i.unread)];

/**
 * The kinds, by the module noun a source starts with (`hr_case` is People Ops). A source matches a noun when it is the noun or
 * starts with it and an underscore.
 */
const KINDS: readonly (readonly [key: string, label: string, nouns: readonly string[]])[] = [
    ['requests', 'Service requests', ['request']],
    ['operations', 'Operations', ['operation']],
    ['duty', 'Duty', ['duty']],
    ['events', 'Events', ['event']],
    ['people', 'People Ops', ['hr', 'personnel', 'member_suspension']],
    ['access', 'Access asks', ['access_ask']],
    ['government', 'Government', ['government', 'gov', 'election', 'judgment', 'nomination']],
    ['academy', 'Academy', ['academy']],
    ['wiki', 'Wiki', ['wiki']],
    ['finances', 'Finances', ['finance']],
    ['logistics', 'Logistics', ['qm', 'warehouse', 'logistics', 'blueprint', 'patch_day_offer']],
    ['fleet', 'Fleet', ['fleet']],
    ['marketplace', 'Marketplace', ['marketplace']],
    ['alliances', 'Alliances', ['alliance', 'diplomacy']],
    ['intel', 'Intelligence', ['intel']],
    ['comms', 'Comms', ['comms', 'radio']],
    ['reports', 'Reports', ['support']],
];

/** Each kind's glyph in the page's section index (ModuleHeader `sections`); a category's or Other's, the bell. */
const KIND_ICONS: Readonly<Record<string, string>> = {
    requests: 'fa-life-ring', operations: 'fa-crosshairs', duty: 'fa-clock', events: 'fa-calendar-days', people: 'fa-users',
    access: 'fa-key', government: 'fa-landmark', academy: 'fa-graduation-cap', wiki: 'fa-book', finances: 'fa-coins',
    logistics: 'fa-boxes-stacked', fleet: 'fa-shuttle-space', marketplace: 'fa-store', alliances: 'fa-handshake',
    intel: 'fa-eye', comms: 'fa-tower-broadcast', reports: 'fa-flag', done: 'fa-check',
};

export const iconOfKind = (kind: string): string => KIND_ICONS[kind] ?? 'fa-bell';

const matchesNoun = (source: string, noun: string): boolean => source === noun || source.startsWith(`${noun}_`);

/** A row's kind: its module's, or its category's when no kind names its source, or Other. */
export function kindOf(item: Pick<OwedItem, 'source' | 'category'>): { key: string; label: string } {
    const source = item.source;
    if (typeof source === 'string' && source !== '') {
        for (const [key, label, nouns] of KINDS) {
            if (nouns.some((n) => matchesNoun(source, n))) return { key, label };
        }
    }
    if (item.category !== undefined) return { key: `category-${item.category}`, label: NOTIFICATION_CATEGORY_LABELS[item.category] };
    return { key: 'other', label: 'Other' };
}

const matches = (item: OwedItem, term: string): boolean => term === '' || item.title.toLocaleLowerCase('en-GB').includes(term);

/** Bucket the rows by kind, in first-seen order. */
function byKind(items: readonly OwedItem[]): Map<string, { label: string; items: OwedItem[] }> {
    const out = new Map<string, { label: string; items: OwedItem[] }>();
    for (const item of items) {
        const k = kindOf(item);
        const bucket = out.get(k.key);
        if (bucket) bucket.items.push(item);
        else out.set(k.key, { label: k.label, items: [item] });
    }
    return out;
}

/** An owed group's place: a critical row first, then an urgent row, then the oldest wait (its rows already most urgent first). */
const owedRank = (items: readonly OwedItem[]): [number, number] => {
    const head = items[0];
    const tier = head === undefined ? 3 : head.critical === true ? 0 : isUrgent(head) ? 1 : 2;
    let oldest = Number.POSITIVE_INFINITY;
    for (const i of items) oldest = Math.min(oldest, stamp(i.at));
    return [tier, oldest];
};

const newestOf = (items: readonly OwedItem[]): number => {
    let newest = Number.NEGATIVE_INFINITY;
    for (const i of items) {
        const t = Date.parse(i.at);
        if (!Number.isNaN(t)) newest = Math.max(newest, t);
    }
    return newest;
};

const noticeCounts = (items: readonly OwedItem[]): { count: number; unread: number } => ({
    count: items.reduce((n, i) => n + noticesIn(i), 0),
    unread: items.reduce((n, i) => n + unreadIn(i), 0),
});

/** The page's groups for the feed as it stands, narrowed by the filters. Empty groups are not returned. */
export function needsYouGroups(needsYou: readonly OwedItem[], happened: readonly OwedItem[], opts: NeedsOptions): NeedsGrouping {
    const { filter } = opts;
    const term = opts.search.trim().toLocaleLowerCase('en-GB');
    const age = opts.age ?? 'any';
    const now = opts.now ?? Date.now();
    const keep = (item: OwedItem): boolean => (filter !== 'unread' || item.unread) && matches(item, term);
    const keepOwed = (item: OwedItem, kind: string): boolean => {
        if (!keep(item)) return false;
        if (opts.kind && kind !== opts.kind) return false;
        if (age === 'any') return true;
        const t = Date.parse(item.at);
        return !Number.isNaN(t) && now - t >= AGE_FLOOR_MS[age];
    };

    // Owed work, by kind, ranked.
    const owedAll = [...byKind(needsYou)].map(([key, b]) => ({ key, label: b.label, items: mostUrgentFirst(b.items) }));
    owedAll.sort((a, b) => {
        const [ta, oa] = owedRank(a.items);
        const [tb, ob] = owedRank(b.items);
        return ta - tb || oa - ob;
    });
    const owedKinds: NeedsKind[] = owedAll.map((g) => ({ key: g.key, label: g.label, held: g.items.length }));
    const owed: NeedsGroup[] = owedAll
        .map((g): NeedsGroup => {
            const items = g.items.filter((i) => keepOwed(i, g.key));
            return { key: `owed:${g.key}`, kind: g.key, label: g.label, section: 'owed', items, count: items.length, unread: items.filter((i) => i.unread).length };
        })
        .filter((g) => g.items.length > 0);

    // Notices, by kind (the groups holding something unread first, then the newest), and Done recently last. A kind or an age
    // narrows to owed work: those filters are owed work's alone.
    const notices: NeedsGroup[] = [];
    let noticeTotal = 0;
    const owedOnly = filter === 'needs' || Boolean(opts.kind) || age !== 'any';
    if (!owedOnly) {
        const fyi = happened.filter((i) => i.kind === 'fyi');
        const done = happened.filter((i) => i.kind === 'resolved');
        noticeTotal = fyi.length + done.length;
        const kinds = [...byKind(fyi)].map(([key, b]) => ({ key, label: b.label, items: unreadFirst(b.items) }));
        kinds.sort((a, b) => Number(b.items.some((i) => i.unread)) - Number(a.items.some((i) => i.unread)) || newestOf(b.items) - newestOf(a.items));
        for (const k of kinds) {
            const items = k.items.filter(keep);
            if (items.length > 0) notices.push({ key: `notice:${k.key}`, kind: k.key, label: k.label, section: 'notices', items, ...noticeCounts(items) });
        }
        const doneKept = done.filter(keep);
        if (doneKept.length > 0) notices.push({ key: 'done', kind: 'done', label: 'Done recently', section: 'notices', done: true, items: doneKept, ...noticeCounts(doneKept) });
    }

    const total = needsYou.length + noticeTotal;
    const shown = [...owed, ...notices].reduce((n, g) => n + g.items.length, 0);
    return { owed, notices, owedKinds, shown, total };
}

/**
 * The inbox page's rows (api/query.ts, subset `notifications`: the newest 50 of any kind, the open actions merged ahead of it).
 * Fewer spine rows held than a page means the page ran out before it filled: every notice is held, so a notice group's count is
 * the whole. At a page or more the held notices may be the newest only, so no notice group draws a number.
 */
export const INBOX_PAGE_ROWS = 50;

export const noticesHeldWhole = (spineRowsHeld: number): boolean => spineRowsHeld < INBOX_PAGE_ROWS;

/** One day of the quiet strip: midnight UTC, how many owed rows held were raised on it, how many of them urgent. */
export interface RaisedDay {
    day: number;
    count: number;
    urgent: number;
}

/** Owed work by the UTC day it was raised, over the last seven days, today last. Older rows and unparseable stamps are not drawn. */
export function raisedByDay(items: readonly OwedItem[], now: number): RaisedDay[] {
    const today = Math.floor(now / DAY_MS) * DAY_MS;
    const days: RaisedDay[] = Array.from({ length: 7 }, (_, i) => ({ day: today - (6 - i) * DAY_MS, count: 0, urgent: 0 }));
    for (const item of items) {
        const t = Date.parse(item.at);
        if (Number.isNaN(t)) continue;
        const back = Math.floor((today - Math.floor(t / DAY_MS) * DAY_MS) / DAY_MS);
        if (back < 0 || back > 6) continue;
        days[6 - back].count += 1;
        if (isUrgent(item)) days[6 - back].urgent += 1;
    }
    return days;
}
