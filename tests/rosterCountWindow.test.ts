import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';
import { meterOf } from './helpers/egressMeter';

// =============================================================================
// The wiki's reader counts (lib/db/wikiClassify.ts, lib/db/wikiReading.ts) read the roster's window for what they count by and
// nothing else: readRosterCountWindow (lib/db/users.ts, ROSTER_COUNT_SELECT), each live member's id, org, role id and
// clearance as it reads, under the roster's own row set (`roles!inner`), filters, paging, cap and meta. The roles' grants are
// not read (one statement fewer per count), nor the record's embeds, the unit, the rank or the callsign.
//
// Run for real on fakePostgrest in the meter's mode (`project` and `projectEmbeds`), 40 members across four roles of 12 to 260
// grants, one deleted, a lapsed clearance, and asserted.
//   - what a count reads is the same: each row's id, role id and clearance level as it reads, equal to readRosterWindow's,
//     and the meta equal, at the server's 1,000-row ceiling and at a ceiling that pages;
//   - statements N, was M: 3, was 4 (the page, the clearance floor, the lapse's fallback; was also the roles' grants), per
//     count, measured here against readRosterWindow, which is what both counts read on 56f7ccb;
//   - bytes N, was M: 9,115 B (545 gzipped), was 79,943 (4,760) for the 40-member org (the seed's units are their id and name
//     alone, so readRosterWindow reads the same bytes here on 56f7ccb).
// The one change in a failure: a grants read that fails no longer turns the count "unavailable" (that read is gone).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});

const users = await import('../lib/db/users');

const filler = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `module${Math.floor(i / 10)}:${tag}_perm_name_${i}`);
const LAPSED_ID = 13;
const DELETED_ID = 19;

function seed(): void {
    h.fake.reset();
    h.fake.project = true;
    h.fake.projectEmbeds = true;
    const roles = [1, 2, 3, 4].map((id) => {
        const grants = filler([12, 120, 180, 260][id - 1], `r${id}`).map((name) => ({ permission: { name } }));
        return { id, organization_id: ORG, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 1], description: 'A role', is_system: true, role_permissions: grants, grants };
    });
    const clearances = [0, 1, 2, 3, 4, 5].map((l) => ({ id: 100 + l, organization_id: ORG, level: l, name: `Level ${l}`, description: `Clearance level ${l}` }));
    const member = (g: number) => {
        const roleId = g > 36 ? 1 : g % 10 === 0 ? 3 : g === 1 ? 4 : 2;
        const level = g === LAPSED_ID ? 4 : g % 4;
        return {
            id: g, organization_id: ORG, created_at: '2026-01-01T00:00:00Z', discord_id: String(310000000000000000n + BigInt(g)), name: `Member ${g}`,
            avatar_url: `https://cdn.discordapp.com/avatars/${g}/abcdef0123456789.png`, rsi_handle: `handle_${g}`, reputation: g % 7,
            role_id: roleId, rank_id: g % 5, unit_id: g % 6, clearance_level_id: 100 + level, job_title: 'Pilot', is_duty: g % 3 === 0,
            admin_notes: g % 5 === 0 ? 'Staff note '.repeat(20) : null, personnel_notes: null, voice_channel_name: null, deleted_at: g === DELETED_ID ? '2026-10-01T00:00:00Z' : null,
            rsi_handle_pending: null, rsi_verification_code: null, probation_start: null, probation_end: null, display_name: null, timezone: 'Europe/London',
            date_format: 'DD/MM/YYYY', is_affiliate: false, is_vip: false, tenure_start_date: '2026-01-01T00:00:00Z', tokens_valid_from: null, departed_at: null,
            clearance_reviewed_at: g === LAPSED_ID ? '2024-01-01T00:00:00Z' : '2026-11-01T00:00:00Z',
            role: roles.find((r) => r.id === roleId),
            rank: { id: g % 5, name: `Rank ${g % 5}`, icon_url: `https://cdn.example.com/ranks/${g % 5}.png`, sort_order: g % 5 },
            unit: { id: g % 6, name: `Unit ${g % 6}` },
            holdings: [], clearance_level: clearances[level],
            specializations: [{ specialization: { id: g % 10, name: `Spec ${g % 10}`, description: 'A specialisation', icon: 'fa-star', image_url: null } }],
            certifications: [{ certification: { id: g % 20 } }], commendations: [], profile: g % 3 === 0 ? { callsign: `CS${g}` } : null,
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

/** What a count reads of a row: its id, its role id, and its clearance level as it reads. */
const counted = (rows: ReadonlyArray<unknown>) => (rows as Array<{ id: number; role_id: number | null; clearance_level?: { level?: number | null } | null }>)
    .map((r) => [r.id, r.role_id, r.clearance_level?.level ?? null]);

async function both() {
    const markOld = h.fake.calls.length;
    const old = await users.readRosterWindow(ORG);
    const oldCalls = h.fake.calls.slice(markOld);
    const markNew = h.fake.calls.length;
    const now = await users.readRosterCountWindow(ORG);
    const newCalls = h.fake.calls.slice(markNew);
    return { old, now, oldCalls, newCalls };
}

describe('The wiki\'s reader counts read the roster window\'s ids, role ids and clearances alone', () => {
    it('counts by the same rows: each id, role id and clearance as it reads, and the same meta', async () => {
        const { old, now } = await both();
        if (old.failed || now.failed) throw new Error('a window failed');
        expect(counted(now.rows)).toEqual(counted(old.rows));
        expect(now.meta).toEqual(old.meta);
        expect(now.rows).toHaveLength(39);
        expect(now.rows.map((r) => r.id)).not.toContain(DELETED_ID);
        // The lapsed level 4 reads as the fallback below it, in both.
        expect(counted(now.rows).find(([id]) => id === LAPSED_ID)).toEqual(counted(old.rows).find(([id]) => id === LAPSED_ID));
        expect(now.rows.find((r) => r.id === LAPSED_ID)?.clearance_level?.level).toBeLessThan(4);
    });

    it('pages as the roster does under a ceiling that cuts every page', async () => {
        h.fake.maxRows = 7;
        const { old, now } = await both();
        if (old.failed || now.failed) throw new Error('a window failed');
        expect(counted(now.rows)).toEqual(counted(old.rows));
        expect(now.meta).toEqual(old.meta);
    });

    it('statements N, was M: no grants read; bytes N, was M', async () => {
        const { oldCalls, newCalls } = await both();
        expect(oldCalls.map((c) => c.table)).toContain('roles');
        expect(newCalls.map((c) => c.table)).not.toContain('roles');
        // 3, was 4: the users page, the clearance floor and the lapse's fallback (was also the roles' grants, beside page 1).
        expect({ now: newCalls.map((c) => c.table), was: oldCalls.map((c) => c.table) })
            .toEqual({ now: ['users', 'release_notices', 'security_clearances'], was: ['roles', 'users', 'release_notices', 'security_clearances'] });
        const bytes = (calls: typeof oldCalls) => { const m = meterOf({ calls }); return [m.total.body, m.total.gzip]; };
        // 16.0.7: the roster window itself ("was") reads no job title now: 79943 before.
        expect({ now: bytes(newCalls), was: bytes(oldCalls) }).toEqual({ now: [9115, 545], was: [79163, 4748] });
    });

    it('the select names no column a count does not read', () => {
        expect(users.ROSTER_COUNT_SELECT).toBe('id, organization_id, role_id, clearance_reviewed_at, role:roles!inner(id), clearance_level:security_clearances(id, level, name, description)');
    });

    it('a page that fails is a failed window, never an empty one; a grants read that fails no longer touches the count', async () => {
        h.fake.failOn('users', 1);
        expect(await users.readRosterCountWindow(ORG)).toEqual({ failed: true });
        seed();
        h.fake.failOn('roles', 1);
        expect((await users.readRosterWindow(ORG)).failed).toBe(true);
        const now = await users.readRosterCountWindow(ORG);
        expect(now.failed).toBe(false);
    });
});
