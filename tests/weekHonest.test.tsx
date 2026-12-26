import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, act } from '@testing-library/react';
import type { WeekView as WeekAnswerView } from '../hooks/useWeek';
import type { WeekGroup, WeekKind, WeekRow } from '../lib/week/kinds';
import type { User } from '../types';

// =============================================================================
// The page says only what it knows.
//   - a failed kind: the rows that came, the banner naming it with Try again, never "Nothing on", no count, empty days hatched;
//   - a partial kind: its rows, a floor ("At least N"), one line at the day's foot; a failed call whose kinds cannot be named
//     says part of the week; a band still out draws skeletons and no count;
//   - `owed: null` tags nothing and says nothing owed; a kind not in the answer (off, or not this viewer's) is absent;
//   - the whole read failed: the could-not-load panel, the server's words (a 429 its own);
//   - a row is a link only where it opens; a classified row is marked for the report picture; Tight and You said free in Mine
//     only; the zone in words; the strip a radio group the arrows walk.
// =============================================================================

const ZONE = 'Australia/Brisbane';
const FROM = '2026-11-22T14:00:00.000Z'; // Monday 23 November 00:00 in Brisbane
const OP = '0b0b0b0b-0000-4000-8000-000000000001';

const h = vi.hoisted(() => ({
    view: null as unknown,
    retry: vi.fn(),
    openLink: vi.fn(),
    openWeek: vi.fn(),
    replaceWeek: vi.fn(),
    openMe: vi.fn(),
    scope: 'mine' as 'mine' | 'unit' | 'org',
    day: null as string | null,
    perms: new Set<string>(),
    roster: new Map<number, unknown>(),
}));

vi.mock('../hooks/useWeek', () => ({ useWeek: () => ({ ...(h.view as object), retry: h.retry }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, unit: { id: 3, name: 'Vanguard' } }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        weekScope: h.scope, weekOffset: 0, weekDay: h.day, openWeek: h.openWeek, replaceWeek: h.replaceWeek, openMe: h.openMe,
        setActiveView: vi.fn(),
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: h.roster }) }));
vi.mock('../contexts/SessionContext', () => ({ useFormatDate: () => ({ prefs: { dateFormat: 'iso_24h' } }) }));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.openLink }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({
        hasPermission: (p: string) => h.perms.has(p), isClient: false, governmentsEnabled: true,
        features: new Proxy({}, { get: () => ({ enabled: true }) }),
    }),
}));

const WeekView = (await import('../components/views/week/WeekView')).default;
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');

const row = (over: Partial<WeekRow> & Pick<WeekRow, 'kind' | 'id' | 'at'>): WeekRow => ({
    title: 'A thing', sub: 'One sentence.', endsAt: null, link: `?view=operation-detail&operation=${OP}`, mine: true, ...over,
});
/** Wednesday 25 November in Brisbane: the op at 20:00, a run 18:30 to 19:45 (Tight with it), the era at 09:00. */
const OP_ROW = row({ kind: 'operation', id: OP, at: '2026-11-25T10:00:00.000Z', title: 'Op Rusted Crown', sub: 'Your seat: Albatross, pilot', status: 'Planned', classified: true, people: [11] });
const RUN_ROW = row({ kind: 'run', id: 'run-4', at: '2026-11-25T08:30:00.000Z', endsAt: '2026-11-25T09:45:00.000Z', title: 'Salvage Basics, run 4', link: '?view=academy' });
const ERA_ROW = row({ kind: 'era', id: 'era-4', at: '2026-11-24T23:00:00.000Z', title: 'Era 4 began: Pyro', link: '?view=logistics-era', mine: false });
const WATCH_ROW = row({ kind: 'watch', id: 'w-1', at: '2026-11-23T12:00:00.000Z', endsAt: '2026-11-24T02:00:00.000Z', title: 'Night watch', link: '?view=roster&tab=cover' });

const group = (kind: WeekKind, rows: WeekRow[], state: WeekGroup['state'] = 'server'): WeekGroup => ({ kind, state, rows, more: state === 'partial' });

function answered(groups: WeekGroup[], over: Partial<WeekAnswerView> = {}): WeekAnswerView {
    const standings = new Map(groups.map((g) => [g.kind, g.state] as const));
    return {
        scope: h.scope, offset: 0, phase: 'answered', zone: ZONE, zoneSource: 'profile', from: FROM, to: '2026-11-29T14:00:00.000Z',
        unit: h.scope === 'unit' ? { name: 'Vanguard' } : null, groups, standings, unnamedFailure: false, failedKinds: [],
        owed: h.scope === 'mine' ? [] : undefined, freeDays: h.scope === 'mine' ? 0 : undefined, problem: null, rateLimited: false,
        retrying: false, ...over,
    };
}

function draw(view: WeekAnswerView) {
    h.view = view;
    const roster = { ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map([[11, { id: 11, name: 'Kestrel' } as unknown as User]]) };
    return render(<MemberChipRosterContext value={roster}><WeekView /></MemberChipRosterContext>);
}

const cells = () => within(screen.getByRole('radiogroup', { name: 'Days' })).getAllByRole('radio');
const count = () => document.querySelector('[data-week-count]')?.textContent ?? null;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T02:00:00.000Z')); // Wednesday noon in Brisbane
    h.scope = 'mine';
    h.day = null;
    h.perms = new Set(['operations:view', 'academy:view', 'user:view:roster']);
    h.roster = new Map([[11, {}]]);
    h.retry.mockReset();
    h.openLink.mockReset();
    h.replaceWeek.mockReset();
    h.openMe.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('a failed kind', () => {
    it('draws the rows that came, names what did not answer with Try again for it, and never says empty or counts', () => {
        draw(answered([group('operation', [OP_ROW])], { failedKinds: ['booking', 'run'], standings: new Map([['operation', 'server'], ['booking', 'failed'], ['run', 'failed']]) }));
        const banner = document.querySelector('[data-week-failed]') as HTMLElement;
        expect(banner.textContent).toContain("Bookings and Academy runs couldn't be read.");
        fireEvent.click(within(banner).getByRole('button', { name: 'Try again' }));
        expect(h.retry).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Op Rusted Crown')).toBeTruthy();
        expect(count()).toBeNull();
        expect(screen.queryByText(/Nothing on/)).toBeNull();
        // The days with no row are Not known (hatched), never empty; the op's day is filled.
        const states = cells().map((c) => c.getAttribute('data-week-cell'));
        expect(states.filter((s) => s === 'empty')).toEqual([]);
        expect(states.filter((s) => s === 'unknown')).toHaveLength(6);
        expect(document.querySelector('[data-week-day="2026-11-25"]')?.getAttribute('data-week-cell')).toBe('filled');
    });

    it('a day with no rows while a kind failed says Not known, not Nothing on', () => {
        h.day = '2026-11-27';
        draw(answered([group('operation', [OP_ROW])], { failedKinds: ['run'], standings: new Map([['operation', 'server'], ['run', 'failed']]) }));
        expect(document.querySelector('[data-week-none]')?.textContent).toBe('Not known.');
    });

    it("a first read's failed band, its kinds unnamed, is part of the week: no count, no Nothing on", () => {
        h.day = '2026-11-27';
        draw(answered([group('operation', [OP_ROW])], { unnamedFailure: true }));
        expect(document.querySelector('[data-week-failed]')?.textContent).toContain("Part of the week couldn't be read.");
        expect(count()).toBeNull();
        expect(document.querySelector('[data-week-none]')?.textContent).toBe('Not known.');
    });
});

describe('a partial kind', () => {
    it('draws its rows, counts a floor and says so at the day\'s foot', () => {
        draw(answered([group('operation', [OP_ROW], 'partial'), group('run', [RUN_ROW])]));
        expect(count()).toBe('At least 2 things touch you');
        const foot = document.querySelector('[data-week-partial]') as HTMLElement;
        expect(foot.textContent).toContain('More operations this week than shown.');
        fireEvent.click(within(foot).getByRole('button', { name: 'Open Operations' }));
        expect(h.openLink).toHaveBeenCalledWith('?view=operations');
        expect(cells().filter((c) => c.getAttribute('data-week-cell') === 'unknown')).toHaveLength(6);
    });

    it('the foot\'s partial events open the Events tab', () => {
        h.scope = 'org';
        h.day = '2026-11-25';
        draw(answered([group('event', [row({ kind: 'event', id: 'ev-1', at: '2026-11-25T10:00:00.000Z', link: '?view=operations&tab=events' })], 'partial')]));
        const foot = document.querySelector('[data-week-partial]') as HTMLElement;
        expect(foot.textContent).toContain('More events this week than shown.');
        fireEvent.click(within(foot).getByRole('button', { name: 'Open Events' }));
        expect(h.openLink).toHaveBeenCalledWith('?view=operations&tab=events');
    });

    it('the foot offers no module page the viewer cannot open: the words alone', () => {
        h.perms = new Set(['academy:view']);
        draw(answered([group('operation', [OP_ROW], 'partial'), group('run', [RUN_ROW])]));
        const foot = document.querySelector('[data-week-partial]') as HTMLElement;
        expect(foot.textContent).toContain('More operations this week than shown.');
        expect(within(foot).queryByRole('button')).toBeNull();
    });

    it('a whole read counts exactly, in each scope\'s words', () => {
        draw(answered([group('operation', [OP_ROW]), group('run', [RUN_ROW])]));
        expect(count()).toBe('2 things touch you');
        cleanup();
        h.scope = 'org';
        draw(answered([group('operation', [OP_ROW])]));
        expect(count()).toBe('1 thing');
    });

    it('a band still out: no count, skeleton rows, its days loading', () => {
        h.day = '2026-11-27';
        draw(answered([group('operation', [OP_ROW])], { standings: new Map([['operation', 'server'], ['booking', 'pending']]) }));
        expect(count()).toBeNull();
        expect(document.querySelector('[data-week-skeleton]')).not.toBeNull();
        expect(document.querySelector('[data-week-none]')).toBeNull();
        expect(document.querySelector('[data-week-day="2026-11-27"]')?.getAttribute('data-week-cell')).toBe('pending');
    });
});

describe('empty only when whole', () => {
    it('every kind whole and nothing all week: Mine says so; My unit names the unit; The org its own', () => {
        draw(answered([group('operation', [])]));
        expect(document.querySelector('[data-week-none]')?.textContent).toBe('Nothing on your week.');
        expect(cells().every((c) => c.getAttribute('data-week-cell') === 'empty')).toBe(true);
        expect(count()).toBeNull();
        cleanup();
        h.scope = 'unit';
        draw(answered([group('operation', [])]));
        expect(document.querySelector('[data-week-none]')?.textContent).toBe('Nothing for Vanguard this week.');
        cleanup();
        h.scope = 'org';
        draw(answered([group('operation', [])]));
        expect(document.querySelector('[data-week-none]')?.textContent).toBe('Nothing on this week.');
    });

    it('a quiet day in a busy week is Nothing on.', () => {
        h.day = '2026-11-27';
        draw(answered([group('operation', [OP_ROW])]));
        expect(document.querySelector('[data-week-none]')?.textContent).toBe('Nothing on.');
    });
});

describe('what is not known is not said', () => {
    it('owed: null tags nothing and says nothing owed', () => {
        draw(answered([group('operation', [OP_ROW])], { owed: null }));
        expect(document.querySelector('[data-week-tag="owed"]')).toBeNull();
        expect(screen.queryByText(/owed/i)).toBeNull();
    });

    it('an owed row on the record tags it with its verb, in the accent', () => {
        draw(answered([group('operation', [OP_ROW])], { owed: [{ link: `?view=operation-detail&operation=${OP}&tab=seats`, verb: 'Answer' }] }));
        expect(document.querySelector('[data-week-tag="owed"]')?.textContent).toBe('Answer');
    });

    it('a kind not in the answer (off, or not this viewer\'s) is absent: no row, no facet choice, no banner', () => {
        draw(answered([group('operation', [OP_ROW]), group('run', [RUN_ROW])]));
        expect(document.querySelector('[data-week-row="booking"]')).toBeNull();
        expect(screen.queryByText(/Bookings/)).toBeNull();
        expect(document.querySelector('[data-week-failed]')).toBeNull();
    });
});

describe('the whole read', () => {
    it('failed: the could-not-load panel with Try again', () => {
        draw({ ...answered([]), phase: 'failed', zone: null, zoneSource: null, from: null, to: null });
        const panel = document.querySelector('[data-week-unreadable]') as HTMLElement;
        expect(panel.textContent).toContain("Your week couldn't be read.");
        fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
        expect(h.retry).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('radiogroup', { name: 'Days' })).toBeNull();
    });

    it('a 429 says its own words', () => {
        draw({ ...answered([]), phase: 'failed', zone: null, zoneSource: null, from: null, to: null, rateLimited: true, problem: 'Too many reads of the week in a minute. Wait a moment, then try again.' });
        expect(document.querySelector('[data-week-unreadable]')?.textContent).toContain('Too many reads of the week in a minute.');
    });

    it('the first load: a skeleton strip and three skeleton rows', () => {
        draw({ ...answered([]), phase: 'loading', zone: null, zoneSource: null, from: null, to: null });
        expect(document.querySelector('[data-week-first-load]')).not.toBeNull();
        expect(screen.queryByRole('radiogroup', { name: 'Days' })).toBeNull();
    });
});

describe('the rows', () => {
    it('a row is a link only where it opens (the era page shut to this viewer is text); a link opens through the spine', () => {
        h.day = '2026-11-25';
        draw(answered([group('operation', [OP_ROW]), group('era', [ERA_ROW]), group('run', [RUN_ROW])]));
        const op = document.querySelector('[data-week-row="operation"]') as HTMLElement;
        const era = document.querySelector('[data-week-row="era"]') as HTMLElement;
        expect(era.querySelector('button')).toBeNull();
        expect(era.querySelector('[data-week-text]')).not.toBeNull();
        fireEvent.click(op.querySelector('button') as HTMLElement);
        expect(h.openLink).toHaveBeenCalledWith(OP_ROW.link);
    });

    it('a classified row wraps its title for the report picture; its people are MemberChips; its module chip says its word', () => {
        h.day = '2026-11-25';
        draw(answered([group('operation', [OP_ROW])]));
        const op = document.querySelector('[data-week-row="operation"]') as HTMLElement;
        const marked = op.querySelector('[data-capture="classified"]') as HTMLElement;
        expect(marked.textContent).toContain('Op Rusted Crown');
        expect(op.querySelector('[data-member-chip]')?.textContent).toContain('Kestrel');
        expect(op.querySelector('[data-week-module="operation"]')?.textContent).toBe('Operations');
        expect(op.querySelector('[data-week-time]')?.textContent).toBe('20:00');
    });

    it('Tight: two of the viewer\'s own rows under 30 minutes apart, in Mine only', () => {
        h.day = '2026-11-25';
        draw(answered([group('operation', [OP_ROW]), group('run', [RUN_ROW])]));
        expect(document.querySelectorAll('[data-week-tag="tight"]')).toHaveLength(2);
        cleanup();
        h.scope = 'org';
        draw(answered([group('operation', [OP_ROW]), group('run', [RUN_ROW])]));
        expect(document.querySelectorAll('[data-week-tag="tight"]')).toHaveLength(0);
        expect(document.querySelector('[data-week-tag="status"]')?.textContent).toBe('Planned');
    });

    it('a span from an earlier day reads "until" its end', () => {
        h.day = '2026-11-24';
        draw(answered([group('watch', [WATCH_ROW])]));
        expect(document.querySelector('[data-week-row="watch"] [data-week-time]')?.textContent).toBe('until Tue 12:00');
    });

    it('the Kinds facet filters the drawn rows and offers only the kinds read', async () => {
        h.day = '2026-11-25';
        draw(answered([group('operation', [OP_ROW]), group('run', [RUN_ROW])]));
        fireEvent.click(screen.getByRole('button', { name: /Kinds/ }));
        const choices = screen.getAllByRole('menuitemradio').map((m) => m.textContent);
        expect(choices).toEqual(['All', 'Operations', 'Academy runs']);
        fireEvent.click(screen.getByRole('menuitemradio', { name: 'Academy runs' }));
        expect(document.querySelector('[data-week-row="operation"]')).toBeNull();
        expect(document.querySelector('[data-week-row="run"]')).not.toBeNull();
        expect(count()).toBe('1 thing touches you');
    });
});

describe('Mine and the rest', () => {
    it('You said free in Mine only, absent when nothing is declared', () => {
        draw(answered([group('operation', [])], { freeDays: 1 | (2 << 10) }));
        expect(document.querySelector('[data-week-free]')?.getAttribute('aria-label')).toBe('You said free: Monday usually, Saturday sometimes');
        cleanup();
        draw(answered([group('operation', [])], { freeDays: 0 }));
        expect(document.querySelector('[data-week-free]')).toBeNull();
        cleanup();
        h.scope = 'org';
        draw(answered([group('operation', [])], { freeDays: 1 }));
        expect(document.querySelector('[data-week-free]')).toBeNull();
    });

    it('My unit names the kinds it does not sort by unit', () => {
        h.scope = 'unit';
        draw(answered([group('operation', [OP_ROW])]));
        expect(document.querySelector('[data-week-unit-line]')?.textContent).toMatch(/^Not sorted by unit: shifts, Government, eras, bookings/);
    });
});

describe('today', () => {
    it('moves past midnight while the page is open: the next day is today and, with no day picked, the chosen one', () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(new Date('2026-11-25T13:59:30.000Z')); // Wednesday 23:59:30 in Brisbane
        draw(answered([group('operation', [OP_ROW])]));
        expect(document.querySelector('[data-week-today]')?.closest('[data-week-day]')?.getAttribute('data-week-day')).toBe('2026-11-25');
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(document.querySelector('[data-week-today]')?.closest('[data-week-day]')?.getAttribute('data-week-day')).toBe('2026-11-26');
        expect(document.querySelector('#week-day-heading')?.textContent).toBe('Thursday 26 November');
    });
});

describe('the zone and the strip', () => {
    it('the zone in words; from the device it offers the profile', () => {
        draw(answered([group('operation', [])]));
        expect(document.querySelector('[data-week-zone]')?.textContent).toBe('Your time: Australia/Brisbane, UTC+10');
        cleanup();
        draw(answered([group('operation', [])], { zoneSource: 'device' }));
        expect(document.querySelector('[data-week-zone]')?.textContent).toContain("This device's time: Australia/Brisbane, UTC+10");
        fireEvent.click(screen.getByRole('button', { name: 'Set yours in your profile' }));
        expect(h.openMe).toHaveBeenCalledWith('settings');
        cleanup();
        draw(answered([group('operation', [])], { zone: 'UTC', zoneSource: 'utc', from: '2026-11-23T00:00:00.000Z' }));
        expect(document.querySelector('[data-week-zone]')?.textContent).toContain('Times in UTC');
    });

    it('one tab stop on the chosen day (today); the arrows pick the next day in place', () => {
        draw(answered([group('operation', [OP_ROW])]));
        const radios = cells();
        expect(screen.getByRole('radiogroup', { name: 'Days' })).toBeTruthy();
        expect(radios.map((r) => r.tabIndex)).toEqual([-1, -1, 0, -1, -1, -1, -1]);
        expect(radios[2].getAttribute('aria-checked')).toBe('true');
        expect(radios[2].getAttribute('aria-label')).toContain('Wednesday 25 November, today');
        fireEvent.keyDown(radios[2], { key: 'ArrowRight' });
        expect(h.replaceWeek).toHaveBeenLastCalledWith('mine', 0, '2026-11-26');
        fireEvent.keyDown(radios[2], { key: 'End' });
        expect(h.replaceWeek).toHaveBeenLastCalledWith('mine', 0, '2026-11-29');
        fireEvent.click(radios[0]);
        expect(h.replaceWeek).toHaveBeenLastCalledWith('mine', 0, '2026-11-23');
        expect(document.querySelector('#week-day-heading')?.textContent).toBe('Wednesday 25 November');
    });
});
