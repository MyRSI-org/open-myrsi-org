// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { toolsV16Step, TOOLS_V16_RULE } from '../lib/db/uplift/steps/toolsV16';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { runUplift } from '../lib/db/uplift/runner';
import { formatUpliftReport, upliftExitCode } from '../lib/db/uplift/report';
import { makeRowStore, makeFakeNotify, orgRow, type Call, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// tools.v16, External Tools' audience from tier words to one value
// =============================================================================
// Each link is mapped once through the tier map, by the real runner over the real guarded handle. A second run writes nothing. It
// sends no notice and owes no work. A word it cannot read is left (it reads as editors only) and reported by id. Another org's
// links are never touched.

const ORG = '00000000-0000-4000-8000-0000000000d1';
const TWO = '00000000-0000-4000-8000-0000000000d2';
const NOW = '2026-11-07T12:00:00.000Z';

const link = (id: number, audience: unknown, organizationId = ORG): Row => ({ id, organization_id: organizationId, title: `Secret title ${id}`, audience });
const seed = (links: Row[], extra: Record<string, Row[]> = {}): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'aurora')],
    external_tools: links,
    release_notices: [],
    notifications: [],
    users: [],
    ...extra,
});

type Store = ReturnType<typeof makeRowStore>;
const run = (store: Store, mode: 'apply' | 'dry-run' = 'apply') => {
    const fake = makeFakeNotify(store);
    return runUplift({ mode, client: store.client, notify: fake.notify, now: () => new Date(NOW), steps: [toolsV16Step], version: '16.0' });
};
const audienceOf = (store: Store, id: number): unknown => store.tables.external_tools.find((r) => r.id === id)?.audience;
const writes = (store: Store): Call[] => store.calls.filter((c) => c.verb !== 'select');
const stepOf = (report: Awaited<ReturnType<typeof run>>, id = ORG) => report.orgs.find((o) => o.id === id)!.steps[0];

describe('the tier map, on the data', () => {
    it.each<[string, string[], string]>([
        ['holds Member', ['Member', 'Dispatcher', 'Admin'], 'everyone'],
        ['Member alone', ['Member'], 'everyone'],
        ['Dispatcher without Member', ['Dispatcher', 'Admin'], 'request:dispatch'],
        ['Admin alone', ['Admin'], 'admin:access'],
        ['Client alone', ['Client'], 'admin:config:tools'],
        ['empty', [], 'admin:config:tools'],
    ])('%s: %j goes to %s', async (_row, stored, to) => {
        const store = makeRowStore(seed([link(1, stored)]));
        const report = await run(store);
        expect(stepOf(report).status).toBe('ok');
        expect(audienceOf(store, 1)).toEqual([to]);
    });

    it('a dry run reports the same and writes nothing', async () => {
        const store = makeRowStore(seed([link(1, ['Member']), link(2, ['Admin'])]));
        const report = await run(store, 'dry-run');
        expect(writes(store)).toEqual([]);
        expect(audienceOf(store, 1)).toEqual(['Member']);
        expect(stepOf(report).defaulted.map((d) => d.what)).toEqual(['1 link to go to admin:access', '1 link to go to everyone']);
    });
});

describe('once', () => {
    it('a second run writes nothing, and says the links are carried', async () => {
        const store = makeRowStore(seed([link(1, ['Member']), link(2, ['Dispatcher']), link(3, ['Admin']), link(4, ['Client']), link(5, [])]));
        await run(store);
        const first = writes(store).length;
        expect(first).toBe(5);
        const after = store.tables.external_tools.map((r) => r.audience);
        const again = await run(store);
        expect(writes(store)).toHaveLength(first);
        expect(store.tables.external_tools.map((r) => r.audience)).toEqual(after);
        expect(stepOf(again)).toMatchObject({ status: 'ok', carried: 5, defaulted: [] });
    });

    it('a link an editor has already set is not touched, a permission or everyone', async () => {
        const store = makeRowStore(seed([link(1, ['everyone']), link(2, ['wiki:view'])]));
        await run(store);
        expect(writes(store)).toEqual([]);
    });

    it('a write that fails fails the org, and the re-run finishes the rest', async () => {
        const store = makeRowStore(seed([link(1, ['Member']), link(2, ['Admin'])]));
        store.fail = (call: Call) => (call.table === 'external_tools' && call.verb === 'update' && call.preds.some((p) => p.col === 'id' && p.val === 2)
            ? { code: 'XX000', message: 'boom' } : null);
        expect(stepOf(await run(store)).status).toBe('failed');
        expect(audienceOf(store, 1)).toEqual(['everyone']);
        expect(audienceOf(store, 2)).toEqual(['Admin']);
        store.fail = () => null;
        expect(stepOf(await run(store)).status).toBe('ok');
        expect(audienceOf(store, 2)).toEqual(['admin:access']);
    });
});

describe('what it does not do', () => {
    it('sends no notice and owes no work, in any org, with links to map', async () => {
        const store = makeRowStore(seed([link(1, ['Member']), link(2, ['Admin'])]));
        const fake = makeFakeNotify(store);
        const report = await runUplift({ mode: 'apply', client: store.client, notify: fake.notify, now: () => new Date(NOW), steps: [toolsV16Step], version: '16.0' });
        expect(stepOf(report).status).toBe('ok');
        expect(store.tables.release_notices).toEqual([]);
        expect(store.tables.notifications ?? []).toEqual([]);
        expect(fake.inputs).toEqual([]);
        expect(toolsV16Step.owedSources).toEqual([]);
        expect(writes(store).every((c) => c.table === 'external_tools')).toBe(true);
    });

    it('leaves a word it cannot read and reports the id, and the report never carries a title', async () => {
        const store = makeRowStore(seed([link(1, ['Officer']), link(2, ['warrant:view']), link(3, ['Member'])]));
        const report = await run(store);
        expect(audienceOf(store, 1)).toEqual(['Officer']);
        expect(audienceOf(store, 2)).toEqual(['warrant:view']);
        expect(audienceOf(store, 3)).toEqual(['everyone']);
        expect(stepOf(report).unmatched).toEqual({ count: 2, ids: ['1', '2'] });
        expect(formatUpliftReport(report)).not.toContain('Secret title');
        expect(upliftExitCode(report)).toBe(0);
    });

    it("writes only the org's own links: another org's stay as they were until its own turn, each by its org", async () => {
        const store = makeRowStore(seed([link(1, ['Member']), link(2, ['Admin'], TWO)], { organizations: [orgRow(ORG, 'aurora'), orgRow(TWO, 'borealis')] }));
        const report = await run(store);
        expect(stepOf(report, ORG).status).toBe('ok');
        expect(stepOf(report, TWO).status).toBe('ok');
        expect(audienceOf(store, 1)).toEqual(['everyone']);
        expect(audienceOf(store, 2)).toEqual(['admin:access']);
        for (const w of writes(store)) expect(w.preds.map((p) => p.col)).toEqual(expect.arrayContaining(['id', 'organization_id']));
        const one = writes(store).find((w) => w.preds.some((p) => p.col === 'id' && p.val === 2));
        expect(one?.preds.find((p) => p.col === 'organization_id')?.val).toBe(TWO);
    });

    it('is registered once, for 16.0, under a registered tag, by the rule that authorises it', () => {
        expect(UPLIFT_STEPS.filter((s) => s.id === 'tools.v16')).toEqual([toolsV16Step]);
        expect(toolsV16Step).toMatchObject({ release: '16.0', module: 'external_tools', rule: TOOLS_V16_RULE });
    });
});
