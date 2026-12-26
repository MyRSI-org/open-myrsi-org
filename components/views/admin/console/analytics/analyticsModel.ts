/**
 * Analytics' words and numbers, as pure functions of `admin_analytics` — the page draws them, the tests pin
 * them.
 *
 * A figure that depends on what the viewer can see says so: requests under the board's own scope ("that
 * you can see" for a viewer who only sees their own), operations "that you can see" for a viewer without
 * operations:manage. A block the server could not read is said, never drawn as zero.
 */
import type { AdminAnalytics, AnalyticsRange, ConsoleBlock, RequestOutcomes } from '../../../../../types';
import { grouped } from '../shell/consoleNav';
import { PEOPLE_OPS_NAV } from '../../../../../lib/moduleNav';
import type { ViewGateContext } from '../../../../../lib/navManifest';

export const RANGES: readonly AnalyticsRange[] = ['7d', '30d', '6m'];
export const RANGE_LABEL: Readonly<Record<AnalyticsRange, string>> = { '7d': '7 days', '30d': '30 days', '6m': '6 months' };
export const RANGE_SINCE: Readonly<Record<AnalyticsRange, string>> = { '7d': 'in the last 7 days', '30d': 'in the last 30 days', '6m': 'in the last 6 months' };
export const ACTIVITY_TITLE: Readonly<Record<AnalyticsRange, string>> = { '7d': 'Seven-day activity', '30d': '30-day activity', '6m': 'Six-month activity' };

/**
 * The five outcomes, in the order they stack and the legend reads. They are STATES, so they wear the status hues
 * and every one is named in the legend. Aborted sits between Active and Cancelled so no two neighbouring segments
 * fall under the normal-vision floor (the dataviz validator: info beside the neutral grey was ΔE 10, under 15;
 * this order's worst neighbour is 19).
 */
export type OutcomeKey = keyof RequestOutcomes;

/** The marks' fills: the status hues for outcomes, the org accent for a single series. */
export type MarkTone = 'ok' | 'info' | 'warn' | 'neutral' | 'risk' | 'accent';
export const MARK_BG: Readonly<Record<MarkTone, string>> = {
    ok: 'bg-ok', info: 'bg-info', warn: 'bg-warn', neutral: 'bg-mute', risk: 'bg-risk', accent: 'bg-accent',
};
export const OUTCOMES: ReadonlyArray<{ key: OutcomeKey; label: string; tone: 'ok' | 'info' | 'warn' | 'neutral' | 'risk' }> = [
    { key: 'success', label: 'Success', tone: 'ok' },
    { key: 'active', label: 'Active', tone: 'info' },
    { key: 'aborted', label: 'Aborted', tone: 'warn' },
    { key: 'cancelled', label: 'Cancelled', tone: 'neutral' },
    { key: 'failedOrRefused', label: 'Failed or refused', tone: 'risk' },
];

export const outcomeTotal = (o: RequestOutcomes): number => o.success + o.active + o.cancelled + o.aborted + o.failedOrRefused;

/**
 * A clean top for a count axis, close above the largest value so the columns use the height (1o: a week topping out
 * at 11 reads 0 / 6 / 12, not 0 / 10 / 20). An even top, so the middle gridline is a whole number; never below 4.
 */
export function niceMax(max: number): number {
    if (!Number.isFinite(max) || max <= 4) return 4;
    const pow = 10 ** Math.floor(Math.log10(max));
    for (const step of [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10]) {
        // Rounded, never ceiled: 1.6 × 100 is 160.00000000000003 in floating point. Even, so the half line is whole.
        const top = Math.round(step * pow);
        if (top >= max && top % 2 === 0) return top;
    }
    return Math.ceil(10 * pow);
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** A bucket key (UTC `YYYY-MM-DD` or `YYYY-MM`) as its axis label: Mon / 14 / Oct. */
export function bucketLabel(key: string, range: AnalyticsRange): string {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (day) {
        const d = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
        return range === '7d' ? WEEKDAY[d.getUTCDay()] : String(d.getUTCDate());
    }
    const month = /^(\d{4})-(\d{2})$/.exec(key);
    if (month) return MONTH[Number(month[2]) - 1] ?? key;
    return key;
}

/** A bucket key in words for its tooltip and table row: "Mon 14 Oct" / "October 2026". */
export function bucketWords(key: string): string {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (day) {
        const d = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
        return `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
    }
    const month = /^(\d{4})-(\d{2})$/.exec(key);
    if (month) return `${MONTH[Number(month[2]) - 1] ?? month[2]} ${month[1]}`;
    return key;
}

export interface Tile {
    key: string;
    label: string;
    value: string;
    sub: string;
    /** The figure covers the whole org because the viewer holds the permission that makes it so (1o's info tile). */
    wholeOrg?: boolean;
}

/** SUCCESS RATE: success over filed, under the board's scope; "—" with words when nothing was filed. */
export function successTile(r: Extract<AdminAnalytics['requests'], { state: 'ok' }>['data'], range: AnalyticsRange): Tile {
    const filed = r.filed;
    const label = 'Success rate';
    if (filed === 0) return { key: 'success', label, value: '·', sub: `No requests ${RANGE_SINCE[range]}` };
    const pct = Math.round((r.outcomes.success / filed) * 100);
    const of = r.scope === 'org' ? `of ${grouped(filed)} ${filed === 1 ? 'request' : 'requests'}` : `of ${grouped(filed)} ${filed === 1 ? 'request' : 'requests'} you can see`;
    return { key: 'success', label, value: `${pct}%`, sub: of };
}

export function operationsTile(o: Extract<NonNullable<AdminAnalytics['operations']>, { state: 'ok' }>['data']): Tile {
    const soon = o.startingSoon === 0 ? 'None starting in the next 24 hours' : `${grouped(o.startingSoon)} starting in the next 24 hours`;
    return {
        key: 'operations',
        label: 'Active operations',
        value: grouped(o.active),
        sub: o.scope === 'org' ? soon : `${soon}, of those you can see`,
    };
}

export function clientsTile(c: Extract<NonNullable<AdminAnalytics['clients']>, { state: 'ok' }>['data'], range: AnalyticsRange): Tile {
    return {
        key: 'clients',
        label: 'Registered clients',
        value: grouped(c.registered),
        sub: c.joinedInRange === 0 ? `None new ${RANGE_SINCE[range]}` : `+${grouped(c.joinedInRange)} ${RANGE_SINCE[range]}`,
    };
}

/**
 * Whether the viewer may open People Ops > Recruitment's board: the page's own gate (lib/moduleNav.ts), so a viewer who
 * cannot open it gets the tile plain. The List is a view of that page, not an address of its own: the link opens the page.
 */
export const recruitmentOpenFor = (ctx: ViewGateContext): boolean =>
    PEOPLE_OPS_NAV.sections.find((s) => s.key === 'recruitment')?.pages.find((p) => p.key === 'board')?.gate(ctx) === true;

export const applicationsTile = (a: { open: number }): Tile => ({
    key: 'applications',
    label: 'Pending applications',
    value: grouped(a.open),
    sub: 'Across the whole org',
    wholeOrg: true,
});

/**
 * The service types nobody asked for, as 1o's foot line. The server counts them from the same requests as the rest
 * of the block, so for a viewer who sees only their own (`yours`) it is a fact about THOSE requests, never the org's
 * "never been requested".
 */
export function notRequestedLine(types: readonly string[], scope: 'org' | 'yours' = 'org'): string | null {
    if (types.length === 0) return null;
    if (scope === 'yours') {
        return types.length === 1
            ? 'One service type appears in none of the requests you can see.'
            : `${grouped(types.length)} service types appear in none of the requests you can see.`;
    }
    if (types.length === 1) return 'One service type has never been requested in this range.';
    return `${grouped(types.length)} service types have never been requested in this range.`;
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isOutcomes = (v: unknown): v is RequestOutcomes => {
    if (!v || typeof v !== 'object') return false;
    const o = v as Record<string, unknown>;
    return isCount(o.success) && isCount(o.active) && isCount(o.cancelled) && isCount(o.aborted) && isCount(o.failedOrRefused);
};
const isBlock = (b: unknown, data: (d: unknown) => boolean): boolean => {
    if (!b || typeof b !== 'object') return false;
    const s = (b as { state?: unknown }).state;
    if (s === 'unavailable') return true;
    return s === 'ok' && data((b as { data?: unknown }).data);
};

/** `admin_analytics` in its shape, or null (the page says it could not load). */
export function landAnalytics(raw: unknown): AdminAnalytics | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (r.range !== '7d' && r.range !== '30d' && r.range !== '6m') return null;
    const requestsOk = isBlock(r.requests, (d) => {
        const x = d as Record<string, unknown> | null;
        return !!x && (x.scope === 'org' || x.scope === 'yours') && isCount(x.filed) && isOutcomes(x.outcomes)
            && Array.isArray(x.activity) && x.activity.every((a) => !!a && typeof (a as { bucket?: unknown }).bucket === 'string' && isOutcomes((a as { outcomes?: unknown }).outcomes))
            && Array.isArray(x.byType) && x.byType.every((t) => !!t && typeof (t as { type?: unknown }).type === 'string' && isCount((t as { count?: unknown }).count))
            && Array.isArray(x.typesNotRequested) && x.typesNotRequested.every((t) => typeof t === 'string');
    });
    if (!requestsOk) return null;
    if (!isBlock(r.memberJoins, (d) => Array.isArray(d) && d.every((m) => !!m && typeof (m as { month?: unknown }).month === 'string' && isCount((m as { joined?: unknown }).joined)))) return null;
    if (r.operations !== undefined && !isBlock(r.operations, (d) => !!d && isCount((d as { active?: unknown }).active) && isCount((d as { startingSoon?: unknown }).startingSoon))) return null;
    if (r.clients !== undefined && !isBlock(r.clients, (d) => !!d && isCount((d as { registered?: unknown }).registered) && isCount((d as { joinedInRange?: unknown }).joinedInRange))) return null;
    if (r.applications !== undefined && !isBlock(r.applications, (d) => !!d && isCount((d as { open?: unknown }).open))) return null;
    return raw as AdminAnalytics;
}

/** A block's data, or null when it is unavailable. */
export const ok = <T,>(b: ConsoleBlock<T>): T | null => (b.state === 'ok' ? b.data : null);
