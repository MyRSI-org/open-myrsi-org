// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path, { join } from 'node:path';
import ts from 'typescript';
import { permissionCatalogue, globalPermissionNames, migrationPermissionNames } from './fixtures/permissionCatalogue';
import { isRetiredPermission, RETIRED_PERMISSIONS } from '../lib/retiredPermissions';

// =============================================================================
// Every permission a notice or a holder lookup names is a REAL permission
// =============================================================================
// The audience is now the gate's own answer (lib/db/permissionHolders.ts usersHoldingPermission
// — no Admin top-up), so a typo reaches NOBODY and nothing says so. This file is the net that
// replaced the top-up: it parses every .ts file under api/ and lib/ (the TypeScript AST, not a
// regex) and holds each permission handed to a holder sink to the catalogue — GLOBAL_PERMISSIONS
// in lib/db/system.ts ∪ the names the migrations INSERT into `permissions`
// (tests/fixtures/permissionCatalogue.ts).
//
// Sinks (the argument that names the permission): sendPushToPermission(P, …) lib/push.ts
// usersHoldingPermission(org, P, …) lib/db/permissionHolders.ts userHoldsPermission(org, userId, P, …)
// lib/db/permissionHolders.ts usersWithPermission(org, P) (kept as a sink so a revival is checked)
// getBanReviewerIds(org, P?) lib/db/bans.ts (a forwarder with a default) { permission: P } as a notify
// `to:` audience, or handed to resolveAudience / fanOut A literal (or a same-file `const` bound to one)
// must be in the catalogue. Anything else is a FORWARDING site and must be named in FORWARDERS below with
// the reason its value is checked somewhere else — a new non-literal sink fails here until someone says
// where its literal lives.

const ROOT = process.cwd();
const rel = (abs: string) => path.relative(ROOT, abs).replace(/\\/g, '/');

function walkTs(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walkTs(full, out);
        else if (name.endsWith('.ts') && !name.endsWith('.d.ts') && name !== 'database.types.ts') out.push(full);
    }
    return out;
}

/** callee name → index of the argument that names the permission. */
const SINK_ARG: Record<string, number> = {
    sendPushToPermission: 0,
    usersHoldingPermission: 1,
    userHoldsPermission: 2,
    usersWithPermission: 1,
    getBanReviewerIds: 1,
};
/** Calls whose object-literal argument may carry a `{ permission }` audience. */
const AUDIENCE_CALLEES = new Set(['resolveAudience', 'fanOut']);

interface Site { file: string; line: number; via: string; literal: string | null; expr: string; paramDefault: string | null }

function calleeName(e: ts.Expression): string | null {
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    return null;
}

function scanSource(file: string, src: string): Site[] {
    const sf = ts.createSourceFile(file, src.replace(/\r\n/g, '\n'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const sites: Site[] = [];

    // Same-file bindings: `const X = 'lit'` and parameters with a string-literal default.
    const constLiteral = new Map<string, string>();
    const paramDefault = new Map<string, string>();
    const collect = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
            && (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))
            && ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0) {
            constLiteral.set(node.name.text, node.initializer.text);
        }
        if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.initializer
            && (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))) {
            paramDefault.set(node.name.text, node.initializer.text);
        }
        ts.forEachChild(node, collect);
    };
    collect(sf);

    const record = (arg: ts.Expression, via: string) => {
        const line = sf.getLineAndCharacterOfPosition(arg.getStart(sf)).line + 1;
        let literal: string | null = null;
        let pDefault: string | null = null;
        if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) literal = arg.text;
        else if (ts.isIdentifier(arg) && constLiteral.has(arg.text)) literal = constLiteral.get(arg.text) ?? null;
        else if (ts.isIdentifier(arg) && paramDefault.has(arg.text)) pDefault = paramDefault.get(arg.text) ?? null;
        sites.push({ file: rel(file), line, via, literal, expr: arg.getText(sf), paramDefault: pDefault });
    };

    const permissionProp = (obj: ts.ObjectLiteralExpression): ts.Expression | null => {
        for (const p of obj.properties) {
            if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'permission') return p.initializer;
            if (ts.isShorthandPropertyAssignment(p) && p.name.text === 'permission') return p.name;
        }
        return null;
    };

    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
            const name = calleeName(node.expression);
            if (name && Object.prototype.hasOwnProperty.call(SINK_ARG, name)) {
                const arg = node.arguments[SINK_ARG[name]];
                if (arg) record(arg, `${name}()`);
            }
            if (name && AUDIENCE_CALLEES.has(name)) {
                for (const a of node.arguments) {
                    if (ts.isObjectLiteralExpression(a)) {
                        const p = permissionProp(a);
                        if (p) record(p, `${name}({ permission })`);
                    }
                }
            }
        }
        // `to: { permission: … }` — a notify() audience wherever it is built.
        if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
            && node.name.text === 'to' && ts.isObjectLiteralExpression(node.initializer)) {
            const p = permissionProp(node.initializer);
            if (p) record(p, 'to: { permission }');
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return sites;
}

function scan(): Site[] {
    const files = [...walkTs(join(ROOT, 'api')), ...walkTs(join(ROOT, 'lib'))];
    return files.flatMap((f) => scanSource(f, readFileSync(f, 'utf8')));
}

/**
 * Non-literal sinks, each with where its value IS checked. Keyed `file :: via :: expression`.
 * Adding a line here is a claim about another file — say which.
 */
const FORWARDERS: Record<string, string> = {
    'lib/db/hrInterviews.ts :: userHoldsPermission() :: OVERRIDE_RECUSAL_PERMISSION':
        'the const literal hr:case:override_recusal (lib/peopleOps.ts, as const), the permission the seeder catalogues and lib/caseAccess.ts judges.',
    'lib/db/owedRouting.ts :: usersHoldingPermission() :: OVERRIDE_RECUSAL_PERMISSION':
        'the const literal hr:case:override_recusal (lib/peopleOps.ts, as const), the permission the Override itself gates on (lib/db/hrCases.ts overrideRecusal).',
    'lib/db/owedRouting.ts :: usersHoldingPermission() :: permission':
        'holdersLess takes a union of two literals (OwedDesk: admin:user:ban, hr:manager; the type refuses anything else); its callers pass those literals or consts typed to them.',
    'lib/db/logisticsSupply.ts :: to: { permission } :: SUPPLY_STORES[store].manage':
        'a store\'s manage permission from SUPPLY_STORES (lib/db/logisticsSupply.ts, literals) — tests/logisticsSupply.test.ts holds each to the permission catalogue.',
    'lib/db/patchDay.ts :: usersHoldingPermission() :: PATCH_DAY_STORE_READS[store]':
        'a counting store\'s read from PATCH_DAY_STORE_READS (lib/patchDayReach.ts, literals) — tests/patchOfferResolvePairs.test.ts holds each to the permission catalogue.',
    'lib/db/logisticsSupply.ts :: to: { permission } :: SUPPLY_STORES[store].request':
        'a store\'s request permission from SUPPLY_STORES (lib/db/logisticsSupply.ts, literals) — tests/logisticsSupply.test.ts holds each to the permission catalogue.',
    'lib/push.ts :: fanOut({ permission }) :: permissionName':
        'sendPushToPermission forwards its argument; every sendPushToPermission call is a sink here.',
    'lib/db/notificationAudience.ts :: usersHoldingPermission() :: permission':
        'resolveAudience forwards `to.permission`; every `to: { permission }` and sendPushToPermission call is a sink here.',
    'lib/db/events.ts :: usersHoldingPermission() :: permission':
        'holdersAmong forwards its argument, typed to the literals operations:view and operations:manage (lib/db/events.ts readersAmong passes each).',
    'lib/db/events.ts :: userHoldsPermission() :: permission':
        'holdersAmong forwards its argument, typed to the literals operations:view and operations:manage (lib/db/events.ts readersAmong passes each).',
    'lib/db/accessAsks.ts :: usersHoldingPermission() :: name':
        'B9: a name from the request, on HOLDER_NAMEABLE (lib/accessAsks.ts) before any read — tests/accessAskList.test.ts holds every name to the permission catalogue.',
    'lib/db/accessAsks.ts :: userHoldsPermission() :: name':
        'B9: the names of an ask target (ASKABLE_WIDGETS / ASKABLE_VIEWS, lib/accessAsks.ts, literals) — tests/accessAskList.test.ts holds each to HOLDER_NAMEABLE and the catalogue.',
    'lib/db/bans.ts :: usersHoldingPermission() :: permission':
        'getBanReviewerIds forwards its argument (default checked below); every getBanReviewerIds call is a sink here.',
    'lib/db/uplift/runner.ts :: to: { permission } :: audience':
        'a release notice draft\'s audiencePermission — tests/upliftRegistryParity.test.ts holds every step\'s audience to the permission universe, and releaseNoticeDraftProblems refuses a malformed one.',
    'lib/db/console.ts :: usersHoldingPermission() :: permission':
        'a console page footnote names one of the page registry\'s own gates (footnotePermission, lib/adminConsole/pages.ts) — tests/adminConsolePages.test.ts holds every gate to the permission catalogue.',
    'lib/db/console.ts :: usersHoldingPermission() :: spec.viewPermission as string':
        'a module\'s view permission from MODULE_FIGURES (lib/db/console.ts, literals) — tests/consoleHome.test.ts holds every one to the permission catalogue.',
    'lib/db/government/notices.ts :: usersHoldingPermission() :: permission':
        'holdingOf takes a union of two literals (gov:view, gov:participate; the type refuses anything else); its callers pass those literals.',
    'lib/db/intelNotices.ts :: userHoldsPermission() :: permission':
        'holdingAmong takes a union of two literals (intel:view, intel:create; the type refuses anything else); noticeAdvisoryReviewDue and noticeBulletinFlagged pass those literals.',
    'lib/db/government/notices.ts :: userHoldsPermission() :: permission':
        'holdingOf asks one member at a time when the holder list was cut at the cap; the same union of two literals as above.',
    'lib/db/financePosition.ts :: usersHoldingPermission() :: permission':
        'holderCount takes a union of the four finance permission literals (the type refuses anything else); its four calls in getFinanceBooks pass those literals.',
    'lib/db/vetting.ts :: usersHoldingPermission() :: CLEARANCE_WRITE_PERMISSION':
        'M11 H4b: who writes clearances; the constant is typed as the literal admin:user:manage_clearance (lib/db/clearanceNotices.ts, `as const`), in the catalogue.',
    'lib/db/marketplace/sides.ts :: userHoldsPermission() :: SELL_AS_ORG':
        'M08 K1: who may act for an org side; the constant is the literal marketplace:sell_as_org (lib/marketplace.ts), catalogued in GLOBAL_PERMISSIONS (tests/seederPermissions.test.ts).',
    'lib/db/government/justice/refer.ts :: userHoldsPermission() :: PEOPLE_OPS_CASEWORK_PERMISSION':
        'M10 J1: the decider still holds People Ops casework; the constant is People Ops\' frozen contract name, held to the literal hr:recruiter by tests/peopleOpsJusticeContract.test.ts.',
};

const key = (s: Site) => `${s.file} :: ${s.via} :: ${s.expr}`;

describe('Every permission a notice or a holder lookup names exists', () => {
    const catalogue = permissionCatalogue();
    const sites = scan();

    it('the catalogue extractor found both sources', () => {
        const global = globalPermissionNames();
        const migrated = migrationPermissionNames();
        expect(global.length).toBeGreaterThan(60);
        expect(global).toContain('admin:access');
        expect(global).toContain('hr:recruiter');
        // Module permissions live only in their migration (finances, QM, warehouse, bans, blueprints).
        expect(migrated).toEqual(expect.arrayContaining(['finance:approve', 'qm:manage', 'warehouse:manage', 'admin:user:ban', 'blueprint:craft']));
        // A name quoted in prose or in a role_permissions INSERT is not a catalogue row.
        expect(catalogue.has('nope:never')).toBe(false);
    });

    it('the scan found the sinks it exists for (so a parser change cannot turn this into a no-op)', () => {
        const literal = sites.filter((s) => s.literal !== null);
        const named = (file: string, lit: string) => literal.some((s) => s.file === file && s.literal === lit);
        expect(named('api/actions/finances.ts', 'finance:approve')).toBe(true);
        // Every Intelligence notice is written by lib/db/intelNotices.ts.
        expect(named('lib/db/intelNotices.ts', 'intel:view')).toBe(true);
        expect(named('lib/db/intelNotices.ts', 'intel:verify')).toBe(true);
        expect(named('lib/db/intelNotices.ts', 'intel:create')).toBe(true);
        // Every Government notice is written by lib/db/government/notices.ts (notifyOrg is gone).
        expect(named('lib/db/government/notices.ts', 'gov:view')).toBe(true);
        expect(named('lib/db/government/notices.ts', 'gov:participate')).toBe(true);
        expect(named('api/actions/quartermaster.ts', 'qm:manage')).toBe(true);
        // The withdrawal's owed row has ONE writer, a member's, a craft's and an allied org's ask alike.
        expect(named('lib/db/warehouseOwed.ts', 'warehouse:manage')).toBe(true);
        expect(named('lib/db/hr.ts', 'hr:recruiter')).toBe(true);
        // Every Academy notice is written by lib/db/academy/notices.ts.
        expect(named('lib/db/academy/notices.ts', 'academy:manage')).toBe(true);
        expect(named('lib/db/blueprints.ts', 'blueprint:craft')).toBe(true);
        // The electorate snapshot moved with the clock's transitions.
        expect(named('lib/db/government/electionClock.ts', 'gov:participate')).toBe(true);
        expect(named('lib/db/requests.ts', 'request:accept')).toBe(true);
        expect(literal.length).toBeGreaterThanOrEqual(12);
    });

    it('every literal permission handed to a sink is in the catalogue', () => {
        const unknown = sites
            .filter((s) => s.literal !== null && !catalogue.has(s.literal))
            .map((s) => `${s.file}:${s.line} ${s.via} '${s.literal}'`);
        expect(unknown, `these name a permission no role can hold — they reach nobody:\n  ${unknown.join('\n  ')}`).toEqual([]);
    });

    // A retired permission (lib/retiredPermissions.ts) stays in the catalogue for a rollback but gates nothing, so a
    // notice or a holder lookup naming one is refused (notificationAudience answers nobody; tests/retiredPermissions).
    it('no literal permission handed to a sink is retired', () => {
        const retired = sites
            .filter((s) => s.literal !== null && isRetiredPermission(s.literal))
            .map((s) => `${s.file}:${s.line} ${s.via} '${s.literal}'`);
        expect(retired, `these name a retired permission — it gates nothing:\n  ${retired.join('\n  ')}`).toEqual([]);
        // Most retired names are still in the catalogue, so the check above is the one that refuses them; a database of this edition never had the other.
        expect(Object.keys(RETIRED_PERMISSIONS).filter((p) => !catalogue.has(p))).toEqual(['gov:issue_orders']);
    });

    it('every non-literal sink is a named forwarder, and a forwarder\'s literal default is real', () => {
        const forwarding = sites.filter((s) => s.literal === null);
        const unnamed = forwarding.filter((s) => !Object.prototype.hasOwnProperty.call(FORWARDERS, key(s))).map((s) => `${key(s)}  (line ${s.line})`);
        expect(unnamed, `a sink whose permission is not a literal — say where its value is checked (FORWARDERS):\n  ${unnamed.join('\n  ')}`).toEqual([]);
        const badDefaults = forwarding.filter((s) => s.paramDefault !== null && !catalogue.has(s.paramDefault)).map((s) => `${key(s)} = '${s.paramDefault}'`);
        expect(badDefaults).toEqual([]);
        // The bans default is the one forwarder default today; pin that it was seen.
        expect(forwarding.some((s) => s.file === 'lib/db/bans.ts' && s.paramDefault === 'admin:user:ban')).toBe(true);
        // Stale entries: a forwarder that no longer exists is removed from the list.
        const seen = new Set(forwarding.map(key));
        const stale = Object.keys(FORWARDERS).filter((k) => !seen.has(k));
        expect(stale, 'FORWARDERS names a site that no longer exists').toEqual([]);
    });

    it('the scanner bites: a typo, an unnamed forwarder and a const-bound literal are all seen', () => {
        const fixture = [
            "const AUDIENCE = 'fin:aprove';",
            "sendPushToPermission('finance:approve', p, org);",
            "sendPushToPermission(AUDIENCE, p, org);",
            "notify({ organizationId, to: { permission: 'intel:veiw' }, kind: 'fyi' });",
            "usersHoldingPermission(org, someVariable);",
            "userHoldsPermission(org, id, 'request:accept');",
        ].join('\n');
        const got = scanSource(join(ROOT, 'lib/x.ts'), fixture);
        expect(got.map((s) => s.literal)).toEqual(['finance:approve', 'fin:aprove', 'intel:veiw', null, 'request:accept']);
        expect(got.filter((s) => s.literal !== null && !catalogue.has(s.literal)).map((s) => s.literal)).toEqual(['fin:aprove', 'intel:veiw']);
        expect(got.find((s) => s.literal === null)?.expr).toBe('someVariable');
    });
});
