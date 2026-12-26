// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { canOpenView } from '../lib/viewGates';
import { OPERATIONS_NAV, visibleTabSections } from '../lib/moduleNav';
import { ENTITY_VIEWS, formatAddress, linkTargetView, parseAddress } from '../lib/addressable';
import { SCREEN_REACH } from '../lib/support/screenReach';
import { eventCalendarFile, eventCalendarFileName, opCalendarFile, opCalendarFileName } from '../lib/opCalendarFile';
import type { ViewGateContext } from '../lib/navManifest';

// =============================================================================
// v16 Events EB: the nav, the address and the calendar file for events.
//   - Operations draws two tabs, the board and Events, on the view's own gate: a Client (by the system Client ROLE ID's tier)
//     and Operations off reach no tab and none of `operations`, `event-new` or `event-detail`;
//   - `?view=operations&tab=events` and `?view=event-detail&event=<uuid>` read and write back; the notice link opens the page;
//   - title, start, place, no end, no names; none for a cancelled event.
// =============================================================================

const ctxOf = (perms: string[], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: (p: string) => perms.includes(p),
    isClient: false,
    features: { operations: { enabled: true } } as ViewGateContext['features'],
    governmentsEnabled: false,
    ...extra,
});
const EVENT_VIEWS = ['operations', 'event-new', 'event-detail'];
const ID = 'AAAAAAAA-0000-4000-8000-000000000001';

describe('Events in the nav', () => {
    it('Operations has two tabs, the board and Events, each open to whoever opens Operations', () => {
        expect(OPERATIONS_NAV.sections.map((s) => [s.key, s.label])).toEqual([['board', 'Operations'], ['events', 'Events']]);
        expect(visibleTabSections('operations', ctxOf(['operations:view'])).map((s) => s.pages[0].key)).toEqual(['board', 'events']);
        for (const v of EVENT_VIEWS) expect(canOpenView(v, ctxOf(['operations:view'])), v).toBe(true);
    });

    it('a Client reaches no tab and no event view, whatever they hold', () => {
        const client = ctxOf(['operations:view', 'operations:create', 'operations:manage'], { isClient: true });
        expect(visibleTabSections('operations', client)).toEqual([]);
        for (const v of EVENT_VIEWS) expect(canOpenView(v, client), v).toBe(false);
    });

    it('Operations off (or no operations:view) reaches no tab and no event view', () => {
        const off = ctxOf(['operations:view', 'operations:create'], { features: { operations: { enabled: false } } as ViewGateContext['features'] });
        expect(visibleTabSections('operations', off)).toEqual([]);
        for (const v of EVENT_VIEWS) expect(canOpenView(v, off), v).toBe(false);
        for (const v of EVENT_VIEWS) expect(canOpenView(v, ctxOf(['operations:create'])), v).toBe(false);
    });

    it('both new views carry a reach class: an event\'s page by its relation, New event the reporter\'s alone', () => {
        expect(SCREEN_REACH['event-detail']).toEqual({ relation: 'event' });
        expect(SCREEN_REACH['event-new']).toBe('reporterOnly');
    });
});

describe('Events in the address', () => {
    it('Operations\' Events tab reads and writes back; the board is the bare view', () => {
        expect(parseAddress('?view=operations&tab=events')).toEqual({ view: 'operations', opsTab: 'events' });
        expect(parseAddress('?view=operations&tab=board')).toEqual({ view: 'operations' });
        expect(parseAddress('?view=operations&tab=nonsense')).toEqual({ view: 'operations' });
        expect(formatAddress('/', { view: 'operations', opsTab: 'events' })).toBe('/?view=operations&tab=events');
        expect(formatAddress('/', { view: 'operations', opsTab: 'board' })).toBe('/?view=operations');
        // Another view never carries it.
        expect(formatAddress('/', { view: 'roster', opsTab: 'events' })).toBe('/?view=roster');
    });

    it('an event is a record: its uuid lower-cased, its page the view; anything else is dropped', () => {
        expect(ENTITY_VIEWS.event).toBe('event-detail');
        const a = parseAddress(`?view=event-detail&event=${ID}`);
        expect(a.entity).toEqual({ kind: 'event', id: ID.toLowerCase() });
        expect(formatAddress('/', a)).toBe(`/?view=event-detail&event=${ID.toLowerCase()}`);
        expect(parseAddress('?view=event-detail&event=../../x').entity).toBeUndefined();
        expect(parseAddress('?view=event-detail&event=12').entity).toBeUndefined();
    });

    it('the notice link (lib/db/events.ts eventLink) opens the event page, behind its gate', () => {
        expect(linkTargetView(`?view=event-detail&event=${ID.toLowerCase()}`, 5)).toBe('event-detail');
    });
});

describe('The event\'s calendar file', () => {
    const NOW = Date.parse('2026-11-17T08:00:00Z');
    const ev = { id: ID.toLowerCase(), title: 'Pub night; bring a friend', startsAt: '2026-11-20T19:00:00.000Z', placeLabel: 'Area18, ArcCorp', cancelledAt: null };

    it('carries the title, the start and the place, no end and no names; a cancelled event makes none', () => {
        const file = eventCalendarFile(ev, 'https://lyra.myrsi.org/?view=event-detail&event=x', NOW) as string;
        const lines = file.split('\r\n');
        expect(lines).toEqual([
            'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MyRSI//Events//EN', 'BEGIN:VEVENT',
            `UID:${ID.toLowerCase()}@lyra.myrsi.org`, 'DTSTAMP:20261117T080000Z', `SEQUENCE:${Math.floor(NOW / 60_000)}`, 'DTSTART:20261120T190000Z',
            'SUMMARY:Pub night\\; bring a friend', 'LOCATION:Area18\\, ArcCorp', 'URL:https://lyra.myrsi.org/?view=event-detail&event=x',
            'END:VEVENT', 'END:VCALENDAR', '',
        ]);
        expect(eventCalendarFile({ ...ev, cancelledAt: '2026-11-18T00:00:00Z' }, 'https://x', NOW)).toBeNull();
        expect(eventCalendarFile({ ...ev, placeLabel: null }, 'https://x', NOW)).not.toContain('LOCATION');
        expect(eventCalendarFileName('Friday pub night!')).toBe('friday-pub-night.ics');
        expect(eventCalendarFileName('★')).toBe('event.ics');
    });

    it('the operation\'s file is byte for byte what made', () => {
        const op = { id: 'op-1', name: 'Night rescue', scheduledStart: '2026-09-16T20:00:00Z', scheduledEnd: '2026-09-16T22:00:00Z' };
        expect(opCalendarFile(op, 'https://lyra.myrsi.org/?view=operation-detail&operation=op-1', NOW)).toBe([
            'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MyRSI//Operations//EN', 'BEGIN:VEVENT', 'UID:op-1@lyra.myrsi.org',
            'DTSTAMP:20261117T080000Z', `SEQUENCE:${Math.floor(NOW / 60_000)}`, 'DTSTART:20260916T200000Z', 'DTEND:20260916T220000Z', 'SUMMARY:Night rescue',
            'URL:https://lyra.myrsi.org/?view=operation-detail&operation=op-1', 'END:VEVENT', 'END:VCALENDAR', '',
        ].join('\r\n'));
        expect(opCalendarFile({ ...op, scheduledStart: null, activeStartTime: '2026-09-16T21:00:00Z' }, 'https://x', NOW)).toContain('DTSTART:20260916T210000Z');
        expect(opCalendarFileName('★')).toBe('operation.ics');
    });
});
