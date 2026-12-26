import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Org ban — the write side
// =============================================================================
// The guards that decide WHO may be banned, and the two self-scoped actions a
// banned member can still reach.
//
// The load-bearing ones:
//   • Peers do not ban peers: anyone holding admin:user:ban is out of reach, so a
//     disagreement between admins cannot be settled by whoever clicks first. That
//     also protects the org owner, since the Admin role carries every permission.
//   • A backstop still refuses any ban that would leave nobody able to lift one —
//     ban:lift sits behind the ban gate itself.
//   • targetUserId is a TARGET-identity field the dispatcher does NOT force, so
//     every guard runs against the resolved row rather than the caller's claim —
//     including the Discord id the ban is anchored on, which is read from the
//     users row and never accepted from the request.
//   • ban:submit_appeal is reachable BY A BANNED USER. It must resolve the ban
//     from the actor's own status, never from a client-supplied ban id.

const h = vi.hoisted(() => ({
    target: null as any,
    bannedLifters: new Set<number>(),
    notice: null as any,
    createdBan: null as any,
    calls: [] as Array<{ fn: string; args: any[] }>,
    audits: [] as any[],
    notifications: [] as any[],
    resolves: [] as any[],
    notifyThrows: false,
    resolveThrows: false,
    reviewers: [7, 8] as number[],
    reviewersThrow: false,
    revokeThrows: false,
    sanctionAnswers: [] as unknown[][],
    appealCalls: [] as unknown[][],
    appealThrows: false,
}));

const record = (fn: string, ...args: any[]) => { h.calls.push({ fn, args }); };

vi.mock('../lib/audit.js', () => ({ securityAudit: (r: any) => { h.audits.push(r); } }));
// The spine, mocked: the factory lists every export the handlers' imports reach, or vitest throws on use.
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: async (org: string, uid: number, input: any) => { h.notifications.push({ org, uid, input }); return { id: 1 }; },
    notify: async (input: any) => {
        if (h.notifyThrows) throw new Error('notify blew up');
        h.notifications.push(input);
        return { recipientIds: input.to?.users ?? [], notificationIds: [] };
    },
    resolveNotifications: async (input: any) => {
        if (h.resolveThrows) throw new Error('resolve blew up');
        h.resolves.push(input);
        return 1;
    },
}));
// The suspension gates and the sanctionId answers (lib/db/sanctions.ts) are proved in their own tests
// (tests/suspensionGates.test.ts, tests/sanctionTrackerOneList.test.ts); here they pass, and the answer is recorded.
vi.mock('../lib/db/sanctions.js', () => ({
    assertNotSuspended: async () => undefined, assertIssuanceNotSuspended: async () => undefined,
    assertListingReopenNotSuspended: async () => undefined, assertSanctionAnswerable: async () => ({ id: 'sanction-1' }),
    answerSanctionAction: async (...a: unknown[]) => { h.sanctionAnswers.push(['answer', ...a]); },
    answerMatchingSanctions: async () => 0,
}));
vi.mock('../lib/db/sanctionNotices.js', () => ({ withdrawOwedSanctionsOf: async () => 0 }));
// The appeal's case writers, as spies (their behaviour: tests/banAppealCase.test.ts).
vi.mock('../lib/db/banAppealCases.js', () => ({
    submitBanAppeal: async (...a: unknown[]) => { h.appealCalls.push(['submit', ...a]); return { id: 900 }; },
    decideBanAppeal: async (...a: unknown[]) => { h.appealCalls.push(['decide', ...a]); return { appealId: 900 }; },
    addBanAppealNote: async (...a: unknown[]) => { h.appealCalls.push(['note', ...a]); return { entryId: '1' }; },
    resolveAppealOwedOfBan: async (...a: unknown[]) => { h.appealCalls.push(['liftResolve', ...a]); if (h.appealThrows) throw new Error('down'); },
}));
vi.mock('../lib/db.js', () => ({
    loadBanTarget: async (org: string, id: unknown) => { record('loadBanTarget', org, id); if (!h.target) throw new Error('That member is not in this organization.'); return h.target; },
    filterActivelyBanned: async () => h.bannedLifters,
    createBan: async (org: string, input: any, actor: number) => { record('createBan', org, input, actor); return h.createdBan; },
    liftBan: async (org: string, banId: unknown, actor: number, reason?: unknown) => { record('liftBan', org, banId, actor, reason); return { id: Number(banId), userId: 42 }; },
    listBans: async (org: string, opts: any) => { record('listBans', org, opts); return []; },
    getBanNotice: async (org: string, uid: number) => { record('getBanNotice', org, uid); return h.notice; },
    getBanReviewerIds: async () => { if (h.reviewersThrow) throw new Error('Could not check permissions. Try again.'); return h.reviewers; },
    vacateAllPositions: async (uid: number, org: string, reason: string) => { record('vacateAllPositions', uid, org, reason); return 0; },
    releaseBillVotesOf: async (org: string, ids: number[]) => { record('releaseBillVotesOf', org, ids); },
    onMemberGone: async (org: string, uid: number) => { record('onMemberGone', org, uid); },
    resolveOwedDeparture: async (org: string, uid: number, by: unknown) => { record('resolveOwedDeparture', org, uid, by); return 1; },
    dropPushSubscriptions: async (uid: number) => { record('dropPushSubscriptions', uid); if (h.revokeThrows) throw new Error('nope'); },
}));

const { banActions, TEMPORARY_REMOVAL_WORDS } = await import('../api/actions/bans');

const ORG = 'org-1';
const ACTOR = 3;
const called = (fn: string) => h.calls.filter(c => c.fn === fn);

beforeEach(() => {
    h.target = { id: 42, discordId: '123456789', authUserId: 'target-auth' };
    h.bannedLifters = new Set<number>();
    h.notice = null;
    h.createdBan = { id: 77, userId: 42, reason: 'spam', expiresAt: null };
    h.calls = [];
    h.audits = [];
    h.notifications = [];
    h.resolves = [];
    h.notifyThrows = false;
    h.resolveThrows = false;
    h.revokeThrows = false;
    h.reviewersThrow = false;
    h.sanctionAnswers = [];
    h.appealCalls = [];
    h.appealThrows = false;
});

describe('ban:place — who may be banned', () => {
    it('bans a normal member and anchors on the SERVER-read Discord id', async () => {
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never);
        const create = called('createBan')[0];
        expect(create.args[1]).toMatchObject({ userId: 42, discordId: '123456789' });
    });

    // The Discord id is the durable anchor. Accepting it from the request would
    // let a caller pin a ban to an arbitrary identity.
    it('ignores a client-supplied discordId entirely', async () => {
        await banActions['ban:place']({
            organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam',
            discordId: '999999999',
        } as never);
        expect(called('createBan')[0].args[1].discordId).toBe('123456789');
    });

    it('refuses a self-ban', async () => {
        h.target = { id: ACTOR, discordId: '111111111', authUserId: 'actor-auth' };
        await expect(banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: ACTOR, reason: 'x' } as never))
            .rejects.toThrow(/cannot ban yourself/i);
        expect(called('createBan')).toHaveLength(0);
    });

    // PEERS DO NOT BAN PEERS. Without this the rule is "first mover wins": two
    // admins in a disagreement race, and whoever clicks first silently wins,
    // because the loser is locked out of the action that would undo it.
    it('refuses to ban another holder of the ban permission', async () => {
        h.reviewers = [7, 42];                   // the target can ban back
        await expect(banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x' } as never))
            .rejects.toThrow(/cannot be banned/i);
        expect(called('createBan')).toHaveLength(0);
        h.reviewers = [7, 8];
    });

    // Owner protection falls out of the same rule: the Admin role carries every
    // permission, so the owner is a peer. The old guard compared
    // users.auth_user_id — a column nothing in the codebase ever writes — against
    // organizations.owner_id, so it could never fire.
    it('protects the owner by way of the Admin role holding the permission', async () => {
        h.reviewers = [7, 8, 42];
        await expect(banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x' } as never))
            .rejects.toThrow(/cannot be banned/i);
        h.reviewers = [7, 8];
    });

    it('allows banning a member who does NOT hold the permission', async () => {
        h.reviewers = [7, 8];                    // 42 is not among them
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x' } as never);
        expect(called('createBan')).toHaveLength(1);
    });

    // Backstop for state that predates the peer rule — someone banned before they
    // were granted the permission, or a role change handing it to banned members.
    it('refuses when every ban-permission holder is already banned', async () => {
        h.reviewers = [7, 8];
        h.bannedLifters = new Set([7, 8]);
        await expect(banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x' } as never))
            .rejects.toThrow(/nobody able to lift/i);
        expect(called('createBan')).toHaveLength(0);
    });

    // Fail closed: no resolvable holder at all is refused, not waved through.
    it('refuses when the org has no ban-permission holders at all', async () => {
        h.reviewers = [];
        await expect(banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x' } as never))
            .rejects.toThrow(/nobody able to lift/i);
        expect(called('createBan')).toHaveLength(0);
        h.reviewers = [7, 8];
    });

    // The holder lookup fails CLOSED — an unreadable (or saturated) list of who can lift bans
    // refuses the ban before anything is written; it is never read as "nobody can lift".
    it('refuses, writing nothing, when the ban-permission holders cannot be read', async () => {
        h.reviewersThrow = true;
        await expect(banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x' } as never))
            .rejects.toThrow(/could not check permissions/i);
        expect(called('createBan')).toHaveLength(0);
    });

    it('refuses a target outside the org (loadBanTarget is the BOLA guard)', async () => {
        h.target = null;
        await expect(banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 999, reason: 'x' } as never))
            .rejects.toThrow(/not in this organization/i);
        expect(called('createBan')).toHaveLength(0);
    });
});

describe('ban:place — side effects', () => {
    // NOT session revocation. The dispatcher's revocation check sits ABOVE the ban
    // gate and 401s unconditionally, so stamping tokens_valid_from would lock the
    // banned user out of ban:my_notice and ban:submit_appeal — the two actions the
    // exemption list exists to allow — killing the appeal flow entirely. The gate
    // is uncached and runs per request, so the lockout is already immediate.
    it('does NOT revoke the session, which would break the appeal path', async () => {
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never);
        expect(called('revokeUserSessions')).toHaveLength(0);
    });

    // Push is the one channel the gate cannot refuse — it is a server-initiated
    // send, not a request. Left alone, a banned member keeps getting org content.
    it('drops web-push subscriptions', async () => {
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never);
        expect(called('dropPushSubscriptions')[0].args).toEqual([42]);
    });

    // The ban row is the boundary; revocation is a latency optimisation on top.
    it('still succeeds if session revocation fails', async () => {
        h.revokeThrows = true;
        await expect(banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never))
            .resolves.toMatchObject({ id: 77 });
    });

    it('audits the ban with ids only — never the Discord id', async () => {
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never);
        const rec = h.audits.find(a => a.event === 'authz.org_ban.placed');
        expect(rec).toMatchObject({ organizationId: ORG, actorUserId: ACTOR, targetUserId: 42, banId: 77 });
        expect(JSON.stringify(rec)).not.toContain('123456789');
        // The reason is operator free text about a named person — not audit material.
        expect(JSON.stringify(rec)).not.toContain('spam');
    });

    // A departure owed for the member (Part ways without the permission) is answered by a ban for good, by the
    // placer; a temporary ban is a lockout, not a removal, and leaves it owed.
    it('a permanent ban resolves an owed departure; a temporary one does not', async () => {
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never);
        expect(called('resolveOwedDeparture').map((c) => c.args)).toEqual([[ORG, 42, { by: 'user', userId: ACTOR }]]);
        // Banned for good is gone: the owed clearance review and owed grant are answered, by the placer.
        const clearanceOwed = () => h.resolves.filter((r: any) => r.source === 'clearance_review' || r.source === 'clearance_grant');
        expect(clearanceOwed().map((r: any) => [r.source, r.sourceId, r.resolvedBy])).toEqual([
            ['clearance_review', '42', { by: 'user', userId: ACTOR }],
            ['clearance_grant', '42', { by: 'user', userId: ACTOR }],
        ]);
        h.calls = [];
        h.resolves = [];
        h.createdBan = { id: 78, userId: 42, reason: 'spam', expiresAt: '2999-01-01T00:00:00.000Z' };
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never);
        expect(called('resolveOwedDeparture')).toHaveLength(0);
        expect(clearanceOwed()).toHaveLength(0);
    });

    // Banned for good is gone, so their open court cases end and their benches redraw (the behaviour is
    // tests/justiceMemberGone.test.ts); a temporary ban is a lockout and ends nothing.
    it('a permanent ban ends the member\'s court cases; a temporary one does not', async () => {
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never);
        expect(called('onMemberGone').map((c) => c.args)).toEqual([[ORG, 42]]);
        h.calls = [];
        h.createdBan = { id: 79, userId: 42, reason: 'spam', expiresAt: '2999-01-01T00:00:00.000Z' };
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'spam' } as never);
        expect(called('onMemberGone')).toHaveLength(0);
    });
});

// An owed org removal is carried out by a PERMANENT ban. A temporary ban carrying a sanctionId is refused in words
// BEFORE anything is written: a lockout is not a removal, and the row stays owed. A permanent one answers it as done.
describe('ban:place — the owed removal it carries out', () => {
    it('a temporary ban with a sanctionId is refused in words; nothing is written and the row is not answered', async () => {
        await expect(banActions['ban:place']({
            organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x', expiresAt: '2999-01-01T00:00:00.000Z', sanctionId: 'sanction-1',
        } as never)).rejects.toThrow(TEMPORARY_REMOVAL_WORDS);
        expect(called('createBan')).toHaveLength(0);
        expect(h.sanctionAnswers).toHaveLength(0);
    });

    it('a permanent ban with a sanctionId answers that row as done; a temporary one without it answers nothing', async () => {
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x', sanctionId: 'sanction-1' } as never);
        expect(h.sanctionAnswers).toEqual([['answer', ORG, 'sanction-1', ACTOR, 'done']]);
        h.sanctionAnswers = [];
        h.createdBan = { id: 80, userId: 42, reason: 'x', expiresAt: '2999-01-01T00:00:00.000Z' };
        await banActions['ban:place']({ organizationId: ORG, userId: ACTOR, targetUserId: 42, reason: 'x', expiresAt: '2999-01-01T00:00:00.000Z' } as never);
        expect(h.sanctionAnswers).toEqual([]);
    });
});

// The appeal's acts are the case writers (lib/db/banAppealCases.ts; their behaviour: tests/banAppealCase.test.ts). Here:
// what the action hands them is the dispatcher-forced actor and their RESOLVED permissions, never a client ban id.
describe('the appeal actions hand the case writers the actor, never a target', () => {
    it('ban:submit_appeal resolves the ban from the ACTOR: only their id and Discord id go to the writer, never a banId', async () => {
        await banActions['ban:submit_appeal']({
            organizationId: ORG, userId: 42, user: { discordId: '123456789' }, statement: 'please reconsider', banId: 999,
        } as never);
        expect(h.appealCalls).toEqual([['submit', ORG, { userId: 42, discordId: '123456789' }, 'please reconsider']]);
    });

    it('ban:decide_appeal and ban:add_appeal_note pass the actor and their resolved permissions', async () => {
        await banActions['ban:decide_appeal']({ organizationId: ORG, userId: ACTOR, user: { permissions: ['admin:user:ban'] }, appealId: 900, decision: 'upheld' } as never);
        await banActions['ban:add_appeal_note']({ organizationId: ORG, userId: ACTOR, user: { permissions: ['admin:user:ban'] }, appealId: 900, message: 'n' } as never);
        expect(h.appealCalls).toEqual([
            ['decide', ORG, { userId: ACTOR, permissions: ['admin:user:ban'] }, { appealId: 900, decision: 'upheld', reason: undefined }],
            ['note', ORG, { userId: ACTOR, permissions: ['admin:user:ban'] }, { appealId: 900, message: 'n' }],
        ]);
    });

    it('ban:lift answers the lifted ban\'s appeal; a failure there never fails the lift', async () => {
        await banActions['ban:lift']({ organizationId: ORG, userId: ACTOR, banId: 55 } as never);
        expect(h.appealCalls).toEqual([['liftResolve', ORG, 55, { by: 'user', userId: ACTOR }]]);
        h.appealThrows = true;
        await expect(banActions['ban:lift']({ organizationId: ORG, userId: ACTOR, banId: 55 } as never)).resolves.toMatchObject({ id: 55 });
    });

    it('the v15 review and list are gone from the namespace', () => {
        expect(Object.hasOwn(banActions, 'ban:review_appeal')).toBe(false);
        expect(Object.hasOwn(banActions, 'ban:list_appeals')).toBe(false);
    });
});
