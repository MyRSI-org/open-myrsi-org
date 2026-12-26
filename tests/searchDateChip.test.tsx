import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import { typeTerm, type RpcCall } from './fixtures/searchPageWorld';
import { parseSearchQuery, searchSinceWords, withSearchSince } from '../lib/search/parseQuery';

// =============================================================================
// The phone's date chip. The chip and a typed `since:` are one state, the term: a window writes `since:<words>` the parse
// reads, Any time takes it out, a typed `since:` in other words shows as itself, and nothing else in the term moves. Under md
// only (the class is pinned; jsdom has no media queries, the 390 px look is the main session's).
// =============================================================================

const NOW = Date.UTC(2026, 10, 18, 12); // Wednesday 18 November 2026

describe('withSearchSince writes the token the parse reads', () => {
    it('adds since:<window> on the end, and the parse reads that window', () => {
        const q = withSearchSince('kestrel', 'this week', { zone: 'UTC', nowMs: NOW });
        expect(q).toBe('kestrel since:this week');
        const parsed = parseSearchQuery(q, { zone: 'UTC', nowMs: NOW });
        expect(parsed.ok && parsed.query.since).toBe('2026-11-16T00:00:00.000Z');
        expect(parsed.ok && parsed.query.words).toEqual(['kestrel']);
    });

    it('replaces the since: the parse read, with all its date words, and keeps type:, before: and a quoted since: as typed', () => {
        const raw = 'type:intel "since:march" kestrel since:12 sep 2025 before:today wreck';
        const q = withSearchSince(raw, 'this month', { zone: 'UTC', nowMs: NOW });
        expect(q).toBe('type:intel "since:march" kestrel before:today wreck since:this month');
        const parsed = parseSearchQuery(q, { zone: 'UTC', nowMs: NOW });
        expect(parsed.ok && parsed.query.since).toBe('2026-11-01T00:00:00.000Z');
        expect(parsed.ok && parsed.query.words).toEqual(['since:march', 'kestrel', 'wreck']);
    });

    it('Any time takes the since: out and nothing else; a since: that reads as no date is words, left alone', () => {
        expect(withSearchSince('kestrel since:last week', null, { zone: 'UTC', nowMs: NOW })).toBe('kestrel');
        expect(withSearchSince('kestrel since:blah', null, { zone: 'UTC', nowMs: NOW })).toBe('kestrel since:blah');
        expect(searchSinceWords('kestrel since:12 Sep', { zone: 'UTC', nowMs: NOW })).toBe('12 sep');
        expect(searchSinceWords('kestrel "since:12 sep"', { zone: 'UTC', nowMs: NOW })).toBeNull();
    });
});

const h = vi.hoisted(() => ({ calls: [] as RpcCall[] }));

vi.mock('../services/apiService', async () => {
    const { makeRpc: mk } = await import('./fixtures/searchPageWorld');
    return { default: { rpc: mk(h.calls, { bandC: 'record' }) } };
});
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => vi.fn() }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
    return { useAuth: () => ({ currentUser: { id: 99, timezone: 'UTC' }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: new Map() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn(), viewMemberProfile: vi.fn() }) }));

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;

const field = () => screen.getByRole('searchbox', { name: 'Search the org' }) as HTMLInputElement;
const when = () => screen.queryByRole('combobox', { name: 'When' }) as HTMLSelectElement | null;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {};
    h.calls.length = 0;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the date chip on the Search page (27l)', () => {
    it('is not drawn before a search, and is drawn under md only', async () => {
        render(<SearchProvider><SearchPage /></SearchProvider>);
        expect(when()).toBeNull();
        await typeTerm('kestrel');
        expect(when()?.value).toBe('');
        expect(screen.getByTestId('search-date-chip').className).toContain('md:hidden');
    });

    it('picking a window writes since: into the field and the search asks with it; Any time takes it out', async () => {
        render(<SearchProvider><SearchPage /></SearchProvider>);
        await typeTerm('kestrel');
        h.calls.length = 0;
        await act(async () => { fireEvent.change(when() as HTMLSelectElement, { target: { value: 'this week' } }); });
        expect(field().value).toBe('kestrel since:this week');
        await act(async () => { vi.advanceTimersByTime(600); });
        expect(h.calls.length).toBeGreaterThan(0);
        expect(h.calls.every((c) => c.payload.q === 'kestrel since:this week')).toBe(true);
        expect(when()?.value).toBe('this week');
        // The token is drawn as typed would be (SINCE).
        expect(screen.getByTestId('search-tokens').textContent).toContain('Since');

        await act(async () => { fireEvent.change(when() as HTMLSelectElement, { target: { value: '' } }); });
        expect(field().value).toBe('kestrel');
    });

    it('a since: typed in other words shows as itself, and a window picked replaces it', async () => {
        render(<SearchProvider><SearchPage /></SearchProvider>);
        await typeTerm('kestrel since:12 sep');
        expect(when()?.value).toBe('typed');
        expect(when()?.selectedOptions[0]?.textContent).toBe('Since 12 sep');
        await act(async () => { fireEvent.change(when() as HTMLSelectElement, { target: { value: 'today' } }); });
        expect(field().value).toBe('kestrel since:today');
    });
});
