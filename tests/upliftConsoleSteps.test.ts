// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));

// =============================================================================
// The admin console's two first-run notices (lib/db/uplift/steps/console.ts). console.purge_permission to
// admin:config:roles: deleting old records got its own permission, and 017 carried it to
//                              the {n} people who could manage permission sets — counted the way the gate
//                              answers: live members whose ROLE holds it, the system Client role excepted, minus
//                              the actively banned. Written only where somebody holds it.
//                              structure.positions_moved to hr:manage:positions: positions moved to the console;
//                              they advise. FYI only (owes nothing), release 16.0, registered tags, past tense,
//                              counts and a link, every place `placeOf`.
// =============================================================================

import {
    purgePermissionStep, positionsMovedStep, countPermissionHolders, purgePermissionNotice, POSITIONS_MOVED_NOTICE,
    PURGE_PERMISSION, PURGE_NOTICE_AUDIENCE, POSITIONS_NOTICE_AUDIENCE, CONSOLE_LINK,
} from '../lib/db/uplift/steps/console';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import { placeOf } from '../lib/adminConsole/pages';
import { itemForView } from '../lib/navManifest';
import { makeRowStore, orgRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

const ORG = '00000000-0000-4000-8000-0000000000d1';
const OTHER = '00000000-0000-4000-8000-0000000000d2';
const org: UpliftOrg = { id: ORG, slug: 'console-org', name: 'Console Org', suspended: false };
const PURGE = 950;
const ROLES = 901;
const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2999-01-01T00:00:00.000Z';

const user = (id: number, organizationId: string, roleId: number, over: Row = {}): Row => ({ id, organization_id: organizationId, role_id: roleId, deleted_at: null, ...over });
const ban = (id: number, organizationId: string, userId: number | null, over: Row = {}): Row =>
    ({ id, organization_id: organizationId, user_id: userId, discord_id: null, expires_at: null, lifted_at: null, ...over });

/**
 * ORG: Client 11 · Member 12 · Dispatcher 13 · Admin 14 + a custom 15. 017 carried the purge to Admin (14) and the
 * custom set (15); the Client role (11) drifted into it and must not count. Holders: 101 (Admin), 102 + 103 (custom),
 * 104 (custom, deleted), 105 (custom, banned), 106 (Client role). OTHER's holders never count.
 */
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'console-org')],
    permissions: [{ id: PURGE, name: PURGE_PERMISSION }, { id: ROLES, name: 'admin:config:roles' }],
    roles: [...systemRoleRows(ORG, 11), { id: 15, organization_id: ORG, name: 'Quartermasters', is_system: false }, ...systemRoleRows(OTHER, 21)],
    role_permissions: [
        { role_id: 14, permission_id: PURGE }, { role_id: 15, permission_id: PURGE }, { role_id: 11, permission_id: PURGE },
        { role_id: 14, permission_id: ROLES }, { role_id: 24, permission_id: PURGE },
    ],
    users: [
        user(101, ORG, 14), user(102, ORG, 15), user(103, ORG, 15), user(104, ORG, 15, { deleted_at: PAST }), user(105, ORG, 15),
        user(106, ORG, 11), user(107, ORG, 12), user(201, OTHER, 24), user(202, OTHER, 24),
    ],
    organization_bans: [ban(1, ORG, 105), ban(2, ORG, 102, { expires_at: PAST }), ban(3, OTHER, 101)],
    release_notices: [],
    notifications: [],
});

describe('console.purge_permission — told to the people who manage permission sets', () => {
    it('counts the live, not-banned members whose role holds it — the Client role and the other org aside', async () => {
        const n = await countPermissionHolders(guardDb(makeRowStore(seed()).client, 'read', 't'), ORG, PURGE_PERMISSION, Date.now());
        expect(n).toBe(3); // 101, 102 (ban expired), 103
    });

    it('plans one notice in its words, its place from the page registry', async () => {
        const out = await purgePermissionStep.plan({ org, db: guardDb(makeRowStore(seed()).client, 'read', 't') });
        expect(out.notices).toEqual([{
            module: 'console', key: 'purge_permission', priority: 6, audiencePermission: 'admin:config:roles',
            title: 'Deleting old records has its own permission',
            body: 'It went to the 3 people who could manage permission sets. Change it in Admin console › People › Permission sets.',
            link: 'admin', linkLabel: 'Have a look →',
        }]);
        expect(out.notices[0].body).toContain(placeOf('people.sets'));
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        expect(out.defaulted).toEqual([{ what: 'delete old records: carried to 3 people from managing permission sets', rule: 'D-1108' }]);
    });

    it('nobody holds it: no notice; one holder reads "1 person"', async () => {
        const none = seed();
        none.role_permissions = [];
        expect((await purgePermissionStep.plan({ org, db: guardDb(makeRowStore(none).client, 'read', 't') })).notices).toEqual([]);
        expect(purgePermissionNotice(1)?.body).toBe('It went to the 1 person who could manage permission sets. Change it in Admin console › People › Permission sets.');
        expect(purgePermissionNotice(0)).toBeNull();
    });

    it('fails closed without an org, and reads nothing it may not (the guarded handle)', async () => {
        await expect(countPermissionHolders(guardDb(makeRowStore(seed()).client, 'read', 't'), '', PURGE_PERMISSION, Date.now())).rejects.toThrow('organizationId is required');
    });
});

describe('structure.positions_moved — told to the people who manage positions', () => {
    it('plans one notice, reads nothing, says they advise', async () => {
        const store = makeRowStore({});
        const out = await positionsMovedStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(out.notices).toEqual([{ ...POSITIONS_MOVED_NOTICE }]);
        expect(out.notices[0]).toMatchObject({
            module: 'structure', key: 'positions_moved', audiencePermission: 'hr:manage:positions',
            title: 'Positions moved to the admin console',
            body: 'Edit them in Admin console › Structure › Positions. A position can name a unit, a minimum rank and certifications; they advise and never block.',
        });
        expect(store.calls).toEqual([]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
    });
});

describe('both steps', () => {
    it('owe nothing, belong to 16.0, ride registered tags reachable always, and run after the step', () => {
        for (const step of [purgePermissionStep, positionsMovedStep]) {
            expect(step.release).toBe('16.0');
            expect(step.owedSources).toEqual([]);
            expect(step.apply).toBeUndefined();
            expect(releaseNoticeTagReach(step.module)).toEqual({ kind: 'always' });
        }
        expect([purgePermissionStep.rule, positionsMovedStep.rule]).toEqual(['D-1108', 'D-348']);
        const ids = UPLIFT_STEPS.map((s) => s.id);
        const at = ids.indexOf('console.purge_permission');
        expect(ids.slice(at, at + 2)).toEqual(['console.purge_permission', 'structure.positions_moved']);
        expect(at).toBeGreaterThan(ids.indexOf('comms.signal_operator_removed'));
    });

    it('the link opens the console, and both audiences can open the page the notice names', () => {
        expect(CONSOLE_LINK).toBe('admin');
        expect(itemForView(CONSOLE_LINK)).not.toBeNull();
        expect(PURGE_NOTICE_AUDIENCE).toBe('admin:config:roles');
        expect(POSITIONS_NOTICE_AUDIENCE).toBe('hr:manage:positions');
    });

    it('the runner writes each once, frozen, and notifies nobody (FYI)', async () => {
        const store = makeRowStore(seed());
        const notify = vi.fn();
        await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [purgePermissionStep, positionsMovedStep] });
        store.tables.users.push(user(108, ORG, 15));
        await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [purgePermissionStep, positionsMovedStep] });
        const rows = store.tables.release_notices.filter((r) => r.organization_id === ORG);
        expect(rows.map((r) => `${r.module}.${r.key}`).sort()).toEqual(['console.purge_permission', 'structure.positions_moved']);
        expect(rows.find((r) => r.key === 'purge_permission')?.body).toContain('the 3 people');
        expect(notify).not.toHaveBeenCalled();
    });

    it('a dry run writes nothing', async () => {
        const store = makeRowStore(seed());
        await runUplift({ mode: 'dry-run', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [purgePermissionStep, positionsMovedStep] });
        expect(store.tables.release_notices).toEqual([]);
    });
});
