import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import type { WeekAnswer, WeekKind } from '../lib/week/kinds';

// =============================================================================
// The page is not a place work is assigned. Through the real answer store, every control on the page is pressed (the scope,
// the weeks, every day, the facet and its choices, Try again, every row): the only call ever made is `week:read`, nothing else
// on the API is touched, and no act is drawn: no Take, Going, Vote, Answer, Book or Subscribe control, only the owed tag's
// word.
// =============================================================================

const OP = '0b0b0b0b-0000-4000-8000-000000000001';
const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    other: vi.fn(),
    openLink: vi.fn(),
    nav: { weekScope: 'mine' as 'mine' | 'unit' | 'org', weekOffset: 0, weekDay: null as string | null },
}));

vi.mock('../services/apiService', () => ({
    default: new Proxy({}, {
        get: (_t, key) => (key === 'rpc' ? (...a: unknown[]) => h.rpc(...a) : (...a: unknown[]) => h.other(key, ...a)),
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, roleId: 2, permissions: ['operations:view', 'user:view:roster', 'gov:view'], unit: { id: 3, name: 'Vanguard' } },
        hasPermission: (p: string) => ['operations:view', 'user:view:roster', 'gov:view'].includes(p),
    }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ myShift: null, clientRoleId: 9, memberById: new Map() }) }));
vi.mock('../contexts/SessionContext', () => ({ useFormatDate: () => ({ prefs: { dateFormat: 'iso_24h' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        ...h.nav,
        openWeek: (scope: 'mine' | 'unit' | 'org', offset: number, day: string | null) => { h.nav = { weekScope: scope, weekOffset: offset, weekDay: day }; },
        replaceWeek: (scope: 'mine' | 'unit' | 'org', offset: number, day: string | null) => { h.nav = { weekScope: scope, weekOffset: offset, weekDay: day }; },
        openMe: vi.fn(),
        setActiveView: vi.fn(),
    }),
}));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => h.openLink }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({
        hasPermission: (p: string) => ['operations:view', 'user:view:roster', 'gov:view'].includes(p), isClient: false,
        governmentsEnabled: true, features: new Proxy({}, { get: () => ({ enabled: true }) }),
    }),
}));

const WeekView = (await import('../components/views/week/WeekView')).default;

/** Band a answers with an operation the viewer owes an answer on and a vote they owe; band b fails. */
function answerFor(p: { scope: WeekAnswer['scope']; kinds: WeekKind[]; also?: string[] }): Promise<{ data: WeekAnswer }> {
    if (p.kinds.includes('booking')) return Promise.reject(Object.assign(new Error('boom'), { status: 500 }));
    const data: WeekAnswer = {
        zone: 'UTC', zoneSource: 'profile', from: '2026-11-23T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', scope: p.scope, unit: null,
        groups: p.kinds.filter((k) => k === 'operation' || k === 'government').map((kind) => ({
            kind, state: 'server' as const, more: false,
            rows: kind === 'operation'
                ? [{ kind, id: OP, title: 'Op Rusted Crown', sub: 'Your seat', at: '2026-11-25T10:00:00.000Z', endsAt: null, link: `?view=operation-detail&operation=${OP}`, mine: true }]
                : [{ kind, id: 'bill:7:voting_closes', title: 'Voting closes', sub: 'Salvage levy', at: '2026-11-25T13:59:00.000Z', endsAt: null, link: '?view=government&page=bills&bill=7', mine: true }],
        })),
    };
    if (p.also?.includes('owed')) data.owed = [{ link: `?view=operation-detail&operation=${OP}`, verb: 'Answer' }, { link: '?view=government&page=bills&bill=7', verb: 'Vote' }];
    if (p.also?.includes('free')) data.freeDays = 1;
    return Promise.resolve({ data });
}

const ACT = /^(take|going|maybe|can't|vote|answer|book|claim|accept|decline|join|sign up|i'm in|pass|subscribe|save|delete|remove|send)\b/i;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T02:00:00.000Z'));
    h.rpc.mockReset();
    h.rpc.mockImplementation((_action: string, p: { scope: WeekAnswer['scope']; kinds: WeekKind[]; also?: string[] }) => answerFor(p));
    h.other.mockReset();
    h.openLink.mockReset();
    h.nav = { weekScope: 'mine', weekOffset: 0, weekDay: null };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the week is read-only', () => {
    it('pressing every control on the page calls week:read alone and nothing else on the API', async () => {
        const { rerender } = render(<WeekView />);
        await screen.findByText('Op Rusted Crown');
        await screen.findByText("Part of the week couldn't be read.");
        // The owed tags are words on the rows, never controls.
        expect(screen.getByText('Answer').closest('button')?.getAttribute('data-week-link')).toBe('');
        expect(screen.getByText('Vote').tagName).not.toBe('BUTTON');

        // Each round: wait for the week on screen, then press every day, the facet and each of its choices, and every button
        // (the scopes, the weeks, Try again, the rows, the zone's link). The address moves with them, so the next round is
        // another scope or week, read again.
        for (let round = 0; round < 3; round++) {
            rerender(<WeekView />);
            const days = await screen.findByRole('radiogroup', { name: 'Days' });
            // The rows first: any other press re-renders onto the address it moved to.
            for (const b of document.querySelectorAll('[data-week-link]')) fireEvent.click(b);
            for (const r of within(days).getAllByRole('radio')) fireEvent.click(r);
            for (const b of screen.getAllByRole('button')) fireEvent.click(b);
            const facet = screen.queryByRole('button', { name: /Kinds/ });
            if (facet) {
                fireEvent.click(facet);
                for (const m of screen.queryAllByRole('menuitemradio')) fireEvent.click(m);
            }
            // The scopes last (the kit Segmented is a radio group of its own).
            for (const r of screen.getAllByRole('radio')) fireEvent.click(r);
        }
        await waitFor(() => expect(h.rpc.mock.calls.length).toBeGreaterThan(2));

        expect(h.other).not.toHaveBeenCalled();
        expect(new Set(h.rpc.mock.calls.map((c) => c[0]))).toEqual(new Set(['week:read']));
        expect(h.openLink).toHaveBeenCalled();
    });

    it('draws no act: no Take, Going, Vote, Answer, Book or Subscribe control', async () => {
        render(<WeekView />);
        await screen.findByText('Op Rusted Crown');
        const controls = [...screen.getAllByRole('button'), ...screen.queryAllByRole('link'), ...screen.queryAllByRole('menuitem')];
        for (const c of controls) {
            const name = (c.getAttribute('aria-label') ?? c.textContent ?? '').trim();
            expect(name, name).not.toMatch(ACT);
        }
        expect(screen.queryByText(/subscribe/i)).toBeNull();
    });
});
