import { describe, it, expect } from 'vitest';
import {
    CALLSIGN_MIN, CALLSIGN_MAX, CALLSIGN_RE, RESERVED_CALLSIGNS, callsignProblem, isReservedCallsign,
    INTRO_MAX, WEEK_NOTE_MAX, PROFILE_TEXT_MIN, WEEK_DAYS_MAX,
    encodeWeek, decodeWeek, isWeekDays, utcOffsetLabel, projectProfile,
    RECORD_EVENT_KINDS, RECORD_EVENT_FIELDS, RECORD_EVENT_SOURCES, RECORD_EVENT_SYSTEM_ACTORS, RECORD_EVENT_SEATS,
    PROFILE_CLEAR_FIELDS, RECORD_EVENT_LABEL_MAX, isProfileClearField, isRecordEventField,
    type MemberProfileRow,
} from '../lib/memberProfile';
import type { WeekDayState } from '../types';

// WHY THIS FILE EXISTS
// --------------------
// lib/memberProfile.ts is the ONE home of the profile's rules. These are behavioural tests of the pure
// functions; what a value does, never the source's words.

const SHAPE = '2 to 24 letters or numbers.';
const RESERVED = 'That word is reserved.';

describe('callsign rules', () => {
    it('the bounds and the pattern are the ones', () => {
        expect(CALLSIGN_MIN).toBe(2);
        expect(CALLSIGN_MAX).toBe(24);
        expect(CALLSIGN_RE.source).toBe("^[A-Za-z0-9]([A-Za-z0-9 ._'-]*[A-Za-z0-9])?$");
        expect(CALLSIGN_RE.flags).toBe('');
    });

    it.each(['Ace', 'AB', 'a1', 'Red Leader', "O'Neil", 'Viper-2', 'j.doe', 'x_y', 'Z'.repeat(24), 'Admiral', 'Hrothgar', 'Adminx'])(
        'accepts %j',
        (v) => expect(callsignProblem(v)).toBeNull(),
    );

    it('refuses a single character by LENGTH even though the pattern matches it', () => {
        expect(CALLSIGN_RE.test('A')).toBe(true);
        expect(callsignProblem('A')).toBe(SHAPE);
        expect(callsignProblem('7')).toBe(SHAPE);
    });

    it('refuses the empty string and anything over 24', () => {
        expect(callsignProblem('')).toBe(SHAPE);
        expect(callsignProblem('Z'.repeat(25))).toBe(SHAPE);
        expect(callsignProblem('Red Leader Red Leader Red')).toBe(SHAPE); // 25
    });

    it.each([' Ace', 'Ace ', '-Ace', 'Ace-', "'Ace", 'Ace.', 'Ac$e', 'Ace!', 'Ác e', 'Ace\n', 'Ac\te', 'ab​c', 'A\u{1F642}B', 'Ace<b>'])(
        'refuses the shape of %j',
        (v) => expect(callsignProblem(v)).toBe(SHAPE),
    );

    it('refuses a non-string at runtime without throwing', () => {
        expect(callsignProblem(undefined as unknown as string)).toBe(SHAPE);
        expect(callsignProblem(42 as unknown as string)).toBe(SHAPE);
        expect(callsignProblem(null as unknown as string)).toBe(SHAPE);
    });

    it.each(['admin', 'ADMIN', 'Admin', 'hr', 'HR', 'Dispatch', 'everyone', 'Here', 'myrsi', 'MyRSI', 'owner', 'Client', 'Deleted User', 'undefined', 'null'])(
        'refuses the reserved word %j, whatever its case',
        (v) => expect(callsignProblem(v)).toBe(RESERVED),
    );

    it.each(['Ad.min', 'ad min', 'A_d-m.i n', "Ad'min", 'H.R', 'deleted.user', 'Deleted-User', 'all stations', 'All.Stations', 'my rsi', 'Sys Tem'])(
        'refuses %j: a reserved word once the separators are ignored',
        (v) => expect(callsignProblem(v)).toBe(RESERVED),
    );

    it('every reserved entry that fits the shape is refused as reserved', () => {
        expect(RESERVED_CALLSIGNS.length).toBeGreaterThan(10);
        for (const word of RESERVED_CALLSIGNS) {
            if (word.length < CALLSIGN_MIN || !CALLSIGN_RE.test(word)) continue;
            expect(callsignProblem(word), word).toBe(RESERVED);
            expect(isReservedCallsign(word.toUpperCase()), word).toBe(true);
        }
        expect(isReservedCallsign('Adminx')).toBe(false);
    });

    it('the lengths the writer and 012 share', () => {
        expect(PROFILE_TEXT_MIN).toBe(1);
        expect(INTRO_MAX).toBe(160);
        expect(WEEK_NOTE_MAX).toBe(40);
        expect(WEEK_DAYS_MAX).toBe(16383);
        expect(RECORD_EVENT_LABEL_MAX).toBe(120);
    });
});

describe('the usual week (2 bits a day, Monday first)', () => {
    it('places each day at its two bits', () => {
        expect(encodeWeek([1, 0, 0, 0, 0, 0, 0])).toBe(1);
        expect(encodeWeek([2, 0, 0, 0, 0, 0, 0])).toBe(2);
        expect(encodeWeek([0, 1, 0, 0, 0, 0, 0])).toBe(4);
        expect(encodeWeek([0, 0, 0, 0, 0, 0, 1])).toBe(1 << 12);
        expect(encodeWeek([0, 0, 0, 0, 0, 0, 2])).toBe(2 << 12);
        expect(encodeWeek([1, 1, 1, 1, 1, 1, 1])).toBe(0b01010101010101);
        expect(encodeWeek([2, 2, 2, 2, 2, 2, 2])).toBe(0b10101010101010);
    });

    it('a week with no day marked is null, never 0', () => {
        expect(encodeWeek([0, 0, 0, 0, 0, 0, 0])).toBeNull();
    });

    it('round-trips every one of the 3^7 weeks', () => {
        let checked = 0;
        for (let n = 0; n < 3 ** 7; n++) {
            const days: WeekDayState[] = [];
            let r = n;
            for (let i = 0; i < 7; i++) { days.push((r % 3) as WeekDayState); r = Math.floor(r / 3); }
            const enc = encodeWeek(days);
            if (n === 0) { expect(enc).toBeNull(); continue; }
            expect(enc).not.toBeNull();
            expect(isWeekDays(enc)).toBe(true);
            expect(decodeWeek(enc)).toEqual(days);
            checked++;
        }
        expect(checked).toBe(2186);
    });

    it('refuses to encode anything but seven 0 / 1 / 2 entries', () => {
        expect(() => encodeWeek([1, 0, 0, 0, 0, 0] as WeekDayState[])).toThrow(RangeError);
        expect(() => encodeWeek([1, 0, 0, 0, 0, 0, 0, 0] as WeekDayState[])).toThrow(RangeError);
        expect(() => encodeWeek([3, 0, 0, 0, 0, 0, 0] as unknown as WeekDayState[])).toThrow(RangeError);
        expect(() => encodeWeek([-1, 0, 0, 0, 0, 0, 0] as unknown as WeekDayState[])).toThrow(RangeError);
        expect(() => encodeWeek(null as unknown as WeekDayState[])).toThrow(RangeError);
    });

    it.each([null, 0, -1, 16384, 1.5, NaN, Infinity, 3, 3 << 12, 16383, '5' as unknown as number])(
        'decodes the unreadable value %j to seven empty days',
        (n) => expect(decodeWeek(n)).toEqual([0, 0, 0, 0, 0, 0, 0]),
    );

    it('isWeekDays admits only what the writer may store', () => {
        expect(isWeekDays(1)).toBe(true);
        expect(isWeekDays(10922)).toBe(true);
        for (const bad of [0, -1, 3, 3 << 12, 16383, 16384, 1.5, NaN, '5', null, undefined]) {
            expect(isWeekDays(bad), String(bad)).toBe(false);
        }
    });
});

describe('utcOffsetLabel', () => {
    const JAN = new Date('2026-01-15T12:00:00Z');
    const JUL = new Date('2026-07-15T12:00:00Z');

    it.each([
        ['UTC', JAN, 'UTC'],
        ['Etc/UTC', JUL, 'UTC'],
        ['Europe/London', JAN, 'UTC'],
        ['Europe/London', JUL, 'UTC+1'],
        ['Europe/Berlin', JUL, 'UTC+2'],
        ['America/New_York', JAN, 'UTC-5'],
        ['Asia/Kolkata', JAN, 'UTC+5:30'],
        ['Asia/Kathmandu', JAN, 'UTC+5:45'],
        ['America/St_Johns', JAN, 'UTC-3:30'],
        ['America/St_Johns', JUL, 'UTC-2:30'],
        ['Australia/Adelaide', JAN, 'UTC+10:30'],
        ['Pacific/Chatham', JAN, 'UTC+13:45'],
        ['Pacific/Kiritimati', JAN, 'UTC+14'],
    ] as const)('%s at %s is %s', (zone, at, label) => {
        expect(utcOffsetLabel(zone, at)).toBe(label);
    });

    it.each(['Mars/Olympus_Mons', 'Not a zone', '', '   '])('a zone Intl does not know (%j) is null', (zone) => {
        expect(utcOffsetLabel(zone, JAN)).toBeNull();
    });

    it('no zone is null, never the server\'s own offset', () => {
        expect(utcOffsetLabel(null, JAN)).toBeNull();
        expect(utcOffsetLabel(undefined, JAN)).toBeNull();
    });

    it('never throws, whatever it is handed', () => {
        expect(utcOffsetLabel('Europe/London', new Date('not a date'))).toBeNull();
        expect(utcOffsetLabel(42 as unknown as string, JAN)).toBeNull();
        expect(utcOffsetLabel('Europe/London', 'soon' as unknown as Date)).toBeNull();
    });
});

describe('projectProfile', () => {
    const NOW = new Date('2026-07-15T12:00:00Z');
    const ZONE = 'Europe/London';
    const row = (over: Partial<MemberProfileRow> = {}): MemberProfileRow => ({
        callsign: null, intro: null, intro_shown: false, week_days: null, week_note: null, week_shown: false, tz_shown: false,
        ...over,
    });
    const peer = (r: MemberProfileRow | null, timezone: string | null = ZONE) =>
        projectProfile(r, { self: false, timezone, now: NOW });
    const own = (r: MemberProfileRow | null, timezone: string | null = ZONE) =>
        projectProfile(r, { self: true, timezone, now: NOW });

    const FILLED_HIDDEN = row({ intro: 'Flies escort, most evenings.', week_days: 0b01010101010101, week_note: 'Evenings', tz_shown: false });
    const EMPTY_SHOWN = row({ intro_shown: true, week_shown: true, tz_shown: true });

    it('for anyone but the member, hidden, empty and no row at all are the same bytes: null', () => {
        const answers = [
            peer(null),
            peer(row()),
            peer(FILLED_HIDDEN),
            peer(EMPTY_SHOWN, null),
            peer(row({ intro: '   ', intro_shown: true, week_note: ' ', week_shown: true })),
            peer(row({ tz_shown: true }), 'Mars/Olympus_Mons'),
        ];
        for (const a of answers) expect(JSON.stringify(a)).toBe('null');
    });

    it('the same holds beside a callsign: hidden and empty both leave the callsign alone', () => {
        const withCall = (r: MemberProfileRow) => ({ ...r, callsign: 'Ace' });
        const bytes = [row(), FILLED_HIDDEN, EMPTY_SHOWN].map((r) => JSON.stringify(peer(withCall(r), r === EMPTY_SHOWN ? null : ZONE)));
        expect(new Set(bytes)).toEqual(new Set(['{"callsign":"Ace"}']));
    });

    it('the callsign is shown whenever it is set: it has no switch', () => {
        expect(peer(row({ callsign: 'Ace' }))).toEqual({ callsign: 'Ace' });
    });

    it('a switch is on only when it is exactly true', () => {
        const loose = row({ intro: 'Hello', intro_shown: 'true' as unknown as boolean, week_days: 1, week_shown: 1 as unknown as boolean, tz_shown: 'yes' as unknown as boolean });
        expect(peer(loose)).toBeNull();
    });

    it('each field shows when its switch is on and it holds something', () => {
        expect(peer(row({ intro: 'Hello', intro_shown: true }))).toEqual({ intro: 'Hello' });
        expect(peer(row({ week_days: 5, week_note: 'Evenings', week_shown: true })))
            .toEqual({ week: { days: [1, 1, 0, 0, 0, 0, 0], note: 'Evenings' } });
        expect(peer(row({ week_days: 5, week_shown: true }))).toEqual({ week: { days: [1, 1, 0, 0, 0, 0, 0] } });
        expect(peer(row({ week_note: 'Weekends', week_shown: true }))).toEqual({ week: { days: [0, 0, 0, 0, 0, 0, 0], note: 'Weekends' } });
        expect(peer(row({ tz_shown: true }))).toEqual({ utcOffset: 'UTC+1' });
    });

    it('keys come out in one fixed order, whatever the row', () => {
        const full = row({ tz_shown: true, week_shown: true, week_days: 1, intro_shown: true, intro: 'Hi', callsign: 'Ace' });
        expect(Object.keys(peer(full) ?? {})).toEqual(['callsign', 'intro', 'week', 'utcOffset']);
    });

    it('the member gets the switches, whether they have a zone, and the stored values', () => {
        expect(own(null)).toEqual({
            introShown: false, weekShown: false, tzShown: false, languagesShown: false, craftShown: false, hasTimezone: true,
            raw: { intro: null, weekDays: null, weekNote: null, languages: [], craft: null },
        });
        expect(own(null, null).hasTimezone).toBe(false);
        expect(own(null, 'Mars/Olympus_Mons').hasTimezone).toBe(false);

        const mine = own(row({ callsign: 'Ace', intro: 'Hello', week_days: 5, week_note: 'Evenings' }));
        expect(mine).toEqual({
            callsign: 'Ace',
            introShown: false, weekShown: false, tzShown: false, languagesShown: false, craftShown: false, hasTimezone: true,
            raw: { intro: 'Hello', weekDays: 5, weekNote: 'Evenings', languages: [], craft: null },
        });
    });

    it('the member\'s view keys are exactly what others see ("See it as others do")', () => {
        const rows = [
            row(),
            FILLED_HIDDEN,
            row({ callsign: 'Ace', intro: 'Hello', intro_shown: true, week_days: 5, week_shown: true, tz_shown: true }),
            row({ intro: 'Hello', intro_shown: true, tz_shown: true }),
        ];
        for (const r of rows) {
            const m = own(r);
            const asOthers = Object.fromEntries(
                (['callsign', 'intro', 'week', 'utcOffset'] as const).filter((k) => k in m).map((k) => [k, m[k]]),
            );
            expect(Object.keys(asOthers).length === 0 ? null : asOthers).toEqual(peer(r));
        }
    });

    it('the IANA zone is in no projection, self or not, shown or not', () => {
        const zones = ['Europe/London', 'Asia/Kolkata', 'America/St_Johns', 'Asia/Kathmandu', 'Mars/Olympus_Mons'];
        for (const zone of zones) {
            for (const tz_shown of [true, false]) {
                const r = row({ callsign: 'Ace', intro: 'Hi', intro_shown: true, tz_shown });
                for (const out of [peer(r, zone), own(r, zone)]) {
                    const json = JSON.stringify(out);
                    expect(json, zone).not.toContain(zone);
                    for (const piece of zone.split('/')) expect(json, zone).not.toContain(piece);
                }
            }
        }
        expect(own(row({ tz_shown: true }), 'Asia/Kolkata').utcOffset).toBe('UTC+5:30');
        expect(own(row({ tz_shown: false }), 'Asia/Kolkata').utcOffset).toBeUndefined();
    });
});

describe('the record\'s change vocabulary (012\'s CHECK lists)', () => {
    it('is exactly these lists', () => {
        // 'commendation' (a withdrawn award) appended last: 012's CHECK lists it in the same order.
        expect([...RECORD_EVENT_KINDS]).toEqual(['rank', 'unit', 'position', 'profile', 'commendation', 'away']);
        expect([...RECORD_EVENT_SEATS]).toEqual(['primary', 'secondary']);
        expect([...RECORD_EVENT_FIELDS]).toEqual(['callsign', 'intro', 'week_note', 'name', 'avatar', 'job_title', 'tenure_start', 'probation']);
        expect([...RECORD_EVENT_SOURCES]).toEqual(['admin', 'bulk', 'hr_transfer', 'hr_hire', 'discord_sync', 'profile_clear', 'self']);
        expect([...RECORD_EVENT_SYSTEM_ACTORS]).toEqual(['discord_roles', 'hr_transfer', 'hr_hire']);
        expect([...PROFILE_CLEAR_FIELDS]).toEqual(['callsign', 'intro', 'week_note']);
    });

    it('every clearable field is a record field, and the guards admit only their list', () => {
        for (const f of PROFILE_CLEAR_FIELDS) expect(isRecordEventField(f)).toBe(true);
        expect(isProfileClearField('intro')).toBe(true);
        expect(isProfileClearField('name')).toBe(false);
        expect(isProfileClearField('INTRO')).toBe(false);
        expect(isProfileClearField(1)).toBe(false);
        expect(isRecordEventField('reputation')).toBe(false);
    });
});
