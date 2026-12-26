// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    helpV16Step, placeSystemAdminRole, HELP_UPLIFT_ACTOR, HELP_UPLIFT_MARK, SUPPORT_TRIAGE,
} from '../lib/db/uplift/steps/helpV16';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import { formatUpliftReport, upliftExitCode } from '../lib/db/uplift/report';
import type { UpliftOrg } from '../lib/db/uplift/types';
import type { RoleRow } from '../lib/db/uplift/steps/roles';
import { makeRowStore, makeFakeNotify, orgRow, systemRoleRows, type Call, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// The uplift step (lib/db/uplift/steps/helpV16.ts)
// =============================================================================
// support:triage to each org's system Admin role, placed and never guessed; never the Client role; once per org, so a later run grants
// nothing even where an owner has since taken it off; no notice and no owed work. An org whose Admin role cannot be placed reports it
// and is left open for a later run. Runs through the real runner and the real guarded handle.

const ORG = '00000000-0000-4000-8000-0000000000c1';
const TWO = '00000000-0000-4000-8000-0000000000c2';
const org: UpliftOrg = { id: ORG, slug: 'aurora', name: 'Aurora', suspended: false };
const NOW = '2026-11-05T12:00:00.000Z';
const TRIAGE = 77;
const OTHER = 78;

const seed = (roles: Row[], extra: Record<string, Row[]> = {}): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'aurora')],
    permissions: [{ id: TRIAGE, name: SUPPORT_TRIAGE }, { id: OTHER, name: 'request:create' }],
    roles,
    role_permissions: [],
    release_notices: [],
    platform_audit_log: [],
    users: [],
    ...extra,
});

const named = (names: readonly string[], isSystem: boolean, from = 1): Array<RoleRow & Row> =>
    names.map((name, i) => ({ id: from + i, organization_id: ORG, name, is_system: isSystem }));

type Store = ReturnType<typeof makeRowStore>;
const run = (store: Store, mode: 'apply' | 'dry-run' = 'apply') => runUplift({
    mode, client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(NOW), steps: [helpV16Step], version: '16.0',
});
const holders = (store: Store): number[] => store.tables.role_permissions
    .filter((g) => g.permission_id === TRIAGE).map((g) => Number(g.role_id)).sort((a, b) => a - b);
const marks = (store: Store, id = ORG): Row[] => (store.tables.platform_audit_log ?? [])
    .filter((r) => r.action === HELP_UPLIFT_MARK && r.target_id === id);
const writes = (store: Store): Call[] => store.calls.filter((c) => c.verb !== 'select');
const stepOf = (report: Awaited<ReturnType<typeof run>>, id = ORG) => report.orgs.find((o) => o.id === id)!.steps[0];

describe('the grant', () => {
    it('gives it to the system Admin role and to no other role: Client, Member and Dispatcher stay as they were', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1), {
            // A custom role is no part of it, and neither is a role that already holds something else.
            role_permissions: [{ role_id: 2, permission_id: OTHER }],
        }));
        const report = await run(store);
        expect(stepOf(report).status).toBe('ok');
        expect(holders(store)).toEqual([4]);
        expect(store.tables.role_permissions).toContainEqual(expect.objectContaining({ role_id: 2, permission_id: OTHER }));
    });

    it('never the Client role, whatever order the seeded four landed in: the Client in the fourth slot gains nothing', async () => {
        // Id order is the rule roles.ts systemAdminRoleId and lib/db/common.ts getSystemRoles read: here it names the Client.
        const store = makeRowStore(seed(named(['Admin', 'Member', 'Dispatcher', 'Client'], true)));
        await run(store);
        expect(holders(store)).toEqual([1]);
    });

    it('writes no notice and no owed work, and the step declares none', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        const report = await run(store);
        expect(store.tables.release_notices).toEqual([]);
        expect(store.tables.notifications ?? []).toEqual([]);
        expect(helpV16Step.owedSources).toEqual([]);
        expect(stepOf(report).notices).toMatchObject({ written: 0, alreadyPresent: 0 });
        expect(stepOf(report).noticeAudiences).toEqual([]);
    });

    it('is per org: each org gains it on its own Admin role, and another org\'s mark does not stand for this one', async () => {
        const store = makeRowStore({
            ...seed([...systemRoleRows(ORG, 1), ...systemRoleRows(TWO, 11)]),
            organizations: [orgRow(ORG, 'aurora'), orgRow(TWO, 'borealis')],
        });
        store.tables.platform_audit_log.push({ id: 900, action: HELP_UPLIFT_MARK, target_type: 'org', target_id: TWO });
        await run(store);
        expect(holders(store)).toEqual([4]);
        expect(marks(store)).toHaveLength(1);
    });

    it('reports what it did in the operator\'s words, and the run exits clean', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        const report = await run(store);
        expect(stepOf(report).unmatched.count).toBe(0);
        expect(stepOf(report).defaulted.map((d) => d.what).join(' ')).toMatch(/granted to the system Admin role/);
        expect(upliftExitCode(report)).toBe(0);
    });
});

describe('once per org', () => {
    it('a second run grants nothing, and writes nothing at all', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        await run(store);
        const before = writes(store).length;
        expect(holders(store)).toEqual([4]);
        await run(store);
        expect(writes(store).length).toBe(before);
        expect(marks(store)).toHaveLength(1);
    });

    it('a later run leaves the role as an owner set it: taken off, it stays off', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        await run(store);
        store.tables.role_permissions = store.tables.role_permissions.filter((g) => g.permission_id !== TRIAGE);
        const report = await run(store);
        expect(holders(store)).toEqual([]);
        expect(stepOf(report).defaulted.map((d) => d.what).join(' ')).toMatch(/earlier run/);
    });

    it('an Admin role that already holds it through Repair is marked too, so taking it off later also sticks', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1), { role_permissions: [{ role_id: 4, permission_id: TRIAGE }] }));
        await run(store);
        expect(store.calls.filter((c) => c.table === 'role_permissions' && c.verb !== 'select')).toEqual([]);
        expect(marks(store)).toHaveLength(1);
        store.tables.role_permissions = [];
        await run(store);
        expect(holders(store)).toEqual([]);
    });

    it('the mark says who and what, and carries ids only; its actor reads as nobody in the operator\'s uuid lookup', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        await run(store);
        const [mark] = marks(store);
        expect(mark).toMatchObject({ target_type: 'org', target_id: ORG, actor_uid: HELP_UPLIFT_ACTOR, details: { roleId: 4, alreadyHeld: false } });
        expect(HELP_UPLIFT_ACTOR).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        expect(JSON.stringify(mark)).not.toMatch(/aurora/i);
    });

    it('a mark that cannot be read fails the org and grants nothing, rather than granting again', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        store.fail = (c) => (c.table === 'platform_audit_log' && c.verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        const report = await run(store);
        expect(stepOf(report).status).toBe('failed');
        expect(stepOf(report).error).toMatch(/could not tell whether an earlier run granted here/);
        expect(holders(store)).toEqual([]);
        expect(upliftExitCode(report)).toBe(1);
    });

    it('a grant that fails writes no mark, and the re-run finishes', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        store.fail = (c) => (c.table === 'role_permissions' && c.verb === 'upsert' ? { code: 'XX000', message: 'boom' } : null);
        expect(stepOf(await run(store)).status).toBe('failed');
        expect(marks(store)).toEqual([]);
        store.fail = () => null;
        expect(stepOf(await run(store)).status).toBe('ok');
        expect(holders(store)).toEqual([4]);
        expect(marks(store)).toHaveLength(1);
    });

    it('a mark that fails after the grant is finished by the re-run, which grants nothing new', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        store.fail = (c) => (c.table === 'platform_audit_log' && c.verb === 'insert' ? { code: 'XX000', message: 'boom' } : null);
        const first = stepOf(await run(store));
        expect(first.status).toBe('failed');
        expect(first.error).toMatch(/a re-run finishes this/);
        expect(holders(store)).toEqual([4]);
        store.fail = () => null;
        await run(store);
        expect(marks(store)).toHaveLength(1);
        expect(marks(store)[0]).toMatchObject({ details: { alreadyHeld: true } });
    });
});

describe('an Admin role that cannot be placed is reported, never guessed', () => {
    it.each([
        ['two system roles named Admin', named(['Client', 'Admin', 'Dispatcher', 'admin '], true)],
        ['no role named Admin in an org from before the flag (the fourth role is a guess)', named(['Client', 'Member', 'Dispatcher', 'Officer'], false)],
        ['a renamed Admin beside a renamed Client (either could be the Client)', named(['Customers', 'Member', 'Dispatcher', 'Command'], true)],
        ['system roles in another shape: three, none named Admin', named(['Client', 'Member', 'Dispatcher'], true)],
        ['system roles in another shape: five, none named Admin', named(['Client', 'Member', 'Dispatcher', 'Command', 'Staff'], true)],
        ['a custom role merely named Admin, while the system roles have none', [...named(['Client', 'Member', 'Dispatcher'], true), ...named(['Admin'], false, 4)]],
        ['no roles at all', []],
    ])('%s', async (_label, roles) => {
        const store = makeRowStore(seed(roles));
        const report = await run(store);
        expect(holders(store)).toEqual([]);
        expect(marks(store)).toEqual([]);
        expect(stepOf(report)).toMatchObject({ status: 'ok', unmatched: { count: 1, ids: ['the system Admin role (not placed)'] } });
        expect(formatUpliftReport(report)).toContain('the system Admin role (not placed)');
    });

    it('nothing marks it, so the run after the org is repaired grants', async () => {
        const store = makeRowStore(seed(named(['Client', 'Member', 'Dispatcher', 'Officer'], false)));
        await run(store);
        store.tables.roles.find((r) => r.id === 4)!.name = 'Admin';
        await run(store);
        expect(holders(store)).toEqual([4]);
        expect(marks(store)).toHaveLength(1);
    });

    it('places what is certain: the role named Admin in an org from before the flag, and a system Admin renamed beside the other three seeded names', async () => {
        expect(placeSystemAdminRole(named(['Pilot', 'Admin', 'Client', 'Member', 'Dispatcher'], false))).toBe(2);
        expect(placeSystemAdminRole(named(['Client', 'Member', 'Dispatcher', 'Command'], true))).toBe(4);
        const store = makeRowStore(seed(named(['Client', 'Member', 'Dispatcher', 'Command'], true)));
        await run(store);
        expect(holders(store)).toEqual([4]);
    });

    it('a renamed Admin is not certain beside a repeated seeded name', () => {
        expect(placeSystemAdminRole(named(['Client', 'Client', 'Dispatcher', 'Command'], true))).toBeNull();
    });
});

describe('a dry run and a database', () => {
    it('a dry run says what it would do and writes nothing, mark included', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        const report = await run(store, 'dry-run');
        expect(writes(store)).toEqual([]);
        expect(stepOf(report).defaulted.map((d) => d.what).join(' ')).toMatch(/to be granted to the system Admin role/);
    });

    it('plan() holds only the read handle: it reads no presence and cannot write', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1)));
        const outcome = await helpV16Step.plan({ org, db: guardDb(store.client, 'read', 'help.v16') });
        expect(outcome.notices).toEqual([]);
        expect(writes(store)).toEqual([]);
    });

    it('with no catalogue row, a dry run reports it and an apply refuses in words with nothing written', async () => {
        const store = makeRowStore(seed(systemRoleRows(ORG, 1), { permissions: [{ id: OTHER, name: 'request:create' }] }));
        const dry = stepOf(await run(store, 'dry-run'));
        expect(dry.status).toBe('ok');
        expect(dry.unmatched.ids[0]).toMatch(/v16-upgrade.sql has not run/);
        const applied = stepOf(await run(store));
        expect(applied.status).toBe('failed');
        expect(applied.error).toMatch(/v16-upgrade.sql has not run/);
        expect(writes(store)).toEqual([]);
    });
});
