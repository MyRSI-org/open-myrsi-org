// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import type { FleetMaintenanceView } from '../types';
import { maintenanceFact } from '../components/views/fleet/maintenance/repairModel';

// =============================================================================
// 1k's Maintenance header fact never says "No repairs needed" over claims that could not be read. The conditions
// it did read are kept; the claims are said as not counted, never dropped as if there were none.
// =============================================================================

const view = (over: Partial<FleetMaintenanceView>): FleetMaintenanceView => ({
    conditions: { status: 'ok', flyable: 22, needsWork: 0, inRepair: 0, destroyed: 0 },
    needsWork: { status: 'ok', rows: [] },
    cover: { status: 'ok', lti: 0, lapsingSoon: [], lapsed: [], notRecorded: 0 },
    claims: { status: 'ok', rows: [], withheld: 0 },
    ...over,
});

describe('the Maintenance header fact with the claims unread', () => {
    it('nothing in work and the claims unread: never "No repairs needed"; the hulls said, the claims not counted', () => {
        const fact = maintenanceFact(view({ claims: { status: 'unavailable' } }));
        expect(fact).not.toMatch(/No repairs needed/);
        expect(fact).toBe('No hulls need work · claims not loaded');
    });

    it('work in hand and the claims unread: the counts read, then the claims not counted (never a 0 or a missing part)', () => {
        expect(maintenanceFact(view({ conditions: { status: 'ok', flyable: 1, needsWork: 6, inRepair: 2, destroyed: 0 }, claims: { status: 'unavailable' } })))
            .toBe("6 need work · 2 in repair · claims not loaded");
    });

    it('…while a read that answered, and a viewer offered no claims block, keep the plain words', () => {
        expect(maintenanceFact(view({}))).toBe('No repairs needed');
        expect(maintenanceFact(view({ claims: undefined }))).toBe('No repairs needed');
        expect(maintenanceFact(view({ claims: { status: 'ok', rows: [], withheld: 1 } }))).toBe('1 claim open');
    });
});
