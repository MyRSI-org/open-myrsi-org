import { describe, it, expect } from 'vitest';
import { fullPermissionMap } from '../api/services';
import { FEATURE_UPLOAD_PERMS, FEATURE_WRITE_ACTION } from '../api/orgUploadPerms';
import { ORG_MEDIA_FEATURES } from '../lib/storage';

/**
 * Write-parity: an upload feature must be gated by the SAME permission as that
 * feature's write RPC. If a write action's perm changes, this fails until
 * FEATURE_UPLOAD_PERMS is updated in lockstep (mirrors permissionMapCoverage).
 */
describe('org upload permission write-parity', () => {
    const features = Object.keys(ORG_MEDIA_FEATURES) as (keyof typeof ORG_MEDIA_FEATURES)[];
    const permMap = fullPermissionMap as Record<string, string>;

    it('every upload feature has an upload perm and a representative write action', () => {
        for (const f of features) {
            expect(FEATURE_UPLOAD_PERMS[f], `missing FEATURE_UPLOAD_PERMS[${f}]`).toBeTruthy();
            expect(FEATURE_WRITE_ACTION[f], `missing FEATURE_WRITE_ACTION[${f}]`).toBeTruthy();
        }
    });

    it('the perm maps have no keys beyond ORG_MEDIA_FEATURES (no stale entries)', () => {
        const sorted = features.slice().sort();
        expect(Object.keys(FEATURE_UPLOAD_PERMS).sort()).toEqual(sorted);
        expect(Object.keys(FEATURE_WRITE_ACTION).sort()).toEqual(sorted);
    });

    it("each feature's upload perm(s) equal its write RPC's perm(s) in fullPermissionMap", () => {
        const asArray = (v: string | string[]) => (Array.isArray(v) ? v : [v]);
        for (const f of features) {
            const actions = asArray(FEATURE_WRITE_ACTION[f]);
            const uploadPerms = asArray(FEATURE_UPLOAD_PERMS[f]);
            const actionPerms: string[] = [];
            for (const action of actions) {
                expect(action in permMap, `write action ${action} absent from fullPermissionMap`).toBe(true);
                actionPerms.push(permMap[action]);
            }
            // The set of upload perms must exactly equal the set of perms guarding the
            // feature's write actions — no wider (privilege gap), no narrower (403s a legit editor).
            expect([...new Set(uploadPerms)].sort(), `parity drift for feature '${f}'`).toEqual([...new Set(actionPerms)].sort());
        }
    });
});
