import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// =============================================================================
// Academy — the Client boundary
// =============================================================================
// THE BUG: the Academy was gated on the org feature toggle alone. Its STAFF
// surfaces were behind academy:view, but the SELF-SERVICE half was deliberately
// mapped to `user:manage:self` — the pseudo-perm meaning "any authenticated
// session" — because the design note said members need no academy permission to
// use "My Academy". A Client is an authenticated session. So in any org with the
// module switched on, a client could read the whole published course catalogue,
// open any course, enrol themselves in an open session and tick lessons off. The
// read path had the mirror hole: `academy_my` was absent from
// SUBSET_REQUIRED_PERMISSION, so it was served to any org member.
//
// The Academy is the org's internal training programme — its curriculum, who is
// teaching, who is enrolled, who has been signed off. A client is not a member of
// the org being trained, so unlike Marketplace and Blueprints there is no
// `client_visible` sub-toggle: the denial is flat, and it is a ROLE check, not a
// permission check, because half the namespace is satisfied by any session.
//
// Three enforcement points, all pinned here:
//   1. the dispatcher   — CLIENT_DENIED_NAMESPACES (api/services.ts)
//   2. the read path    — SUBSET_DENIED_TO_CLIENTS (api/query.ts)
//   3. the db layer     — assignStudents refuses a client-tier student, so an
//                         instructor cannot push a course-title notification to
//                         someone who is then refused the course itself.

// ---------------------------------------------------------------------------
// 1. Dispatcher
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    audits: [] as any[],
    ran: [] as string[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
// The REAL db layer against the Academy row store, with the system Client role placeable or not.
const roles = vi.hoisted(() => ({ unplaced: false }));
vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    const placed = w.commonOverrides();
    return {
        ...(await importOriginal<typeof import('../lib/db/common')>()),
        ...placed,
        getSystemRoles: async () => (roles.unplaced ? {} : placed.getSystemRoles()),
    };
});
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/academyWorld');
    return { ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()), usersHoldingPermission: w.holdersOf, userHoldsPermission: w.holdsPermission };
});
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db', () => ({
    // The gate under test calls this; its own logic (system Client ROLE ID, with a
    // permission fallback) is unit-tested in tests/clientRoleLock.test.ts. Here we
    // only care that the gate consults it and acts on the answer.
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    // Academy IS enabled for this org — the point of the test is that the toggle
    // being on is not what decides whether a Client gets in.
    hasFeature: async () => true,
    // The dispatcher's feature gate reads isModuleOn (lib/modules.ts registry default) since.
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({ academy: { enabled: true } }),
    isGovernmentEnabled: async () => true,
    getFullOperationDetails: async () => null,
    findActiveBan: async () => null,
    // The enforcement gate reads this on every authed request and fails closed (503) when
    // it is missing — a clear org here keeps these cases about what they test.
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
}));
// Replace every REAL academy action with a spy of the same name. Built from the
// actual module so the dispatcher's Object.hasOwn(actions, action) lookup still
// resolves, and so a newly-added action is covered without touching this file.
// The gate is only proven if the handler never executes — not merely if the
// response is a 403.
vi.mock('../api/actions/academy', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../api/actions/academy')>();
    const spied: Record<string, unknown> = {};
    for (const name of Object.keys(actual.academyActions)) {
        spied[name] = async () => { h.ran.push(name); return { ok: true }; };
    }
    return { academyActions: spied };
});

const handler = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES, CLIENT_DENIED_ACTIONS } = await import('../api/services');
const { CONSOLE_ACTION_NAMES } = await import('../api/actions/console');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const CLIENT = { id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions: [], tokensValidFrom: null };
const MEMBER = { id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions: ['academy:view', 'academy:instruct', 'academy:manage'], tokensValidFrom: null };

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string) {
    const res = mockRes();
    await handler(
        { method: 'POST', body: { action, payload: {} }, headers: { cookie: 'myrsi_session=tok' } } as any,
        res,
    );
    return res;
}

const ACADEMY_ACTIONS = Object.keys(fullPermissionMap).filter(a => a.startsWith('academy:'));

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = { ...CLIENT };
    h.audits = [];
    h.ran = [];
});

describe('the dispatcher refuses a Client the entire academy namespace', () => {
    it('has academy actions to test (guards against an empty-loop pass)', () => {
        expect(ACADEMY_ACTIONS.length).toBeGreaterThan(20);
    });

    it('403s every academy:* action, and none of them run', async () => {
        for (const action of ACADEMY_ACTIONS) {
            const res = await dispatch(action);
            expect(res.statusCode, `${action} must be refused for a Client`).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });

    // THE ORIGINAL HOLE: these five self-service actions mapped to `user:manage:self`,
    // the pseudo-perm every authenticated session satisfies, so the permission block
    // below the gate waved a Client straight through. They now sit on academy:view,
    // the member baseline rung of the ladder — but the role denial above the
    // permission block is STILL what has to stop a Client. The Client role's
    // permission lock (updateRolePermissions) covers the tenant write path only;
    // pre-lock drift, the seeder, repairDatabase and direct SQL all bypass it, so the
    // denial must not depend on the grant being absent.
    //
    // So the test gets stronger rather than being retired: hand the Client the exact permission the action requires
    // and prove it changes nothing. (get_catalog_course and get_enrollment were two of the five; they are retired,
    // answered in words before any gate: tests/retiredClientActions.test.ts.)
    const SELF_SERVICE = [
        'academy:self_enroll',
        'academy:mark_lesson',
        'academy:withdraw_enrollment',
    ];

    it.each(SELF_SERVICE)('%s sits on academy:view, not the user:manage:self pseudo-perm', (action) => {
        expect(fullPermissionMap[action]).toBe('academy:view');
    });

    it.each(SELF_SERVICE)('%s is refused even when the Client HOLDS academy:view', async (action) => {
        h.user = { ...CLIENT, permissions: ['academy:view'] };
        const res = await dispatch(action);
        expect(res.statusCode).toBe(403);
        expect(h.ran).toEqual([]);
    });

    // The strongest form: every rung of the ladder ticked onto the Client role at
    // once. The denial is keyed on the system Client ROLE ID and runs above the
    // permission gate, so no combination of grants reaches a handler.
    it('no academy grant whatsoever lets a Client into the namespace', async () => {
        h.user = { ...CLIENT, permissions: ['academy:view', 'academy:instruct', 'academy:manage'] };
        for (const action of ACADEMY_ACTIONS) {
            const res = await dispatch(action);
            expect(res.statusCode, `${action} must be refused for a Client however it is granted`).toBe(403);
        }
        expect(h.ran).toEqual([]);
    });

    // No academy action may fall back to the pseudo-perm again: `user:manage:self` is
    // satisfied by any session, which is what made the role denial load-bearing in the
    // first place. The whole namespace must sit on real academy:* permissions.
    it('no academy action is mapped to the user:manage:self pseudo-perm', () => {
        const loose = ACADEMY_ACTIONS.filter(a => fullPermissionMap[a] === 'user:manage:self');
        expect(loose, `academy actions on the any-session pseudo-perm: ${loose.join(', ')}`).toEqual([]);
        for (const a of ACADEMY_ACTIONS) expect(fullPermissionMap[a]).toMatch(/^academy:(view|instruct|manage)$/);
    });

    it('audits the denial with ids only', async () => {
        await dispatch('academy:self_enroll');
        const rec = h.audits.filter(a => a.event === 'authz.client_namespace.denied');
        expect(rec).toHaveLength(1);
        expect(rec[0]).toMatchObject({ organizationId: ORG, actorUserId: 5, action: 'academy:self_enroll' });
    });

    it('lets a Member through untouched', async () => {
        h.user = { ...MEMBER };
        const res = await dispatch('academy:self_enroll');
        expect(res.statusCode).toBe(200);
        expect(h.ran).toEqual(['academy:self_enroll']);
    });

    // The run side's actions are in the namespace, so the role-id denial above every permission reaches them.
    const A3_ACTIONS = [
        'academy:confirm_attendance', 'academy:set_attendance', 'academy:nudge_unconfirmed', 'academy:clone_session',
        'academy:assess_outcomes_bulk', 'academy:clear_outcomes',
    ];
    it.each(A3_ACTIONS)('%s is mapped, and refused to a Client by role however it is granted', async (action) => {
        expect(fullPermissionMap[action]).toMatch(/^academy:(view|instruct)$/);
        h.user = { ...CLIENT, permissions: ['academy:view', 'academy:instruct', 'academy:manage'] };
        expect((await dispatch(action)).statusCode).toBe(403);
        expect(h.ran).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// 3. The db layer: who may be enrolled fails CLOSED
// ---------------------------------------------------------------------------
// assertEnrollableStudents (lib/db/academy.ts) refuses a Client by the system Client ROLE ID. Both now refuse in words (503
// "Couldn't check enrolment eligibility. Try again."), on both roads onto a roster (assign, and approving an ask), before a seat
// is claimed or anyone told.
const academyWorld = await import('./fixtures/academyWorld');
const academyDb = await import('../lib/db/academy');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

describe('the db layer refuses an enrolment it cannot check', () => {
    const { world, ORG: WORLD_ORG, S1, U } = academyWorld;
    beforeEach(() => { academyWorld.resetAcademyWorld(); roles.unplaced = false; });
    const enrolled = () => world.store.tables.academy_enrollments.map((e) => e.student_id);

    async function unavailable(p: Promise<unknown>) {
        const err = await p.then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        const d = err as InstanceType<typeof RenderableDenial>;
        expect({ code: d.clientCode, status: d.httpStatus, words: d.message })
            .toEqual({ code: 'ENROL_CHECK_UNAVAILABLE', status: 503, words: "Couldn't check enrolment eligibility. Try again." });
    }

    it('assign_students: the Client role unplaceable refuses (503), nobody enrolled, nobody told', async () => {
        roles.unplaced = true;
        await unavailable(academyDb.assignStudents(WORLD_ORG, S1, [U.client, U.student], U.instructor, false));
        expect(enrolled()).toEqual([]);
        expect(world.notifies).toEqual([]);
    });

    it('approving an ask: refused the same, before any seat is claimed', async () => {
        await academyDb.requestEnrollment(WORLD_ORG, S1, U.client, null);
        const ask = world.store.tables.academy_enrollment_requests[0].id as string;
        roles.unplaced = true;
        await unavailable(academyDb.decideEnrollmentRequest(WORLD_ORG, ask, true, U.instructor, false));
        expect(world.rpcCalls.filter((c) => c.fn === 'academy_claim_seat')).toEqual([]);
        expect(world.store.tables.academy_enrollment_requests[0].status).toBe('pending');
    });

    it('a failed member read refuses the same (never "every id is foreign")', async () => {
        world.store.fail = (call) => (call.table === 'users' && call.verb === 'select' ? { code: 'XX000', message: 'down' } : null);
        await unavailable(academyDb.assignStudents(WORLD_ORG, S1, [U.student], U.instructor, false));
        expect(enrolled()).toEqual([]);
    });

    it('with the role placed, a Client is refused by its id and a member is enrolled', async () => {
        await expect(academyDb.assignStudents(WORLD_ORG, S1, [U.client], U.instructor, false)).rejects.toBeInstanceOf(SecurityDenial);
        expect(await academyDb.assignStudents(WORLD_ORG, S1, [U.student], U.instructor, false)).toBe(1);
        expect(enrolled()).toEqual([U.student]);
    });
});

// ---------------------------------------------------------------------------
// 2. Read path + drift guard
// ---------------------------------------------------------------------------

const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE } = await import('../api/query');

describe('the read/write halves cannot drift apart', () => {
    // A new academy subset must be feature-gated (featureGateParity.test.ts pins
    // that), so keying off SUBSET_REQUIRED_FEATURE catches one added without a
    // client denial — the exact shape of the original academy_my miss.
    it('every academy-owned subset is denied to Clients', () => {
        const academySubsets = Object.entries(SUBSET_REQUIRED_FEATURE)
            .filter(([, feature]) => feature === 'academy')
            .map(([subset]) => subset);
        expect(academySubsets.length).toBeGreaterThan(0);
        for (const subset of academySubsets) {
            expect(SUBSET_DENIED_TO_CLIENTS, `subset '${subset}' is academy-owned but readable by a Client`)
                .toContain(subset);
        }
    });

    // A subset's write namespace is its first segment (`academy_my` → `academy:`) unless its actions live under a
    // longer prefix: the org's places are `org:places:*`, and denying Clients the whole `org:` namespace would
    // also refuse them `org:claim`. The three plural finance subsets name the treasury, whose actions are
    // `finance:*` — there is no `finances:` action namespace to deny. The three emergency-message subsets are read
    // halves of `broadcast:`.
    const SUBSET_NAMESPACE: Record<string, string> = {
        places: 'org:places:',
        // Partners, and what they share with us.
        link_partners: 'alliance:', link_partner_shares: 'alliance:', link_partner_talk: 'alliance:', link_operations: 'alliance:', link_operation: 'alliance:',
        // Self-hosted allies' operations: answered by operation:answer_outside and respond_outside.
        outside_operations: 'operation:', outside_operation_detail: 'operation:',
        // v16 Events EA: the tab and the page; the writes are event:post, update, cancel and answer.
        events: 'event:',
        event_detail: 'event:',
        // Patch day: the card's read; its write is logistics:patch_decline.
        patch_offer: 'logistics:',
        // Ask for access; the writes are personnel:ask_access, withdraw_access_ask and decline_access_ask.
        permission_holders: 'personnel:', my_access_asks: 'personnel:', access_asks: 'personnel:',
        // The bot's panel: its writes are comms:bot_turn_on, _off and _settings.
        discord_bot: 'comms:',
        finances: 'finance:',
        finances_overview: 'finance:',
        finances_ready: 'finance:',
        eam_live: 'broadcast:',
        eam_log: 'broadcast:',
        eam_delivery: 'broadcast:',
        eam_thread: 'broadcast:',
        // The board and the by-id read are the `operation:` namespace's (singular).
        operations: 'operation:',
        operation_detail: 'operation:',
        ops_awards_pending: 'operation:',
        ops_my_commends: 'operation:',
        operations_past: 'operation:',
        // The kit reads are the `qm:` namespace's (refused to a Client whole); the logistics reads are `logistics:`.
        qm_mine: 'qm:', qm_record: 'qm:', qm_queue: 'qm:', qm_unit_asks: 'qm:', qm_overdue: 'qm:', qm_shelf: 'qm:', op_kit: 'qm:', op_local_stock: 'logistics:',
        // The two legacy by-id fleet reads are the `fleet:` namespace's.
        user_ship_detail: 'fleet:',
        // The government read is the `gov:` namespace's.
        government: 'gov:',
        // The People Ops reads are the `hr:` namespace's.
        people_needs_you: 'hr:', people_casework: 'hr:', people_case: 'hr:', people_recruitment: 'hr:', people_interviews: 'hr:',
        people_onboarding: 'hr:', people_my_requests: 'hr:', people_ops_search: 'hr:', people_ops_setup: 'hr:', member_casework: 'hr:',
        // The Quartermaster's catalogue and stock is `qm:`'s (its `qm_*` siblings map by their first segment).
        quartermaster: 'qm:', people_openings: 'hr:',
    };

    // The admin console's subsets have no namespace of their own. So each console subset names the actions that write
    // what it reads, and every one of them is refused to a Client BY NAME (CLIENT_DENIED_ACTIONS). A read-only subset
    // names none — listed all the same, so a new console subset cannot fall through to the first-segment rule
    // (`console:` / `admin:` deny nothing).
    const SUBSET_ACTIONS: Record<string, readonly string[]> = {
        // The org's audit log (058): a console read with no write half (lines are filed server-side at each act).
        audit_log: [],
        console_home: ['admin:answer_setup', 'admin:keep_advertising'],
        console_page_meta: [],
        structure: [
            'admin:create_position', 'admin:update_position', 'admin:delete_position', 'admin:preview_position_requirements',
            'admin:reorder_ranks', 'admin:reorder_units',
        ],
        admin_analytics: [],
        admin_data: ['admin:data_purge_preview', 'admin:data_purge'],
        // The Modules page's figures — read-only (its switches are the existing features writer's).
        console_modules: [],
        // The org's office grant policy; its preview and its one writer are refused to a Client by name.
        office_grant_policy: ['admin:preview_office_grant_policy', 'admin:update_office_grant_policy'],
        // One member's office grants, a read with no write of its own (the policy and the office writers above).
        member_office_grants: [],
        // The core ban reads, read-only. `ban:` stays open to a Client (ban:my_notice and ban:submit_appeal are a banned
        // member's way off the wall), and its writers sit on admin:user:ban, which no Client default holds.
        ban_appeals: [],
        ban_appeal: [],
        member_platform_ban: [],
        // The Bans page's owed removals, read-only (answered by ban:place and personnel:refuse_sanction, each on
        // admin:user:ban at the row's desk, which no Client default holds).
        owed_removals: [],
        // Member reports' lanes. `support:` is a Client's (they file and read their own reports), so the six triage writes
        // are named in CLIENT_DENIED_ACTIONS (tests/supportTriageDispatch.test.ts).
        support_triage: ['support:triage_move', 'support:triage_answer', 'support:triage_merge', 'support:triage_decline'],
        // Reported by on the changelog is read-only (no writer). What's coming (support_voice) is NOT paired here: it is a
        // Client's, read and write, pinned below.
        changelog_credits: [],
        // What's working is read-only (no writer; it reads facts other modules write).
        capability_status: [],
        // House rules under Help are read-only here (a wiki page's own save writes them, wiki: is Client-denied).
        help_house_rules: [],
        // The identity save and the move's Undo and Done write what it reads.
        branding_face: ['admin:update_branding_identity', 'admin:undo_branding_move', 'admin:dismiss_branding_move'],
    };

    // The Intelligence reads are Client-denied by the ROLE ID. Until the two lanes meet the read half stands alone. A
    // TRIPWIRE, not an exemption: once `intel:` is in the list, the next case fails until this entry is deleted.
    const PENDING_WRITE_HALF: readonly string[] = [];

    it('a pending write half is pending only until it lands (then delete it from PENDING_WRITE_HALF)', () => {
        for (const ns of PENDING_WRITE_HALF) expect(CLIENT_DENIED_NAMESPACES, `${ns} has landed: remove it from PENDING_WRITE_HALF`).not.toContain(ns);
    });

    it('the dispatcher denies the namespace behind every client-denied subset', () => {
        for (const subset of SUBSET_DENIED_TO_CLIENTS) {
            if (Object.prototype.hasOwnProperty.call(SUBSET_ACTIONS, subset)) continue;
            const namespace = SUBSET_NAMESPACE[subset] ?? `${subset.split('_')[0]}:`;
            if (PENDING_WRITE_HALF.includes(namespace)) continue;
            expect(CLIENT_DENIED_NAMESPACES, `subset '${subset}' is denied on the read path but its write namespace is not`)
                .toContain(namespace);
        }
    });

    // Every subset handleState serves is DECIDED here: denied to a Client by the role id, or open to one for a reason said. A
    // new subset fails until it is placed, so a denied namespace's read half can no longer be forgotten (the hr and qm subsets
    // were, for as long as this only checked the subsets someone had remembered to list).
    const OPEN_TO_CLIENTS: Record<string, string> = {
        main: 'the bundle, its module slices dropped by the role id on every route (tests/moduleGates.test.ts drives them)',
        requests: "a Client's own requests", requests_page: "a Client's own requests", request_detail: "a Client's own request",
        user_detail: 'the session member themselves; anyone else behind a staff permission',
        notifications: 'their own notices', notification_settings: 'their own notice settings',
        release_notices: 'what changed, addressed', platform_notices: 'the platform, addressed to them',
        announcements: 'addressed by audience', external_tools: 'addressed by audience', discord: 'admin:config:discord', settings: 'admin:access',
        duty: "who is on duty, the crews withheld by the role id (tests/dutyClientBelt.test.ts)",
        warehouse: 'warehouse: is no denied namespace (a Client may hold its reads)',
        warehouse_catalog: 'as warehouse', warehouse_stock: 'as warehouse', warehouse_requests: 'as warehouse',
        warehouse_catalog_detail: 'as warehouse', warehouse_stock_detail: 'as warehouse', warehouse_requests_detail: 'as warehouse',
        voice_nets: "the nets the viewer may join (a Client's request net)", voice_inbox: 'asks addressed to the viewer',
        support_mine: 'their own reports', support_report: 'their own report',
        people_openings: 'an applicant is a Client (D-30; the reader forces external)',
        org_face: "the org's own face, as its public page draws it (org-public data; the client's pages draw it)",
        terms_of_service: "the org's own Terms of Service for its clients (org-public words; the client reads them before filing)",
    };
    /** Open though their write namespace is denied: each has a rule of its own, named above. Adding one is a decision. */
    const OPEN_IN_A_DENIED_NAMESPACE = ['duty', 'people_openings'];

    /** The subsets handleState's switch serves: the one list of them there is. */
    const servedSubsets = (): string[] => {
        const src = readFileSync(join(__dirname, '../api/query.ts'), 'utf8').replace(/\r\n/g, '\n');
        const from = src.indexOf('\n        switch (subset) {');
        const to = src.indexOf('\n        }\n', from);
        return [...new Set([...src.slice(from, to).matchAll(/case '([a-z_]+)'/g)].map((m) => m[1]))];
    };

    it('every subset is denied to a Client or open to one for a reason said; none is both, and neither list is stale', () => {
        const served = servedSubsets();
        expect(served.length).toBeGreaterThan(200);
        const undecided = served.filter((s) => !SUBSET_DENIED_TO_CLIENTS.includes(s) && !Object.hasOwn(OPEN_TO_CLIENTS, s));
        expect(undecided, 'new subsets: add each to SUBSET_DENIED_TO_CLIENTS (api/query.ts), or to OPEN_TO_CLIENTS here with its reason').toEqual([]);
        expect(Object.keys(OPEN_TO_CLIENTS).filter((s) => SUBSET_DENIED_TO_CLIENTS.includes(s))).toEqual([]);
        expect(Object.keys(OPEN_TO_CLIENTS).filter((s) => !served.includes(s))).toEqual([]);
        expect(SUBSET_DENIED_TO_CLIENTS.filter((s) => !served.includes(s))).toEqual([]);
        expect(new Set(SUBSET_DENIED_TO_CLIENTS).size).toBe(SUBSET_DENIED_TO_CLIENTS.length);
    });

    it('no subset of a denied namespace is open, but the two with a rule of their own', () => {
        const open = servedSubsets().filter((s) => !SUBSET_DENIED_TO_CLIENTS.includes(s)
            && CLIENT_DENIED_NAMESPACES.includes(SUBSET_NAMESPACE[s] ?? `${s.split('_')[0]}:`));
        expect(open.sort()).toEqual(OPEN_IN_A_DENIED_NAMESPACE);
    });

    it('every console subset is client-denied, and every action that writes what it reads is refused to a Client by name', () => {
        for (const [subset, actions] of Object.entries(SUBSET_ACTIONS)) {
            expect(SUBSET_DENIED_TO_CLIENTS, `console subset '${subset}' is readable by a Client`).toContain(subset);
            for (const action of actions) {
                expect(fullPermissionMap[action], `${action} is not a mapped action (a typo would deny nothing)`).toBeDefined();
                expect(CLIENT_DENIED_ACTIONS.has(action), `${action} writes what '${subset}' reads but a Client is not refused it`).toBe(true);
            }
        }
    });

    it('every console action is the write half of some console subset (a new one must be paired here)', () => {
        const paired = new Set(Object.values(SUBSET_ACTIONS).flat());
        expect(CONSOLE_ACTION_NAMES.length).toBeGreaterThan(0);
        for (const action of CONSOLE_ACTION_NAMES) expect(paired.has(action), action).toBe(true);
    });

    // A Client voices on issues and asks (never in elections). What's coming's read and its two writes are a Client's; the backers
    // stay withheld from a Client by the reader.
});
