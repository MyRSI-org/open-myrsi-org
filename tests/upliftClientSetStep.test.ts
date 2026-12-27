// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import { clientSetStep, clientSetCensus, clientStripTitle, CLIENT_STRIP_BODY, ROLES_AUDIENCE } from '../lib/db/uplift/steps/roles';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems } from '../lib/releaseNotices';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { makeRowStore, orgRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// Security stage 2: at release every permission on the system Client role beyond the Client set is taken off, once per org,
// from the Client role only; one notice to the people who edit permission sets says how many.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const org: UpliftOrg = { id: ORG, slug: 'client-org', name: 'Client Org', suspended: false };

// Client 11, Member 12, Dispatcher 13, Admin 14 in ORG; the other org's Client is 21.
const PERMS: Row[] = [
    ...CLIENT_DEFAULT_PERMS.map((name, i) => ({ id: 100 + i, name })),
    { id: 200, name: 'request:triage' },
    { id: 201, name: 'admin:access' },
    { id: 202, name: 'request:dispatch' },
];
const allowedIds = CLIENT_DEFAULT_PERMS.map((_, i) => 100 + i);
const grant = (roleId: number, permissionId: number): Row => ({ role_id: roleId, permission_id: permissionId });

function world() {
    return makeRowStore({
        organizations: [orgRow(ORG, 'client-org'), orgRow(OTHER, 'other-org')],
        roles: [...systemRoleRows(ORG, 11), ...systemRoleRows(OTHER, 21)],
        permissions: PERMS,
        role_permissions: [
            ...allowedIds.map((id) => grant(11, id)), grant(11, 200), grant(11, 201),
            grant(12, 200), grant(13, 202), grant(14, 201),
            grant(21, 200), grant(21, 100),
        ],
    });
}
const held = (store: ReturnType<typeof world>, roleId: number) =>
    store.tables.role_permissions.filter((r) => r.role_id === roleId).map((r) => r.permission_id).sort();

describe('roles.client_set', () => {
    it('plan counts the grants beyond the Client set and writes nothing', async () => {
        const store = world();
        const out = await clientSetStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
        expect(store.writes()).toEqual([]);
        expect(out.defaulted).toEqual([{ what: '2 Client grants beyond the Client set to go', rule: 'D-321' }]);
        expect(out.carried).toBe(allowedIds.length);
        expect(out.notices).toHaveLength(1);
        expect(out.notices[0]).toMatchObject({ module: 'roles', audiencePermission: ROLES_AUDIENCE, title: clientStripTitle(2), body: CLIENT_STRIP_BODY });
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
    });

    it('apply takes off exactly the excess on the Client role, nothing on any other role or org; a re-run writes nothing', async () => {
        const store = world();
        const before12 = held(store, 12); const before13 = held(store, 13); const before14 = held(store, 14); const before21 = held(store, 21);
        const out = await clientSetStep.apply!({ org, db: guardDb(store.client, 'read', 'test'), write: guardDb(store.client, 'step', 'test') }, await clientSetStep.plan({ org, db: guardDb(store.client, 'read', 'test') }));
        expect(held(store, 11)).toEqual([...allowedIds].sort());
        expect([held(store, 12), held(store, 13), held(store, 14), held(store, 21)]).toEqual([before12, before13, before14, before21]);
        expect(out.defaulted).toEqual([{ what: '2 Client grants beyond the Client set went', rule: 'D-321' }]);
        const writes = store.writes().length;
        const again = await clientSetStep.apply!({ org, db: guardDb(store.client, 'read', 'test'), write: guardDb(store.client, 'step', 'test') }, out);
        expect(store.writes().length).toBe(writes);
        expect(again.notices).toEqual([]);
        expect(again.defaulted).toEqual([]);
    });

    it('a Client role that cannot be placed refuses the org, nothing stripped on a guess', async () => {
        const store = world();
        store.tables.roles = store.tables.roles.map((r) => (r.id === 11 ? { ...r, name: 'Guests', is_system: false } : r));
        await expect(clientSetCensus(guardDb(store.client, 'read', 'test'), ORG)).rejects.toBeInstanceOf(UpliftStepError);
        expect(store.writes()).toEqual([]);
    });

    it('the runner in apply mode strips and writes the one notice; dry-run strips nothing', async () => {
        const dry = world();
        await runUplift({ mode: 'dry-run', client: dry.client, notify: vi.fn(), now: () => new Date(0), steps: [clientSetStep] });
        expect(held(dry, 11)).toContain(200);
        const wet = world();
        const report = await runUplift({ mode: 'apply', client: wet.client, notify: vi.fn(), now: () => new Date(0), steps: [clientSetStep] });
        const mine = report.orgs.find((o) => o.id === ORG)?.steps.find((s) => s.stepId === 'roles.client_set');
        expect(mine?.status).toBe('ok');
        expect(held(wet, 11)).toEqual([...allowedIds].sort());
        expect(held(wet, 21)).toEqual([100]);
        expect(wet.tables.release_notices?.some((n) => n.key === 'client_set_trimmed' && n.organization_id === ORG)).toBe(true);
    });
});
