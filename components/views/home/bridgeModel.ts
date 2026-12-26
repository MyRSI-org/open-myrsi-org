import { wireShiftState } from '../../../lib/duty';
import { isPendingInvite, isWithheld } from '../../../lib/operations/lanes';
import { OperationStatus, type DutyMyWatch, type DutyShiftWire, type HydratedOperation, type User } from '../../../types';

/** The band's and the crew strip's pure rules (HomeStrip.tsx, CrewStrip.tsx), on data Home already holds. */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The hour (0 to 23) at `now` in the viewer's zone; the browser's when the zone is unset or not one Intl knows. */
export function localHour(now: number, timezone?: string | null): number {
    if (timezone) {
        try {
            const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone }).format(new Date(now)));
            if (Number.isFinite(h)) return h % 24;
        } catch {
            // An unknown zone falls back to the browser's clock.
        }
    }
    return new Date(now).getHours();
}

/** The greeting's first word by the hour: morning from 05:00, afternoon from 12:00, evening from 18:00. */
export function partOfDay(hour: number): 'Morning' | 'Afternoon' | 'Evening' {
    if (hour >= 5 && hour < 12) return 'Morning';
    if (hour >= 12 && hour < 18) return 'Afternoon';
    return 'Evening';
}

/** "45 min", "2 h 10": the time to a start inside a day. */
export function untilWords(ms: number): string {
    const minutes = Math.max(1, Math.ceil(ms / 60_000));
    if (minutes < 60) return `${minutes} min`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')}`;
}

/**
 * On the viewer's board: an operation Home may name and open, as the operations centre's lanes hold it. Never a PIN operation's
 * stub off the viewer's roster (it has no name to give; the lanes draw it "Classified" with its code) and never a joint
 * operation the viewer's org has not accepted (the host refuses every read of it until then; the server's marker or an
 * unaccepted ally link, `isPendingInvite`).
 */
export function onViewersBoard(op: HydratedOperation, orgId: string | null | undefined): boolean {
    return !isWithheld(op) && op.invitation !== 'pending' && !isPendingInvite(op, orgId);
}

/** The next scheduled operation on the viewer's board that starts within a day of `now`, from the list the viewer was sent. */
export function nextOperation(operations: readonly HydratedOperation[], now: number, orgId: string | null | undefined): HydratedOperation | null {
    let best: HydratedOperation | null = null;
    let bestAt = Infinity;
    for (const op of operations) {
        if (op.status !== OperationStatus.Scheduled || !op.scheduledStart || !onViewersBoard(op, orgId)) continue;
        const at = Date.parse(op.scheduledStart);
        if (!Number.isFinite(at) || at <= now || at > now + DAY_MS) continue;
        if (at < bestAt) {
            best = op;
            bestAt = at;
        }
    }
    return best;
}

export interface CrewUnit {
    shift: DutyShiftWire;
    user: User;
    state: 'available' | 'tasked';
}

export interface CrewGroup {
    key: string;
    label: string | null;
    units: CrewUnit[];
}

const OTHERS_KEY = '\u0000others';

/**
 * Live shifts at `now` with a name to draw, who can go now first, then by name; grouped by declared capability (largest
 * first, then by name, "Others" last), or one unlabelled group when no shift carries one.
 */
export function crewGroups(shifts: readonly DutyShiftWire[], users: readonly User[], now: number): CrewGroup[] {
    const byId = new Map(users.map((u) => [u.id, u] as const));
    const units: CrewUnit[] = [];
    for (const shift of shifts) {
        const state = wireShiftState(shift, now);
        if (state === 'lapsed') continue;
        const user = byId.get(shift.userId);
        if (!user) continue; // No name to draw: the dispatch board drops these too.
        units.push({ shift, user, state });
    }
    units.sort((a, b) => (a.state === b.state ? a.user.name.localeCompare(b.user.name) : a.state === 'available' ? -1 : 1));
    if (units.length === 0) return [];
    const capabilityOf = (u: CrewUnit) => u.shift.capability?.trim() || null;
    if (!units.some((u) => capabilityOf(u) !== null)) return [{ key: 'all', label: null, units }];
    const groups = new Map<string, CrewGroup>();
    for (const unit of units) {
        const cap = capabilityOf(unit);
        const key = cap === null ? OTHERS_KEY : cap.toLowerCase();
        const group = groups.get(key) ?? { key, label: cap ?? 'Others', units: [] };
        group.units.push(unit);
        groups.set(key, group);
    }
    return [...groups.values()].sort((a, b) => {
        if (a.key === OTHERS_KEY) return 1;
        if (b.key === OTHERS_KEY) return -1;
        return b.units.length - a.units.length || (a.label ?? '').localeCompare(b.label ?? '');
    });
}

// --- Tonight (signature touch 01): the band's 8-hour ribbon, on what Home already holds -------------------------------

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** The ribbon's span: eight hours from the top of the viewer's current hour. */
export const TONIGHT_HOURS = 8;
/** At most this many lanes of operations; the member's watch takes a lane of its own under them. */
export const TONIGHT_OP_LANES = 2;
/**
 * An operation with no recorded end is drawn as an hour from its start, and said as "from 21:00". A running one whose end is
 * not known (none planned, or it ran past it) is drawn to an hour past now, so it is on the ribbon while it runs.
 */
const NO_END_SPAN_MS = HOUR_MS;

const msOf = (iso: string | null | undefined): number | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
};

/** Minutes past the hour at `now` in the viewer's zone (a half-hour zone's hour starts on its own half hour). */
export function localMinute(now: number, timezone?: string | null): number {
    if (timezone) {
        try {
            const m = Number(new Intl.DateTimeFormat('en-GB', { minute: 'numeric', timeZone: timezone }).format(new Date(now)));
            if (Number.isFinite(m)) return m % 60;
        } catch {
            // An unknown zone falls back to the browser's clock.
        }
    }
    return new Date(now).getMinutes();
}

export interface TonightBlock {
    kind: 'operation' | 'watch';
    key: string;
    /** Left edge and width, as percentages of the window. */
    left: number;
    width: number;
    lane: number;
    startsAt: number;
    /** Null: no end recorded (an operation drawn as an hour from its start). */
    endsAt: number | null;
    operation?: HydratedOperation;
    watch?: DutyMyWatch;
    /** A scheduled operation whose start has passed and that has not gone live (the Operations centre's LATE). */
    late?: boolean;
}

export interface TonightVote {
    key: string;
    title: string;
    closesAt: number;
    at: number;
}

export interface Tonight {
    start: number;
    end: number;
    /** The now line, as a percentage of the window. */
    nowAt: number;
    blocks: TonightBlock[];
    lanes: number;
    vote: TonightVote | null;
}

const pctOf = (t: number, start: number, end: number): number => Math.min(100, Math.max(0, ((t - start) / (end - start)) * 100));

/**
 * The ribbon at `now`: the window (the top of the viewer's hour, eight hours on), the scheduled or running operations on the
 * viewer's board that fall in it (earliest first, packed into at most two lanes; one that fits neither is left to the week),
 * the viewer's own watch in a lane of its own, and the soonest vote they owe that closes in the window. A running operation
 * is placed from when it went live (its schedule when that was not recorded) and is always in it, as Live now holds every
 * running operation. A scheduled one whose start passed and that has not gone live is late and stays in it as a running one
 * does, as the centre's Tonight keeps it. Null when nothing falls in it: the ribbon is not drawn.
 */
export function tonightRibbon(input: {
    now: number;
    timezone?: string | null;
    operations: readonly HydratedOperation[] | null;
    /** The viewer's org, for a joint operation it has not accepted (`onViewersBoard`). */
    orgId: string | null | undefined;
    watch: DutyMyWatch | null | undefined;
    vote?: { key: string; title: string; closesAt: string | null } | null;
}): Tonight | null {
    const { now } = input;
    const start = now - (now % MINUTE_MS) - localMinute(now, input.timezone) * MINUTE_MS;
    const end = start + TONIGHT_HOURS * HOUR_MS;
    const blocks: TonightBlock[] = [];

    const ops: Array<{ op: HydratedOperation; s: number; e: number | null; drawnEnd: number; late: boolean }> = [];
    for (const op of input.operations ?? []) {
        const running = op.status === OperationStatus.Active;
        if ((!running && op.status !== OperationStatus.Scheduled) || !onViewersBoard(op, input.orgId)) continue;
        const planned = msOf(op.scheduledStart);
        const went = running ? msOf(op.activeStartTime) ?? planned : planned;
        if (went === null) continue;
        // A running operation started no later than now, whatever its schedule said.
        const s = running ? Math.min(went, now) : went;
        // Late: its start passed and it has not gone live. It is owed still, so it is drawn as a running one is.
        const late = !running && went < now;
        const plannedEnd = msOf(op.scheduledEnd);
        // A running (or late) operation past its planned end, or with none, has no end known: said "from 16:30".
        const e = plannedEnd !== null && plannedEnd > s && (!(running || late) || plannedEnd > now) ? plannedEnd : null;
        const drawnEnd = e ?? (running || late ? now : s) + NO_END_SPAN_MS;
        if (drawnEnd <= start || s >= end) continue;
        ops.push({ op, s, e, drawnEnd, late });
    }
    ops.sort((a, b) => a.s - b.s || a.op.name.localeCompare(b.op.name));
    const laneEnds: number[] = [];
    for (const { op, s, e, drawnEnd, late } of ops) {
        let lane = laneEnds.findIndex((until) => until <= s);
        if (lane === -1) {
            if (laneEnds.length >= TONIGHT_OP_LANES) continue;
            lane = laneEnds.length;
            laneEnds.push(drawnEnd);
        } else {
            laneEnds[lane] = drawnEnd;
        }
        const left = pctOf(s, start, end);
        blocks.push({ kind: 'operation', key: `op-${op.id}`, left, width: pctOf(drawnEnd, start, end) - left, lane, startsAt: s, endsAt: e, operation: op, ...(late ? { late } : {}) });
    }

    let lanes = laneEnds.length;
    const w = input.watch;
    if (w) {
        const s = Date.parse(w.startsAt);
        const e = Date.parse(w.endsAt);
        if (Number.isFinite(s) && Number.isFinite(e) && e > s && e > now && s < end && e > start) {
            const left = pctOf(s, start, end);
            blocks.push({ kind: 'watch', key: `watch-${w.id}`, left, width: pctOf(e, start, end) - left, lane: lanes, startsAt: s, endsAt: e, watch: w });
            lanes += 1;
        }
    }

    let vote: TonightVote | null = null;
    const v = input.vote;
    const closesAt = v?.closesAt ? Date.parse(v.closesAt) : NaN;
    if (v && Number.isFinite(closesAt) && closesAt > now && closesAt <= end) {
        vote = { key: v.key, title: v.title, closesAt, at: pctOf(closesAt, start, end) };
    }

    if (blocks.length === 0 && vote === null) return null;
    return { start, end, nowAt: pctOf(now, start, end), blocks, lanes, vote };
}

/** The member's own watch in the band's duty pill when they are not on duty: "at 22:30" ahead, "until 01:00" running. */
export function watchPillWords(watch: DutyMyWatch | null | undefined, now: number): { lead: 'at' | 'until'; at: string } | null {
    if (!watch) return null;
    const s = Date.parse(watch.startsAt);
    const e = Date.parse(watch.endsAt);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= now) return null;
    return s <= now ? { lead: 'until', at: watch.endsAt } : { lead: 'at', at: watch.startsAt };
}

/**
 * The held watch has ended. The board sends the running OR the next held slot, never both, so once the one it sent has ended
 * the next is not known until the board is read again: could not tell, never "No shift set".
 */
export function watchHeldEnded(watch: DutyMyWatch | null | undefined, now: number): boolean {
    if (!watch) return false;
    const e = Date.parse(watch.endsAt);
    return Number.isFinite(e) && e <= now;
}
