// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    governmentStep, departedSeatIds, endDepartedSeats, DEPARTED_END_REASON,
} from '../lib/db/uplift/steps/government';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift, formatUpliftReport } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeTagReach } from '../lib/releaseNotices';
import { makeRowStore, orgRow } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// The seats of members who left before v16 (lib/db/uplift/steps/government.ts).
// =============================================================================
// This step does it once, on release day, for members deleted before v16: plan() counts them,
// apply() ends them as 'org_left' (the generic reason deleteUser writes), only this org's, only
// open ones, only of members who are soft-deleted — and a re-run ends nothing. No notices.

const ORG = '00000000-0000-4000-8000-0000000000f1';
const OTHER = '00000000-0000-4000-8000-0000000000f2';
const org: UpliftOrg = { id: ORG, slug: 'gov-org', name: 'Gov Org', suspended: false };
const LEFT = '2026-01-01T00:00:00.000Z';
const ENDED = '2026-02-01T00:00:00.000Z';

const seat = (id: number, organizationId: string, positionId: number, userId: number, over: Row = {}): Row =>
    ({ id, organization_id: organizationId, position_id: positionId, user_id: userId, started_at: LEFT, ended_at: null, end_reason: null, ...over });
const member = (id: number, organizationId: string, deletedAt: string | null = null): Row =>
    ({ id, organization_id: organizationId, role_id: 1, deleted_at: deletedAt });

/**
 * ORG: offices 501, 502. Seats: 1 (live 101), 2 (departed 102), 3 (departed 102, a second office),
 * 4 (departed 103, ALREADY ended as 'removed'), 5 (live 104). OTHER: a departed member's open seat.
 */
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'gov-org'), orgRow(OTHER, 'other-org')],
    government_positions: [
        { id: 501, organization_id: ORG, permissions_granted: [] },
        { id: 502, organization_id: ORG, permissions_granted: ['gov:elected_official'] },
        { id: 601, organization_id: OTHER, permissions_granted: [] },
    ],
    government_position_holders: [
        seat(1, ORG, 501, 101),
        seat(2, ORG, 501, 102),
        seat(3, ORG, 502, 102),
        seat(4, ORG, 502, 103, { ended_at: ENDED, end_reason: 'removed' }),
        seat(5, ORG, 502, 104),
        seat(6, OTHER, 601, 201),
    ],
    users: [
        member(101, ORG), member(102, ORG, LEFT), member(103, ORG, LEFT), member(104, ORG),
        member(201, OTHER, LEFT),
    ],
    release_notices: [],
    notifications: [],
});

const byId = (store: ReturnType<typeof makeRowStore>, id: number) =>
    store.tables.government_position_holders.find((r) => r.id === id) as Row;

describe('plan() — counts the open seats of members who left; reads only', () => {
    it('two open seats of a departed member, none of the live ones, none already ended, none of another org', async () => {
        const store = makeRowStore(seed());
        const out = await governmentStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(out).toEqual({
            notices: [], carried: 2,
            defaulted: [{ what: 'the open office seats of members who left end as org_left', rule: 'D-20' }],
            unmatched: { count: 0, ids: [] },
        });
        expect(await departedSeatIds(guardDb(store.client, 'read', 't'), ORG)).toEqual([2, 3]);
        expect(store.writes()).toEqual([]);
    });

    it('a live member\'s seat is never counted, whatever else is true of them', async () => {
        const t = seed();
        t.users = t.users.map((u) => ({ ...u, deleted_at: null }));
        const out = await governmentStep.plan({ org, db: guardDb(makeRowStore(t).client, 'read', 't') });
        expect(out.carried).toBe(0);
        expect(out.defaulted).toEqual([]);
    });

    it('a holder whose member row is in another org is not "left" here', async () => {
        const t = seed();
        t.government_position_holders.push(seat(7, ORG, 501, 201));
        expect(await departedSeatIds(guardDb(makeRowStore(t).client, 'read', 't'), ORG)).toEqual([2, 3]);
    });

    it('an org with no office reads nothing more than the office count', async () => {
        const store = makeRowStore({ ...seed(), government_positions: [] });
        expect(await departedSeatIds(guardDb(store.client, 'read', 't'), ORG)).toEqual([]);
        expect(store.calls.map((c) => c.table)).toEqual(['government_positions']);
        expect(store.calls[0].head).toBe(true);
    });

    it('refuses a missing org before reading anything', async () => {
        const store = makeRowStore(seed());
        const db = guardDb(store.client, 'read', 't');
        await expect(departedSeatIds(db, '')).rejects.toThrow(/organizationId is required/);
        await expect(endDepartedSeats(guardDb(store.client, 'step', 't'), '', [2], ENDED)).rejects.toThrow(/organizationId is required/);
        await expect(governmentStep.plan({ org: { ...org, id: '' }, db })).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });

    it('reads are exact: a server row limit below the open seats is paged past, the same answer', async () => {
        const store = makeRowStore(seed());
        store.maxRows = 2;
        expect(await departedSeatIds(guardDb(store.client, 'read', 't'), ORG)).toEqual([2, 3]);
        expect(store.calls.filter((c) => c.table === 'government_position_holders' && !c.head).map((c) => c.range)).toEqual([[0, 3], [2, 3]]);
    });

    it('past 1,000 open seats (the default server limit) and under the cap: every departed seat is found', async () => {
        const t = seed();
        for (let i = 0; i < 1_200; i++) {
            t.users.push(member(10_000 + i, ORG, i % 2 === 0 ? LEFT : null));
            t.government_position_holders.push(seat(1_000 + i, ORG, 501, 10_000 + i));
        }
        const store = makeRowStore(t);
        store.maxRows = 1_000;
        const ids = await departedSeatIds(guardDb(store.client, 'read', 't'), ORG);
        expect(ids).toHaveLength(2 + 600);
        expect(ids.slice(0, 2)).toEqual([2, 3]);
        expect(ids.at(-1)).toBe(1_000 + 1_198);   // the last departed seat sits past row 1,000
    });

    it('seats that change mid-read fail the step rather than count part', async () => {
        const store = makeRowStore(seed());
        store.maxRows = 2;
        let pages = 0;
        store.fail = (c) => {
            if (c.table === 'government_position_holders' && !c.head && ++pages === 2) {
                store.tables.government_position_holders = store.tables.government_position_holders.filter((r) => r.id !== 1);
            }
            return null;
        };
        const p = governmentStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(/read 3 of 4 rows of the org's open office seats — the rows changed while they were read/);
    });

    it('reads no presence, no last-seen, and members only by id with deleted_at', async () => {
        const store = makeRowStore(seed());
        await governmentStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        for (const c of store.calls) {
            expect(`${c.table} ${c.columns} ${c.orders.join(' ')} ${c.preds.map((p) => p.col).join(' ')}`).not.toMatch(/last_active_at|release_seen_version|user_presence/);
            expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        }
        const rows = store.calls.filter((c) => c.table === 'users' && !c.head);
        expect(rows.map((c) => c.columns)).toEqual(['id, deleted_at']);
    });
});

describe('apply() — ends them as org_left, once', () => {
    it('ends exactly the departed members\' open seats in this org; everything else is untouched', async () => {
        const store = makeRowStore(seed());
        const snapshot = JSON.parse(JSON.stringify(store.tables.government_position_holders)) as Row[];
        const out = await governmentStep.apply?.({ org, db: guardDb(store.client, 'read', 't'), write: guardDb(store.client, 'step', 't') }, {
            notices: [], carried: 2, defaulted: [], unmatched: { count: 0, ids: [] },
        });
        expect(out?.carried).toBe(2);
        for (const id of [2, 3]) {
            expect(byId(store, id).end_reason).toBe(DEPARTED_END_REASON);
            expect(typeof byId(store, id).ended_at).toBe('string');
        }
        expect(DEPARTED_END_REASON).toBe('org_left');
        // The live seats, the seat already ended as 'removed', and the other org's seat: as they were.
        for (const id of [1, 4, 5, 6]) expect(byId(store, id)).toEqual(snapshot.find((r) => r.id === id));
        // One guarded update: this org, these ids, still open.
        const updates = store.writes();
        expect(updates).toHaveLength(1);
        expect(updates[0]).toMatchObject({ table: 'government_position_holders', verb: 'update', columns: 'id' });
        expect(updates[0].preds).toEqual([
            { op: 'eq', col: 'organization_id', val: ORG },
            { op: 'in', col: 'id', val: [2, 3] },
            { op: 'is', col: 'ended_at', val: null },
        ]);
        expect(Object.keys(updates[0].rows?.[0] ?? {}).sort()).toEqual(['end_reason', 'ended_at']);
    });

    it('a seat ended between the read and the write keeps its own reason (the update is guarded on ended_at IS NULL)', async () => {
        const store = makeRowStore(seed());
        byId(store, 3).ended_at = ENDED;
        byId(store, 3).end_reason = 'removed';
        const n = await endDepartedSeats(guardDb(store.client, 'step', 't'), ORG, [2, 3], '2026-09-23T00:00:00.000Z');
        expect(n).toBe(1);
        expect(byId(store, 3)).toMatchObject({ ended_at: ENDED, end_reason: 'removed' });
        expect(byId(store, 2)).toMatchObject({ ended_at: '2026-09-23T00:00:00.000Z', end_reason: 'org_left' });
    });

    it('nothing to end ⇒ no write at all', async () => {
        const store = makeRowStore(seed());
        expect(await endDepartedSeats(guardDb(store.client, 'step', 't'), ORG, [], ENDED)).toBe(0);
        expect(store.writes()).toEqual([]);
    });

    it('a failed write is the step\'s own error', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.verb === 'update' ? { code: '40001', message: 'could not serialize access' } : null);
        const p = endDepartedSeats(guardDb(store.client, 'step', 't'), ORG, [2], ENDED);
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow('could not end the open office seats of members who left');
    });

    it('belongs to 16.0, speaks for the government tag, and owes nobody anything', () => {
        expect(governmentStep).toMatchObject({ id: 'government.vacate_departed', release: '16.0', module: 'government', rule: 'D-20' });
        expect(governmentStep.owedSources).toEqual([]);
        expect(releaseNoticeTagReach(governmentStep.module)).toEqual({ kind: 'module', moduleKey: 'government' });
    });
});

describe('through the runner — idempotent', () => {
    it('dry-run counts and writes nothing; apply ends two; a second apply ends nothing; no notice, no notify', async () => {
        const store = makeRowStore(seed());
        const notify = vi.fn();
        const run = (mode: 'dry-run' | 'apply') => runUplift({ mode, client: store.client, notify, now: () => new Date(0), steps: [governmentStep], orgFilter: 'gov-org' });

        const dry = await run('dry-run');
        expect(dry.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 2, notices: { wouldWrite: 0 } });
        expect(store.writes()).toEqual([]);

        const first = await run('apply');
        expect(first.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 2 });
        expect(formatUpliftReport(first)).toContain('defaulted: the open office seats of members who left end as org_left (D-20)');
        const endedAt = [byId(store, 2).ended_at, byId(store, 3).ended_at];

        const second = await run('apply');
        expect(second.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 0, defaulted: [] });
        expect(store.writes().filter((c) => c.table === 'government_position_holders')).toHaveLength(1);
        expect([byId(store, 2).ended_at, byId(store, 3).ended_at]).toEqual(endedAt);
        // The other org's departed seat is its own run's.
        expect(byId(store, 6).ended_at).toBeNull();

        expect(store.tables.release_notices).toEqual([]);
        expect(notify).not.toHaveBeenCalled();
    });

    it('a write failure fails this step (exit 1) and a re-run finishes the job', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.verb === 'update' ? { code: '40001', message: 'could not serialize access' } : null);
        const failed = await runUplift({ mode: 'apply', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [governmentStep], orgFilter: 'gov-org' });
        expect(failed.orgs[0].steps[0]).toMatchObject({ status: 'failed', error: 'could not end the open office seats of members who left (40001)' });
        expect(byId(store, 2).ended_at).toBeNull();
        store.fail = () => null;
        const retry = await runUplift({ mode: 'apply', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [governmentStep], orgFilter: 'gov-org' });
        expect(retry.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 2 });
        expect(byId(store, 2).end_reason).toBe('org_left');
    });
});
