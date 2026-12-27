// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));

// =============================================================================
// to its own audience, counts and a link, never a name:
//   fleet_loans_carried  fleet:manage_own  only with an open carried (unrecorded) loan
//   fleet_maintenance    fleet:manage      always; the count of open loans with no borrower recorded, when there is one
//   fleet_diagrams       fleet:view        only where fleet groups exist
// Through the runner and the REAL reader (lib/db/releaseNotices.ts over the same row store): each audience reads its own,
// a Client by its role id reads none, and a re-run writes nothing new.
// =============================================================================

const h = vi.hoisted(() => ({ store: null as { client: { from: (t: string) => unknown } } | null }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store!.client.from(t), channel: () => ({ subscribe: () => undefined, send: () => undefined }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import {
    fleetLoansV16Step, fleetLoansV16Notices, fleetLoansCensus, LOANS_CARRIED_BODY, maintenanceBody,
    LOANS_CARRIED_KEY, MAINTENANCE_KEY, DIAGRAMS_KEY, HANGAR_LINK, MAINTENANCE_LINK, DIAGRAMS_LINK,
} from '../lib/db/uplift/steps/fleetLoansV16';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { getReleaseBriefing } from '../lib/db/releaseNotices';
import { releaseNoticeDraftProblems, releaseNoticeTagReach, releaseBodyPlain } from '../lib/releaseNotices';
import { parseAddress } from '../lib/addressable';
import { americanSpellings } from './fixtures/britishSpelling';
import { makeRowStore, makeFakeNotify, orgRow, systemRoleRows, type Row } from './fixtures/upliftRowStore';

const ORG = '00000000-0000-4000-8000-0000000000f1';
const OFF = '00000000-0000-4000-8000-0000000000f2';
const org: UpliftOrg = { id: ORG, slug: 'fleet', name: 'Fleet', suspended: false };
const off: UpliftOrg = { id: OFF, slug: 'grounded', name: 'Grounded', suspended: false };
const PARTNER = '00000000-0000-4000-8000-0000000000f9';

let next = 0;
const loan = (over: Row = {}): Row => ({
    id: `66666666-0000-4000-8000-${String(++next).padStart(12, '0')}`, organization_id: ORG, user_ship_id: next, source: 'unrecorded',
    borrower_user_id: null, borrower_org_id: null, borrower_label: null, returned_at: null, ...over,
});

type Over = { loans?: Row[]; groups?: Row[] };
// ORG: two carried loans with no borrower, one carried and since named, one issued to a member, one to a partner org, one
// carried and returned, and another org's carried loan. Two fleet groups. OFF has Fleet switched off.
const seed = (o: Over = {}): Record<string, Row[]> => ({
    organizations: [
        { ...orgRow(ORG, 'fleet'), features: {} },
        { ...orgRow(OFF, 'grounded'), features: { fleet: { enabled: false } } },
    ],
    roles: [...systemRoleRows(ORG, 1), ...systemRoleRows(OFF, 11)],
    fleet_loans: o.loans ?? [
        loan(), loan(),
        loan({ borrower_user_id: 40 }),
        loan({ source: 'issued', borrower_user_id: 41 }),
        loan({ source: 'issued', borrower_org_id: PARTNER, borrower_label: 'Allied Wing' }),
        loan({ returned_at: '2026-10-01T00:00:00.000Z' }),
        loan({ organization_id: OFF }),
    ],
    fleet_groups: o.groups ?? [{ id: 1, organization_id: ORG }, { id: 2, organization_id: ORG }, { id: 3, organization_id: OFF }],
    release_notices: [],
});

const read = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'read', 't');
const planFor = async (o: Over = {}, who: UpliftOrg = org) => {
    const store = makeRowStore(seed(o));
    return { store, out: await fleetLoansV16Step.plan({ org: who, db: read(store) }) };
};
const keysFor = async (o: Over = {}) => (await planFor(o)).out.notices.map((n) => n.key);

describe('the step', () => {
    it('is registered last, for 16.0, under the fleet tag (module reach), fyi only: owing nothing, no apply', () => {
        expect(UPLIFT_STEPS.at(-7)).toBe(fleetLoansV16Step);
        expect(fleetLoansV16Step).toMatchObject({ id: 'fleet.loans_v16', release: '16.0', module: 'fleet', owedSources: [] });
        expect(fleetLoansV16Step.apply).toBeUndefined();
        expect(releaseNoticeTagReach('fleet')).toEqual({ kind: 'module', moduleKey: 'fleet' });
    });
});

describe('the notices', () => {
    it("each in the plan's words, to its own audience, counts only", async () => {
        const { out } = await planFor();
        expect(out.notices.map((n) => [n.key, n.audiencePermission, n.link])).toEqual([
            [LOANS_CARRIED_KEY, 'fleet:manage_own', HANGAR_LINK],
            [MAINTENANCE_KEY, 'fleet:manage', MAINTENANCE_LINK],
            [DIAGRAMS_KEY, 'fleet:view', DIAGRAMS_LINK],
        ]);
        const body = (k: string) => releaseBodyPlain(out.notices.find((n) => n.key === k)!.body);
        // Three open carried loans (a returned one and another org's are not counted; one named since still is): the condition
        // only, the body names no figure (the org's count is not the reader's own ships).
        expect(body(LOANS_CARRIED_KEY)).toBe('Ships marked Lent out became loans when v16 arrived. If one of yours was, say who has it and when it is due, from its record.');
        // Two open loans with no borrower: the named carried loan, the member's and the partner org's all have one.
        expect(body(MAINTENANCE_KEY)).toBe('Find them under Fleet › Maintenance. 2 loans had no borrower recorded when v16 arrived.');
        expect(body(DIAGRAMS_KEY)).toBe('It sits beside any you draw.');
        for (const n of out.notices) {
            expect(releaseNoticeDraftProblems(n), n.key).toEqual([]);
            expect(americanSpellings(`${n.title} ${n.body}`), n.key).toEqual([]);
            expect(`${n.title} ${n.body}`, n.key).not.toMatch(/—|–|\*\*/);
            // Never a name: not the partner's label, not anyone's.
            expect(`${n.title} ${n.body}`, n.key).not.toMatch(/Allied Wing/);
        }
    });

    it('one reads in the singular', () => {
        expect(LOANS_CARRIED_BODY).toBe('Ships marked Lent out became loans when v16 arrived. If one of yours was, say who has it and when it is due, from its record.');
        expect(maintenanceBody(1)).toBe('Find them under Fleet › Maintenance. 1 loan had no borrower recorded when v16 arrived.');
        expect(maintenanceBody(1200)).toBe('Find them under Fleet › Maintenance. 1,200 loans had no borrower recorded when v16 arrived.');
    });

    it('each link opens the page it names', () => {
        expect(parseAddress(HANGAR_LINK)).toMatchObject({ view: 'fleet', fleetPage: 'hangar' });
        expect(parseAddress(MAINTENANCE_LINK)).toMatchObject({ view: 'fleet', fleetPage: 'maintenance' });
        expect(parseAddress(DIAGRAMS_LINK)).toMatchObject({ view: 'fleet', fleetPage: 'diagrams' });
    });
});

describe('each condition false writes nothing', () => {
    it('Fleet off: no notice, and nothing past the switch is read', async () => {
        const { store, out } = await planFor({}, off);
        expect(out.notices).toEqual([]);
        expect([...new Set(store.calls.map((c) => c.table))]).toEqual(['organizations']);
    });

    it('no carried loan: no carried notice; no group: no diagrams notice; Maintenance stays, its count only when there is one', async () => {
        const issued = [loan({ source: 'issued', borrower_user_id: 41 }), loan({ returned_at: '2026-10-01T00:00:00.000Z' }), loan({ organization_id: OFF })];
        expect(await keysFor({ loans: issued })).toEqual([MAINTENANCE_KEY, DIAGRAMS_KEY]);
        const { out } = await planFor({ loans: issued, groups: [{ id: 3, organization_id: OFF }] });
        expect(out.notices.map((n) => n.key)).toEqual([MAINTENANCE_KEY]);
        expect(releaseBodyPlain(out.notices[0].body)).toBe('Find them under Fleet › Maintenance.');
        expect(fleetLoansV16Notices({ on: false, carried: 3, noBorrower: 2, groups: 2 })).toEqual([]);
    });

    it('a read that fails fails the step: through the runner nothing of it is written', async () => {
        for (const table of ['fleet_loans', 'fleet_groups']) {
            const store = makeRowStore(seed());
            store.fail = (call) => (call.table === table && call.verb === 'select' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
            await expect(fleetLoansCensus(read(store), ORG), table).rejects.toThrow();
            const report = await runUplift({ mode: 'apply', client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(0), steps: [fleetLoansV16Step], orgFilter: 'fleet' });
            expect(report.orgs[0].steps[0].status, table).toBe('failed');
            expect(store.tables.release_notices, table).toEqual([]);
        }
    });
});

describe('through the runner and the real reader', () => {
    const users = [10, 11, 12, 13, 14].map((id) => ({ id, organization_id: ORG, release_seen_version: null, created_at: '2020-01-01T00:00:00.000Z' }));

    it('the dry run writes nothing', async () => {
        const store = makeRowStore(seed());
        const report = await runUplift({ mode: 'dry-run', client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(0), steps: [fleetLoansV16Step] });
        expect(report.orgs.find((o) => o.id === ORG)!.steps[0].notices.wouldWrite).toBe(3);
        expect(report.orgs.find((o) => o.id === OFF)!.steps[0].notices.wouldWrite).toBe(0);
        expect(store.writes()).toEqual([]);
    });

    it('each notice to its audience only, never to a Client; a re-run writes nothing new', async () => {
        const store = makeRowStore({ ...seed(), users });
        h.store = store;
        const run = () => runUplift({ mode: 'apply', client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(0), steps: [fleetLoansV16Step] });
        const first = await run();
        expect(first.orgs.every((o) => o.steps.every((s) => s.status === 'ok'))).toBe(true);
        expect(store.tables.release_notices.map((r) => [r.organization_id, r.key])).toEqual([[ORG, LOANS_CARRIED_KEY], [ORG, MAINTENANCE_KEY], [ORG, DIAGRAMS_KEY]]);
        expect(store.tables.notifications ?? []).toEqual([]);
        const keysOf = async (id: number, roleId: number, permissions: string[]) => {
            const b = await getReleaseBriefing(ORG, { id, roleId, permissions }, '16.0');
            const keyOf = new Map(store.tables.release_notices.map((r) => [r.id, r.key]));
            return b.notices.map((n) => keyOf.get(n.id));
        };
        expect(await keysOf(10, 1, ['fleet:view', 'fleet:manage_own', 'fleet:manage']), 'the system Client role').toEqual([]);
        expect(await keysOf(11, 2, ['fleet:manage_own'])).toEqual([LOANS_CARRIED_KEY]);
        expect(await keysOf(12, 2, ['fleet:view'])).toEqual([DIAGRAMS_KEY]);
        // fleet:manage satisfies fleet:view (the ladder), never fleet:manage_own.
        expect(await keysOf(13, 3, ['fleet:manage'])).toEqual([MAINTENANCE_KEY, DIAGRAMS_KEY]);
        expect(await keysOf(14, 2, ['operations:view']), 'no fleet permission').toEqual([]);
        // Again: frozen at first write.
        const again = await run();
        expect(again.orgs.find((o) => o.id === ORG)!.steps[0].notices).toMatchObject({ written: 0, alreadyPresent: 3 });
        expect(store.tables.release_notices).toHaveLength(3);
    });
});
