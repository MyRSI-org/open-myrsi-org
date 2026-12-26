// @vitest-environment node
import { describe, it, expect } from 'vitest';

// =============================================================================
// Every screen a picture can record is CLASSIFIED (lib/support/screenReach.ts SCREEN_REACH)
// =============================================================================
// A triager is shown a report's picture only when the screen rule, the reach rule AND the screen's reach class pass
// (lib/db/support/frames.ts triagerFrameRule). A key the map does not name is reporter-only (fail closed), so a NEW view
// key a picture can record must be classified by evidence before its pictures reach anyone but the reporter. The universe
// is derived from the artifacts the filing's screen check reads (isKnownView: the member manifest with every detail view,
// the Logistics pages, the off-sidebar places, the non-places, the Client manifest and its extras, the support extras) plus
// every addressable record's view (lib/addressable.ts ENTITY_VIEWS): adding any of them fails here until it is classified.

const { SCREEN_REACH, screenReachOf, relationKindOf, FRAME_RELATION_KINDS } = await import('../lib/support/screenReach');
const { ALL_NAV_ITEMS, LOGISTICS_PAGES, OFF_SIDEBAR_PLACES, CLIENT_NAV, CLIENT_EXTRA_VIEWS, NON_PLACE_LABELS } = await import('../lib/navManifest');
const { ENTITY_VIEWS } = await import('../lib/addressable');
const { isKnownView, SUPPORT_EXTRA_VIEWS } = await import('../lib/db/support/file');
const { screenIsEachMembersOwn } = await import('../lib/db/support/frames');
const { isRetiredPermission } = await import('../lib/retiredPermissions');
const { readFileSync } = await import('node:fs');

/** Every screen key a picture's `screen` can hold. */
function screenUniverse(): string[] {
    const keys = new Set<string>();
    for (const item of [...ALL_NAV_ITEMS, ...LOGISTICS_PAGES, ...OFF_SIDEBAR_PLACES, ...CLIENT_NAV]) {
        keys.add(item.view);
        for (const v of item.alsoActive ?? []) keys.add(v);
    }
    for (const v of [...CLIENT_EXTRA_VIEWS, ...Object.keys(NON_PLACE_LABELS), ...SUPPORT_EXTRA_VIEWS, ...Object.values(ENTITY_VIEWS)]) keys.add(v);
    return [...keys].sort();
}

const unclassified = (keys: readonly string[]) => keys.filter((k) => !Object.prototype.hasOwnProperty.call(SCREEN_REACH, k));

/** The permission catalogue (lib/db/system.ts GLOBAL_PERMISSIONS), read as text: the server module is not imported here. */
const CATALOGUE = new Set([...readFileSync('lib/db/system.ts', 'utf8').matchAll(/\{\s*name:\s*'([a-z_:]+)'/g)].map((m) => m[1]));

describe('SCREEN_REACH classifies every screen a picture can record', () => {
    it('every key of the manifest, the extras and the addressable records is classified', () => {
        expect(unclassified(screenUniverse())).toEqual([]);
    });
    it('a key added without a class is caught (the derivation sees a new key)', () => {
        expect(unclassified([...screenUniverse(), 'a-new-view'])).toEqual(['a-new-view']);
    });
    it('no stale key: every classified key is a screen the filing accepts', () => {
        expect(Object.keys(SCREEN_REACH).filter((k) => !isKnownView(k))).toEqual([]);
    });
    it('each class is exactly one of uniform, reporterOnly, one recorded relation kind or one full-view permission of the catalogue, never retired', () => {
        for (const [key, reach] of Object.entries(SCREEN_REACH)) {
            if (reach === 'uniform' || reach === 'reporterOnly') continue;
            if ('relation' in reach) {
                expect(Object.keys(reach), key).toEqual(['relation']);
                expect(FRAME_RELATION_KINDS, key).toContain(reach.relation);
                expect(relationKindOf(key), key).toBe(reach.relation);
                continue;
            }
            expect(Object.keys(reach), key).toEqual(['fullView']);
            expect(CATALOGUE.has(reach.fullView), `${key}: ${reach.fullView}`).toBe(true);
            expect(isRetiredPermission(reach.fullView), key).toBe(false);
        }
    });
    it('a screen each member sees their own stays the reporter\'s alone: the class never loosens it', () => {
        for (const key of screenUniverse().filter(screenIsEachMembersOwn)) expect(SCREEN_REACH[key], key).toBe('reporterOnly');
    });
    it('a key the map does not name, an inherited name included, is reporter-only (fail closed)', () => {
        for (const key of ['a-new-view', '', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
            expect(screenReachOf(key), key).toBe('reporterOnly');
            expect(relationKindOf(key), key).toBeNull();
        }
        expect(relationKindOf(null)).toBeNull();
    });
});
