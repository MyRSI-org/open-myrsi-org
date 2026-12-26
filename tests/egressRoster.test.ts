import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest, FakeCall } from './helpers/fakePostgrest';
import { meterOf } from './helpers/egressMeter';
import type { User } from '../types';

// =============================================================================
// People reads, by the bytes the database sends back.
//
// 1. The roster (lib/db/users.ts rosterPlanFor, read by getMainState for the boot, `main` and the default bundle) selects what
//    its viewer may be sent: a gated column joins the select only when the strip's own rule (lib/db/userFilters.ts) keeps
//    its field on another member's row for that viewer, and the viewer's own row takes what only they read from their own
//    record (ownRowFromViewer). The strip still runs and stays the allowlist authority.
// 2. The live relay's re-judging reads a chunk's roles' grants once per role from three members (LIVE_RECHECK_ROLES_APART_AT,
//    was ten).
//
// Each is run for real (getMainState, getMembersForLiveRecheck) on fakePostgrest in the meter's mode (`project` and
// `projectEmbeds`: every answer holds only the columns its select names, embeds included), and asserts two things:
//   - the answer is unchanged: what the server sends (the roster after its strip, the members re-judged) is deep-equal between
//     the old select, kept below as a frozen string, and the new, for every viewer kind;
//   - "reads N bytes, was M": N measured here, M measured by this same file on perf-w6/meter's tip (e95f90d plus the meter),
//     where every figure test fails (it reads M there), frozen in a comment beside each.
// Seeded as the plan's test shape says: a 40-member roster across 8 roles of 12 to 260 grants, Discord snowflakes, staff notes
// on some rows, probation on some, RSI verification codes on a few, a clearance on each (one lapsed), Clients on the roster.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});

const db = await import('../lib/db');
const users = await import('../lib/db/users');
const { stripSensitiveUserFields, stripSensitiveUserFieldsBulk } = await import('../lib/db/userFilters');
const { MEMBER_DEFAULT_PERMS, DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');

const OLD_ROSTER_SELECT = `
    id, organization_id, created_at, discord_id, name, avatar_url, rsi_handle, reputation, role_id, rank_id, unit_id, clearance_level_id, job_title, is_duty, admin_notes, personnel_notes, voice_channel_name, deleted_at, rsi_handle_pending, rsi_verification_code, probation_start, probation_end, display_name, timezone, date_format, is_affiliate, is_vip, tenure_start_date, tokens_valid_from, departed_at, clearance_reviewed_at,
    role:roles!inner(id, name, description),
    rank:ranks(id, name, icon_url, sort_order),
    unit:units!unit_id(id, name, parent_unit_id, sort_order, leader_id, logo_url, banner_url, motto, description, has_radio_channel, linked_channel_id, is_restricted),
    holdings:user_hr_position_history!user_hr_position_history_user_id_fkey(id, started_at, ended_at, position:personnel_positions(id, name, description, icon, department)),
    clearance_level:security_clearances(id, level, name, description),
    specializations:user_specializations(specialization:specialization_tags(id, name, description, icon, image_url)),
    certifications:user_certifications!user_id(certification:certifications(id)),
    commendations:user_commendations!user_id(commendation:commendations(id))
,
    profile:member_profiles!member_profiles_user_id_fkey(callsign)
`;
const OLD_ROSTER_SELECT_BASE = OLD_ROSTER_SELECT.slice(0, OLD_ROSTER_SELECT.lastIndexOf(',\n    profile:'));

// The eight roles. Every re-add permission sits on a role of its own, so each viewer kind is a real role's grants.
const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4, officer: 5, recruiter: 6, notes: 7, editor: 8 } as const;
const filler = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `module${Math.floor(i / 10)}:${tag}_perm_name_${i}`);
const ALL_READS = ['admin:user:update', 'user:manage:personnel_notes', 'user:manage:conduct_record', 'admin:user:manage_clearance', 'admin:view:clients', 'hr:admin', 'request:dispatch', 'user:view:roster'];
const ROLE_GRANTS: Record<number, string[]> = {
    [ROLE.client]: ['request:create', ...filler(11, 'client')],
    [ROLE.member]: [...MEMBER_DEFAULT_PERMS],
    [ROLE.dispatcher]: [...DISPATCHER_DEFAULT_PERMS],
    [ROLE.admin]: [...ALL_READS, ...filler(260 - ALL_READS.length, 'admin')],
    [ROLE.officer]: ['user:view:roster', 'operations:view', 'hr:view', 'user:toggle_duty', ...filler(86, 'officer')],
    [ROLE.recruiter]: ['user:view:roster', 'hr:recruiter', ...filler(48, 'recruiter')],
    [ROLE.notes]: ['user:view:roster', 'user:manage:personnel_notes', ...filler(38, 'notes')],
    [ROLE.editor]: ['user:view:roster', 'admin:user:update', ...filler(43, 'editor')],
};
const ROLE_NAMES = ['', 'Client', 'Member', 'Dispatcher', 'Admin', 'Officer', 'Recruiter', 'Notes', 'Editor'];

/** Who holds which role: the first eight members one each, the Clients last, the rest Members. */
function roleOf(id: number): number {
    if (id <= 8) return [ROLE.admin, ROLE.member, ROLE.dispatcher, ROLE.officer, ROLE.recruiter, ROLE.notes, ROLE.editor, ROLE.member][id - 1];
    if (id > 36) return ROLE.client;
    return id % 10 === 0 ? ROLE.dispatcher : ROLE.member;
}

const lorem = (n: number, seed: number) => `Note ${seed}: `.padEnd(n, 'abcdefghij ');
const LAPSED_ID = 13;

function seed(): void {
    h.fake.reset();
    h.fake.project = true;
    h.fake.projectEmbeds = true;
    const roles = Object.values(ROLE).map((id) => {
        const grants = ROLE_GRANTS[id].map((name) => ({ permission: { name } }));
        return { id, organization_id: ORG, name: ROLE_NAMES[id], description: `The ${ROLE_NAMES[id]} role, as the org describes it`, is_system: id <= 4, role_permissions: grants, grants };
    });
    const clearances = [0, 1, 2, 3, 4, 5].map((l) => ({ id: 100 + l, organization_id: ORG, level: l, name: `Level ${l}`, description: `Clearance level ${l}, as the org describes it` }));
    const unit = (g: number) => ({ id: g % 6, name: `Unit ${g % 6}`, parent_unit_id: null, sort_order: g % 6, leader_id: null, logo_url: `https://cdn.example.com/u/${g % 6}.png`, banner_url: `https://cdn.example.com/b/${g % 6}.png`, motto: 'Per aspera ad astra', description: lorem(400, g % 6), has_radio_channel: true, linked_channel_id: null, is_restricted: false });
    const member = (g: number) => {
        const roleId = roleOf(g);
        const level = g === LAPSED_ID ? 4 : g % 4;
        return {
            id: g, organization_id: ORG, created_at: '2026-01-01T00:00:00Z', discord_id: String(310000000000000000n + BigInt(g) * 7919n), name: `Member ${g}`,
            avatar_url: `https://cdn.discordapp.com/avatars/${g}/abcdef0123456789.png`, rsi_handle: `handle_${g}`, reputation: roleId === ROLE.client ? 40 + g : g % 7,
            role_id: roleId, rank_id: g % 5, unit_id: g % 6, clearance_level_id: 100 + level, job_title: 'Pilot', is_duty: g % 3 === 0,
            admin_notes: g % 5 === 0 ? lorem(300, g) : null, personnel_notes: g % 4 === 0 ? lorem(500, g) : null,
            voice_channel_name: g % 6 === 0 ? 'ops-net-1' : null, deleted_at: null,
            rsi_handle_pending: g % 11 === 0 ? `newhandle_${g}` : null, rsi_verification_code: g % 11 === 0 ? `MYRSI-${g}-7F3A9C` : null,
            probation_start: g % 9 === 0 ? '2026-11-01' : null, probation_end: g % 9 === 0 ? '2027-02-01' : null,
            display_name: g % 2 === 0 ? `Display ${g}` : null, timezone: g % 2 === 0 ? 'Europe/London' : 'America/New_York', date_format: 'DD/MM/YYYY',
            is_affiliate: false, is_vip: g % 17 === 0, tenure_start_date: '2026-01-01T00:00:00Z', tokens_valid_from: '2026-06-01T00:00:00Z', departed_at: null,
            // One veteran's level 4, last reviewed long ago: it reads lapsed on every read, the viewer's own included.
            clearance_reviewed_at: g === LAPSED_ID ? '2024-01-01T00:00:00Z' : '2026-11-01T00:00:00Z',
            role: roles.find((r) => r.id === roleId),
            rank: { id: g % 5, name: `Rank ${g % 5}`, icon_url: `https://cdn.example.com/ranks/${g % 5}.png`, sort_order: g % 5 },
            unit: unit(g),
            holdings: g % 2 === 0 ? [{ id: g, started_at: '2026-01-01T00:00:00Z', ended_at: null, position: { id: g % 8, name: `Position ${g % 8}`, description: 'Position description', icon: 'fa-user', department: 'Ops' } }] : [],
            clearance_level: clearances[level],
            specializations: [0, 1].map((k) => ({ specialization: { id: (g + k) % 10, name: `Spec ${(g + k) % 10}`, description: 'A specialisation description of some length', icon: 'fa-star', image_url: `https://cdn.example.com/s/${(g + k) % 10}.png` } })),
            certifications: [0, 1, 2].map((k) => ({ certification: { id: (g * 7 + k) % 20 } })),
            commendations: [0, 1].map((k) => ({ commendation: { id: (g + k) % 12 } })),
            limiting_markers: [],
            profile: g % 3 === 0 ? { callsign: `CS${g}` } : null,
        };
    };
    h.fake.tables = {
        roles,
        security_clearances: clearances,
        users: Array.from({ length: 40 }, (_, i) => member(i + 1)),
        organizations: [{ id: ORG, pricing_tier: 'pro', subscription_status: 'active', features: {} }],
        release_notices: [],
    };
}

beforeEach(seed);

/** The viewer as every door reads them: the session's member (lean), then the acting member (office grants, the lapse). */
async function viewerOf(id: number): Promise<User> {
    const lean = await users.getUserById(id, ORG, false, undefined, 'session');
    const acting = await db.resolveActingUser(lean as unknown as User);
    if (!acting) throw new Error(`viewer ${id} did not read`);
    return acting;
}

/** The roster as the server sends it to this viewer: getMainState's roster, then the strip (api/query.ts, lib/db.ts getState). */
async function rosterFor(viewer: User): Promise<{ users: User[]; usersMeta: unknown }> {
    const main = await db.getMainState(ORG, {}, {}, viewer) as { users?: User[]; usersMeta?: unknown };
    if (!Array.isArray(main.users)) throw new Error('no roster');
    const requester = { id: viewer.id, role: viewer.role, permissions: viewer.permissions || [], officePermissions: viewer.officePermissions, officeGrantsUntil: viewer.officeGrantsUntil };
    return { users: stripSensitiveUserFieldsBulk(main.users, requester, { clientRoleId: ROLE.client }), usersMeta: main.usersMeta };
}

/** The same, read with the old select and no own-row step. */
async function oldRosterFor(viewer: User) {
    const spy = vi.spyOn(users, 'rosterPlanFor').mockReturnValue({ select: OLD_ROSTER_SELECT, base: OLD_ROSTER_SELECT_BASE, ownRowFromViewer: [] });
    try {
        const mark = h.fake.calls.length;
        const out = await rosterFor(viewer);
        expect(h.fake.calls.slice(mark).filter(isRosterPage).map((c) => c.select)).toEqual([OLD_ROSTER_SELECT]);
        return out;
    } finally {
        spy.mockRestore();
    }
}

const isRosterPage = (c: FakeCall) => c.table === 'users' && typeof c.select === 'string' && c.select.includes('role:roles!inner(id, name, description),');
/** The roster pages' body bytes (the users table; the roles' grants read once beside it is unchanged). */
function rosterBytes(from: number): { body: number; gzip: number } {
    const m = meterOf({ calls: h.fake.calls.slice(from).filter(isRosterPage) });
    return { body: m.total.body, gzip: m.total.gzip };
}

/** The viewer kinds, each a member holding a real role's grants. */
const VIEWERS: Array<[string, number]> = [
    ['a plain member (the seeded Member)', 2],
    ['a plain staff viewer (roster, operations, HR view)', 4],
    ['an admin:user:update holder', 7],
    ['a personnel notes reader', 6],
    ['a clearance, probation and Client reputation reader (the seeded Dispatcher)', 3],
    ['an HR recruiter', 5],
    ['an Admin holding every re-add', 1],
    ['a member reading their own lapsed clearance, notes and verification code', LAPSED_ID],
    ['a member with a pending handle change', 22],
    ['a Dispatcher on a voice net', 30],
];

describe('The roster selects what its viewer may see', () => {
    it.each(VIEWERS)('the answer is deep-equal to the old select\'s for %s, their own row included', async (_name, id) => {
        const viewer = await viewerOf(id);
        const before = await oldRosterFor(viewer);
        const after = await rosterFor(viewer);
        expect(after.users).toHaveLength(40);
        expect(after).toEqual(before);
        // The viewer's own row, whole: every field the strip keeps for self (from their record) equals the old read's.
        const own = (r: { users: User[] }) => r.users.find((u) => u.id === id);
        expect(own(after)).toEqual(own(before));
        // And the wire, byte for byte (the strip rebuilds every row in its own key order).
        expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    });

    it('a viewer whose clearance lapsed to none (no level below 4 to fall back to): their own row reads null, as the old read did', async () => {
        h.fake.tables.security_clearances = (h.fake.tables.security_clearances as Array<{ level: number }>).filter((c) => c.level >= 4);
        const read = await viewerOf(LAPSED_ID);
        expect(read.clearanceLevel).toBeNull();
        // The session read lapses the row to null; the acting member's own lapse (lib/clearanceLapse.ts lapseUserClearance)
        // answers undefined. Either way the roster's row is the row's null, as toUser maps an absent embed.
        for (const viewer of [read, { ...read, clearanceLevel: undefined }]) {
            const before = await oldRosterFor(viewer);
            const after = await rosterFor(viewer);
            expect(after.users.find((u) => u.id === LAPSED_ID)!.clearanceLevel).toBeNull();
            expect(JSON.stringify(after)).toBe(JSON.stringify(before));
        }
    });

    it('the own-row fields come from the viewer\'s record only for their own row, and match what the old select read for it', async () => {
        const viewer = await viewerOf(11);
        const plan = users.rosterPlanFor(ORG, viewer);
        expect(plan.ownRowFromViewer).toEqual(expect.arrayContaining(['discordId', 'personnelNotes', 'probationStart', 'clearanceLevel', 'reputation', 'rsiVerificationCode', 'rsiHandlePending', 'timezone', 'dateFormat', 'voiceChannelName']));
        expect(plan.ownRowFromViewer).not.toContain('adminNotes');
        const before = await oldRosterFor(viewer);
        const after = await rosterFor(viewer);
        const mine = after.users.find((u) => u.id === 11)!;
        expect(mine.rsiVerificationCode).toBe('MYRSI-11-7F3A9C');
        expect(mine.rsiHandlePending).toBe('newhandle_11');
        expect(mine).toEqual(before.users.find((u) => u.id === 11));
    });

    it('for each viewer kind the select names no column the strip drops from another member\'s row, and every one it keeps', async () => {
        const subject = (roleId: number) => ({
            id: 999, roleId, discordId: 'discord-999', reputation: 77, adminNotes: 'admin note', personnelNotes: 'personnel note',
            probationStart: '2026-11-01', probationEnd: '2027-02-01', clearanceLevel: { id: 103, level: 3, name: 'Level 3' },
            voiceChannelName: 'net', timezone: 'Europe/London', dateFormat: 'DD/MM/YYYY', rsiVerificationCode: 'CODE', rsiHandlePending: 'h',
        }) as unknown as User;
        const COLUMN_FIELD: Record<string, keyof User> = {
            discord_id: 'discordId', reputation: 'reputation', admin_notes: 'adminNotes', personnel_notes: 'personnelNotes',
            probation_start: 'probationStart', probation_end: 'probationEnd', clearance_level_id: 'clearanceLevel', clearance_reviewed_at: 'clearanceLevel',
            voice_channel_name: 'voiceChannelName', timezone: 'timezone', date_format: 'dateFormat', rsi_verification_code: 'rsiVerificationCode',
            rsi_handle_pending: 'rsiHandlePending',
        };
        const gated = users.ROSTER_COLUMNS.filter(([, gate]) => gate !== null).map(([c]) => c);
        expect([...gated].sort()).toEqual(Object.keys(COLUMN_FIELD).sort());
        const topCols = (sel: string) => sel.split('\n').map((l) => l.trim()).find((l) => l.startsWith('id,'))!.replace(/,$/, '').split(',').map((c) => c.trim());
        for (const [, id] of VIEWERS) {
            const viewer = await viewerOf(id);
            const plan = users.rosterPlanFor(ORG, viewer);
            const requester = { id: viewer.id, role: viewer.role, permissions: viewer.permissions || [] };
            // What the strip keeps of another member (a Client subject, so the reputation rule is asked at its widest).
            const kept = stripSensitiveUserFields(subject(ROLE.client), requester, { clientRoleId: ROLE.client }) as unknown as Record<string, unknown>;
            const keeps = (f: keyof User) => kept[f] !== undefined && kept[f] !== '' && kept[f] !== null;
            const cols = topCols(plan.select);
            for (const col of gated) expect([id, col, cols.includes(col)]).toEqual([id, col, keeps(COLUMN_FIELD[col])]);
            expect(plan.select.includes('clearance_level:security_clearances(')).toBe(keeps('clearanceLevel'));
            for (const col of users.ROSTER_NEVER_READ) expect(cols).not.toContain(col);
        }
    });

    it('a viewer record that cannot stand in for its own row (none, another org\'s, a field missing) reads the widest select', async () => {
        const viewer = await viewerOf(2);
        expect(users.rosterPlanFor(ORG, viewer).select).not.toBe(users.ROSTER_SELECT);
        expect(users.rosterPlanFor(ORG, null)).toMatchObject({ select: users.ROSTER_SELECT, ownRowFromViewer: [] });
        expect(users.rosterPlanFor(ORG, { ...viewer, organizationId: '22222222-2222-4222-8222-222222222222' })).toMatchObject({ select: users.ROSTER_SELECT, ownRowFromViewer: [] });
        const { timezone: _tz, ...partial } = viewer;
        expect(users.rosterPlanFor(ORG, partial as User)).toMatchObject({ select: users.ROSTER_SELECT, ownRowFromViewer: [] });
        // And its answer is the old one too.
        const before = await oldRosterFor(partial as User);
        const after = await rosterFor(partial as User);
        expect(after).toEqual(before);
    });

    it('reads N bytes, was M: a plain staff viewer\'s 40-member roster', async () => {
        const viewer = await viewerOf(4);
        const mark = h.fake.calls.length;
        const after = await rosterFor(viewer);
        const n = rosterBytes(mark);
        expect(after.users).toHaveLength(40);
        // M, measured by this file on perf-w6/meter (e95f90d plus the meter): { body: 106045, gzip: 4260 }. N is about 27% less:
        // no other member's Discord id, notes, probation, clearance, reputation or RSI pair, and no deleted mark or watermark. N
        // became { body: 51122, gzip: 2651 }, was { body: 77722, gzip: 3104 } (each member's unit is its id and name). 16.0.7: N
        // is now 20 bytes a member less (no job title, which no screen shows).
        expect(n).toEqual({ body: 50322, gzip: 2634 });
        // The old select, read here through the same reader, reads exactly M: the frozen string is the base's select.
        const mark2 = h.fake.calls.length;
        await oldRosterFor(viewer);
        expect(rosterBytes(mark2)).toEqual({ body: 106045, gzip: 4260 });
    });

    it('reads N bytes, was M: an Admin\'s 40-member roster (every gated column but the five self-only settings)', async () => {
        const viewer = await viewerOf(1);
        const mark = h.fake.calls.length;
        await rosterFor(viewer);
        // M, measured by this file on perf-w6/meter: { body: 106045, gzip: 4260 } (every viewer read the same select).
        // { body: 71434, gzip: 3638 }, was { body: 98034, gzip: 4049 }. 16.0.7: the job title gone as well.
        expect(rosterBytes(mark)).toEqual({ body: 70634, gzip: 3609 });
    });
});

// A member's unit is its id and name on every users read (lib/db/users.ts MEMBER_UNIT_EMBED, lib/db/mappers.ts
// toMemberUnit). User['unit'] is typed to those two, so the full program proves no reader reads more. The figures below are
// "N, was M": M measured by this same file on 56f7ccb (the twelve-column embed).
describe('The member\'s unit is its id and name', () => {
    const SELECTS: Array<[string, string]> = [
        ['the detail select', users.USER_SELECT_QUERY],
        ['the list select', users.USER_LIST_SELECT_QUERY],
        ['the session select', users.USER_SESSION_SELECT_QUERY],
        ['the re-check select', users.USER_LIVE_RECHECK_QUERY],
        ['the re-check select with its role', users.USER_LIVE_RECHECK_ROLE_QUERY],
        ['the roster select', users.ROSTER_SELECT],
    ];
    it.each(SELECTS)('%s embeds the unit by id and name alone', (_name, select) => {
        expect(select).toContain('unit:units!unit_id(id, name),');
        expect(select).not.toMatch(/parent_unit_id|logo_url|banner_url|motto|has_radio_channel|linked_channel_id|is_restricted|leader_id/);
    });

    it('the roster sends each member\'s unit as its id and name, in the same statements (N, was M)', async () => {
        const viewer = await viewerOf(4);
        const mark = h.fake.calls.length;
        const after = await rosterFor(viewer);
        // The same statements, one for one: the select string is all that changed. 19, was 19 on 56f7ccb.
        expect(h.fake.calls.length - mark).toBe(19);
        for (const u of after.users) expect(u.unit).toEqual({ id: u.id % 6, name: `Unit ${u.id % 6}` });
        // The wire's units (the roster after its strip, as JSON): 1,001 B, was 25,401 B under toUnit's whole unit.
        expect(Buffer.byteLength(JSON.stringify(after.users.map((u) => u.unit)))).toBe(1001);
    });

    it('the session read and the member\'s own record read N bytes, was M, in one statement each', async () => {
        const read = async (projection: 'session' | 'full') => {
            const mark = h.fake.calls.length;
            const u = projection === 'session' ? await users.getUserById(2, ORG, false, undefined, 'session') : await users.getUserById(2, ORG);
            const m = meterOf(h.fake, { from: mark });
            expect(m.total.calls).toBe(1);
            expect(u?.unit).toEqual({ id: 2, name: 'Unit 2' });
            return { body: m.total.body, gzip: m.total.gzip };
        };
        // Was { session: { body: 3546, gzip: 999 }, full: { body: 4073, gzip: 1111 } } on 56f7ccb.
        expect({ session: await read('session'), full: await read('full') }).toEqual({ session: { body: 2921, gzip: 890 }, full: { body: 3448, gzip: 1005 } });
    });
});
