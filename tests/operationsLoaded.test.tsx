import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';

// =============================================================================
// OperationsContext says whether a read LANDED the list
// =============================================================================
// The centre may say "No operations yet." only about a list a read landed. A boot or subset payload that
// carries `operations` lands it (operationsLoaded); one that carries the slice without it is a failed
// read (operationsUnavailable); a request that failed on the way lands nothing at all (fetchDataSubset
// logs and swallows it), so neither flag moves and the centre says it could not load.

const core = vi.hoisted(() => ({ setters: new Map<string, (data: unknown) => void>() }));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        rpcAction: vi.fn(async () => ({})),
        registerSliceSetter: (key: string, fn: (data: unknown) => void) => { core.setters.set(key, fn); return () => { core.setters.delete(key); }; },
    }),
}));

const { OperationsProvider, useOperations } = await import('../contexts/OperationsContext');

function Probe() {
    const { operations, operationsLoaded, operationsUnavailable, operationTemplates, operationTemplatesRead } = useOperations();
    return <span data-testid="state">{`${operations.length}|${operationsLoaded ? 'loaded' : 'not-loaded'}|${operationsUnavailable ? 'unavailable' : 'ok'}`}<i data-testid="templates">{`${operationTemplates.length}|${operationTemplatesRead}`}</i></span>;
}

const land = (data: unknown) => act(() => { core.setters.get('operations')?.(data); core.setters.get('operationTemplates')?.(data); });

describe('operationsLoaded', () => {
    it('is false until a read lands the list, true once one does — an empty list included', () => {
        render(<OperationsProvider><Probe /></OperationsProvider>);
        expect(screen.getByTestId('state')).toHaveTextContent('0|not-loaded|ok');
        // A payload about something else (`main`) says nothing about operations.
        land({ users: [] });
        expect(screen.getByTestId('state')).toHaveTextContent('0|not-loaded|ok');
        land({ operations: [], operationTemplates: [] });
        expect(screen.getByTestId('state')).toHaveTextContent('0|loaded|ok');
    });

    it('a read the server said failed (the slice without the list) is unavailable, and lands nothing', () => {
        render(<OperationsProvider><Probe /></OperationsProvider>);
        land({ operationTemplates: [] });
        expect(screen.getByTestId('state')).toHaveTextContent('0|not-loaded|unavailable');
        land({ operations: [{ id: 'a', status: 'Scheduled', type: 'PvE', name: 'OP A' }], operationTemplates: [] });
        expect(screen.getByTestId('state')).toHaveTextContent('1|loaded|ok');
    });

    it('a read the server said failed, its templates with it, is unavailable too (both omitted)', () => {
        render(<OperationsProvider><Probe /></OperationsProvider>);
        land({ operationsUnread: true });
        expect(screen.getByTestId('state')).toHaveTextContent('0|not-loaded|unavailable');
        expect(screen.getByTestId('templates')).toHaveTextContent('0|failed');
    });
});

describe('operationTemplatesRead: none is "No templates yet." only once they have landed', () => {
    it('reading, then failed when the slice came without them, then ok; a held list over a failed refresh stays', () => {
        render(<OperationsProvider><Probe /></OperationsProvider>);
        expect(screen.getByTestId('templates')).toHaveTextContent('0|reading');
        land({ users: [] });
        expect(screen.getByTestId('templates')).toHaveTextContent('0|reading');
        land({ operations: [] });
        expect(screen.getByTestId('templates')).toHaveTextContent('0|failed');
        land({ operations: [], operationTemplates: [{ id: 1, name: 'Convoy', payload: { phases: [] } }] });
        expect(screen.getByTestId('templates')).toHaveTextContent('1|ok');
        land({ operations: [] });
        expect(screen.getByTestId('templates')).toHaveTextContent('1|ok');
    });
});
