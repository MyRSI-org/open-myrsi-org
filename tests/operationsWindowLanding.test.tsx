import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';

// =============================================================================
// How far the operations list reaches lands with the list (OperationsContext `operationsWindow`)
// =============================================================================
// The server sends `operationsWindow` beside `operations` (lib/db.ts getOperationsState). It lands only with the list it
// describes: a payload without the list leaves it alone, and a list without a usable window lands null (cannot tell), so
// the calendar's Your month never counts over a list it cannot vouch for.

const core = vi.hoisted(() => {
    const setters = new Map<string, (data: unknown) => void>();
    const value = {
        rpcAction: async () => null,
        registerSliceSetter: (key: string, fn: (data: unknown) => void) => { setters.set(key, fn); return () => { setters.delete(key); }; },
    };
    return { setters, value };
});
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => core.value }));

const { OperationsProvider, useOperations } = await import('../contexts/OperationsContext');

let seen: unknown = 'unset';
const Probe: React.FC = () => {
    const { operationsWindow } = useOperations();
    React.useEffect(() => { seen = operationsWindow; }, [operationsWindow]);
    return null;
};
const land = (data: unknown) => act(() => { for (const fn of core.setters.values()) fn(data); });

beforeEach(() => {
    seen = 'unset';
    render(<OperationsProvider><Probe /></OperationsProvider>);
});

describe('operationsWindow lands with the list', () => {
    it('null until a list lands; then the window it came with', async () => {
        expect(seen).toBeNull();
        await land({ operations: [], operationsWindow: { openBefore: 'all', closedFrom: '2026-08-01T00:00:00Z' } });
        expect(seen).toEqual({ openBefore: 'all', closedFrom: '2026-08-01T00:00:00Z' });
    });

    it('a payload without the list leaves it alone; a list without a usable window is null', async () => {
        await land({ operations: [], operationsWindow: { openBefore: 'all', closedFrom: 'all' } });
        await land({ users: [], operationsWindow: { openBefore: null, closedFrom: null } });
        expect(seen).toEqual({ openBefore: 'all', closedFrom: 'all' });
        await land({ operations: [] });
        expect(seen).toBeNull();
        await land({ operations: [], operationsWindow: { openBefore: 'everything', closedFrom: 'all' } });
        expect(seen).toBeNull();
    });
});
