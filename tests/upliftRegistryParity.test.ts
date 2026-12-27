// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path, { join } from 'node:path';
import ts from 'typescript';
import { ESLint } from 'eslint';
import { actions } from '../api/services';
import { UPLIFT_STEPS, upliftRegistryProblems } from '../lib/db/uplift/registry';
import { BRANDING_ONE_HOME_RELEASE } from '../lib/db/uplift/steps/brandingOneHome';
import { runUplift } from '../lib/db/uplift/runner';
import type { UpliftStep } from '../lib/db/uplift/types';
import { isNotificationCategory, isNotificationSource } from '../lib/notificationSpine';
import { RELEASE_LINE_RE, releaseNoticeTagReach } from '../lib/releaseNotices';
import { makeRowStore, orgRow, brandingRow, systemRoleRows } from './fixtures/upliftRowStore';

// =============================================================================
// The uplift step registry against the rest of the system.
// =============================================================================
// The spine's rule: an action row is written ONLY together with its resolve path. A step may emit
// owed work only for a `source` it DECLARES, with the RPC action meant to resolve it; this file
// proves every declared resolver is a REGISTERED action NAME (the merged map the dispatcher uses —
// api/services.ts `actions`, the same import permissionMapCoverage.test.ts makes) — which is NOT
// proof that the action resolves the subject; the tripwire below holds every step to owing nothing
// until that proof exists. It also proves every audience a step writes is a real permission (the
// readPermParity.test.ts universe), that every step belongs to a release line, and that a step
// cannot reach the database around the handle the runner injects (the eslint block + the
// import-closure walk).

const isRegisteredAction = (a: string) => Object.prototype.hasOwnProperty.call(actions, a);

const ROOT = process.cwd();
const abs = (rel: string) => path.join(ROOT, rel);
const repoRel = (file: string) => path.relative(ROOT, file).replace(/\\/g, '/');

const permissionSources = [
    readFileSync(join(ROOT, 'lib/db/system.ts'), 'utf8'),
    readFileSync(join(ROOT, 'lib/db/seeder.ts'), 'utf8'),
].join('\n');
const canonicalPermissions = new Set<string>();
for (const m of permissionSources.matchAll(/['"]([a-z][a-z0-9_]*:[a-z0-9_:]+)['"]/g)) canonicalPermissions.add(m[1]);

const planStub = async () => ({ notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } });
/**
 * A well-formed step that owes work. SHAPE-ONLY: `fleet:update_ship` is a registered action, and
 * that is all this checker can see — its handler resolves nothing (api/actions/fleet.ts has no
 * resolveNotifications call). Do NOT copy it as a working resolve pair; see the tripwire below.
 */
const synthetic = (over: Partial<UpliftStep>): UpliftStep => ({
    id: 'fleet.placements', release: '16.0', module: 'fleet', rule: 'D-439',
    owedSources: [{ source: 'fleet', resolvedBy: 'fleet:update_ship', category: 'work' }],
    plan: planStub,
    ...over,
});

describe('the real registry', () => {
    it('has no problems — ids, releases, modules, rules, owed-work sources and their resolvers', () => {
        expect(upliftRegistryProblems(UPLIFT_STEPS, { isRegisteredAction })).toEqual([]);
    });

    it('step ids are unique', () => {
        const ids = UPLIFT_STEPS.map((s) => s.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('academy.v16 is for 16.0, under the academy tag, owing nothing (the tripwire stays untouched)', () => {
        expect(UPLIFT_STEPS.at(-11)).toMatchObject({ id: 'academy.v16', release: '16.0', module: 'academy', owedSources: [] });
    });

    it('wiki.v16 is for 16.0, under the wiki tag (module reach), owing nothing', () => {
        expect(UPLIFT_STEPS.at(-10)).toMatchObject({ id: 'wiki.v16', release: '16.0', module: 'wiki', owedSources: [] });
        expect(UPLIFT_STEPS.at(-10)?.apply).toBeUndefined();
    });

    it('marketplace.v16 is for 16.0, under the marketplace tag (module reach), owing nothing (the tripwire stays untouched)', () => {
        expect(UPLIFT_STEPS.at(-9)).toMatchObject({ id: 'marketplace.v16', release: '16.0', module: 'marketplace', owedSources: [] });
        expect(typeof UPLIFT_STEPS.at(-9)?.apply).toBe('function');
    });

    it('notification_settings.v16 is for 16.0, under the notices tag (always), fyi only; owing nothing and writing nothing', () => {
        expect(UPLIFT_STEPS.at(-8)).toMatchObject({ id: 'notification_settings.v16', release: '16.0', module: 'notices', owedSources: [] });
        expect(UPLIFT_STEPS.at(-8)?.apply).toBeUndefined();
    });

    it('fleet.loans_v16 is for 16.0, under the fleet tag (module reach), fyi only; owing nothing (the tripwire stays untouched) and writing nothing but its notices (no apply)', () => {
        expect(UPLIFT_STEPS.at(-7)).toMatchObject({ id: 'fleet.loans_v16', release: '16.0', module: 'fleet', owedSources: [] });
        expect(UPLIFT_STEPS.at(-7)?.apply).toBeUndefined();
    });

    it('help.v16 is for 16.0, under the help tag (always), owing nothing (the tripwire stays untouched), and it writes (the grant, through apply)', () => {
        expect(UPLIFT_STEPS.at(-6)).toMatchObject({ id: 'help.v16', release: '16.0', module: 'help', rule: 'D-815', owedSources: [] });
        expect(typeof UPLIFT_STEPS.at(-6)?.apply).toBe('function');
    });

    it('tools.v16 is for 16.0, under the external_tools tag (module reach), owing nothing (the tripwire stays untouched), and it writes (the audience, through apply); Events EB appended events.v16 after it', () => {
        expect(UPLIFT_STEPS.at(-5)).toMatchObject({ id: 'tools.v16', release: '16.0', module: 'external_tools', rule: 'D-924', owedSources: [] });
        expect(typeof UPLIFT_STEPS.at(-5)?.apply).toBe('function');
    });

    it('events.v16 is for 16.0, under the operations tag (module reach), fyi only; owing nothing (the tripwire stays untouched) and writing nothing (no apply)', () => {
        expect(UPLIFT_STEPS.at(-4)).toMatchObject({ id: 'events.v16', release: '16.0', module: 'operations', rule: 'D-1178', owedSources: [] });
        expect(UPLIFT_STEPS.at(-4)?.apply).toBeUndefined();
        expect(releaseNoticeTagReach('operations')).toEqual({ kind: 'module', moduleKey: 'operations' });
    });

    it('roles.client_set is for 16.0, under the roles tag (always), owing nothing (the tripwire stays untouched), and it writes (the Client strip, through apply)', () => {
        expect(UPLIFT_STEPS.at(-3)).toMatchObject({ id: 'roles.client_set', release: '16.0', module: 'roles', rule: 'D-321', owedSources: [] });
        expect(typeof UPLIFT_STEPS.at(-3)?.apply).toBe('function');
        expect(releaseNoticeTagReach('roles')).toEqual({ kind: 'always' });
    });

    it('console.over_cap_clock is for 16.0, under the console tag (always), owing nothing (the tripwire stays untouched), and it writes (the clock, through apply)', () => {
        expect(UPLIFT_STEPS.at(-2)).toMatchObject({ id: 'console.over_cap_clock', release: '16.0', module: 'console', rule: 'D-48', owedSources: [] });
        expect(typeof UPLIFT_STEPS.at(-2)?.apply).toBe('function');
        expect(releaseNoticeTagReach('console')).toEqual({ kind: 'always' });
    });

    it('console.branding_one_home is for BRANDING_ONE_HOME_RELEASE (16.0 while it ships as a 16.0.x patch), under the console tag, owing nothing (the tripwire stays untouched), and it writes (the move, through apply)', () => {
        expect(UPLIFT_STEPS.at(-1)).toMatchObject({ id: 'console.branding_one_home', release: BRANDING_ONE_HOME_RELEASE, module: 'console', rule: 'D-768', owedSources: [] });
        expect(BRANDING_ONE_HOME_RELEASE).toBe('16.0');
        expect(typeof UPLIFT_STEPS.at(-1)?.apply).toBe('function');
        expect(UPLIFT_STEPS.filter((s) => s.id === 'console.branding_one_home')).toHaveLength(1);
    });

    it('every step belongs to a release line', () => {
        for (const step of UPLIFT_STEPS) expect(RELEASE_LINE_RE.test(step.release), step.id).toBe(true);
    });

    it('every owed-work source is a spine source with a category and a REGISTERED resolving action name', () => {
        for (const step of UPLIFT_STEPS) {
            for (const owed of step.owedSources) {
                expect(isNotificationSource(owed.source), `${step.id}: ${owed.source}`).toBe(true);
                expect(isNotificationCategory(owed.category), `${step.id}: ${owed.source}`).toBe(true);
                expect(isRegisteredAction(owed.resolvedBy), `${step.id}: ${owed.resolvedBy} is not a registered action`).toBe(true);
            }
        }
    });

    it('TRIPWIRE: no step owes work until its resolve pair is tested', () => {
        // A registered action NAME is all the check above can prove. Owed work written to every
        // holder of a permission in every org, that no handler resolves, is a permanent badge item
        // nobody can delete. The first step that declares owedSources must, in the same change,
        // bring.
        //   1. an owedWorkResolve.test.ts-style PAIR test per declared source: call the resolvedBy
        //      handler and assert resolveNotifications receives the same organizationId, source and
        //      sourceId the step drafts, scope 'group', and NO types / excludeTypes filter that would
        //      miss the uplift's type 'release_notice' (resolveRequestWork's filters are the trap);
        //   2. a run lease around --apply (lib/cronLock.ts / cron_locks, key 'uplift:<version>'):
        //      two operators running --apply at once both see "no row yet" and both notify;
        //   3. per-recipient completeness: a notify() that failed after its first 500-row chunk
        //      must be FINISHED by a re-run (exists-check per recipient, or exclude those already
        //      written), not reported "already present" while the rest of the audience was never
        //      asked.
        // Then replace this assertion with the pair tests.
        expect(
            UPLIFT_STEPS.flatMap((s) => s.owedSources.map((o) => `${s.id}:${o.source}`)),
            'a step declares owed work: add the resolve-pair test, the --apply run lease and per-recipient completeness first (see the comment above)',
        ).toEqual([]);
    });

    it('every audience a step writes (dry-run over fixture orgs in every duty shape) is a real permission', async () => {
        const orgs = [
            ['00000000-0000-4000-8000-000000000001', 'on', { dutyMode: 'availability', dutyTimeoutMinutes: 30 }],
            ['00000000-0000-4000-8000-000000000002', 'off', { dutyMode: 'off' }],
            ['00000000-0000-4000-8000-000000000003', 'unset', null],
        ] as const;
        const [first] = orgs[0];
        const store = makeRowStore({
            organizations: orgs.map(([id, slug]) => orgRow(id, slug)),
            settings: [...orgs.filter(([, , v]) => v !== null).map(([id, , v]) => brandingRow(id, { ...(v ?? {}) })), { organization_id: first, key: 'publicPageConfig', value: { listed: true } }],
            release_notices: [],
            users: [{ id: 1, organization_id: first, role_id: 3, deleted_at: null }],
            roles: systemRoleRows(first, 1),
            permissions: [{ id: 900, name: 'admin:broadcast:eam' }],
            role_permissions: [{ role_id: 3, permission_id: 900 }],
            // The first org has a channel, so the comms census drafts its notice too.
            radio_channels: [{ id: 'dispatch', organization_id: first, name: 'Dispatch', color: '#38bdf8' }],
            // 16.1: the first org is listed and takes approaches, so its signers are told of self-hosted orgs' requests.
            org_directory_profiles: [{ organization_id: first, is_listed: true, accepts_diplomatic_messages: true, accepts_self_hosted: null }],
        });
        // Every release line that owns a step, each run as its own build ran it.
        const lines = [...new Set(UPLIFT_STEPS.map((s) => s.release))];
        const ran = [];
        for (const version of lines) ran.push(...(await runUplift({ mode: 'dry-run', client: store.client, notify: vi.fn(), now: () => new Date(0), version })).orgs);
        const report = { orgs: ran };
        const audiences = new Set(report.orgs.flatMap((o) => o.steps.flatMap((s) => s.noticeAudiences)).filter((a): a is string => a !== null));
        expect(report.orgs.every((o) => o.steps.every((s) => s.status === 'ok'))).toBe(true);
        expect(audiences.size).toBeGreaterThan(0);
        expect(audiences.has('admin:config:roles'), 'vacuity: the roles step drafted its notice').toBe(true);
        expect(audiences.has('radio:manage'), 'vacuity: the comms census drafted its notice').toBe(true);
        // The EAM's member notice, the modules notice (no fixture org stores a switch, so all six read
        // on) and the dispatch desk's; the notices step's audience is NULL.
        expect(audiences.has('user:receive:eam'), 'vacuity: the EAM step drafted its notice').toBe(true);
        expect(audiences.has('admin:config:features'), 'vacuity: the modules step drafted its notice').toBe(true);
        expect(audiences.has('request:dispatch'), 'vacuity: the dispatch step drafted its notice').toBe(true);
        const unknown = [...audiences].filter((a) => !canonicalPermissions.has(a));
        expect(unknown, `audiences not found in any permission seed/grant: ${unknown.join(', ')}`).toEqual([]);
    });

    it('the permission universe is the real one (the regex still matches the seeds)', () => {
        expect(canonicalPermissions.has('user:toggle_duty')).toBe(true);
        expect(canonicalPermissions.has('admin:config:branding')).toBe(true);
        expect(canonicalPermissions.size).toBeGreaterThan(50);
    });
});

describe('the checker bites', () => {
    it('accepts a well-formed step that owes work (shape only — see `synthetic`)', () => {
        expect(upliftRegistryProblems([synthetic({})], { isRegisteredAction })).toEqual([]);
    });

    it.each([
        ['an unregistered resolving action', synthetic({ owedSources: [{ source: 'fleet', resolvedBy: 'fleet:resolve_nothing', category: 'work' }] }), /not a registered action/],
        ['a resolver that is not an action name', synthetic({ owedSources: [{ source: 'fleet', resolvedBy: 'someone', category: 'work' }] }), /must name the RPC action/],
        ['a source that is not a module noun', synthetic({ owedSources: [{ source: 'Fleet Stuff', resolvedBy: 'fleet:update_ship', category: 'work' }] }), /not a module noun/],
        ['a category the spine does not know', synthetic({ owedSources: [{ source: 'fleet', resolvedBy: 'fleet:update_ship', category: 'urgent' as 'work' }] }), /no valid category/],
        ['a source declared twice', synthetic({ owedSources: [
            { source: 'fleet', resolvedBy: 'fleet:update_ship', category: 'work' },
            { source: 'fleet', resolvedBy: 'fleet:update_ship', category: 'work' },
        ] }), /declared twice/],
        ['a malformed id', synthetic({ id: 'Fleet Placements' }), /id must be/],
        ['a module that is not a word', synthetic({ module: 'Fleet!' }), /module is not a lower-case word/],
        ['a module that is not a registered tag', synthetic({ module: 'intelligence' }), /module "intelligence" is not a registered tag/],
        ['a rule that is not a decision id', synthetic({ rule: 'because' }), /decision id/],
        ['no plan()', synthetic({ plan: undefined as unknown as UpliftStep['plan'] }), /plan\(\) is missing/],
        ['no release', synthetic({ release: undefined as unknown as string }), /release must be the release line/],
        ['a full version as the release', synthetic({ release: '16.0.1' }), /release must be the release line/],
        ['a release that is not a line', synthetic({ release: 'v16' }), /release must be the release line/],
    ])('refuses %s', (_label, step, problem) => {
        const problems = upliftRegistryProblems([step], { isRegisteredAction });
        expect(problems.join('\n')).toMatch(problem);
    });

    it('refuses two steps with one id', () => {
        expect(upliftRegistryProblems([synthetic({}), synthetic({})], { isRegisteredAction }).join('\n')).toMatch(/id is used twice/);
    });

    it('the runner refuses to start on a registry the checker rejects', async () => {
        const store = makeRowStore({ organizations: [], release_notices: [], users: [] });
        const bad = synthetic({ owedSources: [{ source: 'Fleet Stuff', resolvedBy: 'fleet:update_ship', category: 'work' }] });
        await expect(runUplift({ mode: 'dry-run', client: store.client, notify: vi.fn(), steps: [bad] })).rejects.toThrow(/step registry is malformed/);
        expect(store.calls).toEqual([]);
    });
});

// =============================================================================
// A step cannot reach the database around the injected handle.
// =============================================================================

/** What no step may reach, at run time, directly or through anything it imports. */
const FORBIDDEN: Array<[RegExp, string]> = [
    [/^lib\/supabaseServer\.ts$/, 'the service client'],
    [/^lib\/db\.ts$/, 'the lib/db barrel'],
    [/^lib\/db\/(?!uplift\/)/, 'a lib/db module outside lib/db/uplift/'],
    [/^api\//, 'the API layer'],
    [/^server\.ts$/, 'the server'],
];
/** Packages a step may not import at run time (types are fine). */
const FORBIDDEN_PACKAGES = new Set(['@supabase/supabase-js', '@supabase/postgrest-js', 'node:module', 'module', 'pg']);

type ReadSource = (absPath: string) => string | null;
const readDisk: ReadSource = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

/**
 * The RUN-TIME import closure of `entries` (repo-relative), following relative imports through
 * the TypeScript parser: static imports and re-exports (type-only ones vanish at run time and are
 * skipped) and literal `import()`; a non-literal `import()` or a `require()` is a problem in itself.
 */
function importClosure(entries: readonly string[], read: ReadSource = readDisk): { files: string[]; problems: string[] } {
    const seen = new Set<string>();
    const problems: string[] = [];
    const queue = entries.map(abs);
    const resolveFrom = (from: string, spec: string): string | null => {
        const base = path.resolve(path.dirname(from), spec);
        for (const c of [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base, `${base}.ts`, path.join(base, 'index.ts')]) {
            if (read(c) !== null) return c;
        }
        return null;
    };
    while (queue.length > 0) {
        const file = queue.shift() as string;
        if (seen.has(file)) continue;
        seen.add(file);
        const rel = repoRel(file);
        for (const [re, what] of FORBIDDEN) if (re.test(rel)) problems.push(`${rel} is ${what}`);
        const src = read(file);
        if (src === null) { problems.push(`${rel} could not be read`); continue; }
        const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const edge = (spec: string) => {
            if (spec.startsWith('.')) {
                const target = resolveFrom(file, spec);
                if (target === null) problems.push(`${rel}: '${spec}' does not resolve`);
                else queue.push(target);
            } else if (FORBIDDEN_PACKAGES.has(spec)) {
                problems.push(`${rel} imports ${spec}`);
            }
        };
        const visit = (node: ts.Node): void => {
            if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
                if (!node.importClause?.isTypeOnly) edge(node.moduleSpecifier.text);
            } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
                if (!node.isTypeOnly) edge(node.moduleSpecifier.text);
            } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
                const arg = node.arguments[0];
                if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) edge(arg.text);
                else problems.push(`${rel}: a non-literal import() — a step's imports must be visible`);
            } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
                problems.push(`${rel}: require() — a step's imports must be visible`);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return { files: [...seen].map(repoRel).sort(), problems };
}

const STEP_ENTRIES = [
    'lib/db/uplift/registry.ts',
    ...readdirSync(abs('lib/db/uplift/steps')).filter((f) => f.endsWith('.ts')).map((f) => `lib/db/uplift/steps/${f}`),
];

describe('The steps\' run-time import closure never reaches the database', () => {
    it('the registry and every step file reach only pure modules', () => {
        const { files, problems } = importClosure(STEP_ENTRIES);
        expect(problems).toEqual([]);
        // Sanity: the walk really walked (the step, its pure helpers, the row contract).
        expect(files).toEqual(expect.arrayContaining([
            'lib/db/uplift/registry.ts', 'lib/db/uplift/steps/duty.ts', 'lib/duty.ts', 'lib/releaseNotices.ts',
            'lib/db/uplift/steps/roles.ts', 'lib/db/uplift/steps/government.ts', 'lib/db/uplift/reads.ts',
            'lib/permissionHolders.ts', 'lib/permissionImplications.ts', 'lib/officeGrants.ts',
            'lib/db/uplift/steps/places.ts', 'lib/db/uplift/steps/commodities.ts', 'lib/catalogueMatch.ts',
            'lib/db/uplift/steps/comms.ts', 'lib/commsNets.ts',
            'lib/db/uplift/steps/personnel.ts',
            // It borrows the comms step's words).
            'lib/db/uplift/steps/eamNotes.ts',
            'lib/db/uplift/steps/notices.ts', 'lib/db/uplift/steps/modules.ts', 'lib/db/uplift/steps/dispatch.ts', 'lib/modules.ts',
        ]));
    });

    it('the walk bites: directly, transitively, through import(), and not on a type-only import', () => {
        const mem = (files: Record<string, string>): ReadSource => (p) => files[repoRel(p)] ?? null;
        const pure = { 'lib/db/uplift/types.ts': 'export class UpliftStepError extends Error {}' };
        const step = (src: string) => importClosure(['lib/db/uplift/steps/x.ts'], mem({ ...pure, 'lib/db/uplift/steps/x.ts': src,
            'lib/db/common.ts': '', 'lib/db/users.ts': '', 'lib/supabaseServer.ts': '', 'lib/db.ts': '',
            'lib/helper.ts': "import { supabase } from './supabaseServer.js'; export const h = supabase;",
            'lib/pure.ts': 'export const p = 1;' })).problems;
        expect(step("import { supabase } from '../../common.js';").join('\n')).toMatch(/lib\/db\/common\.ts is a lib\/db module outside/);
        expect(step("import { h } from '../../../helper.js';").join('\n')).toMatch(/lib\/supabaseServer\.ts is the service client/);
        expect(step("export async function plan() { return import('../../users.js'); }").join('\n')).toMatch(/lib\/db\/users\.ts/);
        expect(step("const m = '../../common.js'; export const f = () => import(m);").join('\n')).toMatch(/non-literal import\(\)/);
        expect(step("export * from '../../../db.js';").join('\n')).toMatch(/lib\/db\.ts is the lib\/db barrel/);
        expect(step("import { createClient } from '@supabase/supabase-js';").join('\n')).toMatch(/imports @supabase\/supabase-js/);
        expect(step("import type { X } from '../../common.js'; import { p } from '../../../pure.js'; import { UpliftStepError } from '../types.js';")).toEqual([]);
    });
});

describe('The eslint "uplift steps" block, against the REAL eslint.config.js', () => {
    const eslint = new ESLint({ cwd: ROOT });
    const hits = async (code: string, at: string): Promise<string[]> => {
        const [result] = await eslint.lintText(code, { filePath: abs(at) });
        return result.messages.map((m) => `${m.ruleId}@${m.line}`);
    };
    const STEP = 'lib/db/uplift/steps/__uplift_probe.ts';

    it('a step importing the service client, lib/db/common, a lib/db helper, the barrel, api or supabase-js fails lint', async () => {
        const code = [
            "import { supabase } from '../../../supabaseServer.js';",
            "import { broadcastToOrg } from '../../common.js';",
            "import { getDutyBoard } from '../../duty.js';",
            "import { getReleaseBriefing } from '../../../db.js';",
            "import { actions } from '../../../../api/services.js';",
            "import { createClient } from '@supabase/supabase-js';",
            "import { createRequire } from 'node:module';",
            'export const all = [supabase, broadcastToOrg, getDutyBoard, getReleaseBriefing, actions, createClient, createRequire];',
        ].join('\n');
        const got = await hits(code, STEP);
        for (let line = 1; line <= 7; line++) expect(got, `line ${line}`).toContain(`no-restricted-imports@${line}`);
    });

    it('a step reaching for fetch / process / globalThis / require fails lint', async () => {
        const got = await hits([
            "export const a = () => fetch('https://example.supabase.co/rest/v1/users');",
            'export const b = () => process.env.SUPABASE_SERVICE_ROLE_KEY;',
            'export const c = () => globalThis;',
            "export const d = () => require('x');",
        ].join('\n'), STEP);
        for (let line = 1; line <= 4; line++) expect(got, `line ${line}`).toContain(`no-restricted-globals@${line}`);
    });

    it('what a step legitimately imports stays clean — its own contract, pure lib helpers, supabase TYPES', async () => {
        const got = await hits([
            "import { UpliftStepError } from '../types.js';",
            "import type { UpliftReadCtx } from '../types.js';",
            "import { dutyModeOf } from '../../../duty.js';",
            "import { DUTY_NOTICE_MODULE } from '../../../releaseNotices.js';",
            "import type { SupabaseClient } from '@supabase/supabase-js';",
            'export const all: unknown[] = [UpliftStepError, dutyModeOf, DUTY_NOTICE_MODULE];',
            'export type T = [UpliftReadCtx, SupabaseClient];',
        ].join('\n'), STEP);
        expect(got.filter((h) => /no-restricted-(imports|globals)/.test(h))).toEqual([]);
    });

    it("The lib/db rules still apply in a step", async () => {
        const got = await hits([
            "export const q = (db: { select: (s: string) => unknown }) => db.select('*');",
            'export const r = (db: { select: () => unknown }) => db.select();',
            'console.log(1);',
        ].join('\n'), STEP);
        expect(got).toEqual(expect.arrayContaining(['no-restricted-syntax@1', 'no-restricted-syntax@2', 'no-console@3']));
    });

    it('the registry is held to the same rule at its own depth', async () => {
        const got = await hits([
            "import { broadcastToOrg } from '../common.js';",
            "import { getReleaseBriefing } from '../../db.js';",
            "import { dutyStep } from './steps/duty.js';",
            "import { RELEASE_LINE_RE } from '../../releaseNotices.js';",
            'export const all = [broadcastToOrg, getReleaseBriefing, dutyStep, RELEASE_LINE_RE];',
        ].join('\n'), 'lib/db/uplift/registry.ts');
        expect(got.filter((h) => h.startsWith('no-restricted-imports'))).toEqual(['no-restricted-imports@1', 'no-restricted-imports@2']);
    });
});
