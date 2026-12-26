// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import type { FakePostgrest } from './helpers/fakePostgrest';
import { trippedReads } from './helpers/sessionTripwire';

// =============================================================================
// The request's member read (sessionMember), the live relay's re-judging (getMembersForLiveRecheck) and the voice re-check
// (getLiveMemberStrict) read the member LEAN (lib/sessionUser.ts): the detail select less the record's own embeds. This file is
// the tripwire the sign-off asked for, DERIVED rather than hand-listed.
//   1. the selects: every item the lean select keeps is the detail select's item word for word, and what it drops is derived
//      from the two strings, never listed here;
//   2. the projection: each dropped item, taken off a full row, changes exactly SESSION_READ_OMITS of the mapped member and no
//      other field, and the lean member equals the full member on every other field, value for value, through each lean
//      reader (the session read, re-judging with its roles read beside, the voice re-check) on a fake PostgREST that answers
//      only the columns a select names;
//   3. the gates: a member that records every field read is driven through admission (tenant isolation, the office grants with
//      grants ON and a seat, the bans, the enforcement), the staff and request-board verdicts and the session's revocation;
//      every field of the member they read is one the lean member carries, and none of SESSION_READ_OMITS is read (a read of
//      one throws: tests/helpers/sessionTripwire.ts, armed in every suite by tests/setup.ts);
//   4. what it saves: bytes and statements, before and after, on the fake PostgREST.
// The boot and the sign-in still read the full record (an explicit 'full'): tests/bootReadsOnce.test.ts and the sign-in suites.
//
// Mutation-proved: a dropped item a gate reads (the markers or the role) taken off the lean select (2 goes red: the field
// differs); an item added to SESSION_READ_OMITS (2: it is no dropped item's field); a gate made to read `certifications` (3).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const { makeFakePostgrest: make } = await import('./helpers/fakePostgrest');
    h.fake = make();
    return {
        ...actual,
        supabase: { from: (t: string) => h.fake.supabase.from(t) },
        getSystemRoles: async () => ({ client: { id: 9, name: 'Client' } }),
    };
});

const users = await import('../lib/db/users');
const { USER_SELECT_QUERY, USER_SESSION_SELECT_QUERY, USER_LIVE_RECHECK_QUERY, LIVE_RECHECK_DROPPED_COLS, ROLE_GRANTS_SELECT, getUserById, getMembersForLiveRecheck, getLiveMemberStrict, LIVE_RECHECK_MEMBER_CHUNK, LIVE_RECHECK_ROLES_APART_AT } = users;
const { toUser } = await import('../lib/db/mappers');
const { SESSION_READ_OMITS, LIVE_RECHECK_OMITS } = await import('../lib/sessionUser');
const officeGrants = await import('../lib/db/officeGrants');
const { admitResolvedMember, staffVerdict, requestBoardVerdict, sessionRevocation } = await import('../lib/live/admit');

// ── The selects, parsed ─────────────────────────────────────────────────────────────────────────────────────────────

/** A select's top-level items, each by the name PostgREST answers it under (an embed's alias, a column's name). */
function itemsOf(select: string): Map<string, string> {
    const out = new Map<string, string>();
    let depth = 0;
    let cur = '';
    const push = () => {
        const t = cur.replace(/\s+/g, ' ').trim();
        cur = '';
        if (!t) return;
        const head = t.includes('(') ? t.slice(0, t.indexOf('(')) : t;
        const name = (head.includes(':') ? head.split(':')[0] : head.split('!')[0]).trim();
        out.set(name, t);
    };
    for (const ch of select) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { push(); continue; }
        cur += ch;
    }
    push();
    return out;
}

const FULL = itemsOf(USER_SELECT_QUERY);
const LEAN = itemsOf(USER_SESSION_SELECT_QUERY);
const RECHECK = itemsOf(USER_LIVE_RECHECK_QUERY);
const DROPPED = [...FULL.keys()].filter((n) => !LEAN.has(n));

// ── A veteran member, every item of the detail select carrying something ──────────────────────────────────────────

const awarder = { id: 7, name: 'Awarder', display_name: null, avatar_url: 'https://cdn.discordapp.com/avatars/7/a.png', deleted_at: null };
const grants = Array.from({ length: 90 }, (_, i) => `perm:${i}`).concat(['hr:view', 'operations:view', 'request:triage']);
const roleRow = (id: number, org = ORG) => ({ id, organization_id: org, name: `Role ${id}`, description: 'd'.repeat(60), role_permissions: grants.map((name) => ({ permission: { name } })) });

function fullRow(id: number, roleId = 2): Record<string, unknown> {
    return {
        id, organization_id: ORG, created_at: '2025-01-01T00:00:00.000Z', discord_id: `30000000000000${String(id).padStart(4, '0')}`,
        name: `Member ${id}`, avatar_url: `https://cdn.discordapp.com/avatars/${id}/abc.png`, rsi_handle: `handle${id}`, reputation: 10,
        role_id: roleId, rank_id: 3, unit_id: 4, clearance_level_id: 5, job_title: 'Pilot', is_duty: false, admin_notes: 'a'.repeat(300),
        personnel_notes: 'p'.repeat(300), voice_channel_name: null, deleted_at: null, rsi_handle_pending: null, rsi_verification_code: null,
        probation_start: null, probation_end: null, display_name: null, timezone: 'UTC', date_format: null, is_affiliate: false, is_vip: false,
        tenure_start_date: null, tokens_valid_from: '2026-11-01T00:00:00.000Z', departed_at: null, clearance_reviewed_at: null,
        home_layout: { v: 1, widgets: [{ key: 'duty', size: 'M' }] },
        role: roleRow(roleId),
        rank: { id: 3, name: 'Rank 3', icon_url: 'https://x/3.png', sort_order: 3 },
        unit: { id: 4, name: 'Unit 4', parent_unit_id: null, sort_order: 4, leader_id: null, logo_url: null, banner_url: null, motto: 'm'.repeat(40), description: 'd'.repeat(200), has_radio_channel: true, linked_channel_id: null, is_restricted: false },
        holdings: [{ id: 11, started_at: '2025-02-01T00:00:00.000Z', ended_at: null, position: { id: 6, name: 'Position 6', description: 'd'.repeat(100), icon: 'fa-x', department: 'Ops' } }],
        clearance_level: { id: 5, level: 2, name: 'L2', description: 'd'.repeat(80) },
        limiting_markers: [{ marker: { id: 8, name: 'M8', code: 'C8', description: 'd'.repeat(80), sync_restricted: false } }],
        specializations: Array.from({ length: 4 }, (_, i) => ({ specialization: { id: 20 + i, name: `S${i}`, description: 'd'.repeat(120), icon: 'fa-x', image_url: 'https://x/s.png' } })),
        certifications: Array.from({ length: 8 }, (_, i) => ({ awarded_at: '2025-03-01T00:00:00.000Z', reviewed_at: null, awardedBy: awarder, certification: { id: 30 + i, name: `C${i}`, description: 'd'.repeat(160), icon: 'fa-x', image_url: 'https://x/c.png', refresh_months: null, refresh_set_at: null } })),
        commendations: Array.from({ length: 12 }, (_, i) => ({ id: 100 + i, awarded_at: '2025-04-01T00:00:00.000Z', reason: 'r'.repeat(120), awardedBy: awarder, commendation: { id: 40 + i, name: `K${i}`, description: 'd'.repeat(160), icon: 'fa-x', image_url: 'https://x/k.png' } })),
        conductRecord: Array.from({ length: 6 }, (_, i) => ({ id: 200 + i, type: 'note', reason: 'c'.repeat(200), created_at: '2025-05-01T00:00:00.000Z', withdrawn_at: null, enteredBy: awarder })),
        profile: { callsign: `CS${id}` },
    };
}

const pick = (row: Record<string, unknown>, names: Iterable<string>) => Object.fromEntries([...names].map((n) => [n, row[n]]));
const without = (row: Record<string, unknown>, name: string) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== name));
const mapped = (row: Record<string, unknown>) => toUser(row as never) as unknown as Record<string, unknown>;
const bytesOf = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

beforeEach(() => {
    h.fake.reset();
    h.fake.project = true;
    trippedReads.length = 0;
});

describe('1. the selects: what the lean read keeps is the detail select word for word; what it drops is derived', () => {
    it('every lean item is the detail item of the same name, unchanged', () => {
        for (const [name, text] of LEAN) expect([name, FULL.get(name)]).toEqual([name, text]);
    });

    it('it drops something, and keeps the role, the markers, the clearance, the unit, the holdings and the rank', () => {
        expect(DROPPED.length).toBeGreaterThan(0);
        for (const kept of ['role', 'limiting_markers', 'clearance_level', 'unit', 'holdings', 'rank', 'role_id', 'tokens_valid_from', 'discord_id']) {
            expect(LEAN.has(kept)).toBe(true);
        }
    });

    it("re-judging's select is the lean select less the role, and its roles read is the role embed's inside, word for word", () => {
        expect([...RECHECK.keys()].sort()).toEqual([...LEAN.keys()].filter((n) => n !== 'role' && !(LIVE_RECHECK_DROPPED_COLS as readonly string[]).includes(n)).sort());
        for (const [name, text] of RECHECK) expect(text).toBe(LEAN.get(name));
        const role = FULL.get('role')!;
        expect(ROLE_GRANTS_SELECT.replace(/\s+/g, ' ')).toBe(role.slice(role.indexOf('(') + 1, -1));
    });
});

describe('2. the projection: the dropped items feed SESSION_READ_OMITS and nothing else', () => {
    const FULL_ROW = fullRow(5);
    const fullUser = mapped(FULL_ROW);

    it('the fixture carries exactly the detail select\'s items (it cannot drift from the select)', () => {
        expect(Object.keys(FULL_ROW).sort()).toEqual([...FULL.keys()].sort());
    });

    it('each dropped item changes only SESSION_READ_OMITS fields, and together they change every one of them', () => {
        const changed = new Set<string>();
        for (const d of DROPPED) {
            const less = mapped(without(FULL_ROW, d));
            const moved = Object.keys({ ...fullUser, ...less }).filter((k) => !isDeepStrictEqual(less[k], fullUser[k]));
            expect(moved.length, `dropping ${d} changes nothing: it should not be dropped, or the fixture carries nothing in it`).toBeGreaterThan(0);
            for (const k of moved) changed.add(k);
        }
        expect([...changed].sort()).toEqual([...SESSION_READ_OMITS].sort());
    });

    async function expectLean(lean: Record<string, unknown> | null | undefined, omits: readonly string[] = SESSION_READ_OMITS) {
        expect(lean).toBeTruthy();
        const keys = Object.keys(lean!);
        for (const k of Object.keys(fullUser)) {
            if (omits.includes(k)) {
                expect(keys, `${k} is left out, never an empty list`).not.toContain(k);
            } else {
                expect([k, lean![k]]).toEqual([k, fullUser[k]]);
            }
        }
    }

    it('the session read (getUserById, projection session) equals the full member on every other field', async () => {
        h.fake.tables.users = [FULL_ROW];
        await expectLean(await getUserById(5, ORG, false, undefined, 'session') as never);
        expect(h.fake.calls).toHaveLength(1);
    });

    it('the full read is unchanged (the boot and the sign-in): every field, the omitted ones included', async () => {
        h.fake.tables.users = [FULL_ROW];
        expect(await getUserById(5, ORG, false)).toEqual(fullUser);
    });

    it("the voice re-check's strict read equals the session read", async () => {
        h.fake.tables.users = [FULL_ROW];
        await expectLean(await getLiveMemberStrict(5, ORG) as never);
    });

    // Re-judging leaves out LIVE_RECHECK_OMITS as well (tests/liveRecheckLean.test.ts proves what feeds them).
    it("re-judging's members equal the session read, less LIVE_RECHECK_OMITS: a few in one read, a chunk with their roles read beside", async () => {
        h.fake.tables.users = [FULL_ROW];
        h.fake.tables.roles = [roleRow(2), roleRow(3)];
        await expectLean((await getMembersForLiveRecheck(ORG, [5])).get(5) as never, LIVE_RECHECK_OMITS);
        expect(h.fake.calls.map((c) => c.table)).toEqual(['users']);

        h.fake.calls = [];
        const ids = Array.from({ length: LIVE_RECHECK_ROLES_APART_AT }, (_, i) => 5 + i);
        h.fake.tables.users = ids.map((id) => ({ ...FULL_ROW, id }));
        const out = await getMembersForLiveRecheck(ORG, ids);
        await expectLean({ ...out.get(5)! } as never, LIVE_RECHECK_OMITS);
        expect(out.size).toBe(ids.length);
        expect(h.fake.calls.map((c) => c.table)).toEqual(['users', 'roles']);
    });
});

describe('the doors: every door reads the session lean, the boot alone reads the full record, by an explicit call', () => {
    it('sessionMember reads lean; sessionMember(token, \'full\') reads the whole record (both bound to the row signed for)', async () => {
        const { signToken } = await import('../lib/auth');
        const { sessionMember } = await import('../lib/live/admit');
        h.fake.tables.users = [fullRow(5)];
        const token = signToken({ userId: 5, memberCreatedAt: '2025-01-01T00:00:00.000Z' });
        const lean = await sessionMember(token);
        const full = await sessionMember(token, 'full');
        expect(lean.kind).toBe('member');
        expect(full.kind).toBe('member');
        const leanUser = (lean as { user: object }).user;
        const fullUser = (full as unknown as { user: Record<string, unknown> }).user;
        for (const k of SESSION_READ_OMITS) expect(Object.keys(leanUser)).not.toContain(k);
        expect(fullUser.certifications).toHaveLength(8);
        expect(fullUser.conductRecord).toHaveLength(6);
        expect(fullUser.homeLayout).toEqual(mapped(fullRow(5)).homeLayout);
        expect(fullUser.homeLayout).toBeTruthy();
        expect(bytesOf(h.fake.calls[0].rows)).toBeLessThan(bytesOf(h.fake.calls[1].rows) / 2);
    });

    it('the one full session read is the boot\'s (api/query.ts handleInitialState); every other door takes the lean default', async () => {
        const { readFileSync } = await import('node:fs');
        /** Each call's arguments, to its closing parenthesis. */
        const argsOf = (src: string): string[] => [...src.matchAll(/(?<!function )\bsessionMember\(/g)].map((m) => {
            let depth = 1;
            let i = m.index! + m[0].length;
            const from = i;
            for (; i < src.length && depth > 0; i++) depth += src[i] === '(' ? 1 : src[i] === ')' ? -1 : 0;
            return src.slice(from, i - 1);
        });
        const calls = ['api/query.ts', 'api/importBody.ts', 'api/tenantAuth.ts', 'api/services.ts', 'api/live.ts', 'lib/live/admit.ts']
            .flatMap((f) => argsOf(readFileSync(f, 'utf8')).map((a) => `${f}: ${a}`));
        expect(calls.filter((c) => c.includes("'full'"))).toEqual(["api/query.ts: readRequestToken(req), 'full'"]);
        const boot = readFileSync('api/query.ts', 'utf8');
        const at = boot.indexOf("sessionMember(readRequestToken(req), 'full')");
        expect(boot.lastIndexOf('async function handleInitialState', at)).toBeGreaterThan(boot.lastIndexOf('\nasync function ', at) - 1);
    });
});

describe('the handlers: no server code reads a dropped field off a member it was handed (a source scan)', () => {
    // The runtime tripwire catches what a suite runs; this catches what no suite runs. The session member reaches every gate and
    // handler under these names (payload.user, the subset reader's currentUser, the admitted user, a viewer or an actor built
    // from it), so a read of a SESSION_READ_OMITS field through one of them is red here unless the file is one that is handed
    // only the full record: the strip and the self projection (lib/db/userFilters.ts, the roster and the boot's own record) and
    // the member record (lib/db/memberRecord.ts, getUserForRecord's full read).
    const FULL_RECORD_ONLY = new Set(['lib/db/userFilters.ts', 'lib/db/memberRecord.ts']);
    const HOLDERS = '(?:user|currentUser|fullUser|sessionUser|authedUser|actor|viewer|caller|member|me|u|requester|session\\.user|admitted\\.user|payload\\.user)';

    it('none outside the full-record files', async () => {
        const { readFileSync, readdirSync, statSync } = await import('node:fs');
        const files: string[] = ['server.ts'];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const path = `${dir}/${name}`; // forward slashes on Windows too: the names below are written so
                if (statSync(path).isDirectory()) walk(path);
                else if (/\.ts$/.test(name) && !/\.d\.ts$/.test(name)) files.push(path);
            }
        };
        walk('api');
        walk('lib');
        const field = `(?:${SESSION_READ_OMITS.join('|')})`;
        const read = new RegExp(`\\b${HOLDERS}\\s*\\??\\.\\s*${field}\\b|\\b${HOLDERS}\\s*\\[\\s*['"\`]${field}['"\`]\\s*\\]`, 'g');
        const found: string[] = [];
        for (const f of files) {
            if (FULL_RECORD_ONLY.has(f)) continue;
            const lines = readFileSync(f, 'utf8').split(/\r?\n/);
            lines.forEach((line, i) => {
                const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '');
                if (read.test(code)) found.push(`${f}:${i + 1}`);
                read.lastIndex = 0;
            });
        }
        expect(files.length).toBeGreaterThan(100);
        expect(found).toEqual([]);
    });

    it('the scan sees a read when one is there', () => {
        const field = `(?:${SESSION_READ_OMITS.join('|')})`;
        const read = new RegExp(`\\b${HOLDERS}\\s*\\??\\.\\s*${field}\\b|\\b${HOLDERS}\\s*\\[\\s*['"\`]${field}['"\`]\\s*\\]`);
        for (const code of ['payload.user.certifications.length', 'currentUser?.conductRecord', "user['homeLayout']", 'viewer.specializations', 'u.commendations']) {
            expect(read.test(code), code).toBe(true);
        }
        expect(read.test('ORG_LISTS.certifications')).toBe(false);
    });
});

describe('3. the gates read only what the lean member carries', () => {
    /** The lean member behind a proxy that records every string field read. */
    async function recorded() {
        h.fake.tables.users = [fullRow(5)];
        const lean = await getUserById(5, ORG, false, undefined, 'session');
        const reads = new Set<string>();
        const watch = <T extends object>(u: T): T => new Proxy(u, {
            get(target, key, receiver) {
                if (typeof key === 'string') reads.add(key);
                return Reflect.get(target, key, receiver);
            },
        });
        return { lean: watch(lean as object) as never, reads, watch };
    }

    it('admission with office grants ON and a live seat, the verdicts and the revocation: every field read is carried', async () => {
        const { lean, reads, watch } = await recorded();
        // Grants on, released, Government on, one live seat that grants operations:manage.
        h.fake.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['operations:manage'], updated_at: null }];
        h.fake.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } }];
        h.fake.tables.government_position_holders = [{ id: 1, user_id: 5, organization_id: ORG, position_id: 1, ended_at: null, term_ends_at: null, position: { organization_id: ORG, archived_at: null, permissions_granted: ['operations:manage'] } }];
        const loader = {
            resolveActingUser: async (u: never) => watch(await officeGrants.resolveActingUser(u) as object) as never,
            findActiveBan: async (_org: string, subject: { userId?: number; discordId?: string | null }) => { void subject.userId; void subject.discordId; return null; },
            getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: 10, graceUntil: null }),
        };
        const ctx = { type: 'TENANT', organizationId: ORG, slug: 'org' } as never;
        const admitted = await admitResolvedMember({ ctx, user: lean, actorIp: undefined, action: 'test:lean', banExempt: false, enforcement: { suspendExempt: false, lockExempt: false }, loader: loader as never });
        expect(admitted.ok).toBe(true);
        const user = (admitted as unknown as { user: never }).user;
        expect((user as { permissions: string[] }).permissions).toContain('operations:manage');
        staffVerdict(user, 9);
        requestBoardVerdict(user, 9);
        sessionRevocation({ user, decoded: { userId: 5, iat: Math.floor(Date.now() / 1000), exp: Date.now() + 60_000 } as never }, null);

        const fullKeys = Object.keys(mapped(fullRow(5)));
        const leanKeys = Object.keys(lean as object);
        const memberFieldsRead = [...reads].filter((k) => fullKeys.includes(k));
        expect(memberFieldsRead.length).toBeGreaterThan(5);
        for (const k of memberFieldsRead) expect(leanKeys, `a gate read ${k}`).toContain(k);
        expect(trippedReads).toEqual([]);
        // The gates did read what the sign-off named: the role's grants, the org, the bans' subject, the session watermark.
        for (const k of ['organizationId', 'roleId', 'permissions', 'discordId', 'tokensValidFrom', 'clearanceLevel']) expect(reads.has(k), k).toBe(true);
    });

    it('a gate that reads a dropped field goes red (the tripwire tests/setup.ts arms on every lean member)', async () => {
        const { lean } = await recorded();
        expect(() => (lean as { certifications?: unknown }).certifications).toThrow(/does not carry/);
        expect(trippedReads).toEqual(['certifications']);
    });

    it('a cross-org member is refused before any office read', async () => {
        h.fake.tables.users = [{ ...fullRow(5), organization_id: OTHER }];
        const lean = await getUserById(5, OTHER, false, undefined, 'session');
        const ctx = { type: 'TENANT', organizationId: ORG, slug: 'org' } as never;
        h.fake.calls = [];
        const out = await admitResolvedMember({ ctx, user: lean as never, actorIp: undefined, action: 'test:lean', banExempt: false, enforcement: 'skip' });
        expect(out.ok).toBe(false);
        expect(h.fake.calls).toEqual([]);
    });
});

describe('4. what it saves, before and after, on the fake PostgREST', () => {
    const readBytes = () => h.fake.calls.reduce((n, c) => n + bytesOf(c.rows ?? []), 0);

    it('the request\'s member read: one statement either way, a veteran\'s row from about 20 KB to about 6 KB', async () => {
        h.fake.tables.users = [fullRow(5)];
        await getUserById(5, ORG, false);
        const before = { statements: h.fake.calls.length, bytes: readBytes() };
        h.fake.calls = [];
        await getUserById(5, ORG, false, undefined, 'session');
        const after = { statements: h.fake.calls.length, bytes: readBytes() };
        expect(after.statements).toBe(before.statements);
        expect(after.bytes).toBeLessThan(before.bytes / 2);
        console.info('S1 session read', JSON.stringify({ before, after }));
    });

    it('re-judging a chunk of 200 members on 6 roles: two statements for one, about 4.1 MB to about 0.5 MB', async () => {
        const ids = Array.from({ length: LIVE_RECHECK_MEMBER_CHUNK }, (_, i) => 1000 + i);
        h.fake.tables.users = ids.map((id, i) => fullRow(id, 2 + (i % 6)));
        h.fake.tables.roles = Array.from({ length: 6 }, (_, i) => roleRow(2 + i));
        // Before: today's read, the detail select once for the chunk.
        await (h.fake.supabase.from('users') as { select(cols: string): { in(col: string, v: number[]): PromiseLike<unknown> } }).select(USER_SELECT_QUERY).in('id', ids);
        const before = { statements: h.fake.calls.length, bytes: readBytes() };
        h.fake.calls = [];
        const out = await getMembersForLiveRecheck(ORG, ids);
        const after = { statements: h.fake.calls.length, bytes: readBytes() };
        expect(out.size).toBe(ids.length);
        expect(after.statements).toBe(2);
        expect(after.bytes).toBeLessThan(before.bytes / 2);
        console.info('S1 re-judging chunk', JSON.stringify({ before, after }));
    });

    it('re-judging a few members (under LIVE_RECHECK_ROLES_APART_AT): one statement, as before, the bytes down', async () => {
        const ids = Array.from({ length: LIVE_RECHECK_ROLES_APART_AT - 1 }, (_, i) => 1000 + i);
        h.fake.tables.users = ids.map((id, i) => fullRow(id, 2 + (i % 3)));
        await (h.fake.supabase.from('users') as { select(cols: string): { in(col: string, v: number[]): PromiseLike<unknown> } }).select(USER_SELECT_QUERY).in('id', ids);
        const before = { statements: h.fake.calls.length, bytes: readBytes() };
        h.fake.calls = [];
        const out = await getMembersForLiveRecheck(ORG, ids);
        const after = { statements: h.fake.calls.length, bytes: readBytes() };
        expect(out.size).toBe(ids.length);
        expect(after.statements).toBe(1);
        expect(after.bytes).toBeLessThan(before.bytes / 2);
        console.info('S1 re-judging a few', JSON.stringify({ before, after }));
    });

    it('while offices grant, the live seats of a chunk: one read for 200 members, not one per member', async () => {
        const ids = Array.from({ length: LIVE_RECHECK_MEMBER_CHUNK }, (_, i) => 1000 + i);
        h.fake.tables.government_position_holders = ids.filter((id) => id % 10 === 0).map((id, i) => ({
            id: i + 1, user_id: id, organization_id: ORG, position_id: 1, ended_at: null, term_ends_at: null,
            position: { organization_id: ORG, archived_at: null, permissions_granted: ['operations:manage'] },
        }));
        for (const id of ids) await officeGrants.readLiveOfficeSeats(ORG, id);
        const before = h.fake.calls.length;
        h.fake.calls = [];
        const source = officeGrants.batchedSeatSource(ORG, ids, LIVE_RECHECK_MEMBER_CHUNK);
        const seats = await Promise.all(ids.map((id) => source(ORG, id)));
        const after = h.fake.calls.length;
        expect(before).toBe(ids.length);
        expect(after).toBe(1);
        expect(seats.filter((s) => s.length === 1)).toHaveLength(ids.length / 10);
        console.info('S1 seats per chunk', JSON.stringify({ before, after }));
    });
});
