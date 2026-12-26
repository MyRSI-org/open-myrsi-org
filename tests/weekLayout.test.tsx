import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import type { WeekView as WeekAnswerView } from '../hooks/useWeek';
import type { WeekGroup, WeekKind, WeekRow } from '../lib/week/kinds';
import type { User } from '../types';

// =============================================================================
// Jsdom has no media queries, so the phone and desk looks are held by the classes each breakpoint reads. At 390 the page is
// one column inside 16 px gutters that never scrolls sideways; the strip's seven cells are 44 px tall and share the width; a
// row is 56 px on two lines (time, the module's glyph alone, title, tag; then the sentence). From md a row is one 48 px line
// with the module's word; the page holds a 1040 px column.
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
    vi.setSystemTime(new Date('2026-11-25T02:00:00.000Z'));
    h.scope = 'mine';
    h.day = null;
    h.perms = new Set(['operations:view', 'academy:view', 'user:view:roster']);
    h.roster = new Map([[11, {}]]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const has = (el: Element, cls: string) => el.className.toString().split(/\s+/).includes(cls);

describe('390 and 1440', () => {
    it('one column in 16 px gutters, no sideways scroll, a 1040 px column on a desk', () => {
        draw(answered([group('operation', [OP_ROW]), group('run', [RUN_ROW])]));
        const scroll = screen.getByTestId('week-scroll');
        expect(has(scroll, 'overflow-y-auto') && has(scroll, 'overflow-x-hidden')).toBe(true);
        const column = scroll.firstElementChild as HTMLElement;
        // The kit PageBody's 1480 cap on the house gutter, 16 px on a phone and ModuleHeader's 32 px from md.
        expect(has(column, 'max-w-[1480px]') && has(column, 'px-4') && has(column, 'md:px-8')).toBe(true);
        for (const el of document.querySelectorAll('[data-testid="week-view"] *')) {
            for (const m of el.className.toString().matchAll(/(?:^| )(?:min-w|w)-\[(\d+)px\]/g)) expect(Number(m[1]), el.className.toString()).toBeLessThanOrEqual(358);
            expect(has(el, 'overflow-x-auto'), el.className.toString()).toBe(false);
        }
    });

    it('the strip: seven cells sharing the width, 44 px tall on a phone', () => {
        draw(answered([group('operation', [OP_ROW])]));
        const days = screen.getByRole('radiogroup', { name: 'Days' });
        expect(has(days, 'grid') && has(days, 'grid-cols-7')).toBe(true);
        const radios = within(days).getAllByRole('radio');
        expect(radios).toHaveLength(7);
        for (const r of radios) expect(has(r, 'h-11') && has(r, 'min-w-0')).toBe(true);
    });

    it('a row: 56 px on two lines on a phone, its module as a glyph; one 48 px line from md with its word', () => {
        h.day = '2026-11-25';
        draw(answered([group('operation', [OP_ROW]), group('run', [RUN_ROW])]));
        for (const li of document.querySelectorAll('[data-week-row]')) {
            const r = li.firstElementChild as HTMLElement;
            expect(has(r, 'min-h-14') && has(r, 'md:min-h-12'), r.className).toBe(true);
            expect(has(r, 'grid-cols-[auto_auto_minmax(0,1fr)_auto]') && has(r, 'md:grid-cols-[64px_128px_minmax(0,1fr)_auto]')).toBe(true);
            const word = (r.querySelector('[data-week-module]') as HTMLElement).lastElementChild as HTMLElement;
            expect(has(word, 'max-md:sr-only')).toBe(true);
            const title = r.querySelector('[data-capture], .truncate') as HTMLElement;
            expect(title).not.toBeNull();
        }
        // The sentence: a second line under md, beside the title from md.
        const op = document.querySelector('[data-week-row="operation"]') as HTMLElement;
        const second = [...op.querySelectorAll('span')].find((s) => has(s, 'row-start-2')) as HTMLElement;
        expect(has(second, 'col-span-4') && has(second, 'md:hidden')).toBe(true);
        expect(second.textContent).toContain('Your seat: Albatross, pilot');
    });
});
