/**
 * v16 Events EB: the org's events on the Operations calendar. An event is a dated row beside the operations, never one of them: its
 * own chip (EVENT_CHIP), its own popover (CalendarEventPopover's CalendarOrgEvent) that opens the event's page. The rows come from
 * the server's month read (hooks/useEvents.ts useMonthEvents), which applies the read rule: the calendar draws what it is sent and
 * decides nothing about who may see it. Pure.
 */
import type { OrgEventRow } from '../../../../lib/events';
import { clock24, zonedParts } from '../../../../lib/operations/lanes';
import { wallTimeToIso } from '../create/createModel';
import { monthsBetween, calendarEventWord } from '../../events/eventsModel';
import { addDays, dayKeyOf, weekOf, type CalendarScale, type DayCursor } from './centreModel';

/** Events by the viewer's calendar day of their start ('YYYY-MM-DD'), each day soonest first. */
export function eventsByDay(rows: readonly OrgEventRow[], timeZone: string | null): Map<string, OrgEventRow[]> {
    const out = new Map<string, OrgEventRow[]>();
    for (const ev of rows) {
        const ms = Date.parse(ev.startsAt);
        if (!Number.isFinite(ms)) continue;
        const p = zonedParts(ms, timeZone);
        const key = dayKeyOf({ year: p.year, month: p.month, day: p.day });
        const list = out.get(key);
        if (list) list.push(ev);
        else out.set(key, [ev]);
    }
    for (const list of out.values()) list.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
    return out;
}

/** The days a page of the calendar draws: the month's every day, the week's seven, or the one day. */
export function pageDays(scale: CalendarScale, cursor: DayCursor): DayCursor[] {
    if (scale === 'day') return [cursor];
    if (scale === 'week') return weekOf(cursor);
    const days = new Date(Date.UTC(cursor.year, cursor.month, 0)).getUTCDate();
    return Array.from({ length: days }, (_, i) => ({ year: cursor.year, month: cursor.month, day: i + 1 }));
}

/** The page's instant window in the viewer's zone and the UTC months the month read is asked for. */
export function calendarWindowOf(scale: CalendarScale, cursor: DayCursor, timeZone: string | null): { fromMs: number; toMs: number; months: string[] } {
    const days = pageDays(scale, cursor);
    const fromIso = wallTimeToIso(dayKeyOf(days[0]), '00:00', timeZone);
    const toIso = wallTimeToIso(dayKeyOf(addDays(days[days.length - 1], 1)), '00:00', timeZone);
    const fromMs = fromIso ? Date.parse(fromIso) : Number.NaN;
    const toMs = toIso ? Date.parse(toIso) : Number.NaN;
    return { fromMs, toMs, months: monthsBetween(fromMs, toMs) };
}

/** "Going · 20:00", "Event · 20:00": the viewer's answer or what it is, and its time in the viewer's zone. */
export function eventChipLine(ev: Pick<OrgEventRow, 'kind' | 'myAnswer' | 'startsAt'>, timeZone: string | null): string {
    const ms = Date.parse(ev.startsAt);
    const word = calendarEventWord(ev);
    return Number.isFinite(ms) ? `${word} · ${clock24(ms, timeZone)}` : word;
}

/** An event's chip: the info hue with a full outline, never an operation's tone edge. */
export const EVENT_CHIP = 'rounded-[7px] border border-info/35 bg-info/8';
export const EVENT_LINE = 'text-info';
