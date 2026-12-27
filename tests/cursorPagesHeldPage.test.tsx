import { describe, it, expect } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useCursorPages } from '../components/shared/ui/surface/useCursorPages';

describe('useCursorPages: a failed re-read stays on its own page', () => {
    it('page 3 (never re-read) does not say it could not be read again', async () => {
        let fail = false;
        const load = async (cursor: number | null) => {
            if (fail) throw new Error('offline');
            const at = cursor ?? 0;
            return { rows: [`r${at}`], next: at < 5 ? at + 1 : null };
        };
        const { result } = renderHook(() => useCursorPages<string, number>(load, 'k'));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        act(() => result.current.older());
        await waitFor(() => expect(result.current.page).toBe(2));
        act(() => result.current.older());
        await waitFor(() => expect(result.current.page).toBe(3));
        act(() => result.current.newer());
        expect(result.current.page).toBe(2);
        fail = true;
        act(() => result.current.refresh(true));
        await waitFor(() => expect(result.current.rereadFailed).toBe(true));
        act(() => result.current.older());
        expect(result.current.page).toBe(3);
        expect(result.current.rereadFailed).toBe(false);
        expect(result.current.status).toBe('ready');
    });
});

describe('useCursorPages: page 1 read again in place', () => {
    const held = async () => {
        const at = { fail: false, reads: 0 };
        const load = async () => {
            at.reads += 1;
            if (at.fail) throw new Error('offline');
            return { rows: [`read ${at.reads}`], next: null };
        };
        const { result } = renderHook(() => useCursorPages<string, number>(load, 'k'));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        at.fail = true;
        return { at, result };
    };

    it('by the reader, and failed: the rows stay, said as not read again, and Retry reads it', async () => {
        const { at, result } = await held();
        act(() => result.current.refresh(true));
        await waitFor(() => expect(result.current.status).toBe('error'));
        expect(result.current.rows).toEqual(['read 1']);
        expect(result.current.rereadFailed).toBe(true);
        at.fail = false;
        act(() => result.current.retry());
        await waitFor(() => expect(result.current.status).toBe('ready'));
        expect(result.current.rows).toEqual(['read 3']);
        expect(result.current.rereadFailed).toBe(false);
    });

    it('by a live signal, and failed: no rows, as when page 1 was never read', async () => {
        const { result } = await held();
        act(() => result.current.refresh());
        await waitFor(() => expect(result.current.status).toBe('error'));
        expect(result.current.rows).toEqual([]);
        expect(result.current.rereadFailed).toBe(false);
    });
});
