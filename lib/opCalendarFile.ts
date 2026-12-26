/**
 * An operation as a calendar file, built in the browser. One VEVENT: its name, its times in UTC, the deep link and a UID, and
 * nothing else: never the brief, never the PIN, never who is on it. A withheld stub makes no file, and an operation with no
 * start has no event to make. The start is the one the calendar draws (lib/operations/lanes.ts startMsOf): the schedule, else
 * the moment it went live, since going live needs no scheduled time.
 *
 * v16 Events EB: the same file for an event (`eventCalendarFile`): its title, its start, its place as LOCATION, the deep link and a
 * UID; no end, never who is going; a cancelled event makes no file.
 *
 * Pure and import-free: the RFC 5545 rules are here, the Blob is the caller's. Lines end CRLF; a TEXT value escapes backslash,
 * semicolon, comma and newlines (3.3.11); a URI value is not escaped (3.3.13); every line folds at 75 octets, never inside a
 * character (3.1), with DTSTAMP the one line the format requires that says nothing about the operation. SEQUENCE is the minute the
 * file was made, so a file made after a time change is a later revision of the same UID (3.8.7.4) and moves the event it replaces.
 */

export interface OpCalendarSource {
    id: string;
    name?: string | null;
    scheduledStart?: string | null;
    scheduledEnd?: string | null;
    activeStartTime?: string | null;
    /** The stub's mark (lib/operations/lanes.ts isWithheld): a withheld operation makes no file. */
    withheld?: unknown;
}

const CRLF = '\r\n';
const LINE_OCTETS = 75;

// eslint-disable-next-line no-control-regex
const stripControls = (text: string): string => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');

/** A TEXT value (RFC 5545 3.3.11): backslash, semicolon, comma and every newline escaped, any other control character gone. */
export function escapeIcsText(text: string): string {
    return stripControls(text)
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\r\n|\r|\n/g, '\\n')
        .replace(/\t/g, ' ');
}

const octetsOf = (codePoint: number): number => (codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4);

/** One content line folded (RFC 5545 3.1): at most 75 octets a line, a continuation starting with one space, a character never split. */
export function foldIcsLine(line: string): string {
    const lines: string[] = [];
    let current = '';
    let used = 0;
    for (const ch of line) {
        const size = octetsOf(ch.codePointAt(0) as number);
        if (used + size > LINE_OCTETS) {
            lines.push(current);
            current = ' ';
            used = 1;
        }
        current += ch;
        used += size;
    }
    lines.push(current);
    return lines.join(CRLF);
}

/** An instant in the file's only form: UTC, `YYYYMMDDTHHMMSSZ`. Null when it is not a time. */
function icsUtc(iso: string | null | undefined): string | null {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** The UID's domain, from the link: the same operation on the same host is the same event when the file is added again. */
function hostOf(link: string): string {
    const match = /^https?:\/\/([^/?#]+)/i.exec(link);
    return match ? match[1].toLowerCase() : 'myrsi';
}

/** One dated thing in the file: the kind's own words, then its UID, start, optional end and place, its title and its link. */
interface CalendarEntry {
    id: string;
    prodid: string;
    /** The title as written; the kind's word when nothing of it is left. */
    title: string | null | undefined;
    fallback: string;
    /** The first that is a time is the start. */
    starts: readonly (string | null | undefined)[];
    end?: string | null;
    location?: string | null;
}

function calendarFileOf(entry: CalendarEntry, link: string, nowMs: number): string | null {
    let start: string | null = null;
    for (const candidate of entry.starts) {
        start = icsUtc(candidate);
        if (start) break;
    }
    const stamp = icsUtc(new Date(nowMs).toISOString());
    if (!start || !stamp) return null;
    const end = icsUtc(entry.end);
    const summary = escapeIcsText((entry.title ?? '').trim()) || entry.fallback;
    const location = escapeIcsText((entry.location ?? '').trim());
    return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `PRODID:${entry.prodid}`,
        'BEGIN:VEVENT',
        `UID:${entry.id}@${hostOf(link)}`,
        `DTSTAMP:${stamp}`,
        `SEQUENCE:${Math.floor(nowMs / 60_000)}`,
        `DTSTART:${start}`,
        // An end at or before the start is no end: the format reads a missing one as the start itself.
        ...(end && end > start ? [`DTEND:${end}`] : []),
        `SUMMARY:${summary}`,
        ...(location ? [`LOCATION:${location}`] : []),
        `URL:${stripControls(link).replace(/[\r\n\t]/g, '')}`,
        'END:VEVENT',
        'END:VCALENDAR',
    ].map(foldIcsLine).join(CRLF) + CRLF;
}

/** The whole file, or null: a withheld stub, or no start to put in it. `nowMs` is DTSTAMP, the moment the file was made. */
export function opCalendarFile(op: OpCalendarSource, link: string, nowMs: number): string | null {
    if (op.withheld) return null;
    return calendarFileOf({
        id: op.id, prodid: '-//MyRSI//Operations//EN', title: op.name, fallback: 'Operation',
        starts: [op.scheduledStart, op.activeStartTime], end: op.scheduledEnd,
    }, link, nowMs);
}

/** v16 Events EB: what an event's file reads (lib/events.ts OrgEventRow's keys). */
export interface EventCalendarSource {
    id: string;
    title: string;
    startsAt: string;
    placeLabel: string | null;
    cancelledAt: string | null;
}

/** An event's file, or null: a cancelled event, or a start that is not a time. No end and nobody's name. */
export function eventCalendarFile(ev: EventCalendarSource, link: string, nowMs: number): string | null {
    if (ev.cancelledAt !== null) return null;
    return calendarFileOf({
        id: ev.id, prodid: '-//MyRSI//Events//EN', title: ev.title, fallback: 'Event', starts: [ev.startsAt], location: ev.placeLabel,
    }, link, nowMs);
}

const fileNameOf = (name: string | null | undefined, fallback: string): string => {
    const stem = (name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '');
    return `${stem || fallback}.ics`;
};

/** A file name from the operation's name: `night-rescue.ics`, or `operation.ics` when nothing of it is left. */
export function opCalendarFileName(name: string | null | undefined): string {
    return fileNameOf(name, 'operation');
}

/** v16 Events EB: a file name from the event's title: `friday-pub-night.ics`, or `event.ics` when nothing of it is left. */
export function eventCalendarFileName(title: string | null | undefined): string {
    return fileNameOf(title, 'event');
}
