import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

// =============================================================================
// Eight recents on the device (hooks/useSearchRecents.ts). Eight, oldest out, Clear; at rest a kind and an id, nothing else;
// per org and member; on open ONE re-check, rows drawn only from its answer: a record no longer readable is gone with no
// sentence, and a failed check draws none and says so.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { rpc: (...a: unknown[]) => h.rpc(...a) } }));

import {
    addSearchRecent, clearSearchRecents, landRecheckAnswer, readRecents, recentsKey, recentsScopeOf, useSearchRecents, RECENTS_MAX,
    type RecentsScope,
} from '../hooks/useSearchRecents';

import { SEARCH_KINDS, isSearchedKind } from '../lib/search/kinds';

const A: RecentsScope = { organizationId: 'org-1', memberId: 10 };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const member = (id: number) => ({ kind: 'member', id: String(id) });
const recordOf = (kind: string, id: string, title = `Title ${id}`) => ({ kind, id, title, sub: '', link: kind === 'member' ? `?view=member-record&member=${id}` : `?view=wiki&page=${id}` });

beforeEach(() => {
    localStorage.clear();
    h.rpc.mockReset();
    vi.restoreAllMocks();
});

describe('eight, oldest out, once each, Clear', () => {
    it('the ninth pushes out the first; a record opened again moves to the front once', () => {
        for (let i = 1; i <= 9; i++) addSearchRecent(A, member(i));
        expect(readRecents(A).map((r) => r.id)).toEqual(['9', '8', '7', '6', '5', '4', '3', '2']);
        expect(RECENTS_MAX).toBe(8);
        addSearchRecent(A, member(4));
        expect(readRecents(A).map((r) => r.id)).toEqual(['4', '9', '8', '7', '6', '5', '3', '2']);
    });

    it('Clear empties the device and the rows', async () => {
        addSearchRecent(A, member(1));
        h.rpc.mockResolvedValue({ data: { records: [recordOf('member', '1')], failed: [] } });
        const { result } = renderHook(() => useSearchRecents(A, true));
        await waitFor(() => expect(result.current.records).toHaveLength(1));
        act(() => result.current.clear());
        expect(result.current.records).toEqual([]);
        expect(localStorage.getItem(recentsKey(A))).toBeNull();
        expect(readRecents(A)).toEqual([]);
    });
});

describe('nothing but ids at rest', () => {
    it('a hit opened from Search leaves its kind and id, never its title, link, term or anything else', () => {
        addSearchRecent(A, { kind: 'report', id: uuid(7), title: 'Kestrel_Actual', sub: 'Person', link: `?view=intel&subject=${uuid(8)}&tab=record`, why: 'Exact match' } as never);
        const raw = localStorage.getItem(recentsKey(A)) ?? '';
        expect(JSON.parse(raw)).toEqual([{ kind: 'report', id: uuid(7) }]);
        expect(raw).not.toContain('Kestrel');
        expect(raw).not.toContain('intel');
    });

    it('a kind search does not read, or an id of the wrong shape, is never held; a tampered store is read as nothing it cannot name', () => {
        const unread = SEARCH_KINDS.find((k) => !isSearchedKind(k));
        if (unread) addSearchRecent(A, { kind: unread as never, id: '4' });
        addSearchRecent(A, { kind: 'hull', id: 'model-' });
        addSearchRecent(A, { kind: 'member', id: '../x' });
        expect(localStorage.getItem(recentsKey(A))).toBeNull();
        localStorage.setItem(recentsKey(A), JSON.stringify([{ kind: 'member', id: '5', title: 'Leaked' }, { kind: 'wiki', id: uuid(1) }, 'x']));
        expect(readRecents(A)).toEqual([{ kind: 'wiki', id: uuid(1) }]);
        localStorage.setItem(recentsKey(A), '{not json');
        expect(readRecents(A)).toEqual([]);
    });

    it('storage that throws is a list that is empty, never a crash', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
        expect(() => addSearchRecent(A, member(1))).not.toThrow();
        expect(readRecents(A)).toEqual([]);
        expect(() => clearSearchRecents(A)).not.toThrow();
    });
});

describe('per member, per org', () => {
    it("one member's recents are not another's, nor the same member's in another org", () => {
        addSearchRecent(A, member(1));
        expect(readRecents({ organizationId: 'org-1', memberId: 11 })).toEqual([]);
        expect(readRecents({ organizationId: 'org-2', memberId: 10 })).toEqual([]);
        expect(readRecents(A)).toEqual([{ kind: 'member', id: '1' }]);
        expect(recentsScopeOf({ id: 10, organizationId: 'org-1' })).toEqual(A);
        expect(recentsScopeOf({ organizationId: 'org-1' })).toBeNull();
        addSearchRecent(null, member(2));
        expect(readRecents(A)).toEqual([{ kind: 'member', id: '1' }]);
    });
});

describe('on open, one re-check, and rows only from its answer', () => {
    it('asks once with the ids alone; a record no longer readable is gone, with no sentence, from the rows and the device', async () => {
        addSearchRecent(A, { kind: 'wiki', id: uuid(3) });
        addSearchRecent(A, member(2));
        addSearchRecent(A, member(1));
        h.rpc.mockResolvedValue({ data: { records: [recordOf('member', '1', 'Mina Tran'), recordOf('wiki', uuid(3), 'Handbook')], failed: [] } });
        const { result } = renderHook(() => useSearchRecents(A, true));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenCalledWith('search:global', { recheck: [{ kind: 'member', id: '1' }, { kind: 'member', id: '2' }, { kind: 'wiki', id: uuid(3) }] });
        expect(result.current.records.map((r) => r.title)).toEqual(['Mina Tran', 'Handbook']);
        expect(result.current.partly).toBe(false);
        expect(readRecents(A).map((r) => r.id)).toEqual(['1', uuid(3)]);
    });

    it('a failed re-check draws none and keeps every id; a malformed answer is a failure too', async () => {
        addSearchRecent(A, member(1));
        h.rpc.mockRejectedValue(new Error('500'));
        const { result } = renderHook(() => useSearchRecents(A, true));
        await waitFor(() => expect(result.current.status).toBe('failed'));
        expect(result.current.records).toEqual([]);
        expect(readRecents(A)).toEqual([{ kind: 'member', id: '1' }]);

        h.rpc.mockResolvedValue({ data: { records: [{ kind: 'member', id: '1' }], failed: [] } });
        const again = renderHook(() => useSearchRecents(A, true));
        await waitFor(() => expect(again.result.current.status).toBe('failed'));
        expect(again.result.current.records).toEqual([]);
    });

    it('a kind that could not be checked draws none of its own and keeps them; the rest are drawn', async () => {
        addSearchRecent(A, { kind: 'wiki', id: uuid(3) });
        addSearchRecent(A, member(1));
        h.rpc.mockResolvedValue({ data: { records: [recordOf('member', '1')], failed: ['wiki'] } });
        const { result } = renderHook(() => useSearchRecents(A, true));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        expect(result.current.records.map((r) => r.id)).toEqual(['1']);
        expect(result.current.partly).toBe(true);
        expect(readRecents(A).map((r) => r.id)).toEqual(['1', uuid(3)]);
    });

    it('nothing is asked with nothing held, closed, or with no member', async () => {
        renderHook(() => useSearchRecents(A, true));
        addSearchRecent(A, member(1));
        renderHook(() => useSearchRecents(A, false));
        renderHook(() => useSearchRecents(null, true));
        await Promise.resolve();
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('the answer lands field by field: a record not asked, twice, or with a link that is not a record address is dropped', () => {
        const asked = [{ kind: 'member' as const, id: '1' }];
        expect(landRecheckAnswer({ records: [
            { ...recordOf('member', '1'), extra: 'x' }, recordOf('member', '1', 'Twice'), recordOf('member', '9'),
        ], failed: [] }, asked)).toEqual({ records: [recordOf('member', '1')], failed: [] });
        expect(landRecheckAnswer({ records: [{ ...recordOf('member', '1'), link: 'https://evil.example' }], failed: [] }, asked)).toEqual({ records: [], failed: [] });
        expect(landRecheckAnswer({ records: [], failed: ['ships'] }, asked)).toBeNull();
        expect(landRecheckAnswer(null, asked)).toBeNull();
    });
});
