// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { canonicalSubset, parentSubset, SUBSET_ALIASES, DETAIL_SUBSET_PARENT } from '../lib/detailSubsets';
import { BASE_CHANNEL_EVENTS, STAFF_CHANNEL_EVENTS } from '../contexts/DataCoreContext';
import { STAFF_EVENTS, isStaffEvent } from '../lib/db/common';

// =============================================================================
// LOW batch A — realtime and client state
// =============================================================================

describe('two names for one subset collapse to one key', () => {
    it("'service_requests' folds to 'requests'", () => {
        // fetchDataSubset dispatches both to the same branch and writes the same
        // slice, but every guard keyed on the caller's raw STRING: the generation
        // guard, the 2s dedupe, the loaded-subsets set and the 10s realtime cooldown.
        // So two fetches of identical data were treated as unrelated and raced each
        // other — inside the very guard that exists to stop that. Both names are live
        // together: the reconnect resync and refreshRequests say 'requests', while the
        // realtime patch path derives 'service_requests' from the table name.
        expect(canonicalSubset('service_requests')).toBe('requests');
        expect(canonicalSubset('requests')).toBe('requests');
    });

    it('leaves every other subset alone', () => {
        for (const s of ['main', 'operations', 'warrants', 'intel', 'hr', 'fleet', 'warehouse']) {
            expect(canonicalSubset(s)).toBe(s);
        }
    });

    it('parentSubset folds the alias before the detail lookup', () => {
        expect(parentSubset('service_requests')).toBe('requests');
        // …and still resolves a real detail subset to its bundle.
        expect(parentSubset('users')).toBe('main');
        expect(parentSubset('user_ships')).toBe('fleet');
    });

    it('keeps two details of one parent DISTINCT — the reason the two helpers differ', () => {
        // canonicalSubset collapses an alias; parentSubset resolves a detail to its
        // bundle. Conflating them would give 'qm_location' and 'qm_stock_health' the
        // same dedupe and generation key, so one would suppress the other.
        expect(canonicalSubset('qm_location')).toBe('qm_location');
        expect(canonicalSubset('qm_stock_health')).toBe('qm_stock_health');
        expect(parentSubset('qm_location')).toBe(parentSubset('qm_stock_health'));
    });

    it('no alias target is itself an alias, so folding is one hop', () => {
        for (const target of Object.values(SUBSET_ALIASES)) {
            expect(SUBSET_ALIASES[target], `${target} is both an alias and a target`).toBeUndefined();
        }
    });

    it('an alias never collides with a detail-subset key', () => {
        // A name that is both would resolve differently depending on which helper the
        // caller reached for, which is exactly the ambiguity this pair removes.
        for (const alias of Object.keys(SUBSET_ALIASES)) {
            expect(DETAIL_SUBSET_PARENT[alias], `${alias} is both an alias and a detail subset`).toBeUndefined();
        }
    });
});

describe('the replacement broadcasts are registered and correctly routed', () => {
    it('announcement_update and external_tools_update are BASE-channel events', () => {
        // They replace two postgres_changes subscriptions that could never fire under
        // anon RLS. Base, not staff: neither subset has a SUBSET_REQUIRED_PERMISSION
        // entry, so any authed member may read them.
        expect(BASE_CHANNEL_EVENTS).toContain('announcement_update');
        expect(BASE_CHANNEL_EVENTS).toContain('external_tools_update');
        expect(STAFF_CHANNEL_EVENTS).not.toContain('announcement_update');
        expect(STAFF_CHANNEL_EVENTS).not.toContain('external_tools_update');
    });

    it('the SERVER routes them to the base channel too', () => {
        // The two sides must agree or the event lands on a channel nobody joined for
        // it.
        expect(isStaffEvent('announcement_update')).toBe(false);
        expect(isStaffEvent('external_tools_update')).toBe(false);
        expect(STAFF_EVENTS.has('announcement_update')).toBe(false);
        expect(STAFF_EVENTS.has('external_tools_update')).toBe(false);
    });
});
