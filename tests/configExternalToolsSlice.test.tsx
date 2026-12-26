import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';

// =============================================================================
// ConfigContext's links slice. The server answers `externalToolsUnread` when it could not tell who may read the links. That must never
// touch a list held on screen, and only a real answer ends it. Driven through the REAL ConfigProvider against a mocked DataCore whose
// `registerSliceSetter` is captured, as DataCore's applyStateData calls it: every setter, for every payload.
// =============================================================================

const h = vi.hoisted(() => ({
    setters: new Map<string, (data: unknown) => void>(),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        rpcAction: vi.fn(),
        registerSliceSetter: (key: string, fn: (data: unknown) => void) => {
            h.setters.set(key, fn);
            return () => { h.setters.delete(key); };
        },
    }),
}));

const { ConfigProvider, useConfig } = await import('../contexts/ConfigContext');

function Probe() {
    const { externalTools, externalToolsUnread } = useConfig();
    return <output data-testid="links">{JSON.stringify({ ids: externalTools.map((t) => t.id), unread: externalToolsUnread })}</output>;
}

const apply = (data: unknown) => { act(() => { for (const fn of h.setters.values()) fn(data); }); };
const read = () => JSON.parse(screen.getByTestId('links').textContent ?? 'null');
const LIST = { externalTools: [{ id: 1, title: 'Erkul' }, { id: 2, title: 'Trade' }] };

beforeEach(() => {
    h.setters.clear();
    render(<ConfigProvider><Probe /></ConfigProvider>);
});
afterEach(cleanup);

describe('useConfig() and a could-not-tell', () => {
    it('a list held stays when the refresh could not tell, and it says so', () => {
        apply(LIST);
        expect(read()).toEqual({ ids: [1, 2], unread: false });
        apply({ externalToolsUnread: true });
        expect(read()).toEqual({ ids: [1, 2], unread: true });
    });

    it('the marker wins over an empty list riding with it: a held list is never overwritten by a could-not-tell', () => {
        apply(LIST);
        apply({ externalTools: [], externalToolsUnread: true });
        expect(read()).toEqual({ ids: [1, 2], unread: true });
    });

    it('nothing held stays nothing, and says it could not tell', () => {
        apply({ externalToolsUnread: true });
        expect(read()).toEqual({ ids: [], unread: true });
    });

    it('a real answer ends it, a real empty included', () => {
        apply({ externalToolsUnread: true });
        apply(LIST);
        expect(read()).toEqual({ ids: [1, 2], unread: false });
        apply({ externalToolsUnread: true });
        apply({ externalTools: [] });
        expect(read()).toEqual({ ids: [], unread: false });
    });

    it('a payload about something else changes neither', () => {
        apply(LIST);
        apply({ externalToolsUnread: true });
        apply({ brandingConfig: { name: 'x' } });
        expect(read()).toEqual({ ids: [1, 2], unread: true });
    });
});
