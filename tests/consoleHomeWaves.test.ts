// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The console home in round trips. `console_home` (lib/db/console.ts getConsoleHome) awaited every part in turn: the capacity
// block, five needs-a-human checks one by one, six area cards one by one, then the set-up list; under it the grant matrix
// (lib/db/rolesEditor.ts loadGrantMatrix) read its catalogue, roles, grants, members, Client count and ban chunks one after
// another, and the members, the holdings, the units, the positions and the kept answers were each a head count and then their
// pages. Now every part starts at once, each reading what does not wait on another read together, and the lists whose count
// can ride the first page do (readExactlyAfter).
//
// Measured on getConsoleHome over tests/helpers/fakePostgrest.ts (select projected) a wave at a time
// (tests/helpers/statementWaves.ts): 1,000 members on 9 roles, 25 units, 40 positions, 500 open holdings, 3 bans, 2 appeals,
// the viewer opening every console page. Under it (warm), the grant matrix 12 statements in 12 waves -> 12 in 4, the live
// members 4 in 4 -> 1 in 1, the open holdings 2 in 2 -> 1 in 1.
//   warm (system roles, features and enforcement cached): 67 statements in 42 waves -> 57 in 7
//   cold (nothing cached):                                74 statements in 45 waves -> 64 in 8
// (Ten statements fewer: the members, holdings, units, positions and kept answers each one statement where they were a count
// and pages, and the set-up list shares the home's settings and Client count.)
// What the member sees is unchanged: the answer is deep-equal to the one the sequential code gave (recorded from it, below,
// as tests/fixtures/consoleHomeSequential.json at 7c7cca2: `CONSOLE_HOME_RECORD=<path>` writes it), for two viewers, and with every table
// it reads failing in turn (each part's could-not-tell exactly as before).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const VIEWER = 7;
const RECORD = process.env.CONSOLE_HOME_RECORD;

type Row = Record<string, unknown>;
type Fake = { supabase: { from(t: string): unknown }; tables: Record<string, Row[]>; children: Record<string, string>; project: boolean; reset(): void };
const h = vi.hoisted(() => ({ fake: null as unknown as Fake, failing: null as string | null }));

vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const { heldFrom } = await import('./helpers/statementWaves');
    h.fake = makeFakePostgrest() as unknown as Fake;
    // A table named by `h.failing` answers every read with an error (as a table the database cannot read would).
    const from = (table: string) => {
        const b = h.fake.supabase.from(table) as Record<string, unknown>;
        const then = b.then as (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => unknown;
        b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => (h.failing === table
            ? Promise.resolve({ data: null, error: { code: 'XX000', message: 'fake failure' }, count: null }).then(ok, bad)
            : then.call(b, ok, bad));
        return b;
    };
    return { ...(await importOriginal<object>()), supabase: { from: heldFrom(from), rpc: async () => ({ data: null, error: null }) } };
});

const { cache } = await import('../lib/cache');
const { inWaves } = await import('./helpers/statementWaves');
const { getConsoleHome } = await import('../lib/db/console');
const { loadGrantMatrix } = await import('../lib/db/rolesEditor');
const { readLiveMembers } = await import('../lib/db/structureMeets');
const { readOpenHoldings } = await import('../lib/db/positionHoldings');
const { CONSOLE_PAGES } = await import('../lib/adminConsole/pages');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');

const MEMBERS = 1000;
const ROLE_NAMES = ['Client', 'Member', 'Dispatcher', 'Admin', 'Officer', 'Recruiter', 'Pilot', 'Medic', 'Quartermaster'];
/** A permission in the catalogue that no set grants (a needs-a-human row), and the one member on the Quartermaster set. */
const UNHELD = 'admin:config:unheld_example';
const SOLE = 777;
const CONSOLE_PERMS = [...new Set(CONSOLE_PAGES.flatMap((p) => p.anyOf))];

function seed(): void {
    h.fake.reset();
    h.fake.project = true;
    h.fake.children = { organizations: 'organization_id' };
    const adminPerms = [...new Set([...CONSOLE_PERMS, 'intel:manage', 'admin:access', ...DISPATCHER_DEFAULT_PERMS])];
    const fill = (base: string[], n: number) => [...base, ...Array.from({ length: Math.max(0, n - base.length) }, (_, k) => `module${k % 20}:perm_name_${k}`)];
    const grantNames = [fill([], 12), [...MEMBER_DEFAULT_PERMS], [...DISPATCHER_DEFAULT_PERMS], fill(adminPerms, 260), fill([...MEMBER_DEFAULT_PERMS], 90), fill([...MEMBER_DEFAULT_PERMS], 50), fill([...MEMBER_DEFAULT_PERMS], 40), fill([...MEMBER_DEFAULT_PERMS], 45), [...MEMBER_DEFAULT_PERMS, 'module3:perm_name_3003']];
    const catalogue = [...new Set([...grantNames.flat(), UNHELD])];
    const permId = new Map(catalogue.map((n, i) => [n, i + 1]));
    const roles = ROLE_NAMES.map((name, i) => ({
        id: i + 1, organization_id: ORG, name, description: `The ${name} set`, is_system: i < 4, color: '#334455', sort_order: i,
        role_permissions: grantNames[i].map((n) => ({ permission: { name: n } })),
    }));
    const roleOf = (g: number) => (g === VIEWER ? 3 : g === SOLE ? 8 : g % 50 === 0 ? 3 : g % 10 === 0 ? 2 : g % 13 === 0 ? 0 : g % 7 === 0 ? 4 : 1);
    const users = Array.from({ length: MEMBERS }, (_, i) => {
        const g = i + 1;
        return {
            id: g, organization_id: ORG, created_at: '2026-01-01T00:00:00Z', name: `Member ${g}`, display_name: g % 3 === 0 ? `Display ${g}` : null,
            role_id: roleOf(g) + 1, rank_id: g % 20, unit_id: g % 9 === 0 ? null : g % 22, clearance_level_id: g % 6,
            clearance_reviewed_at: '2026-11-01T00:00:00Z', tenure_start_date: '2026-01-01T00:00:00Z', deleted_at: g === 999 ? '2026-06-01T00:00:00Z' : null, departed_at: null,
        };
    });
    h.fake.tables = {
        roles,
        users,
        permissions: catalogue.map((name, i) => ({ id: i + 1, name, description: `What ${name} lets a member do`, category: name.split(':')[0] })),
        role_permissions: roles.flatMap((r) => grantNames[r.id - 1].map((n) => ({ role_id: r.id, permission_id: permId.get(n) }))),
        units: Array.from({ length: 25 }, (_, i) => ({ id: i, organization_id: ORG, name: `Unit ${i}` })),
        personnel_positions: Array.from({ length: 40 }, (_, i) => ({ id: i, organization_id: ORG, name: `Position ${i}`, unit_id: i % 25, advertise: i % 4 === 0 ? 'none' : 'org' })),
        user_hr_position_history: users.filter((u) => u.id % 2 === 0).map((u) => ({ id: u.id, organization_id: ORG, user_id: u.id, position_id: u.id % 37, ended_at: null })),
        organizations: [{ id: ORG, slug: 'org', owner_id: 'owner-auth', suspended_at: null, over_cap_grace_until: null, member_count: MEMBERS, pricing_tier: 'pro', last_exported_at: null, features: { operations: { enabled: true }, hr: { enabled: true }, wiki: { enabled: true }, fleet: { enabled: true }, intel: { enabled: true } } }],
        pricing_tiers: [{ tier_name: 'pro', max_members: 2000, is_active: true }],
        settings: [
            { organization_id: ORG, key: 'brandingConfig', value: { name: 'Org', dutyMode: 'availability', termsOfService: '' } },
            { organization_id: ORG, key: 'discordConfig', value: { botToken: 'enc:x', guildId: '9' } },
            { organization_id: ORG, key: 'publicPageConfig', value: { enabled: true } },
        ],
        organization_bans: [
            { id: 1, organization_id: ORG, user_id: 21, banned_by: VIEWER, lifted_at: null, expires_at: null },
            { id: 2, organization_id: ORG, user_id: 333, banned_by: 50, lifted_at: null, expires_at: null },
            { id: 3, organization_id: ORG, user_id: 640, banned_by: 50, lifted_at: '2026-02-01T00:00:00Z', expires_at: null },
        ],
        organization_ban_appeals: [
            { id: 'a1', organization_id: ORG, ban_id: 1, status: 'pending', created_at: '2026-09-29T00:00:00Z', case_id: null, ban: { banned_by: VIEWER }, closed_case: null },
            { id: 'a2', organization_id: ORG, ban_id: 2, status: 'pending', created_at: '2026-10-01T00:00:00Z', case_id: null, ban: { banned_by: 50 }, closed_case: null },
        ],
        org_setup_answers: [{ organization_id: ORG, release: '16.0', decision_key: 'duty.shifts', answered_by: VIEWER, answered_at: '2026-10-02T00:00:00Z' }],
        trusted_intel_feeds: [{ id: 1, organization_id: ORG, api_key: 'enc:k' }, { id: 2, organization_id: ORG, api_key: '' }],
        duty_shifts: [],
    };
}

const VIEWERS: Record<string, { id: number; roleId: number; permissions: string[] }> = {
    everything: { id: VIEWER, roleId: 4, permissions: [...CONSOLE_PERMS, 'intel:manage', 'admin:access'] },
    people: { id: VIEWER, roleId: 4, permissions: ['admin:access', 'admin:view:roster', 'admin:user:ban', 'admin:config:roles'] },
};

/** The answer as the browser receives it (JSON), so a key's order and an undefined field count as they do on the wire. */
const wire = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

async function home(viewer: keyof typeof VIEWERS, opts: { cold: boolean }) {
    if (opts.cold) cache.clear();
    const { answer, waves } = await inWaves(() => getConsoleHome(ORG, VIEWERS[viewer], Date.UTC(2026, 11, 1)));
    return { answer: wire(answer), waves, statements: waves.flat().length };
}

/** Every table the full home reads, each failing in turn. */
const FAILING_TABLES = ['users', 'roles', 'permissions', 'role_permissions', 'organization_bans', 'organization_ban_appeals', 'organizations', 'pricing_tiers', 'settings',
    'org_setup_answers', 'units', 'personnel_positions', 'user_hr_position_history', 'trusted_intel_feeds', 'office_grant_policy', 'platform_announcements', 'platform_settings'];

type Measured = { statements: number; waves: number };
type Recorded = { before: Record<string, Measured>; answers: Record<string, unknown> };
const recorded = (): Recorded => (RECORD
    ? { before: {}, answers: {} }
    : JSON.parse(readFileSync(new URL('./fixtures/consoleHomeSequential.json', import.meta.url), 'utf8')));
const sequential = recorded();

beforeEach(() => { cache.clear(); h.failing = null; seed(); });

describe('console_home: every part starts at once', () => {
    it('reads warm in 7 round trips and cold in 8, where it took 42 and 45', async () => {
        const cold = await home('everything', { cold: true });
        const warm = await home('everything', { cold: false });
        const now = { warm: { statements: warm.statements, waves: warm.waves.length }, cold: { statements: cold.statements, waves: cold.waves.length } };
        if (RECORD) { Object.assign(sequential.before, now); return; }
        expect({ warm: sequential.before.warm, cold: sequential.before.cold }).toEqual({ warm: { statements: 67, waves: 42 }, cold: { statements: 74, waves: 45 } });
        expect(now).toEqual({ warm: { statements: 57, waves: 7 }, cold: { statements: 64, waves: 8 } });
        // The grant matrix's ban checks go out four chunks at a time (1,000 members: five chunks in two round trips).
        const banWaves = warm.waves.map((w) => w.filter((t) => t === 'organization_bans').length).filter((n) => n > 0);
        if (!RECORD) expect(banWaves).toEqual([4, 1]);
        expect(warm.answer).toEqual(cold.answer);
    }, timeBudget(60_000));

    it.each(Object.keys(VIEWERS))('the answer for %s is the one the sequential reads gave', async (viewer) => {
        const { answer } = await home(viewer as keyof typeof VIEWERS, { cold: true });
        if (RECORD) { sequential.answers[`viewer:${viewer}`] = answer; return; }
        expect(answer).toEqual(sequential.answers[`viewer:${viewer}`]);
    }, timeBudget(60_000));

    it.each(FAILING_TABLES)('with every read of %s failing, each part says what it said before', async (table) => {
        h.failing = table;
        const { answer } = await home('everything', { cold: true });
        if (RECORD) { sequential.answers[`failing:${table}`] = answer; return; }
        expect(answer).toEqual(sequential.answers[`failing:${table}`]);
    }, timeBudget(60_000));

});

/** A read's answer in plain JSON (its Maps and Sets as sorted entries), or what it threw. */
async function settledPlain(read: () => Promise<unknown>): Promise<unknown> {
    const plain = (v: unknown): unknown => (v instanceof Map ? [...v.entries()].map(([k, x]) => [k, plain(x)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        : v instanceof Set ? [...v].sort() : Array.isArray(v) ? v.map(plain)
            : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v);
    try {
        return plain(await read());
    } catch (err) {
        return { threw: (err as Error).name, words: (err as Error).message };
    }
}

describe('the reads under it', () => {
    // Warm (the system roles cached, as on every console page after the first): the matrix reads its system roles, catalogue
    // and roles together, the grants on the roles and the members and Client count on the Client role, then the ban chunks
    // four at a time; the members and the holdings are each one statement (readExactlyAfter: the count rides the page).
    const READS = {
        matrix: () => loadGrantMatrix(ORG),
        members: () => readLiveMembers(ORG),
        holdings: () => readOpenHoldings(ORG),
    } as const;
    const AFTER: Record<keyof typeof READS, Measured> = {
        matrix: { statements: 12, waves: 4 },
        members: { statements: 1, waves: 1 },
        holdings: { statements: 1, waves: 1 },
    };

    it.each(Object.keys(READS) as Array<keyof typeof READS>)('%s: fewer round trips, the same answer', async (name) => {
        await READS[name]();
        const { answer: plain, waves } = await inWaves(() => settledPlain(READS[name]));
        // A whole roster is too long to keep: its digest, and how long it was.
        const json = JSON.stringify(plain);
        const answer = { sha256: createHash('sha256').update(json).digest('hex'), bytes: json.length };
        const now = { statements: waves.flat().length, waves: waves.length };
        if (RECORD) { sequential.before[name] = now; sequential.answers[`read:${name}`] = answer; return; }
        expect(answer).toEqual(sequential.answers[`read:${name}`]);
        expect(now).toEqual(AFTER[name]);
        expect(now.waves).toBeLessThan(sequential.before[name].waves);
    }, timeBudget(60_000));

    it.each(['roles', 'permissions', 'role_permissions', 'users', 'organization_bans'])('the matrix with every read of %s failing throws what it threw', async (table) => {
        await loadGrantMatrix(ORG);
        h.failing = table;
        const answer = await settledPlain(() => loadGrantMatrix(ORG));
        if (RECORD) { sequential.answers[`matrix-failing:${table}`] = answer; return; }
        expect(answer).toEqual(sequential.answers[`matrix-failing:${table}`]);
        expect(answer).toEqual({ threw: 'RolesMatrixUnavailable', words: 'Could not check who holds these permissions.' });
    }, timeBudget(60_000));

    it('a failed read is never drawn as a figure', async () => {
        h.failing = 'users';
        const { answer } = await home('everything', { cold: true }) as { answer: { counts?: { state: string }; areas: Record<string, { state: string }>; needsHuman: { unavailable: string[] } } };
        expect(answer.counts?.state).toBe('unavailable');
        expect(answer.areas.people.state).toBe('unavailable');
        expect(answer.areas.structure.state).toBe('unavailable');
        expect(answer.needsHuman.unavailable).toEqual(expect.arrayContaining(['zero_holder_permissions', 'terms_unpublished']));
        // One case to a line: a diff names the case that moved.
        if (RECORD) {
            const cases = Object.entries(sequential.answers).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
            writeFileSync(RECORD, `{\n "before": ${JSON.stringify(sequential.before)},\n "answers": {\n${cases.join(',\n')}\n }\n}\n`);
        }
    }, timeBudget(60_000));
});
