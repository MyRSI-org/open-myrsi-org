import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, OTHER_ORG, SUBJECT, PEER, HR, seedRecordOrg } from './fixtures/personnelRecordSeed';

// =============================================================================
// The record's history, from the writers in lib/db/users.ts
// =============================================================================
// updateUser (the staff rail's save), the bulk rank / unit / position assign and the Discord role
// sync each hand lib/db/personnelChanges.ts recordChanges the changes they actually made, AFTER the
// write, in ONE call per save or batch (one insert, one notice — never N). The rules held here:
//   - only a field whose stored value CHANGED is recorded (the rail sends rank, unit and both seats
//     on every save); a date sent as an instant for a date column is not a change;
//   - rank / unit / seat labels are the names at the time, read in THIS org; a unit move carries both
//     unit ids (the leads are told from them);
//   - a record field (name, picture, job title, tenure start) is a `profile` line naming
//     the FIELD only, never the words;
//   - the actor is the dispatcher-forced caller (source 'admin' / 'bulk'); the Discord sync is the
//     system actor 'discord_roles'; with no actor id nothing is recorded (the table needs one).
// recordChanges is stubbed to capture its batches; everything else runs for real over the fake.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    batches: [] as Array<Array<Record<string, unknown>>>,
    discordMember: null as unknown,
    discordById: null as Record<string, unknown> | null,
    /** Discord ids whose read throws (a member the bulk run counts failed). */
    discordThrows: new Set<string>(),
    /** Whether each Discord read asked for the guild's paced queue. */
    paced: [] as boolean[],
    /** The owed sanctions a writer answered after its act (lib/db/sanctions.ts answerMatchingSanctions). */
    answered: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/db/sanctions', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/sanctions')>()),
    answerMatchingSanctions: async (org: string, by: number, match: Record<string, unknown>) => { h.answered.push({ org, by, ...match }); return 0; },
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
}));
vi.mock('../lib/db/personnelChanges', () => ({
    recordChange: async (c: Record<string, unknown>) => { h.batches.push([c]); },
    recordChanges: async (cs: Array<Record<string, unknown>>) => { h.batches.push([...cs]); },
    // The real cap (lib/db/personnelChanges.ts): the bulk Discord sync flushes in batches of it.
    RECORD_CHANGES_MAX: 500,
}));
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    pushDiscordRolesForUser: async () => undefined,
    // Per Discord id when a test maps it; otherwise the one member every lookup answers.
    getDiscordMember: async (discordId: string, _org?: string, options?: { paced?: boolean }) => {
        h.paced.push(options?.paced === true);
        if (h.discordThrows.has(discordId)) throw new Error('Failed to fetch Discord member');
        return h.discordById && discordId in h.discordById ? h.discordById[discordId] : h.discordMember;
    },
    buildGlobalAvatarUrl: () => 'https://cdn.example/discord.png',
}));

const { updateUser, bulkAssignUsersRank, bulkAssignUsersUnit, syncUserRoles, syncAllMemberRoles, USER_SELECT_QUERY, UPDATE_USER_UNREADABLE_MESSAGE, BULK_RANKS_UNREADABLE_WORDS } = await import('../lib/db/users');

const ADMIN = { id: HR, roleId: 5, permissions: ['admin:user:update'] };
const row = (id: number) => h.db.state.tables.users.find((u) => u.id === id) as Record<string, unknown>;
/** What the staff rail sends on every save: the full form, most of it unchanged. */
const railSave = (over: Record<string, unknown> = {}) => ({
    rankId: 3, unitId: 11, positionIds: [21, 22], jobTitle: 'Pilot',
    tenureStartDate: null, probationStart: null, probationEnd: '2026-10-01', ...over,
});

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    h.batches = [];
    h.discordMember = null;
    h.discordById = null;
    h.discordThrows = new Set();
    h.paced = [];
    h.answered = [];
    for (const id of [SUBJECT, PEER, 31]) {
        Object.assign(row(id), {
            rank_id: id === 31 ? 4 : 3, unit_id: 11, job_title: 'Pilot',
            tenure_start_date: null, probation_start: null, probation_end: '2026-10-01', discord_id: `d${id}`, discord_synced_at: null,
        });
    }
    h.db.state.tables.ranks = [
        { id: 3, organization_id: ORG, name: 'Petty Officer', icon_url: null, sort_order: 3 },
        { id: 4, organization_id: ORG, name: 'Chief Petty Officer', icon_url: null, sort_order: 4 },
        { id: 8, organization_id: OTHER_ORG, name: 'Foreign Rank', icon_url: null, sort_order: 1 },
    ];
    h.db.state.tables.units = [
        { id: 11, organization_id: ORG, name: 'Rescue 3' },
        { id: 12, organization_id: ORG, name: 'Logistics 2' },
    ];
    h.db.state.tables.personnel_positions = [
        { id: 21, organization_id: ORG, name: 'Flight Lead' },
        { id: 22, organization_id: ORG, name: 'Medic' },
        { id: 23, organization_id: ORG, name: 'Gunner' },
    ];
    h.db.state.tables.rank_mappings = [{ discord_role_id: 'dr-chief', rank_id: 4, role_id: null, organization_id: ORG }];
    // Positions are open holdings; each of the three holds Flight Lead and Medic.
    h.db.state.tables.user_hr_position_history = [SUBJECT, PEER, 31].flatMap((id, i) => [
        { id: 100 + i * 2, organization_id: ORG, user_id: id, position_id: 21, position_label: 'Flight Lead', started_at: '2026-01-01T00:00:00.000Z', ended_at: null, end_reason: null },
        { id: 101 + i * 2, organization_id: ORG, user_id: id, position_id: 22, position_label: 'Medic', started_at: '2026-01-02T00:00:00.000Z', ended_at: null, end_reason: null },
    ]);
});

describe('updateUser — the staff rail\'s save', () => {
    it('a save that changes nothing records nothing', async () => {
        await updateUser(SUBJECT, railSave(), ORG, ADMIN);
        expect(h.batches).toEqual([]);
    });

    it('records exactly the fields that changed, in ONE batch, with snapshot names and the actor', async () => {
        await updateUser(SUBJECT, railSave({ unitId: 12, positionIds: [21], jobTitle: 'Flight Lead' }), ORG, ADMIN);
        expect(h.batches).toHaveLength(1);
        // A position line carries the ids it moved between (fromId / toId), so "no change" is judged on them
        // and never on the labels (two positions may share a name; a failed name read nulls both). A position
        // left is a line from its name (the holding's snapshot) to none.
        expect(h.batches[0]).toEqual([
            { organizationId: ORG, userId: SUBJECT, actorUserId: HR, source: 'admin', kind: 'unit', fromLabel: 'Rescue 3', toLabel: 'Logistics 2', unitMove: { fromUnitId: 11, toUnitId: 12 } },
            { organizationId: ORG, userId: SUBJECT, actorUserId: HR, source: 'admin', kind: 'position', fromLabel: 'Medic', toLabel: null, fromId: 22, toId: null },
            { organizationId: ORG, userId: SUBJECT, actorUserId: HR, source: 'admin', kind: 'profile', field: 'job_title', fromLabel: null, toLabel: null },
        ]);
    });

    it('a rank and a position swapped, labelled with this org\'s names', async () => {
        await updateUser(SUBJECT, railSave({ rankId: 4, positionIds: [23, 22], rankReason: 'Led the evacuation.' }), ORG, ADMIN);
        expect(h.batches[0]).toEqual([
            expect.objectContaining({ kind: 'rank', fromLabel: 'Petty Officer', toLabel: 'Chief Petty Officer', reason: 'Led the evacuation.' }),
            expect.objectContaining({ kind: 'position', fromLabel: 'Flight Lead', toLabel: null, fromId: 21 }),
            expect.objectContaining({ kind: 'position', fromLabel: null, toLabel: 'Gunner', toId: 23 }),
        ]);
    });

    it('a rank from another org is refused before anything is written or recorded', async () => {
        await expect(updateUser(SUBJECT, railSave({ rankId: 8 }), ORG, ADMIN)).rejects.toThrow(/no longer available/);
        expect(row(SUBJECT).rank_id).toBe(3);
        expect(h.batches).toEqual([]);
    });

    it('the picture, the name and tenure are record fields: the FIELD, never the value', async () => {
        await updateUser(SUBJECT, railSave({ name: 'New Name', avatarUrl: 'https://cdn.discordapp.com/avatars/1/new.png', tenureStartDate: '2020-01-01' }), ORG, ADMIN);
        expect(h.batches[0].map((c) => [c.kind, c.field, c.fromLabel, c.toLabel])).toEqual([
            ['profile', 'name', null, null],
            ['profile', 'avatar', null, null],
            ['profile', 'tenure_start', null, null],
        ]);
    });

    // users.probation_start / _end are retired (probation's one source is the onboarding track). A save that sends them
    // (no screen does; a crafted call) writes neither and records nothing.
    it('a probation date sent on a save is neither written nor recorded', async () => {
        await updateUser(SUBJECT, railSave({ probationStart: '2026-11-01', probationEnd: '2026-12-01' }), ORG, ADMIN);
        expect(row(SUBJECT).probation_end).toBe('2026-10-01');
        expect(row(SUBJECT).probation_start ?? null).toBeNull();
        expect(h.batches).toEqual([]);
    });

    it('a date column sent back as an instant on the same day is not a change', async () => {
        row(SUBJECT).tenure_start_date = '2020-01-01';
        await updateUser(SUBJECT, railSave({ tenureStartDate: '2020-01-01T00:00:00.000Z' }), ORG, ADMIN);
        expect(h.batches).toEqual([]);
    });

    it('no actor id, no line (the row is written; the gap is logged)', async () => {
        await updateUser(SUBJECT, railSave({ unitId: 12 }), ORG);
        expect(row(SUBJECT).unit_id).toBe(12);
        expect(h.batches).toEqual([]);
    });
});

// 066: a rank change through the member's file takes a reason, written on its history line. Mutant: drop the check in
// updateUser and the first three go red; drop the reason from the change and the last goes red.
describe('A rank change says why', () => {
    it.each([['no reason', undefined], ['a blank reason', '   '], ['a reason that is not text', 42]])('%s: refused in words, nothing written or recorded', async (_l, rankReason) => {
        await expect(updateUser(SUBJECT, railSave({ rankId: 4, rankReason }), ORG, ADMIN)).rejects.toMatchObject({ message: 'Give a reason for the rank change.', name: 'BadRequest' });
        expect(row(SUBJECT).rank_id).toBe(3);
        expect(h.batches).toEqual([]);
    });

    it('a reason past 500 characters: refused in words, nothing written', async () => {
        await expect(updateUser(SUBJECT, railSave({ rankId: 4, rankReason: 'x'.repeat(501) }), ORG, ADMIN)).rejects.toMatchObject({ message: 'Keep the reason to 500 characters.' });
        expect(row(SUBJECT).rank_id).toBe(3);
        expect(h.batches).toEqual([]);
    });

    it('a save that leaves the rank as it is asks for none (the rail sends the rank on every save)', async () => {
        await updateUser(SUBJECT, railSave({ jobTitle: 'Flight Lead' }), ORG, ADMIN);
        expect(row(SUBJECT).job_title).toBe('Flight Lead');
    });

    // A first rank (the accept's placement, hr:accept_application) and a rank cleared (the move to Client, ManagePanel) may say why; neither
    // is refused without. Mutant: require it on every rank move and these go red.
    it('a first rank (a hire) saves without a reason, and keeps one given', async () => {
        row(SUBJECT).rank_id = null;
        await updateUser(SUBJECT, { rankId: 4 }, ORG, ADMIN);
        expect(row(SUBJECT).rank_id).toBe(4);
        expect(h.batches[0]).toEqual([expect.objectContaining({ kind: 'rank', toLabel: 'Chief Petty Officer', reason: null })]);
        row(SUBJECT).rank_id = null;
        h.batches = [];
        await updateUser(SUBJECT, { rankId: 4, rankReason: 'Hired from the academy.' }, ORG, ADMIN);
        expect(h.batches[0]).toEqual([expect.objectContaining({ kind: 'rank', reason: 'Hired from the academy.' })]);
    });

    it('a rank cleared saves without a reason; a reason past 500 characters is refused even then', async () => {
        await expect(updateUser(SUBJECT, { rankId: null, rankReason: 'x'.repeat(501) }, ORG, ADMIN)).rejects.toMatchObject({ message: 'Keep the reason to 500 characters.' });
        expect(row(SUBJECT).rank_id).toBe(3);
        await updateUser(SUBJECT, { rankId: null }, ORG, ADMIN);
        expect(row(SUBJECT).rank_id).toBeNull();
        expect(h.batches[0]).toEqual([expect.objectContaining({ kind: 'rank', fromLabel: 'Petty Officer', toLabel: null })]);
    });

    it('the reason, trimmed, rides the rank line (500 characters allowed)', async () => {
        await updateUser(SUBJECT, railSave({ rankId: 4, rankReason: '  Led the evacuation.  ' }), ORG, ADMIN);
        expect(row(SUBJECT).rank_id).toBe(4);
        expect(h.batches[0]).toEqual([expect.objectContaining({ kind: 'rank', reason: 'Led the evacuation.' })]);
        h.batches = [];
        await updateUser(SUBJECT, railSave({ rankId: 3, rankReason: 'y'.repeat(500) }), ORG, ADMIN);
        expect(h.batches[0]).toEqual([expect.objectContaining({ kind: 'rank', reason: 'y'.repeat(500) })]);
    });

    // Review fix (both reviewers' MEDIUM): an owed demotion the app carries out (lib/db/sanctions.ts carryOut) was refused here
    // and stayed due for ever. Verify HIGH: fixed words on the line ("Carried out as a sanction.") told every member who opens
    // the record what the Conduct card withholds. tests/sanctionSplit.test.ts holds that carryOut makes exactly this call.
    it('a demotion the app carries out for a judgment or a finding: this exact call moves the rank, the line carries no reason', async () => {
        await updateUser(SUBJECT, { rankId: 4 }, ORG, { id: HR }, { carriedOut: true });
        expect(row(SUBJECT).rank_id).toBe(4);
        expect(h.batches[0]).toEqual([expect.objectContaining({ kind: 'rank', fromId: 3, toId: 4, actorUserId: HR, source: 'admin', reason: null })]);
    });

    it('a carried-out move keeps no words even when some are sent', async () => {
        await updateUser(SUBJECT, { rankId: 4, rankReason: 'Carried out as a sanction.' }, ORG, { id: HR }, { carriedOut: true });
        expect(h.batches[0]).toEqual([expect.objectContaining({ kind: 'rank', toId: 4, reason: null })]);
    });

    // The option is a parameter, never a key the payload can carry: the same name inside `updates` lifts nothing.
    it('carriedOut sent inside the updates is refused like any rank to rank move with no reason', async () => {
        await expect(updateUser(SUBJECT, { rankId: 4, carriedOut: true }, ORG, ADMIN)).rejects.toMatchObject({ message: 'Give a reason for the rank change.', name: 'BadRequest' });
        expect(row(SUBJECT).rank_id).toBe(3);
        expect(h.batches).toHaveLength(0);
    });
});

// Review fix (money-access MEDIUM): admin:bulk_assign_rank moved ranks with no reason, a one-member "bulk" included.
describe('The bulk rank change says why', () => {
    it.each([['no reason', undefined], ['a blank reason', '  '], ['a reason that is not text', 7]])('%s, a member moving from one rank to another: refused in words, nobody moved', async (_l, rankReason) => {
        row(SUBJECT).rank_id = null;
        await expect(bulkAssignUsersRank([SUBJECT, PEER], 4, ORG, HR, rankReason)).rejects.toMatchObject({ message: 'Give a reason for the rank change.', name: 'BadRequest' });
        expect([row(SUBJECT).rank_id, row(PEER).rank_id]).toEqual([null, 3]);
        expect(h.batches).toEqual([]);
        expect(h.answered).toEqual([]);
    });

    it('one member is a rank change like any other: refused without, and with a reason the line carries it', async () => {
        await expect(bulkAssignUsersRank([SUBJECT], 4, ORG, HR)).rejects.toMatchObject({ message: 'Give a reason for the rank change.' });
        expect(row(SUBJECT).rank_id).toBe(3);
        const res = await bulkAssignUsersRank([SUBJECT], 4, ORG, HR, '  Passed the board.  ');
        expect(res).toMatchObject({ updated: 1 });
        expect(h.batches[0]).toEqual([expect.objectContaining({ kind: 'rank', fromId: 3, toId: 4, source: 'bulk', reason: 'Passed the board.' })]);
    });

    it('a reason past 500 characters is refused even for a first rank; nobody moved', async () => {
        row(SUBJECT).rank_id = null;
        await expect(bulkAssignUsersRank([SUBJECT], 4, ORG, HR, 'x'.repeat(501))).rejects.toMatchObject({ message: 'Keep the reason to 500 characters.' });
        expect(row(SUBJECT).rank_id).toBeNull();
    });

    it('members with no rank take a first one without a reason; a member already on it asks for none', async () => {
        row(SUBJECT).rank_id = null;
        row(PEER).rank_id = null;
        const res = await bulkAssignUsersRank([SUBJECT, PEER, 31], 4, ORG, HR);
        expect(res).toMatchObject({ updated: 2, skipped: 1 });
        expect(h.batches[0].map((c) => [c.userId, c.fromId, c.toId, 'reason' in c])).toEqual([[SUBJECT, null, 4, false], [PEER, null, 4, false]]);
    });

    it('the members’ ranks could not be read: refused in words, nobody moved', async () => {
        h.db.state.fail.users = { code: '57P01', message: 'terminating connection' };
        await expect(bulkAssignUsersRank([SUBJECT], 4, ORG, HR)).rejects.toMatchObject({ message: BULK_RANKS_UNREADABLE_WORDS });
        delete h.db.state.fail.users;
        expect(row(SUBJECT).rank_id).toBe(3);
        expect(h.batches).toEqual([]);
    });
});

describe('your own rank is someone else\'s to change (lib/ownRecord.ts)', () => {
    const OWN = { httpStatus: 403, clientCode: 'OWN_RANK', message: 'Someone else must change your rank.' };
    const self = (permissions: string[]) => ({ id: SUBJECT, roleId: 5, permissions });

    it.each([['up', 4], ['cleared', null]])('%s: refused in words and nothing of the save lands; the rest of your record still saves', async (_l, rankId) => {
        await expect(updateUser(SUBJECT, { rankId, rankReason: 'Back where I was.', jobTitle: 'Ace' } as never, ORG, self(['admin:user:update']))).rejects.toMatchObject(OWN);
        expect(row(SUBJECT)).toMatchObject({ rank_id: 3, job_title: 'Pilot' });
        // The rail sends the rank it read back on every save.
        await updateUser(SUBJECT, railSave({ jobTitle: 'Ace' }) as never, ORG, self(['admin:user:update']));
        expect(row(SUBJECT)).toMatchObject({ rank_id: 3, job_title: 'Ace' });
    });

    it('an admin may, on their own', async () => {
        await updateUser(SUBJECT, { rankId: 4, rankReason: 'Agreed by the council.' }, ORG, self(['admin:user:update', 'admin:config:roles']));
        expect(row(SUBJECT).rank_id).toBe(4);
    });

    it('a rank the app moves for a People Ops finding is not the actor\'s own act', async () => {
        await updateUser(SUBJECT, { rankId: 4 }, ORG, { id: SUBJECT }, { carriedOut: true });
        expect(row(SUBJECT).rank_id).toBe(4);
    });

    it.each([['moved', 4], ['cleared', null]])('a batch with you in it, %s: the whole batch refused; without you, or where yours would not move, it lands', async (_l, rankId) => {
        await expect(bulkAssignUsersRank([PEER, SUBJECT], rankId, ORG, SUBJECT, 'Promoted together.', { refuseOwn: true })).rejects.toMatchObject(OWN);
        // The query matches a number sent as text, so the refusal does too.
        await expect(bulkAssignUsersRank([PEER, String(SUBJECT)] as never, rankId, ORG, SUBJECT, 'Promoted together.', { refuseOwn: true })).rejects.toMatchObject(OWN);
        expect([row(SUBJECT).rank_id, row(PEER).rank_id]).toEqual([3, 3]);
        expect(await bulkAssignUsersRank([PEER], rankId, ORG, SUBJECT, 'Promoted.', { refuseOwn: true })).toMatchObject({ updated: 1 });
        expect(await bulkAssignUsersRank([SUBJECT, PEER], 3, ORG, SUBJECT, 'Back.', { refuseOwn: true })).toMatchObject({ updated: 1 });
    });

    it.each([['0_20'], [`0_${SUBJECT}`], [` ${SUBJECT}`], [`${SUBJECT}.0`], [0], [null], [{}]])('a value that is no member id (%j) refuses the batch in words, a rank cleared included; nobody moved', async (bad) => {
        await expect(bulkAssignUsersRank([PEER, bad], null, ORG, SUBJECT, undefined, { refuseOwn: true })).rejects.toMatchObject({ name: 'BadRequest', message: 'Choose the members again.' });
        expect([row(SUBJECT).rank_id, row(PEER).rank_id]).toEqual([3, 3]);
    });

    it('the action refuses it for all but an admin', async () => {
        const { adminActions } = await import('../api/actions/admin');
        const act = (permissions: string[]) => adminActions['admin:bulk_assign_rank']({ targetUserIds: [SUBJECT], rankId: 4, rankReason: 'Up.', organizationId: ORG, userId: SUBJECT, user: { permissions } } as never);
        await expect(act(['admin:user:update', 'admin:access'])).rejects.toMatchObject(OWN);
        expect(row(SUBJECT).rank_id).toBe(3);
        await act(['admin:user:update', 'admin:config:roles']);
        expect(row(SUBJECT).rank_id).toBe(4);
    });
});

describe('the bulk assigns — one batch per call', () => {
    it('records only the members it moved, attributed to the caller, source bulk', async () => {
        const res = await bulkAssignUsersRank([SUBJECT, PEER, 4040, 31], 4, ORG, HR, 'Promoted together.');
        expect(res).toMatchObject({ updated: 2, skipped: 2 });
        expect(h.batches).toHaveLength(1);
        // Each line carries the rank ids it moved between (the "no change" judgement is on them).
        expect(h.batches[0]).toEqual([
            { organizationId: ORG, userId: SUBJECT, actorUserId: HR, source: 'bulk', fromLabel: 'Petty Officer', toLabel: 'Chief Petty Officer', fromId: 3, toId: 4, kind: 'rank', reason: 'Promoted together.' },
            { organizationId: ORG, userId: PEER, actorUserId: HR, source: 'bulk', fromLabel: 'Petty Officer', toLabel: 'Chief Petty Officer', fromId: 3, toId: 4, kind: 'rank', reason: 'Promoted together.' },
        ]);
    });

    it('a unit batch carries both unit ids for every member', async () => {
        await bulkAssignUsersUnit([SUBJECT, PEER], 12, ORG, HR);
        expect(h.batches[0].map((c) => c.unitMove)).toEqual([{ fromUnitId: 11, toUnitId: 12 }, { fromUnitId: 11, toUnitId: 12 }]);
    });

    it('without the caller\'s id the members move and nothing is recorded', async () => {
        await bulkAssignUsersRank([SUBJECT], 4, ORG, undefined, 'Promoted.');
        expect(row(SUBJECT).rank_id).toBe(4);
        expect(h.batches).toEqual([]);
    });

    it('a batch that moved nobody records nothing', async () => {
        await bulkAssignUsersRank([31], 4, ORG, HR);
        expect(h.batches).toEqual([]);
        expect(h.answered).toEqual([]);
    });

    // admin:bulk_assign_rank answered no owed demotion, where the single rank writer answers it. Each member the batch
    // MOVED answers their open demotion, and rank owed back, to that rank.
    it('a rank batch answers each moved member\'s owed demotion and owed restore to that rank, and nobody it skipped', async () => {
        await bulkAssignUsersRank([SUBJECT, PEER, 4040, 31], 4, ORG, HR, 'Promoted together.');
        expect(h.answered).toEqual([
            // The sweep: each demotion answered keeps the rank that member held before the batch.
            { org: ORG, by: HR, kind: 'rank_demotion', targetUserId: SUBJECT, toRankId: 4, fromRankId: 3 },
            { org: ORG, by: HR, kind: 'rank_restore', targetUserId: SUBJECT, toRankId: 4 },
            { org: ORG, by: HR, kind: 'rank_demotion', targetUserId: PEER, toRankId: 4, fromRankId: 3 },
            { org: ORG, by: HR, kind: 'rank_restore', targetUserId: PEER, toRankId: 4 },
        ]);
    });
});

describe('the Discord role sync — the system actor', () => {
    it('a rank the Discord roles changed is recorded as discord_roles, with no person', async () => {
        h.discordMember = { roles: ['dr-chief'], nick: null, user: { id: 'd20', username: 'tess', global_name: 'Tess' } };
        await syncUserRoles(SUBJECT, ORG, { bypassCooldown: true });
        // The rank ids ride with the labels (the "no change" judgement is on them).
        expect(h.batches).toEqual([[{
            organizationId: ORG, userId: SUBJECT, kind: 'rank', fromLabel: 'Petty Officer', toLabel: 'Chief Petty Officer',
            fromId: 3, toId: 4, actorUserId: null, actorSystem: 'discord_roles', source: 'discord_sync',
        }]]);
    });

    it('a sync that leaves the rank where it was records nothing (the name and picture it refreshes are the member\'s own)', async () => {
        row(SUBJECT).rank_id = 4;
        h.discordMember = { roles: ['dr-chief'], nick: 'Tessie', user: { id: 'd20', username: 'tess', global_name: 'Tess' } };
        await syncUserRoles(SUBJECT, ORG, { bypassCooldown: true });
        expect(h.batches).toEqual([]);
    });
});

// =============================================================================
// The writers hand over the ids, and the REAL judgement keeps the line (Lane A NEEDS 4)
// =============================================================================
// recordChanges is captured above; here each captured change also goes through the REAL
// planRecordEvent, which is what decides "no change". Two ranks that share a name, and a name read
// that failed (both labels null), must both still write the line.
describe('A rank or seat move is on the record even when the labels cannot tell', () => {
    const realPlan = async () => (await vi.importActual<typeof import('../lib/db/personnelChanges')>('../lib/db/personnelChanges')).planRecordEvent;
    const planned = async (c: Record<string, unknown>) => (await realPlan())(c as unknown as Parameters<Awaited<ReturnType<typeof realPlan>>>[0]).ok;

    it('updateUser: a move between two ranks that share a name', async () => {
        h.db.state.tables.ranks.push({ id: 5, organization_id: ORG, name: 'Petty Officer', icon_url: null, sort_order: 5 });
        await updateUser(SUBJECT, railSave({ rankId: 5, rankReason: 'Moved across.' }), ORG, ADMIN);
        const [change] = h.batches[0];
        expect(change).toMatchObject({ kind: 'rank', fromLabel: 'Petty Officer', toLabel: 'Petty Officer', fromId: 3, toId: 5 });
        expect(await planned(change)).toBe(true);
    });

    it('updateUser: both positions swapped for same-named ones', async () => {
        h.db.state.tables.personnel_positions.push({ id: 24, organization_id: ORG, name: 'Flight Lead' }, { id: 25, organization_id: ORG, name: 'Medic' });
        await updateUser(SUBJECT, railSave({ positionIds: [24, 25] }), ORG, ADMIN);
        expect(h.batches[0]).toEqual([
            expect.objectContaining({ kind: 'position', fromLabel: 'Flight Lead', toLabel: null, fromId: 21, toId: null }),
            expect.objectContaining({ kind: 'position', fromLabel: 'Medic', toLabel: null, fromId: 22, toId: null }),
            expect.objectContaining({ kind: 'position', fromLabel: null, toLabel: 'Flight Lead', fromId: null, toId: 24 }),
            expect.objectContaining({ kind: 'position', fromLabel: null, toLabel: 'Medic', fromId: null, toId: 25 }),
        ]);
        for (const c of h.batches[0]) expect(await planned(c)).toBe(true);
    });

    it('the bulk rank assign: two ranks that share a name', async () => {
        h.db.state.tables.ranks.push({ id: 5, organization_id: ORG, name: 'Petty Officer', icon_url: null, sort_order: 5 });
        await bulkAssignUsersRank([SUBJECT, PEER], 5, ORG, HR, 'Moved across.');
        expect(h.batches[0].map((c) => [c.fromLabel, c.toLabel, c.fromId, c.toId])).toEqual([
            ['Petty Officer', 'Petty Officer', 3, 5], ['Petty Officer', 'Petty Officer', 3, 5],
        ]);
        for (const c of h.batches[0]) expect(await planned(c)).toBe(true);
    });

    it('the Discord sync: the rank names could not be read (both labels null), the move is still on the record', async () => {
        h.db.state.fail.ranks = { code: '57P01', message: 'terminating connection' };
        h.discordMember = { roles: ['dr-chief'], nick: null, user: { id: 'd20', username: 'tess', global_name: 'Tess' } };
        await syncUserRoles(SUBJECT, ORG, { bypassCooldown: true });
        expect(h.batches).toHaveLength(1);
        const [change] = h.batches[0];
        expect(change).toMatchObject({ kind: 'rank', fromLabel: null, toLabel: null, fromId: 3, toId: 4 });
        expect(await planned(change)).toBe(true);
    });
});

// =============================================================================
// A save whose pre-read failed is REFUSED, not saved without history
// =============================================================================
describe('updateUser refuses a save it could not read first', () => {
    it('the member row could not be read: refused in words BEFORE any write, nothing recorded', async () => {
        h.db.state.fail.users = { code: '57014', message: 'canceling statement due to statement timeout' };
        await expect(updateUser(SUBJECT, railSave({ unitId: 12 }), ORG, ADMIN)).rejects.toThrow(UPDATE_USER_UNREADABLE_MESSAGE);
        delete h.db.state.fail.users;
        // No write was even attempted (the fake logs a write before it answers it).
        expect(h.db.state.writes.filter((w) => w.table === 'users')).toEqual([]);
        expect(row(SUBJECT).unit_id).toBe(11);
        expect(h.batches).toEqual([]);
    });
});

// =============================================================================
// "Sync all member roles" records in ONE call per batch
// =============================================================================
// syncAllMemberRoles looped syncUserRoles, which recorded each member's rank move on its own: one
// insert, one notify() and one base-channel `notification_update` PER re-ranked member. It now
// collects the moves and hands recordChanges one batch (the record's own cap per call), the rank
// names read once for the batch.
describe('The bulk Discord sync: one record call, not one per member', () => {
    const chief = (id: number) => ({ roles: ['dr-chief'], nick: null, user: { id: `d${id}`, username: `u${id}`, global_name: `U${id}` } });

    it('three members re-ranked (one already there): ONE batch of three, attributed to Discord, names read once', async () => {
        Object.assign(row(HR), { rank_id: 3, discord_id: 'd40', discord_synced_at: null });
        h.discordById = { d20: chief(20), d30: chief(30), d31: chief(31), d40: chief(40) };
        await syncAllMemberRoles(ORG);
        expect(h.batches).toHaveLength(1);
        expect(h.batches[0].map((c) => c.userId).sort((a, b) => Number(a) - Number(b))).toEqual([SUBJECT, PEER, HR]);
        for (const c of h.batches[0]) {
            expect(c).toMatchObject({
                organizationId: ORG, kind: 'rank', fromLabel: 'Petty Officer', toLabel: 'Chief Petty Officer', fromId: 3, toId: 4,
                actorUserId: null, actorSystem: 'discord_roles', source: 'discord_sync',
            });
        }
        expect(h.db.state.requests.filter((r) => r.table === 'ranks')).toHaveLength(1);
        // The ranks did move (the batching is of the RECORD, never of the write).
        expect([row(SUBJECT).rank_id, row(PEER).rank_id, row(HR).rank_id, row(31).rank_id]).toEqual([4, 4, 4, 4]);
    });

    it('nobody moved: no record call at all', async () => {
        h.discordById = { d31: chief(31) };
        await syncAllMemberRoles(ORG);
        expect(h.batches).toEqual([]);
    });

    // Fold 2: every 200, so a process that dies part-way loses at most 200 lines — and never
    // one oversized call recordChanges would refuse (its cap is 500).
    it('a long run flushes every 200 as it goes (200, 200, then the rest at the end)', async () => {
        const extra = Array.from({ length: 502 }, (_, i) => 1000 + i);
        for (const id of extra) {
            h.db.state.tables.users.push({ id, organization_id: ORG, role_id: 2, deleted_at: null, name: `M${id}`, display_name: null, avatar_url: null, timezone: null, rank_id: 3, discord_id: `d${id}`, discord_synced_at: null });
        }
        h.discordById = Object.fromEntries(extra.map((id) => [`d${id}`, chief(id)]));
        await syncAllMemberRoles(ORG);
        expect(h.batches.map((b) => b.length)).toEqual([200, 200, 102]);
    });

    it('the moves are on the record DURING the run: the 201st member is synced after the first 200 were recorded', async () => {
        const extra = Array.from({ length: 250 }, (_, i) => 1000 + i);
        for (const id of extra) {
            h.db.state.tables.users.push({ id, organization_id: ORG, role_id: 2, deleted_at: null, name: `M${id}`, display_name: null, avatar_url: null, timezone: null, rank_id: 3, discord_id: `d${id}`, discord_synced_at: null });
        }
        let recordedBefore201st = -1;
        const byId: Record<string, unknown> = Object.fromEntries(extra.map((id) => [`d${id}`, chief(id)]));
        // Users are read in id order; the seeded org members (ids < 1000, none re-ranked) come first.
        Object.defineProperty(byId, 'd1200', { enumerable: true, get: () => { recordedBefore201st = h.batches.flat().length; return chief(1200); } });
        h.discordById = byId;
        await syncAllMemberRoles(ORG);
        expect(recordedBefore201st).toBe(200);
        expect(h.batches.map((b) => b.length)).toEqual([200, 50]);
    });

    it('a single member\'s sync (user:sync_roles / admin:sync_user_roles) still records inline, one call', async () => {
        h.discordMember = chief(20);
        await syncUserRoles(SUBJECT, ORG, { bypassCooldown: true });
        expect(h.batches).toHaveLength(1);
        expect(h.batches[0]).toHaveLength(1);
        expect(h.paced).toEqual([false]);
    });
});

// The bulk run (lib/db/memberRolesSync.ts starts it on the server) counts each member's outcome for the status read,
// reads every member through the guild's paced queue, and stops before the next member when told to.
describe('the bulk Discord sync counts what it did and can be stopped', () => {
    const chief = (id: number) => ({ roles: ['dr-chief'], nick: null, user: { id: `d${id}`, username: `u${id}`, global_name: `U${id}` } });

    it('done, failed and not in the server, each member once; every read paced; no cooldown between runs', async () => {
        h.discordById = { d20: chief(20) };
        h.discordThrows = new Set(['d30']);
        let total = -1;
        const outcomes: string[] = [];
        const run = await syncAllMemberRoles(ORG, { onTotal: (n) => { total = n; }, onMember: (o) => { outcomes.push(o); } });
        expect(run).toEqual({ stopped: false });
        expect(total).toBeGreaterThanOrEqual(3);
        expect(outcomes).toHaveLength(total);
        expect(outcomes.filter((o) => o === 'done')).toHaveLength(1);
        expect(outcomes.filter((o) => o === 'failed')).toHaveLength(1);
        expect(outcomes.filter((o) => o === 'not_in_server')).toHaveLength(total - 2);
        expect(h.paced.length).toBe(total);
        expect(h.paced.every(Boolean)).toBe(true);
        // A second run straight after is not refused (the lease is the only guard, held by the run, not a clock here).
        await expect(syncAllMemberRoles(ORG)).resolves.toEqual({ stopped: false });
    });

    it('keepGoing false stops before the next member: the one before it counted, nothing after read', async () => {
        let asked = 0;
        const outcomes: string[] = [];
        const run = await syncAllMemberRoles(ORG, { onMember: (o) => { outcomes.push(o); }, keepGoing: async () => ++asked < 2 });
        expect(run).toEqual({ stopped: true });
        expect(outcomes).toHaveLength(1);
        expect(h.paced).toHaveLength(1);
    });
});
