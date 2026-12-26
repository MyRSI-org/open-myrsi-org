import { describe, it, expect } from 'vitest';
import { actions, fullPermissionMap, PROTECTED_PREFIXES } from '../api/services';
import { CONSOLE_AUDITED_ACTIONS } from '../lib/db/auditLog';

// The console's audited writes name real actions, each behind the dispatcher's permission gate: a typo here is a console
// change that silently files no line, and an unmapped action would never reach its handler (and so never its line).
describe('CONSOLE_AUDITED_ACTIONS', () => {
    it('every key is a registered action', () => {
        const unknown = Object.keys(CONSOLE_AUDITED_ACTIONS).filter((a) => !Object.hasOwn(actions, a));
        expect(unknown).toEqual([]);
    });

    it('every key is a protected action with a permission of its own', () => {
        const ungated = Object.keys(CONSOLE_AUDITED_ACTIONS).filter((a) =>
            !PROTECTED_PREFIXES.some((p) => a.startsWith(p)) || !fullPermissionMap[a] || fullPermissionMap[a] === 'user:manage:self');
        expect(ungated).toEqual([]);
    });
});
