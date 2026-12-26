import { describe, expect, it } from 'vitest';
import { parseAddress } from '../lib/addressable';
import { bootAddressView, mayFollowAddress } from '../lib/bootAddress';
import type { ViewGateContext } from '../lib/viewGates';

/** lib/bootAddress.ts: what a boot address opens, and whether Home is held back for it. */
const ID = '4b71c9aa-1111-4c9a-8e00-000000000001';
const viewOf = (url: string) => bootAddressView(parseAddress(url), 5);
const gate = (perms: string[], over: Partial<ViewGateContext> = {}): ViewGateContext =>
    ({ hasPermission: (p: string) => perms.includes(p), isClient: false, features: {}, governmentsEnabled: false, ...over });
const follows = (url: string, g: ViewGateContext) => mayFollowAddress(viewOf(url) as string, parseAddress(url), g);

describe('what it opens', () => {
    it.each([
        [`?view=operation-detail&operation=${ID}`, 'operation-detail'],
        [`?view=operation-settle&operation=${ID}`, 'operation-settle'],
        ['?request=SR-A1B2C3', 'request-detail'],
        ['?member=7', 'member-record'],
        ['?member=5', 'me'],
        [`?view=intel&subject=${ID}`, 'intel'],
        [`?view=wiki&page=${ID}`, 'wiki'],
        ['?view=fleet&hull=3', 'fleet'],
        ['?view=admin&page=people.members', 'admin'],
        ['?view=roster', 'roster'],
        ['', null],
        ['?view=dashboard', null],
        ['?view=radio', null],
    ])('%s opens %s', (url, view) => { expect(viewOf(url)).toBe(view); });
});

describe('whether the viewer may follow it', () => {
    it('is the gate of the view it opens, a Client refused a member page and let onto their own', () => {
        const op = `?view=operation-detail&operation=${ID}`;
        expect(follows(op, gate(['operations:view']))).toBe(true);
        expect(follows(op, gate([]))).toBe(false);
        expect(follows(op, gate(['operations:view'], { isClient: true }))).toBe(false);
        expect(follows('?request=SR-A1B2C3', gate([], { isClient: true }))).toBe(true);
    });

    it('is the case-only rule for a Government address: a case or a judgment for any member, never a Client', () => {
        const g = gate([], { governmentsEnabled: true });
        expect(follows(`?view=government&page=cases&case=${ID}`, g)).toBe(true);
        expect(follows('?view=government', g)).toBe(false);
        expect(follows(`?view=government&page=cases&case=${ID}`, { ...g, isClient: true })).toBe(false);
    });

    it('waits on the Marketplace while its live work is not known, as the address does', () => {
        const off = gate([], { features: { marketplace: { enabled: false } } as ViewGateContext['features'] });
        expect(follows('?view=marketplace', off)).toBe(false);
        expect(follows('?view=marketplace', { ...off, marketplace: { reading: true } as ViewGateContext['marketplace'] })).toBe(true);
    });
});
