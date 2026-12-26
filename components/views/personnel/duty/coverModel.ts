/**
 * The pure half of Personnel's Cover and Rota tabs. The cover read (`duty_cover`) becomes the kit CoverGrid's lines and
 * cells here, apart from the markup, so the rules (what a cell is, when Take is offered, which week an address names) are
 * tested without a screen.
 *
 * The week is the viewer's, in the viewer's zone. An address names it by a UTC day (`week=`), read at its UTC noon in
 * that zone, as the server reads it (lib/dutyWatch.ts coverWeekOfDay); the day this screen writes is the week's
 * Thursday noon, so it names the same week in every zone.
 */

import type { DutyCover, DutyCoverSlot, DutyMode } from '../../../../types';
import {
    COVER_WEEKS_AHEAD, COVER_WEEKS_BACK, coverWeekOfDay, coverWeekOfInstant, dayIndexOf, instantOfWeekAt, isKnownZone, utcDayOfInstant, watchEnded, watchRunning, weekGrid,
    type WeekGrid,
} from '../../../../lib/dutyWatch';
import { detectBrowserTimezone } from '../../../../lib/time';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The cover's pages: four weeks back, this week, four ahead. */
export const COVER_PAGES = COVER_WEEKS_BACK + 1 + COVER_WEEKS_AHEAD;
export const pageOfWeek = (offset: number): number => offset + COVER_WEEKS_BACK + 1;
export const weekOfPage = (page: number): number => page - COVER_WEEKS_BACK - 1;
/** Where the weeks Pager is, in week words (never "Page 5 of 9"): "This week", "2 weeks ahead", "1 week back". */
export function weekWhere(offset: number): string {
    if (offset === 0) return 'This week';
    const n = Math.abs(offset);
    return `${n} ${n === 1 ? 'week' : 'weeks'} ${offset > 0 ? 'ahead' : 'back'}`;
}

/** The viewer's zone: their own preference when Intl knows it, else the browser's, else UTC. */
export function viewerZone(pref: string | null | undefined): string {
    if (isKnownZone(pref)) return pref;
    const browser = detectBrowserTimezone();
    return isKnownZone(browser) ? browser : 'UTC';
}

/**
 * The week offset an address names (none: this week), clamped to the cover's bounds: an instant by the week it falls in
 * for this viewer's zone, a day by its UTC noon.
 */
export function coverOffsetOf(week: string | null | undefined, zone: string, now: number): number {
    if (!week) return 0;
    const at = instantOfWeekAt(week);
    if (at !== null) return coverWeekOfInstant(at, zone, now) ?? 0;
    return coverWeekOfDay(week, zone, now) ?? 0;
}

/** The UTC day an address writes for a week (its Thursday noon in the zone); null for this week (the bare tab). */
export function weekAddressOf(offset: number, zone: string, now: number): string | null {
    if (offset === 0) return null;
    const grid = weekGrid(now, zone, offset);
    return grid ? utcDayOfInstant(grid.days[3].startsAt + DAY_MS / 2) : null;
}

/** The week's grid, or null for a zone Intl does not know. */
export const coverGridOf = (offset: number, zone: string, now: number): WeekGrid | null => weekGrid(now, zone, offset);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isStr = (v: unknown): v is string => typeof v === 'string';
const MODES: readonly DutyMode[] = ['off', 'availability', 'elements', 'watches'];

function asSlot(raw: unknown): DutyCoverSlot | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!isStr(r.id) || !isStr(r.startsAt) || !isStr(r.endsAt) || typeof r.gap !== 'boolean' || typeof r.mine !== 'boolean') return null;
    if (r.capability !== null && !isStr(r.capability)) return null;
    if (r.takeAt !== null && !isStr(r.takeAt)) return null;
    let holder: DutyCoverSlot['holder'] = null;
    if (r.holder !== null) {
        const h = r.holder as Record<string, unknown> | undefined;
        if (h && typeof h.id === 'number' && Number.isSafeInteger(h.id)) holder = { id: h.id };
        else if (h && isStr(h.former)) holder = { former: h.former };
        else return null;
    }
    return { id: r.id, capability: r.capability as string | null, startsAt: r.startsAt, endsAt: r.endsAt, holder, mine: r.mine, gap: r.gap, takeAt: r.takeAt as string | null };
}

/**
 * The wire, checked: anything the screen cannot read whole is null (Unavailable), never a partial week. A read whose
 * meta is saturated (`gaps` null) is incomplete and says Unavailable too.
 */
export function asCover(raw: unknown): DutyCover | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!MODES.includes(r.mode as DutyMode)) return null;
    if (r.mode !== 'watches') return { mode: r.mode as Exclude<DutyMode, 'watches'> };
    if (r.unavailable === true) return { mode: 'watches', unavailable: true };
    if (!isStr(r.timeZone) || typeof r.week !== 'number' || !isStr(r.startsAt) || !isStr(r.endsAt) || !Array.isArray(r.slots)) return null;
    const meta = r.meta as Record<string, unknown> | undefined;
    if (!meta || typeof meta !== 'object' || meta.saturated === true || typeof r.gaps !== 'number') return { mode: 'watches', unavailable: true };
    const slots: DutyCoverSlot[] = [];
    for (const s of r.slots) {
        const slot = asSlot(s);
        if (!slot) return null;
        slots.push(slot);
    }
    return {
        mode: 'watches', timeZone: r.timeZone, week: r.week, startsAt: r.startsAt, endsAt: r.endsAt, slots,
        meta: r.meta as Extract<DutyCover, { slots: DutyCoverSlot[] }>['meta'], gaps: r.gaps,
    };
}

/** What a slot's cell is, at `now`, for this viewer. */
export type CoverCellKind =
    | { kind: 'not-run' }
    | { kind: 'gap'; take: boolean }
    | { kind: 'you'; drop: boolean }
    | { kind: 'covered' };

/**
 * One cell. A gap (nobody may cover it, or it is running and its holder is not on duty) reads Nobody yet; Take is offered
 * to a member who may claim from the server's `takeAt` (an open slot at once, a held one 15 minutes in), never on their
 * own slot or an ended one. The viewer's own covered slot is You, dropped in one tap until it ends.
 */
export function coverCellOf(slot: DutyCoverSlot | null, now: number, canClaim: boolean): CoverCellKind {
    if (!slot) return { kind: 'not-run' };
    const ended = watchEnded(slot, now);
    if (slot.gap) {
        // An open slot's takeAt is the server's clock at the read: offered at once, whatever this clock says.
        const at = slot.takeAt === null ? null : slot.holder === null ? Number.NEGATIVE_INFINITY : Date.parse(slot.takeAt);
        return { kind: 'gap', take: canClaim && !slot.mine && !ended && at !== null && now >= at };
    }
    if (slot.mine) return { kind: 'you', drop: canClaim && !ended };
    return { kind: 'covered' };
}

/**
 * A slot this viewer just took or dropped, until a cover read shows it: as the cover would read it and no more. A running slot
 * is covered only by a holder on duty (Nobody yet until then); nobody is offered a slot whose offer no read has made.
 */
export function paintedSlot(slot: DutyCoverSlot, paint: 'taken' | 'dropped', viewerId: number, onDuty: boolean, now: number): DutyCoverSlot {
    if (paint === 'dropped') return { ...slot, holder: null, mine: false, gap: true, takeAt: null };
    return { ...slot, holder: { id: viewerId }, mine: true, gap: watchRunning(slot, now) && !onDuty, takeAt: null };
}

/** One line of the cover: what it covers and its window, a slot (or none) per day Monday to Sunday. */
export interface CoverModelLine {
    key: string;
    label: string;
    window: string;
    slots: Array<DutyCoverSlot | null>;
}

const hhmm = (iso: string, zone: string): string => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
    return `${parts.find((p) => p.type === 'hour')?.value ?? '00'}:${parts.find((p) => p.type === 'minute')?.value ?? '00'}`;
};

/** A watch naming no capability covers anything: its line says Watch. */
export const lineLabel = (capability: string | null): string => (capability && capability.trim() !== '' ? capability : 'Watch');

/**
 * The week's lines: one per capability and wall-clock window in the zone, in name then start order. Two slots of one
 * line on one day (two people on the same watch) take a second line of the same name, so no slot is hidden.
 */
export function coverLines(slots: readonly DutyCoverSlot[], grid: WeekGrid, zone: string, time: (iso: string) => string): CoverModelLine[] {
    const lines = new Map<string, CoverModelLine>();
    const order: Array<{ key: string; label: string; start: string }> = [];
    for (const slot of slots) {
        const day = dayIndexOf(slot.startsAt, grid);
        if (day < 0) continue;
        const start = hhmm(slot.startsAt, zone);
        const end = hhmm(slot.endsAt, zone);
        const base = `${(slot.capability ?? '').toLowerCase()}|${start}|${end}`;
        let lane = 0;
        while (lines.get(`${base}#${lane}`)?.slots[day]) lane += 1;
        const key = `${base}#${lane}`;
        let line = lines.get(key);
        if (!line) {
            line = { key, label: lineLabel(slot.capability), window: `${time(slot.startsAt)} to ${time(slot.endsAt)}`, slots: Array.from({ length: 7 }, () => null) };
            lines.set(key, line);
            order.push({ key, label: line.label.toLowerCase(), start });
        }
        line.slots[day] = slot;
    }
    order.sort((a, b) => a.label.localeCompare(b.label) || a.start.localeCompare(b.start) || a.key.localeCompare(b.key));
    return order.map((o) => lines.get(o.key) as CoverModelLine);
}

/** The week's name in the card head. */
export function weekTitle(offset: number, monday: string, dayWords: (day: string) => string): string {
    if (offset === 0) return 'This week’s cover';
    if (offset === 1) return 'Next week’s cover';
    if (offset === -1) return 'Last week’s cover';
    return `Week of ${DAY_RE.test(monday) ? dayWords(monday) : monday}`;
}

/** "19 Oct" for a calendar day 'YYYY-MM-DD' (read at its UTC noon, so no zone moves it). */
export function shortDay(day: string): string {
    if (!DAY_RE.test(day)) return day;
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
}

/** The gaps a complete read counts, in words ("3 gaps"); the head says nothing while the read is not complete. */
export const gapWords = (n: number): string => (n === 0 ? 'No gaps' : `${n.toLocaleString('en-GB')} ${n === 1 ? 'gap' : 'gaps'}`);
