import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';

// The government chamber (w6-gov, verify fixes): the real GovernmentProvider holds the chamber layouts unread (undefined)
// until a government bundle carrying them lands, then lands the bundle's map leniently (a layout it does not know dropped).
// The console's Chambers tab and the bill page draw only from a landed map, so an unread read is never "none chosen".
// The screen tests mock this context; this one runs the real provider over a mocked DataCore.
const h = vi.hoisted(() => ({ setters: new Map<string, (data: unknown) => void>() }));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        registerSliceSetter: (k: string, fn: (data: unknown) => void) => { h.setters.set(k, fn); return () => { h.setters.delete(k); }; },
    }),
}));

const { GovernmentProvider, useGovernment } = await import('../contexts/GovernmentContext');

function Probe() {
    const layouts = useGovernment().governmentChamberLayouts;
    return <span data-testid="layouts">{layouts === undefined ? 'unread' : JSON.stringify(layouts)}</span>;
}
const seen = () => screen.getByTestId('layouts').textContent;
const land = (bundle: Record<string, unknown>) => act(() => { for (const fn of h.setters.values()) fn(bundle); });

describe('the government context: the chamber layouts slice', () => {
    it('is undefined until a bundle with the layouts lands, then holds the landed map (junk dropped)', () => {
        render(<GovernmentProvider><Probe /></GovernmentProvider>);
        expect(seen()).toBe('unread');
        land({ governmentsConfig: { enabled: true } });
        expect(seen()).toBe('unread');
        land({ governmentChamberLayouts: { 11: 'round', 12: 'pyramid' } });
        expect(seen()).toBe('{"11":"round"}');
        // A later bundle that does not carry the key leaves the landed map as it was.
        land({ governmentsConfig: { enabled: true } });
        expect(seen()).toBe('{"11":"round"}');
    });

    // The server sends null when it could not read the settings row.
    it('null from the server never lands as "none chosen": unread stays unread, and a landed map is kept', () => {
        render(<GovernmentProvider><Probe /></GovernmentProvider>);
        land({ governmentChamberLayouts: null });
        expect(seen()).toBe('unread');
        land({ governmentChamberLayouts: { 11: 'round' } });
        expect(seen()).toBe('{"11":"round"}');
        // A later failed read never wipes the layouts already landed.
        land({ governmentChamberLayouts: null });
        expect(seen()).toBe('{"11":"round"}');
    });
});
