import { GONE_ACTIONS } from '../lib/link/gone';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// =============================================================================
// Reputation is never set by hand.
// =============================================================================
// `admin:adjust_rep` is RETIRED with its UI: no permission-map entry, no handler, and the REAL dispatcher answers it as an
// unknown action (400 "Invalid action") before any writer could run, whatever the caller holds, the old
// `admin:user:adjust_reputation` included. The affiliate flag stays (its two actions keep their gate). VIP came back beside
// the band as a hand-set flag.
//
// The three v15 order reads are retired the same way. `gov:list_orders`, `gov:get_order` and
// `gov:get_my_issuing_positions` have no map entry and no handler; every page reads its own strict subset (gov_orders,
// gov_order, gov_citizen) and the bell's "A new order applies to you" reads `gov_citizen&part=changed`. They are retired
// for good: a tab still open on a build that predates this answer gets 400 "Invalid action" until it reloads.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    calls: [] as Array<[string, unknown[]]>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    const spy = (name: string) => async (...args: unknown[]) => { h.calls.push([name, args]); return { ok: true }; };
    return {
        isClientCaller: async () => false,
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        getFullOperationDetails: async () => null,
        isGovernmentEnabled: async () => true,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        // The writers the retired actions used to reach, and the affiliate ones that stay — as spies.
        adjustClientReputation: spy('adjustClientReputation'),
        adminAdjustUserReputation: spy('adminAdjustUserReputation'),
        toggleUserVipStatus: spy('toggleUserVipStatus'),
        bulkSetUsersVip: spy('bulkSetUsersVip'),
        toggleUserAffiliateStatus: spy('toggleUserAffiliateStatus'),
        bulkSetUsersAffiliate: spy('bulkSetUsersAffiliate'),
        // The asks queue Sign-off reads (its gate pinned below).
        listEnrollmentRequests: spy('listEnrollmentRequests'),
    };
});

const services = (await import('../api/services')).default;
const { fullPermissionMap, perUserActionLimiter, RETIRED_ACTION_WORDS, INTEL_RETIRED_WORDS, CAUTION_RETIRED_WORDS, FEEDS_RETIRED_WORDS, PEOPLE_OPS_RETIRED_WORDS, CONDUCT_RETIRED_WORDS, BAN_APPEALS_RETIRED_WORDS, ALLIANCE_RETIRED_WORDS, ALLIANCES_RETIRED_WORDS, MARKETPLACE_RETIRED_WORDS, MARKETPLACE_LIVE_WORK_ACTIONS, FLEET_RETIRED_WORDS, OPERATIONS_BOARD_RETIRED_WORDS, BOARD_CHANNEL_RETIRED_WORDS, GOVERNMENT_RETIRED_WORDS } = await import('../api/services');
const { operationActions } = await import('../api/actions/operations');
const { fleetActions } = await import('../api/actions/fleet');
const { hrActions } = await import('../api/actions/hr');
const { banActions } = await import('../api/actions/bans');
// The v15 appeal list and review.
const RETIRED_BAN_APPEALS = ['ban:review_appeal', 'ban:list_appeals'] as const;
// The People Ops names retired with words (their dispatch: tests/peopleOpsClientBelt.test.ts). user:submit_application,
// whose two senders (the v15 clearance and prospect modals) are gone. hr:save_interview, the v15 sheet's one save
// (Conduct works per answer and completes on the v16 writers). The v15 application file's six went with it (sorted: the
// parity below compares in order). 16.0.6: user:apply_job, outside every People Ops gate and sent by no screen (hr:apply
// files in its place). 16.0.9: the one-call transfer, the protocol read and the three position writes, each replaced.
const RETIRED_PEOPLE_OPS = [
    'hr:add_log', 'hr:apply_job', 'hr:assign_recruiter', 'hr:create_position', 'hr:delete_application', 'hr:delete_position',
    'hr:get_application_logs', 'hr:get_my_interviews', 'hr:get_template_details', 'hr:process_job_approval', 'hr:process_transfer',
    'hr:save_interview', 'hr:update_app_status', 'hr:update_position', 'user:apply_job', 'user:submit_application',
] as const;
const { intelActions } = await import('../api/actions/intel');
const { allianceActions } = await import('../api/actions/alliances');
const { adminActions } = await import('../api/actions/admin');
const { governmentActions } = await import('../api/actions/government');
const { consoleActions } = await import('../api/actions/console');
const { SUBSET_REQUIRED_PERMISSION } = await import('../api/query');
// The v15 Academy reads, retired with words once no mounted screen sends them (list_enrollment_requests stays: Sign-off
// mounts the v15 request queue).
const { academyActions } = await import('../api/actions/academy');
const { ACADEMY_RETIRED_WORDS } = await import('../lib/academy');
const RETIRED_ACADEMY = [
    'academy:get_course', 'academy:get_session', 'academy:get_enrollment', 'academy:get_catalog_course', 'academy:list_recommended',
    'academy:report_certification_holders', 'academy:report_completions', 'academy:report_course_activity', 'academy:report_member_transcript',
    // 16.0.9: the one-at-a-time twins of add_course_instructors and recommend_enrollments_bulk.
    'academy:add_course_instructor', 'academy:recommend_certification',
] as const;
// 16.0.9: the wizard reads gov_restructure_preview and holds the founding list itself.
const RETIRED_GOV_WORDS = ['gov:get_templates', 'gov:preview_restructure'] as const;

// v15's Marketplace reads and its whole-contract delivery, retired once no mounted screen sends them (the owner's Edit opens
// from the listing read).
const { marketplaceActions } = await import('../api/actions/marketplace');
const RETIRED_MARKETPLACE = [
    'marketplace:browse', 'marketplace:get_listing', 'marketplace:get_rep', 'marketplace:get_profile', 'marketplace:my_contracts',
    'marketplace:get_contract', 'marketplace:get_contract_ratings', 'marketplace:get_milestones', 'marketplace:mark_delivered',
] as const;

const RETIRED = ['admin:adjust_rep'] as const;
const RETIRED_GOV = ['gov:list_orders', 'gov:get_order', 'gov:get_my_issuing_positions'] as const;
const ORG = 'org-1';
const EVERYTHING = ['admin:user:adjust_reputation', 'admin:user:update', 'admin:user:update_role', 'admin:access', 'admin:view:clients', 'gov:view', 'gov:participate', 'gov:manage', 'gov:admin', 'gov:electoral_officer'];

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.user = { id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Admin', permissions: EVERYTHING, tokensValidFrom: null };
    h.calls = [];
    perUserActionLimiter._reset();
});

describe('the retired action is gone', () => {
    it.each(RETIRED)('%s: no permission-map entry and no handler', (action) => {
        expect(fullPermissionMap[action]).toBeUndefined();
        expect((adminActions as Record<string, unknown>)[action]).toBeUndefined();
    });

    it.each(RETIRED)('%s: the dispatcher answers 400 "Invalid action" to a caller holding everything, and no writer runs', async (action) => {
        const res = await dispatch(action, { targetUserId: 9, targetUserIds: [9], newReputation: 99, reason: 'r', value: true });
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe('Invalid action');
        expect(h.calls).toEqual([]);
    });

    it.each(RETIRED_GOV)('%s: no permission-map entry and no Government handler', (action) => {
        expect(fullPermissionMap[action]).toBeUndefined();
        expect((governmentActions as Record<string, unknown>)[action]).toBeUndefined();
    });

    it.each(RETIRED_GOV)('%s: a stale tab is answered 400 "Invalid action" with Government on and every gov: permission held, nothing read', async (action) => {
        const res = await dispatch(action, { orderId: 'aaaaaaaa-0000-4000-8000-000000000001' });
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toBe('Invalid action');
        expect(h.calls).toEqual([]);
    });

    it('the order writers stay (vacuity: the retirement took only the reads)', () => {
        for (const kept of ['gov:create_order', 'gov:update_order', 'gov:revoke_order', 'gov:delete_order']) {
            expect(fullPermissionMap[kept]).toBe('gov:view');
            expect(typeof (governmentActions as Record<string, unknown>)[kept]).toBe('function');
        }
    });

    it('the affiliate flag stays: both of its actions keep their gate and reach their writers', async () => {
        expect(fullPermissionMap['admin:toggle_affiliate']).toBe('admin:user:update');
        expect(fullPermissionMap['admin:bulk_set_affiliate']).toBe('admin:user:update');
        const one = await dispatch('admin:toggle_affiliate', { targetUserId: 9 });
        expect(one.statusCode).toBe(200);
        const bulk = await dispatch('admin:bulk_set_affiliate', { targetUserIds: [9], value: true });
        expect(bulk.statusCode).toBe(200);
        expect(h.calls.map(([n]) => n)).toEqual(['toggleUserAffiliateStatus', 'bulkSetUsersAffiliate']);
    });
});

// =============================================================================
// Intelligence's v15 names retire WITH WORDS
// =============================================================================
// Every `warrant:` action (caution notes are advisories in Intelligence now), the v15 Intelligence reads, `alliance:
// get_dossier` (an Intelligence dossier read outside the module switch, caution notes included) and the `admin:` partner
// feed actions (moved into `intel:` behind the switch) have no map entry and no handler. The dispatcher answers each, after
// auth and before any gate, with ITS FAMILY'S WORDS (400, code RETIRED_ACTION), whatever the caller holds: a stale tab is
// told what happened, never a bare "Invalid action" and never []. The v15 screens that still send some of them are deleted
// by the screen lanes; until then they read these words.
describe('The retired Intelligence names answer their words', () => {
    const MEGA = [...EVERYTHING, 'intel:view', 'intel:create', 'intel:verify', 'intel:manage', 'warrant:view', 'warrant:create', 'warrant:manage', 'alliance:view'];
    // What only hosted does between two orgs has words of its own: tests/partnerLinkGates.test.ts.
    const NAMES = Object.keys(RETIRED_ACTION_WORDS).filter((n) => GONE_ACTIONS[n] === undefined);

    it('the families, each in words', () => {
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] !== PEOPLE_OPS_RETIRED_WORDS).length).toBe(60);
        // 16.0.9: the setup wizard's two v15 reads, in Government's words.
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === GOVERNMENT_RETIRED_WORDS).sort()).toEqual([...RETIRED_GOV_WORDS]);
        expect(GOVERNMENT_RETIRED_WORDS).toBe('Government was updated. Reload to see it.');
        // The board's Supabase channel grant; the board reads its own stream from our server.
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === BOARD_CHANNEL_RETIRED_WORDS)).toEqual(['operation:get_board_channel']);
        // The Operations sweep: v15's whole-board save, which deleted every mark it was not sent (the board writes one mark at a time).
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === OPERATIONS_BOARD_RETIRED_WORDS)).toEqual(['operation:save_board']);
        expect(OPERATIONS_BOARD_RETIRED_WORDS).toBe('The board saves each mark as it is drawn now. Reload to see it.');
        // v15's bulk delete of hulls, in Fleet's words (Retire several archives them).
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === FLEET_RETIRED_WORDS)).toEqual(['fleet:remove_ships']);
        expect(FLEET_RETIRED_WORDS).toBe('Ships are retired now, not deleted: use Retire several in My hangar. Reload to see it.');
        // The nine v15 Marketplace names, in the Marketplace's words.
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === MARKETPLACE_RETIRED_WORDS).sort()).toEqual([...RETIRED_MARKETPLACE].sort());
        expect(MARKETPLACE_RETIRED_WORDS).toBe('The Marketplace was updated. Reload to see it.');
        // The v15 Academy names, in the Academy's words.
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === ACADEMY_RETIRED_WORDS).sort()).toEqual([...RETIRED_ACADEMY].sort());
        expect(ACADEMY_RETIRED_WORDS).toBe('The Academy has been updated. Reload the page.');
        // The health rating, in its own words (the reading replaces it).
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === ALLIANCE_RETIRED_WORDS)).toEqual(['alliance:set_health']);
        // The v15 Alliances reads and cancel, in Alliances' words (their screens read the v16 subsets).
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === ALLIANCES_RETIRED_WORDS).sort()).toEqual([
            'alliance:cancel_request', 'alliance:get_alliances', 'alliance:get_conversations', 'alliance:get_directory', 'alliance:get_messages', 'alliance:get_timeline',
        ]);
        expect(ALLIANCES_RETIRED_WORDS).toBe('Alliances was updated. Reload to see it.');
        // The appeal pair, in its own words.
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === BAN_APPEALS_RETIRED_WORDS).sort()).toEqual([...RETIRED_BAN_APPEALS].sort());
        // The conduct delete, retired into admin:withdraw_conduct_entry (Manage sends that now).
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === CONDUCT_RETIRED_WORDS)).toEqual(['admin:delete_conduct_entry']);
        expect(NAMES.filter((n) => RETIRED_ACTION_WORDS[n] === PEOPLE_OPS_RETIRED_WORDS).sort()).toEqual([...RETIRED_PEOPLE_OPS]);
        expect(NAMES.filter((n) => n.startsWith('warrant:')).every((n) => RETIRED_ACTION_WORDS[n] === CAUTION_RETIRED_WORDS)).toBe(true);
        expect(['intel:list', 'intel:get_dossier', 'intel:get_reports', 'intel:get_recent', 'intel:hub_stats', 'intel:get_stats', 'intel:get_bulletins', 'intel:update_affiliation', 'alliance:get_dossier']
            .every((n) => RETIRED_ACTION_WORDS[n] === INTEL_RETIRED_WORDS)).toBe(true);
        // intel:deduplicate retired with the review (v15's dedupe deleted members' encounters and accepted reports): feeds' words.
        expect(['admin:get_trusted_feeds', 'admin:add_trusted_feed', 'admin:update_trusted_feed', 'admin:delete_trusted_feed', 'admin:deduplicate_intel', 'intel:deduplicate']
            .every((n) => RETIRED_ACTION_WORDS[n] === FEEDS_RETIRED_WORDS)).toBe(true);
        expect(['admin:sync_warrants_to_reports', 'admin:deduplicate_warrants'].every((n) => RETIRED_ACTION_WORDS[n] === CAUTION_RETIRED_WORDS)).toBe(true);
    });

    it.each(NAMES)('%s: no permission-map entry and no handler', (action) => {
        expect(fullPermissionMap[action]).toBeUndefined();
        expect(Object.hasOwn(intelActions, action)).toBe(false);
        expect(Object.hasOwn(adminActions, action)).toBe(false);
        expect(Object.hasOwn(allianceActions, action)).toBe(false);
        expect(Object.hasOwn(hrActions, action)).toBe(false);
        expect(Object.hasOwn(banActions, action)).toBe(false);
        expect(Object.hasOwn(academyActions, action)).toBe(false);
        expect(Object.hasOwn(marketplaceActions, action)).toBe(false);
        expect(Object.hasOwn(fleetActions, action)).toBe(false);
        expect(Object.hasOwn(operationActions, action)).toBe(false);
        expect(Object.hasOwn(governmentActions, action)).toBe(false);
    });

    it('16.0.9: what replaced each retired name is live at the same gate (vacuity: the retirement took only the old names)', () => {
        const all = { ...hrActions, ...academyActions, ...governmentActions, ...consoleActions } as Record<string, unknown>;
        for (const [kept, perm] of [
            ['hr:answer_transfer_for_lead', 'hr:manager'], ['hr:post_transfer', 'hr:manager'],
            ['admin:create_position', 'hr:manage:positions'], ['admin:update_position', 'hr:manage:positions'], ['admin:delete_position', 'hr:manage:positions'],
            ['academy:add_course_instructors', 'academy:instruct'], ['academy:recommend_enrollments_bulk', 'academy:instruct'], ['gov:apply_template', 'gov:admin'],
        ] as const) {
            expect(fullPermissionMap[kept], kept).toBe(perm);
            expect(typeof all[kept], kept).toBe('function');
        }
        expect(SUBSET_REQUIRED_PERMISSION.gov_restructure_preview).toBe('gov:admin');
    });

    it('No retired Marketplace name is live work, and the acts beside them stay (vacuity: the retirement took only the old names)', () => {
        for (const action of RETIRED_MARKETPLACE) expect(MARKETPLACE_LIVE_WORK_ACTIONS, action).not.toContain(action);
        for (const [kept, perm] of [['marketplace:shelf', 'marketplace:view'], ['marketplace:listing', 'marketplace:view'], ['marketplace:trader_record', 'marketplace:view'], ['marketplace:contracts', 'marketplace:contract'], ['marketplace:contract_page', 'marketplace:contract'], ['marketplace:deliver_stage', 'marketplace:contract'], ['marketplace:get_categories', 'marketplace:view']] as const) {
            expect(fullPermissionMap[kept]).toBe(perm);
            expect(typeof (marketplaceActions as Record<string, unknown>)[kept]).toBe('function');
        }
    });

    it('the Academy\'s asks queue stays live (Sign-off mounts it), and the writers beside the retired reads stay', () => {
        for (const [kept, perm] of [['academy:list_enrollment_requests', 'academy:manage'], ['academy:update_lesson', 'academy:instruct'], ['academy:mark_lesson', 'academy:view']] as const) {
            expect(fullPermissionMap[kept]).toBe(perm);
            expect(typeof (academyActions as Record<string, unknown>)[kept]).toBe('function');
        }
    });

    it('the asks queue (every pending ask in the org) is a Learning Manager\'s: an instructor is refused before it is read', async () => {
        h.user = { ...h.user, permissions: ['academy:view', 'academy:instruct'] };
        const refused = await dispatch('academy:list_enrollment_requests');
        expect(refused.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
        h.user = { ...h.user, permissions: ['academy:view', 'academy:instruct', 'academy:manage'] };
        const read = await dispatch('academy:list_enrollment_requests');
        expect(read.statusCode).toBe(200);
        expect(h.calls).toEqual([['listEnrollmentRequests', [ORG]]]);
    });

    it.each(NAMES)('%s: 400 in its family\'s words to a caller holding everything, nothing run', async (action) => {
        h.user = { ...h.user, permissions: [...MEGA, 'academy:view', 'academy:instruct', 'academy:manage'] };
        const res = await dispatch(action, { warrantId: 'aaaaaaaa-0000-4000-8000-000000000001', targetId: 'X', feedId: 'f', reportIds: [] });
        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ success: false, code: 'RETIRED_ACTION', message: RETIRED_ACTION_WORDS[action] });
        expect(h.calls).toEqual([]);
    });

    it('the moved names are live under intel: (vacuity: the retirement took only the old names)', () => {
        for (const [kept, perm] of [['intel:add_feed', 'intel:manage'], ['intel:update_feed', 'intel:manage'], ['intel:delete_feed', 'intel:manage'], ['intel:issue_advisory', 'warrant:create'], ['intel:rescind_advisory', 'warrant:manage'], ['intel:add_advisory_note', 'warrant:manage']] as const) {
            expect(fullPermissionMap[kept]).toBe(perm);
            expect(typeof (intelActions as Record<string, unknown>)[kept]).toBe('function');
        }
    });
});


describe('no client code calls it, and nothing draws an adjust control', () => {
    const repo = path.resolve(__dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
            if (name === 'node_modules' || name.startsWith('.')) continue;
            const p = path.join(dir, name);
            if (statSync(p).isDirectory()) walk(p);
            else if (/\.(tsx?|mjs)$/.test(name)) files.push(p);
        }
    };
    for (const d of ['components', 'contexts', 'hooks', 'services', 'lib']) walk(path.join(repo, d));

    it('vacuity: the walk found the client code', () => {
        expect(files.length).toBeGreaterThan(300);
    });

    it.each([...RETIRED, ...RETIRED_GOV])('no file sends %s', (action) => {
        const hits = files.filter((f) => readFileSync(f, 'utf8').includes(`'${action}'`));
        expect(hits.map((f) => path.relative(repo, f))).toEqual([]);
    });

    // Retired only because nothing sends them (the vision rule); any quoting. The v15 dossier's two reads (the HR case
    // file sent the first until it moved onto the screening panel, now the case file's own; the v15 file itself
    // retired).
    it.each([...RETIRED_PEOPLE_OPS, ...RETIRED_BAN_APPEALS, ...RETIRED_MARKETPLACE, ...RETIRED_GOV_WORDS, 'academy:add_course_instructor', 'academy:recommend_certification', 'intel:get_dossier', 'alliance:get_dossier'])('no file sends %s', (action) => {
        const hits = files.filter((f) => { const s = readFileSync(f, 'utf8'); return [`'${action}'`, `"${action}"`, `\`${action}\``].some((q) => s.includes(q)); });
        expect(hits.map((f) => path.relative(repo, f))).toEqual([]);
    });

    it('the adjust-reputation modal and its opener are gone', () => {
        const ui = files.filter((f) => f.includes(`${path.sep}components${path.sep}`) || f.includes(`${path.sep}contexts${path.sep}`));
        expect(ui.filter((f) => /AdjustReputation|adjustUserReputation/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(repo, f))).toEqual([]);
    });
});
