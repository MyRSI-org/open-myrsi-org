// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { runUplift, runnerDbFor, formatUpliftReport, upliftExitCode, ORG_PAGE_SIZE, describeUpliftError } from '../lib/db/uplift/runner';
import { guardDb } from '../lib/db/uplift/context';
import {
    clientRoleHoldsPermission, countOwedRows, readStoredNotices, toReleaseNoticeRow, writeReleaseNotices,
} from '../lib/db/uplift/notices';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { dutyStep } from '../lib/db/uplift/steps/duty';
import { UpliftGuardError, UpliftRefusal, UpliftStepError } from '../lib/db/uplift/types';
import type { StepOutcome, UpliftDb, UpliftStep, UpliftReadCtx, UpliftReport } from '../lib/db/uplift/types';
import type { ReleaseNoticeDraft } from '../lib/releaseNotices';
// The steps here are 16.0's: the runner keys on the build's release line, which moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import { RELEASE_KEY } from '../lib/version';
import { makeRowStore, makeFakeNotify, orgRow, brandingRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The uplift runner (lib/db/uplift/runner.ts), end to end over a row-store fake, and the guard
// (context.ts) over the REAL supabase-js client.
// =============================================================================
// A one-shot idempotent script, --dry-run, a per-org report, no presence, rows frozen at first
// write, owed work through notify() only after an exists-check. Each rule below is a test that
// fails when its guard is removed (the orchestrator mutation-tests them).

const ORG_A = '00000000-0000-4000-8000-00000000000a';
const ORG_B = '00000000-0000-4000-8000-00000000000b';
const ORG_C = '00000000-0000-4000-8000-00000000000c';
const NOW = () => new Date('2026-09-23T10:00:00.000Z');

/** fleet:manage — the synthetic owed step's audience; each org's Admin holds it, its Client does not. */
const FLEET_MANAGE_ID = 501;

const seed = (): Record<string, Row[]> => ({
    organizations: [
        orgRow(ORG_B, 'bravo'),
        orgRow(ORG_A, 'alpha'),
        orgRow(ORG_C, 'charlie', { suspendedAt: '2026-09-01T00:00:00.000Z' }),
    ],
    settings: [
        brandingRow(ORG_A, { dutyMode: 'availability', dutyTimeoutMinutes: 45 }),
        brandingRow(ORG_B, { dutyMode: 'off' }),
        // ORG_C has no settings row at all.
    ],
    release_notices: [],
    users: [{ id: 1, organization_id: ORG_A, release_seen_version: null }],
    notifications: [],
    roles: [...systemRoleRows(ORG_A, 11), ...systemRoleRows(ORG_B, 21), ...systemRoleRows(ORG_C, 31)],
    permissions: [{ id: FLEET_MANAGE_ID, name: 'fleet:manage' }, { id: FLEET_MANAGE_ID + 1, name: 'support:triage' }],
    role_permissions: [14, 24, 34].map((roleId) => ({ role_id: roleId, permission_id: FLEET_MANAGE_ID })),
});

const outcome = (notices: ReleaseNoticeDraft[], extra: Partial<StepOutcome> = {}): StepOutcome =>
    ({ notices, carried: 0, defaulted: [], unmatched: { count: 0, ids: [] }, ...extra });

/** A registered tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS) — an unregistered one is refused at write. */
const TAG = 'wiki';

const draft = (over: Partial<ReleaseNoticeDraft> = {}): ReleaseNoticeDraft => ({
    module: TAG, key: 'one', priority: 50, audiencePermission: null,
    title: 'A plain title', body: 'A plain body with 3 things counted.', ...over,
});

const stepOf = (id: string, plan: (ctx: UpliftReadCtx) => Promise<StepOutcome>, extra: Partial<UpliftStep> = {}): UpliftStep =>
    ({ id, release: RELEASE_KEY, module: TAG, rule: 'D-1', owedSources: [], plan, ...extra });

/**
 * A step that owes work, declared with its resolver. SHAPE-ONLY: `fleet:update_ship` is a
 * registered action whose handler resolves nothing — it exercises the runner's path, it is not a
 * resolve pair to copy (tests/upliftRegistryParity.test.ts's tripwire says what a real one needs).
 */
const OWED_SOURCE = { source: 'fleet', resolvedBy: 'fleet:update_ship', category: 'work' as const };
const owedDraft = (): ReleaseNoticeDraft => ({
    module: 'fleet', key: 'placements', priority: 5, audiencePermission: 'fleet:manage',
    title: "6 hull placements couldn't be moved", body: 'Listed, not lost.', link: 'fleet', linkLabel: 'See the six →',
    action: { source: 'fleet', sourceId: 'uplift-16.0-placements' },
});
const owedStep = stepOf('fleet.placements', async () => outcome([owedDraft()]), { module: 'fleet', owedSources: [OWED_SOURCE] });

/** The runner's own owed-work row for the owed draft's subject, as notify() writes it. */
const upliftOwedRow = (id: number, organizationId: string, over: Row = {}): Row => ({
    id, organization_id: organizationId, source: 'fleet', source_id: 'uplift-16.0-placements',
    kind: 'action', type: 'release_notice', voice: 'build', resolved_at: null, ...over,
});

const run = (store: RowStore, mode: 'dry-run' | 'apply', extra: Partial<Parameters<typeof runUplift>[0]> = {}) => {
    const fake = makeFakeNotify(store);
    const notify = vi.fn(fake.notify);
    return { notify, promise: runUplift({ mode, client: store.client, notify, now: NOW, ...extra }) };
};

const stepReport = (r: UpliftReport, orgId: string, stepId: string) => {
    const org = r.orgs.find((o) => o.id === orgId);
    const s = org?.steps.find((x) => x.stepId === stepId);
    if (!s) throw new Error(`no report for ${orgId} / ${stepId}`);
    return s;
};

describe('dry-run is read-only by construction', () => {
    it('makes no write call, never calls notify, never calls apply(), and hands plan() no write handle', async () => {
        const store = makeRowStore(seed());
        const apply = vi.fn(async () => outcome([]));
        const planCtxKeys: string[][] = [];
        const probe = stepOf('probe.ctx', async (ctx) => { planCtxKeys.push(Object.keys(ctx).sort()); return outcome([]); }, { apply });
        const { notify, promise } = run(store, 'dry-run', { steps: [dutyStep, owedStep, probe] });
        const report = await promise;
        expect(store.writes()).toEqual([]);
        expect(notify).not.toHaveBeenCalled();
        expect(apply).not.toHaveBeenCalled();
        expect(planCtxKeys.every((k) => k.join(',') === 'db,org')).toBe(true);
        expect(stepReport(report, ORG_A, 'duty.shift_clock').notices).toMatchObject({ wouldWrite: 2, written: 0, alreadyPresent: 0 });
        expect(stepReport(report, ORG_A, 'fleet.placements').owed).toMatchObject({ wouldWrite: 1, written: 0 });
        expect(store.tables.release_notices).toEqual([]);
        expect(upliftExitCode(report)).toBe(0);
    });

    it('a step that tries to write during a dry-run fails ALONE — the guard refuses, the rest of the run completes', async () => {
        const store = makeRowStore(seed());
        const sneaky = stepOf('sneaky.write', async (ctx) => {
            await ctx.db.from('settings').update({ value: {} }).eq('organization_id', ctx.org.id);
            return outcome([]);
        });
        const { promise } = run(store, 'dry-run', { steps: [sneaky, dutyStep] });
        const report = await promise;
        expect(store.writes()).toEqual([]);
        expect(stepReport(report, ORG_A, 'sneaky.write').status).toBe('failed');
        expect(stepReport(report, ORG_A, 'sneaky.write').error).toMatch(/only read/);
        expect(stepReport(report, ORG_A, 'duty.shift_clock').status).toBe('ok');
        expect(upliftExitCode(report)).toBe(1);
    });
});

describe('a step belongs to one release', () => {
    it("a run of a release with no step (16.2) over the REAL registry runs nothing, reads nothing, writes no release_notices row, and says why (exit 0)", async () => {
        expect(UPLIFT_STEPS.some((s) => s.release === '16.2')).toBe(false);
        for (const mode of ['dry-run', 'apply'] as const) {
            const store = makeRowStore(seed());
            const { notify, promise } = run(store, mode, { version: '16.2' });
            const report = await promise;
            expect(report.steps).toEqual([]);
            expect(report.orgs).toEqual([]);
            expect(report.notes).toContain('no uplift step belongs to release 16.2 — nothing to write');
            expect(store.tables.release_notices).toEqual([]);
            expect(store.calls).toEqual([]);
            expect(notify).not.toHaveBeenCalled();
            expect(upliftExitCode(report)).toBe(0);
            expect(formatUpliftReport(report)).toContain('note: no uplift step belongs to release 16.2 — nothing to write');
        }
    });

    it('only the steps of the run\'s own release line run — a 16.0 step never runs at 16.1, a 16.1 step never at 16.0', async () => {
        const later = stepOf('wiki.later', async () => outcome([draft({ key: 'later' })]), { release: '16.1' });
        const at161 = makeRowStore(seed());
        const r161 = await run(at161, 'apply', { steps: [dutyStep, later], version: '16.1', orgFilter: 'alpha' }).promise;
        expect(r161.steps.map((s) => s.id)).toEqual(['wiki.later']);
        expect(at161.tables.release_notices.map((r) => [r.version, r.module, r.key])).toEqual([['16.1', 'wiki', 'later']]);
        const at160 = makeRowStore(seed());
        const r160 = await run(at160, 'apply', { steps: [dutyStep, later], version: '16.0', orgFilter: 'alpha' }).promise;
        expect(r160.steps.map((s) => s.id)).toEqual(['duty.shift_clock']);
        expect(at160.tables.release_notices.every((r) => r.module === 'duty' && r.version === '16.0')).toBe(true);
    });

    it('a step with no release, or a malformed one, refuses the WHOLE run — even when it is not this run\'s release', async () => {
        for (const release of [undefined, '16', '16.0.0', 'v16.1', '']) {
            const store = makeRowStore(seed());
            const bad = stepOf('wiki.bad', async () => outcome([]), { release: release as string });
            await expect(run(store, 'apply', { steps: [dutyStep, bad] }).promise).rejects.toThrow(/release must be the release line/);
            expect(store.calls).toEqual([]);
        }
    });
});

describe('apply — frozen at first write, idempotent', () => {
    it('writes each notice once; a second run writes nothing, reports every row already present, and leaves the text unchanged', async () => {
        const store = makeRowStore(seed());
        const first = await run(store, 'apply').promise;
        expect(stepReport(first, ORG_A, 'duty.shift_clock').notices).toMatchObject({ written: 2, alreadyPresent: 0 });
        expect(stepReport(first, ORG_B, 'duty.shift_clock').notices).toMatchObject({ written: 1, alreadyPresent: 0 });
        const snapshot = JSON.stringify(store.tables.release_notices);
        // Modules where all six switches read on; three People Ops notices in each org (recruitment, the two case permissions,
        // "Former member"; the rest are written only where there is a case, a track, a transfer, an appeal or a level 4
        // clearance, and no seed has one).
        expect(store.tables.release_notices).toHaveLength(2 + 1 + 2 + 3 * 3 + 3 + 3 * 4 + 3 + 3 + 3 * 2 + 3 * 3 + 3 + 3 + 3); // The Events tab notice in each org (Operations reads on); the two kit notices in each org (no seed has a place); Notifications in each org; Maintenance's notice in each org (Fleet reads on; no seed has a carried loan or a fleet group)
        for (const r of store.tables.release_notices) expect(r.version).toBe(RELEASE_KEY);

        const second = await run(store, 'apply').promise;
        for (const org of second.orgs) {
            for (const s of org.steps) {
                expect(s.notices.written).toBe(0);
                expect(s.notices.drift).toEqual([]);
            }
        }
        expect(stepReport(second, ORG_A, 'duty.shift_clock').notices.alreadyPresent).toBe(2);
        expect(JSON.stringify(store.tables.release_notices)).toBe(snapshot);
        // The write is an ignore-duplicates upsert on the 005 unique key — never a plain insert, never an overwrite.
        const upserts = store.calls.filter((c) => c.table === 'release_notices' && c.verb === 'upsert');
        expect(upserts.length).toBeGreaterThan(0);
        for (const u of upserts) {
            expect(u.options).toEqual({ onConflict: 'organization_id,version,module,key', ignoreDuplicates: true });
            expect(u.columns).toBe('id, module, key');
        }
        expect(store.calls.some((c) => c.table === 'release_notices' && (c.verb === 'update' || c.verb === 'insert'))).toBe(false);
    });

    it('a stored row whose text differs is reported as drift and NOT overwritten', async () => {
        const store = makeRowStore(seed());
        store.tables.release_notices.push({
            id: 'stored-1', organization_id: ORG_A, version: RELEASE_KEY, module: 'duty', key: 'shift_clock', priority: 10,
            audience_permission: 'user:toggle_duty', title: 'The title as it was on release day', body: 'The body as it was.',
            link: null, link_label: null, action_source: null, action_id: null, created_at: '2026-09-23T09:00:00.000Z',
        });
        const report = await run(store, 'apply').promise;
        const s = stepReport(report, ORG_A, 'duty.shift_clock');
        expect(s.notices).toMatchObject({ written: 1, alreadyPresent: 1 });
        expect(s.notices.drift).toEqual([{ module: 'duty', key: 'shift_clock', fields: ['title', 'body'] }]);
        const stored = store.tables.release_notices.find((r) => r.id === 'stored-1');
        expect(stored?.title).toBe('The title as it was on release day');
        expect(formatUpliftReport(report)).toContain('drift: duty/shift_clock (title, body) — the stored row stands');
    });

    it("a step's notices are written only after its apply() succeeds", async () => {
        const store = makeRowStore(seed());
        const failingApply = stepOf('fleet.move', async () => outcome([draft({ module: 'fleet', key: 'moved' })]), {
            apply: async () => { throw new UpliftStepError('the move could not finish'); },
        });
        const report = await run(store, 'apply', { steps: [failingApply] }).promise;
        expect(stepReport(report, ORG_A, 'fleet.move').status).toBe('failed');
        expect(stepReport(report, ORG_A, 'fleet.move').error).toBe('the move could not finish');
        expect(store.tables.release_notices).toEqual([]);
    });

    it("apply() gets a write handle that can write the step's own tables but not the runner's", async () => {
        const store = makeRowStore(seed());
        const writer = stepOf('fleet.fix', async () => outcome([]), {
            apply: async (ctx, planned) => {
                await ctx.write.from('settings').update({ value: { fixed: true } }).eq('organization_id', ctx.org.id).eq('key', 'brandingConfig');
                return planned;
            },
        });
        const bypass = stepOf('fleet.bypass', async () => outcome([]), {
            apply: async (ctx, planned) => {
                await ctx.write.from('release_notices').insert({ organization_id: ctx.org.id });
                return planned;
            },
        });
        const report = await run(store, 'apply', { steps: [writer, bypass] }).promise;
        expect(stepReport(report, ORG_A, 'fleet.fix').status).toBe('ok');
        expect(store.tables.settings.find((r) => r.organization_id === ORG_A)?.value).toEqual({ fixed: true });
        expect(stepReport(report, ORG_A, 'fleet.bypass').status).toBe('failed');
        expect(store.tables.release_notices).toEqual([]);
    });
});

describe('isolation — one failure never stops the run', () => {
    it("one org's step throws ⇒ every other (org, step) completes, the run is partial (exit 1), and the error is generic", async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'settings' && c.preds.some((p) => p.col === 'organization_id' && p.val === ORG_B)
            ? { code: '42P01', message: 'relation "public.settings" does not exist at character 15' }
            : null);
        const report = await run(store, 'apply').promise;
        expect(stepReport(report, ORG_B, 'duty.shift_clock').status).toBe('failed');
        expect(stepReport(report, ORG_B, 'duty.shift_clock').error).toBe("could not read the org's duty settings (42P01)");
        expect(stepReport(report, ORG_A, 'duty.shift_clock').status).toBe('ok');
        expect(stepReport(report, ORG_C, 'duty.shift_clock').status).toBe('ok');
        // The FAILED step wrote nothing for ORG_B.
        expect(store.tables.release_notices.filter((r) => r.organization_id === ORG_B && r.module === 'duty')).toEqual([]);
        expect(upliftExitCode(report)).toBe(1);
        const text = formatUpliftReport(report);
        expect(text).toContain('RESULT: PARTIAL');
        expect(text).not.toMatch(/relation|character 15/);
    });

    it('an unexpected runtime error is reported generically, never its message', () => {
        expect(describeUpliftError(new TypeError("Cannot read properties of undefined (reading 'secret_col')"))).not.toMatch(/secret_col/);
        expect(describeUpliftError({ code: 'PGRST204', message: 'column users.secret_col not found', details: 'x' })).toBe('a database or runtime error (PGRST204) — details are in the error log');
    });
});

describe('draft validation — a bad draft fails its step with nothing of it written', () => {
    it('a draft failing releaseNoticeDraftProblems refuses the WHOLE step (its good drafts too)', async () => {
        const store = makeRowStore(seed());
        const bad = stepOf('wiki.bad', async () => outcome([
            draft({ key: 'good' }),
            draft({ key: 'evil', link: 'https://evil.example/phish' }),
        ]));
        const report = await run(store, 'apply', { steps: [bad, dutyStep] }).promise;
        const s = stepReport(report, ORG_A, 'wiki.bad');
        expect(s.status).toBe('failed');
        expect(s.error).toMatch(/notice wiki\/evil: link is not a view key or an address/);
        expect(store.tables.release_notices.filter((r) => r.module === TAG)).toEqual([]);
        expect(stepReport(report, ORG_A, 'duty.shift_clock').status).toBe('ok');
    });

    it('a draft with an UNREGISTERED tag is refused at write (the reader could not prove it reachable)', async () => {
        const store = makeRowStore(seed());
        const step = stepOf('wiki.intel', async () => outcome([draft({ module: 'intelligence', key: 'reports' })]));
        const report = await run(store, 'apply', { steps: [step], orgFilter: 'alpha' }).promise;
        expect(stepReport(report, ORG_A, 'wiki.intel').error).toMatch(/tag "intelligence" is not registered/);
        expect(store.tables.release_notices).toEqual([]);
    });

    it('an undeclared owed-work source is refused — no notice, no exists-check, no notify', async () => {
        const store = makeRowStore(seed());
        const undeclared = stepOf('fleet.sneaky', async () => outcome([owedDraft()]), { module: 'fleet' });   // owedSources: []
        const { notify, promise } = run(store, 'apply', { steps: [undeclared] });
        const report = await promise;
        expect(stepReport(report, ORG_A, 'fleet.sneaky').status).toBe('failed');
        expect(stepReport(report, ORG_A, 'fleet.sneaky').error).toMatch(/owed work "fleet" is not declared by the step — refused/);
        expect(notify).not.toHaveBeenCalled();
        expect(store.tables.release_notices).toEqual([]);
        expect(store.calls.some((c) => c.table === 'notifications')).toBe(false);
    });

    it('two steps may not draft the same notice key in one org', async () => {
        const store = makeRowStore(seed());
        const first = stepOf('wiki.first', async () => outcome([draft()]));
        const second = stepOf('wiki.second', async () => outcome([draft({ title: 'Another' })]));
        const report = await run(store, 'apply', { steps: [first, second] }).promise;
        expect(stepReport(report, ORG_A, 'wiki.first').status).toBe('ok');
        expect(stepReport(report, ORG_A, 'wiki.second').status).toBe('failed');
        expect(stepReport(report, ORG_A, 'wiki.second').error).toMatch(/also drafted by step wiki\.first/);
    });

    it('an org may not hold more notices for one release than the reader reads (50) — the step that crosses it fails', async () => {
        const store = makeRowStore(seed());
        const many = (id: string, n: number) => stepOf(id, async () => outcome(
            Array.from({ length: n }, (_, i) => draft({ key: `${id.split('.')[1]}-${i}` })),
        ));
        const report = await run(store, 'apply', { steps: [many('wiki.first', 30), many('wiki.second', 21)], orgFilter: 'alpha' }).promise;
        expect(stepReport(report, ORG_A, 'wiki.first').status).toBe('ok');
        expect(stepReport(report, ORG_A, 'wiki.second').status).toBe('failed');
        expect(stepReport(report, ORG_A, 'wiki.second').error).toMatch(/more than 50 notices/);
        expect(store.tables.release_notices).toHaveLength(30);
    });

    it('a malformed outcome fails the step', async () => {
        const store = makeRowStore(seed());
        const broken = stepOf('wiki.broken', async () => ({ notices: [], carried: -1, defaulted: [], unmatched: { count: 0, ids: [] } }));
        const report = await run(store, 'apply', { steps: [broken] }).promise;
        expect(stepReport(report, ORG_A, 'wiki.broken').error).toBe('the step returned a malformed outcome');
    });

    it('unmatched ids are capped at 20 in the report; the count is kept', async () => {
        const store = makeRowStore(seed());
        const ids = Array.from({ length: 25 }, (_, i) => `legacy-${i}`);
        const step = stepOf('wiki.unmatched', async () => outcome([], { unmatched: { count: 25, ids } }));
        const report = await run(store, 'dry-run', { steps: [step], orgFilter: 'alpha' }).promise;
        expect(stepReport(report, ORG_A, 'wiki.unmatched').unmatched).toEqual({ count: 25, ids: ids.slice(0, 20) });
        expect(formatUpliftReport(report)).toContain('unmatched 25 (first 20): legacy-0,');
    });
});

describe('owed work — through notify(), after an exists-check, asked once', () => {
    it('checks for the subject first, then notifies with kind action, voice build, no push, the declared category and the permission audience', async () => {
        const store = makeRowStore(seed());
        const { notify, promise } = run(store, 'apply', { steps: [owedStep], orgFilter: 'alpha' });
        const report = await promise;
        const check = store.calls.findIndex((c) => c.table === 'notifications' && c.verb === 'select');
        expect(check).toBeGreaterThanOrEqual(0);
        expect(store.calls[check]).toMatchObject({ columns: 'id', head: true });
        expect(store.calls[check].preds).toEqual([
            { op: 'eq', col: 'organization_id', val: ORG_A },
            { op: 'eq', col: 'kind', val: 'action' },
            { op: 'eq', col: 'type', val: 'release_notice' },
            { op: 'eq', col: 'voice', val: 'build' },
            { op: 'eq', col: 'source', val: 'fleet' },
            { op: 'eq', col: 'source_id', val: 'uplift-16.0-placements' },
        ]);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0][0]).toMatchObject({
            organizationId: ORG_A,
            to: { permission: 'fleet:manage' },
            kind: 'action',
            category: 'work',
            type: 'release_notice',
            source: 'fleet',
            sourceId: 'uplift-16.0-placements',
            voice: 'build',
            push: false,
            link: 'fleet',
        });
        expect(stepReport(report, ORG_A, 'fleet.placements').owed).toMatchObject({ written: 1, recipients: 2, alreadyPresent: 0 });
        expect(store.tables.release_notices[0]).toMatchObject({ action_source: 'fleet', action_id: 'uplift-16.0-placements' });
    });

    it('a second run does not notify again', async () => {
        const store = makeRowStore(seed());
        await run(store, 'apply', { steps: [owedStep], orgFilter: 'alpha' }).promise;
        const again = run(store, 'apply', { steps: [owedStep], orgFilter: 'alpha' });
        const report = await again.promise;
        expect(again.notify).not.toHaveBeenCalled();
        expect(stepReport(report, ORG_A, 'fleet.placements').owed).toMatchObject({ written: 0, alreadyPresent: 1 });
    });

    it('a RESOLVED row of the uplift\'s still counts — asked once stays asked once', async () => {
        const store = makeRowStore(seed());
        store.tables.notifications.push(upliftOwedRow(99, ORG_A, { resolved_at: '2026-09-23T09:30:00.000Z' }));
        const { notify, promise } = run(store, 'apply', { steps: [owedStep], orgFilter: 'alpha' });
        await promise;
        expect(notify).not.toHaveBeenCalled();
    });

    it("another org's row for the same subject does not count", async () => {
        const store = makeRowStore(seed());
        store.tables.notifications.push(upliftOwedRow(98, ORG_B));
        const { notify, promise } = run(store, 'apply', { steps: [owedStep], orgFilter: 'alpha' });
        await promise;
        expect(notify).toHaveBeenCalledTimes(1);
    });

    it("A feature's OWN row about the same subject — an fyi, or an action of its own type — does not suppress the ask", async () => {
        // Each row differs from the uplift's own in exactly one of kind / type / voice, so each
        // filter is independently necessary.
        for (const own of [
            { kind: 'fyi', type: 'release_notice', voice: 'build' },
            { kind: 'action', type: 'fleet_placement', voice: 'build' },
            { kind: 'action', type: 'release_notice', voice: 'org' },
            { kind: 'fyi', type: 'fleet_update', voice: null },
        ]) {
            const store = makeRowStore(seed());
            store.tables.notifications.push(upliftOwedRow(97, ORG_A, own));
            const { notify, promise } = run(store, 'apply', { steps: [owedStep], orgFilter: 'alpha' });
            const report = await promise;
            expect(notify, JSON.stringify(own)).toHaveBeenCalledTimes(1);
            expect(stepReport(report, ORG_A, 'fleet.placements').owed).toMatchObject({ written: 1, alreadyPresent: 0 });
        }
    });

    it('zero recipients ⇒ NO RECIPIENT in the report; the run is not failed and the next run retries', async () => {
        const store = makeRowStore(seed());
        const fake = makeFakeNotify(store, () => []);
        const report = await runUplift({ mode: 'apply', client: store.client, notify: fake.notify, steps: [owedStep], orgFilter: 'alpha', now: NOW });
        expect(stepReport(report, ORG_A, 'fleet.placements').owed.noRecipient).toEqual(['fleet:uplift-16.0-placements']);
        expect(formatUpliftReport(report)).toContain('NO RECIPIENT: fleet:uplift-16.0-placements');
        expect(upliftExitCode(report)).toBe(0);
        const retry = makeFakeNotify(store);
        await runUplift({ mode: 'apply', client: store.client, notify: retry.notify, steps: [owedStep], orgFilter: 'alpha', now: NOW });
        expect(retry.inputs).toHaveLength(1);
    });
});

describe('Owed work never reaches a Client', () => {
    const grantToClient = (store: RowStore, clientRoleId: number) =>
        store.tables.role_permissions.push({ role_id: clientRoleId, permission_id: FLEET_MANAGE_ID });

    it("the org's system Client role holds the audience ⇒ the STEP is refused whole: no notice, no exists-check, no notify", async () => {
        for (const mode of ['apply', 'dry-run'] as const) {
            const store = makeRowStore(seed());
            grantToClient(store, 11);
            const { notify, promise } = run(store, mode, { steps: [owedStep, dutyStep], orgFilter: 'alpha' });
            const report = await promise;
            const s = stepReport(report, ORG_A, 'fleet.placements');
            expect(s.status).toBe('failed');
            expect(s.error).toMatch(/addressed to fleet:manage, which this org's Client role holds/);
            expect(notify).not.toHaveBeenCalled();
            expect(store.tables.release_notices.filter((r) => r.module === 'fleet')).toEqual([]);
            expect(store.calls.some((c) => c.table === 'notifications')).toBe(false);
            // The rest of the org's run is untouched.
            expect(stepReport(report, ORG_A, 'duty.shift_clock').status).toBe('ok');
            expect(upliftExitCode(report)).toBe(1);
        }
    });

    it('the Client role holding it in ANOTHER org does not refuse this one', async () => {
        const store = makeRowStore(seed());
        grantToClient(store, 21);   // bravo's Client
        const { notify, promise } = run(store, 'apply', { steps: [owedStep], orgFilter: 'alpha' });
        const report = await promise;
        expect(stepReport(report, ORG_A, 'fleet.placements').status).toBe('ok');
        expect(notify).toHaveBeenCalledTimes(1);
    });

    it('places the Client role as getSystemRoles does: the flag (a renamed one by elimination), else the role named "Client", never the first', async () => {
        const db = (roles: Row[], clientHolds: number) => {
            const store = makeRowStore({ roles, permissions: [{ id: FLEET_MANAGE_ID, name: 'fleet:manage' }], role_permissions: [{ role_id: clientHolds, permission_id: FLEET_MANAGE_ID }] });
            return guardDb(store.client, 'runner', 'test');
        };
        // The seeded four: the system role named Client.
        expect(await clientRoleHoldsPermission(db(systemRoleRows(ORG_A, 11), 11), ORG_A, 'fleet:manage')).toBe(true);
        expect(await clientRoleHoldsPermission(db(systemRoleRows(ORG_A, 11), 12), ORG_A, 'fleet:manage')).toBe(false);
        // A renamed system Client, out of id order, beside a custom (non-system) role NAMED "Client": the flag wins, by elimination.
        const renamed = [
            ...['Admin', 'Member', 'Dispatcher', 'Customers'].map((name, i) => ({ id: 41 + i, organization_id: ORG_A, name, is_system: true })),
            { id: 50, organization_id: ORG_A, name: 'Client', is_system: false },
        ];
        expect(await clientRoleHoldsPermission(db(renamed, 44), ORG_A, 'fleet:manage')).toBe(true);
        expect(await clientRoleHoldsPermission(db(renamed, 41), ORG_A, 'fleet:manage')).toBe(false);
        expect(await clientRoleHoldsPermission(db(renamed, 50), ORG_A, 'fleet:manage')).toBe(false);
        // Four system roles none of which can be told for the Client: refused, never the lowest id.
        const unplaceable = ['Customers', 'Crew', 'Dispatch', 'Command'].map((name, i) => ({ id: 41 + i, organization_id: ORG_A, name, is_system: true }));
        await expect(clientRoleHoldsPermission(db(unplaceable, 41), ORG_A, 'fleet:manage')).rejects.toThrow(/Client role could not be identified/);
        // Pre-is_system org: the role NAMED client (any case, trimmed), not the first.
        const legacy = [
            { id: 5, organization_id: ORG_A, name: 'Member', is_system: false },
            { id: 6, organization_id: ORG_A, name: ' CLIENT ', is_system: false },
        ];
        expect(await clientRoleHoldsPermission(db(legacy, 6), ORG_A, 'fleet:manage')).toBe(true);
        expect(await clientRoleHoldsPermission(db(legacy, 5), ORG_A, 'fleet:manage')).toBe(false);
        // No role named Client either: refused, never the org's first role.
        const unnamed = [{ id: 8, organization_id: ORG_A, name: 'Guests', is_system: false }, { id: 9, organization_id: ORG_A, name: 'Crew', is_system: false }];
        await expect(clientRoleHoldsPermission(db(unnamed, 8), ORG_A, 'fleet:manage')).rejects.toThrow(/Client role could not be identified/);
    });

    it('no identifiable Client role, or a read error, refuses rather than guessing', async () => {
        const store = makeRowStore({ ...seed(), roles: [] });
        const { notify, promise } = run(store, 'apply', { steps: [owedStep], orgFilter: 'alpha' });
        expect(stepReport(await promise, ORG_A, 'fleet.placements').error).toMatch(/Client role could not be identified/);
        expect(notify).not.toHaveBeenCalled();

        const failing = makeRowStore(seed());
        failing.fail = (c) => (c.table === 'role_permissions' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const second = run(failing, 'apply', { steps: [owedStep], orgFilter: 'alpha' });
        expect(stepReport(await second.promise, ORG_A, 'fleet.placements').error).toMatch(/Client role's grants.*\(57014\)/);
        expect(second.notify).not.toHaveBeenCalled();
        expect(failing.tables.release_notices).toEqual([]);
    });

    it('a step that owes nothing never reads roles', async () => {
        // The runner's own Client guard only runs for owed work — pinned on a step that owes nothing
        // and reads nothing of its own.
        const store = makeRowStore(seed());
        await run(store, 'apply', { steps: [dutyStep] }).promise;
        expect(store.calls.some((c) => ['roles', 'permissions', 'role_permissions'].includes(c.table))).toBe(false);
    });
});

describe('the guarded database (context.ts)', () => {
    const store = makeRowStore(seed());
    const read = guardDb(store.client, 'read', 'test');
    const step = guardDb(store.client, 'step', 'test');
    const runnerRead = guardDb(store.client, 'runner-read', 'test');
    const runner = guardDb(store.client, 'runner', 'test');

    it.each(['insert', 'update', 'upsert', 'delete'] as const)('read level: %s throws', (verb) => {
        const qb = read.from('users') as unknown as Record<string, (...a: unknown[]) => unknown>;
        expect(() => qb[verb]({ id: 1 })).toThrow(UpliftGuardError);
    });

    it('rpc and every other client member throw at every level', () => {
        for (const db of [read, step, runnerRead, runner]) {
            expect(() => (db as unknown as { rpc: (n: string) => unknown }).rpc('private_fn')).toThrow(UpliftGuardError);
            expect(() => (db as unknown as { channel: (n: string) => unknown }).channel('x')).toThrow(UpliftGuardError);
            expect(() => (db as unknown as { storage: unknown }).storage).toThrow(UpliftGuardError);
        }
    });

    it('presence is refused at every level: the table, the column in a select, a filter, an order, a written key', async () => {
        for (const db of [read, step, runnerRead, runner]) {
            expect(() => db.from('user_presence')).toThrow(/presence/);
            expect(() => db.from('users').select('id, last_active_at')).toThrow(/presence/);
            expect(() => db.from('users').select('id').order('last_active_at')).toThrow(/presence/);
            expect(() => db.from('users').select('id').gt('last_active_at', '2026-01-01')).toThrow(/presence/);
            expect(() => db.from('users').select('id, user_presence(last_seen)')).toThrow(/presence/);
            expect(() => db.from('users').select('last_active_at', { count: 'exact', head: true })).toThrow(/presence/);
        }
        expect(() => runner.from('users').update({ last_active_at: 'x' })).toThrow(/presence/);
        expect(() => step.from('users').update({ last_active_at: 'x' })).toThrow(/presence/);
    });

    it('A step never names release_seen_version — not in a select, a head count, a filter, an order or a write', () => {
        for (const db of [read, step]) {
            expect(() => db.from('users').select('id, release_seen_version')).toThrow(/release_seen_version/);
            expect(() => db.from('users').select('release_seen_version', { count: 'exact', head: true })).toThrow(/release_seen_version/);
            expect(() => db.from('users').select('id').eq('release_seen_version', '16.0')).toThrow(/release_seen_version/);
            expect(() => db.from('users').select('id').is('release_seen_version', null)).toThrow(/release_seen_version/);
            expect(() => db.from('users').select('id').order('release_seen_version')).toThrow(/release_seen_version/);
        }
        expect(() => step.from('users').update({ release_seen_version: '16.0' })).toThrow(/release_seen_version/);
    });

    it("The runner's own handle may name it ONLY in a head count — never read its value or filter on it", () => {
        for (const db of [runnerRead, runner]) {
            expect(() => db.from('users').select('release_seen_version', { count: 'exact', head: true })).not.toThrow();
            expect(() => db.from('users').select('id, release_seen_version')).toThrow(/release_seen_version/);
            expect(() => db.from('users').select('release_seen_version', { count: 'exact' })).toThrow(/release_seen_version/);
            expect(() => db.from('users').select('id', { count: 'exact', head: true }).eq('release_seen_version', '16.0')).toThrow(/release_seen_version/);
            expect(() => db.from('users').select('id').order('release_seen_version')).toThrow(/release_seen_version/);
        }
        expect(() => runner.from('users').update({ release_seen_version: '16.0' })).toThrow(/release_seen_version/);
    });

    it('an implicit or wildcard select is refused (it would read presence without naming it)', () => {
        expect(() => read.from('users').select()).toThrow(/must name its columns/);
        expect(() => read.from('users').select('*')).toThrow(/must name its columns/);
        expect(() => read.from('users').select('id, roles(*)')).toThrow(/must name its columns/);
    });

    it('step level may write its own tables but not release_notices or notifications; runner level may', () => {
        expect(() => step.from('settings').update({ value: {} })).not.toThrow();
        expect(() => step.from('release_notices').insert({})).toThrow(UpliftGuardError);
        expect(() => step.from('notifications').insert({})).toThrow(UpliftGuardError);
        expect(() => runner.from('release_notices').upsert([], { onConflict: 'organization_id,version,module,key', ignoreDuplicates: true })).not.toThrow();
    });

    it("the runner's own handle is read-only in a dry-run and may write in apply", () => {
        expect(() => runnerDbFor(store.client, 'dry-run').from('release_notices').upsert([], { onConflict: 'organization_id,version,module,key', ignoreDuplicates: true })).toThrow(UpliftGuardError);
        expect(() => runnerDbFor(store.client, 'dry-run').from('notifications').insert({})).toThrow(UpliftGuardError);
        expect(() => runnerDbFor(store.client, 'apply').from('release_notices').upsert([], { onConflict: 'organization_id,version,module,key', ignoreDuplicates: true })).not.toThrow();
        expect(() => runnerDbFor(store.client, 'apply').from('user_presence')).toThrow(/presence/);
    });

    it("A builder's fields cannot be set, defined, deleted or described — at any level", () => {
        for (const db of [read, step, runnerRead, runner]) {
            const q = db.from('users').select('id').eq('id', 1) as unknown as Record<string, unknown>;
            expect(() => { q.method = 'PATCH'; }).toThrow(UpliftGuardError);
            expect(() => { q.body = { role_id: 1 }; }).toThrow(UpliftGuardError);
            expect(() => Object.defineProperty(q, 'method', { value: 'PATCH' })).toThrow(UpliftGuardError);
            expect(() => { delete q.select; }).toThrow(UpliftGuardError);
            expect(() => Object.getOwnPropertyDescriptor(q, 'select')).toThrow(UpliftGuardError);
            expect(() => Object.keys(q)).toThrow(UpliftGuardError);
            // Not even the field NAMES (Reflect.ownKeys needs no descriptor, so only the ownKeys trap stops it).
            expect(() => Reflect.ownKeys(q)).toThrow(UpliftGuardError);
        }
        expect(() => { (read as unknown as Record<string, unknown>).from = () => null; }).toThrow(UpliftGuardError);
        expect(() => { delete (read as unknown as Record<string, unknown>).from; }).toThrow(UpliftGuardError);
    });

    it('a plain read goes through untouched', async () => {
        const { data, error } = await read.from('organizations').select('id, slug').eq('slug', 'alpha').maybeSingle();
        expect(error).toBeNull();
        expect(data).toEqual({ id: ORG_A, slug: 'alpha' });
    });

    it('a step that reads presence during a run fails alone, with the guard named', async () => {
        const s = makeRowStore(seed());
        const peeker = stepOf('duty.peek', async (ctx) => {
            await ctx.db.from('users').select('id, last_active_at').eq('organization_id', ctx.org.id).limit(5);
            return outcome([]);
        });
        const report = await runUplift({ mode: 'dry-run', client: s.client, notify: vi.fn(), steps: [peeker], now: NOW });
        expect(stepReport(report, ORG_A, 'duty.peek').status).toBe('failed');
        expect(stepReport(report, ORG_A, 'duty.peek').error).toMatch(/presence/);
        expect(s.calls.some((c) => c.table === 'users' && /last_active_at/.test(String(c.columns)))).toBe(false);
    });

    it('no query of a whole run over the real registry touches presence, and none reads a member\'s release_seen_version', async () => {
        const s = makeRowStore(seed());
        await run(s, 'apply').promise;
        expect(s.calls.some((c) => c.table === 'user_presence')).toBe(false);
        expect(s.calls.some((c) => /last_active_at/.test(`${c.columns} ${c.orders.join(' ')} ${c.preds.map((p) => p.col).join(' ')}`))).toBe(false);
        const seenReads = s.calls.filter((c) => /release_seen_version/.test(`${c.columns} ${c.orders.join(' ')} ${c.preds.map((p) => p.col).join(' ')}`));
        expect(seenReads).toHaveLength(1);
        expect(seenReads[0]).toMatchObject({ table: 'users', verb: 'select', columns: 'release_seen_version', head: true });
    });
});

describe('which orgs are visited', () => {
    it('suspended orgs are INCLUDED and flagged, never skipped', async () => {
        const store = makeRowStore(seed());
        const report = await run(store, 'apply').promise;
        const charlie = report.orgs.find((o) => o.id === ORG_C);
        expect(charlie?.suspended).toBe(true);
        expect(stepReport(report, ORG_C, 'duty.shift_clock').status).toBe('ok');
        expect(store.tables.release_notices.some((r) => r.organization_id === ORG_C)).toBe(true);
        expect(formatUpliftReport(report)).toContain(`charlie (${ORG_C}) [SUSPENDED]`);
    });

    it('orgs are visited and reported in id order', async () => {
        const report = await run(makeRowStore(seed()), 'dry-run').promise;
        expect(report.orgs.map((o) => o.id)).toEqual([ORG_A, ORG_B, ORG_C]);
    });

    it('--org by slug or by id visits exactly that org and never lists the rest', async () => {
        for (const filter of ['bravo', ORG_B, ORG_B.toUpperCase()]) {
            const store = makeRowStore(seed());
            const report = await run(store, 'apply', { orgFilter: filter }).promise;
            expect(report.orgs.map((o) => o.id)).toEqual([ORG_B]);
            expect(report.orgFilter).toBe(filter);
            // The runner's own reads of `organizations`.
            const orgCalls = store.calls.filter((c) => c.table === 'organizations' && !/^(features|over_cap_grace_until)/.test(String(c.columns)));
            expect(orgCalls).toHaveLength(1);
            expect(orgCalls[0].preds.some((p) => p.op === 'eq' && (p.col === 'id' || p.col === 'slug'))).toBe(true);
            expect(new Set(store.tables.release_notices.map((r) => r.organization_id))).toEqual(new Set([ORG_B]));
        }
    });

    it('an unknown --org REFUSES — "0 orgs processed" is never a success — and nothing runs', async () => {
        for (const filter of ['nobody-here', '00000000-0000-4000-8000-0000000000ff']) {
            const store = makeRowStore(seed());
            await expect(run(store, 'apply', { orgFilter: filter }).promise).rejects.toThrow(UpliftRefusal);
            expect(store.calls.some((c) => c.table === 'settings')).toBe(false);
            expect(store.writes()).toEqual([]);
        }
    });

    const fiveOrgs = (): Row[] => Array.from({ length: 5 }, (_, i) => orgRow(`00000000-0000-4000-8000-00000000010${i}`, `org-${i}`));

    it('lists orgs keyset-paged by id (id > the last seen), and stops only on an EMPTY page', async () => {
        const store = makeRowStore({ organizations: fiveOrgs(), settings: [], release_notices: [], users: [] });
        const report = await run(store, 'dry-run', { orgPageSize: 2 }).promise;
        expect(report.orgs).toHaveLength(5);
        // The listing's pages.
        const pages = store.calls.filter((c) => c.table === 'organizations' && !/^(features|over_cap_grace_until)/.test(String(c.columns)));
        expect(pages.map((c) => c.preds)).toEqual([
            [],
            [{ op: 'gt', col: 'id', val: '00000000-0000-4000-8000-000000000101' }],
            [{ op: 'gt', col: 'id', val: '00000000-0000-4000-8000-000000000103' }],
            [{ op: 'gt', col: 'id', val: '00000000-0000-4000-8000-000000000104' }],
        ]);
        for (const p of pages) {
            expect(p.orders).toEqual(['id']);
            expect(p.limit).toBe(2);
            expect(p.columns).toBe('id, slug, name, suspended_at');
        }
    });

    it('A server row cap BELOW the page size shortens a page but never ends the listing early', async () => {
        const store = makeRowStore({ organizations: fiveOrgs(), settings: [], release_notices: [], users: [] });
        store.maxRows = 2;   // PostgREST max-rows under ORG_PAGE_SIZE
        const report = await run(store, 'apply').promise;
        expect(report.orgs.map((o) => o.slug)).toEqual(['org-0', 'org-1', 'org-2', 'org-3', 'org-4']);
        expect(store.tables.release_notices).toHaveLength(5 * 20); // Events EB the Events tab notice per org
        expect(formatUpliftReport(report)).toMatch(/SUMMARY: 5 orgs/);
        expect(store.calls.filter((c) => c.table === 'organizations' && !/^(features|over_cap_grace_until)/.test(String(c.columns))).every((c) => c.limit === ORG_PAGE_SIZE)).toBe(true);
    });

    it('a listing that does not move forward (a server ignoring the id filter) REFUSES — never loops, never visits an org twice', async () => {
        const store = makeRowStore({ organizations: fiveOrgs(), settings: [], release_notices: [], users: [] });
        const from = (table: string) => {
            const b = store.client.from(table) as unknown as Record<string, unknown>;
            if (table === 'organizations') b.gt = () => b;   // the filter is dropped on the floor
            return b;
        };
        const client = { from } as unknown as UpliftDb;
        await expect(runUplift({ mode: 'apply', client, notify: vi.fn(), now: NOW, orgPageSize: 2 })).rejects.toThrow(/did not move forward/);
        expect(store.calls.some((c) => c.table === 'settings')).toBe(false);
        expect(store.writes()).toEqual([]);
    });

    it('a page is never larger than ORG_PAGE_SIZE (≤ 500 — PostgREST caps a response near 1000)', async () => {
        expect(ORG_PAGE_SIZE).toBeLessThanOrEqual(500);
        const store = makeRowStore(seed());
        await run(store, 'dry-run', { orgPageSize: 100_000 }).promise;
        const first = store.calls.find((c) => c.table === 'organizations');
        expect(first?.limit).toBe(ORG_PAGE_SIZE);
    });

    it('an unreadable org list refuses the run before any step', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'organizations' ? { code: 'PGRST301', message: 'JWT expired' } : null);
        await expect(run(store, 'apply').promise).rejects.toThrow(/could not list the organisations \(PGRST301\)/);
        expect(store.calls.some((c) => c.table === 'settings')).toBe(false);
    });
});

describe('preflight', () => {
    const missing005 = (c: { table: string; verb: string }) =>
        (c.table === 'release_notices' && c.verb === 'select' ? { code: '42P01', message: 'relation "public.release_notices" does not exist' } : null);

    it('apply REFUSES when release_notices is unreadable — never "0 written, success"', async () => {
        const store = makeRowStore(seed());
        store.fail = missing005;
        const p = run(store, 'apply').promise;
        await expect(p).rejects.toThrow(UpliftRefusal);
        await expect(p).rejects.toThrow(/v16-upgrade\.sql/);
        expect(store.writes()).toEqual([]);
        expect(store.calls.some((c) => c.table === 'organizations')).toBe(false);
    });

    it('apply REFUSES when users.release_seen_version is unreadable', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'users' ? { code: '42703', message: 'column users.release_seen_version does not exist' } : null);
        await expect(run(store, 'apply').promise).rejects.toThrow(/users\.release_seen_version is not readable \(42703\)/);
    });

    it("The column probe is a head count — it names only release_seen_version and returns no member's value", async () => {
        const store = makeRowStore(seed());
        await run(store, 'apply').promise;
        const usersCalls = store.calls.filter((c) => c.table === 'users');
        const probe = usersCalls.filter((c) => String(c.columns ?? '').includes('release_seen_version'));
        expect(probe).toEqual([expect.objectContaining({ verb: 'select', columns: 'release_seen_version', head: true, preds: [] })]);
        // The deleted-handles step counts on users too, but only ever as a head count: no member's value returns.
        expect(usersCalls.filter((c) => c.verb !== 'select' || !c.head)).toEqual([]);
    });

    it('a dry-run on a database still runs, and says it cannot tell present from new', async () => {
        const store = makeRowStore(seed());
        store.fail = missing005;
        const report = await run(store, 'dry-run').promise;
        expect(report.notes.join(' ')).toMatch(/cannot tell "already present" from "would write"/);
        expect(stepReport(report, ORG_A, 'duty.shift_clock').notices.wouldWrite).toBe(2);
        expect(upliftExitCode(report)).toBe(0);
    });

    it('a dry-run after an apply reports the rows as already present', async () => {
        const store = makeRowStore(seed());
        await run(store, 'apply').promise;
        const report = await run(store, 'dry-run').promise;
        expect(stepReport(report, ORG_A, 'duty.shift_clock').notices).toMatchObject({ wouldWrite: 0, alreadyPresent: 2 });
    });
});

describe('refusals before anything runs', () => {
    it('a malformed registry, mode or release line refuses', async () => {
        const store = makeRowStore(seed());
        await expect(run(store, 'apply', { steps: [dutyStep, dutyStep] }).promise).rejects.toThrow(/id is used twice/);
        await expect(runUplift({ mode: 'yolo' as 'apply', client: store.client, notify: vi.fn() })).rejects.toThrow(UpliftRefusal);
        await expect(run(store, 'apply', { version: '16.0.0-dev' }).promise).rejects.toThrow(/major\.minor/);
        expect(store.calls).toEqual([]);
    });
});

describe('the report', () => {
    it('is byte-identical across two runs over the same data', async () => {
        const a = formatUpliftReport(await run(makeRowStore(seed()), 'apply').promise);
        const b = formatUpliftReport(await run(makeRowStore(seed()), 'apply').promise);
        expect(a).toBe(b);
        const store = makeRowStore(seed());
        const d1 = formatUpliftReport(await run(store, 'dry-run').promise);
        const d2 = formatUpliftReport(await run(store, 'dry-run').promise);
        expect(d1).toBe(d2);
    });

    it('carries exactly one timestamp, in the header', async () => {
        const store = makeRowStore(seed());
        const early = formatUpliftReport(await run(store, 'dry-run', { now: () => new Date('2026-09-23T10:00:00.000Z') }).promise).split('\n');
        const late = formatUpliftReport(await run(store, 'dry-run', { now: () => new Date('2026-09-24T11:11:11.000Z') }).promise).split('\n');
        const differing = early.map((l, i) => (l === late[i] ? null : i)).filter((i) => i !== null);
        expect(differing).toEqual([1]);
        expect(early[1]).toBe('started 2026-09-23T10:00:00.000Z');
    });

    it('reads as the runbook expects: slug (id), the defaults with their rule, counts, a summary and a result', async () => {
        const report = await run(makeRowStore(seed()), 'apply').promise;
        const text = formatUpliftReport(report);
        expect(text).toContain(`v16 UPLIFT · release ${RELEASE_KEY} · APPLY`);
        expect(text).toContain(`alpha (${ORG_A})`);
        expect(text).toContain('defaulted: duty mode availability (D-53); quiet after 30 minutes (D-22)');
        expect(text).toContain('notices: written 2 · already present 0');
        expect(text).toMatch(/SUMMARY: 3 orgs \(1 suspended\) · 0 with a failed step · notices written 59/); // + the Events tab notice in each of the three orgs; + Notifications in each of the three orgs; + Maintenance's notice in each
        expect(text.split('\n').pop()).toBe('RESULT: OK');
        // Org names ride the JSON form only; the text carries slug + id.
        expect(text).not.toContain('Org alpha');
        expect(report.orgs.find((o) => o.id === ORG_A)?.name).toBe('Org alpha');
    });

    it('carries no five-item warning: the card gathers what is past its fifth for each viewer (lib/releaseBriefing.ts)', async () => {
        const store = makeRowStore(seed());
        const report = await run(store, 'dry-run', { steps: [dutyStep, manyForBranding], orgFilter: 'alpha' }).promise;
        expect(formatUpliftReport(report)).not.toContain('WARN');
    });
});

// Every notice is its own row, written straight after its own step's apply. These hold the two ways a write-time fold went
// wrong.
const manyForBranding = stepOf('wiki.many', async () => outcome([
    ...[1, 2, 3, 4, 5].map((i) => draft({ key: `n${i}`, priority: 50 + i, audiencePermission: 'admin:config:branding', title: `Change ${i}` })),
]));
const keysOf = (store: RowStore, orgId: string) => store.tables.release_notices
    .filter((r) => r.organization_id === orgId).map((r) => `${r.module}/${r.key}`).sort();
const MANY_KEYS = ['wiki/n1', 'wiki/n2', 'wiki/n3', 'wiki/n4', 'wiki/n5'];

describe('every notice is its own row', () => {
    it('a step that failed never holds back another step\'s notices: each is written after its own apply', async () => {
        const broken = stepOf('wiki.broken', async () => { throw new UpliftStepError('could not read the thing'); });
        const store = makeRowStore(seed());
        const report = await run(store, 'apply', { steps: [dutyStep, manyForBranding, broken], orgFilter: 'alpha' }).promise;
        expect(stepReport(report, ORG_A, 'wiki.broken').status).toBe('failed');
        expect(stepReport(report, ORG_A, 'wiki.many').notices.written).toBe(5);
        expect(keysOf(store, ORG_A)).toEqual(['duty/mode_default', 'duty/shift_clock', ...MANY_KEYS]);
    });

    it('a re-run whose drafts shrank (an apply ended a notice) writes nothing beside the stored rows', async () => {
        const store = makeRowStore(seed());
        await run(store, 'apply', { steps: [dutyStep, manyForBranding], orgFilter: 'alpha' }).promise;
        const first = store.tables.release_notices.map((r) => ({ ...r }));
        const fewer = stepOf('wiki.many', async () => outcome([2, 4, 5].map((i) => draft({ key: `n${i}`, priority: 50 + i, audiencePermission: 'admin:config:branding', title: `Change ${i}` }))));
        const again = await run(store, 'apply', { steps: [dutyStep, fewer], orgFilter: 'alpha' }).promise;
        expect(stepReport(again, ORG_A, 'wiki.many').notices).toMatchObject({ written: 0, alreadyPresent: 3 });
        expect(store.tables.release_notices).toEqual(first);
        // One row per key: nobody reads a change twice.
        const keys = keysOf(store, ORG_A);
        expect(new Set(keys).size).toBe(keys.length);
    });
});

describe('every org-scoped helper fails CLOSED on a missing org id', () => {
    const store = makeRowStore(seed());
    const db = guardDb(store.client, 'runner', 'test');
    // Empty drafts: each helper's OWN guard is what refuses (not toReleaseNoticeRow's, further in).
    it.each([
        ['writeReleaseNotices', () => writeReleaseNotices(db, '', RELEASE_KEY, [])],
        ['readStoredNotices', () => readStoredNotices(db, '', RELEASE_KEY, [])],
        ['countOwedRows', () => countOwedRows(db, '', 'fleet', 'x')],
        ['clientRoleHoldsPermission', () => clientRoleHoldsPermission(db, '', 'fleet:manage')],
        ['dutyStep.plan', () => dutyStep.plan({ org: { id: '', slug: 's', name: 'n', suspended: false }, db })],
    ])('%s', async (_name, call) => {
        await expect(call()).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });
    it('toReleaseNoticeRow', () => {
        expect(() => toReleaseNoticeRow('', RELEASE_KEY, draft())).toThrow(/organizationId is required/);
    });
});

describe('a DB write failure is a step failure with a generic message', () => {
    it('the upsert erroring fails the step, keeps the others, and never prints the raw message', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'release_notices' && c.verb === 'upsert' && c.rows?.[0]?.organization_id === ORG_A
            ? { code: '23514', message: 'new row violates check constraint "release_notices_body_check"' }
            : null);
        const report = await run(store, 'apply').promise;
        expect(stepReport(report, ORG_A, 'duty.shift_clock').error).toBe('could not write the release notices (23514)');
        expect(stepReport(report, ORG_B, 'duty.shift_clock').status).toBe('ok');
        expect(formatUpliftReport(report)).not.toContain('release_notices_body_check');
    });
});

// Keep the fake honest: the one PostgREST behaviour the idempotency rests on.
describe('the row store models ON CONFLICT DO NOTHING RETURNING', () => {
    it('returns only the inserted rows and leaves the stored one untouched', async () => {
        const store = makeRowStore({ release_notices: [{ id: 'x', organization_id: ORG_A, version: '16.0', module: 'm', key: 'k', title: 'old' }] });
        const { data } = await store.client.from('release_notices')
            .upsert([
                { organization_id: ORG_A, version: '16.0', module: 'm', key: 'k', title: 'new' },
                { organization_id: ORG_A, version: '16.0', module: 'm', key: 'k2', title: 'new' },
            ], { onConflict: 'organization_id,version,module,key', ignoreDuplicates: true })
            .select('id, module, key');
        expect(data).toEqual([{ id: expect.any(String), module: 'm', key: 'k2' }]);
        expect(store.tables.release_notices[0].title).toBe('old');
    });

    it('records every write verb as a write (the dry-run assertion rests on it)', async () => {
        const store = makeRowStore({ t: [{ id: 1 }] });
        await store.client.from('t').insert({ id: 2 });
        await store.client.from('t').upsert({ id: 3 });
        await store.client.from('t').update({ x: 1 }).eq('id', 1);
        await store.client.from('t').delete().eq('id', 2);
        await store.client.from('t').select('id');
        expect(store.writes().map((c) => c.verb)).toEqual(['insert', 'upsert', 'update', 'delete']);
    });
});

// =============================================================================
// The guard over the REAL supabase-js / postgrest-js builder, and the whole runner driven through
// it with a recording fetch that answers like PostgREST — so "the proxy does not break the real
// client" is proven in CI, not only in a scratch harness.
// =============================================================================

interface Sent { method: string; table: string; params: URLSearchParams; prefer: string; body: string | null }

/** A PostgREST stand-in over in-memory tables: eq / gt / in filters, order, limit, a max-rows cap, HEAD counts, ON CONFLICT DO NOTHING. */
function fakePostgrest(seedTables: Record<string, Row[]>, opts: { maxRows?: number } = {}) {
    const tables: Record<string, Row[]> = {};
    for (const [t, rows] of Object.entries(seedTables)) tables[t] = rows.map((r) => ({ ...r }));
    const sent: Sent[] = [];
    let nextId = 1;
    const cell = (r: Row, col: string): unknown => {
        const path = /^([a-z_]+)->>([A-Za-z_]+)$/.exec(col);
        if (!path) return r[col];
        const bag = r[path[1]];
        const v = bag && typeof bag === 'object' ? (bag as Row)[path[2]] : undefined;
        return v === undefined || v === null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v);
    };
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
    const parseIn = (v: string) => v.replace(/^\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, ''));
    const filtered = (table: string, params: URLSearchParams) => {
        let rows = tables[table] ?? [];
        for (const [col, raw] of params) {
            if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(col)) continue;
            // `or=(col.gt."",…)`, any member true. A NULL never compares, as in Postgres.
            // `or=(classification_level.is.null,classification_level.lte.0)` (a number compared as one).
            if (col === 'or') {
                const members = raw.replace(/^\(|\)$/g, '').split(/,(?=[a-z_]+\.)/).map((m) => {
                    const [c, o, ...v] = m.split('.');
                    // `or=(org_a_id.eq.<org>,org_b_id.eq.<org>)` (either side of a relationship).
                    if (o !== 'gt' && o !== 'lte' && o !== 'eq' && !(o === 'is' && v.join('.') === 'null')) throw new Error(`fake PostgREST: unmodelled or member ${m}`);
                    return { c, o, v: v.join('.').replace(/^"|"$/g, '') };
                });
                const holds = (r: Row, m: { c: string; o: string; v: string }) => {
                    const x = r[m.c];
                    if (m.o === 'is') return x === null || x === undefined;
                    if (x === null || x === undefined) return false;
                    if (m.o === 'eq') return String(x) === m.v;
                    return m.o === 'gt' ? String(x) > m.v : Number(x) <= Number(m.v);
                };
                rows = rows.filter((r) => members.some((m) => holds(r, m)));
                continue;
            }
            const dot = raw.indexOf('.');
            const op = raw.slice(0, dot);
            const val = raw.slice(dot + 1);
            if (op === 'eq') rows = rows.filter((r) => cell(r, col) !== null && cell(r, col) !== undefined && String(cell(r, col)) === val);
            else if (op === 'neq') rows = rows.filter((r) => r[col] !== null && r[col] !== undefined && String(r[col]) !== val);
            else if (op === 'gt') rows = rows.filter((r) => r[col] !== null && r[col] !== undefined && String(r[col]) > val);
            else if (op === 'in') { const set = parseIn(val); rows = rows.filter((r) => set.includes(String(r[col]))); }
            else if (op === 'is' && val === 'null') rows = rows.filter((r) => cell(r, col) === null || cell(r, col) === undefined);
            else throw new Error(`fake PostgREST: unmodelled filter ${col}=${raw}`);
        }
        const order = params.get('order');
        if (order) {
            const [col, dir] = order.split('.');
            rows = [...rows].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0) * (dir === 'desc' ? -1 : 1));
        }
        return rows;
    };
    const project = (row: Row, select: string | null) => {
        if (!select) return { ...row };
        const out: Row = {};
        for (const c of select.split(',')) {
            // An alias (`rev:value->>rev`, SETTINGS_REV_SELECT) answers under its name.
            const colon = c.indexOf(':');
            if (colon > 0) out[c.slice(0, colon)] = cell(row, c.slice(colon + 1)) ?? null;
            else out[c] = row[c] ?? null;
        }
        return out;
    };
    const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        const method = init.method ?? 'GET';
        const headers = new Headers(init.headers);
        const table = url.pathname.replace('/rest/v1/', '');
        const body = typeof init.body === 'string' ? init.body : null;
        sent.push({ method, table, params: url.searchParams, prefer: headers.get('Prefer') ?? '', body });
        if (method === 'POST') {
            const conflict = (url.searchParams.get('on_conflict') ?? '').split(',').filter(Boolean);
            const ignore = /resolution=ignore-duplicates/.test(headers.get('Prefer') ?? '');
            const list = (tables[table] ||= []);
            const inserted: Row[] = [];
            // One row is sent as an object, many as a list.
            const sentRows = JSON.parse(body ?? '[]') as Row | Row[];
            for (const r of Array.isArray(sentRows) ? sentRows : [sentRows]) {
                if (conflict.length > 0 && list.some((x) => conflict.every((c) => String(x[c]) === String(r[c])))) {
                    if (ignore) continue;
                    return json({ code: '23505', message: 'duplicate key' }, 409);
                }
                const row = { id: `${table}-${nextId++}`, ...r };
                list.push(row);
                inserted.push(row);
            }
            return json(inserted.map((r) => project(r, url.searchParams.get('select'))), 201);
        }
        // An UPDATE over the filtered rows (the settings compare-and-set, the profile copy).
        if (method === 'PATCH') {
            const patch = JSON.parse(body ?? '{}') as Row;
            const hit = filtered(table, url.searchParams);
            for (const r of hit) Object.assign(r, patch);
            return url.searchParams.get('select') ? json(hit.map((r) => project(r, url.searchParams.get('select')))) : new Response(null, { status: 204 });
        }
        if (method !== 'GET' && method !== 'HEAD') return json({ code: 'PGRST000', message: `fake PostgREST: ${method} not modelled` }, 405);
        const rows = filtered(table, url.searchParams);
        if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': `*/${rows.length}` } });
        const limit = Math.min(Number(url.searchParams.get('limit') ?? Infinity), opts.maxRows ?? Infinity);
        return json(rows.slice(0, limit).map((r) => project(r, url.searchParams.get('select'))));
    };
    const client = createClient('https://example.supabase.co', 'service-role-key-for-tests', {
        global: { fetch: fetchImpl as typeof fetch },
        auth: { persistSession: false, autoRefreshToken: false },
    });
    return { client: client as unknown as UpliftDb, tables, sent };
}

describe('the guard over the REAL supabase-js client', () => {
    it("Re-aiming a read at a WRITE (set method / body) is refused, and what is sent stays a GET", async () => {
        const pg = fakePostgrest({ users: [{ id: 1, organization_id: ORG_A }] });
        const db = guardDb(pg.client, 'read', 'probe');
        const q = db.from('users').select('id').eq('id', 1) as unknown as Record<string, unknown>;
        expect(() => { q.method = 'PATCH'; }).toThrow(UpliftGuardError);
        expect(() => { q.body = { role_id: 1 }; }).toThrow(UpliftGuardError);
        expect(() => Object.defineProperty(q, 'method', { value: 'PATCH' })).toThrow(UpliftGuardError);
        await (q as unknown as PromiseLike<unknown>);
        expect(pg.sent.map((s) => [s.method, s.table, s.body])).toEqual([['GET', 'users', null]]);
    });

    it("The builder's url (and every other field) cannot even be read; presence cannot be smuggled into the query string", async () => {
        const pg = fakePostgrest({ users: [] });
        const db = guardDb(pg.client, 'read', 'probe');
        const q = db.from('users').select('id') as unknown as Record<string, unknown>;
        for (const field of ['url', 'method', 'headers', 'shouldThrowOnError', 'isMaybeSingle', 'urlLengthLimit', 'retryEnabled']) {
            expect(() => q[field], field).toThrow(UpliftGuardError);
        }
        // A field the builder has not set (a GET's body) reads as nothing — and still cannot be set.
        expect(q.body).toBeUndefined();
        expect(() => { q.body = '{"role_id":1}'; }).toThrow(UpliftGuardError);
        expect(() => Object.getOwnPropertyDescriptor(q, 'url')).toThrow(UpliftGuardError);
        await (q as unknown as PromiseLike<unknown>);
        expect(pg.sent).toHaveLength(1);
        expect(pg.sent[0].params.get('select')).toBe('id');
    });

    it("the builder's transport is not a query method: fetch and setHeader are refused", () => {
        const pg = fakePostgrest({ users: [] });
        const q = guardDb(pg.client, 'runner', 'probe').from('users').select('id') as unknown as Record<string, (...a: unknown[]) => unknown>;
        expect(() => q.fetch('https://example.supabase.co/rest/v1/users?id=eq.1', { method: 'PATCH', body: '{"role_id":1}' })).toThrow(/not a query method/);
        expect(() => q.setHeader('Accept-Profile', 'private')).toThrow(/not a query method/);
        expect(pg.sent).toEqual([]);
    });

    it('the whole runner works through the proxy on the real client: dry-run, apply, a re-apply that writes nothing, --org, a max-rows cap', async () => {
        const orgs = Array.from({ length: 5 }, (_, i) => orgRow(`00000000-0000-4000-8000-00000000020${i}`, `real-${i}`));
        const pg = fakePostgrest({
            organizations: orgs,
            settings: orgs.map((o) => brandingRow(String(o.id), { name: 'Branded', dutyMode: 'availability', dutyTimeoutMinutes: 30 })),
            users: [{ id: 1, organization_id: String(orgs[0].id), release_seen_version: null }],
            release_notices: [],
            notifications: [],
        }, { maxRows: 2 });
        const notify = vi.fn();
        const dry = await runUplift({ mode: 'dry-run', client: pg.client, notify, now: NOW });
        expect(formatUpliftReport(dry)).toMatch(/SUMMARY: 5 orgs .* notices would write 100/); // + the Events tab notice in each; + three People Ops notices in each; + Maintenance's notice in each
        expect(pg.tables.release_notices).toEqual([]);

        const first = await runUplift({ mode: 'apply', client: pg.client, notify, now: NOW });
        expect(upliftExitCode(first)).toBe(0);
        expect(formatUpliftReport(first)).toMatch(/SUMMARY: 5 orgs .* notices written 100 · already present 0 · drift 0/);
        expect(pg.tables.release_notices).toHaveLength(100); // + the two kit notices in each of the five orgs; + three People Ops notices in each; + Maintenance's notice in each

        const second = await runUplift({ mode: 'apply', client: pg.client, notify, now: NOW });
        expect(formatUpliftReport(second)).toMatch(/notices written 0 · already present 100 · drift 0/);
        expect(pg.tables.release_notices).toHaveLength(100); // + the two kit notices in each of the five orgs; + three People Ops notices in each; + Maintenance's notice in each

        const one = await runUplift({ mode: 'dry-run', client: pg.client, notify, now: NOW, orgFilter: 'real-3' });
        expect(one.orgs.map((o) => o.slug)).toEqual(['real-3']);
        expect(notify).not.toHaveBeenCalled();

        // The branding step ran once per org on the first apply (its record, the copy made unlisted), and the re-apply
        // found each org moved and wrote nothing. Every write it made names that org.
        for (const o of orgs) {
            const move = pg.tables.settings.find((r) => r.organization_id === o.id && r.key === 'brandingMove');
            expect(move?.value).toMatchObject({ state: 'moved', rev: 2 });
            expect(pg.tables.org_directory_profiles.filter((r) => r.organization_id === o.id)).toEqual([
                expect.objectContaining({ display_name: 'Branded', is_listed: false }),
            ]);
        }
        const brandWrites = pg.sent.filter((s) => s.method !== 'GET' && s.method !== 'HEAD' && s.table !== 'release_notices');
        expect(new Set(brandWrites.map((s) => s.table))).toEqual(new Set(['settings', 'org_directory_profiles']));
        // Per org: the record inserted, its copy made and synced, the record marked moved; none on the re-apply.
        expect(brandWrites.length).toBe(5 * 4);
        for (const w of brandWrites) {
            const named = w.method === 'POST' ? [JSON.parse(w.body ?? '[]') as Row].flat().every((r) => orgs.some((o) => o.id === r.organization_id))
                : /^eq\./.test(w.params.get('organization_id') ?? '');
            expect(named).toBe(true);
        }

        // What went over the wire: the notice write is INSERT … ON CONFLICT DO NOTHING RETURNING;
        // the users probe is a HEAD; nothing names presence; nothing but release_notices and the branding step's two tables is written.
        const posts = pg.sent.filter((s) => s.method !== 'GET' && s.method !== 'HEAD' && s.table === 'release_notices');
        // One upsert per org per notice-drafting step per apply (a step's drafts go in ONE upsert, so the
        // records step's second notice adds none, and the purge step drafts nothing here); the second apply's
        // upserts write nothing.
        expect(posts.length).toBe(150); // + the Events tab step; + the kit step (one upsert per org per apply); + the People Ops step; + Maintenance (five orgs, two applies)
        for (const p of posts) {
            expect(p).toMatchObject({ method: 'POST', table: 'release_notices' });
            expect(p.params.get('on_conflict')).toBe('organization_id,version,module,key');
            expect(p.params.get('select')).toBe('id,module,key');
            expect(p.prefer).toMatch(/resolution=ignore-duplicates/);
        }
        const users = pg.sent.filter((s) => s.table === 'users');
        const probes = users.filter((u) => u.params.get('select') === 'release_seen_version');
        expect(probes.length).toBe(4);   // one preflight probe per run
        for (const u of probes) expect([u.method, u.prefer]).toEqual(['HEAD', expect.stringMatching(/count=exact/)]);
        // The deleted-handles step counts on users too, always as a HEAD (no member's value comes back).
        for (const u of users) expect([u.method, u.prefer]).toEqual(['HEAD', expect.stringMatching(/count=exact/)]);
        expect(pg.sent.some((s) => s.table === 'user_presence' || /last_active_at/.test(s.params.toString()))).toBe(false);
    });
});
