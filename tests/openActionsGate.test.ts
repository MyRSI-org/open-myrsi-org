// This edition's own actions stand behind the same gates as the console's.
import { expect, it } from 'vitest';
import { CLIENT_DENIED_ACTIONS, fullPermissionMap } from '../api/services';
import { OPEN_ACTION_NAMES } from '../api/actions/open';

it('each is asked of whoever turns modules on and off, and refused to a client by name', () => {
    expect(OPEN_ACTION_NAMES).toHaveLength(10);
    for (const a of OPEN_ACTION_NAMES) { expect(fullPermissionMap[a], a).toBe('admin:config:features'); expect([...CLIENT_DENIED_ACTIONS], a).toContain(a); }
});
it('the report to the hosted service is gone', () => { expect(fullPermissionMap).not.toHaveProperty(['intel:report']); });
