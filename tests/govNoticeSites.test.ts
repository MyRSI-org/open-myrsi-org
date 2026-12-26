import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The Government handlers tell only of a real change, through the tier (lib/db/government/notices.ts)
// =============================================================================
// notifyOrg is gone. Each writer returns the row it changed, or null; the handler hands a real change to the tiered notice
// for its event, and a no-op tells nobody. A conclusion, a repeal, a motion raised, concluded or cancelled, a revoke and a
// phase move are record changes: no notice. The notices' own audiences and words are tests/govNoticeTiers.test.ts.

const ORG = 'org-1';
const ORDER = '0f3c2a9e-1b2c-4d5e-8f90-1234567890ab';

const w = vi.hoisted(() => ({
    result: { id: 41, title: 'Secret Treaty Act', status: 'Voting' } as Record<string, unknown> | null,
    calls: [] as Array<{ fn: string; args: unknown[] }>,
}));
vi.mock('../lib/db.js', () => {
    const fn = (name: string) => vi.fn(async (...args: unknown[]) => { w.calls.push({ fn: name, args }); return w.result; });
    return {
        createElection: fn('createElection'), callByElection: fn('callByElection'), cancelElection: fn('cancelElection'),
        certifyElection: fn('certifyElection'), proposeLegislation: fn('proposeLegislation'), startLegislationVote: fn('startLegislationVote'),
        concludeLegislationVote: fn('concludeLegislationVote'), vetoLegislation: fn('vetoLegislation'), repealLegislation: fn('repealLegislation'),
        createMotion: fn('createMotion'), startMotionVote: fn('startMotionVote'), closeMotion: fn('closeMotion'), cancelMotion: fn('cancelMotion'), withdrawMotion: fn('withdrawMotion'),
        createGovernmentOrder: fn('createGovernmentOrder'), updateGovernmentOrder: fn('updateGovernmentOrder'), revokeGovernmentOrder: fn('revokeGovernmentOrder'),
        advanceElection: fn('advanceElection'), updateElection: fn('updateElection'), voidElection: fn('voidElection'),
        restructureGovernment: fn('restructureGovernment'),
    };
});
const sent = vi.hoisted(() => ({ calls: [] as Array<{ fn: string; args: unknown[] }> }));
vi.mock('../lib/db/government/notices.js', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const rec = (name: string) => vi.fn(async (...args: unknown[]) => { sent.calls.push({ fn: name, args }); return 1; });
    return {
        ...actual,
        noticeElectionCalled: rec('noticeElectionCalled'), noticeElectionCancelled: rec('noticeElectionCancelled'),
        noticeCertified: rec('noticeCertified'), noticeBillProposed: rec('noticeBillProposed'), noticeBillVoteOpen: rec('noticeBillVoteOpen'),
        noticeBillVetoed: rec('noticeBillVetoed'), noticeMotionVoteOpen: rec('noticeMotionVoteOpen'), noticeOrderIssued: rec('noticeOrderIssued'),
    };
});

// A revoke and a void also answer the court's open rows for that order or election (tests/justiceActionPairs.test.ts).
vi.mock('../lib/db/government/justice/actions.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    answerDeskSanctions: async () => 0,
}));

const { governmentActions } = await import('../api/actions/government');
const { BadRequest } = await import('../api/actions/badRequest');
type Handler = (p: Record<string, unknown>) => Promise<unknown>;
const gov = governmentActions as unknown as Record<string, Handler>;
const ACTOR = { id: 7, permissions: ['gov:view', 'gov:manage', 'gov:admin', 'gov:electoral_officer'] };

describe('the handlers tell only of a real change, through the tier', () => {
    beforeEach(() => { sent.calls = []; w.calls = []; w.result = { id: 41, title: 'Secret Treaty Act', status: 'Voting' }; });

    // [action, payload, the notice it sends, the arguments after the org]. An fyi names the actor (7) last, to be left
    // out of their own act's notice; a vote opening is owed work and names nobody.
    const SITES: Array<[string, Record<string, unknown>, string, unknown[]]> = [
        ['gov:create_election', { electionData: { title: 'x' } }, 'noticeElectionCalled', [41, false, 7]],
        ['gov:call_by_election', { electionData: { title: 'x' } }, 'noticeElectionCalled', [41, true, 7]],
        ['gov:cancel_election', { electionId: 5, reason: 'r' }, 'noticeElectionCancelled', [5, 7]],
        ['gov:certify_results', { electionId: 5 }, 'noticeCertified', [5, 7]],
        ['gov:propose_legislation', { legislationId: 8 }, 'noticeBillProposed', [8, 7]],
        ['gov:start_legislation_vote', { legislationId: 8 }, 'noticeBillVoteOpen', [8]],
        ['gov:veto_legislation', { legislationId: 8, reason: 'r' }, 'noticeBillVetoed', [8, 7]],
    ];

    it.each(SITES)('%s → %s once', async (action, payload, notice, args) => {
        await gov[action]({ ...payload, userId: 7, organizationId: ORG, user: ACTOR });
        expect(sent.calls).toEqual([{ fn: notice, args: [ORG, ...args] }]);
    });

    it.each(SITES)('%s that changed nothing (null) tells nobody', async (action, payload) => {
        w.result = null;
        await gov[action]({ ...payload, userId: 7, organizationId: ORG, user: ACTOR });
        expect(sent.calls).toEqual([]);
    });

    it('a motion vote opening is owed by its restricted seats (handed through), and a no-op tells nobody', async () => {
        w.result = { id: 3, title: 'Motion to Censure Vex', status: 'Voting', restrictedTo: [1, 3] };
        await gov['gov:start_motion_vote']({ motionId: 3, organizationId: ORG });
        expect(sent.calls).toEqual([{ fn: 'noticeMotionVoteOpen', args: [ORG, 3, [1, 3]] }]);
        sent.calls = [];
        w.result = null;
        await gov['gov:start_motion_vote']({ motionId: 3, organizationId: ORG });
        expect(sent.calls).toEqual([]);
    });

    it('an order is announced only when this call put it in force, with its scope', async () => {
        w.result = { id: ORDER, status: 'active', published: true, appliesToAll: false, unitIds: [50] };
        await gov['gov:create_order']({ input: {}, userId: 7, organizationId: ORG });
        await gov['gov:update_order']({ orderId: ORDER, patch: { status: 'active' }, userId: 7, organizationId: ORG });
        expect(sent.calls.map((c) => c.fn)).toEqual(['noticeOrderIssued', 'noticeOrderIssued']);
        expect(sent.calls[0].args).toEqual([ORG, ORDER, w.result, 7]);
        sent.calls = [];
        w.result = { id: ORDER, status: 'draft', published: false, appliesToAll: true, unitIds: [] };
        await gov['gov:create_order']({ input: {}, userId: 7, organizationId: ORG });
        await gov['gov:update_order']({ orderId: ORDER, patch: { title: 'x' }, userId: 7, organizationId: ORG });
        expect(sent.calls).toEqual([]);
    });

    it('record changes tell nobody: a conclusion, a repeal, a motion raised, concluded or cancelled, a revoke, a phase move', async () => {
        await gov['gov:conclude_legislation_vote']({ legislationId: 8, organizationId: ORG });
        await gov['gov:repeal_legislation']({ legislationId: 8, repealingLegislationId: null, reason: 'Superseded.', organizationId: ORG });
        await gov['gov:create_motion']({ motionData: { title: 'x' }, userId: 7, organizationId: ORG, user: ACTOR });
        await gov['gov:conclude_motion']({ motionId: 3, userId: 7, organizationId: ORG });
        await gov['gov:cancel_motion']({ motionId: 3, userId: 7, organizationId: ORG });
        await gov['gov:withdraw_motion']({ motionId: 3, userId: 7, organizationId: ORG });
        await gov['gov:revoke_order']({ orderId: ORDER, reason: 'Done.', organizationId: ORG, user: ACTOR });
        await gov['gov:advance_election']({ electionId: 5, userId: 7, organizationId: ORG });
        await gov['gov:update_election']({ electionId: 5, updates: {}, userId: 7, organizationId: ORG });
        await gov['gov:void_election']({ electionId: 5, reason: 'r', userId: 7, organizationId: ORG });
        expect(sent.calls).toEqual([]);
        expect(w.calls.map((c) => c.fn)).toEqual([
            'concludeLegislationVote', 'repealLegislation', 'createMotion', 'closeMotion', 'cancelMotion', 'withdrawMotion', 'revokeGovernmentOrder',
            'advanceElection', 'updateElection', 'voidElection',
        ]);
    });

    // Each handler hands its writer exactly what it needs: the actor (the record names who did it and resolves owed rows
    // in their name), the reason, the vote's length. A dropped or swapped argument is a wrong record, so each is pinned.
    it('every handler passes its arguments through to its writer, the actor included', async () => {
        const updates = { votingEnd: '2030-01-01T00:00:00Z' };
        const electionData = { title: 'Captaincy' };
        const motionData = { title: 'Adjourn' };
        await gov['gov:advance_election']({ electionId: 5, userId: 7, organizationId: ORG, user: ACTOR });
        await gov['gov:void_election']({ electionId: 5, reason: 'Winner resigned', userId: 7, organizationId: ORG });
        await gov['gov:update_election']({ electionId: 5, updates, userId: 7, organizationId: ORG, user: ACTOR });
        await gov['gov:cancel_election']({ electionId: 5, reason: 'Called in error', userId: 7, organizationId: ORG });
        await gov['gov:conclude_motion']({ motionId: 3, userId: 7, organizationId: ORG });
        await gov['gov:cancel_motion']({ motionId: 3, userId: 7, organizationId: ORG });
        await gov['gov:withdraw_motion']({ motionId: 3, userId: 7, organizationId: ORG });
        await gov['gov:start_motion_vote']({ motionId: 3, durationHours: 6, organizationId: ORG });
        await gov['gov:create_election']({ electionData, userId: 7, organizationId: ORG, user: ACTOR });
        await gov['gov:call_by_election']({ electionData, userId: 7, organizationId: ORG, user: ACTOR });
        await gov['gov:create_motion']({ motionData, userId: 7, organizationId: ORG, user: ACTOR });
        await gov['gov:veto_legislation']({ legislationId: 8, reason: 'Unconstitutional', userId: 7, organizationId: ORG });
        await gov['gov:certify_results']({ electionId: 5, userId: 7, organizationId: ORG, user: ACTOR });
        await gov['gov:propose_legislation']({ legislationId: 8, userId: 7, organizationId: ORG });
        await gov['gov:repeal_legislation']({ legislationId: 8, repealingLegislationId: 9, reason: 'Superseded.', organizationId: ORG });
        await gov['gov:revoke_order']({ orderId: ORDER, reason: 'Done.', organizationId: ORG, user: ACTOR });
        expect(w.calls).toEqual([
            { fn: 'advanceElection', args: [5, ORG, 7, ACTOR] },
            { fn: 'voidElection', args: [5, 7, 'Winner resigned', ORG] },
            { fn: 'updateElection', args: [5, updates, ORG, 7, ACTOR] },
            { fn: 'cancelElection', args: [5, 7, 'Called in error', ORG] },
            { fn: 'closeMotion', args: [ORG, 3, 'user:7'] },
            { fn: 'cancelMotion', args: [3, ORG, 7] },
            { fn: 'withdrawMotion', args: [3, ORG, 7] },
            { fn: 'startMotionVote', args: [3, ORG, 6] },
            { fn: 'createElection', args: [{ ...electionData, userId: 7 }, ORG, ACTOR] },
            { fn: 'callByElection', args: [{ ...electionData, userId: 7 }, ORG, ACTOR] },
            { fn: 'createMotion', args: [{ ...motionData, userId: 7 }, ORG, ACTOR] },
            { fn: 'vetoLegislation', args: [8, 7, 'Unconstitutional', ORG] },
            { fn: 'certifyElection', args: [5, 7, ORG, ACTOR] },
            { fn: 'proposeLegislation', args: [8, ORG, 7] },
            { fn: 'repealLegislation', args: [8, 9, ORG, 'Superseded.'] },
            { fn: 'revokeGovernmentOrder', args: [ORDER, 'Done.', ACTOR, ORG] },
        ]);
    });

    it('a revoke and a repeal without a reason are a 400 in words, before the database is asked', async () => {
        for (const reason of [undefined, null, '', '   ', 42]) {
            await expect(gov['gov:revoke_order']({ orderId: ORDER, reason, organizationId: ORG, user: ACTOR })).rejects.toBeInstanceOf(BadRequest);
            await expect(gov['gov:repeal_legislation']({ legislationId: 8, reason, organizationId: ORG })).rejects.toBeInstanceOf(BadRequest);
        }
        expect(w.calls).toEqual([]);
    });

    it('apply_template refuses an unknown template and a missing base (400), before any read', async () => {
        for (const templateId of [undefined, 'military_junta', 'westminster', '']) {
            await expect(gov['gov:apply_template']({ templateId, baseVersion: 'v1..', organizationId: ORG, user: ACTOR })).rejects.toBeInstanceOf(BadRequest);
        }
        await expect(gov['gov:apply_template']({ templateId: 'two_chamber', organizationId: ORG, user: ACTOR })).rejects.toBeInstanceOf(BadRequest);
        expect(w.calls).toEqual([]);
        await gov['gov:apply_template']({ templateId: 'two_chamber', baseVersion: 'v1..', organizationId: ORG, user: ACTOR });
        expect(w.calls).toEqual([{ fn: 'restructureGovernment', args: [ORG, ACTOR, { templateId: 'two_chamber', baseVersion: 'v1..', adoptTabs: undefined }] }]);
    });
});
