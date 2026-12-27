import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// Ban appeals as cases
// =============================================================================
// The REAL writers (lib/db/banAppealCases.ts) and the REAL dispatcher over the row-store fake; the spine is captured.
// Pinned:
//   - ban:submit_appeal is ONE act: the ban_appeal case (Restricted, self-filed, the ban named, the statement its text) and
//     the appeal linked to it; a lost race removes the case; the owed notice goes to admin:user:ban, the placer excluded,
//     id and route only, bell only;
//   - ban:decide_appeal: upheld lifts the ban IN THE SAME ACT (a failed lift puts the decision back); declined needs the
//     reason, which the wall then shows; the placer is recused (cannot read, decide or note it); a Client by ROLE ID and
//     the appellant read and decide nothing (one 404); every owed row resolves on the decision, the referral, the lift;
//   - an HR reviewer without admin:user:ban claims, reviews and refers it to the ban desk, and cannot decide it, nor close
//     it (hr:close_case refuses a ban appeal: closed there, the appeal would stay pending with nothing to resolve it);
//   - BOTH switch states through the dispatcher: People Ops off, the three ban: writes work and the hr: writes on the
//     case are refused; on, the hr: writes are the caseworkers' and the ban desk's writes still work;
//   - an appeal v15 filed with no case gets its case once.

const ORG = 'bbbbbbbb-0000-4000-8000-0000000000a1';
const OTHER = 'bbbbbbbb-0000-4000-8000-0000000000a2';

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/sweepFakeDb').FakeDb,
    notices: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    notifyThrows: false,
    peopleOpsOn: true,
    user: null as Record<string, unknown> | null,
    /** A permission's holders for the owed-work routing (lib/db/owedRouting.ts); absent: the real holder read. */
    holders: null as Record<string, number[]> | null,
    /** Permissions whose holder LIST comes back cut at the cap with nobody in it (a large org's roster-wide permission). */
    listCut: [] as string[],
}));

function embedAware(db: import('./fixtures/sweepFakeDb').FakeDb) {
    return {
        ...db.client,
        from: (table: string) => {
            const b = db.client.from(table) as Record<string, (...a: unknown[]) => unknown>;
            const select = b.select;
            b.select = (cols?: unknown, o?: unknown) => select(typeof cols === 'string' && cols.includes('(') ? undefined : cols, o);
            return b;
        },
    };
}
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (embedAware(h.db) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: vi.fn(async (input: Record<string, unknown>) => {
        if (h.notifyThrows) throw new Error('notify down');
        h.notices.push(input);
        return { recipientIds: [99], notificationIds: [1] };
    }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 0; }),
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => {
    const real = await orig<typeof import('../lib/db/permissionHolders')>();
    return {
        ...real,
        usersHoldingPermission: vi.fn(async (org: string, permission: string, opts?: Record<string, unknown>) => {
            if (h.listCut.includes(permission)) return { ids: [], saturated: true };
            const ids = h.holders?.[permission];
            return ids ? { ids: [...ids], saturated: false } : real.usersHoldingPermission(org, permission, opts as never);
        }),
        userHoldsPermission: vi.fn(async (org: string, userId: number, permission: string, opts?: Record<string, unknown>) => {
            const ids = h.holders?.[permission];
            return ids ? ids.includes(userId) : real.userHoldsPermission(org, userId, permission, opts as never);
        }),
    };
});
// A pass-through spy: the real answerer runs; the test reads which owed kinds a decision answered.
vi.mock('../lib/db/sanctions.js', async (orig) => {
    const real = await orig<typeof import('../lib/db/sanctions')>();
    return { ...real, answerMatchingSanctions: vi.fn(real.answerMatchingSanctions) };
});
// The dispatcher half: the real services, its session and gate reads stubbed; People Ops is the `hr` module.
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'bbbbbbbb-0000-4000-8000-0000000000a1', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/auth')>()),
    verifyToken: () => ({ userId: h.user?.id }),
    tokenIssuedAt: () => new Date(Date.now()),
}));
// The owed-work routing reads the switch from lib/db/common (its override tier only while People Ops is on): the same switch.
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isModuleOn: async (_org: string, feature: string) => feature !== 'hr' || h.peopleOpsOn,
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    isClientCaller: async () => false,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: unknown) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async (_org: string, feature: string) => feature !== 'hr' || h.peopleOpsOn,
    getOrgFeatures: async () => ({}),
}));

import { makeFakeDb, type Row } from './fixtures/sweepFakeDb';
import { OWED_ROUTE_WORDS } from '../lib/db/owedRouting';
import { owedRowLink } from '../components/views/peopleOps/needsYou/needsYouModel';
import {
    BAN_APPEAL_NOTICES, BAN_APPEAL_WORDS, addBanAppealNote, decideBanAppeal, fileV15AppealCase, referBanAppeal, submitBanAppeal,
    type V15AppealRow,
} from '../lib/db/banAppealCases';
import { CASE_WORDS, claimCase, closeCase, referToCommand } from '../lib/db/hrCases';
import { getBanNotice, liftBan, listBans } from '../lib/db/bans';
import { readBanAppeal, readBanAppealsPage } from '../lib/db/peopleOpsReads/banAppeals';
import { answerMatchingSanctions } from '../lib/db/sanctions';
import { runPeopleOpsDaily } from '../lib/db/sweeps/peopleOps';

const services = (await import('../api/services')).default;
const { perUserActionLimiter, BAN_APPEALS_RETIRED_WORDS } = await import('../api/services');
const { banActions } = await import('../api/actions/bans');

const NOW = Date.parse('2026-11-02T12:00:00.000Z');
const PAST = '2026-10-20T00:00:00.000Z';
const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4 } as const;
const U = { placer: 10, desk: 11, desk2: 12, recruiter: 20, appellant: 30, other: 31, client: 40, foreign: 50 } as const;
const BAN = ['admin:user:ban'];
const HR = ['hr:recruiter'];
const STATEMENT = 'I answered back. Check the ops log for Hollow Tide, 21:40.';

const person = (id: number, org: string, roleId: number): Row => ({
    id, organization_id: org, name: `m${id}`, display_name: null, rsi_handle: `h${id}`, role_id: roleId, deleted_at: null, departed_at: null, unit_id: null,
});
const banRow = (id: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, user_id: userId, discord_id: null, reason: 'Abusive in comms.', expires_at: null, banned_at: PAST,
    banned_by: U.placer, lifted_at: null, lifted_by: null, lift_reason: null, ...over,
});
const actor = (userId: number, permissions: readonly string[]) => ({ userId, permissions });

beforeEach(() => {
    h.notices.length = 0;
    h.resolves.length = 0;
    h.notifyThrows = false;
    h.peopleOpsOn = true;
    h.user = null;
    h.holders = null;
    h.listCut = [];
    h.db = makeFakeDb({
        roles: [
            { id: ROLE.client, organization_id: ORG, name: 'Client', is_system: true },
            { id: ROLE.member, organization_id: ORG, name: 'Member', is_system: true },
            { id: ROLE.dispatcher, organization_id: ORG, name: 'Dispatcher', is_system: true },
            { id: ROLE.admin, organization_id: ORG, name: 'Admin', is_system: true },
        ],
        users: [
            person(U.placer, ORG, ROLE.admin), person(U.desk, ORG, ROLE.admin), person(U.desk2, ORG, ROLE.admin),
            person(U.recruiter, ORG, ROLE.member), person(U.appellant, ORG, ROLE.member), person(U.other, ORG, ROLE.member),
            person(U.client, ORG, ROLE.client), person(U.foreign, OTHER, ROLE.member),
        ],
        organization_bans: [banRow(55, U.appellant), banRow(56, U.other)],
        organization_ban_appeals: [],
        organizations: [{ id: ORG, features: {}, suspended_at: null, subscription_status: 'active', member_count: 8, over_cap_grace_until: null, pricing_tier: 'free' }],
        pricing_tiers: [{ tier_name: 'free', max_members: 50, is_active: true }],
        hr_applications: [], hr_application_logs: [], hr_settings: [], hr_case_access: [], hr_case_glass: [], hr_case_overrides: [], units: [],
    }, { defaults: { hr_applications: () => ({ id: randomUUID(), created_at: new Date().toISOString() }), organization_ban_appeals: () => ({ created_at: new Date().toISOString() }) } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    perUserActionLimiter._reset();
});
afterEach(() => { vi.useRealTimers(); });

const cases = () => h.db.tables.hr_applications ?? [];
const appeals = () => h.db.tables.organization_ban_appeals ?? [];
const caseOf = (appealId: number) => cases().find((c) => c.id === appeals().find((a) => a.id === appealId)?.case_id) as Row;
const banOf = (id: number) => h.db.tables.organization_bans.find((b) => b.id === id) as Row;
const linesOf = (caseId: unknown) => (h.db.tables.hr_application_logs ?? []).filter((l) => l.application_id === caseId);
const fileAppeal = (userId: number = U.appellant) => submitBanAppeal(ORG, { userId }, `  ${STATEMENT}  `);
const listQ = { state: null, limit: 25, before: null };

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> | undefined } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { (res.headers as Record<string, unknown>)[k] = v; return res; };
    res.getHeader = (k: string) => (res.headers as Record<string, unknown>)[k];
    return res;
}
async function dispatch(as: { id: number; permissions: string[] }, action: string, payload: Record<string, unknown>) {
    h.user = { id: as.id, organizationId: ORG, auth_user_id: `auth-${as.id}`, roleId: ROLE.admin, permissions: as.permissions, tokensValidFrom: null };
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}

describe('ban:submit_appeal opens the case in one act', () => {
    it('one ban_appeal case (Restricted, self-filed, the ban named, the statement its text) and the appeal linked to it', async () => {
        const a = await fileAppeal();
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({
            organization_id: ORG, kind: 'ban_appeal', sensitivity: 'restricted', origin: 'self', origin_id: String(U.appellant),
            subject_user_id: U.appellant, linked_user_id: U.appellant, ban_id: 55, ladder_stage: 'submitted', outcome: null,
            notes: STATEMENT, assigned_recruiter_id: null, applicant_discord_id: '',
        });
        expect(appeals()).toEqual([expect.objectContaining({ id: a.id, ban_id: 55, case_id: cases()[0].id, status: 'pending', statement: STATEMENT })]);
    });

    it('the owed notice: an action to admin:user:ban with the placer excluded; id and route only; bell only; the desk signalled', async () => {
        const a = await fileAppeal();
        expect(h.notices).toHaveLength(1);
        expect(h.notices[0]).toMatchObject({
            organizationId: ORG, to: { permission: 'admin:user:ban' }, excludeUserIds: [U.placer, U.appellant], kind: 'action', category: 'work',
            source: 'ban', sourceId: String(a.id), title: BAN_APPEAL_NOTICES.filed.title, link: 'admin', metadata: { appealId: a.id },
            push: false, signal: 'audience', signalAudience: { permission: 'admin:user:ban' },
        });
        expect(JSON.stringify(h.notices[0])).not.toContain('Hollow Tide');
    });

    it('a failed notice never fails the appeal', async () => {
        h.notifyThrows = true;
        await expect(fileAppeal()).resolves.toMatchObject({ banId: 55 });
        expect(appeals()).toHaveLength(1);
    });

    it('refused when not banned, and for a second appeal; a lost race at the unique index removes the case it opened', async () => {
        await expect(submitBanAppeal(ORG, { userId: U.desk }, STATEMENT)).rejects.toThrow(BAN_APPEAL_WORDS.notBanned);
        await fileAppeal();
        await expect(fileAppeal()).rejects.toThrow(BAN_APPEAL_WORDS.already);
        expect(cases()).toHaveLength(1);
        // Two tabs at once on ban 56: the other wins the index between this one's notice read and its insert.
        h.db.unique.organization_ban_appeals = ['ban_id'];
        h.db.beforeWrite = (call) => {
            if (call.table === 'hr_applications' && call.verb === 'insert') {
                h.db.tables.organization_ban_appeals.push({ id: 7001, organization_id: ORG, ban_id: 56, case_id: null, status: 'pending', statement: 'x' });
            }
        };
        await expect(fileAppeal(U.other)).rejects.toThrow(BAN_APPEAL_WORDS.already);
        expect(cases()).toHaveLength(1);
    });
});

describe('ban:decide_appeal (admin:user:ban, recusal on top)', () => {
    it('upheld lifts the ban IN THE SAME ACT; the case and the appeal record it; the owed rows resolve', async () => {
        const a = await fileAppeal();
        h.resolves.length = 0;
        const r = await decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'upheld' });
        expect(r).toEqual({ appealId: a.id, caseId: caseOf(a.id).id, decision: 'upheld', lifted: true });
        expect(banOf(55)).toMatchObject({ lifted_by: U.desk, lift_reason: 'Appeal upheld' });
        expect(banOf(55).lifted_at).toBeTruthy();
        expect(caseOf(a.id)).toMatchObject({ outcome: 'appeal_upheld', decided_by: U.desk, outcome_shown: null });
        expect(appeals()[0]).toMatchObject({ status: 'accepted', reviewed_by: U.desk });
        expect(linesOf(caseOf(a.id).id)).toEqual([expect.objectContaining({ entry_kind: 'decision', internal: true, user_id: U.desk })]);
        expect(h.resolves).toContainEqual(expect.objectContaining({
            source: 'ban', sourceId: String(a.id), scope: 'group', resolvedBy: { by: 'user', userId: U.desk }, signal: 'audience',
        }));
        expect(await getBanNotice(ORG, U.appellant)).toBeNull();
    });

    it('upheld answers the ban review a replacing court appeal left owed (as ban:lift does); declined answers none', async () => {
        const answered = vi.mocked(answerMatchingSanctions);
        const a = await fileAppeal();
        answered.mockClear();
        await decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'upheld' });
        expect(answered).toHaveBeenCalledWith(ORG, U.desk, { kind: 'ban_review', targetUserId: U.appellant });
        const b = await fileAppeal(U.other);
        answered.mockClear();
        await decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: b.id, decision: 'declined', reason: 'Warned twice.' });
        expect(answered).not.toHaveBeenCalled();
    });

    it('declined needs the reason, and the wall shows it; the ban stands', async () => {
        const a = await fileAppeal();
        await expect(decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'declined' })).rejects.toThrow(BAN_APPEAL_WORDS.reasonRequired);
        await expect(decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'declined', reason: 'x'.repeat(281) }))
            .rejects.toThrow(BAN_APPEAL_WORDS.reasonTooLong);
        expect(caseOf(a.id).outcome).toBeNull();
        await decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'declined', reason: ' You were warned twice. ' });
        expect(banOf(55).lifted_at).toBeNull();
        expect(caseOf(a.id)).toMatchObject({ outcome: 'appeal_declined', outcome_shown: 'You were warned twice.' });
        expect(await getBanNotice(ORG, U.appellant)).toMatchObject({
            appealStatus: 'rejected', canAppeal: false, declineReason: 'You were warned twice.', decidedBy: 'm10',
        });
        await expect(decideBanAppeal(ORG, actor(U.desk2, BAN), { appealId: a.id, decision: 'upheld' })).rejects.toThrow(BAN_APPEAL_WORDS.decided);
        expect(banOf(55).lifted_at).toBeNull();
    });

    it('the placer is recused: they cannot read it, decide it or note it, and ban:list never carries it', async () => {
        const a = await fileAppeal();
        // The placer reads it withheld: by its raw id, the ONE 404 a missing appeal gives (never a 403 that confirms it).
        await expect(decideBanAppeal(ORG, actor(U.placer, BAN), { appealId: a.id, decision: 'upheld' })).rejects.toThrow(BAN_APPEAL_WORDS.notFound);
        await expect(addBanAppealNote(ORG, actor(U.placer, BAN), { appealId: a.id, message: 'Mine.' })).rejects.toThrow(BAN_APPEAL_WORDS.notFound);
        expect(banOf(55).lifted_at).toBeNull();
        expect(caseOf(a.id).outcome).toBeNull();
        expect(await readBanAppeal(ORG, actor(U.placer, BAN), a.id)).toBeNull();
        const own = await readBanAppeal(ORG, actor(U.placer, BAN), a.id, 'handle');
        expect(own?.record.view).toBe('withheld');
        // Withheld: its age and a handle sealed for the placer, never the appeal's id.
        const HANDLE = expect.stringMatching(/^h1_/);
        expect(own?.appeal).toEqual({ handle: HANDLE, withheld: true, createdAt: expect.any(String) });
        expect((await readBanAppealsPage(ORG, actor(U.placer, BAN), listQ)).rows).toEqual([{ handle: HANDLE, withheld: true, createdAt: expect.any(String) }]);
        const bans = await listBans(ORG, { includeLifted: true });
        expect(bans.length).toBeGreaterThan(0);
        expect(bans.every((b) => !Object.hasOwn(b, 'appeal'))).toBe(true);
        expect(JSON.stringify(bans)).not.toContain('Hollow Tide');
        // Another of the desk reads it in full: the statement is the case's text.
        const desk = await readBanAppeal(ORG, actor(U.desk, BAN), a.id);
        expect(desk?.record.view === 'full' && desk.record.caseFile.allegation).toBe(STATEMENT);
    });

    it('the chain recusal follows the org\'s scope: the lead above the appellant\'s direct lead decides only under Direct lead only; the direct lead and the placer never', async () => {
        // desk2 leads the wing (1); the appellant sits in a squad (2) under it, which the recruiter leads.
        h.db.tables.units = [
            { id: 1, organization_id: ORG, parent_unit_id: null, leader_id: U.desk2, name: 'Wing' },
            { id: 2, organization_id: ORG, parent_unit_id: 1, leader_id: U.recruiter, name: 'Squad' },
        ];
        h.db.tables.users.find((u) => u.id === U.appellant)!.unit_id = 2;
        const a = await fileAppeal();
        const decide = (who: number) => decideBanAppeal(ORG, actor(who, BAN), { appealId: a.id, decision: 'upheld' });
        // Whole chain (no row): desk2 is in the appellant's chain, so reads it withheld: the ONE 404.
        await expect(decide(U.desk2)).rejects.toThrow(BAN_APPEAL_WORDS.notFound);
        h.db.tables.settings = [{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope: 'direct' } }];
        // Direct lead only: the squad's lead (the appellant's direct lead) and the placer (the appealed decision) stay out.
        await expect(decide(U.recruiter)).rejects.toThrow(BAN_APPEAL_WORDS.notFound);
        await expect(decide(U.placer)).rejects.toThrow(BAN_APPEAL_WORDS.notFound);
        expect(banOf(55).lifted_at).toBeNull();
        expect(await decide(U.desk2)).toMatchObject({ appealId: a.id, decision: 'upheld', lifted: true });
        expect(caseOf(a.id)).toMatchObject({ outcome: 'appeal_upheld', decided_by: U.desk2 });
    });

    it('a Client by role id, and the appellant, read and decide nothing: one 404', async () => {
        const a = await fileAppeal();
        await expect(decideBanAppeal(ORG, actor(U.client, BAN), { appealId: a.id, decision: 'upheld' })).rejects.toThrow(BAN_APPEAL_WORDS.notFound);
        await expect(decideBanAppeal(ORG, actor(U.appellant, BAN), { appealId: a.id, decision: 'upheld' })).rejects.toThrow(BAN_APPEAL_WORDS.notFound);
        expect(await readBanAppeal(ORG, actor(U.client, BAN), a.id)).toBeNull();
        expect(banOf(55).lifted_at).toBeNull();
        await expect(decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: 9999, decision: 'upheld' })).rejects.toThrow(BAN_APPEAL_WORDS.notFound);
    });

    it('a ban already over is decided on the record, nothing lifted; a lift that FAILS puts the decision back', async () => {
        const a = await fileAppeal();
        h.db.fail = (call) => (call.table === 'organization_bans' && call.verb === 'update' ? { code: 'XX000', message: 'down' } : null);
        await expect(decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'upheld' })).rejects.toThrow();
        expect(caseOf(a.id)).toMatchObject({ outcome: null, decided_by: null, decided_at: null });
        expect(appeals()[0]).toMatchObject({ status: 'pending', reviewed_by: null });
        expect(banOf(55).lifted_at).toBeNull();
        h.db.fail = () => null;
        await liftBan(ORG, 55, U.desk2, 'Lifted by hand');
        const r = await decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'upheld' });
        expect(r.lifted).toBe(false);
        expect(caseOf(a.id).outcome).toBe('appeal_upheld');
        expect(banOf(55)).toMatchObject({ lifted_by: U.desk2, lift_reason: 'Lifted by hand' });
    });

    it('ban:add_appeal_note writes one internal note on the case', async () => {
        const a = await fileAppeal();
        await addBanAppealNote(ORG, actor(U.desk, BAN), { appealId: a.id, message: '  Checked the log.  ' });
        expect(linesOf(caseOf(a.id).id)).toEqual([expect.objectContaining({ entry_kind: 'note', internal: true, message: 'Checked the log.', user_id: U.desk })]);
        await expect(addBanAppealNote(ORG, actor(U.desk, BAN), { appealId: a.id, message: '  ' })).rejects.toThrow(BAN_APPEAL_WORDS.note);
        // The Bans page's read carries it to another of the desk; the banned member's own read never does.
        const read = await readBanAppeal(ORG, actor(U.desk2, BAN), a.id);
        expect(read?.record.view === 'full' && read.record.entries).toEqual([expect.objectContaining({ kind: 'note', internal: true, message: 'Checked the log.', authorId: U.desk })]);
        const own = await getBanNotice(ORG, U.appellant);
        expect(own?.appealStatus).toBe('pending');
        expect(JSON.stringify(own)).not.toContain('Checked the log.');
    });

    it('ban:add_appeal_note: another org, a missing appeal and the appellant are the one 404, nothing written', async () => {
        const a = await fileAppeal();
        for (const [org, who, appealId] of [[OTHER, U.foreign, a.id], [ORG, U.desk, 999_999], [ORG, U.appellant, a.id]] as const) {
            await expect(addBanAppealNote(org, actor(who, BAN), { appealId, message: 'Mine.' })).rejects.toMatchObject({ httpStatus: 404, message: BAN_APPEAL_WORDS.notFound });
        }
        expect(linesOf(caseOf(a.id).id)).toEqual([]);
    });
});

describe('an HR reviewer without admin:user:ban reviews and refers it to the ban desk', () => {
    it('claims the Restricted appeal, refers it once (the desk told again, the placer and the reviewer left out), never decides', async () => {
        const a = await fileAppeal();
        const caseId = String(caseOf(a.id).id);
        await expect(referBanAppeal(ORG, actor(U.recruiter, HR), { caseId, note: 'Checks out.' })).rejects.toThrow(CASE_WORDS.restricted);
        // Taking a case needs full access, so its row is not enough to claim it; on its access list it is.
        await expect(claimCase(ORG, caseId, actor(U.recruiter, HR))).rejects.toThrow(CASE_WORDS.restricted);
        h.db.tables.hr_case_access.push({ id: 1, organization_id: ORG, case_id: caseId, user_id: U.recruiter, can_write: true, removed_at: null });
        await claimCase(ORG, caseId, actor(U.recruiter, HR));
        h.notices.length = 0;
        h.resolves.length = 0;
        await referBanAppeal(ORG, actor(U.recruiter, HR), { caseId, note: 'The log bears out the statement.' });
        expect(caseOf(a.id)).toMatchObject({ ladder_stage: 'in_review', outcome: null });
        expect(linesOf(caseId).some((l) => l.action_type === 'appeal_referred' && l.internal === true)).toBe(true);
        expect(h.resolves).toEqual([expect.objectContaining({ source: 'ban', sourceId: String(a.id), resolvedBy: { by: 'user', userId: U.recruiter } })]);
        expect(h.notices).toEqual([expect.objectContaining({
            to: { permission: 'admin:user:ban' }, kind: 'action', source: 'ban', sourceId: String(a.id), title: BAN_APPEAL_NOTICES.referred.title,
            excludeUserIds: [U.recruiter, U.placer, U.appellant],
        })]);
        await expect(referBanAppeal(ORG, actor(U.recruiter, HR), { caseId, note: 'Again.' })).rejects.toThrow(BAN_APPEAL_WORDS.referred);
        await expect(decideBanAppeal(ORG, actor(U.recruiter, HR), { appealId: a.id, decision: 'upheld' })).rejects.toThrow(CASE_WORDS.noPermission);
        // Nor does the case close outside the decision (the appeal row, the ban and the owed row would be left behind).
        await expect(closeCase(ORG, caseId, actor(U.recruiter, HR), 'Opened in error')).rejects.toThrow(CASE_WORDS.appealNotClosable);
        // Nor is it referred to command: the break-glass holders' only act on a referral is close_case.
        await expect(referToCommand(ORG, caseId, actor(U.recruiter, HR), 'Above my pay grade')).rejects.toThrow(CASE_WORDS.appealNotClosable);
        expect(caseOf(a.id).outcome).toBeNull();
        expect(appeals().find((x) => x.id === a.id)?.status).toBe('pending');
        await decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'upheld' });
        expect(banOf(55).lifted_at).toBeTruthy();
    });
});

describe('the ban lifted answers the owed row', () => {
    it('ban:lift resolves the appeal\'s owed row for the whole desk', async () => {
        const a = await fileAppeal();
        h.resolves.length = 0;
        await banActions['ban:lift']({ organizationId: ORG, userId: U.desk, banId: 55 } as never);
        expect(h.resolves).toEqual([expect.objectContaining({ source: 'ban', sourceId: String(a.id), scope: 'group', resolvedBy: { by: 'user', userId: U.desk } })]);
    });
});

describe('both switch states, through the dispatcher', () => {
    it('People Ops OFF: the ban: writes are the whole of it (note, decide); the hr: writes on the case are refused', async () => {
        h.peopleOpsOn = false;
        const a = await fileAppeal();
        const caseId = String(caseOf(a.id).id);
        const everything = [...BAN, ...HR, 'hr:manager', 'hr:case:override_recusal', 'user:manage:self'];
        const note = await dispatch({ id: U.desk, permissions: everything }, 'ban:add_appeal_note', { appealId: a.id, message: 'Checked.' });
        expect(note.statusCode).toBe(200);
        for (const [action, payload] of [
            ['hr:add_entry', { caseId, kind: 'note', message: 'x', internal: true }],
            ['hr:claim_case', { caseId }],
            ['hr:refer_ban_appeal', { caseId, note: 'x' }],
            ['hr:add_to_access', { caseId, memberId: U.desk2, canWrite: true }],
        ] as const) {
            const res = await dispatch({ id: U.desk, permissions: everything }, action, payload);
            expect(res.statusCode).toBe(403);
            expect(res.body?.message).toBe('People Ops is not enabled for this organization.');
        }
        expect(linesOf(caseId)).toHaveLength(1);
        expect(caseOf(a.id).assigned_recruiter_id).toBeNull();
        const decided = await dispatch({ id: U.desk, permissions: everything }, 'ban:decide_appeal', { appealId: a.id, decision: 'upheld' });
        expect(decided.statusCode).toBe(200);
        expect(banOf(55).lifted_at).toBeTruthy();
    });

    it('People Ops ON: hr: writes are the caseworkers\' (the ban desk alone is refused them); the HR reviewer refers; the desk decides', async () => {
        const a = await fileAppeal();
        const caseId = String(caseOf(a.id).id);
        const deskOnly = await dispatch({ id: U.desk, permissions: [...BAN, 'user:manage:self'] }, 'hr:add_entry', { caseId, kind: 'note', message: 'x', internal: true });
        expect(deskOnly.statusCode).toBe(403);
        expect((await dispatch({ id: U.recruiter, permissions: [...HR, 'user:manage:self'] }, 'hr:claim_case', { caseId })).statusCode).toBe(403);
        h.db.tables.hr_case_access.push({ id: 1, organization_id: ORG, case_id: caseId, user_id: U.recruiter, can_write: true, removed_at: null });
        expect((await dispatch({ id: U.recruiter, permissions: [...HR, 'user:manage:self'] }, 'hr:claim_case', { caseId })).statusCode).toBe(200);
        expect((await dispatch({ id: U.recruiter, permissions: [...HR, 'user:manage:self'] }, 'hr:refer_ban_appeal', { caseId, note: 'Reviewed.' })).statusCode).toBe(200);
        expect(caseOf(a.id).ladder_stage).toBe('in_review');
        const refused = await dispatch({ id: U.recruiter, permissions: [...HR, 'user:manage:self'] }, 'ban:decide_appeal', { appealId: a.id, decision: 'upheld' });
        expect(refused.statusCode).toBe(403);
        expect(banOf(55).lifted_at).toBeNull();
        const decided = await dispatch({ id: U.desk, permissions: [...BAN, 'user:manage:self'] }, 'ban:decide_appeal', { appealId: a.id, decision: 'declined', reason: 'Warned twice.' });
        expect(decided.statusCode).toBe(200);
        expect(caseOf(a.id)).toMatchObject({ outcome: 'appeal_declined', outcome_shown: 'Warned twice.' });
    });

    it('the v15 pair answers in words, whatever the switch', async () => {
        for (const on of [true, false]) {
            h.peopleOpsOn = on;
            for (const action of ['ban:review_appeal', 'ban:list_appeals']) {
                const res = await dispatch({ id: U.desk, permissions: [...BAN, 'user:manage:self'] }, action, { appealId: 1, verdict: 'accepted' });
                expect(res.statusCode).toBe(400);
                expect(res.body).toMatchObject({ code: 'RETIRED_ACTION', message: BAN_APPEALS_RETIRED_WORDS });
            }
        }
    });
});

describe('an appeal v15 filed with no case gets its case once (people_ops_daily half 0)', () => {
    const v15 = (over: Partial<V15AppealRow> = {}): V15AppealRow => ({
        id: 800, organization_id: ORG, ban_id: 56, statement: 'Filed on v15.', status: 'pending', review_note: null, reviewed_by: null,
        reviewed_at: null, created_at: PAST, ...over,
    });

    it('the it g\'s mapping, once: a second tick files nothing', async () => {
        h.db.tables.organization_ban_appeals.push({ ...v15(), case_id: null });
        const first = await runPeopleOpsDaily(NOW);
        expect(first.filed).toBe(1);
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({
            kind: 'ban_appeal', sensitivity: 'restricted', ban_id: 56, subject_user_id: U.other, ladder_stage: 'submitted', outcome: null, notes: 'Filed on v15.',
        });
        expect(appeals()[0].case_id).toBe(cases()[0].id);
        expect((await runPeopleOpsDaily(NOW)).filed).toBe(0);
        expect(cases()).toHaveLength(1);
    });

    it('a decided one keeps its decision (a rejection\'s note the shown reason, "No reason recorded" when empty); a lost link removes its case', async () => {
        h.db.tables.organization_ban_appeals.push({ ...v15({ status: 'rejected', reviewed_by: U.desk, reviewed_at: PAST }), case_id: null });
        expect(await fileV15AppealCase(v15({ status: 'rejected', reviewed_by: U.desk, reviewed_at: PAST }))).toBe('filed');
        expect(cases()[0]).toMatchObject({ outcome: 'appeal_declined', outcome_shown: 'No reason recorded', decided_by: U.desk });
        // A second run that read the row before the first linked it loses the claim and leaves nothing behind.
        expect(await fileV15AppealCase(v15({ status: 'rejected' }))).toBe('raced');
        expect(cases()).toHaveLength(1);
        // A ban that is not this org's is left alone.
        expect(await fileV15AppealCase(v15({ id: 801, ban_id: 4040 }))).toBe('skipped');
    });
});

describe('the desk is owed an appeal only where it can decide it (lib/db/owedRouting.ts)', () => {
    const line = (caseId: string, named: number[]): Row => ({
        id: randomUUID(), organization_id: ORG, application_id: caseId, created_at: PAST, action_type: 'note', entry_kind: 'note',
        internal: true, statement_by_user_id: null, named_user_ids: named, link_source: null, link_id: null, message: 'A note.',
    });
    const referred = async (named: number[]) => {
        const a = await fileAppeal();
        const caseId = String(caseOf(a.id).id);
        h.db.tables.hr_case_access.push({ id: 1, organization_id: ORG, case_id: caseId, user_id: U.recruiter, can_write: true, removed_at: null });
        await claimCase(ORG, caseId, actor(U.recruiter, HR));
        h.db.tables.hr_application_logs.push(line(caseId, named));
        h.notices.length = 0;
        await referBanAppeal(ORG, actor(U.recruiter, HR), { caseId, note: 'Reviewed.' });
        return { a, caseId };
    };

    it('filed: owed to the desk holders free of the case, never one its chain recuses, the placer or the appellant', async () => {
        h.holders = { 'admin:user:ban': [U.placer, U.desk, U.desk2, U.appellant] };
        // desk2 leads the appellant's unit: recused from the appeal (the chain), so never owed it while desk is free.
        h.db.tables.units.push({ id: 7, organization_id: ORG, parent_unit_id: null, leader_id: U.desk2 });
        (h.db.tables.users.find((u) => u.id === U.appellant) as Row).unit_id = 7;
        const a = await fileAppeal();
        expect(h.notices).toEqual([expect.objectContaining({
            to: { users: [U.desk] }, source: 'ban', sourceId: String(a.id), body: BAN_APPEAL_NOTICES.filed.body,
            signal: 'audience', signalAudience: { permission: 'admin:user:ban' },
        })]);
        expect(h.notices[0]).not.toHaveProperty('excludeUserIds');
        // And desk, owed it, decides it.
        await decideBanAppeal(ORG, actor(U.desk, BAN), { appealId: a.id, decision: 'declined', reason: 'Stands.' });
    });

    it('referred, every desk holder recused: owed to those the Override lifts, told so; without the Override, the whole desk told nobody can yet', async () => {
        h.holders = { 'admin:user:ban': [U.placer, U.desk, U.desk2], 'hr:case:override_recusal': [U.desk2], 'hr:view': [U.desk2] };
        await referred([U.desk, U.desk2]);
        expect(h.notices).toEqual([expect.objectContaining({ to: { users: [U.desk2] }, body: OWED_ROUTE_WORDS.override, title: BAN_APPEAL_NOTICES.referred.title })]);
        // Marked, so the bell opens it on Action required (the Override's place), never the desk ('admin'), which offers none.
        const marked = h.notices[0] as { source: string; sourceId: string; link: string; metadata: Record<string, unknown> };
        expect(marked.link).toBe('admin');
        expect(marked.metadata).toEqual({ appealId: Number(marked.sourceId), owedTier: 'override' });
        expect(owedRowLink(marked)).toBe('?view=people-ops&page=needs-you');

        h.holders = { 'admin:user:ban': [U.placer, U.desk, U.desk2], 'hr:case:override_recusal': [] };
        h.db.tables.organization_ban_appeals.length = 0;
        h.db.tables.hr_applications.length = 0;
        h.db.tables.hr_case_access.length = 0;
        (h.db.tables.organization_bans.find((b) => b.id === 55) as Row).lifted_at = null;
        await referred([U.desk, U.desk2]);
        expect(h.notices).toEqual([expect.objectContaining({
            to: { permission: 'admin:user:ban' }, excludeUserIds: [U.recruiter, U.placer, U.appellant], body: OWED_ROUTE_WORDS.nobody,
        })]);
        // No Override to offer: the nobody tier's mark. The bell opens it on Action required where People Ops is theirs (the row
        // there says they are recused), else the desk, as before.
        const nobody = h.notices[0] as { source: string; sourceId: string; link: string; metadata: Record<string, unknown> };
        expect(nobody.metadata).toEqual({ appealId: Number(nobody.sourceId), owedTier: 'nobody' });
        expect(owedRowLink(nobody, { needsYou: true })).toBe('?view=people-ops&page=needs-you');
        expect(owedRowLink(nobody, { needsYou: false })).toBe('admin');
        expect(owedRowLink(nobody)).toBe('admin');
    });

    // The Override is a People Ops act. With People Ops off it is refused, so it is never offered: the whole desk is told
    // nobody can act yet, never one holder told to Override what the switch refuses.
    it('People Ops off, every desk holder recused by the chain: the whole desk told nobody can yet, no Override offered', async () => {
        h.peopleOpsOn = false;
        h.holders = { 'admin:user:ban': [U.placer, U.desk, U.desk2], 'hr:case:override_recusal': [U.desk2], 'hr:view': [U.desk2] };
        h.db.tables.units.push({ id: 8, organization_id: ORG, parent_unit_id: null, leader_id: U.desk2 });
        h.db.tables.units.push({ id: 7, organization_id: ORG, parent_unit_id: 8, leader_id: U.desk });
        (h.db.tables.users.find((u) => u.id === U.appellant) as Row).unit_id = 7;
        const a = await fileAppeal();
        expect(h.notices).toEqual([expect.objectContaining({
            to: { permission: 'admin:user:ban' }, source: 'ban', sourceId: String(a.id), body: OWED_ROUTE_WORDS.nobody,
        })]);
        // The nobody tier's mark, no Override's: with People Ops off, Action required is no holder's to open, so the bell opens the desk.
        const nobody = h.notices[0] as { source: string; sourceId: string; link: string; metadata: Record<string, unknown> };
        expect(nobody.metadata).toEqual({ appealId: a.id, owedTier: 'nobody' });
        expect(owedRowLink(nobody, { needsYou: false })).toBe('admin');
        // Why: the Override it would have offered is refused by the switch.
        const perms = [...BAN, 'hr:case:override_recusal', 'hr:view', 'hr:manager', 'user:manage:self'];
        const ov = await dispatch({ id: U.desk2, permissions: perms }, 'hr:override_recusal', { caseId: String(caseOf(a.id).id), reason: 'Nobody else can.' });
        expect({ s: ov.statusCode, m: ov.body?.message }).toEqual({ s: 403, m: 'People Ops is not enabled for this organization.' });
    });

    it('an Override holder who cannot open People Ops (no hr:view) is never the override tier: the whole desk told nobody can yet', async () => {
        h.holders = { 'admin:user:ban': [U.placer, U.desk, U.desk2], 'hr:case:override_recusal': [U.desk2], 'hr:view': [] };
        h.db.tables.units.push({ id: 8, organization_id: ORG, parent_unit_id: null, leader_id: U.desk2 });
        h.db.tables.units.push({ id: 7, organization_id: ORG, parent_unit_id: 8, leader_id: U.desk });
        (h.db.tables.users.find((u) => u.id === U.appellant) as Row).unit_id = 7;
        await fileAppeal();
        expect(h.notices).toEqual([expect.objectContaining({ to: { permission: 'admin:user:ban' }, body: OWED_ROUTE_WORDS.nobody })]);
        // With hr:view as well, the same holder is the override tier (the rule above is the switch and the view, nothing else).
        h.holders = { ...h.holders, 'hr:view': [U.desk2] };
        h.notices.length = 0;
        h.db.tables.organization_ban_appeals.length = 0;
        h.db.tables.hr_applications.length = 0;
        await fileAppeal();
        expect(h.notices).toEqual([expect.objectContaining({ to: { users: [U.desk2] }, body: OWED_ROUTE_WORDS.override })]);
    });

    // hr:view is every member's self-service, so its holder LIST is the roster, cut at the holder cap in a large org. An Override
    // holder past the cut still opens People Ops: the routing asks them, never the list.
    it('an Override holder who opens People Ops is the override tier though the roster-wide hr:view list is cut without them', async () => {
        h.holders = { 'admin:user:ban': [U.placer, U.desk, U.desk2], 'hr:case:override_recusal': [U.desk2], 'hr:view': [U.desk2] };
        h.listCut = ['hr:view'];
        h.db.tables.units.push({ id: 8, organization_id: ORG, parent_unit_id: null, leader_id: U.desk2 });
        h.db.tables.units.push({ id: 7, organization_id: ORG, parent_unit_id: 8, leader_id: U.desk });
        (h.db.tables.users.find((u) => u.id === U.appellant) as Row).unit_id = 7;
        await fileAppeal();
        expect(h.notices).toEqual([expect.objectContaining({ to: { users: [U.desk2] }, body: OWED_ROUTE_WORDS.override })]);
    });
});
