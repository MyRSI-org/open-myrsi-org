import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';

// =============================================================================
// ConfigContext's `setupState` slice. The first-time-setup row rides the authed boot bundle and
// every `main` refetch as a settings key; the slice setter keeps it when a payload carries a row
// with a `startedAt` and leaves it alone otherwise — a subset that does not carry the settings
// blob (`hr`, `discord`, a detail fetch) must not clear what the last `main` established. Driven
// through the REAL ConfigProvider against a mocked DataCore whose `registerSliceSetter` is
// captured, exactly as DataContext's applyStateData would call it.
// =============================================================================

const h = vi.hoisted(() => ({
    setters: new Map<string, (data: unknown) => void>(),
    rpcAction: vi.fn(),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        rpcAction: h.rpcAction,
        registerSliceSetter: (key: string, fn: (data: unknown) => void) => {
            h.setters.set(key, fn);
            return () => { h.setters.delete(key); };
        },
    }),
}));

const { ConfigProvider, useConfig } = await import('../contexts/ConfigContext');

function Probe() {
    const { setupState } = useConfig();
    return <output data-testid="setup-state">{setupState ? JSON.stringify(setupState) : 'null'}</output>;
}

const apply = (data: unknown) => {
    act(() => { for (const fn of h.setters.values()) fn(data); });
};
const read = () => screen.getByTestId('setup-state').textContent;

beforeEach(() => { h.setters.clear(); });
afterEach(() => { cleanup(); });

describe('useConfig().setupState', () => {
    it('is null until a payload carries the row (a pre-v16 org stays null for ever)', () => {
        render(<ConfigProvider><Probe /></ConfigProvider>);
        expect(read()).toBe('null');
        expect(h.setters.has('setupState')).toBe(true);
        apply({ brandingConfig: { name: 'x' } });
        expect(read()).toBe('null');
    });

    it('takes the row from a payload that carries it — the boot bundle or a main refetch', () => {
        render(<ConfigProvider><Probe /></ConfigProvider>);
        apply({ setupState: { startedAt: '2026-09-22T10:00:00.000Z', fresh: true } });
        expect(JSON.parse(read() ?? 'null')).toEqual({ startedAt: '2026-09-22T10:00:00.000Z', fresh: true });
        apply({ setupState: { startedAt: '2026-09-22T10:00:00.000Z', completedAt: '2026-09-22T10:30:00.000Z', completedBy: 7, skipped: false, fresh: true } });
        expect(JSON.parse(read() ?? 'null').completedAt).toBe('2026-09-22T10:30:00.000Z');
    });

    it('a payload WITHOUT the key (hr, discord, a detail fetch) leaves the last row in place', () => {
        render(<ConfigProvider><Probe /></ConfigProvider>);
        apply({ setupState: { startedAt: 's', fresh: false } });
        apply({ hrConfig: {} });
        apply({ discordConfig: {} });
        expect(JSON.parse(read() ?? 'null')).toEqual({ startedAt: 's', fresh: false });
    });

    it('a malformed value (no string startedAt) is refused — the client belt over the server allowlist', () => {
        render(<ConfigProvider><Probe /></ConfigProvider>);
        apply({ setupState: { completedAt: 'c' } });
        expect(read()).toBe('null');
        apply({ setupState: { startedAt: '' } });
        expect(read()).toBe('null');
        apply({ setupState: 'started' });
        expect(read()).toBe('null');
        apply({ setupState: { startedAt: 's' } });
        apply({ setupState: null });
        expect(JSON.parse(read() ?? 'null')).toEqual({ startedAt: 's' });
    });
});
