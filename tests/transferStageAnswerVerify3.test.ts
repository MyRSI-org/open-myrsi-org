// Driven over the row store (the real query chain), as tests/transferStageAnswerVerify2.test.ts.
//
// 1. A request or a proposal is answered alike whatever the origin of the transfer already open about the member. The
//    one-open check (transfers.ts openTransfer) reads every open transfer, a court's (judgment) and a finding's (hr_case)
//    included, and openTransferSeen decides by who the opener is, never by the origin: the losing lead, the member and a
//    full reader are refused ("A transfer is already open for this member.") beside a request, a proposal, a court's or a
//    finding's transfer alike, and one withheld from the opener (Sealed, not on its list) blocks nothing whatever its origin.
//    Before, the lead's proposal OPENED beside a sanction's transfer and was refused beside any other: a success said the
//    open one was a sanction's (and, on a closed hearing, that a court had ordered it).
// 2. The one origin signal left, written down: a lead's decline of a court's transfer answers the judgment's row, and
//    the Justice relay sends the STAFF topic's id-less `government_update { kind: 'judgment' }` inside the lead's
//    request, which their stream joins on `hr:view`. It is pinned as exactly that: no id for a closed hearing, nothing
//    else on it, and every other signal the decline sends the same as for a request.
// 3. A decline that lost its compare-and-set is refused in words (409 TRANSFER_CHANGED), never answered "declined", and the
//    post's decline writes its decision line and closes the post stage's owed notice only once it holds the case.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const race = vi.hoisted(() => ({ onDecline: null as null | (() => void) }));

vi.mock('../lib/db/common', async (o) => {
    const base = (await import('./fixtures/sanctionsWorld')).mockCommon(await o()) as Record<string, unknown> & {
        supabase: { from: (t: string) => Record<string, unknown>; rpc: unknown };
    };
    const from = base.supabase.from;
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => {
                const q = from(t) as { insert: (r: unknown) => unknown; update: (p: unknown) => unknown; ilike: unknown; eq: (c: string, v: unknown) => unknown };
                if (t === 'hr_applications' || t === 'hr_transfer_requests') {
                    const insert = q.insert;
                    q.insert = (r: unknown) => insert(Array.isArray(r) ? r.map((x) => ({ id: randomUUID(), ...x })) : { id: randomUUID(), ...(r as object) });
                }
                if (t === 'hr_applications') {
                    const update = q.update;
                    q.update = (p: unknown) => {
                        if (race.onDecline && (p as { outcome?: unknown }).outcome === 'declined') { race.onDecline(); race.onDecline = null; }
                        return update(p);
                    };
                }
                if (t === 'users') q.ilike = (c: string, v: unknown) => q.eq(c, v);
                return q;
            },
        },
    };
});
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));
vi.mock('../lib/db/personnelChanges', async (o) => ({ ...(await o() as Record<string, unknown>), recordChanges: async () => undefined }));

const { W, ORG, U, CASE, JUDGMENT, resetSanctionsWorld, tracker, upheld, manager } = await import('./fixtures/sanctionsWorld');
const { rows, ROLE } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const C = await import('../lib/db/hrCases');
const { applySanctions } = await import('../lib/db/sanctions');
const { isStaffEvent } = await import('../lib/db/common');
const { joinsStaffChannel } = await import('../lib/liveWire');

const UNIT = { squad: 101, gamma: 102 } as const;
const hr = { userId: U.owner, permissions: ['hr:manager'] };
const me = (userId: number) => ({ userId, permissions: [] as string[] });
const DECLINE_WHY = 'Not while the wing is deployed.';
const HR_WHY = 'The posting cannot be made this cycle.';
const GOV_CASE = '00000000-0000-4000-8000-0000000000c1';

beforeEach(() => {
    resetSanctionsWorld();
    race.onDecline = null;
    const t = W.db.tables;
    t.units = [
        ...t.units.map((u) => (u.id === UNIT.squad ? { ...u, name: 'Squad' } : u)),
        { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' },
    ];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
    t.notifications = [];
    // The judgment and its hearing, as Justice holds them: entered, the hearing CLOSED by its accused (the subject).
    t.government_judgments = [{ id: JUDGMENT, organization_id: ORG, case_id: GOV_CASE, state: 'entered' }];
    t.government_cases = [{ id: GOV_CASE, organization_id: ORG, state: 'decided', hearing_closed: true, accused_id: U.subject }];
});

/** The court's transfer of the subject to Gamma (sanction source judgment JUDGMENT): its People Ops case. */
const judgmentTransfer = async () => {
    const [res] = await applySanctions(ORG, { kind: 'court', id: U.owner }, { kind: 'judgment', id: JUDGMENT }, [
        { key: 'unit_transfer', kind: 'unit_transfer', mode: 'does', targetUserId: U.subject, params: { to_unit_id: UNIT.gamma } },
    ]);
    return rows('sanction_actions', { id: res.sanctionId })[0].transfer_case_id as string;
};

/** People Ops' finding's transfer of the subject to Gamma (origin hr_case): its People Ops case. */
const findingTransfer = async () => {
    await C.recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'unit_transfer', params: { toUnitId: UNIT.gamma } }]));
    const [row] = tracker({ kind: 'unit_transfer' });
    return row.transfer_case_id as string;
};

/** Every way a transfer about the subject comes to be open, by its origin. */
const OPENERS: ReadonlyArray<readonly [string, () => Promise<string>]> = [
    ['self', async () => (await T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'Gamma flies more.' })).caseId],
    ['staff', async () => (await T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing the wings.' })).caseId],
    ['judgment', judgmentTransfer],
    ['hr_case', findingTransfer],
];

const openTransfers = () => rows('hr_applications', { kind: 'transfer', subject_user_id: U.subject }).filter((c) => c.outcome === null);
const ALREADY_OPEN = { httpStatus: 409, clientCode: 'TRANSFER_OPEN', message: T.TRANSFER_WORDS.alreadyOpen };

/** The staff-topic signals a call sends (what every stream that joins staff hears), by event and payload. */
const staffSignalsOf = async (act: () => Promise<unknown>) => {
    W.broadcasts.length = 0;
    await act();
    return W.broadcasts.filter((b) => isStaffEvent(b.event)).map((b) => ({ event: b.event, payload: b.payload }));
};

describe('A request or a proposal is answered alike whatever the open transfer\'s origin', () => {
    it('control: with People Ops\' proposal open on their desk, the lead\'s own proposal is refused, "A transfer is already open"', async () => {
        await T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing the wings.' });
        await expect(T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' }))
            .rejects.toMatchObject(ALREADY_OPEN);
    });

    it('with a court\'s transfer open on their desk, the lead\'s proposal is refused alike (it no longer opens beside it)', async () => {
        const caseId = await judgmentTransfer();
        expect(rows('hr_applications', { id: caseId })[0]).toMatchObject({ origin: 'judgment', outcome: null, ladder_stage: 'losing_unit' });
        await expect(T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' }),
            'the proposal opened beside the court\'s transfer: the lead now knows it is a sanction\'s')
            .rejects.toMatchObject(ALREADY_OPEN);
        expect(openTransfers()).toHaveLength(1);
    });

    it('with a finding\'s transfer open on their desk (origin hr_case), the lead\'s proposal is refused alike', async () => {
        const caseId = await findingTransfer();
        expect(rows('hr_applications', { id: caseId })[0]).toMatchObject({ origin: 'hr_case', outcome: null, ladder_stage: 'losing_unit' });
        await expect(T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' }),
            'the proposal opened beside the finding\'s transfer: the lead now knows it is a sanction\'s')
            .rejects.toMatchObject(ALREADY_OPEN);
        expect(openTransfers()).toHaveLength(1);
    });

    it.each(OPENERS)('beside an open transfer of origin %s, the lead, the member and People Ops get the same refusal and nothing opens', async (_origin, open) => {
        await open();
        const before = openTransfers().length;
        await expect(T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' })).rejects.toMatchObject(ALREADY_OPEN);
        await expect(T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'Gamma flies more.' })).rejects.toMatchObject(ALREADY_OPEN);
        await expect(T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing the wings.' })).rejects.toMatchObject(ALREADY_OPEN);
        expect(openTransfers()).toHaveLength(before);
    });

    it.each(OPENERS.filter(([o]) => o === 'self' || o === 'judgment'))(
        'a Sealed one of origin %s withheld from People Ops blocks nothing: the proposal opens beside it, as for a member with none',
        async (_origin, open) => {
            const sealed = await open();
            rows('hr_applications', { id: sealed })[0].sensitivity = 'sealed';
            const beside = await T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing the wings.' });
            expect(Object.keys(beside)).toEqual(['caseId']);
            expect(beside.caseId).not.toBe(sealed);
            expect(rows('hr_applications', { id: beside.caseId })[0]).toMatchObject({ origin: 'staff', outcome: null });
        },
    );

    it('a sanction\'s transfer still opens beside the member\'s own request (the sanction opening is unchanged)', async () => {
        const own = await T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'Gamma flies more.' });
        const court = await judgmentTransfer();
        expect(court).not.toBe(own.caseId);
        expect(openTransfers().map((c) => c.origin).sort()).toEqual(['judgment', 'self']);
    });
});

describe('The Justice relay at a lead\'s decline, the one origin signal left (documented)', () => {
    it('a court\'s decline sends what a request\'s sends, plus ONE id-less judgment relay and nothing on it', async () => {
        // The lead holds hr:view alone (a member default) and is not on the Client role: their stream joins the staff topic,
        // and a judgment's relay is a staff event.
        expect(joinsStaffChannel(['hr:view'], { roleId: ROLE.member, clientRoleId: ROLE.client })).toBe(true);
        expect(isStaffEvent('government_update')).toBe(true);

        // The same lead declines a transfer the member asked for: what their stream hears.
        const own = await T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'Gamma flies more.' });
        const fromRequest = await staffSignalsOf(() => T.answerTransferStage(ORG, me(U.lead), { caseId: own.caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' }));
        expect(fromRequest).toEqual([{ event: 'hr_update', payload: { kind: 'case' } }]);

        // A court's transfer about the same member, the same lead, the same row, the same press.
        const caseId = await judgmentTransfer();
        const fromCourt = await staffSignalsOf(() => T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' }));

        // The relay (lib/db/government/justice/relay.ts): no id for a closed hearing, no member, no case, nothing else.
        expect(fromCourt.filter((s) => s.event === 'government_update')).toEqual([{ event: 'government_update', payload: { kind: 'judgment' } }]);
        // Everything else the decline sends is what a request's sends.
        expect(fromCourt.filter((s) => s.event !== 'government_update')).toEqual(fromRequest);
    });
});

describe('A decline that lost its compare-and-set is not answered as declined, and closes nothing', () => {
    /** A court's transfer at the post: both leads approved. */
    const atThePost = async () => {
        const caseId = await judgmentTransfer();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        return caseId;
    };
    const declinedLines = (caseId: string) => rows('hr_application_logs', { application_id: caseId }).filter((l) => l.action_type === 'transfer_declined');
    const postResolves = (caseId: string, from: number) => W.resolves.slice(from).filter((r) => r.source === T.TRANSFER_STAGE_SOURCE && r.sourceId === caseId);

    it('control: People Ops\' decline at the post that holds the case writes its line, closes the post\'s owed notice and tells', async () => {
        const caseId = await atThePost();
        const from = W.resolves.length;
        await expect(T.answerTransferForLead(ORG, hr, { caseId, answer: 'declined', reason: HR_WHY })).resolves.toEqual({ caseId, stage: 'declined' });
        expect(rows('hr_applications', { id: caseId })[0].outcome).toBe('declined');
        expect(declinedLines(caseId)).toHaveLength(1);
        expect(String(declinedLines(caseId)[0].message)).toContain(HR_WHY);
        expect(postResolves(caseId, from)).toHaveLength(1);
        expect(W.notices.filter((n) => n.source === T.TRANSFER_DECLINED_SOURCE).length).toBeGreaterThan(0);
    });

    it('People Ops declines at the post while another posts it: the member was moved, so the decline is refused in words', async () => {
        const caseId = await atThePost();
        const from = W.resolves.length;
        // The post wins the case (its claim, its move, its Approved) between the decline's read and its write.
        race.onDecline = () => {
            rows('hr_applications', { id: caseId })[0].outcome = 'posted';
            rows('hr_transfer_requests', { case_id: caseId })[0].status = 'Approved';
            rows('users', { id: U.subject })[0].unit_id = UNIT.gamma;
        };
        const answer = T.answerTransferForLead(ORG, hr, { caseId, answer: 'declined', reason: HR_WHY });
        await expect(answer, 'a lost decline is answered as a decline')
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED', message: T.TRANSFER_WORDS.changed });
        expect(W.notices.filter((n) => n.source === T.TRANSFER_DECLINED_SOURCE)).toEqual([]);
        expect(declinedLines(caseId)).toEqual([]);
        expect(postResolves(caseId, from)).toEqual([]);
    });

    it('a post that gave its claim back: the case waits on its post with its owed notice still open', async () => {
        const caseId = await atThePost();
        const claimedAt = new Date().toISOString();
        race.onDecline = () => {
            // The post's claim lands between the decline's read and its write ...
            Object.assign(rows('hr_applications', { id: caseId })[0], { outcome: 'posted', decided_by: U.worker, decided_at: claimedAt });
        };
        const from = W.resolves.length;
        await expect(T.answerTransferForLead(ORG, hr, { caseId, answer: 'declined', reason: HR_WHY }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED' });
        // ... and its move then misses (the member's unit changed), so postTransfer gives the claim back, as it does.
        const c = rows('hr_applications', { id: caseId })[0];
        if (c.outcome === 'posted' && c.decided_at === claimedAt) Object.assign(c, { outcome: null, decided_by: null, decided_at: null });

        // The case is open, waiting on its post, its request Pending: nobody declined it.
        expect(c.outcome).toBeNull();
        expect(rows('hr_transfer_requests', { case_id: caseId })[0].status).toBe('Pending');
        // The lost decline closed nothing (People Ops' "A transfer is ready to post" stays owed) and wrote no decision line.
        expect(postResolves(caseId, from), 'the open post lost its owed notice to a decline that did not happen').toEqual([]);
        expect(declinedLines(caseId)).toEqual([]);
    });

    it('a lead\'s decline that lost to a withdrawal is answered in words, not "Declined."', async () => {
        const { caseId } = await T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'Gamma.' });
        race.onDecline = () => {
            rows('hr_applications', { id: caseId })[0].outcome = 'withdrawn';
            rows('hr_transfer_requests', { case_id: caseId })[0].status = 'Cancelled';
        };
        await expect(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED', message: T.TRANSFER_WORDS.changed });
        expect(rows('hr_applications', { id: caseId })[0].outcome).toBe('withdrawn');
        expect(W.notices.filter((n) => n.source === T.TRANSFER_DECLINED_SOURCE)).toEqual([]);
    });
});
