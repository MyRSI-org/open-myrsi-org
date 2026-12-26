// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import type { FakePostgrest } from './helpers/fakePostgrest';
import { meterOf } from './helpers/egressMeter';
import { trippedReads } from './helpers/sessionTripwire';

// =============================================================================
// The live relay's re-judging (lib/db/users.ts getMembersForLiveRecheck, every streaming member each minute and every board
// stream's member every 30 s) reads each member as the gates read them: the lean session read (tests/sessionLeanRead.test.ts)
// less the columns no gate reads, LIVE_RECHECK_DROPPED_COLS (the staff notes, the RSI verification's working values, the
// probation dates and the record's own facts).
//   1. the selects: re-judging's two selects (a chunk with its roles apart; a smaller one with each role embedded) are the lean
//      select's items word for word, less the role (apart) and less exactly LIVE_RECHECK_DROPPED_COLS, derived from the strings;
//   2. the projection: each dropped column, taken off a full row, changes only LIVE_RECHECK_OMITS fields of the mapped member,
//      and together they change every one of them; re-judging's member equals the session read's on every other field, value
//      for value, in both chunk modes;
//   3. the gates: tests/setup.ts arms every member re-judging hands out (toLiveRecheckUser) with a throwing getter on each
//      LIVE_RECHECK_OMITS field, carried onto the acting user; the re-judging and parity suites (liveRecheck, liveBoard,
//      liveAdmissionParity, opBoardVerdictParity's every viewer) assert no read; here admission with office grants ON and a
//      seat, the three verdicts and the revocation run on a recording member, and a scan of every server file finds no read of
//      one through a member holder;
//   4. The statements are the same, one for one (the select string is all that changed); the members' bytes are measured
//      here against the lean selects re-judging read before.
//
// Mutation-proved: a gate made to read `personnelNotes` (staffVerdict: liveRecheck and liveAdmissionParity go red); a dropped
// column a gate reads (`role_id`) added to LIVE_RECHECK_DROPPED_COLS (2 goes red: roleId differs).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';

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
const { USER_SESSION_SELECT_QUERY, USER_LIVE_RECHECK_QUERY, USER_LIVE_RECHECK_ROLE_QUERY, LIVE_RECHECK_DROPPED_COLS, getUserById, getMembersForLiveRecheck, LIVE_RECHECK_ROLES_APART_AT } = users;
const { toUser } = await import('../lib/db/mappers');
const { SESSION_READ_OMITS, LIVE_RECHECK_OMITS } = await import('../lib/sessionUser');
const officeGrants = await import('../lib/db/officeGrants');
const { admitResolvedMember, staffVerdict, requestBoardVerdict, requestCrewVerdict, sessionRevocation } = await import('../lib/live/admit');

/** A select's top-level items, each by the name PostgREST answers it under (tests/sessionLeanRead.test.ts's parser). */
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

const LEAN = itemsOf(USER_SESSION_SELECT_QUERY);
const APART = itemsOf(USER_LIVE_RECHECK_QUERY);
const WITH_ROLE = itemsOf(USER_LIVE_RECHECK_ROLE_QUERY);
/** The columns the lean select reads that re-judging does not, derived from the two strings. */
const DROPPED = [...LEAN.keys()].filter((n) => !WITH_ROLE.has(n));
const ONLY_RECHECK = LIVE_RECHECK_OMITS.filter((k) => !(SESSION_READ_OMITS as readonly string[]).includes(k));

const grants = Array.from({ length: 90 }, (_, i) => `perm:${i}`).concat(['hr:view', 'operations:view', 'request:triage']);
const roleRow = (id: number) => ({ id, organization_id: ORG, name: `Role ${id}`, description: 'd'.repeat(60), role_permissions: grants.map((name) => ({ permission: { name } })) });

/** A member with every item of the lean select carrying something (the notes and the record's facts included). */
function leanRow(id: number, roleId = 2): Record<string, unknown> {
    return {
        id, organization_id: ORG, created_at: '2025-01-01T00:00:00.000Z', discord_id: `30000000000000${String(id).padStart(4, '0')}`,
        name: `Member ${id}`, avatar_url: `https://cdn.discordapp.com/avatars/${id}/abc.png`, rsi_handle: `handle${id}`, reputation: 10,
        role_id: roleId, rank_id: 3, unit_id: 4, clearance_level_id: 5, job_title: 'Pilot', is_duty: true, admin_notes: 'a'.repeat(300),
        personnel_notes: 'p'.repeat(300), voice_channel_name: 'ops-net-1', deleted_at: null, rsi_handle_pending: `new${id}`, rsi_verification_code: `MYRSI-${id}-7F3A9C`,
        probation_start: '2026-11-01', probation_end: '2027-02-01', display_name: `Display ${id}`, timezone: 'UTC', date_format: 'DD/MM/YYYY', is_affiliate: true, is_vip: true,
        tenure_start_date: '2025-01-01T00:00:00.000Z', tokens_valid_from: '2026-11-01T00:00:00.000Z', departed_at: null, clearance_reviewed_at: '2026-11-01T00:00:00.000Z',
        role: roleRow(roleId),
        rank: { id: 3, name: 'Rank 3', icon_url: 'https://x/3.png', sort_order: 3 },
        unit: { id: 4, name: 'Unit 4' },
        holdings: [{ id: 11, started_at: '2025-02-01T00:00:00.000Z', ended_at: null, position: { id: 6, name: 'Position 6', description: 'd'.repeat(100), icon: 'fa-x', department: 'Ops' } }],
        clearance_level: { id: 5, level: 2, name: 'L2', description: 'd'.repeat(80) },
        limiting_markers: [{ marker: { id: 8, name: 'M8', code: 'C8', description: 'd'.repeat(80), sync_restricted: false } }],
        profile: { callsign: `CS${id}` },
    };
}

const without = (row: Record<string, unknown>, name: string) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== name));
const mapped = (row: Record<string, unknown>) => toUser(row as never) as unknown as Record<string, unknown>;

beforeEach(() => {
    h.fake.reset();
    h.fake.project = true;
    h.fake.projectEmbeds = true;
    h.fake.tables.release_notices = [];
    trippedReads.length = 0;
});

describe('1. the selects: the lean select\'s items word for word, less the role apart and less exactly the dropped columns', () => {
    it('every item of each re-judging select is the lean item of the same name, unchanged', () => {
        for (const [name, text] of WITH_ROLE) expect([name, text]).toEqual([name, LEAN.get(name)]);
        for (const [name, text] of APART) expect([name, text]).toEqual([name, LEAN.get(name)]);
    });

    it('what it drops is LIVE_RECHECK_DROPPED_COLS exactly; the apart select also drops the role, and nothing else', () => {
        expect([...DROPPED].sort()).toEqual([...LIVE_RECHECK_DROPPED_COLS].sort());
        expect([...WITH_ROLE.keys()].filter((n) => !APART.has(n))).toEqual(['role']);
        // What a gate reads is kept: the role, the org, the session watermark, the bans' subject, the clearance and its review
        // date, the markers, the holdings, the duty flag, the departure.
        for (const kept of ['role', 'role_id', 'organization_id', 'tokens_valid_from', 'discord_id', 'clearance_level', 'clearance_reviewed_at', 'limiting_markers', 'holdings', 'is_duty', 'departed_at', 'deleted_at', 'rank', 'unit', 'profile']) {
            expect(WITH_ROLE.has(kept), kept).toBe(true);
        }
    });
});

describe('2. the projection: the dropped columns feed LIVE_RECHECK_OMITS and nothing else', () => {
    const ROW = leanRow(5);
    const sessionUser = mapped(ROW);

    it('the fixture carries exactly the lean select\'s items (it cannot drift from the select)', () => {
        expect(Object.keys(ROW).sort()).toEqual([...LEAN.keys()].sort());
    });

    it('each dropped column changes only re-judging\'s omitted fields, and together they change every one of them', () => {
        const changed = new Set<string>();
        for (const d of DROPPED) {
            const less = mapped(without(ROW, d));
            const moved = Object.keys({ ...sessionUser, ...less }).filter((k) => !isDeepStrictEqual(less[k], sessionUser[k]));
            expect(moved.length, `dropping ${d} changes nothing: the fixture carries nothing in it`).toBeGreaterThan(0);
            for (const k of moved) changed.add(k);
        }
        expect([...changed].sort()).toEqual([...ONLY_RECHECK].sort());
    });

    async function expectAsGatesRead(read: Record<string, unknown> | undefined, session: Record<string, unknown>) {
        expect(read).toBeTruthy();
        const keys = Object.keys(read!);
        for (const k of Object.keys(session)) {
            if ((LIVE_RECHECK_OMITS as readonly string[]).includes(k)) expect(keys, `${k} is left out, never a default`).not.toContain(k);
            else expect([k, read![k]]).toEqual([k, session[k]]);
        }
    }

    it('re-judging\'s member equals the session read on every other field: a few in one read, a chunk with its roles beside', async () => {
        h.fake.tables.users = [ROW];
        h.fake.tables.roles = [roleRow(2), roleRow(3)];
        const session = { ...await getUserById(5, ORG, false, undefined, 'session') } as Record<string, unknown>;
        h.fake.calls = [];
        await expectAsGatesRead({ ...(await getMembersForLiveRecheck(ORG, [5])).get(5) } as never, session);
        expect(h.fake.calls.map((c) => c.table).filter((t) => t !== 'release_notices')).toEqual(['users']);

        h.fake.calls = [];
        const ids = Array.from({ length: LIVE_RECHECK_ROLES_APART_AT }, (_, i) => 5 + i);
        h.fake.tables.users = ids.map((id) => ({ ...ROW, id }));
        const out = await getMembersForLiveRecheck(ORG, ids);
        expect(out.size).toBe(ids.length);
        await expectAsGatesRead({ ...out.get(5) } as never, session);
        expect(h.fake.calls.map((c) => c.table).filter((t) => t !== 'release_notices')).toEqual(['users', 'roles']);
    });

    it('a read of an omitted field throws in every suite (tests/setup.ts arms toLiveRecheckUser)', async () => {
        h.fake.tables.users = [ROW];
        const u = (await getMembersForLiveRecheck(ORG, [5])).get(5) as unknown as Record<string, unknown>;
        expect(() => u.personnelNotes).toThrow(/does not carry/);
        expect(() => u.rsiVerificationCode).toThrow(/does not carry/);
        expect(trippedReads).toEqual(['personnelNotes', 'rsiVerificationCode']);
        trippedReads.length = 0;
    });
});

describe('3. the gates read only what re-judging\'s member carries', () => {
    it('admission with office grants ON and a live seat, the three verdicts and the revocation: every field read is carried', async () => {
        h.fake.tables.users = [leanRow(5)];
        const member = (await getMembersForLiveRecheck(ORG, [5])).get(5)!;
        const reads = new Set<string>();
        const watch = <T extends object>(u: T): T => new Proxy(u, {
            get(target, key, receiver) {
                if (typeof key === 'string') reads.add(key);
                return Reflect.get(target, key, receiver);
            },
        });
        h.fake.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['operations:manage'], updated_at: null }];
        h.fake.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } }];
        h.fake.tables.government_position_holders = [{ id: 1, user_id: 5, organization_id: ORG, position_id: 1, ended_at: null, term_ends_at: null, position: { organization_id: ORG, archived_at: null, permissions_granted: ['operations:manage'] } }];
        const loader = {
            resolveActingUser: async (u: never) => watch(await officeGrants.resolveActingUser(u) as object) as never,
            findActiveBan: async (_org: string, subject: { userId?: number; discordId?: string | null }) => { void subject.userId; void subject.discordId; return null; },
            getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: 10, graceUntil: null }),
        };
        const ctx = { type: 'TENANT', organizationId: ORG, slug: 'org' } as never;
        const admitted = await admitResolvedMember({ ctx, user: watch(member as object) as never, actorIp: undefined, action: 'live:recheck', banExempt: false, enforcement: { suspendExempt: false, lockExempt: true }, loader: loader as never });
        expect(admitted.ok).toBe(true);
        const user = (admitted as unknown as { user: never }).user;
        expect((user as { permissions: string[] }).permissions).toContain('operations:manage');
        staffVerdict(user, 9);
        requestBoardVerdict(user, 9);
        requestCrewVerdict(user, 9);
        sessionRevocation({ user, decoded: { userId: 5, iat: Math.floor(Date.now() / 1000), exp: Date.now() + 60_000 } as never }, null);

        const carried = Object.keys(member as object);
        const fields = Object.keys(mapped(leanRow(5)));
        const memberFieldsRead = [...reads].filter((k) => fields.includes(k));
        expect(memberFieldsRead.length).toBeGreaterThan(5);
        for (const k of memberFieldsRead) expect(carried, `a gate read ${k}`).toContain(k);
        expect(trippedReads).toEqual([]);
        for (const k of ['organizationId', 'roleId', 'permissions', 'discordId', 'tokensValidFrom']) expect(reads.has(k), k).toBe(true);
    });

    it('no server file reads an omitted field off a member it was handed', async () => {
        const { readFileSync, readdirSync, statSync } = await import('node:fs');
        // Handed only the full record: the strip and the self projection, and the member record (tests/sessionLeanRead.test.ts).
        const FULL_RECORD_ONLY = new Set(['lib/db/userFilters.ts', 'lib/db/memberRecord.ts']);
        const HOLDERS = '(?:user|currentUser|fullUser|sessionUser|authedUser|actor|viewer|caller|member|me|u|requester|session\\.user|admitted\\.user|payload\\.user)';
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
        const field = `(?:${ONLY_RECHECK.join('|')})`;
        const read = new RegExp(`\\b${HOLDERS}\\s*\\??\\.\\s*${field}\\b|\\b${HOLDERS}\\s*\\[\\s*['"\`]${field}['"\`]\\s*\\]`);
        const found: string[] = [];
        for (const f of files) {
            if (FULL_RECORD_ONLY.has(f)) continue;
            readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
                const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '');
                if (read.test(code)) found.push(`${f}:${i + 1}`);
            });
        }
        expect(files.length).toBeGreaterThan(100);
        expect(found).toEqual([]);
        for (const code of ['payload.user.adminNotes', 'currentUser?.personnelNotes', "user['rsiVerificationCode']", 'viewer.probationEnd', 'u.isVip']) expect(read.test(code), code).toBe(true);
    });
});

describe('4. N, was M: the same statements, the bytes down', () => {
    /** The pass's members read as it was on 56f7ccb: the lean selects whole (the lean select less the role, apart). */
    const OLD_APART = [...LEAN.entries()].filter(([n]) => n !== 'role').map(([, t]) => t).join(', ');
    const OLD_WITH_ROLE = [...LEAN.values()].join(', ');

    /** The fake's query builder, as far as this read uses it. */
    interface Chain { select(cols: string): Chain; eq(col: string, v: unknown): Chain; is(col: string, v: null): Chain; in(col: string, v: unknown[]): Chain; order(col: string, o: { ascending: boolean }): Chain; limit(n: number): PromiseLike<unknown> }
    const from = (table: string) => (h.fake.supabase as unknown as { from(t: string): Chain }).from(table);

    async function pass(ids: number[], old: boolean) {
        const mark = h.fake.calls.length;
        const out = old
            ? await (async () => {
                const sel = ids.length >= LIVE_RECHECK_ROLES_APART_AT ? OLD_APART : OLD_WITH_ROLE;
                await from('users').select(sel).eq('organization_id', ORG).is('deleted_at', null).in('id', ids).order('id', { ascending: true }).limit(ids.length);
                if (ids.length >= LIVE_RECHECK_ROLES_APART_AT) await from('roles').select(users.ROLE_GRANTS_SELECT).eq('organization_id', ORG).in('id', [2, 3, 4]).order('id', { ascending: true }).limit(3);
                return null;
            })()
            : await getMembersForLiveRecheck(ORG, ids);
        const calls = h.fake.calls.slice(mark).filter((c) => c.table !== 'release_notices');
        const read = meterOf({ calls: calls.filter((c) => c.table === 'users') }).total;
        return { out, statements: calls.map((c) => c.table), users: [read.body, read.gzip] };
    }

    it('a 12-member pass (roles apart) and a 5-member pass (roles embedded)', async () => {
        const seedOf = (ids: number[]) => {
            h.fake.tables.users = ids.map((id) => leanRow(id, 2 + (id % 3)));
            h.fake.tables.roles = [roleRow(2), roleRow(3), roleRow(4)];
        };
        const twelve = Array.from({ length: 12 }, (_, i) => 2 + i);
        seedOf(twelve);
        const [now12, was12] = [await pass(twelve, false), await pass(twelve, true)];
        expect(now12.out?.size).toBe(12);
        const five = [2, 3, 4, 5, 6];
        seedOf(five);
        const [now5, was5] = [await pass(five, false), await pass(five, true)];
        expect(now5.out?.size).toBe(5);
        // Statements (the clearance floor aside, unchanged): 2, was 2 (users, roles); 1, was 1 (users).
        expect({ now12: now12.statements, was12: was12.statements, now5: now5.statements, was5: was5.statements })
            .toEqual({ now12: ['users', 'roles'], was12: ['users', 'roles'], now5: ['users'], was5: ['users'] });
        // The members' bytes [body, gzip]: N, was M.
        expect({ apart12: now12.users, was: was12.users }).toEqual({ apart12: [15697, 947], was: [26145, 1290] });
        expect({ embedded5: now5.users, was: was5.users }).toEqual({ embedded5: [23016, 1156], was: [27366, 1345] });
    });
});
