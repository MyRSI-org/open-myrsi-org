import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';

// =============================================================================
// The org's debrief window reaches the client (OperationsContext `operationsConfig`)
// =============================================================================
// The server sends `operationsConfig` inside the settings it puts on the boot bundle and on `main`,
// rebuilt by stripSecrets to `{ debriefLockDays }` (7-60) and only for operations:view holders with
// Operations on. It lands through the context's slice setter as itself: a payload that does not carry
// it says nothing about it, a malformed one lands nothing, a number outside 7-60 lands the default.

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

let seen: ReturnType<typeof useOperations>['operationsConfig'] | 'unset' = 'unset';
const Probe: React.FC = () => {
    const { operationsConfig } = useOperations();
    React.useEffect(() => { seen = operationsConfig; }, [operationsConfig]);
    return null;
};
const land = (data: unknown) => act(() => { for (const fn of core.setters.values()) fn(data); });

beforeEach(() => {
    seen = 'unset';
    render(<OperationsProvider><Probe /></OperationsProvider>);
});

describe('operationsConfig lands as itself', () => {
    it('null until a payload carries it; then the org\'s window', async () => {
        expect(seen).toBeNull();
        await land({ operationsConfig: { debriefLockDays: 30 } });
        expect(seen).toEqual({ debriefLockDays: 30 });
    });

    it('a payload without it (`main` for a viewer it is not sent to, a subset) leaves it alone', async () => {
        await land({ operationsConfig: { debriefLockDays: 21 } });
        await land({ users: [], operations: [] });
        expect(seen).toEqual({ debriefLockDays: 21 });
    });

    it('a malformed one lands nothing; a number outside 7-60 lands the default the server applies', async () => {
        await land({ operationsConfig: { debriefLockDays: 21 } });
        await land({ operationsConfig: { debriefLockDays: '30' } });
        expect(seen).toEqual({ debriefLockDays: 21 });
        await land({ operationsConfig: { debriefLockDays: 99 } });
        expect(seen).toEqual({ debriefLockDays: 14 });
    });
});

// The rebuild carries the seat roles and the hull allowance beside the window (operationsConfigOf). Both land as the
// server sent them, for the settings card and the seat-role field; one the server left out (stored out of its shape) or
// one out of shape here stays OUT, so the screens say they couldn't read it, never [] or 0 in its place.
describe('the seat roles and the hull allowance land as themselves', () => {
    const ROLES = [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 10 }];

    it('both land with the window, the list in its order', async () => {
        await land({ operationsConfig: { debriefLockDays: 21, seatRoles: ROLES, hullAllowancePercent: 10 } });
        expect(seen).toEqual({ debriefLockDays: 21, seatRoles: ROLES, hullAllowancePercent: 10 });
        await land({ operationsConfig: { debriefLockDays: 21, seatRoles: [], hullAllowancePercent: 0 } });
        expect(seen).toEqual({ debriefLockDays: 21, seatRoles: [], hullAllowancePercent: 0 });
    });

    it('one the server left out stays out: never an empty list, never an allowance of 0', async () => {
        await land({ operationsConfig: { debriefLockDays: 21 } });
        expect(seen).toEqual({ debriefLockDays: 21 });
        // No key at all, not one present as undefined (toEqual alone would let that pass).
        expect(Object.keys(seen as object)).toEqual(['debriefLockDays']);
    });

    it('one out of its shape here lands as unread, the rest as sent', async () => {
        await land({ operationsConfig: { debriefLockDays: 21, seatRoles: [{ label: 'Pilot', tenths: 15 }, { label: 'pilot', tenths: 10 }], hullAllowancePercent: 10 } });
        expect(seen).toEqual({ debriefLockDays: 21, hullAllowancePercent: 10 });
        await land({ operationsConfig: { debriefLockDays: 21, seatRoles: ROLES, hullAllowancePercent: 25 } });
        expect(seen).toEqual({ debriefLockDays: 21, seatRoles: ROLES });
    });
});

describe('useOperationsConfig reads the window without needing the rest of Operations', () => {
    it('inside the provider it is the landed window; outside it, null (never a throw)', async () => {
        const { useOperationsConfig } = await import('../contexts/OperationsContext');
        let inside: unknown = 'unset';
        let outside: unknown = 'unset';
        const Inside: React.FC = () => { const v = useOperationsConfig(); React.useEffect(() => { inside = v; }, [v]); return null; };
        const Outside: React.FC = () => { const v = useOperationsConfig(); React.useEffect(() => { outside = v; }, [v]); return null; };
        render(<OperationsProvider><Inside /></OperationsProvider>);
        await land({ operationsConfig: { debriefLockDays: 45 } });
        expect(inside).toEqual({ debriefLockDays: 45 });
        render(<Outside />);
        expect(outside).toBeNull();
    });
});
