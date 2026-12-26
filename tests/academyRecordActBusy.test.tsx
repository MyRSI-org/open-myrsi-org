import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

// =============================================================================
// Sweep: the Academy record screens write one at a time (useRecordAct). A press that lands while another write is still
// going through sends nothing and is said in words, never dropped silently.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast }) }));

const { useRecordAct, ONE_AT_A_TIME } = await import('../components/views/academy/record/useRecordAct');

beforeEach(() => {
    h.rpc.mockReset();
    h.toast.mockReset();
});

describe('useRecordAct: one write at a time, said', () => {
    it('a second press while the first is in flight sends nothing and says so; the first still lands', async () => {
        let release: (v: unknown) => void = () => undefined;
        h.rpc.mockImplementationOnce(() => new Promise((r) => { release = r; }));
        const reload = vi.fn();
        const { result } = renderHook(() => useRecordAct(reload));
        let first: Promise<boolean> = Promise.resolve(false);
        act(() => { first = result.current.run('save', 'academy:save_lesson_note', { lessonId: 1, body: 'x' }, 'Note saved.'); });
        let second = true;
        await act(async () => { second = await result.current.run('delete', 'academy:delete_lesson_note', { lessonId: 1 }, 'Note deleted.'); });
        expect(second).toBe(false);
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.toast).toHaveBeenCalledWith(ONE_AT_A_TIME, null, '', { variant: 'info' });
        await act(async () => { release(undefined); expect(await first).toBe(true); });
        expect(h.toast).toHaveBeenLastCalledWith('Note saved.', null, '', { variant: 'success' });
        expect(reload).toHaveBeenCalledTimes(1);
    });
});
