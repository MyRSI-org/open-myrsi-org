import type { BanNotice } from '../../types';

/**
 * The wall a banned member meets, its pure half. Every word is drawn from the facts `ban:my_notice` hands the banned member
 * about their OWN ban (lib/db/bans.ts getBanNotice: the reason, who decided and when, how long, the appeal's state and
 * dates, a declined appeal's shown reason) and the org's public name from the door. Nothing of the placer beyond their
 * name, of the case, or of any other member.
 *
 *   - A timed ban counts down in words; once its end date has passed the wall says so and offers to check again, because
 *     whether the ban has ended is the server's answer, never this screen's.
 * A platform ban is not this wall.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export const WALL_REACH = 'This is one organisation’s decision. Your MyRSI account is not affected anywhere else, and no other org is told about this.';
/** Said on the wall while an appeal is open. */
export const WALL_APPEAL_STANDS = 'The ban stands while your appeal is open. Nothing is paused, shortened or lifted until it is decided.';
/** Once the end date has passed: the wall never says the ban is over. */
export const WALL_END_PASSED = 'The end date has passed. Check again to find out whether you can sign in.';
export const WALL_END_PASSED_NO_SESSION = 'The end date has passed. Sign in again to find out whether you can.';
export const WALL_STILL_IN_FORCE = 'Checked just now: the ban is still in force.';
export const WALL_CHECK_FAILED = "Couldn't check. Try again.";
export const WALL_NOT_RECORDED = 'Not recorded';

interface Parts { y: number; m: number; d: number; hh: string; mm: string }

function partsOf(ms: number, timeZone?: string): Parts | null {
    if (!Number.isFinite(ms)) return null;
    try {
        const f = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        const p: Record<string, string> = {};
        for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
        return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hh: p.hour ?? '00', mm: p.minute ?? '00' };
    } catch {
        return null;
    }
}

const at = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);

/** "11 Sep 2026, 21:14" in the reader's zone; null when the stamp cannot be read. */
export function wallDateTime(iso: string | null | undefined, timeZone?: string): string | null {
    const p = partsOf(at(iso), timeZone);
    return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}, ${p.hh}:${p.mm}` : null;
}

/** "12 Sep" (the year added when it is not this year's). */
export function wallDay(iso: string | null | undefined, nowMs: number, timeZone?: string): string | null {
    const p = partsOf(at(iso), timeZone);
    if (!p) return null;
    const now = partsOf(nowMs, timeZone);
    return now && now.y === p.y ? `${p.d} ${MONTHS[p.m - 1]}` : `${p.d} ${MONTHS[p.m - 1]} ${p.y}`;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What is left, in words ("13 days, 4 hours"); never a clock face, never zero (the caller says the end has passed). */
export function countdownWords(leftMs: number): string {
    if (leftMs < MINUTE_MS) return 'Less than a minute';
    const days = Math.floor(leftMs / DAY_MS);
    const hours = Math.floor((leftMs % DAY_MS) / HOUR_MS);
    const minutes = Math.floor((leftMs % HOUR_MS) / MINUTE_MS);
    if (days > 0) return hours > 0 ? `${plural(days, 'day', 'days')}, ${plural(hours, 'hour', 'hours')}` : plural(days, 'day', 'days');
    if (hours > 0) return minutes > 0 ? `${plural(hours, 'hour', 'hours')}, ${plural(minutes, 'minute', 'minutes')}` : plural(hours, 'hour', 'hours');
    return plural(minutes, 'minute', 'minutes');
}

/** How long the ban was set for ("14 days"), from its own two stamps. */
function spanWords(fromIso: string, toIso: string): string | null {
    const span = at(toIso) - at(fromIso);
    if (!Number.isFinite(span) || span <= 0) return null;
    if (span >= DAY_MS) return plural(Math.round(span / DAY_MS), 'day', 'days');
    return plural(Math.max(1, Math.round(span / HOUR_MS)), 'hour', 'hours');
}

/**
 * Whether the wall holds a session to act with. The appeal session's notice comes from getBanNotice, where `canAppeal` is
 * exactly "no appeal yet"; the terminal refusal (no account to appeal as, SessionContext's ORG_BANNED branch) is built on
 * the client with neither an appeal nor the right to one. So no appeal and no right to one means no session: the routes
 * that need one (appeal, delete, check again) are not drawn there.
 */
export const wallHasSession = (n: Pick<BanNotice, 'canAppeal' | 'appealStatus'>): boolean => n.canAppeal || n.appealStatus !== null;

export type WallTone = 'risk' | 'warn' | 'info' | 'ok' | 'ink';

export interface WallFact { key: 'reason' | 'decided' | 'date' | 'duration' | 'appeal'; label: string; value: string; tone: WallTone }

export type WallRouteKey = 'appeal' | 'appealed' | 'declined' | 'upheld' | 'delete' | 'signout';

export interface WallRoute { key: WallRouteKey; icon: string; label: string; sub: string; tone: WallTone; acts: boolean }

export interface BanWallModel {
    kind: string;
    head: string;
    reach: string;
    facts: WallFact[];
    /** The clock and appeal lines under the facts; none for a permanent ban without an appeal open. */
    clock: string[];
    /** A timed ban whose end date has passed: the wall offers Check again (with a session), never "it has ended". */
    endPassed: boolean;
    routes: WallRoute[];
    /** A declined appeal's reason, as the decider wrote it for the appellant. */
    declineReason: string | null;
}

/** The wall for a notice at `nowMs`. `orgName` is the door's public name for the org. */
export function banWallOf(notice: BanNotice, orgName: string, nowMs: number, opts: { timeZone?: string } = {}): BanWallModel {
    const tz = opts.timeZone;
    const org = orgName.trim() || 'This organisation';
    const session = wallHasSession(notice);
    const status = notice.appealStatus;
    const open = status === 'pending';
    const end = at(notice.expiresAt);
    const timed = notice.expiresAt !== null && Number.isFinite(end);
    const left = timed ? end - nowMs : NaN;
    const endPassed = timed && left <= 0;
    const endDay = timed ? wallDay(notice.expiresAt, nowMs, tz) : null;

    const head = open
        ? `${org} has locked you out. Your appeal is open.`
        : timed && endDay ? `${org} has locked you out until ${endDay}.` : `${org} has locked you out.`;

    const facts: WallFact[] = [
        { key: 'reason', label: 'Reason', value: notice.reason, tone: 'ink' },
        { key: 'decided', label: 'Decided by', value: notice.decidedBy?.trim() || WALL_NOT_RECORDED, tone: 'ink' },
        { key: 'date', label: 'Date', value: wallDateTime(notice.bannedAt, tz) ?? WALL_NOT_RECORDED, tone: 'ink' },
        timed
            ? { key: 'duration', label: 'Duration', value: [spanWords(notice.bannedAt, notice.expiresAt as string), `ends ${wallDateTime(notice.expiresAt, tz) ?? ''}`.trim()].filter(Boolean).join(' · '), tone: 'warn' }
            : { key: 'duration', label: 'Duration', value: 'Permanent. This ban has no end date.', tone: 'risk' },
    ];
    const filed = wallDay(notice.appealedAt, nowMs, tz);
    const decided = wallDay(notice.appealDecidedAt, nowMs, tz);
    if (status === 'pending') {
        const since = at(notice.appealedAt);
        const day = Number.isFinite(since) ? Math.max(1, Math.floor((nowMs - since) / DAY_MS) + 1) : null;
        facts.push({ key: 'appeal', label: 'Your appeal', value: [filed ? `Submitted ${filed}` : 'Submitted', 'waiting for a decision', day !== null ? `day ${day}` : null].filter(Boolean).join(' · '), tone: 'info' });
    } else if (status === 'rejected') {
        facts.push({ key: 'appeal', label: 'Your appeal', value: decided ? `Declined ${decided}` : 'Declined', tone: 'ink' });
    } else if (status === 'accepted') {
        facts.push({ key: 'appeal', label: 'Your appeal', value: decided ? `Upheld ${decided}` : 'Upheld', tone: 'ok' });
    }

    const clock: string[] = [];
    if (timed) {
        if (!endPassed) clock.push(`${countdownWords(left)} left on this org’s clock. When it runs out, ${session ? 'check again' : 'sign in again'} to find out whether it has ended.`);
        else clock.push(session ? WALL_END_PASSED : WALL_END_PASSED_NO_SESSION);
    }
    if (open) clock.push(WALL_APPEAL_STANDS);

    const routes: WallRoute[] = [];
    if (session && notice.canAppeal) {
        routes.push({ key: 'appeal', icon: 'fa-file-pen', label: 'Appeal this ban', sub: 'You may appeal once.', tone: 'ink', acts: true });
    } else if (status === 'pending') {
        routes.push({ key: 'appealed', icon: 'fa-hourglass-half', label: filed ? `Appeal submitted ${filed}` : 'Appeal submitted', sub: 'You have used your one appeal. The decision and its reason will show here.', tone: 'info', acts: false });
    } else if (status === 'rejected') {
        routes.push({ key: 'declined', icon: 'fa-file-circle-xmark', label: decided ? `Appeal declined ${decided}` : 'Appeal declined', sub: 'The decision is final.', tone: 'ink', acts: false });
    } else if (status === 'accepted') {
        routes.push({ key: 'upheld', icon: 'fa-file-circle-check', label: decided ? `Appeal upheld ${decided}` : 'Appeal upheld', sub: 'Check again to sign in.', tone: 'ok', acts: false });
    }
    if (session) {
        routes.push({
            key: 'delete', icon: 'fa-user-slash', label: 'Delete my account',
            sub: open ? 'Still yours to do. It does not withdraw your appeal or lift the ban.' : 'Yours to do, and it does not lift this ban.',
            tone: 'ink', acts: true,
        });
    }
    routes.push({ key: 'signout', icon: 'fa-arrow-right-from-bracket', label: 'Sign out', sub: 'Leaves this notice. Nothing changes.', tone: 'ink', acts: true });

    return {
        kind: open ? 'Org ban · appeal open' : `Org ban · ${org}`,
        head,
        reach: WALL_REACH,
        facts,
        clock,
        endPassed,
        routes,
        declineReason: status === 'rejected' ? notice.declineReason : null,
    };
}
