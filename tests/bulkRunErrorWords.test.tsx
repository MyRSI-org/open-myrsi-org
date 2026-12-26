import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, renderHook, act } from '@testing-library/react';
import BulkProgressDisplay from '../components/shared/BulkProgressDisplay';
import { useBulkProgress } from '../hooks/useBulkProgress';

describe('a bulk run that stops says so in words, for every bulk dialog', () => {
    it('the display never draws a bare Error: what was done of how many, and how many were not sent', () => {
        render(<BulkProgressDisplay state="error" processed={25} total={60} aggregate={{ updated: 20, skipped: 5 }} onCancel={() => undefined} error="x" />);
        expect(screen.getByRole('status')).toHaveTextContent('Updated 20 of 60. 35 were not sent.');
        expect(screen.getByRole('status').textContent).not.toMatch(/^\s*Error\s*$/);
    });

    it('a refusal keeps its words; a wire failure and a raw message never reach the screen', async () => {
        const { result } = renderHook(() => useBulkProgress<number>({ interChunkDelayMs: 0 }));
        await act(async () => { await result.current.run([1], async () => { throw new Error('Not allowed to do that.'); }); });
        expect(result.current.error).toBe('Not allowed to do that.');
        act(() => result.current.reset());
        await act(async () => { await result.current.run([1], async () => { throw new Error('RPC action hr:x failed: HTTP 502'); }); });
        expect(result.current.state).toBe('error');
        expect(result.current.error).toBe('The next batch did not go through.');
        act(() => result.current.reset());
        await act(async () => { await result.current.run([1], async () => { throw new Error(''); }); });
        expect(result.current.error).toBe('The next batch did not go through.');
    });
});
