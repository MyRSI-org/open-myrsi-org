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
