// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { formatAddress, linkTargetView, parseAddress, storeItemOf } from '../lib/addressable';
import { isNotificationLink } from '../lib/notificationSpine';

// =============================================================================
// The item a store's page opens on (lib/addressable.ts storeItemOf), through the gated path. A search's stock row names the
// Warehouse's commodity (`?view=warehouse&item=`) or the armoury's item (`?view=quartermaster&item=`, `line-<id>` for a
// typed name); a blueprint's record names the Registry's blueprint (`?view=blueprints-registry&blueprint=`). Ids only, int4,
// read on their own view alone, written back the same way, and each is a link the bell accepts.
// =============================================================================

describe('a store item in the address', () => {
    it('reads each view\'s item in its own shape, and writes it back the same way', () => {
        const cases: Array<[string, Record<string, unknown>]> = [
            ['?view=warehouse&item=51', { view: 'warehouse', storeItem: '51' }],
            ['?view=quartermaster&item=71', { view: 'quartermaster', storeItem: '71' }],
            ['?view=quartermaster&item=line-604', { view: 'quartermaster', storeItem: 'line-604' }],
            ['?view=quartermaster&place=3&item=71', { view: 'quartermaster', qmPlace: 3, storeItem: '71' }],
            ['?view=blueprints-registry&blueprint=12', { view: 'blueprints-registry', storeItem: '12' }],
            // The crafting notice's link names the build on the craft requests.
            ['?view=blueprints&request=42', { view: 'blueprints', storeItem: '42' }],
        ];
        for (const [link, want] of cases) {
            expect(isNotificationLink(link), link).toBe(true);
            expect(parseAddress(link), link).toEqual(want);
            expect(formatAddress('/', parseAddress(link)), link).toBe(`/${link}`);
            expect(linkTargetView(link, 1), link).toBe(want.view);
        }
    });

    it('anything else is dropped: a bad shape, past int4, a typed line on the Warehouse, the param on another view', () => {
        for (const link of ['?view=warehouse&item=0', '?view=warehouse&item=abc', '?view=warehouse&item=2147483648', '?view=warehouse&item=line-4',
            '?view=quartermaster&item=line-0', '?view=quartermaster&item=-1', '?view=blueprints-registry&blueprint=line-3', '?view=blueprints-registry&item=3']) {
            expect(parseAddress(link).storeItem, link).toBeUndefined();
        }
        expect(parseAddress('?view=fleet&item=51').storeItem).toBeUndefined();
        expect(parseAddress('?view=blueprints&blueprint=12').storeItem).toBeUndefined();
        for (const link of ['?view=blueprints&request=0', '?view=blueprints&request=line-3', '?view=blueprints&request=2147483648', '?view=blueprints&item=3']) {
            expect(parseAddress(link).storeItem, link).toBeUndefined();
        }
        expect(formatAddress('/', { view: 'fleet', storeItem: '51' })).toBe('/?view=fleet');
        expect(formatAddress('/', { view: 'warehouse', storeItem: 'line-5' })).toBe('/?view=warehouse');
        expect(storeItemOf('quartermaster', 'line-2147483647')).toBe('line-2147483647');
        expect(storeItemOf('quartermaster', 'line-2147483648')).toBeNull();
    });
});
