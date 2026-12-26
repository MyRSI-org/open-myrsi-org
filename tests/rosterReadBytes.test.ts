import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// The roster's bytes from the database, before and after, on one 1,000-member page.
//
// The roster used to embed each member's role WITH its grants (USER_LIST_SELECT_QUERY: `role_permissions(permission:
// permissions(name))`), so every row carried its role's whole grant list (36 names for the seeded Member, 76 for a Dispatcher). The roster now
// selects ROSTER_SELECT (the same select less the grants) and reads the org's roles' grants once, under their own alias,
// carried by the combined org-lists read when the answer asks for it. The browser's answer is the same User for every row.
//
// Measured here on the fake PostgREST, each answer projected to its select (embeds included) as PostgREST answers it, its
// bytes the JSON the server would send: the whole 1,000-row page as the old select read it, against what readRosterWindow
// now receives (the page, and the grants read once). Seeded as the perf harness seeded its PGlite org (db-people
// bench.mjs): 8 roles with 12 to 260 grants, the Member role on most rows, 2 specialisations, 5 certificates, 4
// commendations, half with an open holding, a third with a callsign.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest, bytes: {} as Record<string, number>, statements: 0 }));

type Row = Record<string, unknown>;

/** The top-level tokens of a select. */
function tokens(cols: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of cols) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out.filter(Boolean);
}

/** A value as PostgREST answers it for this select: columns by name, each embed by its alias and projected to its own select. */
function project(v: unknown, cols: string): unknown {
    if (Array.isArray(v)) return v.map((x) => project(x, cols));
    if (!v || typeof v !== 'object') return v;
    const r = v as Row;
    const out: Row = {};
    for (const t of tokens(cols)) {
        const paren = t.indexOf('(');
        if (paren >= 0) {
            const head = t.slice(0, paren);
            const inner = t.slice(paren + 1, t.lastIndexOf(')'));
            const [aliasPart, tablePart] = head.includes(':') ? head.split(':') : [head, head];
            const alias = aliasPart.trim();
            const table = tablePart.split('!')[0].trim();
            const src = alias in r ? r[alias] : r[table];
            out[alias] = src === undefined ? null : project(src, inner);
            continue;
        }
        const [name, source] = t.includes(':') ? t.split(':').map((x) => x.trim()) : [t, t];
        if (source in r) out[name] = r[source];
    }
    return out;
}

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    const from = h.fake.supabase.from.bind(h.fake.supabase);
    const supabase = {
        ...h.fake.supabase,
        from: (table: string) => {
            const b = from(table) as Record<string, any>;
            let cols = '';
            const select = b.select;
            b.select = (c: string, opts?: unknown) => { cols = c; return select(c, opts); };
            const then = b.then;
            b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => then((res: { data?: unknown }) => {
                h.statements++;
                const data = res?.data === null || res?.data === undefined ? res?.data : project(res.data, cols);
                h.bytes[table] = (h.bytes[table] ?? 0) + (data === undefined ? 0 : JSON.stringify(data).length);
                return ok({ ...res, data });
            }, bad);
            return b;
        },
    };
    return { ...(await importOriginal<object>()), supabase };
});

const users = await import('../lib/db/users');
const { toUser } = await import('../lib/db/mappers');
const { readOrgLists, MAIN_LISTS } = await import('../lib/db/orgLists');
const { ROSTER_GRANTS_ALIAS } = await import('../lib/db/roleGrantsSelect');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { stripSensitiveUserFields } = await import('../lib/db/userFilters');
/** Every permission a strip re-add names (a viewer holding all of them, reading their own row: the widest the strip keeps). */
const ALL_STRIP_PERMS = ['admin:user:update', 'user:manage:personnel_notes', 'user:manage:conduct_record', 'admin:user:manage_clearance', 'admin:view:clients', 'hr:admin', 'request:dispatch'];

const MEMBERS = 1_000;
// The harness's grant counts, the Member's and the Dispatcher's the seeder's own (36 and 76 today); the Admin holds a
// 260-name catalogue.
const GRANTS = [12, MEMBER_DEFAULT_PERMS.length, DISPATCHER_DEFAULT_PERMS.length, 260, 90, 50, 40, 45];
const ROLE_NAMES = ['Client', 'Member', 'Dispatcher', 'Admin', 'Officer', 'Recruiter', 'Pilot', 'Medic'];
const perm = (i: number) => ({ permission: { name: `module${Math.floor(i / 10)}:perm_name_${i}` } });
const lorem = (n: number) => 'x'.repeat(n);

function seed(): void {
    h.fake.reset();
    h.fake.children = { organizations: 'organization_id' };
    const roles = ROLE_NAMES.map((name, i) => ({
        id: i + 1, organization_id: ORG, name, description: 'A role description that is moderately long', is_system: i < 4,
        role_permissions: Array.from({ length: GRANTS[i] }, (_, k) => perm(k + 1)),
    }));
    const unit = (g: number) => ({ id: g % 25, name: `Unit ${g % 25}`, parent_unit_id: null, sort_order: g % 25, leader_id: null, logo_url: `https://cdn.example.com/u/${g % 25}.png`, banner_url: `https://cdn.example.com/b/${g % 25}.png`, motto: 'Per aspera ad astra', description: lorem(400), has_radio_channel: true, linked_channel_id: null, is_restricted: false });
    const member = (g: number) => {
        const roleIdx = g % 50 === 0 ? 3 : g % 10 === 0 ? 2 : g % 7 === 0 ? 4 : 1;
        return {
            id: g, organization_id: ORG, created_at: '2026-01-01T00:00:00Z', discord_id: String(100000000000000000 + g), name: `Member ${g}`,
            avatar_url: `https://cdn.discordapp.com/avatars/${g}/abcdef0123456789.png`, rsi_handle: `handle_${g}`, reputation: g % 100,
            role_id: roleIdx + 1, rank_id: g % 20, unit_id: g % 25, clearance_level_id: g % 6, job_title: 'Pilot', is_duty: false,
            admin_notes: g % 5 === 0 ? lorem(300) : null, personnel_notes: g % 4 === 0 ? lorem(500) : null, voice_channel_name: null, deleted_at: null,
            rsi_handle_pending: null, rsi_verification_code: null, probation_start: null, probation_end: null, display_name: `Display ${g}`,
            timezone: 'Europe/London', date_format: 'DD/MM/YYYY', is_affiliate: false, is_vip: false, tenure_start_date: '2026-01-01T00:00:00Z',
            tokens_valid_from: '2026-01-01T00:00:00Z', departed_at: null, clearance_reviewed_at: '2026-11-01T00:00:00Z',
            role: roles[roleIdx],
            rank: { id: g % 20, name: `Rank ${g % 20}`, icon_url: `https://cdn.example.com/ranks/${g % 20}.png`, sort_order: g % 20 },
            unit: unit(g),
            holdings: g % 2 === 0 ? [{ id: g, started_at: '2026-01-01T00:00:00Z', ended_at: null, position: { id: g % 40, name: `Position ${g % 40}`, description: 'Position description', icon: 'fa-user', department: 'Ops' } }] : [],
            clearance_level: { id: g % 6, level: g % 6, name: `L${g % 6}`, description: 'Clearance description' },
            specializations: [0, 1].map((k) => ({ specialization: { id: (g + k) % 30, name: `Spec ${(g + k) % 30}`, description: 'A specialisation description of some length', icon: 'fa-star', image_url: `https://cdn.example.com/s/${(g + k) % 30}.png` } })),
            certifications: [0, 1, 2, 3, 4].map((k) => ({ certification: { id: (g * 7 + k) % 60 } })),
            commendations: [0, 1, 2, 3].map((k) => ({ commendation: { id: (g + k) % 40 } })),
            profile: g % 3 === 0 ? { callsign: `CS${g}` } : null,
        };
    };
    h.fake.tables = {
        roles,
        users: Array.from({ length: MEMBERS }, (_, i) => member(i + 1)),
        organizations: [{ id: ORG, pricing_tier: 'pro', subscription_status: 'active', features: {} }],
    };
    h.bytes = {};
    h.statements = 0;
}

beforeEach(seed);

/** The page as the list select (the old roster's) reads it: the same filters, order and limit. */
async function oldPage(): Promise<Row[]> {
    const { supabase } = await import('../lib/supabaseServer');
    const { data, error } = await (supabase as any).from('users').select(users.USER_LIST_SELECT_QUERY, { count: 'exact' })
        .is('deleted_at', null).eq('organization_id', ORG).is('holdings.ended_at', null).order('id', { ascending: true }).limit(1000);
    if (error) throw new Error('old page failed');
    return data as Row[];
}

const kb = (n: number) => Math.round(n / 1024);

describe('One 1,000-member roster page from the database, before and after', () => {
    it('reads well under 60% of the bytes with the grants read once, and maps every member to the same User', async () => {
        const before = await oldPage();
        const beforeBytes = h.bytes.users;
        const beforeStatements = h.statements;

        h.bytes = {};
        h.statements = 0;
        const after = await users.readRosterWindow(ORG);
        expect(after.failed).toBe(false);
        if (after.failed) return;
        const afterBytes = (h.bytes.users ?? 0) + (h.bytes.roles ?? 0);

        // The wire is unchanged; no viewer's strip sends either, self included (asserted here).
        const map = (rows: Row[]) => rows.map((r) => toUser(r as never));
        const oldMapped = map(before);
        for (const u of oldMapped.slice(0, 3)) {
            const sent = stripSensitiveUserFields(u!, { id: u!.id, role: 'Admin', permissions: ALL_STRIP_PERMS });
            expect(sent).not.toHaveProperty('tokensValidFrom');
            expect(sent).not.toHaveProperty('jobTitle');
        }
        expect(map(after.rows as Row[])).toEqual(oldMapped.map((u) => ({ ...u, tokensValidFrom: null, jobTitle: undefined })));
        expect(after.rows).toHaveLength(MEMBERS);

        // Before: the grants on every row. After: the page without them, and the 8 roles' grants once (a read of its own here,
        // as when the answer's combined read did not carry them).
        expect(beforeStatements).toBe(1);
        expect(h.statements).toBe(2);
        expect(afterBytes / beforeBytes).toBeLessThan(0.6);
        // The figures this test measured, kept in its own words (KB of JSON the database sends). After was 2715 before the widest select
        // stopped reading `deleted_at` and `tokens_valid_from`; a viewer's own select reads less again (tests/egressRoster.test.ts).
        // After 2004, was 2655, and before (the list select today) 4375, was 5026, on 56f7ccb: each member's unit is its id and name
        // (lib/db/users.ts MEMBER_UNIT_EMBED), in the same statements. 16.0.7: after 1984, was 2004 (no job title).
        expect({ beforeKB: kb(beforeBytes), afterKB: kb(afterBytes), grantsKB: kb(h.bytes.roles ?? 0) }).toMatchInlineSnapshot(`
          {
            "afterKB": 1984,
            "beforeKB": 4411,
            "grantsKB": 28,
          }
        `);
    });

    it('carried by the combined org-lists read, the grants cost no statement of their own', async () => {
        const lists = readOrgLists(ORG, MAIN_LISTS, { rosterGrants: true });
        const carried = (await lists)?.rosterRoleGrants;
        expect(Array.isArray(carried)).toBe(true);
        const listsStatements = h.statements;
        h.statements = 0;
        h.bytes = {};
        const after = await users.readRosterWindow(ORG, { grants: lists.then((l) => l?.rosterRoleGrants) });
        expect(after.failed).toBe(false);
        // One statement for the whole page: the grants rode the lists read (one statement whether or not it carries them).
        expect(listsStatements).toBe(1);
        expect(h.statements).toBe(1);
        expect(h.bytes.roles ?? 0).toBe(0);
        // The alias carries grants alone, never the role list's columns.
        for (const r of carried as Row[]) expect(Object.keys(r).sort()).toEqual(['grants', 'id']);
        expect(ROSTER_GRANTS_ALIAS).toBe('rosterRoleGrants');
    });
});
