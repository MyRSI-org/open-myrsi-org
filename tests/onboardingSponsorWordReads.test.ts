// @vitest-environment node
// Canon HR 15h (059): who reads the sponsor's word on `people_onboarding` (hr:recruiter at the map). It rides only for a
// reader who may give the verdict (hr:manager) or the track's own sponsor, and never on the reader's own track (the member
// reads the checklist, the clock and the sponsor's name only). For anyone else the key is absent and the words are in no
// byte of the answer; null means a sponsor who has written nothing yet.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, W, actor, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { readOnboarding } = await import('../lib/db/peopleOpsReads/onboarding');

const WORD = 'Turns up early, asks good questions. Ready.';
const AT = '2026-10-13T09:00:00.000Z';
const T = { worded: uuid(870), blank: uuid(871), unsponsored: uuid(872), mine: uuid(873) } as const;

beforeEach(() => {
    resetWorld();
    const track = (id: string, userId: number, sponsor: number | null, word: string | null, at: string | null, accepted: string) => ({
        id, organization_id: ORG, user_id: userId, case_id: null, accepted_at: accepted, started_at: '2026-10-01T00:00:00Z', ends_at: '2026-10-31T00:00:00Z',
        sponsor_user_id: sponsor, extended_at: null, extension_reason: null, verdict: null, sponsor_word: word, sponsor_word_at: at,
    });
    W.db.tables.hr_onboarding_tracks = [
        track(T.worded, U.applicant, U.worker, WORD, AT, '2026-10-01T00:00:00Z'),
        track(T.blank, U.other, U.worker, null, null, '2026-10-02T00:00:00Z'),
        track(T.unsponsored, U.panellist, null, null, null, '2026-10-03T00:00:00Z'),
        // The reader's own track: a member on probation who holds hr:manager.
        track(T.mine, U.owner, U.lead, 'Their own word about them.', AT, '2026-10-04T00:00:00Z'),
    ];
    W.db.tables.hr_onboarding_checklist_items = [];
    W.db.tables.hr_onboarding_ticks = [];
});

const byId = async (viewer: ReturnType<typeof actor>) => {
    const o = await readOnboarding(ORG, viewer, { limit: 25, after: null });
    return { o, t: Object.fromEntries(o.tracks.map((x) => [x.id, x])) };
};

describe('the sponsor\'s word on the Onboarding page', () => {
    it('a reader who gives the verdict reads it with its date; null where the sponsor wrote nothing; absent with no sponsor', async () => {
        const { t } = await byId(actor(U.complainant, ['hr:recruiter', 'hr:manager']));
        expect(t[T.worded].sponsorWord).toEqual({ text: WORD, at: AT });
        expect(t[T.blank]).toHaveProperty('sponsorWord', null);
        expect(t[T.unsponsored]).not.toHaveProperty('sponsorWord');
    });

    it('hr:recruiter alone (who cannot give the verdict) reads no word: no key, no byte', async () => {
        const { o, t } = await byId(actor(U.complainant, ['hr:recruiter']));
        expect(o.tracks).toHaveLength(4);
        for (const x of Object.values(t)) expect(x).not.toHaveProperty('sponsorWord');
        expect(JSON.stringify(o)).not.toContain(WORD);
    });

    it('the track\'s own sponsor reads their word (and no one else\'s)', async () => {
        const { o, t } = await byId(actor(U.worker, ['hr:recruiter']));
        expect(t[T.worded].sponsorWord).toEqual({ text: WORD, at: AT });
        expect(t[T.blank]).toHaveProperty('sponsorWord', null);
        expect(t[T.mine]).not.toHaveProperty('sponsorWord');
        expect(JSON.stringify(o)).not.toContain('Their own word about them.');
    });

    it('never on the reader\'s own track, even for hr:manager', async () => {
        const { o, t } = await byId(actor(U.owner, ['hr:recruiter', 'hr:manager']));
        expect(t[T.mine]).not.toHaveProperty('sponsorWord');
        expect(JSON.stringify(o)).not.toContain('Their own word about them.');
        expect(t[T.worded].sponsorWord).toEqual({ text: WORD, at: AT });
    });
});
