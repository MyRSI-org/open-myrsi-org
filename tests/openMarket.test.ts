// One org on this server: the switch that would trade beyond it is refused, and one an older version saved counts for nothing.
import { describe, expect, it } from 'vitest';
import { assertFeaturesPatch } from '../lib/db/organizations';
import { moduleSwitches, switchOn } from '../lib/modules';
import { THE_ORG_ID } from '../lib/installation';
import { MEMBER_DEFAULT_PERMS } from '../lib/db/seeder';

describe('the Marketplace of one org', () => {
    it('has no switch to trade beyond it', () => {
        expect(moduleSwitches('marketplace').map((s) => s.flag)).toEqual(['barter_enabled', 'org_selling']);
        expect(() => assertFeaturesPatch({ marketplace: { cross_org_visible: true } }, THE_ORG_ID)).toThrow('Unknown module.');
        expect(assertFeaturesPatch({ marketplace: { enabled: true, barter_enabled: true } }, THE_ORG_ID)).toEqual({ marketplace: { enabled: true, barter_enabled: true } });
    });
    it('reads a saved one as off', () => {
        expect(switchOn({ marketplace: { enabled: true, cross_org_visible: true } } as never, 'marketplace', 'cross_org_visible')).toBe(false);
    });
});

describe('a new member', () => {
    it('may look at the partners, and change nothing about them', () => {
        expect(MEMBER_DEFAULT_PERMS).toContain('alliance:view');
        expect(MEMBER_DEFAULT_PERMS).not.toContain('alliance:manage');
        expect(MEMBER_DEFAULT_PERMS).not.toContain('alliance:sign');
    });
});
