import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';

// =============================================================================
// The context's three series wrappers: the right action and payload, then the list read again (the CRUD rule)
// =============================================================================

const core = vi.hoisted(() => {
    const value = {
        rpcAction: vi.fn(async () => ({ answered: true }) as unknown),
        registerSliceSetter: () => () => undefined,
    };
    return { value };
});
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => core.value }));

const { OperationsProvider, useOperations } = await import('../contexts/OperationsContext');

let ctx: ReturnType<typeof useOperations>;
const Probe: React.FC = () => {
    const value = useOperations();
    React.useEffect(() => { ctx = value; }, [value]);
    return null;
};
const refresh = vi.fn(async () => undefined);

beforeEach(() => {
    core.value.rpcAction.mockClear();
    refresh.mockClear();
    render(<OperationsProvider><Probe /></OperationsProvider>);
    act(() => { ctx.registerRefreshOperations(refresh); });
});
afterEach(cleanup);

describe('a series act re-reads the list before it answers', () => {
    it('make', async () => {
        await expect(ctx.makeSeries('op-1', { everyWeeks: 2, occurrences: 6, timeZone: 'Europe/London' })).resolves.toEqual({ answered: true });
        expect(core.value.rpcAction).toHaveBeenCalledWith('operation:make_series', { operationId: 'op-1', everyWeeks: 2, occurrences: 6, timeZone: 'Europe/London' });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('update, carrying the rev it compares', async () => {
        await expect(ctx.updateSeries('op-1', 4, { description: 'x' })).resolves.toEqual({ answered: true });
        expect(core.value.rpcAction).toHaveBeenCalledWith('operation:update_series', { operationId: 'op-1', rev: 4, updates: { description: 'x' } });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('stop', async () => {
        await expect(ctx.stopSeries('op-1')).resolves.toEqual({ answered: true });
        expect(core.value.rpcAction).toHaveBeenCalledWith('operation:stop_series', { operationId: 'op-1' });
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('a refusal reaches the caller in its words', async () => {
        core.value.rpcAction.mockRejectedValueOnce(new Error('This series changed while you were editing. Look again.'));
        await expect(ctx.updateSeries('op-1', 4, {})).rejects.toThrow('This series changed');
    });
});
