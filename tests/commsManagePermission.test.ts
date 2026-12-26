import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMS_MANAGE_PERMISSION } from '../lib/commsVoice';
import { PERMISSION_SATISFIED_BY, permissionSatisfied } from '../lib/permissionImplications';
import { STAFF_VIEW_PERMS, hasAnyStaffViewPerm } from '../lib/staffPerms';
import { SUBSET_REQUIRED_PERMISSION } from '../api/query';

// =============================================================================
// `comms:manage`, with `radio:manage` as its alias
// =============================================================================
// One permission row in three places that must say the same words. The ladder makes every
// radio:manage holder a comms:manage holder (nobody's access changes), one direction only; the
// permission marks its holder staff (a Client never holds it by default).
// =============================================================================

const ROOT = process.cwd();
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

interface PermRow { name: string; description: string; category: string }

/** GLOBAL_PERMISSIONS in lib/db/system.ts, as the rows repairDatabase writes (comment lines masked). */
function globalPermissions(): PermRow[] {
    const sys = read('lib/db/system.ts');
    const start = sys.indexOf('const GLOBAL_PERMISSIONS');
    const end = sys.indexOf('\n];', start);
    if (start < 0 || end < 0) throw new Error('GLOBAL_PERMISSIONS not found in lib/db/system.ts');
    const block = sys.slice(start, end).split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
    return [...block.matchAll(/\{\s*name:\s*'([^']+)',\s*description:\s*'([^']*)',\s*category:\s*'([^']*)'\s*\}/g)]
        .map((m) => ({ name: m[1], description: m[2], category: m[3] }));
}

describe('the comms:manage row', () => {
    it('GLOBAL_PERMISSIONS carries exactly the contract\'s row, once', () => {
        const all = globalPermissions();
        expect(all.length, 'vacuity: GLOBAL_PERMISSIONS parsed').toBeGreaterThan(50);
        expect(all.filter((p) => p.name === 'comms:manage')).toEqual([{ ...COMMS_MANAGE_PERMISSION }]);
    });
});

describe('the alias', () => {
    it('a gate asking for comms:manage is satisfied by radio:manage — and never the other way round', () => {
        expect(PERMISSION_SATISFIED_BY['comms:manage']).toEqual(['radio:manage']);
        expect(permissionSatisfied(['radio:manage'], 'comms:manage')).toBe(true);
        expect(permissionSatisfied(['comms:manage'], 'comms:manage')).toBe(true);
        expect(permissionSatisfied(['comms:manage'], 'radio:manage')).toBe(false);
        expect(permissionSatisfied(['admin:access', 'request:dispatch'], 'comms:manage')).toBe(false);
    });

    it('the read gates moved with the writes: the nets editor\'s read is comms:manage', () => {
        expect(SUBSET_REQUIRED_PERMISSION.comms_nets).toBe('comms:manage');
    });

    it('holding it marks a member staff', () => {
        expect(STAFF_VIEW_PERMS).toContain('comms:manage');
        expect(hasAnyStaffViewPerm(['comms:manage'])).toBe(true);
    });
});
