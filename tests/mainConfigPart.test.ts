// @vitest-environment node
// What a settings or module-switch save moves, read by every tab of the org on settings_update and features_update instead
// of the whole of `main`.
//
// Measured here, on the repo's fakePostgrest (no network), at 300 and 1,000 members: the statements, the rows the database
// hands back and the answer's bytes of the whole `main` against its config part. Before (realtime-herd mainHerd.json): one
// settings save at 200 tabs was 200 whole `main`s, roster included (1,000 members: 26 statements, 3.15 MB from the
// database, 1.18 MB answer). After: the config part, no roster and no lists.
//
// And it is `main` through every gate: the same refusals, the same projections (the Client's orgMeta, the settings
// allowlist, the secrets strip), and the same orgMeta, duty and settings as the whole (one reading, lib/db.ts orgMetaOf). A
// part it does not know is refused in words after the gates, never read.
//
// Mutation-proved: getMainConfigState given the roster (users ride the part: three cases fail).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import { mockRes } from './fixtures/maintenanceDispatcher';
import type { FakePostgrest } from './helpers/fakePostgrest';
import { MEMBER_DEFAULT_PERMS } from '../lib/db/seeder';

const ORG = '11111111-1111-4111-8111-111111111111';
const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4 };
const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest, ctx: null as any, viewerId: 5 }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx, contextForOrg: async () => h.ctx }));
vi.mock('../lib/maintenanceAdmin', async (o) => ({ ...(await o<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/auth', async (o) => ({ ...(await o<object>()), verifyToken: () => ({ userId: h.viewerId, memberCreatedAt: '2026-01-01T00:00:00Z' }), tokenIssuedAt: () => new Date(0) }));

const { cache } = await import('../lib/cache');
const query = (await import('../api/query')).default;

const role = (id: number, name: string, perms: readonly string[]) => ({ id, name, description: `${name} role.`, role_permissions: perms.map((p) => ({ permission: { name: p } })) });
const rank = { id: 7, name: 'Lieutenant Commander', icon_url: '/media/rank-5.png', sort_order: 5 };
const unit = { id: 3, name: 'Second Squadron', parent_unit_id: 1, sort_order: 2, leader_id: 9, logo_url: null, banner_url: null, motto: 'Ever onward', description: 'A flying squadron.', has_radio_channel: true, linked_channel_id: null, is_restricted: false };

function seed(n: number, opts: { clientViewer?: boolean; banned?: boolean } = {}) {
    const users: any[] = [];
    for (let i = 0; i < n; i++) {
        const isViewer = i === 0;
        const roleId = isViewer && opts.clientViewer ? ROLE.client : ROLE.member;
        users.push({
            id: i + 5, organization_id: ORG, created_at: '2026-01-01T00:00:00Z', discord_id: String(300000000000000000n + BigInt(i)), name: `Member${i}`,
            avatar_url: `https://cdn.discordapp.com/avatars/${300000000000000000n + BigInt(i)}/a_0123456789abcdef0123456789abcdef.png`,
            rsi_handle: `Handle_${i}`, reputation: 10, role_id: roleId, rank_id: 7, unit_id: 3, clearance_level_id: null, job_title: 'Pilot', is_duty: false,
            admin_notes: null, personnel_notes: null, voice_channel_name: null, deleted_at: null, rsi_handle_pending: null, rsi_verification_code: null,
            probation_start: null, probation_end: null, display_name: null, timezone: 'Europe/London', date_format: null, is_affiliate: false, is_vip: false,
            tenure_start_date: '2026-01-01', tokens_valid_from: null, departed_at: null, clearance_reviewed_at: null,
            role: roleId === ROLE.client ? role(ROLE.client, 'Client', ['request:create']) : role(ROLE.member, 'Member', MEMBER_DEFAULT_PERMS),
            rank, unit, holdings: [], clearance_level: null,
            specializations: [{ specialization: { id: 1, name: 'Combat', description: 'Fighters', icon: 'fa-crosshairs', image_url: null } }],
            certifications: [{ certification: { id: 1 } }], commendations: [{ commendation: { id: 1 } }],
            profile: { callsign: `CS${i}` },
        });
    }
    h.fake.tables = {
        // `grants`: the roster's roles, read once with their grants (lib/db/users.ts ROSTER_ROLE_GRANTS_SELECT): no role answered, no roster.
        roles: Object.entries(ROLE).map(([name, id]) => ({
            id, organization_id: ORG, name: name[0].toUpperCase() + name.slice(1), is_system: true,
            grants: (id === ROLE.client ? ['request:create'] : id === ROLE.member ? MEMBER_DEFAULT_PERMS : []).map((p) => ({ permission: { name: p } })),
        })),
        users,
        organizations: [{ id: ORG, suspended_at: null, over_cap_grace_until: null, member_count: n, pricing_tier: 'free', subscription_status: 'active', features: { marketplace: { enabled: true } } }],
        pricing_tiers: [{ tier_name: 'free', max_members: 100000, is_active: true }],
        settings: [
            { organization_id: ORG, key: 'brandingConfig', value: { name: 'Lyra', dutyMode: 'availability' } },
            { organization_id: ORG, key: 'discordConfig', value: { clientId: 'discord-client', guildId: '9' } },
            { organization_id: ORG, key: 'fleetConfig', value: { claimDays: 14 } },
        ],
        duty_shifts: [],
        organization_bans: opts.banned ? [{ id: 'b0000000-0000-4000-8000-000000000001', organization_id: ORG, user_id: 5, discord_id: null, reason: 'x', expires_at: null, created_at: '2026-01-01T00:00:00Z', revoked_at: null, lifted_at: null }] : [],
    };
}

async function read(q: Record<string, unknown>) {
    const res = mockRes();
    h.fake.calls = [];
    cache.clear();
    await query({ method: 'GET', query: { target: 'state', subset: 'main', ...q }, headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org' } } as never, res);
    const calls = [...h.fake.calls];
    const body = res.body as Record<string, unknown>;
    const json = JSON.stringify(body ?? null);
    return {
        status: res.statusCode as number,
        body,
        statements: calls.length,
        dbBytes: calls.reduce((a, c) => a + (c.rows ? Buffer.byteLength(JSON.stringify(c.rows)) : 0), 0),
        usersStatements: calls.filter((c) => c.table === 'users').length,
        bytes: Buffer.byteLength(json),
        gzip: gzipSync(json).length,
    };
}

const LIST_KEYS = ['ranks', 'units', 'roles', 'locations', 'specializationTags', 'certifications', 'commendations', 'radioChannels', 'serviceTypes', 'securityClearances', 'limitingMarkers'];

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'o', slug: 'org' };
    h.viewerId = 5;
    h.fake.reset();
});

describe('measured: the config part against the whole main', () => {
    for (const n of [300, 1000]) {
        it(`at ${n} members: no roster, far fewer bytes, fewer statements`, async () => {
            seed(n);
            const whole = await read({});
            const part = await read({ part: 'config' });
            expect(whole.status).toBe(200);
            expect(part.status).toBe(200);
            process.stdout.write(`[perf T2] main at ${n}: whole ${whole.statements} statements, ${whole.dbBytes} B from the database, ${whole.bytes} B answer (${whole.gzip} gz); config part ${part.statements} statements, ${part.dbBytes} B from the database, ${part.bytes} B answer (${part.gzip} gz)\n`);
            expect(Array.isArray(whole.body.users)).toBe(true);
            expect(part.usersStatements).toBeLessThan(whole.usersStatements);
            expect(part.statements).toBeLessThan(whole.statements);
            expect(part.dbBytes * 20).toBeLessThan(whole.dbBytes);
            expect(part.bytes * 20).toBeLessThan(whole.bytes);
            // Flat in the org's size: the part reads no member row.
            expect(part.bytes).toBeLessThan(4_000);
        });
    }
});

describe('what the config part carries', () => {
    it('the settings, the switches, the duty reading and the build: never the roster, its meta, rosterUnread or a list', async () => {
        seed(40);
        const { body } = await read({ part: 'config' });
        for (const k of ['users', 'usersMeta', 'rosterUnread', ...LIST_KEYS]) expect(body, k).not.toHaveProperty(k);
        expect(body.brandingConfig).toEqual({ name: 'Lyra', dutyMode: 'availability' });
        expect(body.fleetConfig).toEqual({ claimDays: 14 });
        expect((body.orgMeta as { features: unknown }).features).toEqual({ marketplace: { enabled: true } });
        expect(body).toHaveProperty('duty');
        expect(body).toHaveProperty('buildVersion');
    });

    it('one reading with the whole: the same orgMeta, duty, notices and settings keys (no list or roster key on the part)', async () => {
        seed(40);
        const whole = (await read({})).body;
        const part = (await read({ part: 'config' })).body;
        const notRosterOrList = (b: Record<string, unknown>) => Object.keys(b).filter((k) => !['users', 'usersMeta', ...LIST_KEYS].includes(k)).sort();
        expect(notRosterOrList(part)).toEqual(notRosterOrList(whole));
        for (const k of notRosterOrList(whole)) expect(part[k], k).toEqual(whole[k]);
    });

    it('a Client reads it under the Client projection, as the whole: no plan facts, no roster', async () => {
        seed(40, { clientViewer: true });
        const whole = (await read({})).body;
        const part = (await read({ part: 'config' })).body;
        expect(whole).not.toHaveProperty('users');
        expect(part.orgMeta).toEqual(whole.orgMeta);
        for (const k of ['pricingTier', 'subscriptionStatus', 'memberLimit', 'gracePeriodEndsAt']) expect(part.orgMeta as object, k).not.toHaveProperty(k);
        expect(part.discordConfig).toEqual(whole.discordConfig);
    });
});

describe('the config part is `main` through every gate', () => {
    it('a banned member is refused alike, before any part is judged (an unknown part included)', async () => {
        seed(10, { banned: true });
        const whole = await read({});
        expect(whole.status).toBe(403);
        expect(await read({ part: 'config' })).toMatchObject({ status: whole.status, body: whole.body });
        expect(await read({ part: 'roster' })).toMatchObject({ status: whole.status, body: whole.body });
    });

    it('a member of another org is refused alike', async () => {
        seed(10);
        h.ctx = { type: 'TENANT', organizationId: '22222222-2222-4222-8222-222222222222', ownerId: 'o', slug: 'other' };
        const whole = await read({});
        expect(whole.status).toBe(403);
        expect(await read({ part: 'config' })).toMatchObject({ status: whole.status, body: whole.body });
    });

    it('an unknown part, or the part twice, is refused in words and reads nothing past the gates', async () => {
        seed(10);
        for (const part of ['roster', '', ['config', 'config']]) {
            const r = await read({ part });
            expect(r.status).toBe(400);
            expect(r.body).toEqual({ message: 'Invalid part' });
            expect(r.usersStatements).toBeLessThanOrEqual(1);
        }
    });
});
