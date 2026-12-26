// @vitest-environment node
// Canon HR 15h (059): the sponsor's word on an onboarding review. The track's own sponsor, and nobody else (not hr:manager,
// not the member), writes a short recommendation, kept as typed, at most 500, while the track is open; a blank word clears it;
// a sponsor assigned or changed starts with none, so the word is always the current sponsor's. Anyone who is not the
// track's sponsor, a sponsor who left or is a Client, and another org's track all get ONE 404.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/departure', async () => ({ recordOrOweDeparture: async () => 'owed' }));

const { W, ORG, OTHER_ORG, U, resetWorld, refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const O = await import('../lib/db/hrOnboarding');
const { fullPermissionMap } = await import('../api/services');
const { SPONSOR_WORD_READER } = await import('../lib/db/peopleOpsReads/onboarding');

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = { open: uuid(851), decided: uuid(852), foreign: uuid(859) } as const;
const MEMBER = U.subject;
const SPONSOR = U.worker;
const sponsor = { userId: SPONSOR, permissions: [] as string[] };
const manager = { userId: U.owner, permissions: ['hr:manager'] };
const track = (id: string) => W.db.tables.hr_onboarding_tracks.find((r) => r.id === id) as Record<string, unknown>;
const ENDS = new Date(Date.now() + 10 * 86_400_000).toISOString();

beforeEach(() => {
    resetWorld();
    W.db.tables.hr_settings = [{ organization_id: ORG, probation_days: 30, version: 0 }];
    W.db.tables.hr_onboarding_tracks = [
        { id: T.open, organization_id: ORG, user_id: MEMBER, case_id: null, accepted_at: '2026-10-01T00:00:00.000Z', started_at: '2026-10-02T00:00:00.000Z', ends_at: ENDS, sponsor_user_id: SPONSOR, extended_at: null, verdict: null, sponsor_word: null, sponsor_word_at: null },
        { id: T.decided, organization_id: ORG, user_id: U.other, case_id: null, accepted_at: '2026-10-01T00:00:00.000Z', started_at: '2026-10-02T00:00:00.000Z', ends_at: ENDS, sponsor_user_id: SPONSOR, extended_at: null, verdict: 'confirm', verdict_at: '2026-11-01T00:00:00.000Z', sponsor_word: null, sponsor_word_at: null },
        { id: T.foreign, organization_id: OTHER_ORG, user_id: U.foreign, case_id: null, accepted_at: '2026-10-01T00:00:00.000Z', started_at: '2026-10-02T00:00:00.000Z', ends_at: ENDS, sponsor_user_id: SPONSOR, extended_at: null, verdict: null, sponsor_word: null, sponsor_word_at: null },
    ];
    W.db.tables.hr_onboarding_checklist_items = [];
    W.db.tables.hr_onboarding_ticks = [];
});

describe('the map', () => {
    it('any session reaches the writer, which lets the sponsor only; the word\'s reader is the verdict\'s rung', () => {
        expect(fullPermissionMap['hr:write_sponsor_word']).toBe('user:manage:self');
        expect(SPONSOR_WORD_READER).toBe(O.ONBOARDING_PERMISSION);
    });
});

describe('the sponsor writes their word', () => {
    it('kept as typed, signed with its date; written again it replaces; a blank word clears it', async () => {
        // An autosave lands mid-sentence: the space or newline paused after is kept, so the re-read box does not lose it.
        const done = await O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 'Turns up early ' });
        expect(done).toEqual({ trackId: T.open, written: true });
        expect(track(T.open).sponsor_word).toBe('Turns up early ');
        await O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 'Turns up early.\n' });
        expect(track(T.open).sponsor_word).toBe('Turns up early.\n');
        expect(Number.isFinite(Date.parse(String(track(T.open).sponsor_word_at)))).toBe(true);
        await O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 'Ready for the medic seat.' });
        expect(track(T.open).sponsor_word).toBe('Ready for the medic seat.');
        expect(await O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: ' \n\t ' })).toEqual({ trackId: T.open, written: false });
        expect(track(T.open)).toMatchObject({ sponsor_word: null, sponsor_word_at: null });
    });

    it('at most 500 characters: 500 is kept, 501 refused in words with nothing written; a word that is not text refused', async () => {
        await O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 'x'.repeat(500) });
        expect(String(track(T.open).sponsor_word)).toHaveLength(500);
        // The bound is on the text kept, spaces included (059's CHECK reads char_length of the column as written).
        const before = writesSoFar();
        expect((await refusal(O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: `${'z'.repeat(499)}  ` }))).httpStatus).toBe(400);
        const long = await refusal(O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 'y'.repeat(501) }));
        expect(long).toMatchObject({ httpStatus: 400, clientCode: 'ONBOARDING_INVALID', message: O.ONBOARDING_WORDS.sponsorWord });
        expect((await refusal(O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 42 }))).httpStatus).toBe(400);
        expect(writesSoFar()).toBe(before);
        expect(String(track(T.open).sponsor_word)).toHaveLength(500);
    });
});

describe('only the sponsor, only while it is open', () => {
    it('hr:manager, the member and a stranger get ONE 404, the same as another org\'s track; nothing is written', async () => {
        const before = writesSoFar();
        for (const actor of [manager, { userId: MEMBER, permissions: ['hr:manager'] }, { userId: U.glass, permissions: [] }]) {
            const r = await refusal(O.writeSponsorWord(ORG, actor, { trackId: T.open, text: 'Ready.' }));
            expect(r).toMatchObject({ httpStatus: 404, clientCode: 'ONBOARDING_NOT_FOUND' });
        }
        expect((await refusal(O.writeSponsorWord(ORG, sponsor, { trackId: T.foreign, text: 'Ready.' }))).httpStatus).toBe(404);
        expect(writesSoFar()).toBe(before);
        expect(track(T.open).sponsor_word).toBeNull();
        expect(track(T.foreign).sponsor_word).toBeNull();
    });

    it('a decided track is refused in words: the word is editable only until the review is decided', async () => {
        const r = await refusal(O.writeSponsorWord(ORG, sponsor, { trackId: T.decided, text: 'Ready.' }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'ONBOARDING_ENDED' });
        expect(track(T.decided).sponsor_word).toBeNull();
    });

    it('a sponsor who has left the org is answered as no track', async () => {
        const row = W.db.tables.users.find((u) => u.id === SPONSOR) as Record<string, unknown>;
        row.departed_at = '2026-11-01T00:00:00.000Z';
        expect((await refusal(O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 'Ready.' }))).httpStatus).toBe(404);
        expect(track(T.open).sponsor_word).toBeNull();
    });
});

describe('a new sponsor starts with no word', () => {
    it('changing the sponsor clears the last sponsor\'s word, and the last sponsor can no longer write it', async () => {
        await O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 'Ready.' });
        expect(track(T.open).sponsor_word).toBe('Ready.');
        await O.assignSponsor(ORG, manager, { trackId: T.open, sponsorUserId: U.glass });
        expect(track(T.open)).toMatchObject({ sponsor_user_id: U.glass, sponsor_word: null, sponsor_word_at: null });
        expect((await refusal(O.writeSponsorWord(ORG, sponsor, { trackId: T.open, text: 'Still ready.' }))).httpStatus).toBe(404);
        await O.writeSponsorWord(ORG, { userId: U.glass, permissions: [] }, { trackId: T.open, text: 'Good first week.' });
        expect(track(T.open).sponsor_word).toBe('Good first week.');
    });
});
