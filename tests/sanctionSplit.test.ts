// What the app carries out and what it owes a desk.
//   - removal from office: a title-only seat ends now (the unseat's own path, `removed`, one audit with ids only); a seat
//     with a power is owed to gov:admin; "title-only" is decided ONLY by lib/db/government/internal.ts isApexPosition
//     (an office that is elected, votes, proposes, vetoes, calls elections, issues orders or confers grants has a power);
//     refused in words while Government is off;
//   - a rank demotion: applied when the decider holds admin:user:update, else owed to its holders;
//   - removal from the org: always owed to admin:user:ban, whatever was asked.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
// The seat ends between the sanction's live read and the unseat; the unseat then matches no row (its one 404).
const T = vi.hoisted(() => ({ endedMeanwhile: false }));
vi.mock('../lib/db/government/structure', async (o) => {
    const w = await import('./fixtures/sanctionsWorld');
    const m = w.mockStructure(await o()) as { removePositionHolder: (holderId: number, reason: string, organizationId: string, actor?: unknown) => Promise<void> };
    const { recordGoneDenial } = await import('../lib/db/recordGone');
    return {
        ...m,
        removePositionHolder: async (holderId: number, reason: string, organizationId: string, actor?: unknown) => {
            if (!T.endedMeanwhile) return m.removePositionHolder(holderId, reason, organizationId, actor);
            const seat = w.W.db.tables.government_position_holders.find((r) => r.id === holderId);
            if (seat) Object.assign(seat, { ended_at: new Date().toISOString(), end_reason: 'resigned' });
            throw recordGoneDenial(organizationId, { holderId });
        },
    };
});

const { W, ORG, U, CASE, HELD, SEAT, OFFICE, RANK, S, resetSanctionsWorld, tracker, owedNotices, manager, upheld } = await import('./fixtures/sanctionsWorld');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { recordFinding, FINDING_WORDS_H4A } = await import('../lib/db/hrCases');
const { applySanctions, vacateSeatBySanction, SANCTION_WORDS } = await import('../lib/db/sanctions');
const { BANS_PAGE_LINK } = await import('../lib/db/sanctionNotices');
const { governmentLink } = await import('../lib/governmentLinks');

const seatRow = (id: number) => W.db.tables.government_position_holders.find((r) => r.id === id) as Record<string, unknown>;
const office = (id: number) => W.db.tables.government_positions.find((r) => r.id === id) as Record<string, unknown>;
const SRC = { kind: 'hr_case' as const, id: CASE.routine };
let held: string[];

beforeEach(() => { resetSanctionsWorld(); held = HELD[U.owner]; T.endedMeanwhile = false; });
afterEach(() => { HELD[U.owner] = held; });

describe('removal from office', () => {
    it('a title-only seat ends now through the unseat path, `removed`, with one audit of ids only', async () => {
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'seat_removal', params: { holderId: SEAT.titleOnly } }]));
        expect(S.unseats).toEqual([expect.objectContaining({ holderId: SEAT.titleOnly, reason: 'removed' })]);
        expect(seatRow(SEAT.titleOnly)).toMatchObject({ end_reason: 'removed' });
        expect(tracker({ kind: 'seat_removal' })).toEqual([expect.objectContaining({ state: 'done', holder_id: SEAT.titleOnly })]);
        const audit = W.audits.filter((a) => a.event === 'gov.seat.vacated_by_sanction');
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ organizationId: ORG, actorUserId: U.owner, holderId: SEAT.titleOnly, positionId: OFFICE.titleOnly });
        expect(owedNotices()).toHaveLength(0);
    });

    it('a seat that ended between the read and the unseat: the sanction is done (vacated), no 404, no audit', async () => {
        T.endedMeanwhile = true;
        expect(await vacateSeatBySanction(ORG, SEAT.titleOnly, SRC, U.owner)).toBe('vacated');
        resetSanctionsWorld();
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'seat_removal', params: { holderId: SEAT.titleOnly } }]));
        expect(tracker({ kind: 'seat_removal' })).toEqual([expect.objectContaining({ state: 'done', holder_id: SEAT.titleOnly })]);
        expect(seatRow(SEAT.titleOnly)).toMatchObject({ end_reason: 'resigned' });
        expect(W.audits.filter((a) => a.event === 'gov.seat.vacated_by_sanction' || a.event === 'authz.not_found.denied')).toEqual([]);
        expect(owedNotices()).toHaveLength(0);
    });

    it('a seat with a power is owed to gov:admin: the seat stays, the row is owed, the office linked', async () => {
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'seat_removal', params: { holderId: SEAT.withPower } }]));
        expect(S.unseats).toHaveLength(0);
        expect(seatRow(SEAT.withPower).ended_at).toBeNull();
        expect(tracker({ kind: 'seat_removal' })).toEqual([expect.objectContaining({ state: 'owed', mode: 'owes' })]);
        expect(owedNotices()).toEqual([expect.objectContaining({
            to: { permission: 'gov:admin' }, kind: 'action', link: governmentLink('office', OFFICE.withPower), push: false,
        })]);
    });

    it('"title-only" is the apex rule: each power the rule reads makes the seat owed', async () => {
        // can_judge: a judge seat is apex, so a sanction never unseats a judge; it is owed to gov:admin.
        for (const power of [{ fill_method: 'Elected' }, { can_vote_legislation: true }, { can_call_elections: true }, { can_judge: true }]) {
            resetSanctionsWorld();
            Object.assign(office(OFFICE.titleOnly), power);
            expect(await vacateSeatBySanction(ORG, SEAT.titleOnly, SRC, U.owner)).toBe('owed');
            expect(S.unseats).toHaveLength(0);
        }
    });

    it('an office that gains a power before the unseat runs is owed, not removed', async () => {
        S.unseatRefusesApex = true;
        expect(await vacateSeatBySanction(ORG, SEAT.titleOnly, SRC, U.owner)).toBe('owed');
        expect(seatRow(SEAT.titleOnly).ended_at).toBeNull();
    });

    it('refused in words while Government is off: at the finding, before anything is written, and at the seat', async () => {
        S.govOn = false;
        expect(await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'seat_removal', params: { holderId: SEAT.titleOnly } }]))))
            .toMatchObject({ httpStatus: 409, message: FINDING_WORDS_H4A.governmentOff });
        expect(W.db.tables.sanction_actions).toHaveLength(0);
        expect(await refusal(vacateSeatBySanction(ORG, SEAT.titleOnly, SRC, U.owner))).toMatchObject({ httpStatus: 409, message: SANCTION_WORDS.governmentOff });
    });

    it("another member's seat is refused and nothing is written", async () => {
        const r = await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'seat_removal', params: { holderId: SEAT.other } }])));
        expect(r.raw).toBeInstanceOf(Error);
        expect(W.db.tables.sanction_actions).toHaveLength(0);
        expect(W.db.tables.hr_applications.find((c) => c.id === CASE.routine)?.outcome).toBeNull();
    });
});

describe('a rank demotion', () => {
    it('applied when the decider holds admin:user:update: the rank writer runs, the row is done, nobody is owed', async () => {
        HELD[U.owner] = ['hr:manager', 'admin:user:update'];
        W.db.tables.users.find((u) => u.id === U.subject)!.rank_id = 77;
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'rank_demotion', params: { toRankId: RANK.private } }]));
        // 066, verify HIGH: the carry-out sends no reason and lifts the rule through the server-only option, never a key of
        // `updates`; words on the line would tell every reader of the history what the Conduct card withholds
        // (tests/usersPersonnelHistory.test.ts runs this exact call through the real updateUser).
        expect(S.rankWrites).toEqual([{ userId: U.subject, updates: { rankId: RANK.private }, actorId: U.owner, opts: { carriedOut: true } }]);
        // The rank it moved them from stays on the row (a replacing appeal owes it back as a rank_restore).
        expect(tracker({ kind: 'rank_demotion' })).toEqual([expect.objectContaining({ state: 'done', mode: 'does', params: expect.objectContaining({ from_rank_id: 77 }) })]);
        expect(owedNotices()).toHaveLength(0);
    });

    it('owed to admin:user:update when the decider does not hold it: no rank write, one owed notice', async () => {
        HELD[U.owner] = ['hr:manager'];
        await recordFinding(ORG, CASE.routine, manager([]), upheld([{ kind: 'rank_demotion', params: { toRankId: RANK.private } }]));
        expect(S.rankWrites).toHaveLength(0);
        expect(tracker({ kind: 'rank_demotion' })).toEqual([expect.objectContaining({ state: 'owed', mode: 'owes' })]);
        expect(owedNotices()).toEqual([expect.objectContaining({ to: { permission: 'admin:user:update' }, link: `?view=member-record&member=${U.subject}` })]);
    });

    it("another org's rank is refused before anything is written", async () => {
        expect((await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'rank_demotion', params: { toRankId: RANK.foreign } }])))).raw).toBeInstanceOf(Error);
        expect(W.db.tables.sanction_actions).toHaveLength(0);
    });
});

describe('removal from the org', () => {
    it('always owed to admin:user:ban (linked to the Bans page), never carried out', async () => {
        HELD[U.owner] = ['hr:manager', 'admin:user:update', 'admin:user:ban'];
        await recordFinding(ORG, CASE.routine, manager(['admin:user:ban']), upheld([{ kind: 'org_removal', params: { mode: 'does' } }]));
        expect(tracker({ kind: 'org_removal' })).toEqual([expect.objectContaining({ state: 'owed', mode: 'owes' })]);
        expect(owedNotices()).toEqual([expect.objectContaining({ to: { permission: 'admin:user:ban' }, link: BANS_PAGE_LINK })]);
        expect(W.db.tables.organization_bans).toHaveLength(0);
    });

    it('a writer that asks to carry one out is refused', async () => {
        await expect(applySanctions(ORG, { kind: 'court', id: U.owner }, SRC, [
            { key: 'org_removal', kind: 'org_removal', mode: 'does', targetUserId: U.subject, params: {} },
        ])).rejects.toThrow(/org_removal_owed/);
    });
});
