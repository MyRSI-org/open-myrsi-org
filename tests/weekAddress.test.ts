import { describe, it, expect } from 'vitest';
import { formatAddress, linkTargetView, parseAddress } from '../lib/addressable';
import { canOpenView } from '../lib/viewGates';
import { SCREEN_REACH, screenReachOf } from '../lib/support/screenReach';
import type { ViewGateContext } from '../lib/navManifest';

// =============================================================================
// Mine, this week and today are the bare view, so none is written; anything out of shape or range is dropped (an address is a
// hint, never an error); the params ride only the week's view. Every member opens it, a Client never; its pictures are the
// reporter's alone until classified.
// =============================================================================

const ctx = (extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: () => false, isClient: false, features: {}, governmentsEnabled: false, ...extra,
});

describe('the week\'s address', () => {
    it('reads the scope, the week and the day, and writes them back the same', () => {
        const a = parseAddress('?view=week&scope=unit&week=1&day=2026-11-28');
        expect(a).toEqual({ view: 'week', weekScope: 'unit', weekOffset: 1, weekDay: '2026-11-28' });
        expect(formatAddress('/', a)).toBe('/?view=week&scope=unit&week=1&day=2026-11-28');
        expect(formatAddress('/', parseAddress('?view=week&scope=org&week=-4'))).toBe('/?view=week&scope=org&week=-4');
    });
    it('Mine, this week and no day are the bare view, read and written', () => {
        expect(parseAddress('?view=week&scope=mine&week=0')).toEqual({ view: 'week' });
        expect(formatAddress('/', { view: 'week', weekScope: undefined, weekOffset: 0, weekDay: undefined })).toBe('/?view=week');
    });
    it('drops a week outside four back to eight ahead, a day that is not a real day, and an unknown scope', () => {
        expect(parseAddress('?view=week&week=9')).toEqual({ view: 'week' });
        expect(parseAddress('?view=week&week=-5')).toEqual({ view: 'week' });
        expect(parseAddress('?view=week&week=1.5')).toEqual({ view: 'week' });
        expect(parseAddress('?view=week&week=8').weekOffset).toBe(8);
        expect(parseAddress('?view=week&day=2026-02-30')).toEqual({ view: 'week' });
        expect(parseAddress('?view=week&day=2026-11-28T00:00Z')).toEqual({ view: 'week' });
        expect(parseAddress('?view=week&scope=everyone')).toEqual({ view: 'week' });
        // A crafted address object never writes a value the parser would refuse.
        expect(formatAddress('/', { view: 'week', weekOffset: 12, weekDay: 'x' })).toBe('/?view=week');
    });
    it('the params ride only the week\'s view', () => {
        expect(parseAddress('?view=roster&scope=org&week=1&day=2026-11-28')).toEqual({ view: 'roster' });
        expect(formatAddress('/', { view: 'dashboard', weekScope: 'org', weekOffset: 1, weekDay: '2026-11-28' })).toBe('/?view=dashboard');
    });
    it('every member opens it and a Client never; a link to it targets the week; its pictures are the reporter\'s alone', () => {
        expect(canOpenView('week', ctx())).toBe(true);
        expect(canOpenView('week', ctx({ isClient: true, hasPermission: () => true }))).toBe(false);
        expect(linkTargetView('?view=week&scope=org', 5)).toBe('week');
        expect(Object.prototype.hasOwnProperty.call(SCREEN_REACH, 'week')).toBe(true);
        expect(screenReachOf('week')).toBe('reporterOnly');
    });
});
