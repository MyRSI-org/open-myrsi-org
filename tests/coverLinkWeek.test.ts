// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { coverLink } from '../lib/db/dutyWatches';
import { parseAddress, formatAddress } from '../lib/addressable';
import { isNotificationLink } from '../lib/notificationSpine';
import { coverOffsetOf } from '../components/views/personnel/duty/coverModel';
import { weekGrid, weekAtOfInstant, instantOfWeekAt } from '../lib/dutyWatch';

// =============================================================================
// The gap notice opens the slot's OWN week, in the viewer's zone
// =============================================================================
// The gap and removal notices link to the cover (`coverLink`). It named the week by the UTC day of the slot's start,
// read at that day's UTC noon in the viewer's zone, so near a week's edge a viewer far from UTC opened the neighbouring
// week. It now names the start instant ('YYYY-MM-DDTHHMMZ', inside the notice link's alphabet), and the client opens
// the week that instant falls in for the viewer's zone. A link written before (the day form) still opens by its day.
// Each case runs the real link writer, the real address parser and the real week resolver the roster uses.

// Wednesday 21 October 2026, 12:00 UTC.
const NOW = Date.parse('2026-10-21T12:00:00Z');

/** The week the roster opens for a notice about a slot starting at `startsAt`, for a viewer in `zone`. */
const openedWeek = (startsAt: string, zone: string) => {
    const link = coverLink(startsAt);
    const parsed = parseAddress(link);
    expect(parsed.view).toBe('roster');
    expect(parsed.rosterTab).toBe('cover');
    return coverOffsetOf(parsed.rosterWeek, zone, NOW);
};

/** The slot's start falls inside the week at `offset` in the zone. */
const holds = (offset: number, zone: string, startsAt: string) => {
    const grid = weekGrid(NOW, zone, offset);
    const at = Date.parse(startsAt);
    return !!grid && grid.startsAt <= at && at < grid.endsAt;
};

describe('a slot near a week\'s edge opens its own week', () => {
    it('UTC+10 (Brisbane): Monday 01:00 local is Sunday 15:00 UTC, and opens the week it starts, not the one before', () => {
        const zone = 'Australia/Brisbane';
        const startsAt = '2026-10-25T15:00:00.000Z';   // Monday 26 October, 01:00 in Brisbane
        expect(openedWeek(startsAt, zone)).toBe(1);
        expect(holds(1, zone, startsAt)).toBe(true);
    });

    it('UTC-8 (Pitcairn): Sunday 20:00 local is Monday 04:00 UTC, and opens the week it starts, not the one after', () => {
        const zone = 'Pacific/Pitcairn';
        const startsAt = '2026-10-26T04:00:00+00:00';  // Sunday 25 October, 20:00 at UTC-8 (as Postgres writes it)
        expect(openedWeek(startsAt, zone)).toBe(0);
        expect(holds(0, zone, startsAt)).toBe(true);
    });

    it.each(['UTC', 'Europe/London', 'Australia/Brisbane', 'Pacific/Pitcairn', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
        'in %s every slot start across the cover\'s weeks opens the week holding it', (zone) => {
            for (let h = -24 * 7 * 3; h <= 24 * 7 * 3; h += 5) {
                const startsAt = new Date(NOW + h * 3_600_000).toISOString();
                const offset = openedWeek(startsAt, zone);
                expect(holds(offset, zone, startsAt), `${startsAt} in ${zone}`).toBe(true);
            }
        },
    );
});

describe('the link', () => {
    it('stays inside the notice link alphabet (notify() drops any other) and round-trips the address', () => {
        const link = coverLink('2026-10-25T15:00:00.000Z');
        expect(link).toBe('?view=roster&tab=cover&week=2026-10-25T1500Z');
        expect(isNotificationLink(link)).toBe(true);
        expect(parseAddress(link)).toEqual({ view: 'roster', rosterTab: 'cover', rosterWeek: '2026-10-25T1500Z' });
        expect(formatAddress('/', parseAddress(link))).toBe(`/${link}`);
        expect(coverLink('not a time')).toBe('roster');
    });

    it('the instant form is a real minute; anything else is no week', () => {
        expect(weekAtOfInstant('2026-10-25T15:00:59.999Z')).toBe('2026-10-25T1500Z');
        expect(instantOfWeekAt('2026-10-25T1500Z')).toBe(Date.parse('2026-10-25T15:00:00Z'));
        for (const bad of ['2026-10-25T2400Z', '2026-10-25T1560Z', '2026-02-30T1000Z', '2026-10-25T15:00Z', '2026-10-25T1500', 42]) {
            expect(instantOfWeekAt(bad)).toBeNull();
        }
        expect(parseAddress('?view=roster&tab=cover&week=2026-02-30T1000Z')).toEqual({ view: 'roster', rosterTab: 'cover' });
    });

    it('an old link (the day form) still opens by its day', () => {
        const parsed = parseAddress('?view=roster&tab=cover&week=2026-10-29');
        expect(parsed.rosterWeek).toBe('2026-10-29');
        expect(coverOffsetOf(parsed.rosterWeek, 'UTC', NOW)).toBe(1);
    });
});
