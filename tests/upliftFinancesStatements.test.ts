// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));

// =============================================================================
// The third treasury notice, finances.statements_v16 (lib/db/uplift/steps/finances.ts). FYI only, 16.0, the finances tag, no
// apply. To the treasurers (finance:manage) alone, where Finances is on: how many alts the Treasury lists had no statement when
// v16 arrived. The count is one per alt ignoring case, the same alts the checks read lists, never another org's statement; a
// read that fails or changes fails the step, so no undercount is frozen. Through the runner and the REAL reader over the same
// row store.
// =============================================================================

const h = vi.hoisted(() => ({ store: null as { client: { from: (t: string) => unknown } } | null }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store!.client.from(t), channel: () => ({ subscribe: () => undefined, send: () => undefined }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import {
    statementsStep, altsWithNoStatement, statementsNotice, STATEMENTS_BODY, STATEMENTS_KEY, FINANCES_TREASURY_LINK,
} from '../lib/db/uplift/steps/finances';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { getReleaseBriefing } from '../lib/db/releaseNotices';
import { releaseNoticeDraftProblems, releaseNoticeTagReach, releaseBodyPlain } from '../lib/releaseNotices';
import { makeFakeNotify, makeRowStore, orgRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

const ORG = '00000000-0000-4000-8000-0000000000f1';
const OTHER = '00000000-0000-4000-8000-0000000000f2';
const org: UpliftOrg = { id: ORG, slug: 'fin-org', name: 'Fin Org', suspended: false };

const account = (id: number, organizationId: string, handle: string | null, over: Row = {}): Row => (
    { id, organization_id: organizationId, game_handle: handle, is_active: true, balance_cached: 0, ...over });
const statement = (id: string, organizationId: string, handle: string): Row => ({ id, organization_id: organizationId, game_handle: handle });

/** ORG's alts as the Treasury lists them: LYRAR_BANK (two accounts, the case differing), RESERVE_ALT, OLD_ALT (archived, still holding). */
const accounts = (): Row[] => [
    account(1, ORG, 'LYRAR_BANK'),
    account(2, ORG, 'lyrar_bank'),
    account(3, ORG, 'RESERVE_ALT'),
    account(4, ORG, 'OLD_ALT', { is_active: false, balance_cached: 500 }),
    account(5, ORG, 'GONE_ALT', { is_active: false, balance_cached: 0 }),
    account(6, ORG, null),
    account(7, ORG, ''),
    account(8, OTHER, 'OTHER_ALT'),
];

const seed = (o: { finances?: boolean; accounts?: Row[]; statements?: Row[] } = {}): Record<string, Row[]> => ({
    organizations: [
        { ...orgRow(ORG, 'fin-org'), features: { finances: { enabled: o.finances ?? true } } },
        { ...orgRow(OTHER, 'other'), features: { finances: { enabled: true } } },
    ],
    roles: [...systemRoleRows(ORG, 1), ...systemRoleRows(OTHER, 21)],
    treasury_accounts: o.accounts ?? accounts(),
    treasury_statements: o.statements ?? [],
    release_notices: [],
    notifications: [],
});

const read = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'read', 't');
const planFor = async (o: Parameters<typeof seed>[0] = {}) => {
    const store = makeRowStore(seed(o));
    return { store, out: await statementsStep.plan({ org, db: read(store) }) };
};

describe('the count', () => {
    it('is one per alt ignoring case, the alts the Treasury lists: no account naming none, no alt archived at zero, no other org', async () => {
        const { store, out } = await planFor();
        expect(out.notices).toEqual([{
            module: 'finances', key: STATEMENTS_KEY, priority: 46, audiencePermission: 'finance:manage',
            title: '3 in-game alts had no statement', body: STATEMENTS_BODY, link: FINANCES_TREASURY_LINK, linkLabel: 'Have a look →',
        }]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        expect(store.calls.filter((c) => c.verb !== 'select')).toEqual([]);
    });

    it("an alt with a statement is not counted, whatever the case; another org's statement of the same name changes nothing", async () => {
        const count = async (statements: Row[]) => {
            const store = makeRowStore(seed({ statements }));
            return altsWithNoStatement(read(store), ORG);
        };
        expect(await count([])).toBe(3);
        expect(await count([statement('a', ORG, 'lyrar_BANK')])).toBe(2);
        expect(await count([statement('a', ORG, 'LYRAR_BANK'), statement('b', ORG, 'LYRAR_BANK')]), 'two statements, one alt').toBe(2);
        expect(await count([statement('a', OTHER, 'LYRAR_BANK')])).toBe(3);
        expect(await count([statement('a', ORG, 'LYRAR_BANK'), statement('b', ORG, 'RESERVE_ALT'), statement('c', ORG, 'OLD_ALT')])).toBe(0);
    });

    it("another org's rows are never read as this org's, even where they sort first", async () => {
        const rows = [account(1, OTHER, 'THEIRS_A'), account(2, OTHER, 'THEIRS_B'), account(3, ORG, 'MINE'), account(4, ORG, 'mine')];
        expect(await altsWithNoStatement(read(makeRowStore(seed({ accounts: rows }))), ORG), 'their two alts read in place of my one').toBe(1);
        const statements = [statement('a', OTHER, 'RESERVE_ALT'), statement('b', ORG, 'NO_ACCOUNT_NAMES_THIS')];
        expect(await altsWithNoStatement(read(makeRowStore(seed({ statements }))), ORG), "their statement read in place of mine").toBe(3);
    });

    it('an archived account only counts while it still holds money, overdrawn or not', async () => {
        const count = (rows: Row[]) => altsWithNoStatement(read(makeRowStore(seed({ accounts: rows }))), ORG);
        expect(await count([account(1, ORG, 'A', { is_active: false, balance_cached: 0 })])).toBe(0);
        expect(await count([account(1, ORG, 'A', { is_active: false, balance_cached: 1 })])).toBe(1);
        expect(await count([account(1, ORG, 'A', { is_active: false, balance_cached: -1 })])).toBe(1);
        expect(await count([account(1, ORG, 'A', { is_active: false, balance_cached: 0 }), account(2, ORG, 'a')]), 'the active one carries the alt').toBe(1);
    });

    it('reads every page past the server row cap, so the count is exact above it', async () => {
        const rows = Array.from({ length: 7 }, (_, i) => account(i + 1, ORG, `ALT_${i}`));
        const store = makeRowStore(seed({ accounts: rows, statements: [statement('a', ORG, 'ALT_0'), statement('b', ORG, 'ALT_6')] }));
        store.maxRows = 2;
        expect(await altsWithNoStatement(read(store), ORG)).toBe(5);
    });

    it('a read that fails fails the step, for either table: through the runner nothing of it is written', async () => {
        for (const table of ['treasury_accounts', 'treasury_statements']) {
            const store = makeRowStore(seed());
            store.fail = (call) => (call.table === table && call.verb === 'select' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
            await expect(altsWithNoStatement(read(store), ORG), table).rejects.toThrow();
            const report = await runUplift({ mode: 'apply', client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(0), steps: [statementsStep], orgFilter: 'fin-org' });
            expect(report.orgs[0].steps[0].status, table).toBe('failed');
            expect(store.tables.release_notices, table).toEqual([]);
        }
    });

    it('an org is required', async () => {
        await expect(altsWithNoStatement(read(makeRowStore(seed())), '')).rejects.toThrow('organizationId is required');
    });
});

describe('the notice', () => {
    it('admits it cannot know the past, names no alt, says one in the singular and is not written for none', async () => {
        const { out } = await planFor();
        const words = `${out.notices[0].title} ${releaseBodyPlain(out.notices[0].body)}`;
        expect(words).toContain("can't tell what happened before");
        for (const handle of ['LYRAR_BANK', 'RESERVE_ALT', 'OLD_ALT']) expect(words.toLowerCase()).not.toContain(handle.toLowerCase());
        expect(words).not.toMatch(/—|–/);
        expect(statementsNotice(1)?.title).toBe('1 in-game alt had no statement');
        expect(statementsNotice(0)).toBeNull();
        expect((await planFor({ accounts: [] })).out.notices).toEqual([]);
    });

    it('is not written while Finances is off', async () => {
        expect((await planFor({ finances: false })).out.notices).toEqual([]);
    });

    it('owes nothing, is for 16.0, applies nothing, rides the module-reach finances tag, and is registered after the other two', () => {
        expect(statementsStep).toMatchObject({ id: 'finances.statements_v16', release: '16.0', module: 'finances', rule: 'D-550', owedSources: [] });
        expect(statementsStep.apply).toBeUndefined();
        expect(releaseNoticeTagReach(statementsStep.module)).toEqual({ kind: 'module', moduleKey: 'finances' });
        const ids = UPLIFT_STEPS.map((s) => s.id);
        expect(ids.indexOf('finances.statements_v16')).toBe(ids.indexOf('finances.alt_name') + 1);
    });
});

describe('through the runner and the real reader', () => {
    const users = [10, 11, 12, 13].map((id) => ({ id, organization_id: ORG, release_seen_version: null, created_at: '2020-01-01T00:00:00.000Z' }));
    const run = (store: ReturnType<typeof makeRowStore>) => runUplift({ mode: 'apply', client: store.client, notify: makeFakeNotify(store).notify, now: () => new Date(0), steps: [statementsStep], orgFilter: 'fin-org' });

    it('reaches the treasurers alone, never a ledger reader, a desk officer or a Client; a dry run writes nothing', async () => {
        const dry = makeRowStore({ ...seed(), users });
        const report = await runUplift({ mode: 'dry-run', client: dry.client, notify: makeFakeNotify(dry).notify, now: () => new Date(0), steps: [statementsStep], orgFilter: 'fin-org' });
        expect(report.orgs[0].steps[0].notices.wouldWrite).toBe(1);
        expect(dry.writes()).toEqual([]);

        const store = makeRowStore({ ...seed(), users });
        h.store = store;
        const first = await run(store);
        expect(first.orgs[0].steps[0].status).toBe('ok');
        expect(store.tables.release_notices.map((r) => [r.organization_id, r.key, r.audience_permission])).toEqual([[ORG, STATEMENTS_KEY, 'finance:manage']]);
        expect(store.tables.notifications ?? [], 'FYI: no owed row').toEqual([]);
        const read16 = async (id: number, roleId: number, permissions: string[]) => (await getReleaseBriefing(ORG, { id, roleId, permissions }, '16.0')).notices.length;
        expect(await read16(10, 2, ['finance:manage']), 'a treasurer').toBe(1);
        expect(await read16(11, 2, ['finance:view']), 'a ledger reader').toBe(0);
        expect(await read16(12, 2, ['finance:approve']), 'a desk officer').toBe(0);
        expect(await read16(13, 1, ['finance:manage']), 'the system Client role').toBe(0);
    });

    it('is frozen at first write: a statement filed before a re-run leaves the stored count as it was', async () => {
        const store = makeRowStore({ ...seed(), users });
        await run(store);
        expect(store.tables.release_notices.map((r) => r.title)).toEqual(['3 in-game alts had no statement']);
        store.tables.treasury_statements.push(statement('a', ORG, 'LYRAR_BANK'));
        const again = await run(store);
        expect(again.orgs[0].steps[0].status).toBe('ok');
        expect(store.tables.release_notices.map((r) => r.title)).toEqual(['3 in-game alts had no statement']);
    });
});
