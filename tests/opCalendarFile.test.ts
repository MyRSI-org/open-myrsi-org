// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { escapeIcsText, foldIcsLine, opCalendarFile, opCalendarFileName } from '../lib/opCalendarFile';
import { mayAddToCalendar, saveOperationCalendarFile } from '../components/views/operations/shell/addToCalendar';
import { OperationStatus } from '../types';

// =============================================================================
// The calendar file
// =============================================================================
// One VEVENT: its name, its times in UTC, the deep link, a UID. A real calendar app reads these exact rules, so each is held
// here against the file itself, unfolded as a reader would unfold it.

const OP_ID = '10000000-0000-4000-8000-000000000001';
const LINK = `https://kestrel.myrsi.example/?view=operation-detail&operation=${OP_ID}`;
const NOW = Date.UTC(2026, 10, 5, 17, 30, 0);
/** A whole operation, with everything a file must never carry. */
const OP = {
    id: OP_ID,
    name: 'Night Rescue',
    scheduledStart: '2026-11-08T20:00:00.000+01:00',
    scheduledEnd: '2026-11-08T23:30:00.000+01:00',
    status: OperationStatus.Scheduled,
    description: 'THE-BRIEF-WORDS',
    mission: 'THE-MISSION-LINE',
    situation: 'THE-SITUATION',
    roe: 'THE-ROE',
    joinCode: 'PIN-4242',
    commanderNotes: 'STAFF-NOTES',
    participants: [{ userId: 2, user: { name: 'A-MEMBER' } }],
    locationText: 'THE-PLACE',
};

const unfold = (ics: string): string[] => ics.replace(/\r\n[ \t]/g, '').split('\r\n').filter(Boolean);
const propsOf = (ics: string): Map<string, string> => new Map(unfold(ics).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1)]));
const file = (over: Record<string, unknown> = {}) => opCalendarFile({ ...OP, ...over }, LINK, NOW) as string;

describe('one VEVENT and nothing else', () => {
    it('holds the name, the times, the link and the UID, and only those', () => {
        const lines = unfold(file());
        expect(lines.map((l) => l.slice(0, l.indexOf(':')))).toEqual([
            'BEGIN', 'VERSION', 'PRODID', 'BEGIN', 'UID', 'DTSTAMP', 'SEQUENCE', 'DTSTART', 'DTEND', 'SUMMARY', 'URL', 'END', 'END',
        ]);
        expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
        expect(lines[0]).toBe('BEGIN:VCALENDAR');
        expect(lines[lines.length - 1]).toBe('END:VCALENDAR');
        expect(propsOf(file()).get('SUMMARY')).toBe('Night Rescue');
    });

    it('never carries the brief, the mission, the place, the PIN, the notes or anyone on it', () => {
        const text = file();
        for (const word of ['THE-BRIEF-WORDS', 'THE-MISSION-LINE', 'THE-SITUATION', 'THE-ROE', 'PIN-4242', 'STAFF-NOTES', 'A-MEMBER', 'THE-PLACE', 'DESCRIPTION', 'LOCATION', 'ATTENDEE', 'ORGANIZER']) {
            expect(text, word).not.toContain(word);
        }
    });

    it('the deep link is a URI: as it is, not escaped, and folded back whole', () => {
        const long = `${LINK}&tab=situation&a=1,2;3`;
        const props = propsOf(opCalendarFile(OP, long, NOW) as string);
        expect(props.get('URL')).toBe(long);
    });

    it('the UID is the operation on this host: the same event if it is added twice, whatever it was renamed', () => {
        expect(propsOf(file()).get('UID')).toBe(`${OP_ID}@kestrel.myrsi.example`);
        expect(propsOf(file({ name: 'Renamed' })).get('UID')).toBe(`${OP_ID}@kestrel.myrsi.example`);
    });

    it('every line ends CRLF and the file ends with one', () => {
        const text = file();
        expect(text.endsWith('\r\n')).toBe(true);
        expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    });
});

describe('times are UTC', () => {
    it('a zoned instant is written as its UTC time', () => {
        const props = propsOf(file());
        expect(props.get('DTSTART')).toBe('20261108T190000Z');
        expect(props.get('DTEND')).toBe('20261108T223000Z');
        expect(props.get('DTSTAMP')).toBe('20261105T173000Z');
    });

    it('a file made later is a later revision of the same event: one UID, a higher SEQUENCE (a moved time moves it)', () => {
        const first = propsOf(file());
        const later = propsOf(opCalendarFile({ ...OP, scheduledStart: '2026-11-08T20:00:00Z' }, LINK, NOW + 3_600_000)!);
        expect(later.get('UID')).toBe(first.get('UID'));
        expect(Number(later.get('SEQUENCE'))).toBeGreaterThan(Number(first.get('SEQUENCE')));
        expect(Number.isSafeInteger(Number(first.get('SEQUENCE'))) && Number(first.get('SEQUENCE')) < 2 ** 31).toBe(true);
    });

    it('no TZID, no floating time', () => {
        expect(file()).not.toContain('TZID');
        for (const key of ['DTSTART', 'DTEND', 'DTSTAMP']) expect(propsOf(file()).get(key)).toMatch(/^\d{8}T\d{6}Z$/);
    });

    it('no end, or an end at or before the start, leaves DTEND out rather than a backwards event', () => {
        expect(propsOf(file({ scheduledEnd: null })).has('DTEND')).toBe(false);
        expect(propsOf(file({ scheduledEnd: OP.scheduledStart })).has('DTEND')).toBe(false);
        expect(propsOf(file({ scheduledEnd: '2026-11-08T10:00:00.000Z' })).has('DTEND')).toBe(false);
    });
});

describe('escaping (RFC 5545 3.3.11)', () => {
    it('backslash, semicolon, comma and newlines are escaped', () => {
        expect(escapeIcsText('a\\b;c,d\ne\r\nf\rg')).toBe('a\\\\b\\;c\\,d\\ne\\nf\\ng');
    });

    it('the backslash goes first, so the others are not escaped twice', () => {
        expect(escapeIcsText(';')).toBe('\\;');
        expect(escapeIcsText('\\;')).toBe('\\\\\\;');
    });

    it('a name cannot add a property: its newlines never end the line', () => {
        const text = file({ name: 'Rescue\r\nATTENDEE:mailto:x@example.com\r\nDESCRIPTION:leak' });
        const lines = unfold(text);
        expect(lines.some((l) => l.startsWith('ATTENDEE'))).toBe(false);
        expect(lines.some((l) => l.startsWith('DESCRIPTION'))).toBe(false);
        expect(propsOf(text).get('SUMMARY')).toBe('Rescue\\nATTENDEE:mailto:x@example.com\\nDESCRIPTION:leak');
    });

    it('other control characters are dropped', () => {
        expect(escapeIcsText('a\u0000b\u0007c\u001bd')).toBe('abcd');
    });

    it('a name that is only controls or spaces is still an event', () => {
        expect(propsOf(file({ name: '  \u0007 ' })).get('SUMMARY')).toBe('Operation');
    });
});

describe('folding (RFC 5545 3.1)', () => {
    const octets = (s: string) => new TextEncoder().encode(s).length;

    it('no line is over 75 octets, and a continuation starts with one space', () => {
        const text = file({ name: 'N'.repeat(400) });
        const raw = text.split('\r\n').filter(Boolean);
        expect(raw.length).toBeGreaterThan(14);
        for (const l of raw) expect(octets(l)).toBeLessThanOrEqual(75);
        expect(raw.filter((l) => l.startsWith(' ')).length).toBeGreaterThan(4);
        expect(propsOf(text).get('SUMMARY')).toBe('N'.repeat(400));
    });

    it('counts octets, not characters, and never splits a character', () => {
        const name = '€'.repeat(60) + '🚀'.repeat(30) + 'é'.repeat(60);
        const text = file({ name });
        for (const l of text.split('\r\n').filter(Boolean)) {
            expect(octets(l)).toBeLessThanOrEqual(75);
            // A split surrogate pair or a broken sequence would not survive a round trip.
            expect(new TextDecoder('utf-8', { fatal: true }).decode(new TextEncoder().encode(l))).toBe(l);
        }
        expect(propsOf(text).get('SUMMARY')).toBe(name);
    });

    it('a short line is left alone', () => {
        expect(foldIcsLine('SUMMARY:Short')).toBe('SUMMARY:Short');
        expect(foldIcsLine('X'.repeat(75))).toBe('X'.repeat(75));
        expect(foldIcsLine('X'.repeat(76))).toBe(`${'X'.repeat(75)}\r\n X`);
    });
});

describe('where there is no file', () => {
    it('a withheld stub makes none, whatever else it carries', () => {
        expect(opCalendarFile({ ...OP, withheld: 'code' }, LINK, NOW)).toBeNull();
    });

    it('no start, or one that is not a time, makes none', () => {
        expect(opCalendarFile({ ...OP, scheduledStart: null }, LINK, NOW)).toBeNull();
        expect(opCalendarFile({ ...OP, scheduledStart: 'soon' }, LINK, NOW)).toBeNull();
        expect(opCalendarFile({ ...OP, scheduledStart: null, activeStartTime: null }, LINK, NOW)).toBeNull();
        expect(opCalendarFile({ ...OP, scheduledStart: null, activeStartTime: 'soon' }, LINK, NOW)).toBeNull();
    });
});

describe('an operation that went live with no scheduled time (going live needs no start)', () => {
    const LIVE = { ...OP, status: OperationStatus.Active, scheduledStart: null, scheduledEnd: null, activeStartTime: '2026-11-05T17:00:00.000Z' };
    const lineOf = (ics: string | null, name: string) => unfold(ics as string).find((l) => l.startsWith(`${name}:`));

    it('its file starts at the moment it went live, with no end', () => {
        const ics = opCalendarFile(LIVE, LINK, NOW);
        expect(lineOf(ics, 'DTSTART')).toBe('DTSTART:20261105T170000Z');
        expect(lineOf(ics, 'DTEND')).toBeUndefined();
    });

    it('the schedule wins while there is one, the order the calendar draws it by', () => {
        const ics = opCalendarFile({ ...LIVE, scheduledStart: '2026-11-05T16:00:00.000Z' }, LINK, NOW);
        expect(lineOf(ics, 'DTSTART')).toBe('DTSTART:20261105T160000Z');
    });

    it('a schedule that is not a time falls through to it, as the calendar does', () => {
        expect(lineOf(opCalendarFile({ ...LIVE, scheduledStart: 'soon' }, LINK, NOW), 'DTSTART')).toBe('DTSTART:20261105T170000Z');
    });

    it('a withheld stub still makes none, whenever it went live', () => {
        expect(opCalendarFile({ ...LIVE, withheld: 'code' }, LINK, NOW)).toBeNull();
    });
});

describe('the file name', () => {
    it('is the name made safe, else operation.ics', () => {
        expect(opCalendarFileName('Night Rescue, Round 2!')).toBe('night-rescue-round-2.ics');
        expect(opCalendarFileName('../../etc/passwd')).toBe('etc-passwd.ics');
        expect(opCalendarFileName('★★★')).toBe('operation.ics');
        expect(opCalendarFileName(null)).toBe('operation.ics');
        expect(opCalendarFileName('x'.repeat(200)).length).toBeLessThanOrEqual(64);
    });
});

describe('Add to calendar in the browser: a Blob, no request', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it('hands the browser the file by download and asks nothing of the network', async () => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        const blobs: Blob[] = [];
        const created = vi.fn((b: Blob) => { blobs.push(b); return 'blob:calendar'; });
        const revoked = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
        const clicks: Array<{ href: string; download: string }> = [];
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { clicks.push({ href: this.href, download: this.download }); });

        expect(saveOperationCalendarFile(OP as never, NOW)).toBe(true);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(clicks).toEqual([{ href: 'blob:calendar', download: 'night-rescue.ics' }]);
        expect(revoked).toHaveBeenCalledWith('blob:calendar');
        expect(blobs[0].type).toBe('text/calendar;charset=utf-8');
        const text = await blobs[0].text();
        expect(text).toContain('SUMMARY:Night Rescue');
        expect(unfold(text).find((l) => l.startsWith('URL:'))).toContain(`?view=operation-detail&operation=${OP_ID}`);
        expect(text).not.toContain('PIN-4242');
    });

    it('a withheld stub saves nothing', () => {
        const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        expect(saveOperationCalendarFile({ ...OP, withheld: 'code' } as never, NOW)).toBe(false);
        expect(clicks).not.toHaveBeenCalled();
    });

    it('whatever is offered makes a file and downloads it, and whatever is not does nothing: one start for both', () => {
        const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:calendar', revokeObjectURL: () => undefined }));
        const LIVE = { ...OP, status: OperationStatus.Active, scheduledStart: null, scheduledEnd: null, activeStartTime: '2026-11-05T17:00:00.000Z' };
        const shapes = [
            { op: OP, offered: true },
            { op: { ...OP, status: OperationStatus.Planning }, offered: true },
            { op: LIVE, offered: true },
            { op: { ...LIVE, scheduledStart: 'soon' }, offered: true },
            { op: { ...OP, scheduledStart: null }, offered: false },
            { op: { ...LIVE, activeStartTime: 'soon' }, offered: false },
            { op: { ...LIVE, withheld: 'code' }, offered: false },
        ];
        for (const { op, offered } of shapes) {
            clicks.mockClear();
            expect(mayAddToCalendar(op as never), JSON.stringify(op.scheduledStart)).toBe(offered);
            expect(saveOperationCalendarFile(op as never, NOW)).toBe(offered);
            expect(clicks).toHaveBeenCalledTimes(offered ? 1 : 0);
        }
    });

    it('is offered only where there is an event to add', () => {
        expect(mayAddToCalendar(OP as never)).toBe(true);
        expect(mayAddToCalendar({ ...OP, status: OperationStatus.Planning } as never)).toBe(true);
        expect(mayAddToCalendar({ ...OP, status: OperationStatus.Active } as never)).toBe(true);
        expect(mayAddToCalendar({ ...OP, withheld: 'code' } as never)).toBe(false);
        expect(mayAddToCalendar({ ...OP, scheduledStart: null } as never)).toBe(false);
        expect(mayAddToCalendar({ ...OP, status: OperationStatus.Concluded } as never)).toBe(false);
    });
});
